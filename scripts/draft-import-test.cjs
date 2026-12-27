/** 旧稿导入：文字识别、Word 正文、文件编码，以及真实 App 里的打开、导入、粘贴和新建。
 * 只用合成文字、内存里现做的 .docx 和独立临时目录；不打开文件选择窗口，不读系统剪贴板。
 * jsdom 没有原生选区排版和输入法，这些另在真实 Electron 里验收。
 */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const Module = require('node:module');
const { JSDOM } = require('jsdom');
const { decodeText, readWord } = require('../electron/draftFile');
const { createFileAccess, LEDGER_NAME } = require('../electron/fileAccess');
const repo = path.resolve(__dirname, '..');
const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://draft-import-test.invalid/', pretendToBeVisual: true });
const w = dom.window;
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Node', 'NodeFilter', 'Element', 'Event', 'InputEvent', 'KeyboardEvent', 'MouseEvent', 'FocusEvent', 'CompositionEvent', 'DOMParser', 'Range', 'Selection', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'MutationObserver', 'localStorage']) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? w : w[key] });
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
w.HTMLElement.prototype.scrollIntoView = () => {};
const nativeFocus = w.HTMLElement.prototype.focus;
w.HTMLElement.prototype.focus = function (options) {
  if (this.matches('.sc-el--editable[contenteditable="true"]')) this.tabIndex = 0;
  return nativeFocus.call(this, options);
};
const React = require('react');
const { act } = React;
const { createRoot } = require('react-dom/client');
const errors = [], originalError = console.error;
console.error = (...args) => { errors.push(args.map(String).join(' ')); originalError(...args); };
w.addEventListener('error', event => errors.push(event.message));

let checks = 0, root;
const check = (label, actual, expected = true) => { assert.deepEqual(actual, expected, label); checks++; };
const group = name => console.log(`PASS ${name}`);

/* 段落类型的单字记法：期望值写成「类型｜文字」，和剧本一样逐行对照。 */
const SHORT = { act: '幕', scene_heading: '场', action: '动', character: '人', parenthetical: '提', dialogue: '白', transition: '转', shot: '镜', general: '般', note: '备' };
const shown = elements => elements.map(element => `${SHORT[element.type]}｜${element.text}`);
const lines = text => text.replace(/^\n/, '').replace(/\n\s*$/, '').split('\n');

/* ------------------------------ 1. 文字稿的几种写法 ------------------------------ */

// [写法, 原稿, 期望段落, 是否沿用原稿场号]
const TEXTS = [
  ['国内通用格式', `
《还书》

第1场 内景 旧书店 夜
人物：周岚、陈默
△雨水顺着卷帘门往下淌。
周岚：店里打烊了。
陈默：我不买书。我来还一本书。
周岚（抬头）：还书？
△陈默把一本湿透的书放在柜台上。

第2场 外景 巷口 夜
人物：陈默
△陈默站在雨里。
陈默（OS）：她果然不记得我了。
`, `
般｜《还书》
场｜内景 旧书店 夜
般｜人物：周岚、陈默
动｜雨水顺着卷帘门往下淌。
人｜周岚
白｜店里打烊了。
人｜陈默
白｜我不买书。我来还一本书。
人｜周岚
提｜（抬头）
白｜还书？
动｜陈默把一本湿透的书放在柜台上。
场｜外景 巷口 夜
般｜人物：陈默
动｜陈默站在雨里。
人｜陈默（OS）
白｜她果然不记得我了。
`],
  ['短剧格式沿用分集场号', `
第一集
1-1 日 内 林家别墅客厅
人物：林晚、顾深
△林晚推门而入。
林晚：签字吧。
顾深（冷笑）：你想清楚了？
林晚OS：三年了，够了。
1-2 夜 外 别墅门口
△大雨。
`, `
幕｜第一集
场｜1-1 日 内 林家别墅客厅
般｜人物：林晚、顾深
动｜林晚推门而入。
人｜林晚
白｜签字吧。
人｜顾深
提｜（冷笑）
白｜你想清楚了？
人｜林晚（OS）
白｜三年了，够了。
场｜1-2 夜 外 别墅门口
动｜大雨。
`, true],
  ['时间地点分行写', `
第一场
时间：夜
地点：旧书店
人物：周岚，陈默
△雨声。
周岚：打烊了。
陈默：我来还书。

第二场
地点：巷口
时间：夜
陈默站在雨里。
`, `
场｜旧书店 夜
般｜人物：周岚，陈默
动｜雨声。
人｜周岚
白｜打烊了。
人｜陈默
白｜我来还书。
场｜巷口 夜
动｜陈默站在雨里。
`],
  ['整行套方括号', `
【第一场】
【时间：夜  地点：旧书店】
【人物：周岚、陈默】
（周岚关灯）
周岚：（低声）打烊了。
陈默：（没有动）我来还书。
【字幕：三年前】
`, `
场｜旧书店 夜
般｜【人物：周岚、陈默】
动｜（周岚关灯）
人｜周岚
提｜（低声）
白｜打烊了。
人｜陈默
提｜（没有动）
白｜我来还书。
动｜【字幕：三年前】
`],
  ['第一场之前的人物小传和梗概', `
《还书》
编剧：某某

人物介绍
周岚：女，32岁，旧书店店主。
陈默：男，35岁，从外地回来。

故事梗概：
二十年前借走的一本书，在雨夜里还了回来。

第1场 旧书店 夜 内
周岚：打烊了。
陈默：我来还书。
`, `
般｜《还书》
般｜编剧：某某
般｜人物介绍
般｜周岚：女，32岁，旧书店店主。
般｜陈默：男，35岁，从外地回来。
般｜故事梗概：
般｜二十年前借走的一本书，在雨夜里还了回来。
场｜旧书店 夜 内
人｜周岚
白｜打烊了。
人｜陈默
白｜我来还书。
`],
  ['分集各自从第1场编号', `
第一集 重逢
第1场 旧书店 夜 内
周岚：打烊了。
第2场 巷口 夜 外
△陈默站在雨里。
第二集 还书
第1场 旧书店 日 内
陈默：我来还书。
`, `
幕｜第一集 重逢
场｜第1场 旧书店 夜 内
人｜周岚
白｜打烊了。
场｜第2场 巷口 夜 外
动｜陈默站在雨里。
幕｜第二集 还书
场｜第1场 旧书店 日 内
人｜陈默
白｜我来还书。
`, true],
  ['从第12场写起', `
12、旧书店 夜 内
周岚：打烊了。
13、巷口 夜 外
陈默：走吧。
`, `
场｜12、旧书店 夜 内
人｜周岚
白｜打烊了。
场｜13、巷口 夜 外
人｜陈默
白｜走吧。
`, true],
  ['人物名独占一行，没有空行', `
内景 旧书店 夜
雨水顺着卷帘门往下淌。
周岚
店里打烊了。
陈默
我不买书。
周岚
（抬头）
还书？
陈默把一本湿透的书放在柜台上。
陈默
二十年前借的。
`, `
场｜内景 旧书店 夜
动｜雨水顺着卷帘门往下淌。
人｜周岚
白｜店里打烊了。
人｜陈默
白｜我不买书。
人｜周岚
提｜（抬头）
白｜还书？
动｜陈默把一本湿透的书放在柜台上。
人｜陈默
白｜二十年前借的。
`],
  ['人物名独占一行，对白里有冒号', `
1. 内景 旧书店 夜

周岚
我告诉你：别来了。
他说：不行。

陈默
你想说什么：直说。

周岚合上书。
`, `
场｜内景 旧书店 夜
人｜周岚
白｜我告诉你：别来了。<br>他说：不行。
人｜陈默
白｜你想说什么：直说。
动｜周岚合上书。
`],
  ['英文格式', `
FADE IN:

INT. BOOKSTORE - NIGHT

Rain runs down the shutter.

ZHOU LAN
We are closed.

CHEN MO
(quietly)
I am returning a book.

CUT TO:
`, `
转｜FADE IN:
场｜INT. BOOKSTORE - NIGHT
动｜Rain runs down the shutter.
人｜ZHOU LAN
白｜We are closed.
人｜CHEN MO
提｜(quietly)
白｜I am returning a book.
转｜CUT TO:
`],
  ['缩进区分人物和对白', `
内景 旧书店 夜
雨水顺着卷帘门往下淌。
　　　　　　　　周岚
　　　　店里打烊了。
　　　　　　　　陈默
　　　　　（没有动）
　　　　我不买书。
　　　　我来还一本书。
陈默把书放在柜台上。
`, `
场｜内景 旧书店 夜
动｜雨水顺着卷帘门往下淌。
人｜周岚
白｜店里打烊了。
人｜陈默
提｜（没有动）
白｜我不买书。<br>我来还一本书。
动｜陈默把书放在柜台上。
`],
  ['群演、系统音和画外标记', `
1-1 日 内 宴会厅
人物：苏晚、宾客若干
△众人议论纷纷。
宾客1：这就是苏家大小姐？
众人（齐声）：啊？
系统提示音：叮！恭喜宿主。
苏晚（OS，冷笑）：三年了。
字幕：三年后
音效：玻璃碎裂声
苏晚：
都给我听好了。
`, `
场｜1-1 日 内 宴会厅
般｜人物：苏晚、宾客若干
动｜众人议论纷纷。
人｜宾客1
白｜这就是苏家大小姐？
人｜众人
提｜（齐声）
白｜啊？
人｜系统提示音
白｜叮！恭喜宿主。
人｜苏晚（OS）
提｜（冷笑）
白｜三年了。
动｜字幕：三年后
动｜音效：玻璃碎裂声
人｜苏晚
白｜都给我听好了。
`, true],
  ['中间一场漏写内外景', `
1、旧书店 内 夜
周岚：打烊了。
2、巷口 外 夜
陈默：走吧。
3、出租车
陈默：去火车站。
4、站台 外 夜
陈默：再见。
`, `
场｜旧书店 内 夜
人｜周岚
白｜打烊了。
场｜巷口 外 夜
人｜陈默
白｜走吧。
场｜出租车
人｜陈默
白｜去火车站。
场｜站台 外 夜
人｜陈默
白｜再见。
`],
  ['点号分集场号，每集只有一场', `
1.1 日 内 旧书店
周岚：打烊了。
2.1 夜 外 巷口
陈默：我来还书。
2.2 天台
周岚：又是你。
`, `
场｜1.1 日 内 旧书店
人｜周岚
白｜打烊了。
场｜2.1 夜 外 巷口
人｜陈默
白｜我来还书。
场｜2.2 天台
人｜周岚
白｜又是你。
`, true],
  ['序号后面紧跟楼层，不是分集场号', `
1.2楼走廊 日 内
周岚：打烊了。
2.3楼天台 夜 外
陈默：我来还书。
`, `
场｜2楼走廊 日 内
人｜周岚
白｜打烊了。
场｜3楼天台 夜 外
人｜陈默
白｜我来还书。
`],
  ['集号和场号连着写', `
第1-1场 旧书店 日 内
周岚：打烊了。
第1-2场 天台
陈默：我来还书。
1集3场 巷口 夜 外
周岚：又是你。
EP1-4 旧书店 日 内
陈默：是我。
S01-5 站台 夜 外
周岚：再见。
1-6日内旧书店
陈默：再见。
`, `
场｜第1-1场 旧书店 日 内
人｜周岚
白｜打烊了。
场｜第1-2场 天台
人｜陈默
白｜我来还书。
场｜1集3场 巷口 夜 外
人｜周岚
白｜又是你。
场｜EP1-4 旧书店 日 内
人｜陈默
白｜是我。
场｜S01-5 站台 夜 外
人｜周岚
白｜再见。
场｜1-6日内旧书店
人｜陈默
白｜再见。
`, true],
  ['1场、SC2、S3 这样的场号', `
1场 旧书店 日 内
周岚：打烊了。
SC2 巷口 夜 外
陈默：我来还书。
S3. 站台 夜 外
S7 车间外面停着一辆车
周岚：再见。
第4场日内旧书店
陈默：再见。
`, `
场｜旧书店 日 内
人｜周岚
白｜打烊了。
场｜巷口 夜 外
人｜陈默
白｜我来还书。
场｜站台 夜 外
动｜S7 车间外面停着一辆车
人｜周岚
白｜再见。
场｜日内旧书店
人｜陈默
白｜再见。
`],
  ['季和集连写的编号整个保留', `
S01E01 旧书店 日 内
周岚：打烊了。
S01E02 巷口 夜 外
陈默：我来还书。
`, `
场｜S01E01 旧书店 日 内
人｜周岚
白｜打烊了。
场｜S01E02 巷口 夜 外
人｜陈默
白｜我来还书。
`],
  ['话剧：人名后只空一格', `
还书
（两幕话剧）

人物
周岚　旧书店店主，三十二岁。
陈默　从外地回来的人。

第一幕
〔雨夜，旧书店里只亮着一盏灯。
周　岚　（没有抬头）打烊了。
陈　默　我来还书。
周　岚　（抬头）
〔伙计上。
伙计　老板，雨更大了。
陈　默　二十年前借的。
第二幕
〔同一地点，次日。
周　岚　他走了。
`, `
般｜还书
般｜（两幕话剧）
般｜人物
般｜周岚　旧书店店主，三十二岁。
般｜陈默　从外地回来的人。
幕｜第一幕
动｜〔雨夜，旧书店里只亮着一盏灯。
人｜周岚
提｜（没有抬头）
白｜打烊了。
人｜陈默
白｜我来还书。
人｜周岚
提｜（抬头）
动｜〔伙计上。
动｜伙计　老板，雨更大了。
人｜陈默
白｜二十年前借的。
幕｜第二幕
动｜〔同一地点，次日。
人｜周岚
白｜他走了。
`],
  ['冒号稿里反复用同一个词开头的动作', `
第1场 旧书店 日 内
此时　周岚抬头看向窗外
周岚：打烊了。
陈默：我来还书。
此时　陈默转身离开
周岚：等等。
`, `
场｜旧书店 日 内
动｜此时　周岚抬头看向窗外
人｜周岚
白｜打烊了。
人｜陈默
白｜我来还书。
动｜此时　陈默转身离开
人｜周岚
白｜等等。
`],
  ['名字独占一行的稿子里反复用同一个词开头的动作', `
第1场 旧书店 日 内

此时　雨下得更大了。

周岚
打烊了。

陈默
我来还书。

此时　灯灭了一盏。

周岚
等等。

陈默
还有事？

周岚
书呢？

陈默
在这里。
`, `
场｜旧书店 日 内
动｜此时　雨下得更大了。
人｜周岚
白｜打烊了。
人｜陈默
白｜我来还书。
动｜此时　灯灭了一盏。
人｜周岚
白｜等等。
人｜陈默
白｜还有事？
人｜周岚
白｜书呢？
人｜陈默
白｜在这里。
`],
  ['没有对白的分场稿里，同一个词开头的动作不是台词', `
第1场 旧书店 日 内
此时　雨下得更大了。
周岚收拾书架。
陈默推门进来。
周岚没有抬头。
第2场 巷口 夜 外
陈默站在雨里。
此时　灯灭了一盏。
周岚追出来。
`, `
场｜旧书店 日 内
动｜此时　雨下得更大了。
动｜周岚收拾书架。
动｜陈默推门进来。
动｜周岚没有抬头。
场｜巷口 夜 外
动｜陈默站在雨里。
动｜此时　灯灭了一盏。
动｜周岚追出来。
`],
  ['1集1场', `
1集1场 旧书店 日 内
周岚：打烊了。
1集2场 巷口 夜 外
陈默：我来还书。
`, `
场｜1集1场 旧书店 日 内
人｜周岚
白｜打烊了。
场｜1集2场 巷口 夜 外
人｜陈默
白｜我来还书。
`, true],
  ['分集大纲：片名不是人物', `
《还书》分集大纲
第一集 重逢
陈默回到老街，在旧书店门口站了很久。
第二集 还书
周岚发现书里夹着一封信。
`, `
般｜《还书》分集大纲
幕｜第一集 重逢
动｜陈默回到老街，在旧书店门口站了很久。
幕｜第二集 还书
动｜周岚发现书里夹着一封信。
`],
  // 下面几种不是剧本，不能硬拆成场次、人物。
  ['日记里反复用同一个词开头', `
今天　我去了书店。
今天　天气不错。
后来　我们聊了很久，说起二十年前的事。
后来　雨停了。
`, `
动｜今天　我去了书店。<br>今天　天气不错。<br>后来　我们聊了很久，说起二十年前的事。<br>后来　雨停了。
`],
  ['散文里的冒号', `
今天去了一家旧书店。
老板姓周，人很和气。

她说起二十年前的事：那时候雨下得很大。
临走时我买了三样东西：书、笔、一张明信片。
`, `
动｜今天去了一家旧书店。<br>老板姓周，人很和气。
动｜她说起二十年前的事：那时候雨下得很大。<br>临走时我买了三样东西：书、笔、一张明信片。
`],
  ['编号清单不是场次', `
1. 周岚走进书店，拿起一本书。
2. 陈默站在门口，没有打伞。
3. 雨停了。
`, `
动｜1. 周岚走进书店，拿起一本书。<br>2. 陈默站在门口，没有打伞。<br>3. 雨停了。
`],
  ['「第一场雪」不是场次', `
第一场雪落下来的时候，周岚正在关门。
第二场雪一直没有来。
`, `
动｜第一场雪落下来的时候，周岚正在关门。<br>第二场雪一直没有来。
`],
];

/* ------------------------------ 2. 现做一个 .docx ------------------------------ */

const xml = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const run = text => `<w:r><w:t xml:space="preserve">${xml(text)}</w:t></w:r>`;
const p = (text, pPr = '') => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}${text.startsWith('<') ? text : run(text)}</w:p>`;
const style = (id, name, pPr = '', extra = '') => `<w:style w:type="paragraph" w:styleId="${id}"${extra}><w:name w:val="${name}"/>${pPr}</w:style>`;
const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const word = (body, styles = '') => ({ document: `<?xml version="1.0"?><w:document ${NS}><w:body>${body}<w:sectPr/></w:body></w:document>`, styles: styles && `<?xml version="1.0"?><w:styles ${NS}>${styles}</w:styles>` });

/** 只够测试用的 ZIP：CRC 不参与读取，留 0。 */
function zip(files, { stored = false, comment = '' } = {}) {
  const locals = [], directory = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.from(content), body = stored ? raw : zlib.deflateRawSync(raw), label = Buffer.from(name);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(stored ? 0 : 8, 8);
    local.writeUInt32LE(body.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(label.length, 26);
    const entry = Buffer.alloc(46); entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(stored ? 0 : 8, 10);
    entry.writeUInt32LE(body.length, 20); entry.writeUInt32LE(raw.length, 24); entry.writeUInt16LE(label.length, 28); entry.writeUInt32LE(offset, 42);
    locals.push(local, label, body); directory.push(entry, label); offset += 30 + label.length + body.length;
  }
  const listing = Buffer.concat(directory), end = Buffer.alloc(22), note = Buffer.from(comment);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(directory.length / 2, 8); end.writeUInt16LE(directory.length / 2, 10);
  end.writeUInt32LE(listing.length, 12); end.writeUInt32LE(offset, 16); end.writeUInt16LE(note.length, 20);
  return Buffer.concat([...locals, listing, end, note]);
}
const docx = ({ document, styles }, options) => zip({ '[Content_Types].xml': '<Types/>', 'word/document.xml': document, ...(styles ? { 'word/styles.xml': styles } : {}) }, options);

const ind = twips => `<w:ind w:left="${twips}"/>`;
const HOLLYWOOD = `
场｜内景 旧书店 夜
动｜雨水顺着卷帘门往下淌。
人｜周岚
白｜店里打烊了。
人｜陈默
提｜（没有动）
白｜我不买书。
动｜他转身。
`;
// [写法, 文档, 期望段落]
const WORDS = [
  ['普通段落，和文字稿同样的写法', word(TEXTS[0][1].replace(/^\n/, '').split('\n').map(line => p(line)).join('')), TEXTS[0][2]],
  ['段落缩进区分人物和对白', word([p('内景 旧书店 夜'), p('雨水顺着卷帘门往下淌。'), p('周岚', ind(3685)), p('店里打烊了。', ind(1701)),
    p('陈默', ind(3685)), p('（没有动）', ind(2551)), p('我不买书。', ind(1701)), p('他转身。')].join('')), HOLLYWOOD],
  ['人物居中，缩进写在样式里', word([p('内景 旧书店 夜'), p('雨水顺着卷帘门往下淌。'), p('周岚', '<w:jc w:val="center"/>'), p('店里打烊了。', '<w:pStyle w:val="child"/>'),
    p('陈默', '<w:jc w:val="center"/>'), p('（没有动）', '<w:jc w:val="center"/>'), p('我不买书。', '<w:pStyle w:val="child"/>'), p('他转身。')].join(''),
  style('n', 'Normal', '', ' w:default="1"') + style('base', 'Body Text', `<w:pPr>${ind(1417)}</w:pPr>`) + style('child', '正文台词', '<w:basedOn w:val="base"/>')), HOLLYWOOD],
  ['样式名已写明段落类型', word([['sc', '旧书店，雨夜'], ['ac', '周岚合上书'], ['ch', '周岚'], ['di', '店里打烊了'], ['ch', '陈默'], ['pa', '（没有动）'], ['di', '我来还书'], ['ac', '雨停了']]
    .map(([id, text]) => p(text, `<w:pStyle w:val="${id}"/>`)).join(''),
  style('sc', '场景标题') + style('ac', '动作') + style('ch', '人物') + style('di', '对白') + style('pa', '括号')), `
场｜旧书店，雨夜
动｜周岚合上书
人｜周岚
白｜店里打烊了
人｜陈默
提｜（没有动）
白｜我来还书
动｜雨停了
`],
  ['表格里写人物和对白', word(`<w:tbl><w:tr>${['1', '旧书店', '内', '夜'].map(text => `<w:tc>${p(text)}</w:tc>`).join('')}</w:tr></w:tbl><w:tbl>${
    [['周岚', '店里打烊了。'], ['陈默', '我不买书。'], ['周岚', '还书？']].map(row => `<w:tr>${row.map(text => `<w:tc>${p(text)}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`), `
场｜旧书店 内 夜
人｜周岚
白｜店里打烊了。
人｜陈默
白｜我不买书。
人｜周岚
白｜还书？
`],
  ['整篇只有一个段落，用换行分行', word(p(['1-1 日 内 客厅', '人物：林晚、顾深', '△林晚推门。', '林晚：签字吧。', '顾深（冷笑）：你想清楚了？'].map(run).join('<w:r><w:br/></w:r>'))), `
场｜1-1 日 内 客厅
般｜人物：林晚、顾深
动｜林晚推门。
人｜林晚
白｜签字吧。
人｜顾深
提｜（冷笑）
白｜你想清楚了？
`],
  ['修订：删掉和移走的不要，新增的要', word([p('第1场 旧书店 夜 内'), p(`${run('周岚：')}<w:del><w:r><w:delText>明天再来。</w:delText></w:r></w:del><w:ins>${run('店里打烊了。')}</w:ins><w:moveFrom>${run('挪走的话。')}</w:moveFrom>`), p('陈默：我来还书。')].join('')), `
场｜旧书店 夜 内
人｜周岚
白｜店里打烊了。
人｜陈默
白｜我来还书。
`],
  ['场次用自动编号，漏写时间的一场也认得', word([['旧书店 夜', '周岚：店里打烊了。'], ['巷口 夜', '陈默：她不记得我了。'], ['站台', '陈默：走吧。']]
    .map(([heading, line]) => p(heading, '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="3"/></w:numPr>') + p(line)).join('')), `
场｜旧书店 夜
人｜周岚
白｜店里打烊了。
场｜巷口 夜
人｜陈默
白｜她不记得我了。
场｜站台
人｜陈默
白｜走吧。
`],
  ['只用「标题 2」标出场次，目录不进正文', word([p('还书', '<w:pStyle w:val="h1"/>'), p('旧书店\t1', '<w:pStyle w:val="t1"/>'), p('旧书店', '<w:pStyle w:val="h2"/>'), p('周岚：店里打烊了。'), p('巷口', '<w:pStyle w:val="h2"/>'), p('陈默：她不记得我了。')].join(''),
    style('h1', 'heading 1') + style('h2', 'heading 2') + style('t1', 'toc 1')), `
般｜还书
场｜旧书店
人｜周岚
白｜店里打烊了。
场｜巷口
人｜陈默
白｜她不记得我了。
`],
  ['文本框里的字另起一段，不丢', word([p('第1场 旧书店 夜 内'), p(`${run('△雨声。')}<w:r><w:pict><w:txbxContent>${p('△门铃响了。')}</w:txbxContent></w:pict></w:r>`), p('周岚：打烊了。')].join('')), `
场｜旧书店 夜 内
动｜雨声。
动｜门铃响了。
人｜周岚
白｜打烊了。
`],
];

(async () => {
  const built = await require('esbuild').build({ stdin: { contents: `export {default as App} from './src/App';
    export {useStore} from './src/store/store'; export {createProject, deriveScenes} from './src/model/project';
    export {useRecoveryStatus} from './src/app/recoveryStatus'; export {setCaret, caretOffset, domText} from './src/utils/dom';
    export {draftFromText, scriptDraftFrom, describeDraft} from './src/io/draftText'; export {draftFromWord} from './src/io/wordText';
    export {fromPlainText, toPlainText} from './src/io/textscript'; export {stripSceneNumber, writtenSceneNumber} from './src/utils/text';`, resolveDir: repo, loader: 'ts' },
    bundle: true, write: false, platform: 'node', format: 'cjs', packages: 'external', logLevel: 'silent', loader: { '.png': 'dataurl', '.css': 'empty' } });
  const filename = path.join(repo, '.draft-import-memory.cjs');
  const mod = new Module(filename, module); mod.filename = filename; mod.paths = Module._nodeModulePaths(repo);
  mod._compile(built.outputFiles[0].text, filename);
  const { App, useStore, createProject, deriveScenes, useRecoveryStatus, setCaret, caretOffset, draftFromText, scriptDraftFrom, describeDraft, draftFromWord, fromPlainText, toPlainText, stripSceneNumber, writtenSceneNumber } = mod.exports;

  /* ---------- 文字稿 ---------- */
  for (const [name, text, expected, ownNumbers = false] of TEXTS) {
    const draft = draftFromText(text.replace(/^\n/, ''));
    check(name, shown(draft.elements), lines(expected));
    check(`${name}：场号`, draft.ownNumbers, ownNumbers);
    check(`${name}：Windows 换行结果相同`, shown(draftFromText(text.replace(/^\n/, '').replace(/\n/g, '\r\n')).elements), lines(expected));
  }
  check('尖括号按文字处理，不当成网页代码', shown(draftFromText('1. 内景 书店 夜\n周岚：<b>你好</b>&再见。').elements), ['场｜内景 书店 夜', '人｜周岚', '白｜&lt;b&gt;你好&lt;/b&gt;&amp;再见。']);
  check('空文件得到一个可写的空段落', shown(draftFromText('\r\n \r\n').elements), ['动｜']);
  check('文本导入走同一套识别', shown(fromPlainText(TEXTS[0][1])), lines(TEXTS[0][2]));
  check('告诉作者认出了什么', describeDraft(draftFromText(TEXTS[0][1]).elements), '认出 2 场、2 个人物、4 段对白');
  check('一场都没认出来时说清楚', describeDraft(draftFromText('今天去了一家旧书店。\n老板人很和气。').elements), '没有认出场次标题');

  const own = createProject('合成往返');
  own.titlePage.show = false;
  own.elements = [['scene_heading', '内景 旧书店 夜'], ['action', '雨水顺着卷帘门往下淌。'], ['character', '周岚'], ['dialogue', '店里打烊了。'], ['character', '陈默'], ['parenthetical', '（没有动）'],
    ['dialogue', '我不买书。我来还一本书。'], ['transition', '切至：'], ['scene_heading', '外景 巷口 夜'], ['action', '陈默站在雨里。'], ['character', '陈默（画外音）'], ['dialogue', '她果然不记得我了。']]
    .map(([type, text], index) => ({ id: `own-${index}`, type, text }));
  check('本软件导出的 TXT 再打开，段落和场号都不变', [shown(draftFromText(toPlainText(own)).elements).filter(line => !/合成往返/.test(line)), draftFromText(toPlainText(own)).ownNumbers], [shown(own.elements), false]);
  group('文字稿：常见写法各自分对段落，散文、清单不硬拆');

  /* ---------- 粘贴时要不要问 ---------- */
  const asks = text => !!scriptDraftFrom(text);
  check('整段剧本才问', [TEXTS[0][1], TEXTS[1][1], TEXTS[7][1]].map(asks), [true, true, true]);
  check('散文、清单、一两行台词都不问', [...TEXTS.slice(-4).map(item => item[1]), '周岚：打烊了。\n陈默：我来还书。', '内景 书店 夜', '营业时间：9点\n地址：巷口\n电话：无'].map(asks), [false, false, false, false, false, false, false]);

  /* ---------- 场号 ---------- */
  check('「1-2」「1.2」不会被当成自动场号去掉一半', ['1-2 日 内 客厅', '1.2 日 内 客厅', '1.2楼走廊 日 内', '1. 内景 书店 夜', '第3场 内景 书店'].map(stripSceneNumber), ['1-2 日 内 客厅', '1.2 日 内 客厅', '2楼走廊 日 内', '内景 书店 夜', '内景 书店']);
  check('作者手写的场号和标题分得开', ['1-2 日 内 客厅', '1.2 日 内 客厅', '1.2楼走廊 日 内', '第12场 旧书店 夜', '12场 旧书店 夜', '12、旧书店 夜', '场1-1 日 内 客厅', '第1-1场 客厅 日 内', '旧书店 夜'].map(text => Object.values(writtenSceneNumber(text))),
    [['1-2', '日 内 客厅'], ['1.2', '日 内 客厅'], ['1', '2楼走廊 日 内'], ['12', '旧书店 夜'], ['12', '旧书店 夜'], ['12', '旧书店 夜'], ['1-1', '日 内 客厅'], ['1-1', '客厅 日 内'], ['', '旧书店 夜']]);
  group('粘贴判断与场号');

  /* ---------- Word ---------- */
  for (const [name, parts, expected] of WORDS) {
    check(`Word：${name}`, shown(draftFromWord(readWord(docx(parts))).elements), lines(expected));
  }
  const plainWord = WORDS[0][1];
  check('不压缩的 ZIP、带注释的 ZIP 都能读', [{ stored: true }, { comment: '合成注释' }].map(options => readWord(docx(plainWord, options)).document === plainWord.document), [true, true]);
  check('正文存成 document2.xml 也能读', readWord(zip({ 'word/document2.xml': plainWord.document })), { document: plainWord.document, styles: '' });
  const advice = /请用 Word 或 WPS 打开，另存一份 \.docx 后再试。$/;
  const refusals = [
    ['旧版 .doc、.wps 或加了密码', Buffer.from('d0cf11e0a1b11ae10000', 'hex'), /另存为不加密的 \.docx/],
    ['不是 ZIP', Buffer.from('合成文字'), advice], ['空文件', Buffer.alloc(0), advice],
    ['截断的文件', docx(plainWord).subarray(0, 200), advice], ['没有正文的 ZIP', zip({ 'xl/workbook.xml': '<x/>' }), advice],
    ['解压后过大', zip({ 'word/document.xml': Buffer.alloc(64 * 1024 * 1024 + 1) }), advice],
  ];
  for (const [name, data, message] of refusals) { assert.throws(() => readWord(data), { code: 'EDRAFT', message }, name); checks++; }
  assert.throws(() => draftFromWord({ document: '<损坏', styles: '' }), advice); checks++;
  group('Word：段落、样式、表格、修订、自动编号，以及读不了时的说明');

  /* ---------- 文件编码与读取权限（真实临时文件） ---------- */
  const text = '第1场 内景 旧书店 夜\r\n周岚：打烊了。\r\n陈默：我来还书。';
  const gbk = Buffer.from('b5da31b3a120c4dabeb020bec9cae9b5ea20d2b90d0ad6dce1b0a3bab4f2ecc8c1cba1a30d0ab3c2c4aca3baced2c0b4bbb9cae9a1a3', 'hex');
  const utf16 = Buffer.from(`\ufeff${text}`, 'utf16le');
  const encodings = { 'UTF-8': Buffer.from(text), 'UTF-8 带标记': Buffer.from(`\ufeff${text}`), 'GBK': gbk, 'UTF-16 小端': utf16, 'UTF-16 大端': Buffer.from(utf16).swap16() };
  for (const [name, data] of Object.entries(encodings)) check(`编码：${name}`, decodeText(data), text);
  const scratched = Buffer.from(text.repeat(4)); scratched[4] = 0xff;
  check('坏了个别字节的 UTF-8 只坏那一个字，不整篇乱码', decodeText(scratched).endsWith(text.repeat(3)));
  check('纯英文不受影响', decodeText(Buffer.from('INT. BOOKSTORE - NIGHT')), 'INT. BOOKSTORE - NIGHT');

  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'guangying-draft-import-'));
  try {
    const documents = path.join(base, 'documents'), userData = path.join(base, 'user-data');
    fs.mkdirSync(documents); fs.mkdirSync(userData);
    const put = (name, data) => { const file = path.join(documents, name); fs.writeFileSync(file, data); return file; };
    const access = createFileAccess({ userData: () => userData });
    check('选中的 GBK 文本读出正确文字', access.readSelected(put('旧稿.txt', gbk)).content, text);
    const fromWord = access.readSelected(put('旧稿.DOCX', docx(plainWord)));
    check('选中的 Word 交出正文 XML，不把压缩包当文字', [fromWord.content, fromWord.word.document], ['', plainWord.document]);
    assert.throws(() => access.readSelected(put('旧稿.doc', refusals[0][1])), { code: 'EDRAFT' }); checks++;
    assert.throws(() => access.readSelected(put('旧稿.wps', refusals[0][1])), { code: 'EDRAFT' }); checks++;
    check('工程文件仍按 UTF-8 原样读取', [access.readSelected(put('工程.zhsp', '{"合成":true}')).content, 'word' in access.readSelected(path.join(documents, '工程.zhsp'))], ['{"合成":true}', false]);
    const ledger = fs.readFileSync(path.join(userData, LEDGER_NAME), 'utf8');
    check('打开旧稿不会得到改写原稿的授权', [ledger.includes('工程.zhsp'), /旧稿/.test(ledger)], [true, false]);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
  group('文件编码与读取权限');

  /* ---------- 真实 App ---------- */
  const values = new Map();
  const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => { values.set(key, String(value)); }, removeItem: key => values.delete(key), clear: () => values.clear() };
  Object.defineProperty(w, 'localStorage', { configurable: true, value: storage });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  let menu, picked = null;
  w.api = {
    isElectron: false, onMenu(callback) { menu = callback; return () => { menu = null; }; }, openProject: async () => picked,
    getRecent: async () => [], hasFinderOpen: async () => false, openFromFinder: async () => null, commitOpen: async () => true,
    saveProject: async () => null, saveProjectAs: async () => null, exportPdf: async () => null, getInfo: async () => ({ version: 'synthetic', platform: 'web' }), showInFolder() {},
  };
  w.confirm = () => true;
  const state = () => useStore.getState();
  const pause = (ms = 5) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });
  const command = async (action, file) => { picked = file ?? null; await act(async () => menu(action)); await pause(); };
  const block = id => document.querySelector(`.script-flow .sc-el--editable[data-id="${id}"]`);
  const dialog = () => document.querySelector('.choice-dialog');
  const settled = () => shown(state().project.elements);
  /** 点一个选项。返回刚点完、弹窗还在交还光标时的剧本内容。 */
  const choose = async value => {
    let early;
    await act(async () => {
      dialog().querySelector(`[data-choice="${value}"]`).click();
      for (let i = 0; i < 20; i += 1) await null;
      early = settled();
    });
    await pause();
    return early;
  };
  const numbers = () => deriveScenes(state().project).map(scene => [scene.number, scene.heading]);
  const startApp = async () => {
    if (root) await act(async () => root.unmount());
    values.clear();
    await act(async () => { useStore.setState({ toast: null }); useRecoveryStatus.setState({ phase: 'idle', error: null, lastSuccess: null });
      root = createRoot(document.getElementById('root')); root.render(React.createElement(React.StrictMode, null, React.createElement(App))); });
    await pause();
  };
  const writing = () => { const first = state().project.elements[0].id; return [document.activeElement?.dataset.id === first, document.activeElement === block(first) && caretOffset(block(first))]; };

  await startApp();
  await act(async () => [...document.querySelectorAll('.startup button')].find(node => node.textContent.includes('新建剧本')).click()); await pause();
  check('启动页新建后光标已在第一行，立刻能写', writing(), [true, 0]);
  await act(async () => document.activeElement.blur());
  await command('file:new');
  check('菜单和 ⌘N 新建后光标也在第一行', writing(), [true, 0]);
  await startApp();
  await command('file:new');
  check('停在启动页时用 ⌘N 新建，光标同样在第一行', [!!document.querySelector('.startup'), ...writing()], [false, true, 0]);
  group('新建后直接可写');

  const picks = { word: { path: '/synthetic/还书 初稿.docx', content: '', word: plainWord }, short: { path: 'C:\\合成\\短剧.txt', content: TEXTS[1][1].replace(/^\n/, '') }, text: { path: '/synthetic/旧稿.txt', content: TEXTS[0][1].replace(/^\n/, '') } };
  await command('file:open', picks.word);
  check('打开 Word 旧稿：段落分好，另存前不绑定原文件', [settled(), state().project.name, state().filePath, state().dirty], [lines(TEXTS[0][2]), '还书 初稿', null, true]);
  check('打开后告诉作者认出了什么', state().toast.text, '已打开剧本：认出 2 场、2 个人物、4 段对白');
  check('手写场号和自动场号一致：只留自动场号', [state().project.settings.autoNumberScenes, numbers()], [true, [['1', '内景 旧书店 夜'], ['2', '外景 巷口 夜']]]);
  await command('file:open', picks.short);
  check('分集场号沿用原稿，不出现两个场号', [state().project.settings.autoNumberScenes, numbers(), state().toast.text], [false, [['1-1', '日 内 林家别墅客厅'], ['1-2', '夜 外 别墅门口']], '已打开剧本：认出 2 场、2 个人物、3 段对白，沿用原稿场号']);

  await command('file:new');
  await command('file:importText', picks.text);
  check('导入前说明认出了什么', dialog().querySelector('.choice-dialog__message').textContent, '认出 2 场、2 个人物、4 段对白。要怎样放进当前剧本？');
  await choose('append');
  check('追加到还没动笔的新稿：不留下空的第 1 场', settled(), lines(TEXTS[0][2]));
  await command('file:importText', picks.short); await choose('append');
  check('追加到已有场次的剧本：保持这部剧本自己的编号', [settled(), state().project.settings.autoNumberScenes], [[...lines(TEXTS[0][2]), ...lines(TEXTS[1][2])], true]);
  const before = state().project;
  await command('file:importText', { path: '/synthetic/工程.zhsp', content: '{}', openToken: 'synthetic' });
  check('在导入里选了工程文件：说明去哪里打开，不改动剧本', [state().project === before, state().toast.kind, /文件 → 打开/.test(state().toast.text)], [true, 'error', true]);
  group('打开与导入');

  /* ---------- 粘贴 ---------- */
  const ClipboardEvent = w.ClipboardEvent || w.Event;
  const blank = async (elements = [{ id: 'paste-a', type: 'action', text: '' }]) => {
    const project = createProject('合成粘贴'); project.titlePage.show = false; project.elements = elements;
    await act(async () => state().loadProject(project)); await pause();
  };
  const paste = async (id, offset, content) => {
    const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: { types: ['text/plain'], getData: type => (type === 'text/plain' ? content : '') } });
    await act(async () => { block(id).focus(); setCaret(block(id), offset); });
    await act(async () => block(id).dispatchEvent(event)); await pause();
    return event;
  };
  const script = TEXTS[0][1].replace(/^\n/, '');
  await blank();
  const event = await paste('paste-a', 0, script);
  check('贴进整段旧稿：先问，还没改动剧本', [event.defaultPrevented, dialog()?.querySelector('.choice-dialog__message').textContent, settled()], [true, '认出 2 场、2 个人物、4 段对白。要按剧本分好段落吗？', ['动｜']]);
  check('三个选项', [...dialog().querySelectorAll('[data-choice]')].map(node => node.textContent), ['按剧本分段', '原样粘贴', '不粘贴']);
  check('等弹窗把光标还给编辑区以后才粘贴，光标不会被抢走', await choose('script'), ['动｜']);
  const tail = state().project.elements.at(-1);
  check('按剧本分段，光标停在末尾', [settled(), document.activeElement?.dataset.id === tail.id, caretOffset(block(tail.id))], [lines(TEXTS[0][2]), true, tail.text.length]);
  await act(async () => state().undo());
  check('撤销一次就回到粘贴前', settled(), ['动｜']);
  await act(async () => state().redo());
  check('重做一次恢复整段', settled(), lines(TEXTS[0][2]));

  await blank();
  await paste('paste-a', 0, script); await choose('plain');
  check('原样粘贴：一个字不改，仍在同一段', settled(), [`动｜${script.replace(/\n/g, '<br>')}`]);
  await blank();
  await paste('paste-a', 0, script);
  await act(async () => document.activeElement.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))); await pause();
  check('按 Esc 就不粘贴，不留撤销记录', [!!dialog(), settled(), state().past.length], [false, ['动｜'], 0]);

  await blank([{ id: 'paste-a', type: 'action', text: '雨停了。她推开门。' }, { id: 'paste-b', type: 'action', text: '下一段' }]);
  await paste('paste-a', 4, script); await choose('script');
  check('贴在一句话中间：前后原有的字各自留成一段', settled(), ['动｜雨停了。', ...lines(TEXTS[0][2]), '动｜她推开门。', '动｜下一段']);

  await blank([{ id: 'paste-a', type: 'action', text: '' }, { id: 'paste-n', type: 'note', text: '' }]);
  await paste('paste-a', 0, '周岚：打烊了。\n陈默：我来还书。');
  check('两行台词照旧直接贴进当前段落', [!!dialog(), settled()[0]], [false, '动｜周岚：打烊了。<br>陈默：我来还书。']);
  await paste('paste-n', 0, script);
  check('贴进备忘不问，按字面放进去', [!!dialog(), settled()[1]], [false, `备｜${script.replace(/\n/g, '<br>')}`]);

  await blank();
  await paste('paste-a', 0, script);
  await act(async () => state().loadProject(JSON.parse(JSON.stringify(state().project))));
  await choose('script');
  check('询问期间重新载入了剧本：不会贴进去', [settled(), state().past.length], [['动｜'], 0]);
  group('粘贴整段旧稿');

  await act(async () => root.unmount()); root = null;
  check('没有 React 或页面错误', errors, []);
  console.log(`=== draft-import ${checks}/${checks} PASS（合成稿件、内存 Word、独立临时目录；未打开文件窗口或系统剪贴板）===`);
})().catch(async error => {
  try { if (root) await act(async () => root.unmount()); } finally { console.error(error); process.exit(1); }
});
