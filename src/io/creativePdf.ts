import { EXPORT_EXCLUDE, FrozenSnapshot } from './frozenSnapshot';
import type { Rest } from '../utils/rest';

/**
 * 创作版 PDF 红线：冻结写作画布的实际排版，不按 A4 重排，不把卡片挪成文末附页。
 * 用已计算的样式保留正文、图片、声音卡的相对坐标，文字仍可搜索/选择。
 * 超长画布只在场景/段落和卡片之外切页；切页只平移整张画布，绝不重排图文。
 */
const MAX_PAGE_PX = 18000;
const PX_TO_MICRONS = 25400 / 96;

export interface CreativeRange { top: number; bottom: number }
export interface CreativeBlock extends CreativeRange { type: string }

/** Keep a heading/cue with its first complete content unit, never the next cue. */
export function creativeKeepRanges(blocks: readonly CreativeBlock[]): CreativeRange[] {
  const follows = new Set(['scene_heading', 'act', 'character', 'parenthetical', 'shot']);
  const ranges: CreativeRange[] = [];
  for (let i = 0; i < blocks.length; i++) {
    if (!follows.has(blocks[i].type)) continue;
    let bottom = blocks[i].bottom;
    for (let j = i + 1; j < blocks.length; j++) {
      // An empty scene/cue cannot bind an unrelated following scene or speaker.
      if (blocks[j].type === 'scene_heading' || blocks[j].type === 'act' ||
          (blocks[j].type === 'character' && ['character', 'parenthetical'].includes(blocks[i].type))) break;
      bottom = Math.max(bottom, blocks[j].bottom);
      if (blocks[j].type === 'note') continue;
      if (!follows.has(blocks[j].type)) break;
    }
    if (bottom > blocks[i].bottom) ranges.push({ top: blocks[i].top, bottom });
  }
  return ranges;
}

/** 首尾相接的两段，浏览器量出来可能差不到半个像素；不算切到。 */
const TOUCHING_PX = 0.5;

/** Only translates cut boundaries; never moves or resizes any source object. */
export function creativePageCuts(height: number, forbidden: readonly CreativeRange[], maxPage = MAX_PAGE_PX): number[] {
  const cuts = [0];
  while (cuts[cuts.length - 1] + maxPage < height) {
    const start = cuts[cuts.length - 1];
    let edge = start + maxPage;
    for (;;) {
      const overlaps = forbidden.filter(range => range.top < edge && range.bottom - edge > TOUCHING_PX);
      if (!overlaps.length) break;
      edge = Math.min(...overlaps.map(range => range.top));
    }
    // 排版位置大多带小数，取整要留到最后。中途取整，切口就会落进上一场末尾不到一个像素，
    // 于是一场一场往回退：长剧本要么切得过短，要么整个导不出来。
    const end = Math.floor(edge);
    if (end <= start) throw new Error('存在超长且无法完整放入一页的图文组合，请缩短该段或调整卡片后导出。');
    cuts.push(end);
  }
  cuts.push(height);
  return cuts;
}

/** 稿纸和素材卡层，以及它们里面各有一个量好位置的东西：一段、一行场次标题、一组双列、一张卡。 */
const LAYER = '.script-flow, .writing-material-layer';
const PIECE = '.sc-el, .sc-scene-row, .sc-dual-row, .writing-material-card';
/** 阴影和修订色条会画到框外一点，离切口这么近的两张都写。 */
const PIECE_MARGIN_PX = 240;
type Piece = string | (CreativeRange & { html: string });

/**
 * 稿纸外面那圈柔影。打印程序把带模糊的影子整张算成图片，稿纸一张就有一万多像素高：
 * 五十页的剧本要多等五秒，文件也大一倍。影子只在纸外一圈看得见，所以沿四边各开一个小窗，
 * 窗里画同一张纸的同一个影子，看上去一样，要算的只剩窄窄四条。
 */
function paperShadow({ boxShadow, borderRadius }: CSSStyleDeclaration, box: { left: number; top: number; width: number; height: number }): string {
  const lengths = (boxShadow || '').split(/,(?![^(]*\))/).map(shadow => (shadow.match(/-?[\d.]+px/g) || []).map(parseFloat));
  if (boxShadow.includes('inset') || lengths.some(values => values.length !== 4)) return '';
  const reach = Math.ceil(Math.max(...lengths.map(([x, y, blur, spread]) => Math.max(Math.abs(x), Math.abs(y)) + blur * 1.5 + spread))) + 1;
  const { left, top, width, height } = box;
  const windows = [
    [left - reach, top - reach, reach, height + 2 * reach], [left + width, top - reach, reach, height + 2 * reach],
    [left, top - reach, width, reach], [left, top + height, width, reach],
  ];
  return windows.map(([x, y, w, h]) => `<div style="position:absolute;overflow:hidden;left:${x}px;top:${y}px;width:${w}px;height:${h}px"><div style="position:absolute;left:${left - x}px;top:${top - y}px;width:${width}px;height:${height}px;border-radius:${borderRadius};box-shadow:${boxShadow}"></div></div>`).join('');
}

export async function buildCreativePdf(canvas: HTMLElement, rest?: Rest) {
  const origin = canvas.getBoundingClientRect();
  const privateParts = canvas.querySelector(EXPORT_EXCLUDE) !== null;
  const printable = (selector: string, within: HTMLElement = canvas) => Array.from(within.querySelectorAll<HTMLElement>(selector))
    .filter(node => !privateParts || !node.closest(EXPORT_EXCLUDE));
  // 位置一次量完：后面分段抄写时，滚动或拖动不会让前后对不上。
  const measured = new Map<HTMLElement, DOMRect>();
  const rectOf = (node: HTMLElement) => {
    let rect = measured.get(node);
    if (!rect) measured.set(node, rect = node.getBoundingClientRect());
    return rect;
  };
  printable(`${LAYER}, ${PIECE}, .titlepage-card`).forEach(rectOf);
  const rangeOf = (node: HTMLElement): CreativeRange => {
    const rect = rectOf(node);
    return { top: rect.top - origin.top, bottom: rect.bottom - origin.top };
  };
  const content = printable('.script-flow, .titlepage-card, .writing-material-card');
  const width = Math.ceil(Math.max(origin.width, ...content.map(node => rectOf(node).right - origin.left + 16)));
  const height = Math.ceil(Math.max(200, ...content.map(node => rangeOf(node).bottom + 24)));
  if (width > MAX_PAGE_PX) throw new Error('画布过宽，请将远离正文的素材卡移近后再导出。');
  // 切口最后向下取整。文字末尾是空白，差这不到一个像素没有关系；卡片有边框，要整张留在同一页，不给误差。
  const forbidden = [...printable('.sc-el').map(rangeOf), ...printable('.writing-material-card, .titlepage-card').map(node => {
    const { top, bottom } = rangeOf(node);
    return { top, bottom: Math.ceil(bottom) + TOUCHING_PX };
  })];
  const unitOf = (node: HTMLElement): CreativeBlock => ({ ...rangeOf(node), type: node.dataset.type || 'action' });
  // A heading keeps the opening speaking unit of both columns, not an entire
  // arbitrarily tall dual row. Each column then has independent cue boundaries.
  const bodyUnits = printable('.script-flow .sc-el').filter(node => !node.closest('.sc-dual-row')).map(unitOf);
  for (const row of printable('.script-flow .sc-dual-row')) {
    const { top } = rangeOf(row);
    let bottom = top;
    for (const column of printable('.sc-dual-col', row)) {
      const units = printable('.sc-el', column).map(unitOf);
      if (!units.length) continue;
      const kept = creativeKeepRanges(units);
      forbidden.push(...kept);
      bottom = Math.max(bottom, kept.find(range => range.top === units[0].top)?.bottom ?? units[0].bottom);
    }
    bodyUnits.push({ top, bottom, type: 'dual' });
  }
  bodyUnits.sort((a, b) => a.top - b.top);
  forbidden.push(...creativeKeepRanges(bodyUnits));
  const headings = printable('.sc-el[data-type="scene_heading"]').map(node => rangeOf(node).top);
  // 优先把完整场景和旁边的卡片放在同一张数字长页上。
  for (let i = 0; i < headings.length; i++) {
    const bottom = headings[i + 1] ?? height - 24;
    if (bottom - headings[i] < MAX_PAGE_PX) forbidden.push({ top: headings[i], bottom });
  }
  const cuts = creativePageCuts(height, forbidden);

  const snapshot = new FrozenSnapshot(canvas);
  const sheetBox = snapshot.box(canvas, snapshot.outside)!;
  const written: Piece[] = [];
  for (const child of Array.from(canvas.childNodes)) {
    const layer = child instanceof HTMLElement && child.matches(LAYER) ? child : null;
    const box = layer && snapshot.box(layer, sheetBox.look);
    if (!layer || !box) {
      written.push(snapshot.html(child, sheetBox.look));
      continue;
    }
    // 每一段按量好的位置直接放，不靠前面几千段的高度一段段累加：长稿子越往后也不会越偏，切口两边都对得上。
    // 切成几张长页时，只写进看得见它的那几张。
    const rect = rectOf(layer);
    const style = getComputedStyle(layer);
    const left = rect.left + (parseFloat(style.borderLeftWidth) || 0), top = rect.top + (parseFloat(style.borderTopWidth) || 0);
    const shadow = paperShadow(style, { left: rect.left - origin.left, top: rect.top - origin.top, width: rect.width, height: rect.height });
    written.push(shadow, box.open([style.position === 'static' && 'position:relative', shadow && 'box-shadow:none'].filter(Boolean).join(';')));
    for (const node of printable(PIECE, layer)) {
      const piece = node.parentElement!.closest(PIECE) ? null : snapshot.box(node, box.look);
      if (!piece) continue;
      const place = `position:absolute;left:${rectOf(node).left - left}px;top:${rectOf(node).top - top}px;right:auto;bottom:auto;margin:0`;
      written.push({ ...rangeOf(node), html: piece.open(place) + piece.inner() + piece.close });
      await rest?.();
    }
    written.push(box.close);
  }
  // 写作画布背景来自外层，需一并冻结，避免深色文字/图片卡在导出中失去原背景。
  const background = document.querySelector('.write-bg');
  const backdrop = background ? `;background-image:${getComputedStyle(background).backgroundImage};background-color:${getComputedStyle(document.querySelector('.app-shell')!).backgroundColor}` : '';

  const rules: string[] = [];
  const sheets: string[] = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    const h = cuts[i + 1] - cuts[i];
    const body = written.map(piece => typeof piece === 'string' ? piece
      : piece.bottom > cuts[i] - PIECE_MARGIN_PX && piece.top < cuts[i + 1] + PIECE_MARGIN_PX ? piece.html : '').join('');
    rules.push(`@page sheet${i} { size: ${width}px ${h}px; margin: 0; }`);
    sheets.push(`<section class="export-sheet" style="page:sheet${i};position:relative;width:${width}px;height:${h}px;overflow:hidden;break-after:${i === cuts.length - 2 ? 'auto' : 'page'}">${
      sheetBox.open(`position:absolute;left:0px;top:${-cuts[i]}px;width:${width}px;height:${height}px;min-height:0;margin:0;box-sizing:border-box;overflow:hidden${backdrop}`)}${body}${sheetBox.close}</section>`);
  }
  return {
    mode: 'creative' as const,
    pageSize: { width: Math.ceil(width * PX_TO_MICRONS), height: Math.ceil((cuts[1] - cuts[0]) * PX_TO_MICRONS) },
    html: `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:"><style>html,body{margin:0;padding:0;}*{ -webkit-print-color-adjust:exact;print-color-adjust:exact;} ${rules.join('\n')}\n${snapshot.css}</style></head><body>${sheets.join('\n')}</body></html>`,
  };
}
