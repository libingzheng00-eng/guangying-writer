import { useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { motionAllowed, MOTION_EASE } from '../../utils/motion';

const PROGRESS_COLLAPSED_KEY = 'guangying:progress-collapsed';

/** 进度栏可像侧栏一样收起；只是本机界面偏好，不写入工程。收放时稿纸跟着一起滑，不突然跳一截。 */
export function useProgressCollapsed(editor: RefObject<HTMLElement>): [boolean, (collapsed: boolean) => void] {
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem(PROGRESS_COLLAPSED_KEY) === '1'; } catch { return false; }
  });
  const apply = (next: boolean) => {
    setCollapsed(next);
    try { localStorage.setItem(PROGRESS_COLLAPSED_KEY, next ? '1' : '0'); } catch { /* 偏好未保存不影响写作 */ }
  };
  const toggle = (next: boolean) => {
    const host = editor.current;
    const parts = () => [host?.querySelector<HTMLElement>('.write-progress'), host?.querySelector<HTMLElement>('.editor__scroll')] as const;
    if (!host || !motionAllowed()) { apply(next); return; }
    if (!next) flushSync(() => apply(false));
    const [bar, page] = parts();
    if (!bar || !page) { apply(next); return; }
    const away = `translateY(${-bar.offsetHeight}px)`;
    const frames = next ? [{ transform: 'none' }, { transform: away }] : [{ transform: away }, { transform: 'none' }];
    const moves = [bar, page].map((node) => node.animate(frames, { duration: 200, easing: MOTION_EASE, fill: next ? 'forwards' : 'none' }));
    // 收起：先滑走，再真的拿掉；那一刻画面已经在最后的位置，不会再动一下。
    if (next) moves[0].onfinish = () => { flushSync(() => apply(true)); moves.forEach((move) => move.cancel()); };
  };
  return [collapsed, toggle];
}
