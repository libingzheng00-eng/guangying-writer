import type { ElementType, ScriptProject } from '../model/types';
import { ELEMENT_ORDER, fontStackOf } from '../model/elements';
import { escapeHtml, plain } from '../utils/text';
import { draftFromText } from './draftText';

/** 把纯文本旧稿认成剧本段落，规则见 draftText.ts。 */
export function fromPlainText(text: string): ScriptProject['elements'] {
  return draftFromText(text).elements;
}

/* ------------------------------ 导出 ------------------------------ */

function spaces(n: number, full = false): string {
  return full ? '　'.repeat(Math.max(0, Math.round(n / 2))) : ' '.repeat(Math.max(0, Math.round(n * 2)));
}

/** 导出为等宽排版的纯文本剧本 */
export function toPlainText(p: ScriptProject): string {
  const st = p.settings;
  const out: string[] = [];
  if (p.titlePage.show) {
    out.push(p.titlePage.title);
    if (p.titlePage.subtitle) out.push(p.titlePage.subtitle);
    if (p.titlePage.author) out.push(`编剧：${p.titlePage.author}`);
    out.push('');
    out.push('');
  }
  let sceneNo = 0;
  p.elements.forEach((el) => {
    if (el.type === 'note' && !st.printNotes) return;
    if (el.type === 'scene_heading') sceneNo += 1;
    const fmt = st.indent[el.type];
    const left = fmt?.left ?? 0;
    const text = plain(el.text).replace(/\n/g, '\n' + spaces(left, true));
    const prefix = spaces(left, true);
    let body = prefix + text;
    if (el.type === 'scene_heading' && st.autoNumberScenes) {
      body = `${sceneNo}. ${plain(el.text)}`;
    }
    out.push(body);
    if (el.type !== 'note' && el.type !== 'parenthetical') out.push('');
  });
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}

/** 导出为 Markdown */
export function toMarkdown(p: ScriptProject): string {
  const out: string[] = [];
  if (p.titlePage.show) {
    out.push(`# ${p.titlePage.title}`);
    if (p.titlePage.subtitle) out.push(`## ${p.titlePage.subtitle}`);
    if (p.titlePage.author) out.push(`> 编剧：${p.titlePage.author}`);
    out.push('');
  }
  let sceneNo = 0;
  let pendingChar = '';
  let pendingParen = '';
  // 人物名和提示写在同一行。对白中间插了提示、或者连着几段对白时，后面几段没有新的人物名，
  // 不写一对空的星号；人物、提示后面没有对白，也照样写出来，不能丢。
  const writeCue = () => {
    const cue = [pendingChar && `**${pendingChar}**`, pendingParen].filter(Boolean).join(' ');
    pendingChar = '';
    pendingParen = '';
    if (cue) out.push(cue, '');
  };
  p.elements.forEach((el) => {
    if (el.type === 'note') return;
    const text = plain(el.text).trim();
    if (el.type !== 'parenthetical' || pendingParen) writeCue();
    switch (el.type) {
      case 'act':
        out.push(`## ${text}`);
        out.push('');
        break;
      case 'scene_heading':
        sceneNo += 1;
        out.push(`### ${p.settings.autoNumberScenes ? `${sceneNo}. ` : ''}${text}`);
        out.push('');
        break;
      case 'action':
      case 'general':
        out.push(text);
        out.push('');
        break;
      case 'character':
        pendingChar = text;
        break;
      case 'parenthetical':
        pendingParen = text;
        break;
      case 'dialogue':
        out.push(text.replace(/\n/g, '\n\n'));
        out.push('');
        break;
      case 'transition':
        out.push(`*${text}*`);
        out.push('');
        break;
      case 'shot':
        out.push(`*${text}*`);
        out.push('');
        break;
      default:
        break;
    }
  });
  writeCue();
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}

/** 导出为 HTML（带内联样式的剧本） */
export function toHtml(p: ScriptProject): string {
  const st = p.settings;
  // This is an independent document: the app's CSP does not follow it to disk.
  // Project metadata is data, never a CSS declaration, attribute or HTML tag.
  const finite = (value: unknown, fallback: number) => typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  const positive = (value: unknown, fallback: number) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
  const body = p.elements
    .filter((el) => el.type !== 'note' || st.printNotes)
    .map((el) => {
      const type = ELEMENT_ORDER.includes(el.type) ? el.type : 'action';
      const fmt = st.indent?.[type];
      const align = fmt?.align === 'right' || fmt?.align === 'center' ? fmt.align : 'left';
      const css = [
        `margin-left:${finite(fmt?.left, 0)}em`,
        `margin-right:${finite(fmt?.right, 0)}em`,
        `text-align:${align}`,
        el.type === 'note' ? 'color:#888;font-style:italic' : '',
      ]
        .filter(Boolean)
        .join(';');
      return `<p class="el-${type}" style="${escapeHtml(css)}">${escapeHtml(plain(el.text)).replace(/\n/g, '<br>')}</p>`;
    })
    .join('\n');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>${escapeHtml(p.titlePage.title || p.name)}</title>
<style>
body{font-family:${fontStackOf(st.fontKey)};font-size:${positive(st.fontSize, 12)}pt;line-height:${positive(st.lineHeight, 1.6)};margin:4em auto;max-width:48em;padding:0 1em;}
p{margin:0 0 0.8em;}
.el-character{margin-top:1em;}
@media print{
  p{orphans:2;widows:2;}
  .el-scene_heading,.el-act,.el-character,.el-parenthetical,.el-shot{break-after:avoid;page-break-after:avoid;}
  .el-scene_heading,.el-act,.el-character,.el-parenthetical{break-inside:avoid;page-break-inside:avoid;}
}
</style></head><body>
${p.titlePage.show ? `<h1>${escapeHtml(p.titlePage.title)}</h1>` : ''}
${body}
</body></html>`;
}


export type { ElementType };
