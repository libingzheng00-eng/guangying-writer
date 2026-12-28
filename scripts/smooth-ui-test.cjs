/** 流畅度回归（界面与动画）：改一处只重画一处，长列表分批出现，动画可以整层关掉、导出时一律停住。
 * 挂载真正的 App 和一部合成剧本。jsdom 不排版也不放动画：这里核对重画了哪些组件、动画要求了什么；
 * 实际的停顿和观感仍要在真正的 Electron 里看。
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { JSDOM } = require('jsdom');

const repo = path.resolve(__dirname, '..');
// 用正式的 index.html（去掉脚本），顺便核对里面有窗口底色和挂载点。
const page = fs.readFileSync(path.join(repo, 'index.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
const dom = new JSDOM(page, { url: 'http://smooth-ui.invalid/', pretendToBeVisual: true });
const w = dom.window;
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'Node', 'NodeFilter', 'Element', 'SVGElement', 'Event', 'InputEvent', 'KeyboardEvent', 'MouseEvent', 'WheelEvent', 'FocusEvent', 'CompositionEvent', 'DOMParser', 'Range', 'getComputedStyle', 'localStorage', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? w : w[key] });
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
w.HTMLElement.prototype.scrollIntoView = () => {};
w.HTMLElement.prototype.scrollTo = function scrollTo(options) { this.scrollTop = options.top; };
w.Range.prototype.getClientRects = () => [];
w.Range.prototype.getBoundingClientRect = () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 });
// 分页需要行高：隐藏稿里每 12 个字一行，其余元素不占高度。
Object.defineProperty(w.HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return this.closest('.sc-measure') ? 20 * Math.max(1, Math.ceil(this.textContent.length / 12)) : 0; } });
w.api = { isElectron: false, onMenu: () => () => {}, openProject: async () => null, saveProject: async () => null, saveProjectAs: async () => null, exportPdf: async () => null };

/* ------------------------------ 数一数每次更新重画了哪些组件 ------------------------------ */

let rendered = new Map(), described = 0, commits = [], sample = () => null;
/** React 每次更新完界面都会通知这个钩子；沿着变动过的分支走一遍，记下真正执行过的组件，和稿子里重新描述过的节点。 */
function visit(fiber, before) {
  if (fiber.tag === 5 && fiber.memoizedProps !== before?.memoizedProps && fiber.stateNode.closest('.script-flow')) described += 1;
  if ((fiber.tag === 0 || fiber.tag === 15) && (!before || fiber.flags & 1)) {
    const name = fiber.type.name.replace(/\d+$/, ''); // 打包时重名的函数会带上数字尾巴
    rendered.set(name, (rendered.get(name) || 0) + 1);
  }
  if (before && before.child === fiber.child) return;
  for (let child = fiber.child; child; child = child.sibling) visit(child, child.alternate);
}
globalThis.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
  supportsFiber: true, renderers: new Map(), inject: () => 1, checkDCE() {}, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {},
  onCommitFiberRoot(_id, root) { visit(root.current, root.current.alternate); commits.push(sample()); },
};

const React = require('react');
const { createRoot } = require('react-dom/client');
const { act } = React;
let checks = 0;
const check = (name, actual, ...expected) => { assert.deepEqual(actual, expected.length ? expected[0] : true, name); checks += 1; };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const q = selector => document.querySelector(selector);
const qa = selector => [...document.querySelectorAll(selector)];

(async () => {
  const built = await require('esbuild').build({ stdin: { contents: `
    export { default as App } from './src/App';
    export { useStore } from './src/store/store';
    export { createProject } from './src/model/project';
    export { readableSceneLabels } from './src/model/progress';
    export * as motion from './src/utils/motion';
    export { glideWhile, boxesOf, glideFrom } from './src/utils/glide';
  `, resolveDir: repo, sourcefile: 'smooth-ui.entry.ts', loader: 'ts' }, bundle: true, write: false, platform: 'node', format: 'cjs', packages: 'external', loader: { '.css': 'empty', '.png': 'dataurl' }, logLevel: 'silent' });
  const mod = new Module(path.join(__dirname, 'smooth-ui.bundle.cjs'), module);
  mod.filename = path.join(__dirname, 'smooth-ui.bundle.cjs');
  mod.paths = Module._nodeModulePaths(__dirname);
  mod._compile(built.outputFiles[0].text, mod.filename);
  const { App, useStore, createProject, readableSceneLabels, motion, glideWhile, boxesOf, glideFrom } = mod.exports;
  const state = () => useStore.getState();
  const fire = (node, type, props = {}) => act(async () => { node.dispatchEvent(new w.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...props })); });
  const click = node => fire(node, 'click');
  const type = (node, value) => act(async () => {
    const proto = node instanceof w.HTMLTextAreaElement ? w.HTMLTextAreaElement.prototype : node instanceof w.HTMLSelectElement ? w.HTMLSelectElement.prototype : w.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(node, value);
    node.dispatchEvent(new w.Event(node instanceof w.HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
  /** 执行一步，返回期间各组件各画了几次。 */
  const during = async run => { rendered = new Map(); described = 0; commits = []; await act(async () => run()); return rendered; };
  const times = (counts, ...names) => names.map(name => counts.get(name) || 0);

  const SCENES = 40;
  const project = createProject('合成界面流畅度');
  project.titlePage.show = false;
  project.elements = Array.from({ length: SCENES }, (_, scene) => [
    { id: `h${scene}`, type: 'scene_heading', text: `内景 合成地点${scene} 日` }, { id: `a${scene}`, type: 'action', text: '合成动作。'.repeat(20) },
    { id: `c${scene}`, type: 'character', text: '甲' }, { id: `d${scene}`, type: 'dialogue', text: '合成对白。'.repeat(8) }, { id: `e${scene}`, type: 'action', text: '收尾。' },
  ]).flat();
  project.beats = [1, 2, 3].map(index => ({ id: `b${index}`, text: `合成素材${index}`, color: '#fff7d6', x: 40 * index, y: 300, boardX: 400 * index, boardY: 60 }));
  localStorage.setItem('guangying:autosave', JSON.stringify({ project, filePath: null }));
  localStorage.setItem('guangying:startup-preference', 'resume');
  const root = createRoot(q('#root'));
  await act(async () => root.render(React.createElement(App)));
  const paginated = async () => { for (let i = 0; i < 100 && state().pageCount === 0; i += 1) await act(async () => { await sleep(10); }); await act(async () => { await sleep(260); }); };
  await paginated();
  const view = async key => { await act(async () => { state().setView(key); }); await act(async () => { await sleep(5); }); };

  /* ------------------------------ 改一处，只重画一处 ------------------------------ */

  check('写作页画出整部剧本', qa('.script-flow .sc-el--editable').length, SCENES * 5);
  await during(() => state().setActive('a3'));
  check('打一个字：只重画正在写的这一段，左边的导航一条不动', times(await during(() => state().setText('a3', '写了一个字')), 'EditableBlockView', 'NavItem'), [1, 0]);
  check('打一个字：稿子里其余一百九十九段连描述都不重做', described < 8);
  check('改场次标题：导航只重画这一场', times(await during(() => state().setText('h3', '外景 新地点 夜')), 'EditableBlockView', 'NavItem'), [1, 1]);
  const moved = await during(() => state().setActive('a7'));
  check('光标移到另一场：只重画离开和进入的两段、两场', times(moved, 'EditableBlockView', 'NavItem'), [2, 2]);
  check('导航标出光标在哪一场，只标一场', [qa('.nav-item[class*="is-current"]').map(node => node.dataset.navScene), qa('.nav-item [aria-current="true"]').length], [['h7'], 1]);
  await act(async () => state().setSidebar('outline'));
  check('大纲画出每一场', qa('.outline-item').length, SCENES);
  check('开着大纲写正文：大纲一条不动', times(await during(() => state().setText('a7', '又写了一个字')), 'EditableBlockView', 'OutlineItem'), [1, 0]);
  check('写一场的简介：大纲只重画这一场，正文一段不动', times(await during(() => state().updateSceneMeta('h9', { synopsis: '合成简介' })), 'OutlineItem', 'EditableBlockView'), [1, 0]);

  await view('cards');
  check('故事板画出每一场', qa('.cards .card').length, SCENES);
  check('写一张卡的简介：其余三十九张不动', times(await during(() => state().updateSceneMeta('h9', { synopsis: '又改简介' })), 'Card'), [1]);
  check('勾选一张卡：只重画这一张', times(await during(() => qa('.card__select')[4].click()), 'Card'), [1]);
  const typed = await during(() => state().setText('a9', '故事板开着时正文变了'));
  check('正文变了但场次没变：场景卡一张不动', times(typed, 'Card'), [0]);

  await view('board');
  check('自由板画出场景卡和素材卡', [qa('[data-card="scene"]').length, qa('[data-card="beat"]').length], [SCENES, 3]);
  const handle = q('[data-card="beat"][data-id="b2"] .bcard__head') || q('[data-card="beat"][data-id="b2"]');
  await fire(handle, 'mousedown', { clientX: 100, clientY: 100 });
  await fire(w, 'mousemove', { clientX: 130, clientY: 120 });
  const drag = await during(() => w.dispatchEvent(new w.MouseEvent('mousemove', { bubbles: true, clientX: 190, clientY: 120 })));
  check('拖一张卡：每动一下只重画手里这一张', times(drag, 'BeatCard', 'SceneCard'), [1, 0]);
  await fire(w, 'mouseup', { clientX: 190, clientY: 160 });
  const beatPlace = () => { const beat = state().project.beats.find(item => item.id === 'b2'); return [beat.boardX, beat.boardY]; };
  check('松手才写进工程，一步撤销', [beatPlace()[0] > 800, state().past.at(-1).beats.find(item => item.id === 'b2').boardX], [true, 800]);
  check('滚轮缩放：卡片本身不重画', times(await during(() => q('.board__canvas').dispatchEvent(new w.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -60, clientX: 200, clientY: 200 }))), 'BeatCard', 'SceneCard'), [0, 0]);

  /* ------------------------------ 长列表：先画眼前的，其余随后 ------------------------------ */

  // 双语：每 40 段一组，靠近画面才真正画出来。
  const watched = [];
  globalThis.IntersectionObserver = w.IntersectionObserver = class { constructor(notify) { this.notify = notify; } observe(node) { watched.push({ node, notify: this.notify }); } unobserve() {} disconnect() {} };
  await view('bilingual');
  const rows = () => qa('.bilingual__row').length;
  const groups = () => watched.filter(item => item.node.parentElement?.classList.contains('bilingual__list'));
  const near = (index, isIntersecting, height = 3000) => act(async () => groups()[index].notify([{ isIntersecting, boundingClientRect: { height } }]));
  check('切到双语先画前两组，后面留好同样高的空位', [rows(), groups().length, groups()[2].node.style.height], [80, 5, `${40 * 66}px`]);
  await near(2, true);
  check('滚近一组才画这一组', rows(), 120);
  check('写一段译文：只重画这一行', times(await during(() => state().setTranslation('a3', 'ja', '訳')), 'BilingualRow'), [1]);
  const first = q('.bilingual__row[data-id="a0"] textarea');
  await act(async () => first.focus());
  await near(0, false);
  check('正在写的那一组滚出画面也不撤，光标不会丢', [rows(), document.activeElement === first], [120, true]);
  await act(async () => first.blur());
  await near(0, false, 2345);
  check('写完离开后才撤，空位沿用实际高度', [rows(), groups()[0].node.style.height], [80, '2345px']);
  await near(0, true);
  await type(q('select[aria-label="只看"]'), 'missing');
  check('“只看未译”只剩没译的', qa('.bilingual__row').every(node => node.classList.contains('is-missing')));
  const writing = q('.bilingual__row[data-id="a1"] textarea');
  await act(async () => writing.focus());
  await type(writing, '書');
  check('写下第一个字，这一行仍在，光标仍在里面', [q('.bilingual__row[data-id="a1"] textarea') === writing, document.activeElement === writing, writing.value], [true, true, '書']);
  await act(async () => writing.blur());
  check('离开这一行后它才从“未译”里消失', !!q('.bilingual__row[data-id="a1"]'), false);

  // 预览：先画前三页，其余一批批补上；没画全之前不能声明就绪，否则导出会缺页。
  await view('write');
  await act(async () => { await sleep(300); });
  check('写作页已经分好页，切过去不用重排', state().pageCount > 11);
  sample = () => ({ pages: qa('.preview__page').length, ready: q('.preview')?.dataset.ready });
  commits = [];
  await view('preview');
  await act(async () => { await sleep(300); });
  const seen = commits.filter(item => item.ready !== undefined);
  const total = seen.at(-1).pages;
  check('预览最后画全并声明就绪', [total > 11, seen.at(-1).ready], [true, 'true']);
  check('第一眼先有前三页', seen[0], { pages: 3, ready: 'false' });
  check('没画全之前从不声明就绪', seen.some(item => item.ready === 'true' && item.pages !== total), false);
  sample = () => null;

  /* ------------------------------ 顶栏、导出和换日夜间 ------------------------------ */

  const VIEWS = ['write', 'cards', 'board', 'character-lines', 'bilingual', 'preview', 'reports'];
  for (const revisionMode of [false, true]) {
    await act(async () => state().updateSettings({ revisionMode }));
    const counts = [];
    for (const key of VIEWS) { await view(key); counts.push(qa('.toolbar > .toolbar__group').length); }
    check(`${revisionMode ? '开着' : '没开'}修订模式：每个视图的顶栏都是同样几组，文件名和视图按钮不会左右跳`, new Set(counts).size, 1);
  }
  await act(async () => state().updateSettings({ revisionMode: false }));
  await view('write');
  await act(async () => state().setActive('a2'));
  check('写作时标出当前段落', qa('.script-flow .is-selected').map(node => node.dataset.id), ['a2']);
  await act(async () => useStore.setState({ pdfExportMode: 'creative' }));
  check('导出创作版时不标，并停掉全部动画', [qa('.script-flow .is-selected').length, q('.app-shell').hasAttribute('data-exporting')], [0, true]);
  await act(async () => useStore.setState({ pdfExportMode: null }));
  check('导出完恢复原样', [qa('.script-flow .is-selected').length, q('.app-shell').hasAttribute('data-exporting')], [1, false]);
  check('进入多选：每段前面多一个勾选框，正文本身不重画', times(await during(() => state().setWritingSelectionMode(true)), 'EditableBlockView')[0] <= 1);
  check('多选时整片正文只读，用一个标记，不逐段改', [q('.script-flow').hasAttribute('data-selecting'), qa('.script-flow [contenteditable="true"]').length], [true, SCENES * 5]);
  check('退出多选也一样', times(await during(() => state().setWritingSelectionMode(false)), 'EditableBlockView')[0] <= 1);
  const backdrop = () => q('meta[name="theme-color"]').getAttribute('content');
  await act(async () => state().setAppTheme('night'));
  check('换夜间：窗口底色跟着换，换的那一刻不留逐个变色的过渡', [backdrop(), q('.app-shell').hasAttribute('data-still')], ['#111113', true]);
  await act(async () => { await sleep(80); });
  check('换完就恢复平常的过渡', q('.app-shell').hasAttribute('data-still'), false);
  await act(async () => state().setAppTheme('day'));
  check('换回日间', backdrop(), '#f7f7f8');

  /* ------------------------------ 动画：有就好看，没有也照常工作 ------------------------------ */

  // 环境不支持动画：侧栏、菜单、删卡都当场完成，不留影子。
  const toggle = () => click(q('.sidebar__collapse, .sidebar__reveal'));
  check('没有动画能力时直接到位', motion.motionAllowed(), false);
  await toggle();
  check('没有动画：侧栏内容当场拿掉', [q('.sidebar').classList.contains('is-collapsed'), !!q('.sidebar__content')], [true, false]);
  await toggle();
  const fileMenu = () => qa('.toolbar .menu-wrap > button')[0];
  await click(fileMenu());
  check('文件菜单打开', !!q('.menu[role="menu"], .toolbar .menu'));
  await click(fileMenu());
  check('没有动画：菜单关掉不留影子', [qa('.toolbar .menu').length, qa('.leaving-copy').length], [0, 0]);

  const animations = [];
  const animate = function animate(frames, options) { const animation = { node: this, frames, options, cancel() { this.cancelled = true; } }; animations.push(animation); return animation; };
  Object.defineProperty(w.Element.prototype, 'animate', { configurable: true, writable: true, value: animate });
  let reduced = true;
  w.matchMedia = query => ({ matches: reduced && query.includes('reduce'), media: query, addEventListener() {}, removeEventListener() {} });
  check('系统开了“减少动态效果”就不放动画', motion.motionAllowed(), false);
  reduced = false;
  check('平时可以放动画', motion.motionAllowed());

  await toggle();
  check('收起侧栏：内容先跟着滑走，读屏已经不念它', [!!q('.sidebar__content'), q('.sidebar__clip')?.getAttribute('aria-hidden')], [true, 'true']);
  await act(async () => { await sleep(260); });
  check('滑完再拿掉', !!q('.sidebar__content'), false);
  await toggle();
  check('展开当场就有内容', [!!q('.sidebar__content'), q('.sidebar__clip').hasAttribute('aria-hidden')], [true, false]);

  await click(fileMenu());
  animations.length = 0;
  await click(fileMenu());
  await act(async () => {});
  const shadow = q('.leaving-copy');
  check('菜单当场关掉，只留一张不能点、读屏不念、不会印出来的影子', [qa('.toolbar .menu:not(.leaving-copy)').length, shadow.hasAttribute('inert'), shadow.getAttribute('aria-hidden'), shadow.hasAttribute('data-export-exclude')], [0, true, 'true', true]);
  check('影子不带编号和角色，不会被当成真菜单', [shadow, ...shadow.querySelectorAll('*')].some(node => node.id || node.hasAttribute('role') || node.hasAttribute('name')), false);
  animations.find(item => item.node === shadow).onfinish();
  check('淡完就没了', !!q('.leaving-copy'), false);

  const stage = document.createElement('div');
  document.body.append(stage);
  stage.innerHTML = '<section><input value="甲"><select><option>A4</option><option>Letter</option></select></section>';
  const small = stage.firstElementChild;
  small.querySelector('input').value = '正在填的字';
  small.querySelector('select').value = 'Letter';
  let leave = motion.leaveCopyOf(small);
  leave(); small.remove(); await Promise.resolve();
  check('影子里还是刚才填的字、刚才选的那一项', [...stage.querySelectorAll('.leaving-copy :is(input, select)')].map(node => node.value), ['正在填的字', 'Letter']);
  stage.innerHTML = `<section>${'<i></i>'.repeat(1600)}</section>`;
  const large = stage.firstElementChild;
  leave = motion.leaveCopyOf(large);
  let scrollReads = 0;
  Object.defineProperty(w.Element.prototype, 'scrollTop', { configurable: true, get() { scrollReads += 1; return 0; }, set() {} });
  leave(); large.remove(); await Promise.resolve();
  delete w.Element.prototype.scrollTop;
  check('内容特别多时只让外框淡出，也不去逐个读滚动位置', [stage.querySelector('.leaving-copy').childElementCount, scrollReads], [0, 0]);

  stage.innerHTML = '<b></b><b></b>';
  animations.length = 0;
  let removedAt = null;
  motion.removeWithFade([stage.firstElementChild], () => { stage.firstElementChild.remove(); removedAt = stage.querySelectorAll('b:not(.leaving-copy)').length; });
  await Promise.resolve();
  check('删卡片：真的卡片当场拿掉，影子淡出', [removedAt, stage.querySelectorAll('.leaving-copy').length, animations.length], [1, 1, 1]);

  // 换位置：从旧位置滑到新位置；刚放下的只轻轻落定；没动的不动。
  const at = { p: 0, q: 100, r: 200 };
  stage.innerHTML = Object.keys(at).map(key => `<b data-key="${key}"></b>`).join('');
  w.HTMLElement.prototype.getBoundingClientRect = function box() { const top = this === stage ? 0 : at[this.dataset.key] ?? 0; return { left: 0, right: 10, top, bottom: this === stage ? 600 : top + 50, width: 10, height: this === stage ? 600 : 50 }; };
  const group = { selector: 'b', keyOf: node => node.dataset.key };
  const before = boxesOf(stage, group);
  Object.assign(at, { p: 100, q: 0 });
  animations.length = 0;
  glideFrom(stage, group, before, new Set(['q']));
  check('换位置：手里放下的原地落定，被挤开的从旧位置滑来，没动的不动', animations.map(item => [item.node.dataset.key, item.frames[0].transform ?? 'settle']), [['p', 'translate(0px, -100px)'], ['q', 'settle']]);
  reduced = true; animations.length = 0;
  let changed = 0;
  glideWhile(stage, group, () => { changed += 1; at.p = 300; });
  motion.dissolve(() => { changed += 1; });
  motion.fadeIn(stage);
  motion.glideScroll(stage, 40);
  check('减少动态效果时改动照做，一个动画都不放', [changed, animations.length], [2, 0]);
  check('提示停留的时间按字数算', [motion.toastDuration('已保存'), motion.toastDuration('字'.repeat(30)), motion.toastDuration('字'.repeat(500))], [3200, 4800, 9000]);

  // 场次条：写不下的场号让出位置，第一场总在。
  const labels = Array.from({ length: 120 }, (_, index) => String(index + 1));
  const crowded = readableSceneLabels(labels, labels.map(() => 9));
  const numbers = labels.filter((_, index) => crowded[index]).map(Number);
  check('场次多时每五场写一个，第一场总在', [numbers[0], numbers.length > 20, numbers.slice(1).every(number => number % 5 === 0)], [1, true, true]);
  check('放得下就全写', readableSceneLabels(['1', '2', '3'], [90, 90, 90]), [true, true, true]);

  /* ------------------------------ 动效样式：只动不参与排版的属性 ------------------------------ */

  const css = fs.readFileSync(path.join(repo, 'src/styles/motion.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const frames = [...css.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)];
  const properties = new Set(frames.flatMap(([, , body]) => [...body.matchAll(/([\w-]+)\s*:/g)].map(match => match[1])));
  check('动画只动透明度和位移，不会让稿纸重新排版', [frames.length > 6, [...properties].sort()], [true, ['opacity', 'transform']]);
  const motionOnly = css.slice(css.indexOf('@media screen and (prefers-reduced-motion: no-preference)'));
  const elsewhere = css.slice(0, css.indexOf('@media screen and (prefers-reduced-motion: no-preference)'));
  check('动画全部写在“没有要求减少动态效果”里面', [/\banimation:\s*(?!none)/.test(elsewhere), /\banimation:\s*(?!none)/.test(motionOnly)], [false, true]);
  check('导出时动画和过渡一律停掉', /\.app-shell\[data-exporting\] \*[^{]*\{[^}]*animation: none !important; transition: none !important;/.test(css));

  await act(async () => root.unmount());
  dom.window.close();
  console.log(`PASS smooth UI: ${checks} checks`);
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
