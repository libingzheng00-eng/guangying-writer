import { flushSync } from 'react-dom';

/** 界面动画统一用这条曲线：起步快、收尾稳。与 motion.css 里的 --motion-ease 相同。 */
export const MOTION_EASE = 'cubic-bezier(.2, .8, .2, 1)';

/** 系统要求减少动态效果，或环境不支持动画时，一律直接到位。 */
export function motionAllowed(): boolean {
  return typeof document.body.animate === 'function' && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

/** 内容原地换了一批（换人物、换筛选、翻页）：新内容淡进来，看得出已经换过。 */
export function fadeIn(node: Element | null | undefined) {
  if (node && motionAllowed()) node.animate([{ opacity: .3 }, { opacity: 1 }], { duration: 160, easing: 'ease-out' });
}

const resizing = new WeakMap<HTMLElement, Animation[]>();

/** 弹窗里换页签：标题和页签停在原处，下沿滑到新的高度，新内容淡进来。 */
export function switchTab(modal: HTMLElement | null, change: () => void) {
  const body = modal?.querySelector('.modal__body');
  if (!modal || !body || !motionAllowed()) { change(); return; }
  const from = modal.offsetHeight;
  flushSync(change);
  // 连着换几个页签时，上一段伸缩还在半路：先停掉它才量得到新内容真正的高度，再从眼前的位置接着滑。
  resizing.get(modal)?.forEach((motion) => motion.cancel());
  const to = modal.offsetHeight;
  if (from !== to) {
    const timing = { duration: 200, easing: MOTION_EASE };
    resizing.set(modal, [
      modal.animate([{ height: `${from}px` }, { height: `${to}px` }], timing),
      // 伸缩途中内容暂时比弹窗高，不能闪出一条滚动条。
      body.animate([{ overflowY: 'hidden' }, { overflowY: 'hidden' }], timing),
    ]);
  }
  body.querySelectorAll('.tabs ~ *, [role="tabpanel"]').forEach(fadeIn);
}

/**
 * 滚到指定位置。近处平滑滚过去；隔得远时先落到旁边再滑进来，
 * 不让几十页内容在眼前一闪而过，也不用等它滚完。
 */
export function glideScroll(host: HTMLElement, top: number) {
  const goal = Math.max(0, Math.min(top, host.scrollHeight - host.clientHeight));
  if (!motionAllowed()) { host.scrollTop = goal; return; }
  const distance = goal - host.scrollTop;
  if (Math.abs(distance) > host.clientHeight * 1.5) host.scrollTop = goal - Math.sign(distance) * host.clientHeight * .35;
  host.scrollTo({ top: goal, behavior: 'smooth' });
}

/** 让一项完整地出现在画面里；已经看得见就不动。 */
export function revealIn(host: HTMLElement, node: Element) {
  const view = host.getBoundingClientRect(), box = node.getBoundingClientRect();
  if (box.top >= view.top && box.bottom <= view.bottom) return;
  glideScroll(host, host.scrollTop + box.top - view.top - Math.max(16, (view.height - box.height) / 2));
}

/** 删掉一张卡片：当场拿掉，原处留一张影子淡出。 */
export function removeWithFade(nodes: Iterable<HTMLElement | null | undefined>, remove: () => void) {
  if (!motionAllowed()) { remove(); return; }
  const leave = Array.from(nodes).flatMap((node) => node ? [leaveCopyOf(node)] : []);
  flushSync(remove);
  leave.forEach((fade) => fade());
}

/** 整个界面一起换样子（日间 / 夜间）：旧画面溶成新画面，而不是闪一下。 */
export function dissolve(change: () => void) {
  if (typeof document.startViewTransition !== 'function' || !motionAllowed()) { change(); return; }
  document.startViewTransition(() => { flushSync(change); });
}

/** 提示淡出所用的时间，与 motion.css 的 toast-out 相同。 */
export const TOAST_LEAVE_MS = 180;

/** 提示停留多久：短句 3.2 秒，长句按每秒约 6 个字留够阅读时间，最长 9 秒。 */
export const toastDuration = (text: string) => Math.min(9000, Math.max(3200, text.length * 160));

const LEAVE_MS = 130;
/** 内容特别多的工作台只让背后的暗色淡出，不为一个动画再造上千个节点。 */
const COPY_LIMIT = 1500;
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
    const originals = Array.from(node.querySelectorAll('*'));
    const whole = originals.length <= COPY_LIMIT;
    // 滚动位置只在拿掉之前读得到。收起来的内容读一次就要排一次版，几千个加起来会停半秒，所以只在要抄内容时读。
    const scrolled = whole && node.isConnected ? originals.map((item) => item.scrollTop) : [];
    // 等这一次更新做完再看：真的拿掉了才留影子。
    queueMicrotask(() => {
      if (node.isConnected || !parent?.isConnected) return;
      const copy = node.cloneNode(whole) as HTMLElement;
      const copies = Array.from(copy.querySelectorAll('*'));
      for (const item of [copy, ...copies]) for (const mark of LIVE_MARKS) item.removeAttribute(mark);
      copy.classList.add('leaving-copy');
      copy.setAttribute('inert', '');
      copy.setAttribute('aria-hidden', 'true');
      copy.dataset.exportExclude = '';
      parent.append(copy);
      copies.forEach((item, index) => {
        if (scrolled[index]) item.scrollTop = scrolled[index];
        // cloneNode 会带走输入框里正在填的字，唯独下拉框会退回第一项。
        if (item.matches('select')) (item as HTMLSelectElement).value = (originals[index] as HTMLSelectElement).value;
      });
      const animation = copy.animate([{ opacity: 1 }, { opacity: 0 }], { duration: LEAVE_MS, easing: 'ease-out', fill: 'forwards' });
      animation.onfinish = animation.oncancel = () => copy.remove();
    });
  };
}
