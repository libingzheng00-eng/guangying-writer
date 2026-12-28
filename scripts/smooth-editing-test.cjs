/** 流畅度回归（正文与分页）：每次按键只碰正在写的那一两段，分页只重量改过的段落，结果却和从头做一遍完全相同。
 * 只用合成剧本和 jsdom；不读用户文件，不启动 Electron。这里不量毫秒，只核对“做了多少事”和“结果对不对”。
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');

const repo = path.resolve(__dirname, '..');
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://smooth-editing.invalid/', pretendToBeVisual: true });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Element', 'Event', 'DOMParser', 'localStorage', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? dom.window : dom.window[key] });
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const React = require('react');
const { createRoot } = require('react-dom/client');
const { act } = React;

let checks = 0;
const check = (name, actual, ...expected) => { assert.deepEqual(actual, expected.length ? expected[0] : true, name); checks += 1; };
const clone = value => JSON.parse(JSON.stringify(value));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function load() {
  const built = await esbuild.build({ stdin: { contents: `
    export { useStore } from './src/store/store';
    export { createProject } from './src/model/project';
    export { PaginationProvider, usePagination } from './src/hooks/PaginationProvider';
    export { PreviewView } from './src/components/PreviewView';
    export { useShownView } from './src/hooks/useShownView';
    export { draftCopy, draftCopyLazily, keepUnchanged } from './src/store/structural';
  `, resolveDir: repo, sourcefile: 'smooth-editing.entry.ts', loader: 'ts' }, bundle: true, write: false, platform: 'node', format: 'cjs', packages: 'external', logLevel: 'silent' });
  const mod = new Module(path.join(__dirname, 'smooth-editing.bundle.cjs'), module);
  mod.filename = path.join(__dirname, 'smooth-editing.bundle.cjs');
  mod.paths = Module._nodeModulePaths(__dirname);
  mod._compile(built.outputFiles[0].text, mod.filename);
  return mod.exports;
}

(async () => {
  const { useStore, createProject, PaginationProvider, usePagination, PreviewView, useShownView, draftCopy, draftCopyLazily, keepUnchanged } = await load();
  const state = () => useStore.getState();

  /* ------------------------------ 一次按键只换一两段 ------------------------------ */

  /** 旧做法：整部剧本复制一份，在副本上改。用它当标准答案，核对新的快捷写法。 */
  const script = () => {
    const project = createProject('合成流畅度');
    project.elements = [
      { id: 'h1', type: 'scene_heading', text: '内景 合成书店 日' }, { id: 'a1', type: 'action', text: '合成动作一。' },
      { id: 'c1', type: 'character', text: '甲' }, { id: 'd1', type: 'dialogue', text: '<b>合成</b>对白一。', tr: { ja: { text: '訳', srcHash: 'old' } } },
      { id: 'c2', type: 'character', text: '乙', dual: 'left', dualGroup: 'g' }, { id: 'd2', type: 'dialogue', text: '合成对白二。', dual: 'left', dualGroup: 'g' },
      { id: 'c3', type: 'character', text: '丙', dual: 'right', dualGroup: 'g' }, { id: 'd3', type: 'dialogue', text: '合成对白三。', dual: 'right', dualGroup: 'g' },
      { id: 'h2', type: 'scene_heading', text: '外景 合成码头 夜' }, { id: 'a2', type: 'action', text: '合成动作二。' }, { id: 'e2', type: 'action', text: '' },
    ];
    project.sceneMeta = [{ id: 'm1', elementId: 'h1', title: '开场', synopsis: '', color: '#cfe4ff' }, { id: 'm2', elementId: 'h2', title: '码头', synopsis: '', color: '#cfe4ff' }];
    project.beats = [{ id: 'b1', text: '合成素材', color: '#fff7d6', x: 1, y: 2, sceneId: 'm2' }, { id: 'b2', text: '另一张', color: '#fff7d6', x: 3, y: 4, sceneId: 'm1' }];
    project.boardLinks = [{ id: 'l1', from: 'scene:h2', to: 'beat:b1' }, { id: 'l2', from: 'scene:h1', to: 'beat:b2' }];
    return project;
  };
  /** 新段落的编号是随机的：按出现顺序换成固定名字再比较。 */
  const normal = (project, known) => {
    const names = new Map();
    const rename = id => { if (known.has(id)) return id; if (!names.has(id)) names.set(id, `新${names.size + 1}`); return names.get(id); };
    const { elements, sceneMeta, beats, boardLinks } = clone(project);
    return { elements: elements.map(el => ({ ...el, id: rename(el.id), ...(el.dualGroup ? { dualGroup: rename(el.dualGroup) } : {}) })), sceneMeta, beats, boardLinks: boardLinks || [] };
  };
  const insertAt = (p, index, ...added) => p.elements.splice(index, 0, ...added);
  const at = (p, id) => p.elements.findIndex(el => el.id === id);
  const separate = type => !['character', 'parenthetical', 'dialogue'].includes(type);
  const retype = (id, type) => p => { const el = p.elements[at(p, id)]; el.type = type; if (separate(type)) { delete el.dual; delete el.dualGroup; } };
  /** [原来的段落对象有几个不再使用, 名称, 操作, 标准答案] */
  const steps = [
    [0, '在一段后面加一段', () => state().insertAfter('a1', 'dialogue', '新对白'), p => insertAt(p, at(p, 'a1') + 1, { id: 'n1', type: 'dialogue', text: '新对白' })],
    [0, '没有指定位置就加在末尾', () => state().insertAfter(null), p => insertAt(p, p.elements.length, { id: 'n1', type: 'action', text: '' })],
    [0, '新起一场：标题和第一段动作一起出现', () => state().insertSceneAfter('a1'), p => insertAt(p, at(p, 'a1') + 1, { id: 'n1', type: 'scene_heading', text: '' }, { id: 'n2', type: 'action', text: '' })],
    [0, '在某一场之后加一场，插在那一场的末尾', () => state().addSceneAfter('h1'), p => insertAt(p, at(p, 'h2'), { id: 'n1', type: 'scene_heading', text: '' }, { id: 'n2', type: 'action', text: '' })],
    [1, '回车：一段分成两段', () => state().splitBlock('a1', '合成', '动作一。', 'action'), p => { p.elements[at(p, 'a1')].text = '合成'; insertAt(p, at(p, 'a1') + 1, { id: 'n1', type: 'action', text: '动作一。' }); }],
    [0, '回车：双列里换下一段，仍在同一列同一组', () => state().splitBlock('c2', '乙', '', 'dialogue'), p => insertAt(p, at(p, 'c2') + 1, { id: 'n1', type: 'dialogue', text: '', dual: 'left', dualGroup: 'g' })],
    [1, 'Tab：换类型', () => state().setType('a1', 'character'), retype('a1', 'character')],
    [1, 'Tab：双列对白换成动作，退出双列', () => state().setType('d2', 'action'), retype('d2', 'action')],
    [2, '退格：并到上一段', () => state().mergeIntoPrevious('a1'), p => { p.elements[0].text += p.elements[1].text; p.elements.splice(1, 1); }],
    [2, '退格：并掉场次标题时，它的资料、素材归属和连线一起清理', () => state().mergeIntoPrevious('h2'), p => {
      const index = at(p, 'h2'); p.elements[index - 1].text += p.elements[index].text; p.elements.splice(index, 1);
      p.sceneMeta = p.sceneMeta.filter(meta => meta.elementId !== 'h2'); delete p.beats[0].sceneId; p.boardLinks = p.boardLinks.filter(link => link.id !== 'l1');
    }],
    [1, '退格：并掉空段落', () => state().mergeIntoPrevious('e2'), p => p.elements.pop()],
    [1, '清空译文就删掉这条译文', () => state().setTranslation('d1', 'ja', ' '), p => delete p.elements[at(p, 'd1')].tr],
  ];
  for (const [replaced, name, run, reference] of steps) {
    const start = script();
    const known = new Set([...start.elements.map(el => el.id), 'g']);
    // 离得很远的一段：读一次它的正文就记一次。按键时不该去碰它。
    let reads = 0;
    const far = { id: 'far', type: 'action' };
    Object.defineProperty(far, 'text', { enumerable: true, get() { reads += 1; return '远处的一段。'; } });
    start.elements.splice(at(start, 'c2'), 0, far); known.add('far');
    state().loadProject(start);
    useStore.setState({ past: [], future: [], dirty: false });
    const before = state().project, snapshot = clone(before), version = state().version;
    const expected = clone(before); reference(expected);
    reads = 0;
    run();
    check(`${name}：没有碰远处的段落`, reads, 0);
    const after = state().project;
    check(`${name}：结果和整份复制再改的一样`, normal(after, known), normal(expected, known));
    check(`${name}：其余段落沿用原来的对象`, before.elements.filter(el => !after.elements.includes(el)).length, replaced);
    check(`${name}：设置和无关的资料原样共用`, after.settings === before.settings && after.titlePage === before.titlePage && after.revisions === before.revisions);
    check(`${name}：只记一步撤销，版本前进一格`, [state().past.length, state().past[0] === before, state().version, state().dirty], [1, true, version + 1, true]);
    check(`${name}：撤销历史里的那一份没有被改动`, clone(before), snapshot);
    state().undo();
    check(`${name}：撤销一次就回到原来的那一份`, state().project === before);
  }

  // 没有实际变化时不产生撤销点，但要切断连续输入的合并。
  state().loadProject(script());
  useStore.setState({ past: [], future: [] });
  for (const [name, run] of [['类型没变', () => state().setType('a1', 'action')], ['没有这一段', () => state().setType('missing', 'action')], ['本来就没有这种译文', () => state().setTranslation('a1', 'ja', '')], ['第一段前面没有段落可并', () => state().mergeIntoPrevious('h1')]]) {
    const before = state().project;
    run();
    check(`${name}：不产生撤销点`, [state().project === before, state().past.length], [true, 0]);
  }
  state().setText('a1', '甲'); state().setType('a1', 'action'); state().setText('a1', '乙');
  check('中间夹了一次空操作，前后两次输入分成两步撤销', state().past.length, 2);
  state().loadProject(script());
  useStore.setState({ past: [], future: [] });
  state().setTranslation('d1', 'en', 'S'); state().setTranslation('d1', 'en', 'Sy'); state().setTranslation('d1', 'en', 'Synthetic');
  check('连着写同一段译文是一步撤销，别的语言不受影响', [state().past.length, state().project.elements[3].tr.en.text, state().project.elements[3].tr.ja.text], [1, 'Synthetic', '訳']);

  /* ------------------------------ 改卡片、改简介不碰正文 ------------------------------ */

  const boards = script();
  const counted = { id: 'far', type: 'action' };
  let looked = 0;
  Object.defineProperty(counted, 'text', { enumerable: true, get() { looked += 1; return '远处的一段。'; } });
  boards.elements.push(counted);
  state().loadProject(boards);
  for (const [name, run] of [['写简介', () => state().updateSceneMeta('h1', { synopsis: '新的简介' })], ['拖卡片', () => state().moveBeat('b1', 300, 200)], ['改设置', () => state().updateSettings({ zoomless: true })]]) {
    const before = state().project;
    looked = 0;
    run();
    check(`${name}：正文整份沿用，一段都没有读过`, [state().project !== before, state().project.elements === before.elements, looked], [true, true, 0]);
    state().undo();
    check(`${name}：撤销回到原来的那一份`, state().project === before);
  }
  const source = { elements: [{ id: 'x', text: '甲' }, { id: 'y', text: '乙' }], beats: [{ id: 'b', x: 1 }], name: '合成' };
  for (const [name, change] of [
    ['不看正文', draft => { draft.beats[0].x = 9; }],
    ['改正文', draft => { draft.elements[1].text = '丙'; }],
    ['换掉整个列表', draft => { draft.elements = draft.elements.filter(el => el.id !== 'x'); }],
    ['删掉整个列表', draft => { delete draft.elements; }],
    ['先看一眼再改别的', draft => { draft.name = `${draft.elements.length} 段`; }],
  ]) {
    const whole = draftCopy(source); change(whole);
    const { draft, settle } = draftCopyLazily(source, 'elements'); change(draft); settle();
    check(`用到时才复制（${name}）：结果和整份复制相同`, clone(draft), clone(whole));
    check(`用到时才复制（${name}）：原来的一份没有被改动`, source, { elements: [{ id: 'x', text: '甲' }, { id: 'y', text: '乙' }], beats: [{ id: 'b', x: 1 }], name: '合成' });
    check(`用到时才复制（${name}）：改完仍是普通字段`, Object.getOwnPropertyDescriptor(draft, 'elements')?.get, undefined);
    check(`用到时才复制（${name}）：没变的部分换回原来的对象`, keepUnchanged(source, draft).beats === source.beats, name !== '不看正文');
  }

  /* ------------------------------ 分页只重量改过的段落 ------------------------------ */

  // jsdom 不排版：每 12 个字算一行，记下量过哪些段落、一次放了多少段。
  const LINE = 20;
  let measured = [], largest = 0;
  const heightOf = node => LINE * Math.max(1, Math.ceil((node.textContent.length + (node.dataset.contd || '').length) / 12));
  Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetHeight', { configurable: true, get() {
    const sheet = this.closest('.sc-measure');
    if (!sheet) return 0;
    largest = Math.max(largest, sheet.childElementCount);
    measured.push(this.dataset.id || this.querySelector('[data-id]')?.dataset.id);
    return heightOf(this);
  } });
  const book = () => {
    const project = createProject('合成长稿');
    project.titlePage.show = false;
    Object.assign(project.settings, { fontSize: 12, lineHeight: LINE / 16, autoNumberScenes: true, contdCharacter: true });
    project.elements = Array.from({ length: 90 }, (_, scene) => [
      { id: `h${scene}`, type: 'scene_heading', text: `内景 合成地点${scene} 日` }, { id: `a${scene}`, type: 'action', text: '合成动作。'.repeat(1 + scene % 9) },
      { id: `c${scene}`, type: 'character', text: '甲' }, { id: `d${scene}`, type: 'dialogue', text: '合成对白。'.repeat(1 + scene % 7) }, { id: `e${scene}`, type: 'action', text: '收尾。' },
    ]).flat();
    project.acts = [{ id: 'act-1', title: '第一幕', color: '#cfe4ff' }];
    return project;
  };
  const container = document.querySelector('#root');
  let seen = null, root = null, meddle = () => {};
  function Probe() {
    seen = usePagination();
    const version = useStore(s => s.version);
    // 正文一变，分页先宣布上一轮作废，紧接着就到这里。
    React.useEffect(() => meddle(), [version]);
    return null;
  }
  const mount = async () => { root = createRoot(container); await act(async () => root.render(React.createElement(PaginationProvider, null, React.createElement(Probe)))); };
  const currentKey = () => `${state().version}:${state().project.settings.paper}`;
  /** 等到这一版分页完成；中途只要还没量完，就不能自称已经完成。 */
  const settle = async () => {
    let early = false;
    for (let tries = 0; tries < 200 && seen.readyKey !== currentKey(); tries += 1) {
      if (document.querySelector('.sc-measure') && seen.readyKey === currentKey()) early = true;
      await act(async () => { await sleep(10); });
    }
    return { ready: seen.readyKey === currentKey(), early, left: document.querySelectorAll('.sc-measure').length };
  };
  const pages = result => ({ breaks: result.breaks, pageOf: result.pageOf, pages: result.pages.map(page => [page.label, page.revColor, page.items.map(item => [item.elements.map(el => el.id).join(), item.skipLines, item.lines, item.columns, item.spaceBefore, item.contd, item.more])]) });
  const fresh = async () => { const kept = seen; await act(async () => root.unmount()); await mount(); await settle(); const whole = pages(seen); return { whole, kept }; };

  await act(async () => { state().loadProject(book()); });
  measured = []; largest = 0;
  await mount();
  check('刚打开时还没有分页结果，不自称完成', seen.readyKey, undefined);
  check('全部量完才算完成，量完就撤掉隐藏稿', await settle(), { ready: true, early: false, left: 0 });
  check('每段恰好量一次', [measured.length, new Set(measured).size], [450, 450]);
  check('一次最多放 200 段进隐藏稿，中间把主线程还给输入', largest, 200);
  check('分出了不止一页', seen.pages.length > 10);

  const change = async (run) => {
    measured = [];
    await act(async () => run());
    const pending = seen.readyKey !== currentKey();
    const result = await settle();
    return { pending, result, measured: measured.slice() };
  };
  const done = { ready: true, early: false, left: 0 };
  const typed = await change(() => state().setText('a40', '改过的一段。'.repeat(30)));
  check('改一段：先如实说还没排完，再只量这一段', [typed.pending, typed.result, typed.measured], [true, done, ['a40']]);
  const split = await change(() => state().splitBlock('a41', '前半', '后半', 'action'));
  check('回车：只量分开的两段', [split.result, split.measured.length, split.measured[0]], [done, 2, 'a41']);
  const removed = await change(() => state().deleteWritingElements(['a42', 'e42']));
  check('删掉两段：不用量任何段落，直接重新分页', [removed.result, removed.measured], [done, []]);
  const renamed = await change(() => state().setText('c43', '乙'));
  check('改人物名：只量它自己', [renamed.result, renamed.measured], [done, ['c43']]);
  const inserted = await change(() => state().insertSceneAfter('e10'));
  check('中间插进一场：场号变宽窄会影响折行，后面的场次标题跟着重量，正文不动', [inserted.result, inserted.measured.every(id => /^h\d+$|^el/.test(id)), inserted.measured.length], [done, true, 2 + 79]);
  const kept = pages(seen);
  check('零碎改了这么多次，每一页都和重新打开的一样', kept, (await fresh()).whole);

  for (const [name, run] of [
    ['写简介', () => state().updateSceneMeta('h1', { synopsis: '新的简介' })], ['挪素材卡', () => state().addBeat(10, 10, '合成', 'beat')], ['改幕名', () => state().updateAct('act-1', { title: '改名' })],
  ]) {
    const result = await change(run);
    check(`${name}：不影响排版，当场就是完成的，页数不会闪一下“排版中”`, [result.pending, result.measured], [false, []]);
  }
  const locked = await change(() => state().mutate(p => { p.pageLock = { at: 1, pages: [{ id: 'h0', label: '1' }, { id: 'h50', label: '2' }] }; }));
  check('锁页：不用重量，但要按锁定的位置重新分页', [locked.pending, locked.result, locked.measured, seen.pages[seen.pageOf.h50].items[0].elements[0].id], [true, done, [], 'h50']);
  const resized = await change(() => state().updateSettings({ fontSize: 13 }));
  check('换字号：每段都要重量', [resized.result, new Set(resized.measured).size], [done, state().project.elements.length]);
  check('换字号以后仍和重新打开的一样', pages(seen), (await fresh()).whole);

  // 量到一半又改了一次：作废重来，不能拿半份结果当完成。
  await act(async () => { state().updateSettings({ fontSize: 14 }); });
  await act(async () => { await sleep(185); });
  measured = [];
  await act(async () => { state().setText('a3', '又改了一次。'); });
  check('量到一半又改了：最后完成的是最新的一版', [await settle(), pages(seen)], [done, (await fresh()).whole]);

  // 最刁钻的一刻：上一轮刚宣布作废，它早先排好的下一批就抢着执行。不能把旧稿接回来，更不能盖掉新的一轮，否则页数永远停在“排版中”。
  const realTimeout = globalThis.setTimeout, held = [];
  const late = () => held.splice(0).forEach(run => run());
  globalThis.setTimeout = (run, delay, ...rest) => delay === 0 ? (held.push(run), 0) : realTimeout(run, delay, ...rest);
  await act(async () => state().updateSettings({ fontSize: 15 }));
  await act(async () => { await sleep(200); });
  check('第一批量完，下一批已经排好', [held.length, document.querySelectorAll('.sc-measure').length], [1, 1]);
  meddle = () => { meddle = () => {}; late(); };
  await act(async () => state().setText('a3', '改在两批之间。'));
  check('作废的一轮不会被排好的下一批接回来', document.querySelectorAll('.sc-measure').length, 0);
  globalThis.setTimeout = realTimeout;
  check('接着量完的是最新的一版', [await settle(), pages(seen)], [done, (await fresh()).whole]);
  await act(async () => root.unmount());

  /* ------------------------------ 双列：两栏里每一段的位置也量出来，长的一组接着排到下一页 ------------------------------ */

  const rectOf = dom.window.HTMLElement.prototype.getBoundingClientRect;
  dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
    const column = this.closest('.sc-measure .sc-dual-col');
    if (!column || this === column) return rectOf.call(this);
    let top = 0;
    for (const node of column.children) {
      top += parseFloat(node.style.marginTop) * 16;
      if (node === this) break;
      top += heightOf(node);
    }
    return { top, height: heightOf(this) };
  };
  const speech = (id, lines, side) => [{ id: `${id}c`, type: 'character', text: '甲', dual: side, dualGroup: 'g' }, { id: `${id}d`, type: 'dialogue', text: '合'.repeat(12 * lines), dual: side, dualGroup: 'g' }];
  await act(async () => {
    const project = createProject('合成分屏');
    project.titlePage.show = false;
    Object.assign(project.settings, { fontSize: 12, lineHeight: LINE / 16 });
    project.elements = [{ id: 'x', type: 'action', text: '合'.repeat(12 * 30) }, ...speech('l1', 5, 'left'), ...speech('l2', 9, 'left'), ...speech('l3', 9, 'left'), ...speech('r1', 8, 'right'), ...speech('r2', 14, 'right')];
    state().loadProject(project);
    state().setView('preview');
  });
  root = createRoot(container);
  await act(async () => root.render(React.createElement(PaginationProvider, null, React.createElement(Probe), React.createElement(PreviewView, { onExportPdf() {} }))));
  await settle();
  const pieces = () => seen.pages.flatMap(page => page.items.filter(item => item.kind === 'dual').map(item => [page.index, item.skipLines, item.lines, item.columns?.map(({ from, to }) => [from, to])]));
  const rows = pieces();
  check('双列按量到的位置接着排，不整组挪走', [rows.length, rows[0][0], rows[1][0]], [2, 0, 1]);
  check('两栏都断在两段之间', rows[0][3].map(([, to]) => to), [8, 10]);
  check('每一段记在它自己露出来的那一页', ['l1d', 'l2c', 'r1d', 'r2c'].map(id => seen.pageOf[id]), [0, 1, 0, 1]);
  await act(async () => { await sleep(60); });
  const clips = [...document.querySelectorAll('.preview .sc-dual-col')].map(node => node.style.clipPath);
  check('预览和打印里，两栏各自只露出这一页该有的几行', clips, rows.flatMap(([, , , columns]) => columns.map(([from, to]) => `inset(${from * LINE}px -100vw calc(100% - ${to * LINE}px))`)));
  await act(async () => root.unmount());
  dom.window.HTMLElement.prototype.getBoundingClientRect = rectOf;

  /* ------------------------------ 换视图：按钮先亮，新视图准备好再换上 ------------------------------ */

  const shown = [];
  let home = false;
  function View() { const view = useShownView(home); shown.push(view); return null; }
  root = createRoot(container);
  await act(async () => { state().setView('write'); root.render(React.createElement(View)); });
  const views = async (run) => { shown.length = 0; await act(async () => run()); return shown.slice(); };
  check('平常换视图：第一帧还是旧视图，随后换成新的', await views(() => state().setView('cards')), ['write', 'cards']);
  check('正在导出：当场就换，导出不能抄到旧视图', (await views(() => useStore.setState({ view: 'preview', pdfExportMode: 'print' })))[0], 'preview');
  await act(async () => useStore.setState({ pdfExportMode: null }));
  check('打开另一部剧本：当场就换', (await views(() => { state().loadProject(book()); useStore.setState({ view: 'write' }); }))[0], 'write');
  home = true;
  await act(async () => { state().setView('board'); root.render(React.createElement(View)); });
  home = false;
  check('从启动页进来：当场就是要去的视图', (await views(() => { state().setView('write'); root.render(React.createElement(View)); }))[0], 'write');
  await act(async () => root.unmount());

  dom.window.close();
  console.log(`PASS smooth editing: ${checks} checks`);
})().catch(error => { console.error(error); process.exitCode = 1; });
