import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import type { ScriptProject } from '../model/types';
import { useStore } from '../store/store';
import { boxesOf, glideFrom, type Boxes, type GlideGroup } from '../utils/glide';
import { motionAllowed } from '../utils/motion';

/** 各场的先后和归幕有没有变。打字、写简介、改颜色都不算，逐字输入时只是扫一遍列表。 */
export function sceneOrderChanged(before: ScriptProject, after: ScriptProject): boolean {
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
 * 剧本改变的那一刻先记下旧位置，界面更新后再量新位置；打字、滚动、改窗口大小都不测量。
 * @param shown 这一次画出来的是哪一版剧本（有的列表会比商店晚一步更新）
 * @param changed 这次改动会不会让位置变
 * @returns 放下拖动的项之前，先登记它们的编号
 */
export function useReorderMotion(
  container: RefObject<HTMLElement>, group: GlideGroup, shown: ScriptProject,
  changed: (before: ScriptProject, after: ScriptProject) => boolean = sceneOrderChanged,
): (keys: readonly unknown[]) => void {
  const pending = useRef<{ from: Boxes; project: ScriptProject } | null>(null);
  const running = useRef<Animation[]>([]);
  const dropped = useRef<ReadonlySet<unknown>>(new Set());
  const latest = useRef({ group, changed });
  latest.current = { group, changed };

  useEffect(() => useStore.subscribe((state, previous) => {
    if (state.project === previous.project) return;
    const waiting = pending.current?.project === previous.project ? pending.current : null;
    pending.current = null;
    if (!container.current || state.documentEpoch !== previous.documentEpoch || !motionAllowed()) return;
    // 上一次改动还没画出来又改了一次：旧位置还是那时记下的。
    if (waiting) pending.current = { from: waiting.from, project: state.project };
    else if (latest.current.changed(previous.project, state.project)) pending.current = { from: boxesOf(container.current, latest.current.group), project: state.project };
  }), [container]);

  useLayoutEffect(() => {
    const change = pending.current, root = container.current;
    if (!change || !root || change.project !== shown) return;
    pending.current = null;
    // 上一次还没滑完就又动了：旧位置记的是半路上的样子，先停掉再量新位置。
    running.current.forEach((animation) => animation.cancel());
    running.current = glideFrom(root, latest.current.group, change.from, dropped.current);
    dropped.current = new Set();
  });

  return (keys) => { dropped.current = new Set(keys); };
}
