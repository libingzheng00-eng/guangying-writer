import { flushSync } from 'react-dom';
import { motionAllowed, MOTION_EASE } from './motion';

/** 一组会挪动的项：怎么找到它们，怎么认出“还是它”（换过节点的用编号，节点不换的就用节点自己）。 */
export interface GlideGroup {
  selector: string;
  keyOf?: (node: HTMLElement) => unknown;
  /** 这些项画在哪张会平移、缩放的画布上；位置按画布自己的坐标算，画布同时在动也不会误判。 */
  canvas?: { selector: string; zoom: number };
  /** 连着这些项的东西（关系线）：它们不会跟着滑，项一动就先隐去，再在新位置淡出来，不抢在卡片前面到。 */
  attached?: (moved: ReadonlySet<unknown>) => Iterable<Element>;
}
interface Box { x: number; y: number; top: number; bottom: number }
export type Boxes = Map<unknown, Box>;

const itemsOf = (root: HTMLElement, group: GlideGroup) => Array.from(root.querySelectorAll<HTMLElement>(group.selector));
const keyIn = (group: GlideGroup, node: HTMLElement) => group.keyOf ? group.keyOf(node) : node;
function measure(root: HTMLElement, group: GlideGroup): (node: HTMLElement) => Box {
  const canvas = group.canvas && root.querySelector(group.canvas.selector)?.getBoundingClientRect();
  const left = canvas?.left ?? 0, top = canvas?.top ?? 0, zoom = group.canvas?.zoom || 1;
  return (node) => {
    const box = node.getBoundingClientRect();
    return { x: (box.left - left) / zoom, y: (box.top - top) / zoom, top: box.top, bottom: box.bottom };
  };
}

/** 改变之前，先记下每一项在哪里。 */
export function boxesOf(root: HTMLElement, group: GlideGroup): Boxes {
  const boxOf = measure(root, group);
  return new Map(itemsOf(root, group).map((node) => [keyIn(group, node), boxOf(node)]));
}

/**
 * 改变之后，位置变了的项从原处滑到新地方；新出现的、一下子挪出一屏的，在原地淡入。
 * 只动画面里看得见的几项，别的直接到位。项里面还有项时，跟着外层走的那段不重复计算。
 * @param dropped 刚用鼠标放下的：本来就在手里，只在新位置轻轻落定，不从老地方再飞一遍
 * @returns 开始了的动画
 */
export function glideFrom(root: HTMLElement, group: GlideGroup, before: Boxes, dropped?: ReadonlySet<unknown>): Animation[] {
  const view = root.getBoundingClientRect();
  const seen = (box: Box | undefined) => !!box && box.bottom > view.top - 80 && box.top < view.bottom + 80;
  const boxOf = measure(root, group);
  // 先全部量完再开始动画，免得一边量一边改，让浏览器反复排版。
  const items = itemsOf(root, group).map((node) => ({ node, key: keyIn(group, node), to: boxOf(node) }));
  const shifts = new Map<Element, { x: number; y: number }>();
  const moved = new Set<unknown>();
  const animations: Animation[] = [];
  for (const { node, key, to } of items) {
    const from = before.get(key);
    const own = from ? { x: from.x - to.x, y: from.y - to.y } : { x: 0, y: 0 };
    shifts.set(node, own);
    const outer = shifts.get(node.parentElement?.closest(group.selector) as Element);
    const x = own.x - (outer?.x ?? 0), y = own.y - (outer?.y ?? 0);
    if (from && Math.abs(x) < 1 && Math.abs(y) < 1) continue;
    if (!seen(from) && !seen(to)) continue;
    const settles = !from || dropped?.has(key) || Math.abs(y) > view.height;
    moved.add(key);
    animations.push(node.animate(
      settles ? [{ opacity: .4, scale: '.97' }, { opacity: 1, scale: '1' }]
        : [{ transform: `translate(${x}px, ${y}px)` }, { transform: 'none' }],
      { duration: 220, easing: MOTION_EASE },
    ));
  }
  if (moved.size && group.attached) for (const node of group.attached(moved)) animations.push(node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: 'ease-in' }));
  return animations;
}

/**
 * 点一下就让界面多出、收起一块时用：先记位置，立刻更新界面，再让被推开的部分滑过去。
 * 动画不可用时就是直接更新。
 */
export function glideWhile(root: HTMLElement | null, group: GlideGroup, change: () => void) {
  if (!root || !motionAllowed()) { change(); return; }
  const before = boxesOf(root, group);
  flushSync(change);
  glideFrom(root, group, before);
}
