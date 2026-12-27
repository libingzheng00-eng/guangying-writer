/** 长活儿的歇脚点：还没到时间就立刻返回，到了就先让界面画一帧、处理点击和按键，再接着干。 */
export type Rest = () => Promise<void>;

/**
 * 每连续干满 budget 毫秒歇一次。resumed 在歇完以后调用：这段时间里剧本可能已经改了，由它检查，要停就抛错。
 * 用 MessageChannel 而不用定时器和动画帧：窗口被遮住或最小化时，那两种会被系统放慢甚至停住。
 */
export function createRest(resumed?: () => void, budget = 8): Rest {
  let started = performance.now();
  return async () => {
    if (performance.now() - started < budget) return;
    await new Promise<void>((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => { channel.port1.close(); resolve(); };
      channel.port2.postMessage(null);
    });
    started = performance.now();
    resumed?.();
  };
}
