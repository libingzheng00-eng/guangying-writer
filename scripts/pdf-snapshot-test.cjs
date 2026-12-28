/** PDF 冻结快照：切页位置、每张长页放什么、译文和续说、共用样式、分段抄写。
 * 位置和样式都是合成的，不替代真实 Electron 打印；真实输出见 pdf-layout-electron。 */
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const { JSDOM } = require('jsdom');
const esbuild = require('esbuild');
const root = path.resolve(__dirname, '..');
let checks = 0;
function check(label, actual, expected = true) { assert.deepEqual(actual, expected, label); checks++; console.log(`PASS ${label}`); }

(async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://pdf-snapshot.invalid/' });
  const { document } = dom.window;
  for (const name of ['window', 'document', 'Node', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLImageElement']) {
    Object.defineProperty(globalThis, name, { configurable: true, value: name === 'window' ? dom.window : dom.window[name] });
  }
  /* 真实浏览器会列出全部属性，包括和 top、height 重复的 inset-block-start、block-size，还会算好伪元素的文字。
     jsdom 做不到这两件事，这里照浏览器的样子补上，名字按字母排。 */
  const NAMES = ['--accent', 'animation-name', 'block-size', 'border-top-color', 'color', 'display', 'font-size', 'font-weight', 'height',
    'inline-size', 'inset-block-end', 'inset-block-start', 'left', 'overflow-block', 'overflow-x', 'perspective-origin', 'pointer-events', 'top', 'transform-origin', 'width'];
  const PLACED = { 'block-size': 'height', 'inline-size': 'width', 'inset-block-start': 'top', 'inset-block-end': 'bottom' };
  globalThis.getComputedStyle = (node, pseudo) => {
    const own = dom.window.getComputedStyle(node);
    const value = (name) => pseudo && name === 'color' ? 'rgb(75, 85, 99)' : own.getPropertyValue(PLACED[name] || name) || (name === 'color' ? 'rgb(20, 24, 31)' : 'auto');
    const style = { length: NAMES.length, getPropertyValue: value, get color() { return value('color'); }, content: 'normal', boxShadow: 'none', borderRadius: '0px', backgroundImage: 'none', backgroundColor: 'rgb(247, 247, 248)' };
    NAMES.forEach((name, index) => { style[index] = name; });
    if (pseudo === '::before') style.content = node.classList.contains('has-rev') ? '""' : 'none';
    if (pseudo === '::after') {
      const { contd, tr } = node.dataset; const quoted = (text) => `"${text.replace(/[\\"]/g, '\\$&').replace(/\n/g, '\\a ')}"`;
      style.content = contd && tr ? `" " ${quoted(contd)} "\\a " ${quoted(tr)}` : contd || tr ? quoted(contd || tr) : 'none';
    }
    return style;
  };
  const built = await esbuild.build({
    stdin: { contents: `
      export { buildCreativePdf, creativePageCuts } from './src/io/creativePdf';
      export { buildPrintPdf } from './src/io/printPdf';
      export { generatedText } from './src/io/frozenSnapshot';
      export { createRest } from './src/utils/rest';
    `, resolveDir: root, loader: 'ts' },
    bundle: true, platform: 'node', format: 'cjs', packages: 'external', write: false, logLevel: 'silent',
  });
  const runtime = new Module(path.join(root, 'pdf-snapshot-runtime.cjs'));
  runtime.filename = path.join(root, 'pdf-snapshot-runtime.cjs'); runtime.paths = module.paths;
  runtime._compile(built.outputFiles[0].text, runtime.filename);
  const { buildCreativePdf, creativePageCuts, buildPrintPdf, generatedText, createRest } = runtime.exports;

  /* ---- 切页位置 ---- */
  // 真实排版的位置带小数。以前每切一次都先取整，于是一场一场退回开头，长剧本直接导不出来。
  const SCENE = 1300.328125;
  const scenes = Array.from({ length: 60 }, (_, i) => ({ top: i * SCENE, bottom: (i + 1) * SCENE }));
  const cuts = creativePageCuts(Math.ceil(60 * SCENE), scenes, 18000);
  check('带小数的场次边界：每一刀都切在场次开头', cuts.slice(1, -1).every((cut) => scenes.some((scene) => Math.floor(scene.top) === cut)));
  check('每张长页尽量放满，不会一场一场往回退', cuts.slice(1, -1).map((cut, i) => Math.round((cut - cuts[i]) / SCENE)), [13, 13, 13, 13]);
  check('不超过一页的高度上限', cuts.slice(1).every((cut, i) => cut - cuts[i] <= 18000));
  assert.throws(() => creativePageCuts(40000, [{ top: 0.4, bottom: 30000.4 }], 18000), /超长/); checks++;

  /* ---- 创作版：多张长页 ---- */
  let scrolled = 0;
  const setRect = (node, left, top, width, height) => { node.getBoundingClientRect = () => ({ left, top: top - scrolled, width, height, right: left + width, bottom: top - scrolled + height }); };
  const PNG = 'data:image/png;base64,AAAA';
  const canvasOf = (count) => {
    document.body.innerHTML = '<div class="app-shell"><div class="write-bg"></div><div class="editor__scroll"><div class="writing-material-layer"><article class="writing-material-card" style="top:0px"><img alt="合成参考图"></article></div><div class="script-flow"></div></div></div>';
    const canvas = document.querySelector('.editor__scroll'), flow = document.querySelector('.script-flow');
    for (let i = 0; i < count; i += 1) {
      for (const [type, offset, height, text] of [['scene_heading', 40.25, 24, `第${i}场标题`], ['action', 88.25, 1180, `第${i}场正文<b>加粗${i}</b>&lt;标签&gt;`]]) {
        // 和写作页一样：每段外面有一层没有样式的 div，场次标题再套一行，两边是场号。
        const line = `<div class="sc-el sc-el--${type}" data-id="${type}-${i}" data-type="${type}" style="height:${height}px">${text}</div>`;
        flow.insertAdjacentHTML('beforeend', type === 'action' ? `<div>${line}</div>` : `<div><div class="sc-scene-row" style="height:${height}px"><span class="sc-scene-no">${i + 1}</span><div class="sc-scene-row__main">${line}</div></div></div>`);
        [flow.lastElementChild, ...flow.lastElementChild.querySelectorAll('div')].forEach((node) => setRect(node, 280, i * SCENE + offset, 560, height));
      }
    }
    setRect(flow, 280, 0, 560, count * SCENE); setRect(canvas, 0, 0, 1130, count * SCENE + 40); setRect(canvas.firstChild, 0, 0, 1130, count * SCENE + 40);
    // 卡片下沿离场次边界不到一个像素：边框也不能被切走。
    const card = canvas.querySelector('.writing-material-card'); setRect(card, 860, 13 * SCENE + 40.25 - 200.1, 250, 200);
    const img = card.querySelector('img'); Object.defineProperty(img, 'naturalWidth', { value: 40 }); img.src = PNG; setRect(img, 860, 13 * SCENE - 100, 250, 90);
    return { canvas, card: card.getBoundingClientRect() };
  };
  const { canvas, card } = canvasOf(40);
  const liveBefore = document.body.innerHTML;
  const creative = await buildCreativePdf(canvas);
  const page = new JSDOM(creative.html).window.document;
  const sheets = [...page.querySelectorAll('.export-sheet')];
  const tops = []; sheets.reduce((top, sheet) => { tops.push(top); return top + parseFloat(sheet.style.height); }, 0);
  const bottoms = tops.map((top, i) => top + parseFloat(sheets[i].style.height));
  check('四十场的画布切成几张长页', sheets.length > 1);
  check('每张长页都平移到自己那一段', sheets.map((sheet) => parseFloat(sheet.firstElementChild.style.top) + 0), tops.map((top) => (top ? -top : 0)));
  // inset-block 和 top 是同一个位置的两种写法，抄进去会盖掉平移：以前第二张起印的都是开头。
  check('不带会盖掉平移的重复写法', /inset-block|block-size|overflow-block/.test(creative.html), false);
  check('素材卡整张留在同一页', tops.some((top) => card.top < top && Math.ceil(card.bottom) > top), false);
  const everyParagraph = [...canvas.querySelectorAll('.sc-el')];
  check('每一段都在自己那张长页上，文字完整', everyParagraph.every((node) => {
    const { top, bottom } = node.getBoundingClientRect(); const at = tops.findIndex((start, i) => top >= start && bottom <= bottoms[i] + 1);
    return at >= 0 && sheets[at].querySelector(`[data-id="${node.dataset.id}"]`).textContent === node.textContent;
  }));
  // 浏览器排版按 1/64 像素向下取整；抄过去的数取整以后，必须正好是屏幕上那个数。
  const laidOut = (value) => Math.floor(parseFloat(value) * 64) / 64;
  check('每一段都直接放在量好的位置，不靠前面的段落累加', everyParagraph.every((node) => {
    const { left, top } = node.getBoundingClientRect();
    return [...page.querySelectorAll(`[data-id="${node.dataset.id}"]`)].every((copy) => {
      const { style } = copy.closest('.sc-scene-row') || copy;
      return style.position === 'absolute' && parseFloat(style.left) === left - 280 && parseFloat(style.top) === top && laidOut(style.height) === parseFloat(node.style.height);
    });
  }));
  check('离得远的长页不带这一段，切口附近两张都带', sheets.every((sheet, at) => everyParagraph.every((node) => {
    const { top, bottom } = node.getBoundingClientRect(); const copies = sheet.querySelectorAll(`[data-id="${node.dataset.id}"]`).length;
    if (bottom > tops[at] && top < bottoms[at]) return copies === 1;
    return copies === 0 || bottom > tops[at] - 300 && top < bottoms[at] + 300;
  })));
  check('大图只写进它所在的那一张', sheets.filter((sheet) => sheet.innerHTML.includes(PNG)).length, 1);
  check('抄写不改动正在写的画布', document.body.innerHTML, liveBefore);
  const whileScrolling = await buildCreativePdf(canvas, async () => { scrolled += 37; });
  check('抄写中途滚动稿纸，前后仍然对得上', [scrolled > 0, whileScrolling.html === creative.html], [true, true]);
  scrolled = 0;

  /* ---- A4：译文、续说、修订色条，和共用样式 ---- */
  const line = (id, text, extra = '') => `<div class="preview__placed"><div class="sc-el sc-el--dialogue" data-id="${id}" data-type="dialogue" ${extra}>${text}</div></div>`;
  document.body.innerHTML = `<div class="preview"><div class="preview__scroll">${[1, 2, 3].map((n) => `<div class="preview__page" style="width:793.7px;height:1121px">${line(`a${n}`, `原文${n}<b>重</b>`, 'data-tr="訳文&quot;一&quot;\\二"')}${line(`b${n}`, '普通一段')}<div class="sc-el sc-el--character has-contd" data-id="c${n}" data-contd="（续）" data-tr="ウェイ">老魏</div><div class="sc-el has-rev" data-id="r${n}" style="font-weight:700">改过的</div></div>`).join('')}</div></div>`;
  const preview = document.querySelector('.preview');
  let pauses = 0;
  const print = await buildPrintPdf(preview, async () => { pauses += 1; });
  const paper = new JSDOM(print.html).window.document;
  check('每一页都在', paper.querySelectorAll('.print-sheet > .preview__page').length, 3);
  check('译文跟在原文后面印出来', paper.querySelector('[data-id="a2"]').textContent, '原文2重訳文"一"\\二');
  check('续说和译文分两行', paper.querySelector('[data-id="c1"]').textContent, '老魏 （续）\nウェイ');
  check('修订色条补成真的节点，不带文字', [paper.querySelector('[data-id="r1"]').children.length, paper.querySelector('[data-id="r1"]').textContent], [1, '改过的']);
  check('没有译文的段落不多出东西', paper.querySelector('[data-id="b1"]').innerHTML, '普通一段');
  const nameOf = (id) => paper.querySelector(`[data-id="${id}"]`).classList[0];
  const ruleOf = (id) => paper.querySelector('style').textContent.split('\n').find((rule) => rule.startsWith(`.${nameOf(id)}{`));
  check('长得一样的段落共用一条样式', [nameOf('b1'), nameOf('b1')], [nameOf('b2'), nameOf('b3')]);
  check('长得不一样的不会混用', nameOf('r1') === nameOf('b1'), false);
  check('正文印成黑色，加粗跟着正文', [/;color:#000;/.test(ruleOf('b1')), paper.querySelector('style').textContent.includes('color:inherit;')], [true, true]);
  check('纸面大小用预览定好的 A4', [paper.querySelector('.preview__page').style.width, paper.querySelector('.preview__page').style.height], ['793.7px', '1121px']);
  // 浏览器把 76.78125 报成 76.7812，照抄就矮了 1/64 像素，几百段累起来差几个像素，还会把刚好放得下的字挤到下一行。
  document.body.innerHTML = '<div class="preview"><div class="preview__scroll"><div class="preview__page" style="width:794px;height:1123px"><div class="sc-el" data-id="exact" style="height:76.7812px;width:1000.8px;top:12px"></div></div></div></div>';
  const exact = new JSDOM((await buildPrintPdf(document.querySelector('.preview'))).html).window.document.querySelector('[data-id="exact"]').style;
  check('长度补回浏览器省掉的尾数', [laidOut(exact.height), laidOut(exact.width), exact.top], [76.78125, 1000.796875, '12px']);
  check('软件里的变量和动画不抄', /--accent|animation-name|pointer-events/.test(print.html), false);
  check('每页之间都有歇脚点', pauses, 3);
  await assert.rejects(buildPrintPdf(preview, async () => { throw new Error('剧本、内容或视图已改变，请重新导出。'); }), /请重新导出/); checks++;

  check('还原浏览器算好的文字', ['"a\\"b\\\\c"', '" " "（续）" "\\a " "x"', '""', 'none', 'normal'].map(generatedText), ['a"b\\c', ' （续）\nx', '', null, null]);

  /* ---- 分段抄写 ---- */
  let resumed = 0;
  const patient = createRest(() => { resumed += 1; }, 1e6);
  for (let i = 0; i < 50; i += 1) await patient();
  check('没到时间不歇', resumed, 0);
  const eager = createRest(() => { resumed += 1; if (resumed === 3) throw new Error('停'); }, 0);
  await new Promise((resolve) => setTimeout(resolve, 2)); await eager();
  await new Promise((resolve) => setTimeout(resolve, 2)); await eager();
  check('到时间就歇，歇完先核对', resumed, 2);
  await new Promise((resolve) => setTimeout(resolve, 2));
  await assert.rejects(eager(), /停/); checks++;

  dom.window.close();
  console.log(`\n=== pdf-snapshot ${checks}/${checks} PASS (synthetic geometry; real PDF output is validated separately) ===`);
})().catch((error) => { console.error(error); process.exit(1); });
