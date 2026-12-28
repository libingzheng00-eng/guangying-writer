import { startTransition, useEffect, useState } from 'react';

/**
 * 长列表先画第一屏，其余的随后一批一批补上，每批之间把主线程让给输入和滚动。
 * 切到预览、双语这类几千行的页面时，马上就有内容可看可滚，不用等全部画完。
 *
 * 返回现在应该画多少项；resetKey 变化时（换语言、换筛选、换工程）重新从第一屏开始。
 * 要等全部画完才能用的场合（导出 PDF），由调用方看这个数字有没有到齐。
 */
export function useGradualCount(total: number, { first, step, resetKey }: { first: number; step: number; resetKey?: unknown }): number {
  const [state, setState] = useState({ key: resetKey, count: first });
  // 换了一批内容：这一次渲染就按第一屏画，不等下一次更新。
  const count = Object.is(state.key, resetKey) ? state.count : first;
  useEffect(() => {
    if (count >= total) return;
    startTransition(() => setState({ key: resetKey, count: count + step }));
  }, [count, total, step, resetKey]);
  return Math.min(count, total);
}
