import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../store/store';
import { deriveScenes } from '../model/project';
import { CARD_COLORS } from '../model/elements';
import { clampSize, sizeLimitFor, type ResizableKind } from '../model/board';
import { BOARD_GRID_SIZE, boardBeatPosition, snapBoardPosition, type BoardCardPosition } from '../model/boardWorkspace';
import { cardCenters, marqueeSel } from '../model/selection';
import { useSceneList } from '../hooks/useSceneList';
import { useStableActions } from '../hooks/useStableActions';
import { useReorderMotion } from '../hooks/useReorderMotion';
import { motionAllowed, MOTION_EASE, removeWithFade } from '../utils/motion';
import type { Beat, BoardLink, Scene, ScriptProject } from '../model/types';
import { safeDisplayColor, safeEmbeddedImageSource } from '../utils/displayValues';
import { SceneCard, BeatCard, type BoardCardActions } from './board/BoardCards';
import { BoardLinks } from './board/BoardLinks';
import { stopMouse, stopWheel, type Layout } from './board/boardShared';
import { hasDraggedFiles, imageTitle, isImageFile, pickImageFile, readImageFile } from '../utils/imageFiles';

type Filter = 'both' | 'scenes' | 'beats';
type Preview = Record<string, { x?: number; y?: number; w?: number; h?: number }>;
interface ContextMenu { x: number; y: number; ids: string[]; linkId?: string }
interface Gesture {
  mode: 'move' | 'resize' | 'pan' | 'marquee' | 'link';
  /** 连线：从卡片的连线圆点拖出，松开在另一张卡片上即建立关系。 */
  linkFrom?: string;
  sx: number; sy: number; zoom: number; pan: { x: number; y: number }; moved: boolean;
  members: Layout[]; anchor?: Layout; additive?: boolean; previous?: string[];
  final?: BoardCardPosition[]; size?: { w: number; h: number };
}

// 显示默认值不写回工程；已经保存的尺寸和坐标保持原样。
const DISPLAY = { scene: { w: 280, h: 200 }, beat: { w: 280, h: 220 }, image: { w: 280, h: 248 }, sound: { w: 260, h: 180 } };
const autoPos = (index: number) => ({ x: 48 + (index % 3) * 364, y: 48 + Math.floor(index / 3) * 300 });
const dimension = (value: number | undefined, fallback: number) => Number.isFinite(value) && value! > 0 ? value! : fallback;
const isTextTarget = (target: EventTarget | null) => target instanceof Element &&
  (!!target.closest('input,textarea,select') || (target instanceof HTMLElement && target.isContentEditable));
const WHEEL_SCROLL_RATE = .0012;
const WHEEL_PINCH_RATE = .01;
const clampZoom = (value: number) => Math.max(.4, Math.min(2, Number.isFinite(value) ? value : 1));
const SNAP_KEY = 'guangying:boardSnap';
const loadBoardSnap = () => { try { return localStorage.getItem(SNAP_KEY) !== 'off'; } catch { return true; } };
const saveBoardSnap = (on: boolean) => { try { localStorage.setItem(SNAP_KEY, on ? 'on' : 'off'); } catch { /* 本机偏好写不进去时只影响这一次 */ } };
/** 卡片挪了位置、多了或少了（撤销、新增都算）；写字、改颜色不算。 */
function boardCardsMoved(before: ScriptProject, after: ScriptProject): boolean {
  const places = (project: ScriptProject) => [
    ...project.sceneMeta.map((meta) => `${meta.elementId}:${meta.x}:${meta.y}`), ...project.beats.map((beat) => { const at = boardBeatPosition(beat); return `${beat.id}:${at.x}:${at.y}`; }),
  ].join('|');
  return (before.sceneMeta !== after.sceneMeta || before.beats !== after.beats) && places(before) !== places(after);
}
interface Viewport { x: number; y: number; zoom: number }
/** 画布从哪里开始滑：不远就从原地；隔了一屏多就从旁边滑进来，不让一长串卡片从眼前飞过，也不露出还没画好的空白。 */
function approachFrom(from: Viewport, to: Viewport, canvas: HTMLElement): Viewport {
  const cx = canvas.clientWidth / 2, cy = canvas.clientHeight / 2;
  const middle = (at: Viewport) => ({ x: (cx - at.x) / at.zoom, y: (cy - at.y) / at.zoom });
  const start = middle(from), end = middle(to), dx = start.x - end.x, dy = start.y - end.y;
  const screens = Math.hypot(dx * to.zoom / (cx * 2), dy * to.zoom / (cy * 2));
  if (!(screens > 1.2)) return from;
  const near = .35 / screens;
  return { zoom: from.zoom, x: cx - (end.x + dx * near) * from.zoom, y: cy - (end.y + dy * near) * from.zoom };
}
const keepsNativeWheel = (target: EventTarget | null) => isTextTarget(target) ||
  (target instanceof Element && !!target.closest('.board__context-menu'));

export function BoardView() {
  const project = useStore((s) => s.project);
  const view = useStore((s) => s.view);
  const selectedIds = useStore((s) => s.selectedIds);
  const scenes = useSceneList(project);
  const documentEpoch = useStore((s) => s.documentEpoch);
  const board = useStore((s) => s.writingContext?.board);
  const zoom = board?.zoom ?? 1;
  const pan = { x: board?.panX ?? 0, y: board?.panY ?? 0 };
  // 平移和缩放一起写：滚轮缩放每一格只更新一次界面。
  const moveViewport = (next: { x: number; y: number }, nextZoom?: number) => {
    const state = useStore.getState();
    if (state.view !== 'board') return;
    state.updateWritingContext({ board: { zoom: nextZoom ?? state.writingContext?.board?.zoom ?? 1, panX: next.x, panY: next.y } }, documentEpoch);
  };
  // 点按钮放大、重置，或带你去看新卡片时，画布滑过去；滚轮和拖动画布是手在带着走，不加动画。
  const canvasRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const leaving = useRef<Viewport | null>(null);
  const viewportMotion = useRef<Animation[]>([]);
  const stopViewportMotion = () => { leaving.current = null; viewportMotion.current.forEach((animation) => animation.cancel()); viewportMotion.current = []; };
  const glideViewport = (next: { x: number; y: number }, nextZoom?: number) => {
    if (worldRef.current && motionAllowed()) {
      // 读正画着的位置，不读目标位置：连点两下放大时，从半路上接着走。
      const now = new DOMMatrixReadOnly(getComputedStyle(worldRef.current).transform);
      leaving.current = { x: now.e, y: now.f, zoom: now.a };
    }
    moveViewport(next, nextZoom);
  };
  useLayoutEffect(() => {
    if (!leaving.current || !worldRef.current || !canvasRef.current) return;
    const to = { x: pan.x, y: pan.y, zoom }, from = approachFrom(leaving.current, to, canvasRef.current);
    leaving.current = null;
    stopViewportMotion();
    const timing = { duration: 260, easing: MOTION_EASE };
    viewportMotion.current = [
      worldRef.current.animate([from, to].map((at) => ({ transform: `translate(${at.x}px, ${at.y}px) scale(${at.zoom})` })), timing),
      canvasRef.current.animate([from, to].map((at) => ({ backgroundSize: `${BOARD_GRID_SIZE * at.zoom}px ${BOARD_GRID_SIZE * at.zoom}px`, backgroundPosition: `${at.x}px ${at.y}px` })), timing),
    ];
  }, [pan.x, pan.y, zoom]);
  const [filter, setFilter] = useState<Filter>('both');
  const [linkDraft, setLinkDraft] = useState<{ from: string; x: number; y: number; target: string | null } | null>(null);
  const [selectedLink, setSelectedLink] = useState<string | null>(null);
  const [showGrid, setShowGrid] = useState(true);
  // 磁吸默认开启（本机偏好，不写工程）；关掉后下次打开仍保持关闭。
  const [snap, setSnapState] = useState(loadBoardSnap);
  const setSnap = (value: boolean) => { setSnapState(value); saveBoardSnap(value); };
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [panning, setPanning] = useState(false);
  const [preview, setPreview] = useState<Preview>({});
  const [snapping, setSnapping] = useState(false);
  const [marquee, setMarquee] = useState<{ sx: number; sy: number; ex: number; ey: number } | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenu | null>(null);
  const [canvasSize, setCanvasSize] = useState({ width: 1100, height: 700 });
  const addMenuRef = useRef<HTMLDetailsElement>(null);
  const viewMenuRef = useRef<HTMLDetailsElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const spaceRef = useRef(false);
  const lastAnchor = useRef<string | null>(null);
  useEffect(() => {
    gesture.current = null; lastAnchor.current = null; spaceRef.current = false;
    setPreview({}); setMarquee(null); setSnapping(false); setSpaceHeld(false);
    setLinkDraft(null); setSelectedLink(null); setContextMenu(null);
  }, [documentEpoch]);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const measure = () => setCanvasSize((previous) => {
      const width = canvas.clientWidth, height = canvas.clientHeight;
      return width > 0 && height > 0 && (width !== previous.width || height !== previous.height) ? { width, height } : previous;
    });
    measure();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    observer?.observe(canvas);
    window.addEventListener('resize', measure);
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    // React's delegated wheel listener is passive. Cancel the browser's canvas
    // scroll here, before React performs zoom; text/control areas retain their
    // native wheel behavior and their existing propagation boundaries.
    const preventCanvasScroll = (event: WheelEvent) => {
      if (!keepsNativeWheel(event.target)) event.preventDefault();
    };
    canvas.addEventListener('wheel', preventCanvasScroll, { passive: false });
    return () => canvas.removeEventListener('wheel', preventCanvasScroll);
  }, []);

  const savedLayouts = useMemo<Layout[]>(() => [
    ...(filter !== 'beats' ? scenes.map((scene, index) => ({
      id: `scene:${scene.elementId}`, kind: 'scene' as const, ...autoPos(index),
      ...(Number.isFinite(scene.x) ? { x: scene.x! } : {}), ...(Number.isFinite(scene.y) ? { y: scene.y! } : {}),
      w: dimension(scene.w, DISPLAY.scene.w), h: dimension(scene.h, DISPLAY.scene.h),
    })) : []),
    ...(filter !== 'scenes' ? project.beats.map((beat) => {
      const kind = beat.kind === 'sound' ? 'sound' : beat.kind === 'image' ? 'image' : 'beat';
      return { id: `beat:${beat.id}`, kind, ...boardBeatPosition(beat), w: dimension(beat.w, DISPLAY[kind].w), h: dimension(beat.h, DISPLAY[kind].h) } as Layout;
    }) : []),
  ], [filter, scenes, project.beats]);
  // 拖动、缩放期间只换正在动的那几张，其余卡片沿用原来的位置对象，不重画。
  const layouts = useMemo<Layout[]>(() => Object.keys(preview).length
    ? savedLayouts.map((card) => preview[card.id] ? { ...card, ...preview[card.id] } : card)
    : savedLayouts, [savedLayouts, preview]);
  const layoutMap = useMemo(() => new Map(layouts.map((card) => [card.id, card])), [layouts]);
  const layoutRef = useRef(layouts);
  layoutRef.current = layouts;
  const visibleIds = useMemo(() => savedLayouts.map((card) => card.id), [savedLayouts]);
  const visibleSet = useMemo(() => new Set(visibleIds), [visibleIds]);
  const visibleSelected = visibleIds.filter((id) => selectedIds.includes(id) || selectedIds.includes(id.slice(id.indexOf(':') + 1)));
  const links = useMemo(() => (project.boardLinks || []).filter((link) => visibleSet.has(link.from) && visibleSet.has(link.to)), [project.boardLinks, visibleSet]);
  // 撤销拖动、新建卡片时，卡片滑回去或原地浮现，连着它的关系线跟着淡入。
  useReorderMotion(canvasRef, {
    selector: '[data-card]', keyOf: (node) => node.dataset.id, canvas: { selector: '.board__world', zoom },
    attached: (moved) => {
      const touched = new Set(links.filter((link) => [link.from, link.to].some((id) => moved.has(id.slice(id.indexOf(':') + 1)))).map((link) => link.id));
      return touched.size ? Array.from(canvasRef.current!.querySelectorAll<SVGElement>('g.board-link')).filter((node) => touched.has(node.dataset.linkId!)) : [];
    },
  }, project, boardCardsMoved);

  const focusCanvas = useCallback(() => canvasRef.current?.focus({ preventScroll: true }), []);
  const cancelGesture = useCallback(() => {
    gesture.current = null;
    // 没有进行中的手势时沿用原来的空对象，点一下卡片不会让全部卡片重算位置。
    setPreview((previous) => Object.keys(previous).length ? {} : previous);
    setMarquee(null); setSnapping(false); setLinkDraft(null); setPanning(false);
  }, []);
  const selectCard = useCallback((id: string) => {
    setSelectedLink(null); useStore.getState().setSelectedIds([id]); lastAnchor.current = id;
    if (id.startsWith('scene:')) useStore.getState().updateWritingContext({ sceneId: id.slice(6) });
  }, []);
  const selectLink = useCallback((id: string) => {
    cancelGesture(); useStore.getState().setSelectedIds([]); setSelectedLink(id);
    setContextMenu(null); focusCanvas();
  }, [cancelGesture, focusCanvas]);
  const changeFilter = (next: Filter) => {
    cancelGesture(); setFilter(next); setSelectedLink(null); setContextMenu(null);
    useStore.getState().setSelectedIds(visibleSelected.filter((id) => next === 'both' || id.startsWith(next === 'scenes' ? 'scene:' : 'beat:')));
    lastAnchor.current = null;
  };
  useEffect(() => {
    if (selectedLink && !links.some((link) => link.id === selectedLink)) setSelectedLink(null);
  }, [links, selectedLink]);

  // 建立一条关系线（不自连、不重复）；建好后选中它，方便直接写关系说明。
  const connectCards = useCallback((from: string, to: string) => {
    if (from === to || !visibleSet.has(from) || !visibleSet.has(to)) return false;
    useStore.getState().addBoardLink(from, to);
    const link = useStore.getState().project.boardLinks?.find((item) =>
      (item.from === from && item.to === to) || (item.from === to && item.to === from));
    if (link) { useStore.getState().setSelectedIds([]); setSelectedLink(link.id); }
    focusCanvas();
    return !!link;
  }, [visibleSet, focusCanvas]);
  const cardAt = (clientX: number, clientY: number) => {
    const node = document.elementFromPoint(clientX, clientY)?.closest<HTMLElement>('[data-card]');
    return node ? `${node.dataset.drag ? 'scene' : 'beat'}:${node.dataset.id}` : null;
  };

  // 红线：场景卡删除是整场正文删除，必须确认；Delete 在任何文字编辑区域都不能触发此路径。
  const deleteCards = useCallback((ids: string[]) => {
    const targets = ids.filter((id) => visibleSet.has(id));
    if (!targets.length) return;
    const sceneCount = targets.filter((id) => id.startsWith('scene:')).length;
    if (sceneCount && !window.confirm(`删除 ${sceneCount} 场完整戏？这会删除这些场景的正文和故事信息，并清理相关连线；关联素材会保留并解除关联。${targets.length > sceneCount ? '\n选中的其他素材卡片也会删除。' : ''}\n可用撤销恢复。`)) return;
    const store = useStore.getState();
    const gone = new Set(targets.slice(0, 24).map((id) => id.slice(id.indexOf(':') + 1)));
    const cards = Array.from(canvasRef.current?.querySelectorAll<HTMLElement>('[data-card]') ?? []).filter((node) => gone.has(node.dataset.id!));
    removeWithFade(cards, () => { store.setSelectedIds(targets); store.deleteSelectedBoardCards(); });
    setSelectedLink(null); lastAnchor.current = null;
    store.notify(`已删除 ${targets.length} 张卡片，可撤销`, 'ok');
  }, [visibleSet]);
  const deleteSelection = useCallback(() => {
    if (selectedLink && links.some((link) => link.id === selectedLink)) {
      useStore.getState().deleteBoardLink(selectedLink); setSelectedLink(null);
    } else deleteCards(visibleSelected);
    setContextMenu(null);
  }, [selectedLink, links, deleteCards, visibleSelected]);

  useEffect(() => {
    if (view !== 'board') return;
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || isTextTarget(event.target)) return;
      if (event.key === 'Escape') {
        event.preventDefault(); cancelGesture(); setContextMenu(null);
        if (addMenuRef.current) addMenuRef.current.open = false;
        if (viewMenuRef.current) viewMenuRef.current.open = false;
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.code === 'Space' || event.key === ' ') {
        event.preventDefault(); spaceRef.current = true; setSpaceHeld(true); return;
      }
      // L：恰好选中两张卡片时直接连线（键盘也能完成连线）。
      if (event.key.toLowerCase() === 'l' && !event.shiftKey && !event.repeat && visibleSelected.length === 2) {
        event.preventDefault(); connectCards(visibleSelected[0], visibleSelected[1]);
      }
      if ((event.key === 'Delete' || event.key === 'Backspace') && !event.repeat && !gesture.current && (selectedLink || visibleSelected.length)) {
        event.preventDefault(); deleteSelection();
      }
    };
    const keyup = (event: KeyboardEvent) => {
      if (event.code === 'Space' || event.key === ' ') { spaceRef.current = false; setSpaceHeld(false); }
    };
    const blur = () => { spaceRef.current = false; setSpaceHeld(false); cancelGesture(); };
    window.addEventListener('keydown', keydown); window.addEventListener('keyup', keyup); window.addEventListener('blur', blur);
    return () => { window.removeEventListener('keydown', keydown); window.removeEventListener('keyup', keyup); window.removeEventListener('blur', blur); };
  }, [view, selectedLink, visibleSelected, deleteSelection, connectCards, cancelGesture]);

  const beginGesture = (event: React.MouseEvent, data: Pick<Gesture, 'mode' | 'members' | 'anchor' | 'additive' | 'previous'>) => {
    stopViewportMotion();
    gesture.current = { ...data, sx: event.clientX, sy: event.clientY, zoom, pan, moved: false };
  };
  const onMouseDownCapture = (event: React.MouseEvent) => {
    if (isTextTarget(event.target)) return;
    if (event.button === 1 || (event.button === 0 && spaceRef.current)) {
      event.preventDefault(); event.stopPropagation(); setContextMenu(null); focusCanvas();
      beginGesture(event, { mode: 'pan', members: [] }); return;
    }
  };
  const onMouseDown = (event: React.MouseEvent) => {
    if (event.button !== 0) return;
    setContextMenu(null);
    const node = (event.target as HTMLElement).closest<HTMLElement>('[data-card]');
    setSelectedLink(null); focusCanvas(); event.preventDefault();
    if (node) {
      const id = `${node.dataset.drag ? 'scene' : 'beat'}:${node.dataset.id}`;
      const anchor = layoutMap.get(id);
      if (!anchor) return;
      const store = useStore.getState();
      if (id.startsWith('scene:')) store.updateWritingContext({ sceneId: id.slice(6) }, documentEpoch);
      if (event.metaKey || event.ctrlKey) { store.toggleSelection(id); lastAnchor.current = id; return; }
      if (event.shiftKey) { store.selectRange(visibleIds, lastAnchor.current, id); lastAnchor.current = id; return; }
      const ids = visibleSelected.includes(id) ? visibleSelected : [id];
      store.setSelectedIds(ids); lastAnchor.current = id;
      beginGesture(event, { mode: 'move', members: ids.map((key) => layoutMap.get(key)!).filter(Boolean), anchor });
    } else {
      const previous = visibleSelected;
      if (!event.shiftKey) useStore.getState().setSelectedIds([]);
      beginGesture(event, { mode: 'marquee', members: [], additive: event.shiftKey, previous });
    }
  };
  useEffect(() => {
    const move = (event: MouseEvent) => {
      const data = gesture.current;
      if (!data) return;
      const dx = event.clientX - data.sx, dy = event.clientY - data.sy;
      if (Math.abs(dx) + Math.abs(dy) > 3) data.moved = true;
      if (!data.moved) return;
      if (data.mode === 'pan') { setPanning(true); moveViewport({ x: data.pan.x + dx, y: data.pan.y + dy }); }
      if (data.mode === 'move' && data.anchor) {
        const raw = { x: data.anchor.x + dx / data.zoom, y: data.anchor.y + dy / data.zoom };
        const next = snapBoardPosition(raw, snap, event.altKey);
        const mx = next.x - data.anchor.x, my = next.y - data.anchor.y;
        data.final = data.members.map((card) => ({ id: card.id, x: Math.round((card.x + mx) * 100) / 100, y: Math.round((card.y + my) * 100) / 100 }));
        setPreview(Object.fromEntries(data.final.map((card) => [card.id, { x: card.x, y: card.y }])));
        setSnapping(next.x !== raw.x || next.y !== raw.y);
      }
      if (data.mode === 'resize' && data.anchor) {
        data.size = clampSize(data.anchor.kind, data.anchor.w + dx / data.zoom, data.anchor.h + dy / data.zoom);
        setPreview({ [data.anchor.id]: data.size });
      }
      if (data.mode === 'marquee') setMarquee({ sx: data.sx, sy: data.sy, ex: event.clientX, ey: event.clientY });
      if (data.mode === 'link' && data.linkFrom && canvasRef.current) {
        const rect = canvasRef.current.getBoundingClientRect();
        const target = cardAt(event.clientX, event.clientY);
        setLinkDraft({ from: data.linkFrom, x: (event.clientX - rect.left - data.pan.x) / data.zoom, y: (event.clientY - rect.top - data.pan.y) / data.zoom,
          target: target && target !== data.linkFrom ? target : null });
      }
    };
    const up = (event: MouseEvent) => {
      const data = gesture.current;
      if (!data) return;
      if (data.mode === 'move' && data.moved && data.final) useStore.getState().moveBoardCards(data.final);
      if (data.mode === 'resize' && data.anchor && data.size && (data.size.w !== data.anchor.w || data.size.h !== data.anchor.h))
        useStore.getState().resizeBoardCard(data.anchor.id, data.size.w, data.size.h);
      if (data.mode === 'link' && data.linkFrom && data.moved) {
        const target = cardAt(event.clientX, event.clientY);
        if (target && target !== data.linkFrom) connectCards(data.linkFrom, target);
      }
      if (data.mode === 'marquee' && data.moved && canvasRef.current) {
        const rect = canvasRef.current.getBoundingClientRect();
        const x = (Math.min(data.sx, event.clientX) - rect.left - data.pan.x) / data.zoom;
        const y = (Math.min(data.sy, event.clientY) - rect.top - data.pan.y) / data.zoom;
        useStore.getState().setSelectedIds(marqueeSel(layoutRef.current.map((card) => card.id), cardCenters(layoutRef.current), x, y, Math.abs(event.clientX - data.sx) / data.zoom,
          Math.abs(event.clientY - data.sy) / data.zoom, !!data.additive, data.previous || []));
      }
      cancelGesture();
    };
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
    return () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
  }, [snap, cancelGesture, documentEpoch, connectCards]);

  const startLink = (event: React.MouseEvent, id: string) => {
    event.preventDefault(); event.stopPropagation();
    if (!layoutMap.get(id)) return;
    setContextMenu(null); setSelectedLink(null); focusCanvas();
    beginGesture(event, { mode: 'link', members: [] });
    gesture.current!.linkFrom = id;
  };
  const startResize = (event: React.MouseEvent, id: string) => {
    event.preventDefault(); event.stopPropagation();
    const anchor = layoutMap.get(id);
    if (!anchor) return;
    selectCard(id); focusCanvas(); beginGesture(event, { mode: 'resize', members: [], anchor });
  };
  const onWheel = (event: React.WheelEvent) => {
    if (keepsNativeWheel(event.target) || gesture.current || !canvasRef.current) return;
    stopViewportMotion();
    const rect = canvasRef.current.getBoundingClientRect();
    // 按滚动量连续缩放：触控板一次只给很小的 delta，不再每个事件跳 10%。
    // 触控板捏合（ctrlKey）比普通滚轮灵敏一些；鼠标滚轮一格约为 ±11%。
    const next = clampZoom(zoom * Math.exp(-event.deltaY * (event.ctrlKey ? WHEEL_PINCH_RATE : WHEEL_SCROLL_RATE)));
    const x = event.clientX - rect.left, y = event.clientY - rect.top;
    moveViewport({ x: x - (x - pan.x) * next / zoom, y: y - (y - pan.y) * next / zoom }, next);
  };
  // 输入的比例以画布中心为锚点，画面不跳走。
  const zoomTo = (next: number) => {
    const target = clampZoom(next);
    const x = canvasSize.width / 2, y = canvasSize.height / 2;
    const round = (value: number) => Math.round(value * 100) / 100;
    glideViewport({ x: round(x - (x - pan.x) * target / zoom), y: round(y - (y - pan.y) * target / zoom) }, target);
  };
  /** 新卡片按顺序排在后面，常常在画面外：把画布带过去，让人看见它；已经看得见就不动。 */
  const showCard = (at: { x: number; y: number }, size: { w: number; h: number }) => {
    const margin = 24, left = pan.x + at.x * zoom, top = pan.y + at.y * zoom;
    if (left >= margin && top >= margin && left + size.w * zoom <= canvasSize.width - margin && top + size.h * zoom <= canvasSize.height - margin) return;
    glideViewport({ x: Math.round(canvasSize.width / 2 - (at.x + size.w / 2) * zoom), y: Math.round(canvasSize.height / 2 - (at.y + size.h / 2) * zoom) });
  };
  const closeAddMenu = () => { if (addMenuRef.current) addMenuRef.current.open = false; };
  const addCard = (kind: 'beat' | 'sound') => {
    const store = useStore.getState(); const pos = autoPos(deriveScenes(store.project).length + store.project.beats.length);
    const id = store.addBeat(pos.x, pos.y, '', kind); selectCard(`beat:${id}`); closeAddMenu(); showCard(pos, DISPLAY[kind]);
  };
  const addScene = () => {
    const store = useStore.getState(); const pos = autoPos(deriveScenes(store.project).length + store.project.beats.length);
    const id = store.addBoardScene(pos.x, pos.y); closeAddMenu();
    if (id) { selectCard(`scene:${id}`); showCard(pos, DISPLAY.scene); }
  };
  // 新建 / 拖入图片卡共用：读取并解码成功才建卡；读取期间换了工程就放弃。
  const addImageCards = async (files: File[], at?: { x: number; y: number }) => {
    const documentEpoch = useStore.getState().documentEpoch;
    let last = '';
    for (const [index, file] of files.entries()) {
      try {
        const img = await readImageFile(file);
        if (useStore.getState().documentEpoch !== documentEpoch) return;
        const store = useStore.getState();
        const pos = at ? { x: at.x + index * 24, y: at.y + index * 24 } : autoPos(deriveScenes(store.project).length + store.project.beats.length);
        last = store.addBeat(pos.x, pos.y, '', 'image', { img, title: imageTitle(file) });
        if (!at) showCard(pos, DISPLAY.image);
      } catch {
        if (useStore.getState().documentEpoch === documentEpoch) useStore.getState().notify(`无法读取图片“${file.name}”，请尝试有效的 PNG、JPEG 或 WebP 文件。`, 'error');
      }
    }
    if (last) selectCard(`beat:${last}`);
  };
  const addImage = async () => {
    closeAddMenu();
    const file = await pickImageFile();
    if (file) await addImageCards([file]);
  };
  // 从访达 / 桌面直接把图片拖进画布：落在松手的位置。
  const [dropActive, setDropActive] = useState(false);
  const onDragOver = (event: React.DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setDropActive(true);
  };
  const onDragLeave = (event: React.DragEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropActive(false);
  };
  const onDrop = (event: React.DragEvent<HTMLDivElement>) => {
    setDropActive(false);
    if (!hasDraggedFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    const images = Array.from(event.dataTransfer.files).filter(isImageFile);
    if (!images.length) { useStore.getState().notify('请拖入本地图片文件（如 PNG、JPEG 或 WebP）。', 'error'); return; }
    const rect = canvasRef.current!.getBoundingClientRect();
    void addImageCards(images, { x: Math.round((event.clientX - rect.left - pan.x) / zoom - 20), y: Math.round((event.clientY - rect.top - pan.y) / zoom - 20) });
  };
  const onDoubleClick = (event: React.MouseEvent) => {
    if ((event.target as Element).closest('[data-card],.board-links,.board__context-menu')) return;
    const rect = canvasRef.current!.getBoundingClientRect();
    const id = useStore.getState().addBeat((event.clientX - rect.left - pan.x) / zoom, (event.clientY - rect.top - pan.y) / zoom);
    selectCard(`beat:${id}`);
  };
  const onContextMenu = (event: React.MouseEvent) => {
    if (isTextTarget(event.target)) return;
    const card = (event.target as Element).closest<HTMLElement>('[data-card]');
    const line = (event.target as Element).closest<SVGElement>('[data-link-id]');
    if (!card && !line) return;
    event.preventDefault(); const rect = canvasRef.current!.getBoundingClientRect();
    const position = { x: Math.max(8, Math.min(event.clientX - rect.left, rect.width - 230)), y: Math.max(8, Math.min(event.clientY - rect.top, rect.height - 130)) };
    if (line?.dataset.linkId) {
      selectLink(line.dataset.linkId); setContextMenu({ ...position, ids: [], linkId: line.dataset.linkId });
    } else if (card) {
      const id = `${card.dataset.drag ? 'scene' : 'beat'}:${card.dataset.id}`;
      const ids = visibleSelected.includes(id) ? visibleSelected : [id];
      useStore.getState().setSelectedIds(ids); setSelectedLink(null); setContextMenu({ ...position, ids }); focusCanvas();
    }
  };

  const selectedBeat = visibleSelected.length === 1 && visibleSelected[0].startsWith('beat:') ? project.beats.find((beat) => `beat:${beat.id}` === visibleSelected[0]) : null;
  const selectedScene = visibleSelected.length === 1 && visibleSelected[0].startsWith('scene:') ? scenes.find((scene) => `scene:${scene.elementId}` === visibleSelected[0]) : null;
  const menuDeleteLabel = contextMenu?.linkId ? '删除连线' : contextMenu?.ids.some((id) => id.startsWith('scene:'))
    ? contextMenu.ids.length === 1 ? '删除整场' : '删除所选（含整场）' : contextMenu?.ids.length === 1 ? '删除卡片' : '删除所选';
  const canvasRect = marquee ? canvasRef.current?.getBoundingClientRect() : undefined;
  const cardActions = useStableActions<BoardCardActions>({
    select: selectCard,
    resizeStart: startResize,
    linkStart: startLink,
    openScene: (elementId) => { useStore.getState().setView('write'); useStore.getState().requestFocus(elementId, 'start'); },
  });
  const chosen = new Set(visibleSelected);

  const draftFrom = linkDraft ? layoutMap.get(linkDraft.from) : undefined;
  return <div className="board board--polished board--workspace" data-linking={linkDraft ? 'on' : 'off'} data-snap={snap ? 'on' : 'off'} data-selected-link={selectedLink || ''}>
    <div className="board__bar">
      <div className="board__subtabs" role="tablist" aria-label="自由板显示范围">
        {([['both', '总览'], ['scenes', '场景板'], ['beats', '灵感板']] as const).map(([value, label]) =>
          <button key={value} role="tab" aria-selected={filter === value} className={filter === value ? 'is-active' : ''} onClick={() => changeFilter(value)}>{label}</button>)}
      </div>
      <span className="board__selection-status" aria-live="polite">{linkDraft ? linkDraft.target ? '松开即连线' : '拖到另一张卡片上' : selectedLink ? '已选关系线 · 双击写说明 · Delete 删除' : visibleSelected.length ? `已选 ${visibleSelected.length}` : ''}</span>
      {!!visibleSelected.length && !linkDraft && <div className="board__selection-tools" role="group" aria-label="所选卡片设置">
        <div className="board__color-bar" aria-label="所选卡片颜色">{CARD_COLORS.map((color, index) => <button key={color} aria-label={`卡片颜色 ${index + 1}`} style={{ background: color }}
          onClick={() => useStore.getState().setBoardCardColors(visibleSelected, color)} />)}</div>
        {selectedScene && <select className="board__status" aria-label={`第 ${selectedScene.number} 场修改状态`} value={selectedScene.revisionStatus || ''}
          onChange={(event) => useStore.getState().commitReviewSceneMeta(selectedScene.elementId, { revisionStatus: event.target.value ? event.target.value as NonNullable<Scene['revisionStatus']> : undefined }, documentEpoch)}>
          <option value="">未标记</option><option value="todo">待修改</option><option value="revising">修改中</option><option value="done">已确认</option>
        </select>}
        {selectedBeat && <select className="board__association" aria-label="关联到场景" value={selectedBeat.sceneId || ''} onChange={(e) => useStore.getState().linkBeat(selectedBeat.id, e.target.value || undefined)}>
          <option value="">未关联场景</option>{scenes.map((scene) => <option key={scene.id} value={scene.id}>第 {scene.number} 场 · {scene.title || scene.heading || '场景标题'}</option>)}
        </select>}
        {visibleSelected.length === 2 && <button className="btn board__connect" title="连接这两张卡片（L）" onClick={() => connectCards(visibleSelected[0], visibleSelected[1])}>连线</button>}
      </div>}
      <div className="board__actions">
        <div className="board__zoom" role="group" aria-label="自由板缩放">
          <button className="board__zoom-step" aria-label="缩小自由板" title="缩小" onClick={() => zoomTo(Math.round((zoom - .1) * 10) / 10)}>−</button>
          <ZoomInput zoom={zoom} onCommit={zoomTo} />
          <button className="board__zoom-step" aria-label="放大自由板" title="放大" onClick={() => zoomTo(Math.round((zoom + .1) * 10) / 10)}>+</button>
        </div>
        <details ref={addMenuRef} className="board__dropdown"><summary className="btn--primary" aria-label="新增卡片">+ 新增</summary>
          <div className="board__menu"><button onClick={addScene}>场景卡</button><button onClick={() => addCard('beat')}>灵感卡</button><button onClick={() => addCard('sound')}>声音卡</button><button onClick={addImage}>图片卡</button></div>
        </details>
        <details ref={viewMenuRef} className="board__dropdown"><summary aria-label="视图设置">视图</summary>
          <div className="board__menu">
            <label><input type="checkbox" aria-label="显示网格" checked={showGrid} onChange={(e) => setShowGrid(e.target.checked)} />显示网格</label>
            <label><input type="checkbox" aria-label="磁吸网格" checked={snap} onChange={(e) => setSnap(e.target.checked)} />磁吸网格 · Alt 暂停</label>
            <hr /><button onClick={() => { glideViewport({ x: 0, y: 0 }, 1); if (viewMenuRef.current) viewMenuRef.current.open = false; }}>重置视图</button>
          </div>
        </details>
      </div>
    </div>
    <div ref={canvasRef} className={`board__canvas${dropActive ? ' is-image-drop-target' : ''}`} tabIndex={-1} aria-label="自由板画布" data-grid={showGrid ? 'on' : 'off'} data-panning={spaceHeld ? 'on' : 'off'} data-gesture={panning ? 'pan' : undefined}
      onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}
      style={{ backgroundSize: `${BOARD_GRID_SIZE * zoom}px ${BOARD_GRID_SIZE * zoom}px`, backgroundPosition: `${pan.x}px ${pan.y}px` }}
      onWheel={onWheel} onMouseDownCapture={onMouseDownCapture} onMouseDown={onMouseDown} onDoubleClick={onDoubleClick} onContextMenu={onContextMenu}>
      <div ref={worldRef} className="board__world" style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}>
        <BoardLinks links={links} layouts={layoutMap} selectedLink={selectedLink} zoom={zoom} onSelect={selectLink} onFinish={focusCanvas} />
        {linkDraft && draftFrom && <svg className="board-links board-links--draft" aria-hidden="true"><path className="board-link__draft"
          d={`M ${draftFrom.x + draftFrom.w} ${draftFrom.y + draftFrom.h / 2} L ${linkDraft.x} ${linkDraft.y}`} vectorEffect="non-scaling-stroke" /></svg>}
        {filter !== 'beats' && scenes.map((scene) => <SceneCard key={scene.elementId} scene={scene} layout={layoutMap.get(`scene:${scene.elementId}`)!}
          selected={chosen.has(`scene:${scene.elementId}`)} linking={linkDraft?.target === `scene:${scene.elementId}`} snapping={snapping && chosen.has(`scene:${scene.elementId}`)}
          actions={cardActions} />)}
        {filter !== 'scenes' && project.beats.map((beat) => <BeatCard key={beat.id} beat={beat} layout={layoutMap.get(`beat:${beat.id}`)!}
          selected={chosen.has(`beat:${beat.id}`)} linking={linkDraft?.target === `beat:${beat.id}`} snapping={snapping && chosen.has(`beat:${beat.id}`)}
          actions={cardActions} />)}
      </div>
      {marquee && <div className="board__marquee" style={{ left: Math.min(marquee.sx, marquee.ex) - (canvasRect?.left || 0), top: Math.min(marquee.sy, marquee.ey) - (canvasRect?.top || 0), width: Math.abs(marquee.ex - marquee.sx), height: Math.abs(marquee.ey - marquee.sy) }} />}
      {contextMenu && <div className="board__context-menu" role="menu" style={{ left: contextMenu.x, top: contextMenu.y }} onMouseDown={stopMouse} onDoubleClick={stopMouse}>
        {!contextMenu.linkId && contextMenu.ids.length === 2 && <button role="menuitem" onClick={() => { connectCards(contextMenu.ids[0], contextMenu.ids[1]); setContextMenu(null); }}>连接这两张卡片</button>}
        <button role="menuitem" className="is-danger" onClick={() => { if (contextMenu.linkId) { useStore.getState().deleteBoardLink(contextMenu.linkId); setSelectedLink(null); } else deleteCards(contextMenu.ids); setContextMenu(null); }}>{menuDeleteLabel}</button>
      </div>}
      <div className="board__hint">鼠标移到卡片右上角会出现圆点，拖到另一张卡片即可连线 · Shift 多选 · Delete 删除 · 空格拖动画布</div>
    </div>
  </div>;
}

/** 可直接输入的缩放比例（40%–200%）；Enter 或失焦生效，Esc 还原。 */
function ZoomInput({ zoom, onCommit }: { zoom: number; onCommit: (zoom: number) => void }) {
  const shown = `${Math.round(zoom * 100)}%`;
  const [draft, setDraft] = useState(shown);
  const editing = useRef(false);
  const cancelled = useRef(false);
  useEffect(() => { if (!editing.current) setDraft(shown); }, [shown]);
  const commit = () => {
    editing.current = false;
    if (cancelled.current) { cancelled.current = false; setDraft(shown); return; }
    const value = parseFloat(draft.replace(/[^\d.]/g, ''));
    if (Number.isFinite(value) && value > 0) onCommit(value / 100);
    setDraft(`${Math.round(clampZoom(Number.isFinite(value) && value > 0 ? value / 100 : zoom) * 100)}%`);
  };
  return <input className="board__zoom-input" aria-label="自由板缩放比例" title="输入缩放比例（40%–200%），Enter 确认" inputMode="numeric" value={draft}
    onFocus={(event) => { editing.current = true; event.currentTarget.select(); }}
    onChange={(event) => setDraft(event.target.value)} onBlur={commit}
    onKeyDown={(event) => {
      event.stopPropagation();
      if (event.nativeEvent.isComposing) return;
      if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); }
      if (event.key === 'Escape') { event.preventDefault(); cancelled.current = true; event.currentTarget.blur(); }
    }} />;
}
