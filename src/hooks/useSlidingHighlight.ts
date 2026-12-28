import { useLayoutEffect, useRef, type RefObject } from 'react';
import { motionAllowed, MOTION_EASE } from '../utils/motion';

/**
 * 选中的底色从上一个按钮滑到这一个，而不是一处熄灭、另一处亮起。
 * 底色本来就画在选中按钮自己的 ::before 上，位置永远由排版决定；这里只补一段位移动画，
 * 所以改窗口宽度、换字体都不需要重新计算，动画不可用时就是直接切换。
 */
export function useSlidingHighlight(row: RefObject<HTMLElement>) {
  const previous = useRef<HTMLElement | null>(null);
  // 每次更新都看一眼选中的是谁：整排按钮重新出现过（侧栏收起再展开）之后，也从现在这一个滑起。
  useLayoutEffect(() => {
    const active = row.current?.querySelector<HTMLElement>('.is-active') || null;
    const from = previous.current;
    previous.current = active;
    if (!active || !from || from === active || !from.isConnected || !motionAllowed()) return;
    const width = active.offsetWidth;
    if (!width || !from.offsetWidth) return;
    active.animate(
      [{ transform: `translateX(${from.offsetLeft - active.offsetLeft}px) scaleX(${from.offsetWidth / width})` }, { transform: 'none' }],
      { duration: 200, easing: MOTION_EASE, pseudoElement: '::before' },
    );
  });
}
