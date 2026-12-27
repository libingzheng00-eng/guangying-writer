import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import type { ScriptProject } from '../model/types';
import { useStore } from '../store/store';
import { motionAllowed, MOTION_EASE } from '../utils/motion';

/** 各场的先后和归幕有没有变。打字、写简介、改颜色都不算，逐字输入时只是扫一遍列表。 */
function sceneOrderChanged(before: ScriptProject, after: ScriptProject): boolean {
  if (before.elements !== after.elements) {
    const headings = (project: ScriptProject) => project.elements.filter((el) => el.type === 'scene_heading');
    const old = headings(before), next = headings(after);
    if (old.length !== next.length || old.some((el, index) => el.id !== next[index].id)) return true;
  }
  if (before.sceneMeta === after.sceneMeta) return false;
  const acts = (project: ScriptProject) => new Map(project.sceneMeta.map((meta) => [meta.elementId, meta.actId || '']));
  const old = acts(before), next = acts(after);
  for (const [id, act] of next) if ((old.get(id) || '') !== act) return true;
  return false;
}

/**
 * 场次换了位置（拖放、上移下移、归幕、撤销）之后，每一项从原来的地方滑到新地方，一眼看得出谁去了哪里。
 * 剧本改变的那一刻先记下旧位置，界面更新后再量新位置，只给画面里真正挪动的几项做位移；
 * 打字、滚动、改窗口大小都不测量。刚用鼠标放下的那张本来就在手里，只在新位置轻轻落定，不再从老地方飞一遍。
 * @param attribute 每一项身上记着场次编号的属性名
 * @returns 放下拖动的场次前先登记它们的编号
 */
export function useReorderMotion(container: RefObject<HTMLElement>, attribute: string): (ids: readonly string[]) => void {
  const pending = useRef<{ from: Map<string, DOMRect>; until: number } | null>(null);
  const running = useRef<Animation[]>([]);
  const dropped = useRef<ReadonlySet<string>>(new Set());

  useEffect(() => useStore.subscribe((state, previous) => {
    if (state.project === previous.project || !container.current || !motionAllowed()) return;
    if (state.documentEpoch !== previous.documentEpoch) { pending.current = null; return; }
    if (!sceneOrderChanged(previous.project, state.project)) return;
    const from = new Map<string, DOMRect>();
    container.current.querySelectorAll<HTMLElement>(`[${attribute}]`).forEach((node) => from.set(node.getAttribute(attribute)!, node.getBoundingClientRect()));
    pending.current = { from, until: performance.now() + 1000 };
  }), [container, attribute]);

  // 列表可能比剧本晚一两次更新才换顺序，所以每次更新后都看一眼，直到真的有东西挪了位置。
  useLayoutEffect(() => {
    const change = pending.current, root = container.current;
    if (!change || !root) return;
    if (performance.now() > change.until) { pending.current = null; return; }
    running.current.forEach((animation) => animation.cancel());
    running.current = [];
    const moved = Array.from(root.querySelectorAll<HTMLElement>(`[${attribute}]`), (node) => {
      const id = node.getAttribute(attribute)!;
      return { node, id, from: change.from.get(id), to: node.getBoundingClientRect() };
    }).filter(({ from, to }) => !from || from.left !== to.left || from.top !== to.top);
    if (!moved.length) return;
    pending.current = null;
    const view = root.getBoundingClientRect();
    const seen = (box: DOMRect | undefined) => !!box && box.bottom > view.top - 80 && box.top < view.bottom + 80;
    for (const { node, id, from, to } of moved) {
      if (!seen(from) && !seen(to)) continue;
      const settle = !from || dropped.current.has(id) || Math.abs(from.top - to.top) > view.height;
      running.current.push(node.animate(
        settle ? [{ opacity: .4, scale: '.97' }, { opacity: 1, scale: '1' }]
          : [{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)` }, { transform: 'none' }],
        { duration: 220, easing: MOTION_EASE },
      ));
    }
    dropped.current = new Set();
  });

  return (ids) => { dropped.current = new Set(ids); };
}
