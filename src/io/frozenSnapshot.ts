/*
 * 冻结快照：把屏幕上已经排好的内容写成一份只读网页，交给隔离的打印窗口。
 * 每个节点的显示样式都照抄浏览器算好的结果，不重新排版，也不依赖软件自己的样式表；
 * 文字仍可搜索和选择。长得一样的节点共用一条样式，节点上只留位置和大小：
 * 长剧本原来每个字的外框都带着整份样式，163 页有 123 MB，界面要停 18 秒。
 */

/** 工作区里的批注、历史等可能含私密草稿：整棵子树在读样式、读文字之前就跳过，不只是不画出来。 */
export const EXPORT_EXCLUDE = '[data-export-exclude]';
const NEVER = 'script, style, iframe, object, embed, link, meta';
const HIDE_CONTROLS = 'button, .writing-material-card__drag, .writing-select-box, .script-flow__tail, .titlepage-card__hint, input[type="checkbox"]';
const VOID_TAGS = new Set(['area', 'br', 'col', 'hr', 'img', 'wbr']);

/** 由伪元素画出来、但属于稿子的内容：译文、续说提示、修订色条。空段的提示字不算。 */
const GENERATED = {
  '::before': '.sc-el.has-rev',
  '::after': '.sc-el[data-contd], .sc-el[data-tr]',
} as const;
type Generated = keyof typeof GENERATED;

/** 动画、滚动、鼠标和光标，以及和上下左右重复的 block / inline 写法，对纸面没有影响，不抄。 */
const NOT_ON_PAPER = /^(?:--|animation|transition|view-t|timeline-|scroll-|overscroll|caret-|cursor$|content$|pointer-events$|touch-action$|user-select$|-webkit-user-|-webkit-tap|-?(?:webkit-)?app-region$|window-drag$|interactivity$|interest-)|(?:^|-)(?:block|inline)(?:-|$)|^border-(?:start|end)-(?:start|end)-radius$/;
/** 由排版得出、几乎每个节点都不同的值，写在节点自己身上。 */
const PLACE = ['width', 'height', 'top', 'right', 'bottom', 'left', 'perspective-origin', 'transform-origin'];
/**
 * 浏览器报出来的长度只有六位有效数字，排版时又按 1/64 像素向下取整，76.78125 报成 76.7812，抄过去就矮了 1/64。
 * 每段矮一丝，几百段累起来就差几个像素；宽度窄一丝，刚好放得下的一行还会把最后一个字挤到下一行。补回这一点再写。
 */
const ROUNDING_PX = 0.0095;
/** 纸面照屏幕的颜色印，不让打印程序自行变淡。 */
const EXACT_COLOR = '-webkit-print-color-adjust:exact;print-color-adjust:exact';
/** 不影响默认样式的属性；其余属性（type、lang、dir、hidden…）不同，就不能共用一条样式。 */
const PLAIN_ATTRIBUTE = /^(?:class|style|id|title|alt|src|role|tabindex|placeholder|spellcheck|draggable|value|data-.*|aria-.*)$/;

const escapeText = (text: string) => text.replace(/[&<>\u00a0]/g, (c) => c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&nbsp;');
const escapeAttribute = (text: string) => escapeText(text).replace(/"/g, '&quot;');

/** 浏览器算好的 content 是几段带引号的文字：接起来，并还原转义。none 和 normal 返回 null。 */
export function generatedText(content: string): string | null {
  const strings = content.match(/"(?:[^"\\]|\\[\s\S])*"/g);
  if (!strings) return null;
  return strings.map((text) => text.slice(1, -1).replace(/\\(?:([0-9a-f]{1,6})\s?|([\s\S]))/gi,
    (_, code: string, char: string) => code ? String.fromCodePoint(parseInt(code, 16)) : char)).join('');
}

/** 所有样式表和行内样式写过的属性名。读不到某张样式表时返回 null，改为逐个节点读全部属性。 */
function declaredNames(root: HTMLElement): Set<string> | null {
  const names = new Set<string>();
  const add = (style: CSSStyleDeclaration) => { for (let i = 0; i < style.length; i += 1) names.add(style[i]); };
  const visit = (rules: CSSRuleList) => {
    for (const rule of Array.from(rules) as (CSSRule & Partial<Pick<CSSStyleRule, 'style' | 'cssRules'>>)[]) {
      if (rule.style) add(rule.style);
      if (rule.cssRules) visit(rule.cssRules);
    }
  };
  try {
    for (const sheet of [...Array.from(document.styleSheets), ...(document.adoptedStyleSheets || [])]) visit(sheet.cssRules);
  } catch {
    return null;
  }
  add(root.style);
  root.querySelectorAll<HTMLElement>('[style]').forEach((node) => { if (node.style) add(node.style); });
  return names;
}

/** 一种外观：共用的样式名，和算好的字色（子节点要拿来比较是不是继承的）。 */
interface Look { name: string; color: string }

/** 写好的一个节点：开头、里面、结尾分开给，外面可以换掉它的位置，或者只要其中几样。 */
export interface FrozenBox {
  look: Look;
  /** extra 写在最后，盖过照抄的样式。 */
  open(extra?: string): string;
  inner(): string;
  close: string;
}

export interface SnapshotOptions {
  /** 在照抄的样式后面补几句，例如 A4 版把字印成黑色。 */
  adjust?: (source: HTMLElement, color: string, parentColor: string) => string;
}

export class FrozenSnapshot {
  /** 要抄的全部属性，保持浏览器列出的顺序：简写和分写同时出现时，后写的生效。 */
  private readonly names: string[];
  /** 其中有样式写过、节点之间会不同的那些。没有任何样式写过的，由标签和上级决定，每种外观只读一次。 */
  private readonly varying: string[];
  private readonly looks = new Map<string, Look>();
  private readonly rules = new Map<string, string>();
  readonly outside: Look;

  constructor(root: HTMLElement, private readonly options: SnapshotOptions = {}) {
    this.names = Array.from(getComputedStyle(root)).filter((name) => !NOT_ON_PAPER.test(name) && !PLACE.includes(name));
    const declared = declaredNames(root);
    this.varying = declared ? this.names.filter((name) => declared.has(name)) : this.names;
    this.outside = { name: '', color: root.parentElement ? getComputedStyle(root.parentElement).color : '' };
  }

  /** 全部共用样式。写完所有节点以后再取。 */
  get css(): string {
    return Array.from(this.rules, ([text, name]) => `.${name}{${text}}`).join('\n');
  }

  /** 一个节点连同里面的内容。不该出现在 PDF 里的返回空串。 */
  html(source: Node, parent: Look): string {
    if (source.nodeType === Node.TEXT_NODE) return escapeText((source as Text).data);
    const box = source instanceof HTMLElement ? this.box(source, parent) : null;
    return box ? box.open() + box.inner() + box.close : '';
  }

  box(source: HTMLElement, parent: Look): FrozenBox | null {
    if (source.matches(EXPORT_EXCLUDE) || source.matches(NEVER)) return null;
    const form = source instanceof HTMLInputElement || source instanceof HTMLTextAreaElement;
    const tag = form ? 'div' : source.tagName.toLowerCase();
    const style = getComputedStyle(source);
    const hidden = source.matches(HIDE_CONTROLS) ? 'visibility:hidden' : '';
    const look = this.look(source, style, parent, tag, [hidden, this.options.adjust?.(source, style.color, parent.color)].filter(Boolean).join(';'));
    // 不带走事件、链接、可编辑等活动属性，也不带走工程外的网络地址。
    let head = `<${tag} class="${escapeAttribute([look.name, source.className].filter(Boolean).join(' '))}"`;
    if (source.dataset.id) head += ` data-id="${escapeAttribute(source.dataset.id)}"`;
    if (source.dataset.type) head += ` data-type="${escapeAttribute(source.dataset.type)}"`;
    if (source instanceof HTMLImageElement) {
      head += ` alt="${escapeAttribute(source.alt)}"`;
      // 工程图片是内嵌 data URL，不去外网取图。没有写明类型的有效 PNG 也是图片：
      // 以实际解码成功为准，不能把软件里看得见的图从 PDF 里静默删掉。
      if (source.src.startsWith('data:') && source.naturalWidth > 0) head += ` src="${escapeAttribute(source.src)}"`;
    }
    let place = this.place(style);
    if (form) {
      const rect = source.getBoundingClientRect();
      place += `;width:${rect.width}px;height:${rect.height}px;box-sizing:border-box;flex:none;overflow:hidden`;
    }
    return {
      look,
      open: (extra) => `${head} style="${escapeAttribute(extra ? `${place};${extra}` : place)}">`,
      inner: () => form ? this.formText(source) : this.generated(source, '::before', look) +
        Array.from(source.childNodes, (child) => this.html(child, look)).join('') + this.generated(source, '::after', look),
      close: VOID_TAGS.has(tag) ? '' : `</${tag}>`,
    };
  }

  private formText(source: HTMLInputElement | HTMLTextAreaElement): string {
    const wrap = source instanceof HTMLTextAreaElement ? 'pre-wrap' : 'pre';
    return `<div style="white-space:${wrap};transform:translate(${-source.scrollLeft}px,${-source.scrollTop}px)">${escapeText(source.value)}</div>`;
  }

  /** 译文、续说和修订色条不是真正的文字节点，补成普通文字才会印出来；工程正文不受影响。 */
  private generated(source: HTMLElement, pseudo: Generated, parent: Look): string {
    if (!source.matches(GENERATED[pseudo])) return '';
    const style = getComputedStyle(source, pseudo);
    const text = generatedText(style.content);
    if (text === null) return '';
    const look = this.look(source, style, parent, pseudo, '');
    return `<span class="${look.name}" style="${escapeAttribute(this.place(style))}">${escapeText(text)}</span>`;
  }

  private place(style: CSSStyleDeclaration): string {
    return PLACE.map((name) => {
      const value = style.getPropertyValue(name);
      const size = (name === 'width' || name === 'height') && /^[\d.]+px$/.test(value) ? parseFloat(value) : 0;
      return `${name}:${size ? `${+(size + ROUNDING_PX).toFixed(4)}px` : value}`;
    }).join(';');
  }

  private look(source: HTMLElement, style: CSSStyleDeclaration, parent: Look, tag: string, extra: string): Look {
    let key = `${parent.name}\n${tag}\n${extra}`;
    for (const { name, value } of Array.from(source.attributes)) if (!PLAIN_ATTRIBUTE.test(name)) key += `\n${name}=${value}`;
    for (const name of this.varying) key += `\n${style.getPropertyValue(name)}`;
    let look = this.looks.get(key);
    if (!look) {
      const text = [...this.names.map((name) => `${name}:${style.getPropertyValue(name)}`), EXACT_COLOR, extra]
        .filter(Boolean).join(';').replace(/<\//g, '<\\/');
      let name = this.rules.get(text);
      if (!name) this.rules.set(text, name = `gy${this.rules.size}`);
      look = { name, color: style.color };
      this.looks.set(key, look);
    }
    return look;
  }
}
