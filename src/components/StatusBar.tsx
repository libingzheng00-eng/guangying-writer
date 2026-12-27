import { memo, useDeferredValue, useMemo } from 'react';
import { useStore } from '../store/store';
import { computeStats } from '../model/stats';
import { ELEMENT_META } from '../model/elements';
import { useRecoveryStatus } from '../app/recoveryStatus';

/** 只跟恢复状态走，不随每次按键重画；本地化时间格式很慢，只在时间变了才重算。 */
const RecoveryIndicator = memo(function RecoveryIndicator() {
  const { phase, lastSuccess, error } = useRecoveryStatus();
  const time = useMemo(() => lastSuccess ? new Date(lastSuccess).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : null, [lastSuccess]);
  const label = phase === 'error' ? '恢复点失败' : phase === 'saved' ? `恢复点 ${time}` : phase === 'pending' ? '恢复点待更新' : '恢复点尚未建立';
  return <span className={`statusbar__recovery${phase === 'error' ? ' is-error' : ''}`}
    role={phase === 'error' ? 'alert' : undefined}
    title={error ?? `${time ? `最近自动恢复点：${time}。` : ''}自动恢复点不等于工程文件已保存；请用保存/另存为写入 .zhsp。`}>
    {label}
  </span>;
});

/**
 * 底部状态栏：仅保留「写作统计 + 当前元素类型 + 修订模式 + 缩放」，
 * 不再放目标页数 / 进度条 —— 这些已迁到 Editor 顶部的 ProgressBar（v1.2.9 同款）。
 */
export function StatusBar() {
  const project = useStore((s) => s.project);
  const pageCount = useStore((s) => s.pageCount);
  const activeType = useStore((s) => (s.activeId ? s.project.elements.find((e) => e.id === s.activeId)?.type : undefined));
  const zoom = useStore((s) => s.zoom);
  const setZoom = useStore((s) => s.setZoom);
  // 字数、场数、人数按（延后的）正文统计：打字时先显示上一版，空闲时再更新，不占用输入的那一帧。
  const statsProject = useDeferredValue(project);
  const stats = useMemo(() => computeStats(statsProject, pageCount), [statsProject, pageCount]);
  const mins = stats.estimatedMinutes;

  return (
    <div className="statusbar">
      <span>{stats.words} 字</span>
      <span className="sep" />
      <span>{stats.estimatedPages} 页</span>
      <span className="sep" />
      <span>
        约 {Math.floor(mins)} 分 {String(Math.round((mins % 1) * 60)).padStart(2, '0')} 秒
      </span>
      <span className="sep" />
      <span>{stats.sceneCount} 场</span>
      <span className="sep" />
      <span>{stats.characterCount} 人</span>
      <div className="spacer" />
      <RecoveryIndicator />
      {activeType ? <span className="statusbar__type">{ELEMENT_META[activeType].label}</span> : null}
      {project.settings.revisionMode ? <span className="badge">修订模式</span> : null}
      {project.sceneLock ? <span className="badge" title="拍摄稿：场号已锁定，新插入的场编成 5A、5B。在「文件」菜单里解除。">场号已锁定</span> : null}
      {project.pageLock ? <span className="badge" title="拍摄稿：页码已锁定，加长的内容编成 12A、12B 页。在「文件」菜单里解除。">页码已锁定</span> : null}
      <span className="zoom">
        <button onClick={() => setZoom(zoom - 0.1)}>－</button>
        <span>{Math.round(zoom * 100)}%</span>
        <button onClick={() => setZoom(zoom + 0.1)}>＋</button>
      </span>
    </div>
  );
}
