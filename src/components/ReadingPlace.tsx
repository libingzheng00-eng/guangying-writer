import { Component, type RefObject } from 'react';
import { motionAllowed, MOTION_EASE } from '../utils/motion';

interface Props {
  /** 滚动的那一层 */
  host: RefObject<HTMLElement>;
  /** 拿来定位的内容，由大到小：预览先找到哪一页，再找页里的哪一段 */
  lines: readonly string[];
  /** 放大缩小时跟着变的那一层 */
  sheets: string;
  /** 看得见就优先守住它：光标所在的段落 */
  prefer?: string;
  zoom: number;
  /** 其余会让整篇重新排版的东西：设置、正文宽度、显示译文…… */
  layout: readonly unknown[];
  /** 换了一部剧本就不必守住原处 */
  epoch: number;
}

interface ReadingPoint {
  node: HTMLElement;
  /** 停在最开头：不滚动，片头多出一张标题页时才看得见它 */
  top: boolean;
  /** 视线落在这一段的几分之几处 */
  ratio: number;
  /** 视线在窗口里的位置；版面变过以后仍停在这里 */
  x: number;
  y: number;
  /** 这一刻画面实际的大小：连着点几下放大时，上一段动画可能还在半路 */
  scale: number;
}

/** 第一项下沿到达这个高度的内容。几千段里只量十几段。 */
function itemAt(nodes: ArrayLike<HTMLElement>, y: number): HTMLElement | undefined {
  let low = 0, high = nodes.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (nodes[middle].getBoundingClientRect().bottom >= y) high = middle; else low = middle + 1;
  }
  return nodes[low];
}

/** 这一层眼前实际缩放到多少。平时没有变换，就是 1。 */
function shownScale(sheet: Element | null): number {
  const transform = sheet && getComputedStyle(sheet).transform;
  return transform && transform !== 'none' ? new DOMMatrixReadOnly(transform).a : 1;
}

/** 画面里正在看的地方：停在最开头就守住开头；光标那一段看得见就用它；否则取画面中间。 */
function readingPoint({ host, lines, sheets, prefer }: Props): ReadingPoint | null {
  const scroller = host.current;
  if (!scroller) return null;
  const view = scroller.getBoundingClientRect();
  const top = scroller.scrollTop < 1, caret = prefer ? scroller.querySelector<HTMLElement>(prefer) : null;
  const caretBox = caret?.getBoundingClientRect();
  let node: HTMLElement | null = null, y = view.top + view.height / 2;
  if (top) node = scroller.querySelector<HTMLElement>(lines[0]);
  else if (caret && caretBox && caretBox.bottom > view.top && caretBox.top < view.bottom) {
    node = caret;
    y = (Math.max(caretBox.top, view.top) + Math.min(caretBox.bottom, view.bottom)) / 2;
  } else for (const line of lines) node = itemAt((node ?? scroller).querySelectorAll<HTMLElement>(line), y) ?? node;
  const box = node?.getBoundingClientRect();
  if (!node || !box?.height) return null;
  if (top) y = box.top;
  return { node, top, ratio: (y - box.top) / box.height, x: box.left + box.width / 2, y, scale: shownScale(node.closest(sheets)) };
}

/**
 * 放大缩小、改字号行距边距、显示译文时，正在看的那一行留在原处；缩放时画面从那里平滑展开。
 * 不管它的话，滚过的像素数不变、内容却变高了：163 页的剧本放大一格，眼前就换成七页以前的内容。
 *
 * 用类组件，是因为只有它能在界面真正改动之前的那一刻看一眼原来的画面。
 */
export class ReadingPlace extends Component<Props> {
  private motions: Animation[] = [];

  getSnapshotBeforeUpdate(previous: Props): ReadingPoint | null {
    const { epoch, zoom, layout } = this.props;
    if (previous.epoch !== epoch) return null;
    return previous.zoom !== zoom || layout.some((value, index) => !Object.is(value, previous.layout[index])) ? readingPoint(this.props) : null;
  }

  componentDidUpdate(previous: Props, _state: unknown, point: ReadingPoint | null) {
    const { zoom, host, sheets } = this.props, scroller = host.current;
    if (!point || !scroller) return;
    // 重新分页后，同一段可能搬到了别的页里。
    const id = point.node.dataset.id;
    const node = point.node.isConnected ? point.node : id ? scroller.querySelector<HTMLElement>(`[data-id="${id}"]`) : null;
    if (!node) return;
    this.motions.forEach((motion) => motion.cancel());
    this.motions = [];
    const whereNow = () => { const box = node.getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height * point.ratio }; };
    if (!point.top) scroller.scrollTop += whereNow().y - point.y;
    if (previous.zoom === zoom || !motionAllowed()) return;
    // 开头和末尾滚不到原处，差的那一截也滑过去。
    const line = whereNow(), start = point.scale * previous.zoom / zoom, view = scroller.getBoundingClientRect();
    // 画面附近的才动。以视线那一点为中心缩放；变换写成合成器认得的样子，不用逐帧重新排版。
    this.motions = Array.from(scroller.querySelectorAll<HTMLElement>(sheets)).flatMap((sheet) => {
      const now = sheet.getBoundingClientRect();
      if (now.bottom < view.top - view.height || now.top > view.bottom + view.height) return [];
      const unit = parseFloat(getComputedStyle(sheet).zoom) || 1;
      const dx = (line.x - now.left - now.width / 2) / unit, dy = (line.y - now.top - now.height / 2) / unit;
      const at = (scale: number, x = 0, y = 0) => ({ transform: `translate(${dx + x / unit}px, ${dy + y / unit}px) scale(${scale}) translate(${-dx}px, ${-dy}px)` });
      return [sheet.animate([at(start, point.x - line.x, point.y - line.y), at(1)], { duration: 200, easing: MOTION_EASE })];
    });
  }

  render() { return null; }
}
