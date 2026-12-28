import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { useStore } from '../store/store';
import { motionAllowed, MOTION_EASE } from '../utils/motion';

/** 这一段第一行文字（空行则是光标）现在画在哪里。 */
function lineStart(node: HTMLElement): { x: number; y: number } {
  const range = document.createRange();
  range.selectNodeContents(node);
  const line = range.getClientRects()[0] ?? node.getBoundingClientRect();
  return { x: line.left, y: line.top };
}

/**
 * 换类型（Tab、菜单、撤销）时这一行会换缩进：让它从原来的位置滑过去，眼睛不用重新找光标。
 * 只在正写着的这一段换了类型时量两次位置；只加位移动画，不碰正文、光标和 Tab 的顺序。
 */
export function useIndentMotion(root: RefObject<HTMLElement>, nodeOf: (id: string) => HTMLElement | undefined) {
  const line = useRef<{ id: string; x: number; y: number } | null>(null);
  const running = useRef<Animation | null>(null);
  const find = useRef(nodeOf);
  find.current = nodeOf;

  useEffect(() => useStore.subscribe((state, previous) => {
    const id = state.activeId;
    if (!id || state.project.elements === previous.project.elements || state.documentEpoch !== previous.documentEpoch) return;
    const after = state.project.elements.find((el) => el.id === id);
    const before = after && previous.project.elements.find((el) => el.id === id);
    if (!after || !before || after.type === before.type || !motionAllowed()) return;
    const node = find.current(id);
    if (node) line.current = { id, ...lineStart(node) };
  }), []);

  useLayoutEffect(() => {
    const from = line.current;
    if (!from || !root.current) return;
    line.current = null;
    running.current?.cancel();
    const node = find.current(from.id);
    if (!node) return;
    const to = lineStart(node), x = from.x - to.x, y = from.y - to.y;
    if (Math.abs(x) < 2 && Math.abs(y) < 2) return;
    // 转场靠右、动作占满整行：从远处滑过来时，这一行的底色会伸到稿纸外，窄窗口里还会带着整页左右晃。这种只淡入。
    const box = node.getBoundingClientRect(), page = node.closest('.script-flow')?.getBoundingClientRect();
    const inside = !page || (box.left + x >= page.left && box.right + x <= page.right);
    running.current = node.animate(
      inside ? [{ transform: `translate(${x}px, ${y}px)` }, { transform: 'none' }] : [{ opacity: .3 }, { opacity: 1 }],
      { duration: 130, easing: MOTION_EASE },
    );
  });
}
