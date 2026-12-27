import { useMemo, useRef } from 'react';

type Actions = Record<string, (...args: never[]) => unknown>;

/**
 * 一组身份固定的回调，调用时总是执行最近一次渲染里的实现。
 * 交给 memo 过的卡片使用：父组件因为拖动、选中而重画时，没有变化的卡片不会跟着重画。
 */
export function useStableActions<T extends Actions>(actions: T): T {
  const latest = useRef(actions);
  latest.current = actions;
  return useMemo(() => {
    const stable: Actions = {};
    for (const name of Object.keys(latest.current)) {
      stable[name] = (...args: never[]) => latest.current[name](...args);
    }
    return stable as T;
  }, []);
}
