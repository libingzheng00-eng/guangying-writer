/** 恢复点的硬盘副本：真实临时目录里的原子写入，启动时两份取较新，写盘间隔与重试，以及真实 App 的状态提示。
 * 只用合成工程、内存 localStorage 和独立临时目录；不读取用户的恢复点，不启动 Electron。
 * 软件被强制结束后能找回多少，另在真实 Electron 里验收。
 */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { JSDOM } = require('jsdom');
const { createRecoveryFile, FILE_NAME } = require('../electron/recoveryFile');
const repo = path.resolve(__dirname, '..');
const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://recovery-disk-test.invalid/', pretendToBeVisual: true });
const w = dom.window;
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Node', 'NodeFilter', 'Element', 'Event', 'InputEvent', 'KeyboardEvent', 'MouseEvent', 'FocusEvent', 'CompositionEvent', 'DOMParser', 'Range', 'Selection', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'MutationObserver', 'localStorage']) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? w : w[key] });
}
w.HTMLElement.prototype.scrollIntoView = () => {};
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const React = require('react');
const { act } = React;
const { createRoot } = require('react-dom/client');
const errors = [], originalError = console.error;
console.error = (...args) => { errors.push(args.map(String).join(' ')); originalError(...args); };
w.addEventListener('error', event => errors.push(event.message));
const KEY = 'guangying:autosave', LEGACY = 'mojiang:autosave';

let checks = 0, root;
const check = (label, actual, expected = true) => { assert.deepEqual(actual, expected, label); checks++; };
const group = name => console.log(`PASS ${name}`);
const failure = code => Object.assign(new Error(`synthetic ${code} at /private/合成路径`), { code });
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const flushed = async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); };
function memory(initial = {}) {
  const values = new Map(Object.entries(initial));
  return { values, readsFail: false, fullFor: null,
    getItem(key) { if (this.readsFail) throw Object.assign(new Error('synthetic'), { name: 'SecurityError' }); return values.get(key) ?? null; },
    setItem(key, value) { if (this.fullFor === key) throw Object.assign(new Error('synthetic'), { name: 'QuotaExceededError' }); values.set(key, String(value)); },
    removeItem: key => values.delete(key), clear: () => values.clear(),
  };
}

/* ------------------------------ 1. 主进程写盘 ------------------------------ */

async function fileTests() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'guangying-recovery-disk-'));
  try {
    const file = path.join(base, FILE_NAME);
    const steps = [], faults = {};
    const step = async (name, action) => { steps.push(name); const code = faults[name]?.shift(); if (code) throw failure(code); return action(); };
    const promises = { ...fs.promises,
      open: (target, flags, mode) => step('open', async () => {
        const handle = await fs.promises.open(target, flags, mode);
        return { writeFile: (...args) => step('write', () => handle.writeFile(...args)), sync: () => step('sync', () => handle.sync()), close: () => step('close', () => handle.close()) };
      }),
      rename: (from, to) => step('rename', () => fs.promises.rename(from, to)),
    };
    const recovery = createRecoveryFile({ fileSystem: { promises }, pathApi: path, userData: () => base, now: () => 20261227 });
    check('还没有恢复点时读到空', await recovery.read(), null);
    await recovery.write({ content: '{"合成":1}' });
    check('写完能原样读回', await recovery.read(), '{"合成":1}');
    check('先写临时文件并落盘，再换上去', steps, ['open', 'write', 'sync', 'close', 'rename']);
    check('目录里只有一份，不留临时文件', fs.readdirSync(base), [FILE_NAME]);
    if (process.platform !== 'win32') check('只有本人能读', fs.statSync(file).mode & 0o777, 0o600);

    for (const [name, code] of [['open', 'ENOSPC'], ['write', 'ENOSPC'], ['sync', 'EIO'], ['rename', 'EXDEV']]) {
      faults[name] = [code];
      const error = await recovery.write({ content: '{"合成":"写到一半"}' }).then(() => null, reason => reason);
      check(`${name} 失败：报告代号，不带本机路径`, [error.message, error.code], [`恢复点写入失败（${code}）`, code]);
      check(`${name} 失败：上一份恢复点完好`, await recovery.read(), '{"合成":1}');
    }
    await recovery.write({ content: '{"合成":2}' });
    check('失败以后还能继续写', [await recovery.read(), fs.readdirSync(base)], ['{"合成":2}', [FILE_NAME]]);

    faults.rename = ['EPERM', 'EBUSY'];
    await recovery.write({ content: '{"合成":3}' });
    check('Windows 上文件暂时被占用：稍等再换，不算失败', [await recovery.read(), faults.rename.length], ['{"合成":3}', 0]);
    faults.rename = Array(5).fill('EACCES');
    await assert.rejects(recovery.write({ content: '{"合成":"占着不放"}' }), { message: '恢复点写入失败（EACCES）' }); checks++;
    check('一直被占用才报告失败，旧的一份还在', await recovery.read(), '{"合成":3}');

    const [, , last] = [1, 2, 3].map(index => recovery.write({ content: `{"先后":${index}}` }));
    check('连续几份按先后写；此时读取会等到最后一份', await recovery.read(), '{"先后":3}');
    await last;

    fs.writeFileSync(file, '{损坏');
    await recovery.write({ content: '{"合成":4}', keepPrevious: true });
    check('读不懂的旧恢复点改名留着，不覆盖', [fs.readdirSync(base).sort(), fs.readFileSync(path.join(base, 'recovery-unreadable-20261227.json'), 'utf8'), await recovery.read()],
      [['recovery-unreadable-20261227.json', FILE_NAME].sort(), '{损坏', '{"合成":4}']);
    fs.rmSync(file);
    await recovery.write({ content: '{"合成":5}', keepPrevious: true });
    check('要留的旧文件已经不在，照常写入', await recovery.read(), '{"合成":5}');
    fs.rmSync(file); fs.mkdirSync(file);
    await assert.rejects(recovery.read(), { message: '恢复点读取失败（EINVAL）' }); checks++;
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
  group('主进程：写完整再替换，失败不动上一份');
}

(async () => {
  await fileTests();

  const built = await require('esbuild').build({ stdin: { contents: `export {default as App} from './src/App';
    export {useStore} from './src/store/store'; export {createProject} from './src/model/project';
    export * from './src/app/autosaveStorage'; export {createDiskRecovery, startRecoverySession} from './src/app/recoverySession';
    export {useRecoveryStatus} from './src/app/recoveryStatus';`, resolveDir: repo, loader: 'ts' },
    bundle: true, write: false, platform: 'node', format: 'cjs', packages: 'external', logLevel: 'silent', loader: { '.png': 'dataurl', '.css': 'empty' } });
  const filename = path.join(repo, '.recovery-disk-memory.cjs');
  const mod = new Module(filename, module); mod.filename = filename; mod.paths = Module._nodeModulePaths(repo);
  mod._compile(built.outputFiles[0].text, filename);
  const { App, useStore, createProject, newestRecovery, createRecoveryWriter, recoveryErrorMessage, createDiskRecovery, startRecoverySession, useRecoveryStatus } = mod.exports;

  /* ------------------------------ 2. 启动时两份取较新 ------------------------------ */

  const project = (text, name = '合成恢复稿') => {
    const value = createProject(name); value.titlePage.show = false;
    value.elements = [{ id: 'disk-scene', type: 'scene_heading', text: '内景 合成灯塔 夜' }, { id: 'disk-text', type: 'action', text }];
    return value;
  };
  const raw = (text, extra = {}) => JSON.stringify({ project: project(text), filePath: '/synthetic/灯塔.zhsp', ...extra });
  const pick = (local, disk, legacy) => {
    const storage = memory({ ...(local ? { [KEY]: local } : {}), ...(legacy ? { [LEGACY]: legacy } : {}) });
    const result = newestRecovery(() => storage, typeof disk === 'object' && disk ? disk : { raw: disk ?? null });
    return { ...result, text: result.snapshot?.project.elements[1].text ?? null };
  };
  const seen = ({ text, seq, keepDisk, warning }) => [text, seq, keepDisk, !!warning];
  check('硬盘较新：用硬盘', seen(pick(raw('旧', { seq: 4 }), raw('新', { seq: 9 }))), ['新', 9, false, false]);
  check('localStorage 较新：用它', seen(pick(raw('新', { seq: 12 }), raw('旧', { seq: 9 }))), ['新', 12, false, false]);
  check('一样新：用 localStorage', pick(raw('甲', { seq: 9 }), raw('甲（硬盘）', { seq: 9 })).text, '甲');
  check('只有硬盘：用硬盘，连同原来的文件位置', [pick(null, raw('新', { seq: 3 })).text, pick(null, raw('新', { seq: 3 })).snapshot.filePath], ['新', '/synthetic/灯塔.zhsp']);
  check('两份都没有：没有恢复点，也不报警', seen(pick(null, null)), [null, 0, false, false]);
  check('更早的旧键不会盖过硬盘', pick(null, raw('新', { seq: 1 }), raw('很旧')).text, '新');

  const upgraded = raw('旧版本里写的');
  const first = pick(upgraded, null);
  check('从旧版本升级：没有序号也照常恢复', [first.text, first.seq, typeof first.follows], ['旧版本里写的', 0, 'string']);
  check('升级后第一次写作就中断：localStorage 还停在旧版本那份，用硬盘上接着写的', seen(pick(upgraded, raw('升级后写的', { seq: 7, follows: first.follows }))), ['升级后写的', 7, false, false]);
  check('这时再往后写，仍记得接着哪一份', pick(upgraded, raw('升级后写的', { seq: 7, follows: first.follows })).follows, first.follows);
  check('中途又用旧版本写过：旧版本那份更新，用它', pick(raw('旧版本里又写的'), raw('升级后写的', { seq: 7, follows: first.follows })).text, '旧版本里又写的');
  check('序号正常以后不再带旧指纹', 'follows' in pick(raw('新', { seq: 8, follows: first.follows }), raw('旧', { seq: 7 })), false);

  check('localStorage 坏了：用硬盘，并提醒另存', seen(pick('{损坏', raw('新', { seq: 5 }))), ['新', 5, false, true]);
  check('硬盘那份坏了：用 localStorage，提醒，并留着坏的那份', seen(pick(raw('新', { seq: 5 }), '{损坏')), ['新', 5, true, true]);
  check('硬盘读取出错：同样处理', seen(pick(raw('新', { seq: 5 }), { raw: null, failed: true })), ['新', 5, true, true]);
  check('两份都坏：不假装恢复，提醒', seen(pick('{损坏', '{损坏')), [null, 0, true, true]);
  const locked = memory(); locked.readsFail = true;
  check('localStorage 打不开：用硬盘，并提醒', [newestRecovery(() => locked, { raw: raw('新', { seq: 2 }) }).snapshot.project.elements[1].text, !!newestRecovery(() => locked, { raw: raw('新', { seq: 2 }) }).warning], ['新', true]);
  const thrown = newestRecovery(() => { throw new Error('synthetic'); }, { raw: raw('新', { seq: 2 }) });
  check('连 localStorage 对象都拿不到：仍能用硬盘', [thrown.snapshot.project.elements[1].text, !!thrown.warning], ['新', true]);

  const full = memory(); full.fullFor = KEY;
  const handed = [];
  assert.throws(() => createRecoveryWriter(() => full, text => handed.push(text))({ project: project('装不下'), filePath: null, seq: 1 }), { name: 'QuotaExceededError' }); checks++;
  check('localStorage 装不下时，硬盘那份照样拿到内容', handed.map(text => JSON.parse(text).project.elements[1].text), ['装不下']);
  check('硬盘满了要说清楚', recoveryErrorMessage(new Error("Error invoking remote method 'recovery:write': Error: 恢复点写入失败（ENOSPC）")).includes('硬盘空间不足'));
  group('启动：两份取较新，坏的留着并提醒');

  /* ------------------------------ 3. 写盘的间隔、重试与关闭 ------------------------------ */

  const real = { set: globalThis.setTimeout, clear: globalThis.clearTimeout, now: performance.now };
  let time = 0, ids = 0;
  const timers = new Map();
  globalThis.setTimeout = (fn, delay = 0) => { timers.set(++ids, { fn, due: time + delay }); return ids; };
  globalThis.clearTimeout = id => { timers.delete(id); };
  performance.now = () => time;
  const advance = async ms => {
    const until = time + ms;
    for (;;) {
      await flushed();
      const next = [...timers].sort((a, b) => a[1].due - b[1].due)[0];
      if (!next || next[1].due > until) break;
      time = Math.max(time, next[1].due); timers.delete(next[0]); next[1].fn();
    }
    time = until; await flushed();
  };
  try {
    const session = (refresh) => {
      time = 0; timers.clear();
      const writes = [], reports = [];
      const disk = createDiskRecovery(content => { const wait = deferred(); writes.push({ content, at: time, ...wait }); return wait.promise; },
        { saved: job => reports.push(['saved', job.raw.trim()]), failed: error => reports.push(['failed', error.message]) }, refresh);
      const push = content => disk.push({ raw: content, at: time, epoch: 1, edit: 1 });
      return { disk, writes, reports, push };
    };
    let s = session();
    s.push('一'); await advance(0);
    check('第一份马上写；没写完之前不说已保存', [s.writes.map(item => [item.content, item.at]), s.reports], [[['一', 0]], []]);
    s.push('二'); s.push('三'); await advance(500);
    check('正在写的时候不叠加第二个写入', s.writes.length, 1);
    s.writes[0].resolve(); await advance(0);
    check('硬盘确认以后才报告', s.reports, [['saved', '一']]);
    await advance(1499); check('两次写入至少隔 2 秒', s.writes.length, 1);
    await advance(1); check('到时间只写最新的一份', s.writes.slice(1).map(item => [item.content, item.at]), [['三', 2000]]);

    s = session();
    s.push('图'.padEnd(1_280_000)); await advance(0); s.writes[0].resolve(); await advance(0);
    s.push('后'); await advance(4_999); check('带大图的剧本写得稀一些', s.writes.length, 1);
    await advance(1); check('1.25 MB 隔 5 秒', s.writes[1].at, 5_000);
    for (const size of [2_560_000, 40_000_000]) {
      s = session();
      s.push('图'.padEnd(size)); await advance(0); s.writes[0].resolve(); await advance(0);
      s.push('后'); await advance(60_000); check(`${size / 1e6} MB 隔 10 秒，再大也不超过`, s.writes[1].at, 10_000);
    }

    s = session(job => { if (job.raw === '二') s.push('二，等的时候又写了一段'); });
    s.push('一'); await advance(0); s.writes[0].resolve(); await advance(0);
    s.push('二'); await advance(2_000);
    check('等间隔的时候又写了新的：写进去的是动手那一刻的内容', s.writes.map(item => item.content), ['一', '二，等的时候又写了一段']);
    s.writes[1].resolve(); await advance(60_000); check('换成新内容不会多写一次', s.writes.length, 2);
    const refreshed = [];
    s = session(job => refreshed.push([job.raw, time]));
    s.push('一'); await advance(0); s.writes[0].resolve(); await advance(1_501);
    s.push('二'); await advance(499); s.writes[1].resolve(); await advance(1_500);
    s.push('三'); await advance(500);
    check('刚交出来的不重做一遍，等了半秒以上的才换', [s.writes.map(item => item.at), refreshed], [[0, 2_000, 4_000], [['三', 4_000]]]);

    s = session();
    s.push('一'); await advance(0); s.writes[0].reject(new Error('满了')); await advance(0);
    check('写失败要报告', s.reports, [['failed', '满了']]);
    s.push('二'); await advance(9_999); check('失败后不连续重试', s.writes.length, 1);
    await advance(1); check('10 秒后自动再试，用最新的内容', s.writes[1].content, '二');
    s.writes[1].resolve(); await advance(0); check('重试成功后恢复正常', s.reports.at(-1), ['saved', '二']);
    s = session();
    s.push('一'); await advance(0); s.writes[0].reject(new Error('满了')); await advance(10_000);
    check('没有新内容也会把失败的那份补上', s.writes.map(item => item.content), ['一', '一']);

    s = session();
    s.push('一'); await advance(0); s.writes[0].resolve(); await advance(0);
    s.push('二'); s.disk.hurry(); check('关窗口时不等间隔', s.writes.map(item => item.content), ['一', '二']);
    s.push('三'); s.disk.hurry(); check('关窗口时上一份还在写：最新的一份紧跟着交出去', s.writes.map(item => item.content), ['一', '二', '三']);
    s.disk.hurry(); check('没有新内容就不重复写', s.writes.length, 3);
    s = session();
    s.push('一'); await advance(0); s.push('二'); s.disk.stop(); s.writes[0].resolve(); await advance(60_000);
    check('停用以后不再写，也不再改状态', [s.writes.length, s.reports], [1, []]);
    // 对作者的承诺：不管剧本多大、一口气写还是写写停停，软件突然退出最多丢约 10 秒。写一次盘算 0.3 秒。
    const mostLost = async (size, typing) => {
      time = 0; timers.clear();
      const script = createProject('合成'); script.elements = [{ id: 'promise-text', type: 'action', text: '0' }, ...[1, 2, 3].map(part => ({ id: `promise-bulk-${part}`, type: 'action', text: '图'.repeat(size / 3) }))];
      useStore.getState().loadProject(script, null);
      Object.defineProperty(w, 'localStorage', { configurable: true, value: memory() });
      const typedAt = []; let onDisk = 0, worst = 0;
      const stop = startRecoverySession({ origin: { seq: 0, keepDisk: false }, isSaving: () => false, flushContext() {},
        disk: { write: ({ content }) => new Promise(resolve => { setTimeout(() => { onDisk = Number(JSON.parse(content).project.elements[0].text); resolve(); }, 300); }) } });
      for (let step = 0; step < 450; step += 1) {
        await advance(200);
        if (typedAt[onDisk] !== undefined) worst = Math.max(worst, time - typedAt[onDisk]);
        if (typing(step)) { typedAt.push(time); useStore.getState().setText('promise-text', String(typedAt.length)); }
      }
      stop();
      return worst;
    };
    /** 写几秒、停一秒，长短不一；每次运行都一样。 */
    const stopAndGo = seed => { let left = 3, writing = true; return () => { if (!left--) { writing = !writing; seed = (seed * 48271) % 2147483647; left = writing ? 5 + seed % 55 : 5; } return writing; }; };
    for (const [name, size] of [['短剧本', 0], ['带大图的剧本', 3_000_000]]) {
      const lost = [await mostLost(size, () => true)];
      for (const seed of [1, 2, 3, 4]) lost.push(await mostLost(size, stopAndGo(seed)));
      check(`${name}：任何时刻退出都只丢约 10 秒（最多 ${Math.max(...lost) / 1000} 秒）`, lost.every(ms => ms > 0 && ms <= 11_000));
    }

    // 硬盘坏过一次又好了：图片多的剧本回到只写硬盘，不再每次停笔都让界面停顿。
    time = 0; timers.clear();
    const heavy = createProject('合成'); heavy.elements = [{ id: 'heavy-text', type: 'action', text: '一' }, { id: 'heavy-bulk', type: 'action', text: '图'.repeat(1_900_000) }];
    useStore.getState().loadProject(heavy, null);
    const kept = memory(), sent = [];
    Object.defineProperty(w, 'localStorage', { configurable: true, value: kept });
    const inLocal = () => { const value = kept.values.get(KEY); return value ? JSON.parse(value).project.elements[0].text : null; };
    const stop = startRecoverySession({ origin: { seq: 0, keepDisk: false }, isSaving: () => false, flushContext() {},
      disk: { write: ({ content }) => { const wait = deferred(); sent.push({ text: JSON.parse(content).project.elements[0].text, ...wait }); return wait.promise; } } });
    const write = async text => { useStore.getState().setText('heavy-text', text); await advance(900); return inLocal(); };
    await advance(900);
    check('不到 200 万字的剧本照旧两处都写', [sent.length, inLocal()], [1, '一']);
    sent[0].resolve(); useStore.getState().setText('heavy-bulk', '图'.repeat(2_000_000)); await advance(10_000);
    check('超过以后只写硬盘', [await write('二'), sent.length], ['一', 2]);
    sent[1].reject(new Error('满了')); await advance(0);
    check('硬盘写不进去：马上补上，之后也一直写', [inLocal(), await write('三')], ['二', '三']);
    await advance(10_000); sent[2].resolve(); await advance(0);
    check('硬盘好了：回到只写硬盘', [sent[2].text, await write('四')], ['三', '三']);
    stop();
  } finally { globalThis.setTimeout = real.set; globalThis.clearTimeout = real.clear; performance.now = real.now; }
  group('写盘：间隔、重试、关窗口，最多丢约 10 秒');

  /* ------------------------------ 4. 真实 App ------------------------------ */

  const state = () => useStore.getState();
  const pause = (ms = 0) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });
  const status = () => document.querySelector('.statusbar__recovery')?.textContent;
  const button = text => [...document.querySelectorAll('.startup button')].find(node => node.textContent.includes(text));
  const click = node => { assert.ok(node, '按钮应当存在'); return act(async () => node.click()); };
  const text = () => state().project.elements[1]?.text;
  let menu;
  /** 装一个假的主进程：disk.read / disk.writes 由测试决定何时完成。 */
  async function mount(storage, { read = async () => null, bridge = true } = {}) {
    if (root) await act(async () => root.unmount());
    Object.defineProperty(w, 'localStorage', { configurable: true, value: storage });
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
    const disk = { writes: [], toasts: [] };
    w.api = {
      isElectron: false, onMenu(callback) { menu = callback; return () => { menu = null; }; }, openProject: async () => null, getRecent: async () => [], hasFinderOpen: async () => false, openFromFinder: async () => null,
      commitOpen: async () => true, saveProject: async () => null, saveProjectAs: async () => null, exportPdf: async () => null, getInfo: async () => ({ version: 'synthetic', platform: 'web' }), showInFolder() {},
      ...(bridge ? { readRecovery: read, writeRecovery: payload => { const wait = deferred(); disk.writes.push({ ...payload, value: JSON.parse(payload.content), ...wait }); return wait.promise; } } : {}),
    };
    w.confirm = () => true;
    disk.unwatch?.();
    disk.unwatch = useStore.subscribe((next, previous) => { if (next.toast !== previous.toast && next.toast?.kind === 'error') disk.toasts.push(next.toast.text); });
    await act(async () => {
      useStore.setState({ toast: null }); useRecoveryStatus.setState({ phase: 'idle', error: null, lastSuccess: null });
      root = createRoot(document.getElementById('root')); root.render(React.createElement(React.StrictMode, null, React.createElement(App)));
    });
    await pause();
    return disk;
  }
  const unload = async () => { const event = new w.Event('beforeunload', { cancelable: true }); await act(async () => w.dispatchEvent(event)); return event.defaultPrevented; };

  // 启动时还在读硬盘：不能先新建，否则读到的稿子会把它盖掉。
  const reading = deferred();
  let storage = memory({ [KEY]: raw('一分钟前', { seq: 3 }) });
  let disk = await mount(storage, { read: () => reading.promise });
  const placeholder = state().documentEpoch;
  await act(async () => menu('file:new'));
  check('还没读完：不提供继续写作，⌘N 也先不响应', [!!button('继续写作'), button('新建剧本').disabled, state().documentEpoch], [false, true, placeholder]);
  await act(async () => reading.resolve(raw('刚刚写的', { seq: 8 }))); await pause();
  check('读完以后拿到较新的一份', [text(), state().filePath, state().dirty, !!button('继续写作')], ['刚刚写的', '/synthetic/灯塔.zhsp', true, true]);
  await pause(1000);
  check('停在启动页不写恢复点', [disk.writes.length, JSON.parse(storage.values.get(KEY)).seq], [0, 3]);

  await click(button('继续写作'));
  await pause(950);
  check('开始写作后两处写的是同一份，序号接着往后', [disk.writes.length, disk.writes[0].value.seq, disk.writes[0].content === storage.values.get(KEY), disk.writes[0].keepPrevious], [1, 9, true, undefined]);
  check('localStorage 写好了、硬盘还没确认：不显示时间', status(), '恢复点待更新');
  await act(async () => disk.writes[0].resolve()); await pause();
  check('硬盘确认以后才显示时间', /^恢复点 \d/.test(status()));

  await act(async () => state().setText('disk-text', '又写了一句'));
  check('接着写就回到待更新', status(), '恢复点待更新');
  await pause(2100);
  check('停笔后自动再写', [disk.writes.length, disk.writes[1].value.project.elements[1].text], [2, '又写了一句']);
  await act(async () => state().setText('disk-text', '写盘期间又写的'));
  await act(async () => disk.writes[1].resolve()); await pause();
  check('写盘期间又有新内容：仍是待更新，不把旧时间当成最新', [status(), !!useRecoveryStatus.getState().lastSuccess], ['恢复点待更新', true]);

  // 写盘期间换了剧本：上一部剧本的完成时间不能算到新剧本头上。
  await pause(2100);
  await act(async () => state().newProject()); await pause();
  await act(async () => disk.writes.at(-1).resolve()); await pause();
  check('上一部剧本写完，不冒充新剧本的恢复点', [status(), useRecoveryStatus.getState().lastSuccess], ['恢复点待更新', null]);

  // 关窗口：立刻交出最后一句；有未保存的修改仍要问。
  const sent = disk.writes.length;
  await act(async () => state().setText(state().project.elements[0].id, '关窗口前一句'));
  check('有未保存的修改时关窗口仍要确认', await unload(), true);
  check('关窗口时不等间隔，马上交给主进程', [disk.writes.length, disk.writes.at(-1).value.project.elements[0].text], [sent + 1, '关窗口前一句']);
  check('保存工程不受影响：恢复点不清「未保存」', state().dirty, true);
  disk.writes.forEach(item => item.resolve());

  // 硬盘写不进去：不能再显示成功的时间；只提示一次；好了以后自动恢复。
  storage = memory();
  disk = await mount(storage);
  await act(async () => menu('file:new')); await pause(950);
  await act(async () => disk.writes[0].reject(new Error("Error invoking remote method 'recovery:write': Error: 恢复点写入失败（ENOSPC）"))); await pause();
  check('硬盘满了：状态是失败，localStorage 写好了也不算', [status(), document.querySelector('.statusbar__recovery').getAttribute('role'), !!storage.values.get(KEY)], ['恢复点失败', 'alert', true]);
  check('说明原因和怎么办', disk.toasts, ['硬盘空间不足，恢复点没有写进去。请先腾出空间，并手动保存工程文件。']);
  await act(async () => state().setText(state().project.elements[0].id, '失败后继续写')); await pause(950);
  check('失败期间继续写，不反复弹提示，也不显示成功', [status(), disk.toasts.length], ['恢复点失败', 1]);

  // localStorage 装不下（图片很多）：硬盘写好了就是有恢复点；关窗口时仍保守确认。
  storage = memory(); storage.fullFor = KEY;
  disk = await mount(storage);
  await act(async () => menu('file:new')); await pause(950);
  await act(async () => disk.writes[0].resolve()); await pause();
  check('localStorage 装不下、硬盘写好了：显示时间，不误报失败', [/^恢复点 \d/.test(status()), disk.toasts], [true, []]);
  await act(async () => useStore.setState({ dirty: false }));
  check('此时关窗口仍要确认', await unload(), true);

  // 图片多的剧本：打字时只写硬盘，免得界面停顿；关窗口时才写 localStorage。硬盘写不进去就马上改写 localStorage。
  const photos = createProject('图片多'); photos.elements = [{ id: 'photo-text', type: 'action', text: '开头' }];
  photos.beats = [{ id: 'photo', title: '合成照片', img: `data:image/png;base64,${'A'.repeat(2_100_000)}` }];
  const local = () => { const value = storage.values.get(KEY); return value ? JSON.parse(value).project.elements[0].text : null; };
  /** 开一部图片多的剧本，等第一份恢复点交给硬盘。 */
  const openPhotos = async () => {
    storage = memory();
    disk = await mount(storage);
    await act(async () => { menu('file:new'); state().loadProject(photos, '/synthetic/图片多.zhsp'); }); await pause(950);
  };
  await openPhotos();
  check('图片多：硬盘拿到了，localStorage 这时不写', [disk.writes[0].value.project.elements[0].text, disk.writes[0].value.project.beats.length, local()], ['开头', 1, null]);
  await act(async () => disk.writes[0].resolve()); await pause();
  check('图片多：硬盘写好就显示时间', /^恢复点 \d/.test(status()));
  await act(async () => state().setText('photo-text', '关窗口前'));
  check('图片多：关窗口时两处都是最后一句', [await unload(), local(), disk.writes[1].value.project.elements[0].text], [true, '关窗口前', '关窗口前']);
  await act(async () => { disk.writes[1].resolve(); useStore.setState({ dirty: false }); }); await pause();
  check('图片多：已保存的工程关窗口，不会误报恢复点失败', await unload(), false);

  await openPhotos();
  await act(async () => disk.writes[0].reject(new Error('恢复点写入失败（EIO）'))); await pause();
  check('图片多：硬盘写不进去，马上补到 localStorage，并报失败', [local(), status()], ['开头', '恢复点失败']);
  await act(async () => state().setText('photo-text', '硬盘坏了以后又写')); await pause(950);
  check('图片多：硬盘没好之前一直写 localStorage', [local(), status()], ['硬盘坏了以后又写', '恢复点失败']);

  // 工程内容不合规，连快照都做不成：两处都没有，必须说失败；前一份晚些写好也不能把失败盖掉。
  disk = await mount(memory());
  await act(async () => menu('file:new')); await pause(950);
  await act(async () => state().mutate(project => { project.sceneMeta = [{ id: 'bad', elementId: 'bad', location: '长'.repeat(501) }]; })); await pause(950);
  check('做不成恢复点：明确显示失败并提示一次', [status(), disk.writes.length, disk.toasts], ['恢复点失败', 1, ['自动恢复点保存失败，请手动保存或另存为工程文件。']]);
  await act(async () => disk.writes[0].resolve()); await pause();
  check('之前那份这时才写好：失败提示还在', status(), '恢复点失败');
  await act(async () => state().mutate(project => { project.sceneMeta = []; })); await pause(2100);
  await act(async () => disk.writes[1].resolve()); await pause();
  check('内容恢复正常后又能写恢复点，没有重复提示', [/^恢复点 \d/.test(status()), disk.toasts.length], [true, 1]);

  // 从旧版本升级：第一份就记下接着哪一份写。
  storage = memory({ [KEY]: upgraded });
  disk = await mount(storage);
  await click(button('继续写作')); await pause(950);
  check('升级后写的第一份带着旧版本那份的指纹', [disk.writes[0].value.seq, disk.writes[0].value.follows], [1, first.follows]);
  await act(async () => disk.writes[0].resolve()); await pause();

  // 硬盘那份读不懂：第一次写入要求先留着它，写成以后不再要求。
  disk = await mount(memory({ [KEY]: raw('本机的一份', { seq: 5 }) }), { read: async () => '{损坏' });
  check('坏的硬盘副本要提醒，正文来自另一份', [text(), disk.toasts.length], ['本机的一份', 1]);
  await click(button('继续写作')); await pause(950);
  check('第一次写入要求留着坏的那份', disk.writes[0].keepPrevious, true);
  await act(async () => disk.writes[0].reject(new Error('恢复点写入失败（EIO）'))); await pause();
  await act(async () => state().setText('disk-text', '再写')); await unload();
  check('没写成就继续要求留着', disk.writes[1].keepPrevious, true);
  await act(async () => disk.writes[1].resolve()); await pause();
  await act(async () => state().setText('disk-text', '又写')); await unload();
  check('写成以后不再要求', 'keepPrevious' in disk.writes[2], false);
  disk.writes[2].resolve(); await pause();

  // 浏览器或旧版主进程：没有硬盘副本，行为和以前一样，快照里也不多出字段。
  storage = memory();
  await mount(storage, { bridge: false });
  await act(async () => menu('file:new')); await pause(950);
  check('没有硬盘副本时：写进 localStorage 就显示时间', [/^恢复点 \d/.test(status()), Object.keys(JSON.parse(storage.values.get(KEY))).filter(name => /seq|follows/.test(name))], [true, []]);
  group('真实 App：时间只在硬盘确认后出现');

  await act(async () => root.unmount()); root = null;
  check('没有 React 或页面错误', errors, []);
  console.log(`=== recovery-disk ${checks}/${checks} PASS（真实临时目录、内存 localStorage、真实 App；未启动 Electron）===`);
})().catch(async error => {
  try { if (root) await act(async () => root.unmount()); } finally { console.error(error); process.exit(1); }
});
