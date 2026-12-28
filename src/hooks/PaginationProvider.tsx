import React, { createContext, startTransition, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ScriptElement, ScriptProject, ScriptSettings } from '../model/types';
import { useStore, type ViewMode } from '../store/store';
import { StaticBlock } from '../components/ScriptBlock';
import { keepWithNext, canSplit, contdLabelFor, characterForDialogue, deriveWritingElements, CONTD_SUFFIX } from '../model/flow';
import { PAPER_MM } from '../model/stats';
import { stripSceneNumber } from '../utils/text';
import { fontStackOf } from '../model/elements';
import { deriveScenes } from '../model/project';
import { lockedPageLabels } from '../model/locks';
import { columnEnd, cutDual, type DualBlock, type DualColumns, type DualCut } from '../model/dualBreaks';

const PX_PER_MM = 96 / 25.4;
const PT_TO_PX = 96 / 72;

export interface Placed {
  key: string;
  kind: 'single' | 'dual';
  elements: ScriptElement[];
  /** 只渲染前 n 行 */
  lines?: number;
  /** 跳过前 n 行（续页） */
  skipLines?: number;
  /** 双列跨页时，左右两栏这一页各露出整组的第几行到第几行；两栏可以断在不同的行 */
  columns?: { from: number; to: number }[];
  more?: boolean;
  contd?: string;
  spaceBefore: number;
}

export interface PageInfo {
  index: number;
  items: Placed[];
  revColor: string | null;
  /** 锁页后的页码（12、12A、12-13）；未锁页时不设，由显示处按顺序编号 */
  label?: string;
}

export interface PaginationResult {
  pages: PageInfo[];
  pageOf: Record<string, number>;
  /** 在新页开始的元素下标 */
  breaks: number[];
  lineHeightPx: number;
  contentWidthPx: number;
  contentHeightPx: number;
  /** 仅在当前版本、纸型的 DOM 测量与分页完成后赋值；导出不能使用旧页数。 */
  readyKey?: string;
}

interface Item {
  key: string;
  kind: 'single' | 'dual';
  elements: ScriptElement[];
  startIndex: number;
  marginTopLines: number;
  keep: number;
}

function buildItems(project: ScriptProject): Item[] {
  const out: Item[] = [];
  const els = project.elements;
  let i = 0;
  while (i < els.length) {
    const el = els[i];
    if (el.type === 'note' || el.omit) {
      i += 1;
      continue;
    }
    if (el.dual && el.dualGroup) {
      const group: ScriptElement[] = [];
      const g = el.dualGroup;
      // 本组第一段就是当前这一段：备忘和省略段在上面已经跳过。
      const startIndex = i;
      while (i < els.length && els[i].dualGroup === g) {
        if (!(els[i].type === 'note' || els[i].omit)) group.push(els[i]);
        i += 1;
      }
      if (group.length) {
        out.push({
          key: `d:${g}`,
          kind: 'dual',
          elements: group,
          startIndex,
          // 量到的高度已经含两栏的段前空行，不能再算一遍；一组双列本身是完整的，不必带上后面几行。
          marginTopLines: 0,
          keep: 0,
        });
      }
      continue;
    }
    out.push({
      key: `s:${el.id}`,
      kind: 'single',
      elements: [el],
      startIndex: i,
      marginTopLines: project.settings.indent[el.type]?.spaceBefore ?? 1,
      keep: keepWithNext(el),
    });
    i += 1;
  }
  return out;
}

/**
 * 根据实测正文高度分页。每次循环必须消费正文行或结束当前页，不能以页数上限截掉内容。
 * dualColumns 是每组双列里各段的实测位置，换页时据此决定两栏各断在哪一行。
 */
export function paginateMeasured(
  project: ScriptProject,
  heights: ReadonlyMap<string, number>,
  geometry: Pick<PaginationResult, 'contentHeightPx' | 'contentWidthPx' | 'lineHeightPx'>,
  dualColumns?: ReadonlyMap<string, DualColumns>,
): PaginationResult {
  const finitePositive = (value: number, fallback: number) => Number.isFinite(value) && value > 0 ? value : fallback;
  const lineHeightPx = finitePositive(geometry.lineHeightPx, 18);
  // 极端页边距至少留下一个正文行；否则任何格式都无法容纳正文。
  const contentHeightPx = Math.max(lineHeightPx, finitePositive(geometry.contentHeightPx, lineHeightPx));
  const pages: PageInfo[] = [];
  const pageOf: Record<string, number> = {};
  const breaks: number[] = [];
  let cur: Placed[] = [];
  let curH = 0;
  let curRev: string | null = null;
  let prevPageLastCharacter: string | null = null;
  // 每换一页都要反查最后说话的人；先按段落 ID 记一遍位置，长剧本不必每页从头找。
  const firstIndexById = new Map<string, number>();
  project.elements.forEach((element, index) => { if (!firstIndexById.has(element.id)) firstIndexById.set(element.id, index); });
  // 锁页：锁定时每页起头的段落在这里强制换页；记下每页由哪个锁定页起头，最后算页码。
  const lock = project.pageLock;
  const anchorIndex = new Map<string, number>();
  lock?.pages.forEach((entry, index) => { if (entry.id && !anchorIndex.has(entry.id)) anchorIndex.set(entry.id, index); });
  const pageAnchors: number[] = [];
  let curAnchor = -1;
  const revRank = (id?: string) => id ? project.revisions.findIndex((r) => r.id === id) : -1;
  const flush = () => {
    if (!cur.length) return;
    prevPageLastCharacter = null;
    for (let i = cur.length - 1; i >= 0 && !prevPageLastCharacter; i -= 1) {
      const dialogue = [...cur[i].elements].reverse().find((e) => e.type === 'dialogue');
      if (dialogue) prevPageLastCharacter = characterForDialogue(project, dialogue.id, firstIndexById);
    }
    pages.push({ index: pages.length, items: cur, revColor: curRev });
    pageAnchors.push(curAnchor);
    cur = [];
    curH = 0;
    curRev = null;
    curAnchor = -1;
  };

  const measuredItems = buildItems(project);
  // offsetHeight 是整数，而行高常为小数；round 避免测量四舍五入造成虚构末行。
  const measuredLines = (item: Item) => Math.max(1, Math.round(finitePositive(heights.get(item.key) || 0, lineHeightPx) / lineHeightPx));
  // 没有量到两栏各段的位置时，两栏都当作不可拆的一整块，只有一页也放不下才断开。
  const columnsFor = (item: Item): DualColumns => dualColumns?.get(item.key)
    ?? Array(2).fill([{ element: item.elements[0], top: 0, lines: measuredLines(item) }]);
  const linesFor = (item: Item) => item.kind === 'dual' ? Math.max(1, ...columnsFor(item).map(columnEnd)) : measuredLines(item);
  const marginFor = (item: Item) => Number.isFinite(item.marginTopLines) ? Math.max(0, item.marginTopLines) : 0;
  const linesLeft = () => Math.max(0, (contentHeightPx - curH) / lineHeightPx + 1e-7);
  /** 上一段是场次标题、人物名这类要带着后文的：跟在它后面的双列必须从这一页开始，否则它会单独留在页底。 */
  const leadsOn = () => !cur.length || (cur[cur.length - 1].kind === 'single' && keepWithNext(cur[cur.length - 1].elements[0]) > 0);
  for (let itemIndex = 0; itemIndex < measuredItems.length; itemIndex += 1) {
    const item = measuredItems[itemIndex];
    const totalLines = linesFor(item);
    const mtLines = marginFor(item);
    const isDialogue = item.kind === 'single' && item.elements[0].type === 'dialogue';
    const columns = item.kind === 'dual' ? columnsFor(item) : null;
    const splitable = canSplit(item.elements[0]);
    const anchor = anchorIndex.get(item.elements[0].id);
    if (anchor !== undefined) {
      if (cur.length) flush();
      curAnchor = anchor;
    }
    if (cur.length && item.keep > 0) {
      let keepLines = mtLines + totalLines;
      let remaining = item.keep;
      let opens = true;
      for (let nextIndex = itemIndex + 1; nextIndex < measuredItems.length && remaining > 0; nextIndex += 1) {
        const next = measuredItems[nextIndex];
        // 锁定页的起头段落一定另起一页，跟随单元不能跨过它，否则前一段会被单独挤到新页。
        if (anchorIndex.has(next.elements[0].id)) break;
        if (next.kind === 'dual') {
          // 双列要看这一页能不能放出像样的一截；放不出，前面这几段跟着它一起挪走。
          const room = linesLeft() - keepLines;
          opens = linesFor(next) <= room || (room >= 1 && cutDual(columnsFor(next), [0, 0], 0, room, leadsOn() ? Infinity : linesLeft()) !== null);
          break;
        }
        const taken = Math.min(remaining, linesFor(next));
        keepLines += marginFor(next) + taken;
        if (taken < linesFor(next) && next.kind === 'single' && next.elements[0].type === 'dialogue' && project.settings.moreText) keepLines += 1;
        remaining -= taken;
        // 人物/括号自身也有跟随约束，避免场次带上人物后，人物又单独移到下一页。
        if (taken === linesFor(next)) remaining = Math.max(remaining, next.keep);
        // 核心分页契约：完整的动作/对白已结束一个跟随单元。
        // 一行短对白也足以跟住人物，不能为凑满“两行”继续吞下一人物，
        // 否则交替的短对白会被串成整页不可分组，造成大片空白和过早翻页。
        if (taken === linesFor(next) && next.keep === 0) break;
      }
      const keepHeight = keepLines * lineHeightPx;
      if (!opens || (curH + keepHeight > contentHeightPx && keepHeight <= contentHeightPx)) flush();
    }
    let start = 0;
    let from = [0, 0]; // 双列：两栏各自排到第几行
    while (start < totalLines) {
      const rest = totalLines - start;
      let margin = start ? 0 : mtLines;
      let contd = start && isDialogue && project.settings.showContd
        ? contdLabelFor(item, project, prevPageLastCharacter, firstIndexById) : undefined;
      const room = linesLeft();
      const availableLines = Math.floor(room);
      const continuationLines = contd ? 1 : 0;
      let take = rest;
      let more = false;
      let next = totalLines;
      let shown: Placed['columns'];
      if (columns) {
        // 双列断在哪里见 dualBreaks.ts。
        let cut: DualCut | null = { cuts: columns.map(columnEnd), next };
        if (rest > room) cut = cur.length && room < 1 ? null : cutDual(columns, from, start, room, leadsOn() ? Infinity : room);
        if (!cut) {
          flush();
          continue;
        }
        if (start || cut.next < totalLines) shown = cut.cuts.map((to, side) => ({ from: from[side], to }));
        take = Math.max(...cut.cuts) - start;
        ({ cuts: from, next } = cut);
      } else if (margin + continuationLines + rest > availableLines) {
        // 中途断开的对白需要预留 MORE；下一页的 CONT'D 独立预算。
        more = isDialogue && !!project.settings.moreText;
        let fit = Math.floor(availableLines - margin - continuationLines - (more ? 1 : 0));
        if (cur.length && (!splitable || fit < 2 || rest - fit < 2)) {
          flush();
          continue;
        }
        if (!cur.length && fit < 1) {
          // 极端小版心先让出空白及提示行，始终保留正文，不循环制造空页。
          margin = Math.min(margin, Math.max(0, availableLines - 1));
          if (availableLines - margin - (contd ? 1 : 0) - (more ? 1 : 0) < 1) more = false;
          if (availableLines - margin - (contd ? 1 : 0) < 1) contd = undefined;
          fit = Math.max(1, Math.floor(availableLines - margin - (contd ? 1 : 0) - (more ? 1 : 0)));
        }
        take = Math.min(rest, Math.max(1, fit));
        more = more && take < rest;
        next = start + take;
      }
      const placed: Placed = {
        key: `${item.key}#${start}`,
        kind: item.kind,
        elements: item.elements,
        lines: take,
        skipLines: start,
        columns: shown,
        more,
        contd,
        spaceBefore: margin,
      };
      cur.push(placed);
      curH += (margin + take + (contd ? 1 : 0) + (more ? 1 : 0)) * lineHeightPx;
      // 双列跨页时，只记这一页露出来的那几段。
      const elsewhere = new Set(shown?.flatMap((part, side) => columns![side]
        .filter((block) => block.top > part.to - 1e-6 || block.top + block.lines < part.from + 1e-6).map((block) => block.element.id)));
      // 普通、拆分、强制分页都走同一路径，场景跳页与修订色不再漏记。
      item.elements.forEach((e) => {
        if (elsewhere.has(e.id)) return;
        if (pageOf[e.id] === undefined) pageOf[e.id] = pages.length;
        if (e.rev && revRank(e.rev) > revRank(curRev || undefined)) curRev = e.rev;
      });
      if (start === 0) breaks.push(item.startIndex);
      start = next;
      if (start < totalLines) flush();
    }
  }
  flush();
  if (lock?.pages.length) {
    const present = new Set(pageAnchors.filter((anchor) => anchor >= 0));
    lockedPageLabels(lock, pageAnchors, present).forEach((label, index) => { pages[index].label = label; });
  }
  const withTitle = project.titlePage.show && project.settings.titlePageBreak
    ? [{ index: -1, items: [], revColor: null } as PageInfo, ...pages]
    : pages;
  return { pages: withTitle, pageOf, breaks, lineHeightPx, contentWidthPx: geometry.contentWidthPx, contentHeightPx };
}

const Ctx = createContext<PaginationResult>({ pages: [], pageOf: {}, breaks: [], lineHeightPx: 18, contentWidthPx: 500, contentHeightPx: 700 });

export function usePagination(): PaginationResult {
  return useContext(Ctx);
}

/** 隐藏测量稿一次放多少段：量一批大约占一帧，量完就把主线程还给输入和滚动。 */
const MEASURE_BATCH = 200;

/** 影响每一段折行的共同条件；任何一项变了，之前量过的高度全部作废。 */
interface MeasureLayout {
  settings: ScriptSettings;
  paper: string;
  shownTranslation: string | null;
  /** 换到另一块屏幕或缩放整个窗口时，字宽取整可能不同。 */
  pixelRatio: number;
}

interface MeasuredHeight {
  elements: ScriptElement[];
  /** 场号、续说标记这些不在段落对象里、但会影响折行的显示内容 */
  decoration: string;
  height: number;
  /** 双列：两栏里每一段的位置 */
  columns?: DualColumns;
}

interface MeasureRequest {
  project: ScriptProject;
  geo: { contentWidthPx: number; contentHeightPx: number; fontSizePx: number; lineHeightPx: number };
  key: string;
  items: Item[];
  /** 这次还没有量过的段落 */
  pending: Item[];
  sceneNumberOf: (el: ScriptElement) => { left?: string; right?: string; text: string } | undefined;
  contdSuffixOf: (el: ScriptElement) => string | undefined;
  decorationOf: (item: Item) => string;
}

/** view 是正在显示的视图；不传就用商店里的。预览按 A4 分页，其余视图按剧本设定的纸张。 */
export function PaginationProvider({ children, view: shownView }: { children: React.ReactNode; view?: ViewMode }) {
  const project = useStore((s) => s.project);
  const version = useStore((s) => s.version);
  const storeView = useStore((s) => s.view);
  const view = shownView ?? storeView;
  const setPageCount = useStore((s) => s.setPageCount);
  // 显示译文会让每段变高，分页要跟着重算（预览里即对照版 PDF）。
  const shownTranslation = useStore((s) => s.shownTranslation);
  const [settled, setSettled] = useState<{ pages: PaginationResult; inputs: unknown[] | null }>({ pages: {
    pages: [],
    pageOf: {},
    breaks: [],
    lineHeightPx: 18,
    contentWidthPx: 500,
    contentHeightPx: 700,
  }, inputs: null });

  const paperName = view === 'preview' ? 'A4' : project.settings.paper;
  const requestedKey = `${version}:${paperName}`;
  const geo = useMemo(() => {
    const paper = PAPER_MM[paperName] || PAPER_MM.A4;
    const s = project.settings;
    const w = (paper.w - (s.marginLeft + s.marginRight) * 10) * PX_PER_MM;
    const h = (paper.h - (s.marginTop + s.marginBottom) * 10) * PX_PER_MM;
    const fs = s.fontSize * PT_TO_PX;
    return { contentWidthPx: w, contentHeightPx: h, fontSizePx: fs, lineHeightPx: fs * s.lineHeight };
  }, [project.settings, paperName]);

  /*
   * 量过的高度按段落记住：改一段只重量这一段，不再为一个字把整部剧本重新排一遍。
   * 还没量过的段落（刚打开、改了版式）分成小批放进隐藏稿，一批一帧地量，期间照样能打字和滚动。
   * 隐藏稿用的是与预览、打印相同的段落组件，量完就撤掉，不再长期占着一整份稿子。
   */
  const heights = useRef(new Map<string, MeasuredHeight>());
  const measuredLayout = useRef<MeasureLayout | null>(null);
  const nodes = useRef(new Map<string, HTMLElement>());
  const [batch, setBatch] = useState<{ request: MeasureRequest; from: number } | null>(null);

  // 决定分页的内容都没变时（只改了简介、卡片、颜色、幕），上一次的分页就是这一版的：
  // 当场声明完成，不重新量，页数也不会闪一下“排版中”。
  const inputs = paginationInputs(project, geo, shownTranslation);
  const unchanged = !!settled.inputs && settled.inputs.every((value, index) => Object.is(value, inputs[index]));
  const result = useMemo<PaginationResult>(() => unchanged ? { ...settled.pages, readyKey: requestedKey } : settled.pages,
    [settled, unchanged, requestedKey]);

  useEffect(() => {
    if (unchanged) return;
    let cancelled = false;
    // 停笔 180ms 后才开始量；期间又有改动就作废重来，已经量好的段落留着下次直接用。
    const timer = setTimeout(() => {
      void (async () => {
        // 字体加载会改变折行，必须等字体就绪后测量，才能向 PDF 导出声明 ready。
        if (document.fonts) await document.fonts.ready;
        if (cancelled) return;
        const layout: MeasureLayout = { settings: project.settings, paper: paperName, shownTranslation, pixelRatio: window.devicePixelRatio };
        const known = measuredLayout.current;
        if (!known || known.settings !== layout.settings || known.paper !== layout.paper ||
            known.shownTranslation !== layout.shownTranslation || known.pixelRatio !== layout.pixelRatio) {
          heights.current.clear();
          measuredLayout.current = layout;
        }
        const request = planMeasurement(project, geo, requestedKey, heights.current);
        if (request.pending.length) setBatch({ request, from: 0 });
        else finish(request);
      })();
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      setBatch(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unchanged, version, requestedKey, geo, project.revisions, project.titlePage.show, project.settings.titlePageBreak, project.pageLock, shownTranslation]);

  // 全部量完才分页，并声明这一版可以导出。读者的重画可以被输入打断。
  function finish(request: MeasureRequest) {
    const known = request.items.map((item) => [item.key, heights.current.get(item.key)] as const);
    const measured = paginateMeasured(request.project,
      new Map(known.map(([key, entry]) => [key, entry?.height ?? 0])), request.geo,
      new Map(known.flatMap(([key, entry]) => entry?.columns ? [[key, entry.columns] as const] : [])));
    startTransition(() => setSettled({
      pages: { ...measured, readyKey: request.key },
      inputs: paginationInputs(request.project, request.geo, measuredLayout.current?.shownTranslation ?? null, measuredLayout.current?.pixelRatio),
    }));
    setPageCount(measured.pages.length);
    // 删掉的段落不再保留高度；只在明显积累时清理。
    if (heights.current.size > request.items.length + 64) {
      const live = new Set(request.items.map((item) => item.key));
      for (const key of heights.current.keys()) if (!live.has(key)) heights.current.delete(key);
    }
  }

  useLayoutEffect(() => {
    if (!batch) return;
    const { request, from } = batch;
    for (const item of request.pending.slice(from, from + MEASURE_BATCH)) {
      const node = nodes.current.get(item.key);
      if (node) heights.current.set(item.key, { elements: item.elements, decoration: request.decorationOf(item), height: node.offsetHeight,
        columns: item.kind === 'dual' ? measureColumns(node, item.elements, request.geo.lineHeightPx) : undefined });
    }
    const next = from + MEASURE_BATCH;
    // 只推进自己这一轮：量到一半又改了稿，排好的下一批不能把已经作废的旧稿接回来，更不能盖掉新的一轮。
    const advance = (to: { request: MeasureRequest; from: number } | null) =>
      setBatch((current) => current?.request === request ? to : current);
    if (next >= request.pending.length) {
      advance(null);
      finish(request);
      return;
    }
    const timer = setTimeout(() => advance({ request, from: next }), 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batch]);

  return (
    <Ctx.Provider value={result}>
      {batch ? <MeasureSheet request={batch.request} from={batch.from} nodes={nodes.current} /> : null}
      {children}
    </Ctx.Provider>
  );
}

/** 双列里每一段从第几行开始、占几行。浏览器按 1/64 像素取整，差一点点的归到整行。 */
function measureColumns(row: HTMLElement, elements: ScriptElement[], lineHeightPx: number): DualColumns {
  const origin = row.getBoundingClientRect().top;
  return ['left', 'right'].map((side, index) => elements
    .filter((element) => (element.dual || 'left') === side)
    .map((element, order): DualBlock => {
      const box = row.children[index].children[order].getBoundingClientRect();
      const top = (box.top - origin) / lineHeightPx;
      return { element, top: Math.abs(top - Math.round(top)) < 0.05 ? Math.round(top) : top, lines: Math.max(1, Math.round(box.height / lineHeightPx)) };
    }));
}

/** 决定分页结果的全部内容。锁场号会改变场号宽度，换屏幕会改变字宽取整，都算在内。 */
function paginationInputs(project: ScriptProject, geo: MeasureRequest['geo'], shownTranslation: string | null, pixelRatio = window.devicePixelRatio): unknown[] {
  return [project.elements, project.settings, project.revisions, project.pageLock, project.sceneLock, project.titlePage.show, geo, shownTranslation, pixelRatio];
}

/** 这次分页需要哪些段落，其中哪些还没有量过。 */
function planMeasurement(
  source: ScriptProject,
  geo: MeasureRequest['geo'],
  key: string,
  known: ReadonlyMap<string, MeasuredHeight>,
): MeasureRequest {
  const settings = source.settings;
  const items = buildItems(source);
  const writingDerivation = deriveWritingElements(source.elements);
  const sceneNo: Record<string, string> = {};
  deriveScenes(source).forEach((scene) => {
    sceneNo[scene.elementId] = scene.number;
  });
  const contdSuffixOf = (element: ScriptElement) => settings.contdCharacter !== false &&
    writingDerivation.contdCharacters.has(element) ? CONTD_SUFFIX : undefined;
  const sceneNumberOf = (el: ScriptElement) =>
    el.type === 'scene_heading' && settings.autoNumberScenes
      ? {
          left: settings.sceneNumber === 'left' || settings.sceneNumber === 'both' ? sceneNo[el.id] : undefined,
          right: settings.sceneNumber === 'right' || settings.sceneNumber === 'both' ? sceneNo[el.id] : undefined,
          text: stripSceneNumber(el.text),
        }
      : undefined;
  const decorationOf = (item: Item) => item.elements.map((el) => {
    const number = sceneNumberOf(el);
    return `${number?.left ?? ''}|${number?.right ?? ''}|${contdSuffixOf(el) ?? ''}`;
  }).join('\n');
  const pending = items.filter((item) => {
    const entry = known.get(item.key);
    return !entry || entry.elements.length !== item.elements.length ||
      entry.elements.some((el, index) => el !== item.elements[index]) || entry.decoration !== decorationOf(item);
  });
  return { project: source, geo, key, items, pending, sceneNumberOf, contdSuffixOf, decorationOf };
}

/** 隐藏的测量稿：只放这一批段落，版面参数与正文完全相同。 */
function MeasureSheet({ request, from, nodes }: { request: MeasureRequest; from: number; nodes: Map<string, HTMLElement> }) {
  const { project, geo, sceneNumberOf, contdSuffixOf } = request;
  const settings = project.settings;
  const measureRef = (key: string) => (node: HTMLElement | null) => {
    if (node) nodes.set(key, node);
    else nodes.delete(key);
  };
  return (
    <div
      className="sc-measure"
      aria-hidden
      style={{
        width: `${geo.contentWidthPx}px`,
        fontFamily: fontStackOf(settings.fontKey),
        fontSize: `${settings.fontSize}pt`,
        lineHeight: settings.lineHeight,
      }}
    >
      {request.pending.slice(from, from + MEASURE_BATCH).map((item) =>
        item.kind === 'dual' ? (
          <div key={item.key} className="sc-dual-row" ref={measureRef(item.key)}>
            <div className="sc-dual-col">
              {item.elements
                .filter((e) => (e.dual || 'left') === 'left')
                .map((e) => (
                  <StaticBlock key={e.id} el={e} settings={settings} half sceneNumber={sceneNumberOf(e)} contdSuffix={contdSuffixOf(e)} />
                ))}
            </div>
            <div className="sc-dual-col">
              {item.elements
                .filter((e) => (e.dual || 'left') === 'right')
                .map((e) => (
                  <StaticBlock key={e.id} el={e} settings={settings} half sceneNumber={sceneNumberOf(e)} contdSuffix={contdSuffixOf(e)} />
                ))}
            </div>
          </div>
        ) : (
          <StaticBlock
            key={item.key}
            el={item.elements[0]}
            settings={settings}
            sceneNumber={sceneNumberOf(item.elements[0])}
            contdSuffix={contdSuffixOf(item.elements[0])}
            innerRef={measureRef(item.key)}
          />
        ),
      )}
    </div>
  );
}
