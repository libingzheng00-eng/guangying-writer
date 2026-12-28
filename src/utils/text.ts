/** 去除行内标记，得到纯文本 */
export function plain(html: string): string {
  if (!html) return '';
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

/**
 * 正文里没有任何标记或转义：这段文字本身就是它显示出来的样子，不必再交给 HTML 解析器。
 * 绝大多数段落都是这样；打开长剧本时逐段解析要花掉一百多毫秒。
 * 回车符和空字符会被解析器改写，所以也排除在外。
 */
export function isPlainMarkup(html: string): boolean {
  return !/[<&\r\0]/.test(html);
}

const ESC: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ESC[c]);
}

/** 统计中文字数：中文字符 + 英文单词 + 数字串 */
export function countWords(text: string): number {
  return countPlainWords(plain(text));
}

/** 与 countWords 相同，但传入已经去掉标记的纯文本（调用方已有缓存时用）。 */
export function countPlainWords(t: string): number {
  if (!t) return 0;
  const cjk = t.match(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff\u3040-\u30ff]/g)?.length ?? 0;
  const words = t.replace(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff\u3040-\u30ff]/g, ' ')
    .match(/[A-Za-z0-9_'’\-]+/g)?.length ?? 0;
  return cjk + words;
}


export function isBlank(html: string): boolean {
  return plain(html).trim() === '';
}

/** 英文引号 → 中文引号 */
export function smartQuotes(s: string): string {
  let out = s;
  let open = true;
  out = out.replace(/"/g, () => (open ? '“' : '”'));
  open = true;
  return out.replace(/"/g, () => {
    open = !open;
    return open ? '‘' : '’';
  });
}

/** 中文数字转阿拉伯数字（自动编号用不到，仅保留工具） */
export function cnNum(n: number): string {
  const chars = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
  if (n < 10) return chars[n];
  if (n < 20) return '十' + (n % 10 ? chars[n % 10] : '');
  if (n < 100) return chars[Math.floor(n / 10)] + '十' + (n % 10 ? chars[n % 10] : '');
  return String(n);
}


/**
 * 集号和场号写在一起的场号：「1-2」「第1-2场」「EP1-2」「1.2 日 内」。
 * 「1.2楼走廊」是第 1 场的二楼走廊，不算。
 */
export const EPISODE_SCENE = /^\s*(?:(?:第|场景|场次|场|SC?|EP?)?\s*([0-9０-９]{1,3}\s*[-－—–]\s*[0-9０-９]{1,3})(?![0-9０-９])(?:\s*[场場])?|([0-9０-９]{1,3}[.．][0-9０-９]{1,3})(?=[\s、，,：:日夜晨昏晚昼内外]))/i;

/**
 * 自动编号时，去掉场次标题里手写的序号前缀
 * 「1. 内景 咖啡厅 日」→「内景 咖啡厅 日」
 * 「1-2 日 内 客厅」是分集场号，不是自动场号的重复，整行保留。
 */
export function stripSceneNumber(text: string): string {
  if (EPISODE_SCENE.test(text)) return text;
  return text.replace(/^\s*\d+\s*[.、．:：-]\s*/, '').replace(/^\s*第\s*[0-9一二三四五六七八九十百]+\s*[场鏡镜]\s*[.、．:：-]?\s*/, '');
}

/** 关掉自动场号时，场号以作者写在标题里的为准：「1-2 日 内 客厅」「第12场 …」「12、…」。 */
export function writtenSceneNumber(text: string): { number: string; heading: string } {
  const match = EPISODE_SCENE.exec(text) || /^\s*第\s*([0-9一二三四五六七八九十百]+)\s*场/.exec(text) || /^\s*(\d+)\s*[场.、．:：]/.exec(text);
  if (!match) return { number: '', heading: text };
  return { number: (match[1] || match[2]).replace(/\s+/g, ''), heading: text.slice(match[0].length).replace(/^[\s.、．:：-]+/, '') };
}
