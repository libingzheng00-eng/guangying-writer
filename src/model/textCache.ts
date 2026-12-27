import { plain, countPlainWords } from '../utils/text';

/**
 * 每段正文的纯文本与字数缓存。
 *
 * 打字时只有正在写的那一段换成新对象，其余段落保持同一个对象，所以按段落对象缓存，
 * 状态栏字数、人物统计、场景占比在每次按键后只需重算这一段，而不是整部剧本。
 * 同时核对 text 字段：万一有人原地改了段落，也不会读到旧值。段落对象被丢弃后缓存随之回收。
 */
interface Derived {
  html: string;
  plain: string;
  words?: number;
  han?: number;
  compact?: number;
  cue?: { name: string; written: boolean };
  hash?: string;
}

const cache = new WeakMap<object, Derived>();

function derived(element: { text: string }): Derived {
  const html = typeof element.text === 'string' ? element.text : String(element.text ?? '');
  let entry = cache.get(element);
  if (!entry || entry.html !== html) {
    entry = { html, plain: plain(html) };
    cache.set(element, entry);
  }
  return entry;
}

/** 去掉行内标记后的纯文本，与 plain(element.text) 相同。 */
export function plainOf(element: { text: string }): string {
  return derived(element).plain;
}

/** 与 countWords(element.text) 相同。 */
export function wordsOf(element: { text: string }): number {
  const entry = derived(element);
  return entry.words ??= countPlainWords(entry.plain);
}

/** 汉字个数（基本区），与原状态栏统计一致。 */
export function hanCountOf(element: { text: string }): number {
  const entry = derived(element);
  return entry.han ??= entry.plain.match(/[\u4e00-\u9fff]/g)?.length ?? 0;
}

/** 去掉所有空白后的字符数（场景占比、人物台词量）。 */
export function compactLengthOf(element: { text: string }): number {
  const entry = derived(element);
  return entry.compact ??= entry.plain.replace(/\s/g, '').length;
}

/**
 * 「同人物续说」判定用的人物名：去掉行内标记、括号注记和结尾冒号。
 * written 表示作者已经自己写了 (CONT'D)，不再追加。
 */
export function cueNameOf(element: { text: string }): { name: string; written: boolean } {
  const entry = derived(element);
  return entry.cue ??= {
    name: entry.plain.replace(/[（(][^）)]*[）)]/g, '').replace(/[:：]\s*$/, '').trim(),
    written: /CONT\s*['’]?\s*D\)?/i.test(entry.html),
  };
}

/** 任何只由正文决定、算一次就够的短字符串（目前是双语对照的原文指纹）。 */
export function hashOf(element: { text: string }, compute: (html: string) => string): string {
  const entry = derived(element);
  return entry.hash ??= compute(entry.html);
}
