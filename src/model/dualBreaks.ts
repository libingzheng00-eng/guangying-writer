/**
 * 双列换页：一组双列在这一页放不下时，两栏各在哪一行断开。
 *
 * 左右两栏是同时发生的事，翻过页也要对得上：下一页从先断的那一栏接着排，另一栏多露出来的几行在下一页留空，
 * 原来并排的两行字翻页后仍然并排。
 *
 * 断在哪里按“相当于页底多空几行”来比：真正空出的行数，加上拆开一组、从话中间断开的代价，取最小的。
 * 整组挪到下一页也是一种选择，代价就是这一页剩下的几行全空着。
 */
import { canSplit, keepWithNext } from './flow';
import type { ScriptElement } from './types';

/** 双列里的一段：从这一组的第几行开始、占几行。段前空行算在位置里，不算在行数里。 */
export interface DualBlock {
  element: ScriptElement;
  top: number;
  lines: number;
}

/** 左右两栏，各自从上到下。 */
export type DualColumns = readonly (readonly DualBlock[])[];

export interface DualCut {
  /** 两栏各断在第几行 */
  cuts: number[];
  /** 下一页从第几行接着排：还没写完的栏里，先断的那一行 */
  next: number;
}

/** 拆开一组，按多空 3 行算：页底只差两三行时，整组放在下一页更好读。 */
const ROW_BREAK = 3;
/** 从话中间断开，下一页看不到是谁在说，每栏再按多空 4 行算。 */
const SPEECH_BREAK = 4;
/** 位置是从屏幕上量来的，差不到十分之一行算同一处。 */
const NEAR = 0.1;

const bottomOf = (block: DualBlock) => block.top + block.lines;

/** 一栏写到第几行为止。 */
export const columnEnd = (blocks: readonly DualBlock[]) => blocks.reduce((end, block) => Math.max(end, bottomOf(block)), 0);

/** 一栏里每一行字的上下边：只在这些地方断，就不会把一行字切成两半。 */
const textEdges = (blocks: readonly DualBlock[]) => [...new Set(blocks.flatMap((block) =>
  Array.from({ length: block.lines + 1 }, (_, line) => block.top + line)))].sort((a, b) => a - b);

/** 一栏在第 line 行断开的代价；不能在这里断时是 Infinity。这一页从第 from 行开始露出来。 */
function columnCost(blocks: readonly DualBlock[], from: number, line: number): number {
  const next = blocks.find((block) => bottomOf(block) > line + NEAR);
  if (!next) return 0; // 这一栏已经写完
  const shown = blocks.filter((block) => block.top < line - NEAR && bottomOf(block) > from + NEAR);
  const last = shown[shown.length - 1];
  if (!last) return Infinity; // 还有字没排，这一页却一行都没露出来
  if (last !== next) {
    // 断在两段之间：人物名、括号提示、场次标题这些不能单独留在页底。
    if (keepWithNext(last.element) > 0) return Infinity;
  } else {
    // 断在一段中间：和单列一样，两页各至少两行。
    if (!canSplit(next.element) || line - Math.max(from, next.top) < 2 - NEAR || bottomOf(next) - line < 2 - NEAR) return Infinity;
  }
  return next.element.type === 'dialogue' || next.element.type === 'parenthetical' ? SPEECH_BREAK : 0;
}

/**
 * 这一页从第 start 行接着排，还剩 room 行，放不下余下的全部：返回两栏断在哪里。
 * from 是两栏各自下一行该排的字，不会早于 start。
 * moveCost 是不在这一页放、整组挪走的代价（空出几行）；这一页非放不可时传 Infinity。
 * 返回 null 表示挪走更好。
 */
export function cutDual(columns: DualColumns, from: readonly number[], start: number, room: number, moveCost: number): DualCut | null {
  const limit = start + room;
  const ends = columns.map(columnEnd);
  const edges = columns.map((blocks, side) => textEdges(blocks).filter((line) => line > from[side] + NEAR && line <= limit));
  const choices = edges.map((lines, side) => lines
    .map((line) => ({ line, cost: columnCost(columns[side], from[side], line) }))
    .filter((choice) => choice.cost < Infinity));
  const resume = (cuts: number[]): DualCut => ({ cuts, next: Math.min(...cuts.filter((cut, side) => cut < ends[side] - NEAR)) });

  let best: number[] | null = null;
  let least = moveCost;
  for (const next of [...new Set(choices.flat().map((choice) => choice.line))].sort((a, b) => a - b)) {
    let cost = limit - next + ROW_BREAK;
    const cuts = columns.map((_, side) => {
      if (from[side] >= ends[side] - NEAR) return ends[side]; // 前面几页就写完了
      // 不早于 next 断开，或者干脆写完；代价相同时取最靠近 next 的，两栏尽量断在同一行。
      const pick = choices[side]
        .filter(({ line }) => line >= next - NEAR || line >= ends[side] - NEAR)
        .reduce<{ line: number; cost: number } | null>((found, choice) => found && found.cost <= choice.cost ? found : choice, null);
      cost += pick ? pick.cost : Infinity;
      return pick ? pick.line : limit;
    });
    if (cost < least || (best && cost === least)) {
      best = cuts;
      least = cost;
    }
  }
  if (best) return resume(best);
  if (moveCost !== Infinity) return null;
  // 非放不可又没有合适的断点（版心只有几行，或一整页都是人物名）：每栏排到放得下的最后一行字。
  return resume(edges.map((lines, side) => ends[side] <= limit ? ends[side] : lines[lines.length - 1] ?? limit));
}
