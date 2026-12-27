/**
 * 写作进度条场景条带计算（v1.2.9 同款，v3.3-scene-strips）。
 *
 * 算法：按 scene_heading 切场景；每个场景按元素类型 charsPerLine 折算「预计排版行数」，
 *       跳过 omit / note / act，加上 indent.spaceBefore 的前置行；调色板 10 色按场景下标循环。
 *
 * 该函数只读取 project，不会修改它；可作为 Editor 顶部 ProgressBar 的纯数据源，
 * 也可由 scripts/writing-test.cjs 在 Node 环境直接验证。
 */
import type { ScriptElement, ScriptProject } from './types';
import { deriveScenes } from './project';
import { compactLengthOf } from './textCache';

/** 每个元素类型每行容纳的全角字符数（v1.2.9 同款） */
export const CHARS_PER_LINE: Partial<Record<string, number>> = {
  scene_heading: 28,
  action: 32,
  character: 14,
  parenthetical: 18,
  dialogue: 20,
  transition: 24,
  shot: 28,
  general: 32,
};
const DEFAULT_CHARS_PER_LINE = 30;

/** 场景条带：低饱和植物/纸张色；编号与选中框仍是主要识别方式。仅改颜色，不改比例。 */
export const SCENE_BAND_PALETTE = [
  '#b8c7b3',
  '#d9c9ad',
  '#b6c8cb',
  '#d4bdb5',
  '#c3bfd0',
  '#c9d0b5',
  '#d8c5bb',
  '#b9c6bf',
  '#c7cbd9',
  '#d5ceb8',
];

export interface SceneBand {
  elementId: string;
  /** 该场景在 elements 数组中的 [start, end) 区间 */
  start: number;
  end: number;
  number: string;
  heading: string;
  /** 预计排版行数（v1.2.9 的 weight；至少为 1） */
  weight: number;
  color: string;
  /** 占全部场景总行的百分比 0-100 */
  pct: number;
}

/** 显示比例契约：目标未完成时不能把剩余空白分给场景；超目标才按当前稿归一。
 * 与统计页词字数分析是不同口径，这里保留现有预计行数权重，不改变分页。
 */
export function sceneBandPercent(scenePct: number, writtenPages: number, target: number) {
  const pct = Number.isFinite(scenePct) ? Math.max(0, Math.min(100, scenePct)) : 0;
  const written = Number.isFinite(writtenPages) ? Math.max(0, writtenPages) : 0;
  const goal = Number.isFinite(target) ? Math.max(0, target) : 0;
  const targetPct = goal > 0 ? pct * written / goal : pct;
  return { targetPct, renderPct: goal > 0 && written <= goal ? targetPct : pct };
}

/**
 * 计算每个场景的预计行数与占比。
 * - 不写入 project；
 * - 输入 project 没有场景时返回空数组。
 */
export function computeSceneBands(project: ScriptProject): SceneBand[] {
  const scenes = deriveScenes(project);
  if (!scenes.length) return [];
  const rows: SceneBand[] = [];
  let total = 0;
  scenes.forEach((scene, sceneIndex) => {
    let weight = 0;
    for (let i = scene.start; i < scene.end; i += 1) {
      const item: ScriptElement | undefined = project.elements[i];
      if (!item) continue;
      if (item.omit || item.type === 'note' || item.type === 'act') continue;
      const length = compactLengthOf(item);
      const perLine = CHARS_PER_LINE[item.type] ?? DEFAULT_CHARS_PER_LINE;
      const indent = project.settings.indent?.[item.type];
      const before = indent ? Math.max(0, Number(indent.spaceBefore) || 0) : 0;
      weight += Math.max(1, Math.ceil(length / perLine)) + before;
    }
    weight = Math.max(1, weight);
    total += weight;
    rows.push({
      elementId: scene.elementId,
      start: scene.start,
      end: scene.end,
      number: scene.number || String(sceneIndex + 1),
      heading: scene.heading || '',
      weight,
      color: SCENE_BAND_PALETTE[sceneIndex % SCENE_BAND_PALETTE.length],
      pct: 0,
    });
  });
  // 第二遍：算出 pct
  return rows.map((r) => ({ ...r, pct: total > 0 ? (r.weight / total) * 100 : 0 }));
}

/**
 * 根据完成百分比和目标，超出目标多少页（不会为负）。
 * 当 writtenPages <= target 时返回 0。
 */
export function overPages(writtenPages: number, target: number): number {
  if (!target || target <= 0) return 0;
  return Math.max(0, writtenPages - target);
}

/**
 * 已写页数（去除标题页占位），与 v1.2.9 一致：
 *   - 标题页独立成页且开启了 → 减 1
 *   - 但至少保留 1（避免空工程算出 0%）
 */
export function writtenPagesExcludingTitle(pageCount: number, project: ScriptProject): number {
  const titlePageCount = project.titlePage?.show && project.settings.titlePageBreak ? 1 : 0;
  return Math.max(pageCount > 0 ? 1 : 0, pageCount - titlePageCount);
}

/**
 * 边界兜底后的目标页数。0 表示「关闭目标页数」（隐藏进度条），>9999 封顶。
 *
 * 输入语义：
 *   - `undefined / null / NaN / -Infinity / 非有限数` → 0（关闭）
 *   - `<= 0`（含负数、0、-0） → 0（关闭）
 *   - `> 9999` → 9999（封顶）
 *   - `(0, 9999]` → Math.round 四舍五入到整数
 *
 * 不抛异常；不写日志；不依赖 React / Zustand；可在 Node 环境纯函数测试。
 */
export function clampTargetPages(input: unknown): number {
  if (input == null) return 0;
  if (typeof input !== 'number') return 0;
  if (!Number.isFinite(input)) return 0;
  if (input <= 0) return 0;
  if (input > 9999) return 9999;
  return Math.round(input);
}

/**
 * 加载 / 解析 `.zhsp` 时用的归一化函数。
 *
 * 与 `clampTargetPages` 的区别：加载时**保留 `undefined`** 表示「未设置」，
 * 旧工程缺省时不强行改成 0 或 100；运行时 `setTargetPages` 才必须落到 0..9999 整数。
 *
 *   - `undefined / null / 非数 / NaN / -Infinity` → `undefined`（视为未设）
 *   - `<= 0` → `undefined`（0 在历史工程中语义模糊，按未设处理）
 *   - `> 9999` → `9999`
 *   - `(0, 9999]` → `Math.round`
 */
export function normalizeTargetPages(input: unknown): number | undefined {
  if (input == null) return undefined;
  if (typeof input !== 'number') return undefined;
  if (!Number.isFinite(input)) return undefined;
  if (input <= 0) return undefined;
  if (input > 9999) return 9999;
  return Math.round(input);
}

/** 场号在 10px 字号下大约占多宽：数字和字母窄，汉字是一个整字；另加左侧 4px 起笔和 3px 间隔。 */
const sceneLabelWidth = (label: string) => 7 + Array.from(label).reduce((sum, ch) => sum + (/[\u2e80-\uffef]/.test(ch) ? 10 : /[-.·]/.test(ch) ? 4 : 5.8), 0);

/**
 * 场次条里哪些场号写得下。场次多时一格只有几个像素，硬塞的结果是 100 场以后全都只露出一个“1”。
 * 按 1、2、5、10… 的间隔找最密而又基本互不相碰的一档，个别仍会碰到的省去；第一场总是写。
 * 只决定场号写不写出来：每一格的宽度、颜色、提示和点击都不变。
 * @param widths 每一格的实际像素宽度，顺序与 labels 相同
 */
export function readableSceneLabels(labels: readonly string[], widths: readonly number[]): boolean[] {
  const lefts: number[] = [];
  let x = 0;
  for (const width of widths) { lefts.push(x); x += width; }
  const place = (step: number) => {
    const shown = labels.map(() => false);
    let wanted = 0, dropped = 0, right = 0;
    labels.forEach((label, index) => {
      if (index !== 0 && (index + 1) % step !== 0) return;
      wanted += 1;
      if (lefts[index] < right || lefts[index] + sceneLabelWidth(label) > x + 3) { dropped += 1; return; }
      shown[index] = true;
      right = lefts[index] + sceneLabelWidth(label);
    });
    return { shown, crowded: dropped > wanted * 0.2 };
  };
  let result = place(1);
  for (const step of [2, 5, 10, 20, 50, 100]) {
    if (!result.crowded) break;
    result = place(step);
  }
  return result.shown;
}
