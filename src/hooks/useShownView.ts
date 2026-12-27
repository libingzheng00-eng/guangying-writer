import { useDeferredValue, useMemo } from 'react';
import { useStore } from '../store/store';

/**
 * 真正画在屏幕上的视图。点视图按钮时，按钮在当前这一帧先亮起来，新视图在后台分段准备好再换上，
 * 期间界面照样响应点击和按键。以下三种情况不等，直接换：导出要立刻拿到指定的视图；
 * 打开了另一部剧本；从启动页进来（之前没有显示过任何视图）。
 */
export function useShownView(homeOpen: boolean) {
  const view = useStore((s) => s.view);
  const epoch = useStore((s) => s.documentEpoch);
  const exporting = useStore((s) => s.pdfExportMode !== null);
  const target = useMemo(() => ({ view, epoch, homeOpen }), [view, epoch, homeOpen]);
  const ready = useDeferredValue(target);
  return exporting || ready.epoch !== epoch || ready.homeOpen !== homeOpen ? view : ready.view;
}
