import type { ElementType, ScriptElement } from '../model/types';
import { newElement, normalizeName } from '../model/project';
import { EPISODE_SCENE, escapeHtml } from '../utils/text';

/*
 * 旧稿识别：把 TXT / Word 里的一行行文字，认成场次标题、动作、人物、对白等段落。
 *
 * 国内旧稿常见三种写法，先通读全稿判断属于哪一种（profileOf），再逐行归类（recognizeDraft）：
 *   1. 冒号式：「△周岚抬头。」「周岚（低声）：打烊了。」，场次写作「第1场」「1-1 日 内 客厅」等；
 *      话剧和一些老稿子不写冒号，人物名后空一格：「周　岚　打烊了。」；
 *   2. 缩进式：人物名缩进最深，对白次之，动作顶格（本软件导出的 TXT、多数编剧软件的导出稿）；
 *   3. 单行式：人物名单独一行，下一行是对白，空行分隔（好莱坞式）。
 *
 * 只给段落归类，不改写正文。会去掉的只有已经由段落类型表达的记号：行首的 △、人物名后的冒号（或空格），
 * 以及和自动场号完全一致的手写场号。拿不准的行一律留作动作，不丢字。
 */

export interface DraftLine {
  /** 可以带首尾空白，识别时另行去掉。 */
  text: string;
  /** 左缩进，以全角字宽计。 */
  indent: number;
  centered?: boolean;
  /** Word 自动编号的段落：场号不在文字里。 */
  numbered?: boolean;
  /** Word「标题 1～9」的级别。 */
  outline?: number;
  /** Word 样式名已写明的段落类型（「人物」「对白」「Scene Heading」等）。 */
  hint?: ElementType;
}

export interface Draft {
  elements: ScriptElement[];
  /** 原稿场号和自动场号对不上（「1-2」、分集重新编号、从第 12 场写起），已原样留在标题里。 */
  ownNumbers: boolean;
}

/* ------------------------------ 词表与句式 ------------------------------ */

const NUM = '(?:[0-9０-９]{1,4}|[一二三四五六七八九十百千零〇两]{1,6})';
/** 句子才有的标点：场次标题里不会出现。 */
const SENTENCE = /[。！？!?；;…“”"《》]/;

const SETTING = /^(?:内外景?|外内景?|内景?|外景?|室内|室外|INT|EXT)\.?$/i;
const TIME = /^(?:日|夜|晨|昏|晚|昼|日景|夜景|清晨|早晨|早上|凌晨|黎明|拂晓|上午|中午|正午|午后|下午|傍晚|黄昏|晚上|夜晚|深夜|午夜|半夜|白天|雨夜|雪夜|DAY|NIGHT|DAWN|DUSK|MORNING|AFTERNOON|EVENING)$/i;
const SETTING_TIME = /^(?:[内外]景?[日夜晨昏晚昼]|[日夜晨昏晚昼][内外]景?)$/;
const FIELD_BREAK = /[\s\u3000,，、/／·・|｜:：()（）【】[\]〔〕—–－-]+/;

/** 「内景 咖啡厅 日」「INT. CAFE - DAY」：以内外景开头的写法。 */
const INTRO = /^(?:内景|外景|内外景|内\/外景|外\/内景|INT|EXT|I\/E)[\s.．、:：-]/i;
const EPISODE_PREFIX = new RegExp(`^(?:第\\s*${NUM}|[0-9０-９]{1,3})\\s*集\\s*`);
const STRONG_NUMBER = new RegExp(`^(?:第\\s*(${NUM})\\s*[场場](?:戏)?|([0-9０-９]{1,4})\\s*[场場](?:戏)?|(?:场景|场次|场)\\s*(${NUM})|S(?:C(?:ENE)?)?\\s*[.#＃-]?\\s*(\\d{1,4})(?![0-9A-Z]))`, 'i');
/** 场号后面连着写的「日内客厅」「外夜巷口」。 */
const FUSED = /^[\s\u3000]*(?:[日夜晨昏晚昼][内外]|[内外][日夜晨昏晚昼])/;
const WEAK_NUMBER = new RegExp(`^(?:(${NUM})\\s*[.、．)）]|[（(]\\s*(${NUM})\\s*[）)]|[#＃]\\s*(\\d{1,4})|(\\d{1,4})(?=[\\s\\u3000]))`);
const AFTER_NUMBER = /^(?:$|[\s\u3000.、．:：,，\-－—–(（【[])/;
const SEPARATORS = /^[\s\u3000.、．:：,，\-－—–]+/;
/** 「第一场」独占一行时，下面写的「地点：旧书店」「时间：夜 地点：旧书店」。 */
const FIELD_LABEL = /(场景|场地|地点|内外景?|内\/外|景别|时间|日期)\s*[:：]\s*/;

const ACT = new RegExp(`^(?:第\\s*${NUM}\\s*[幕集季部章回]|序幕|楔子|尾声|终章|ACT\\s+(?:[IVX]+|\\d+|ONE|TWO|THREE|FOUR|FIVE)|EPISODE\\s*\\d+|EP\\.?\\s*\\d+)(?=$|[\\s\\u3000:：、.．\\-－—–《(（])`, 'i');
const TRANSITION = /^(?:切至|切出|切入|切黑|淡入|淡出|叠化|溶至|黑场|白场|黑屏|渐黑|渐隐|渐显|淡入淡出|字幕|FADE(?: IN| OUT| TO BLACK)?|(?:SMASH |MATCH |JUMP )?CUT TO(?: BLACK)?|DISSOLVE TO)\s?[：:]?\s?[.。]?$/i;
const SHOT = /^(?:特写|大特写|近景|中景|全景|远景|俯拍|仰拍|跟拍|主观|主观镜头|插入|插入镜头|推镜|摇镜|广角|CLOSE UP|CU)\s?[-—–:：]/i;
const PARENTHETICAL = /^[（(].+[）)]$/;
const ONE_NOTE = /^[（(][^（）()]+[）)]$/;
const TRIANGLE = /^[△▲▽▼∆Δ⊿]\s*/;
const WRAPPED = /^[【〔[]\s*([^【】〔〕[\]]+?)\s*[】〕\]]$/;

/** 「人物：周岚、陈默」。 */
const CAST = /^(?:(?:出场|登场|本场|场景|主要)?(?:人物|角色)(?:表)?|出场|登场)\s*[:：]\s*(.*)$/;
/** 独占一行的「人物小传」「主要角色」：下面若干行是介绍，不是台词。 */
const CAST_TITLE = /^(?:主要|出场|登场)?(?:人物|角色)(?:小传|介绍|简介|表|设定|关系)?\s*[:：]?$/;
const CAST_NOTE = /^(?:男|女|主角|反派|[0-9０-９一二三四五六七八九十]{1,3}\s*多?岁)/;

const words = (list: string) => new Set(list.split(' '));
/** 冒号前面是栏目名，不是说话的人。 */
const INFO_LABELS = words('时间 地点 场景 场次 场地 日期 人物 角色 出场 登场 道具 服装 化妆 服化道 备注 注 注释 说明 提示 事件 天气 季节 年代 背景 内容 主题 类型 题材 体裁 风格 片名 剧名 标题 名称 编剧 导演 作者 原著 原作 改编 制片 出品 主演 监制 摄影 剪辑 版本 集数 字数 时长 梗概 故事梗概 内容梗概 剧情梗概 故事简介 剧情简介 内容简介 简介 大纲 故事大纲 分集大纲 一句话故事 主要人物 人物小传 人物介绍 人物关系 人物设定 联系方式 联系人 手机 邮箱 微信 地址 姓名 性别 年龄 职业 身份 性格');
/** 冒号前面是声画提示：仍是场上发生的事，留作动作。 */
const SOUND_LABELS = words('字幕 音效 音乐 配乐 画面 画外 特效 闪回 回忆 插入 黑屏 片头 片尾 镜头 动作 环境音 背景音 歌词');
/** 冒号前面只是行文里的话头。 */
const PROSE_LEADS = words('比如 例如 譬如 原来 结果 只见 注意 其中 包括 如下 另外 同时 因此 所以 但是 首先 其次 最后 总之 问题 答案 也就是 换句话说 你好 您好');
const SAYS = /(?:说|道|问|回答|写着|心想|表示)$/;
/** 只出现过一次的长名字里若有这些字，多半是半句话，不是人名。 */
const CLAUSE_WORD = /[的了着过是在有把被从向对说问喊写看听想让给到来去我你他她它]/;

const VOICE = /^(?:O\.?\s?S\.?|V\.?\s?O\.?|O\.?\s?C\.?|画外音|旁白|画外|内心独白|内心|独白|心声|心里话|电话|电话声|CONT['’]?D|续)$/i;
const VOICE_SUFFIX = /(?<=[\u3400-\u9fff\s.])\s*(O\.?\s?S\.?|V\.?\s?O\.?|O\.?\s?C\.?|画外音|旁白|内心独白|独白|心声)$/i;
const CUE = /^([^:：。！？!?…；;，,“”"《》【】[\]()（）\t]{1,24}?)\s*((?:[（(][^（）()]{1,30}[）)]\s*)*)(?:[:：]\s*|\t+)(.*)$/;

/** 不写冒号的「周岚　打烊了。」；两个字的名字常拉开对齐：「鲁　贵　四凤！」 */
const SPACED_CUE = /^([\u3400-\u9fff][\u3000 ]{1,2}[\u3400-\u9fff]|[\u3400-\u9fff]{1,6})[\u3000 ]+(?=\S)/;

const DIGITS: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };

function toNumber(raw: string): number {
  const text = raw.replace(/[０-９]/g, (c) => String(c.charCodeAt(0) - 0xff10));
  if (/^\d+$/.test(text)) return Number(text);
  let total = 0, digit = 0;
  for (const c of text) {
    if (UNITS[c]) { total += (digit || 1) * UNITS[c]; digit = 0; } else digit = DIGITS[c];
  }
  return total + digit;
}

const tidy = (text: string) => text.replace(/[\s\u3000]+/g, ' ').trim();

/* ------------------------------ 场次标题 ------------------------------ */

interface Heading {
  /** 手写的场号；「1-2」「第1集第2场」这类没有对应的单一编号。 */
  number?: number;
  /** 去掉场号后的标题，可能为空。 */
  body: string;
  /** 足以单独认定；否则要靠全稿的编号规律佐证。 */
  certain: boolean;
  kind: 'plain' | 'weak' | 'strong' | 'episode' | 'dotted';
}

/** 一行里有没有单独成词的「内 / 外」与「日 / 夜」，顺序不限。 */
function fieldsOf(text: string) {
  const found = { setting: false, time: false, others: 0 };
  for (const word of text.split(FIELD_BREAK)) {
    if (!word) continue;
    if (SETTING_TIME.test(word)) found.setting = found.time = true;
    else if (SETTING.test(word)) found.setting = true;
    else if (TIME.test(word)) found.time = true;
    else found.others += 1;
  }
  return found;
}

function readHeading(text: string, numbered: boolean): Heading | null {
  if (text.length > 60) return null;
  if (INTRO.test(text)) return { body: text, certain: true, kind: 'plain' };
  const sentence = SENTENCE.test(text);
  const inner = text.replace(EPISODE_PREFIX, '');

  const episode = EPISODE_SCENE.exec(inner);
  if (episode && !sentence) {
    const rest = inner.slice(episode[0].length);
    const fields = fieldsOf(rest);
    const placed = fields.setting || fields.time || FUSED.test(rest);
    if (!placed && !AFTER_NUMBER.test(rest)) return null;
    return { body: text, certain: placed || /^[第场]/.test(inner), kind: episode[1] ? 'episode' : 'dotted' };
  }

  const strong = STRONG_NUMBER.exec(inner);
  if (strong) {
    const rest = inner.slice(strong[0].length);
    const fields = fieldsOf(rest);
    const placed = fields.setting || fields.time || FUSED.test(rest);
    const body = rest.replace(SEPARATORS, '');
    // 「第一场雪落下来」不是场次标题：场号后面要有分隔，或者写了内外景 / 时间。只写一个 S 的（「S7 车间」）一定要写。
    if (sentence ? !INTRO.test(body) : !placed && (!AFTER_NUMBER.test(rest) || /^S[^C]/i.test(inner))) return null;
    if (inner !== text) return { body: text, certain: true, kind: 'episode' };
    return { number: toNumber(strong.slice(1).find(Boolean)!), body: WRAPPED.exec(body)?.[1] ?? body, certain: true, kind: 'strong' };
  }

  const weak = WEAK_NUMBER.exec(text);
  if (weak) {
    const body = text.slice(weak[0].length).replace(SEPARATORS, '');
    if (!body || (sentence && !INTRO.test(body))) return null;
    const fields = fieldsOf(body);
    const certain = INTRO.test(body) || (fields.setting && fields.time) || ((fields.setting || fields.time) && fields.others > 0 && body.length <= 30);
    return { number: toNumber(weak.slice(1).find(Boolean)!), body, certain, kind: 'weak' };
  }

  if (sentence || text.length > 40) return null;
  const { setting, time, others } = fieldsOf(text);
  const labelled = time && /^(?:场景|场地|地点)\s*[:：]/.test(text);
  // Word 自动编号的段落看不到场号，写了内外景或时间就足以认定。
  if (others && ((setting && time) || labelled || (numbered && (setting || time)))) return { body: text, certain: true, kind: 'plain' };
  // 「旧书店 夜」没有编号也没有内外景：全稿找不到别的场次标题时才采用。
  const last = text.split(FIELD_BREAK).filter(Boolean).pop() || '';
  return time && others && others <= 2 && text.length <= 20 && TIME.test(last) && !ACT.test(text) ? { body: text, certain: false, kind: 'plain' } : null;
}

/* ------------------------------ 说话的人 ------------------------------ */

interface Cue { name: string; voice: string; direction: string; speech: string }

const compactName = (raw: string) => tidy(raw).replace(/(?<=[\u3400-\u9fff]) (?=[\u3400-\u9fff])/g, '');
const withoutNotes = (raw: string) => raw.replace(/[（(][^（）()]*[）)]/g, '').trim();

/** 「周岚（低声）：打烊了。」「周岚OS：……」「周岚：（低声）打烊了。」 */
function readCue(text: string): Cue | null {
  const match = CUE.exec(text);
  if (!match) return null;
  const voices: string[] = [], directions: string[] = [];
  const note = (value: string) => {
    const parts = value.split(/[，,、]/).map((part) => part.trim()).filter(Boolean);
    if (!parts.some((part) => VOICE.test(part))) { directions.push(value.trim()); return; }
    for (const part of parts) (VOICE.test(part) ? voices : directions).push(part);
  };
  let name = compactName(match[1]);
  let speech = match[3].trim();
  // 「https://…」「夜里 12:30」里的冒号不是在说话。
  if (/^\/\//.test(speech) || (/\d$/.test(name) && /^\d{2}(?!\d)/.test(speech))) return null;
  const suffix = VOICE_SUFFIX.exec(name);
  if (suffix && suffix.index > 0) { voices.push(suffix[1].trim()); name = name.slice(0, suffix.index).trim(); }
  for (const [, value] of match[2].matchAll(/[（(]([^（）()]+)[）)]/g)) note(value);
  const lead = /^[（(]([^（）()]{1,30})[）)]\s*(.+)$/.exec(speech);
  if (lead) { note(lead[1]); speech = lead[2]; }
  return name ? { name, voice: voices.join('、'), direction: directions.join('，'), speech } : null;
}

function readSpacedCue(text: string): Cue | null {
  const match = SPACED_CUE.exec(text);
  return match && !TIME.test(match[1]) && !SETTING.test(match[1]) ? readCue(`${match[1]}：${text.slice(match[0].length)}`) : null;
}

/** 不看出现次数，这几个字像不像一个人（一群人、一个声音）的称呼。 */
function couldBeName(name: string): boolean {
  const han = /[\u3400-\u9fff]/.test(name);
  return (han || /[A-Za-z]/.test(name)) && name.length <= (han ? 12 : 24) &&
    !INFO_LABELS.has(name) && !SOUND_LABELS.has(name) && !PROSE_LEADS.has(name) && !SAYS.test(name) &&
    !ACT.test(name) && !SHOT.test(`${name}：`) && !TRANSITION.test(name) && !STRONG_NUMBER.test(name);
}

/** 人物名独占一行的写法：短，没有标点。 */
function bareName(text: string): boolean {
  const name = withoutNotes(text);
  return !!name && text.length <= 24 && name.length <= 14 && !/[。！？，、；：”’!?;:…]/.test(name) && !INFO_LABELS.has(name) && !SOUND_LABELS.has(name);
}

function castNames(list: string): string[] {
  return list.replace(/[（(][^（）()]*[）)]/g, '').split(/[、，,；;/／\s\u3000]+/)
    .map((name) => compactName(name).replace(/等$|[。.]$/, '')).filter((name) => name && couldBeName(name));
}

/* ------------------------------ 通读全稿 ------------------------------ */

interface Row extends DraftLine {
  s: string;
  /** 去掉整行外面的【】，用来判断栏目和标题。 */
  inner: string;
  /** 和上一行之间有空行。 */
  gap: boolean;
  heading: Heading | null;
  cue: Cue | null;
}

interface Profile {
  style: 'cue' | 'indent' | 'line';
  isSpeaker: (name: string) => boolean;
  /** 同一行文字在全稿独占一行出现过几次。 */
  repeats: Map<string, number>;
  /** 每行自成一段；否则相邻两行之间没有空行时算同一段。 */
  linePerParagraph: boolean;
  /** 用空行隔开一个个段落或一组组「人物 + 对白」。 */
  spaced: boolean;
  /** 整篇隔行空一行，空行不代表一段话说完。 */
  doubleSpaced: boolean;
  indent: { base: number; name: number };
  acceptHeading: (row: Row) => boolean;
}

const isAct = ({ inner }: Row) => inner.length <= 30 && ACT.test(inner) && !SENTENCE.test(inner.replace(/《[^《》]*》/, ''));
const depthOf = (row: Row) => (row.centered ? Math.max(row.indent, 12) : row.indent);

function profileOf(rows: Row[], paragraphs: boolean): Profile {
  const cast = new Set<string>();
  const spoken = new Map<string, number>();
  const repeats = new Map<string, number>();
  const spaced: { row: Row; cue: Cue }[] = [];
  const spacedTimes = new Map<string, number>();
  let triangles = 0, tight = 0, loose = 0, introducing = false, scripted = false;
  rows.forEach((row, index) => {
    if (index) { if (row.gap) loose += 1; else tight += 1; }
    repeats.set(row.s, (repeats.get(row.s) || 0) + 1);
    if (row.heading?.certain || ACT.test(row.inner)) { introducing = false; scripted = true; return; }
    if (TRIANGLE.test(row.s)) { triangles += 1; introducing = false; return; }
    if (CAST_TITLE.test(row.inner)) { introducing = true; return; }
    const people = CAST.exec(row.inner);
    if (people) { castNames(people[1]).forEach((name) => cast.add(name)); return; }
    if (TRANSITION.test(row.s) || SHOT.test(row.s)) return;
    const cue = row.cue || (row.heading ? null : readSpacedCue(row.s));
    if (!cue || !couldBeName(cue.name)) return;
    if (introducing) { cast.add(cue.name); return; }
    const times = row.cue ? spoken : spacedTimes;
    times.set(cue.name, (times.get(cue.name) || 0) + 1);
    if (!row.cue) spaced.push({ row, cue });
  });

  // 话剧和一些老稿子不写冒号，人名后空一格就是台词。空格的证据比冒号弱得多，「今天　天气不错。」也长这样，所以要同时满足：
  // 稿子里有场次、分幕、△ 或人物表；名字在人物表里，或者反复这样开头；这样的行占到四分之一，而且比写冒号的多。
  const known = spaced.filter(({ cue }) => cast.has(cue.name) || spacedTimes.get(cue.name)! >= 2);
  const colons = [...spoken.values()].reduce((sum, count) => sum + count, 0);
  if ((scripted || triangles || cast.size) && known.length >= 2 && known.length * 4 >= rows.length && known.length > colons) {
    for (const { row, cue } of known) { row.cue = cue; spoken.set(cue.name, spacedTimes.get(cue.name)!); }
  }

  const isSpeaker = (name: string) => {
    if (cast.has(name)) return true;
    if (!couldBeName(name)) return false;
    if ((spoken.get(name) || 0) >= 2) return true;
    const together = name.split(/[、/／&＆和与]/).map((part) => part.trim()); // 「周岚、陈默：」
    if (together.length > 1 && together.every((part) => cast.has(part) || spoken.has(part))) return true;
    return !CLAUSE_WORD.test(name) && (name.length <= 6 || /[A-Za-z0-9０-９甲乙丙丁]$/.test(name));
  };

  // 缩进式：短而深的一行，下面跟着缩进较浅、但仍比动作深的文字。
  const body = rows.filter((row) => !row.heading?.certain && !TRANSITION.test(row.s));
  const base = Math.min(...body.map(depthOf), Infinity);
  const names: number[] = [];
  body.forEach((row, index) => {
    const depth = depthOf(row);
    if (depth < base + 4 || !bareName(row.s)) return;
    let next = body[index + 1];
    if (next && PARENTHETICAL.test(next.s)) next = body[index + 2] || next;
    if (next && depthOf(next) >= base + 1.5 && depthOf(next) <= depth - 1.5) names.push(depth);
  });
  const indented = names.length > 0 && names.length * 12 >= body.length;

  let cues = 0, lines = 0;
  for (const [name, count] of spoken) if (isSpeaker(name)) cues += count;
  for (const [text, count] of repeats) if (count >= 2 && bareName(text)) lines += count;
  const certain = rows.filter((row) => row.heading?.certain);
  const style = indented ? 'indent' : cues > lines && (cues >= 2 || certain.length > 0 || triangles > 0 || cast.size > 0) ? 'cue' : 'line';

  const doubleSpaced = !paragraphs && loose >= 5 && tight * 10 <= loose;
  const gapless = loose === 0 && rows.length >= 6;

  // 已有两个以上写全的「3. 旧书店 内 夜」，中间漏写内外景的「4. 巷口」按编号顺序认下。
  const kinds = new Set(certain.map((row) => row.heading!.kind));
  const weak = rows.map((row) => row.heading).filter((heading): heading is Heading => heading?.kind === 'weak');
  const sequence = new Set(weak.filter((heading) => heading.certain).length < 2 ? [] : weak.filter((heading, index) =>
    weak[index - 1]?.number === heading.number! - 1 || weak[index + 1]?.number === heading.number! + 1));
  const acceptHeading = ({ heading, gap, ...row }: Row) => !!heading && (heading.certain ||
    (heading.kind === 'weak' ? sequence.has(heading) : heading.kind === 'plain' ? !certain.length && (gap || rows[0].s === row.s) : kinds.has(heading.kind)));

  return {
    style, isSpeaker, repeats, doubleSpaced, acceptHeading, indent: { base, name: Math.min(...names, Infinity) },
    linePerParagraph: paragraphs || style === 'cue' || doubleSpaced || gapless, spaced: loose > 0 && !doubleSpaced,
  };
}

/* ------------------------------ 逐行归类 ------------------------------ */

export function recognizeDraft(lines: DraftLine[], options: { paragraphs?: boolean } = {}): Draft {
  const rows: Row[] = [];
  let gap = false;
  for (const line of lines) {
    const s = line.text.replace(/[\u0000-\u0008\u000e-\u001f\u200b\ufeff]/g, '').trim();
    if (!s) { gap = true; continue; }
    const inner = WRAPPED.exec(s)?.[1] ?? s;
    rows.push({ ...line, s, inner, gap: gap && rows.length > 0, heading: readHeading(inner, !!line.numbered), cue: readCue(s) });
    gap = false;
  }
  const profile = profileOf(rows, !!options.paragraphs);
  const isHeading = rows.map((row) => row.hint ? row.hint === 'scene_heading' : profile.acceptHeading(row));
  // Word 稿里漏写时间的那一场：和已经认出的场次用同一级标题或同一种自动编号。全稿都没写时，按「标题 2」以下认。
  const mark = (row: Row) => (row.outline ? `h${row.outline}` : row.numbered ? 'number' : '');
  const marks = rows.filter((row, index) => isHeading[index] && mark(row)).map(mark);
  const sceneMark = (value: string) => (isHeading.includes(true) ? marks.filter((item) => item === value).length >= 2 : /^h[2-9]$/.test(value));
  const bySameMark = rows.map((row) => !row.hint && !!mark(row) && row.s.length <= 40 && !SENTENCE.test(row.s) && !ACT.test(row.s) && sceneMark(mark(row)));
  bySameMark.forEach((same, index) => { if (same) isHeading[index] = true; });
  const firstScene = isHeading.indexOf(true);
  /** 正文从第一场开始；一场都没有的（话剧、大纲），从第一幕 / 第一集开始。 */
  const opening = firstScene >= 0 ? firstScene : rows.findIndex(isAct);

  const out: ScriptElement[] = [];
  const headings: { element: ScriptElement; heading: Heading | null; body: string; literal: string }[] = [];
  const push = (type: ElementType, text: string) => { const element = newElement(type, escapeHtml(text)); out.push(element); return element; };
  const extend = (text: string) => { out[out.length - 1].text += `<br>${escapeHtml(text)}`; };
  /** 画外标记留在人物行，「（抬头）」这样的语气另成括号提示。 */
  const introduce = ({ name, voice, direction }: Cue) => {
    push('character', voice ? `${name}（${voice}）` : name);
    if (direction) push('parenthetical', `（${direction}）`);
  };
  const introduceLine = (text: string) => {
    const cue = readCue(`${text}：`);
    if (cue?.direction) introduce(cue); else push('character', text);
  };
  /** 正在等这个人说话（cue），或刚说完一段（speech）。 */
  let speaking: 'cue' | 'speech' | null = null;
  let introducing = false;

  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    const { s, inner, cue } = row;
    const last = out[out.length - 1];
    const ended = row.gap && !profile.doubleSpaced;
    const beforeScenes = opening > index;

    if (isHeading[index]) {
      const heading = row.heading;
      const extra: string[] = [];
      if (heading?.kind === 'strong' && !fieldsOf(heading.body).time) {
        // 「第一场」下面分行写着「地点：」「时间：」，并进场次标题：地点在前，时间在后。
        const place: string[] = [], time: string[] = [];
        for (let next = rows[index + 1]; next && !SENTENCE.test(next.inner) && next.inner.length <= 40; next = rows[index + 1]) {
          const [before, ...pairs] = next.inner.split(FIELD_LABEL);
          if (before || !pairs.length) break;
          for (let at = 0; at < pairs.length; at += 2) if (tidy(pairs[at + 1])) (/时间|日期/.test(pairs[at]) ? time : place).push(tidy(pairs[at + 1]));
          index += 1;
        }
        extra.push(...place, ...time);
      }
      headings.push({ element: push('scene_heading', ''), heading, body: tidy([heading?.body ?? inner, ...extra].join(' ')), literal: tidy([inner, ...extra].join(' ')) });
      speaking = null; introducing = false;
      continue;
    }

    if (row.hint && !(profile.style === 'cue' && cue && profile.isSpeaker(cue.name))) {
      if (row.hint === 'dialogue' && speaking === 'speech' && last.type === 'dialogue') extend(s);
      else push(row.hint, s);
      speaking = row.hint === 'dialogue' ? 'speech' : row.hint === 'character' || row.hint === 'parenthetical' ? 'cue' : null;
      continue;
    }
    if (isAct(row)) { push('act', inner); speaking = null; introducing = false; continue; }
    if (TRIANGLE.test(s)) { push('action', s.replace(TRIANGLE, '') || s); speaking = null; introducing = false; continue; }
    if (s.length <= 24 && TRANSITION.test(s)) { push('transition', s); speaking = null; continue; }
    if (s.length <= 40 && SHOT.test(s)) { push('shot', s); speaking = null; continue; }

    // 人物表、时间地点等栏目，以及第一场之前的片名、署名、人物小传，都不是场上的动作和台词。
    if (CAST_TITLE.test(inner) && (beforeScenes || /[:：]$/.test(inner))) { push('general', s); speaking = null; introducing = true; continue; }
    const label = readCue(inner);
    if (CAST.test(inner) || (label && INFO_LABELS.has(label.name))) { push('general', s); speaking = null; continue; }
    if (label && SOUND_LABELS.has(label.name)) { push('action', s); speaking = null; continue; }
    if (beforeScenes && (introducing || (cue && CAST_NOTE.test(cue.direction || cue.speech)))) { push('general', s); speaking = null; continue; }

    if (profile.style === 'cue' && cue && profile.isSpeaker(cue.name)) {
      introduce(cue);
      if (cue.speech) push(ONE_NOTE.test(cue.speech) ? 'parenthetical' : 'dialogue', cue.speech);
      speaking = cue.speech ? null : 'cue';
      continue;
    }
    if (profile.style === 'indent') {
      const depth = depthOf(row);
      const inside = depth >= profile.indent.base + 1;
      if (speaking && inside && PARENTHETICAL.test(s)) { push('parenthetical', s); speaking = 'cue'; continue; }
      if (depth >= profile.indent.name - 0.75 && bareName(s) && rows[index + 1] && !isHeading[index + 1]) { introduceLine(s); speaking = 'cue'; continue; }
      if (speaking && inside) { if (speaking === 'speech' && !row.gap) extend(s); else push('dialogue', s); speaking = 'speech'; continue; }
    } else {
      if (PARENTHETICAL.test(s)) {
        // 没有人在说话时，独占一行的括号写的是场上动作，不是某个人的语气。
        if (speaking && !ended) { push('parenthetical', s); speaking = 'cue'; }
        else { push(beforeScenes ? 'general' : profile.style === 'cue' || firstScene >= 0 ? 'action' : 'parenthetical', s); speaking = null; }
        continue;
      }
      if (speaking === 'cue' && !ended) { push('dialogue', s); speaking = 'speech'; continue; }
      if (startsSpeech(rows, index, isHeading, profile, speaking === 'speech' && !ended)) { introduceLine(s); speaking = 'cue'; continue; }
      if (speaking === 'speech' && !ended && !profile.linePerParagraph) { extend(s); continue; }
    }
    speaking = null;
    if (beforeScenes) push('general', s);
    else if (last?.type === 'action' && !row.gap && !profile.linePerParagraph) extend(s);
    else push('action', s);
  }

  // 手写场号和软件的自动场号完全一致就去掉，免得标题里出现两个场号；对不上则全稿原样保留。
  const ownNumbers = headings.some(({ heading }, index) => !!heading && heading.kind !== 'plain' && heading.number !== index + 1);
  for (const { element, body, literal } of headings) element.text = escapeHtml(ownNumbers ? literal : body || literal);
  return { elements: out.length ? out : [newElement('action', '')], ownNumbers };
}

/** 单行式：短行独占一行，下面紧跟它的对白（中间可以隔一行括号提示）。 */
function startsSpeech(rows: Row[], index: number, isHeading: boolean[], profile: Profile, midSpeech: boolean): boolean {
  const { s } = rows[index];
  if (!bareName(s)) return false;
  let at = index + 1;
  const follows = () => !!rows[at] && !isHeading[at] && !isAct(rows[at]) && (!rows[at].gap || profile.doubleSpaced);
  if (!follows()) return false;
  if (PARENTHETICAL.test(rows[at].s)) { at += 1; if (!follows()) return false; }
  if (TRIANGLE.test(rows[at].s) || TRANSITION.test(rows[at].s)) return false;
  const name = compactName(withoutNotes(s));
  const repeated = profile.repeats.get(s)! >= 2;
  if (profile.style === 'cue') return repeated && profile.isSpeaker(name) && !rows[at].cue;
  // 前一个人正说到一半，或者每行自成一段又不在空行之后：短句不等于人名，要在别处也这样出现过。
  const opensBlock = profile.spaced && (rows[index].gap || !index || isHeading[index - 1]);
  if (repeated || midSpeech || (profile.linePerParagraph && !opensBlock)) return repeated;
  return name.length <= 3 || !CLAUSE_WORD.test(name);
}

/* ------------------------------ 出入口 ------------------------------ */

export function indentOf(line: string): number {
  let width = 0;
  for (const char of line) {
    if (char === '\u3000') width += 1;
    else if (char === '\t') width += 2;
    else if (char === ' ' || char === '\u00a0') width += 0.5;
    else break;
  }
  return width;
}

export function draftFromText(text: string): Draft {
  return recognizeDraft(text.split(/\r\n?|[\n\u000b\u000c\u0085\u2028\u2029]/).map((line) => ({ text: line, indent: indentOf(line) })));
}

/** 粘贴的一整段像不像剧本：至少三行，有场次标题，或者同一个人说了不止一次话。普通文字、一两句台词不算。 */
export function scriptDraftFrom(text: string): Draft | null {
  if (text.split(/[\r\n]+/).filter((line) => line.trim()).length < 3) return null;
  const draft = draftFromText(text);
  const names = draft.elements.filter((element) => element.type === 'character').map((element) => normalizeName(element.text));
  const talks = names.length >= 2 && new Set(names).size < names.length;
  return talks || (draft.elements.length >= 3 && draft.elements.some((element) => element.type === 'scene_heading')) ? draft : null;
}

/** 导入后告诉作者认出了什么；一场都没认出来时也要说清楚。 */
export function describeDraft(elements: readonly ScriptElement[]): string {
  const count = (type: ElementType) => elements.filter((element) => element.type === type).length;
  const people = new Set(elements.filter((element) => element.type === 'character').map((element) => normalizeName(element.text)).filter(Boolean)).size;
  const scenes = count('scene_heading');
  const found = [scenes ? `${scenes} 场` : '', people ? `${people} 个人物` : '', count('dialogue') ? `${count('dialogue')} 段对白` : ''].filter(Boolean).join('、');
  return scenes ? `认出 ${found}` : `没有认出场次标题${found ? `，认出 ${found}` : ''}`;
}
