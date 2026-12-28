import type { ElementType } from '../model/types';
import { indentOf, recognizeDraft, type Draft, type DraftLine } from './draftText';

/** 主进程从 .docx 里取出的两份 XML；解析在渲染进程做，不引入额外依赖。 */
export interface WordParts {
  document: string;
  styles: string;
}

/** 剧本模板里含义明确的样式名，直接说明了段落类型。 */
const STYLE_TYPES: [RegExp, ElementType][] = [
  [/^(?:场次标题|场景标题|场标题|scene ?heading|slug ?line)$/i, 'scene_heading'],
  [/^(?:动作|动作描写|动作描述|action)$/i, 'action'],
  [/^(?:人物|人物名|角色|角色名|character|character ?name)$/i, 'character'],
  [/^(?:括号|括号提示|表演提示|parenthetical)$/i, 'parenthetical'],
  [/^(?:对白|对话|台词|dialogue|dialog)$/i, 'dialogue'],
  [/^(?:转场|transition)$/i, 'transition'],
  [/^(?:镜头|shot)$/i, 'shot'],
];

/** 段落的样子：自身设置优先，其次是样式，再次是样式所继承的样式。 */
interface Look {
  name?: string;
  left?: number;
  firstLine?: number;
  centered?: boolean;
  numbered?: boolean;
  outline?: number;
}

const child = (node: Element | null | undefined, name: string) => Array.from(node?.children || []).find((item) => item.localName === name);
const attr = (node: Element | undefined, ...names: string[]) => {
  for (const name of names) for (const item of Array.from(node?.attributes || [])) if (item.localName === name) return item.value;
  return undefined;
};

/** 缩进换算成全角字宽：「字符」单位是百分之一字，否则是 1/20 磅，按五号到小四之间的字宽折算。 */
function width(node: Element | undefined, chars: string[], twips: string[]): number | undefined {
  const inChars = Number(attr(node, ...chars));
  if (inChars) return inChars / 100;
  const value = attr(node, ...twips);
  return value === undefined ? undefined : (Number(value) || 0) / 220;
}

function lookOf(pPr: Element | undefined): Look {
  const ind = child(pPr, 'ind'), jc = attr(child(pPr, 'jc'), 'val'), num = child(pPr, 'numPr'), level = attr(child(pPr, 'outlineLvl'), 'val');
  const hanging = width(ind, ['hangingChars'], ['hanging']);
  return {
    left: width(ind, ['leftChars', 'startChars'], ['left', 'start']),
    firstLine: hanging ? -hanging : width(ind, ['firstLineChars'], ['firstLine']),
    centered: jc === undefined ? undefined : jc === 'center',
    numbered: num ? attr(child(num, 'numId'), 'val') !== '0' : undefined,
    outline: level === undefined ? undefined : Number(level) + 1,
  };
}

const over = (base: Look, own: Look): Look => {
  const out: Look = { ...base };
  for (const [key, value] of Object.entries(own)) if (value !== undefined) Object.assign(out, { [key]: value });
  return out;
};

function readStyles(xml: string): (id: string | undefined) => Look {
  const styles = new Map<string, Element>();
  let normal: string | undefined;
  if (xml) for (const style of Array.from(new DOMParser().parseFromString(xml, 'text/xml').documentElement.children)) {
    const id = attr(style, 'styleId');
    if (style.localName !== 'style' || !id || attr(style, 'type') !== 'paragraph') continue;
    styles.set(id, style);
    if (/^(?:1|true|on)$/.test(attr(style, 'default') || '')) normal = id;
  }
  const known = new Map<string, Look>();
  const resolve = (id: string | undefined, depth = 0): Look => {
    const style = id === undefined ? undefined : styles.get(id);
    if (!style || depth > 16) return {};
    const done = known.get(id!);
    if (done) return done;
    const name = attr(child(style, 'name'), 'val') || '';
    const heading = /^heading (\d)$/i.exec(name);
    const look = { ...over(resolve(attr(child(style, 'basedOn'), 'val'), depth + 1), lookOf(child(style, 'pPr'))), name };
    if (heading && look.outline === undefined) look.outline = Number(heading[1]);
    known.set(id!, look);
    return look;
  };
  return (id) => resolve(id && styles.has(id) ? id : normal);
}

/** 不属于当前正文的内容：已删除和移走的修订、域代码、同一图形的备用版本；文本框另行成段。 */
const SKIPPED = new Set(['pPr', 'rPr', 'del', 'moveFrom', 'instrText', 'delText', 'Fallback', 'txbxContent']);

function textOf(node: Element, boxes: Element[]): string {
  let text = '';
  for (const item of Array.from(node.children)) {
    const name = item.localName;
    if (name === 'txbxContent') boxes.push(item);
    if (SKIPPED.has(name)) continue;
    if (name === 't') text += item.textContent || '';
    else if (name === 'tab' || name === 'ptab') text += '\t';
    else if (name === 'br' || name === 'cr') text += '\n';
    else if (name === 'noBreakHyphen') text += '-';
    else text += textOf(item, boxes);
  }
  return text;
}

export function wordLines({ document, styles }: WordParts): DraftLine[] {
  const parsed = new DOMParser().parseFromString(document, 'text/xml');
  const body = child(parsed.documentElement, 'body');
  if (!body) throw new Error('没能读出这个 Word 文件的正文。请用 Word 或 WPS 打开，另存一份 .docx 后再试。');
  const styleOf = readStyles(styles);

  const paragraph = (node: Element): DraftLine[] => {
    const pPr = child(node, 'pPr');
    const style = styleOf(attr(child(pPr, 'pStyle'), 'val'));
    if (/^toc \d$/i.test(style.name || '')) return []; // 目录
    const look = over(style, lookOf(pPr));
    const hint = STYLE_TYPES.find(([pattern]) => pattern.test((style.name || '').trim()))?.[1];
    const boxes: Element[] = [];
    const lines = textOf(node, boxes).split('\n').map((text, index): DraftLine => ({
      text,
      indent: Math.max(0, (look.left || 0) + (index ? 0 : look.firstLine || 0)) + indentOf(text),
      centered: look.centered, numbered: look.numbered && !index, outline: look.outline, hint,
    }));
    return [...lines, ...boxes.flatMap(blocks)];
  };
  const blocks = (node: Element): DraftLine[] => Array.from(node.children).flatMap((item) => {
    if (item.localName === 'p') return paragraph(item);
    if (item.localName === 'tbl') return Array.from(item.children).flatMap((row) => (row.localName === 'tr' ? tableRow(row) : []));
    return /^(?:sdt|sdtContent|customXml|smartTag|ins|moveTo)$/.test(item.localName) ? blocks(item) : [];
  });
  /** 表格里每格只有一行字时，整行并成一行：「1　旧书店　内　夜」「周岚　打烊了。」 */
  const tableRow = (row: Element): DraftLine[] => {
    const cells = Array.from(row.children).filter((cell) => cell.localName === 'tc').map((cell) => blocks(cell).filter((line) => line.text.trim()));
    if (cells.some((lines) => lines.length > 1)) return cells.flat();
    const text = cells.flat().map((line) => line.text.trim()).join('\t');
    return text ? [{ text, indent: 0 }] : [];
  };
  return blocks(body);
}

export const draftFromWord = (word: WordParts): Draft => recognizeDraft(wordLines(word), { paragraphs: true });
