/** 界面动画统一用这条曲线：起步快、收尾稳。与 motion.css 里的 --motion-ease 相同。 */
export const MOTION_EASE = 'cubic-bezier(.2, .8, .2, 1)';

/** 系统要求减少动态效果，或环境不支持动画时，一律直接到位。 */
export function motionAllowed(): boolean {
  return typeof document.body.animate === 'function' && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

/** 提示淡出所用的时间，与 motion.css 的 toast-out 相同。 */
export const TOAST_LEAVE_MS = 180;

/** 提示停留多久：短句 3.2 秒，长句按每秒约 6 个字留够阅读时间，最长 9 秒。 */
export const toastDuration = (text: string) => Math.min(9000, Math.max(3200, text.length * 160));

const LEAVE_MS = 130;
/** 程序靠这些标记认弹窗、找控件；影子上一个都不能留。 */
const LIVE_MARKS = ['id', 'name', 'role', 'aria-modal', 'aria-live', 'data-modal-autofocus', 'data-project-draft-pending'];

/**
 * 弹窗和菜单关掉时，留一张不能点的影子淡出。真正的弹窗当场就拿掉了：焦点、快捷键、再次打开都不用等动画。
 * 打开时先记下它挂在哪里，返回的函数在关闭时调用。
 */
export function leaveCopyOf(node: HTMLElement): () => void {
  const parent = node.parentElement;
  return () => {
    if (!motionAllowed()) return;
    const scrolled = node.isConnected ? Array.from(node.querySelectorAll('*'), (item) => item.scrollTop) : [];
    // 等这一次更新做完再看：真的拿掉了才留影子。
    queueMicrotask(() => {
      if (node.isConnected || !parent?.isConnected) return;
      const originals = Array.from(node.querySelectorAll('*'));
      // 内容特别多的工作台只让背后的暗色淡出，不为一个动画再造上千个节点。
      const copy = node.cloneNode(originals.length <= 1500) as HTMLElement;
      const copies = Array.from(copy.querySelectorAll('*'));
      for (const item of [copy, ...copies]) for (const mark of LIVE_MARKS) item.removeAttribute(mark);
      copies.forEach((item, index) => {
        // cloneNode 不带走正在填写的内容，抄过去才和刚才看到的一样。
        const original = originals[index] as HTMLInputElement;
        if (item.matches('input, textarea, select')) (item as HTMLInputElement).value = original.value;
        if (item.matches('input')) (item as HTMLInputElement).checked = original.checked;
      });
      copy.classList.add('leaving-copy');
      copy.setAttribute('inert', '');
      copy.setAttribute('aria-hidden', 'true');
      copy.dataset.exportExclude = '';
      parent.append(copy);
      copies.forEach((item, index) => { if (scrolled[index]) item.scrollTop = scrolled[index]; });
      const animation = copy.animate([{ opacity: 1 }, { opacity: 0 }], { duration: LEAVE_MS, easing: 'ease-out', fill: 'forwards' });
      animation.onfinish = animation.oncancel = () => copy.remove();
    });
  };
}
