const { app, BrowserWindow, Menu, dialog, ipcMain, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { renderPdf } = require('./pdf');
const { saveProjectFile } = require('./projectSave');
const { dialogFileName } = require('./platform');
const { senderGuard, secureWindow, savePayload, recoveryPayload, pdfPayload, rejectRequest } = require('./security');
const { createFileAccess } = require('./fileAccess');
const { createRecentProjects, validId } = require('./recentProjects');
const { createRecoveryFile } = require('./recoveryFile');

/* ---------------------------- 主进程崩溃兜底 ---------------------------- */
/* 任何未捕获的同步异常 / 未处理的 Promise 拒绝，默认会让 Electron 直接退出且无提示。
   这里收拢成日志（必要时弹窗），让应用不至于「悄无声息地死掉」。 */
function logFatal(where, err) {
  const msg = `[光影写手] 主进程异常 (${where})：${err && err.stack ? err.stack : err}`;
  console.error(msg);
  try {
    if (win && !win.isDestroyed()) {
      dialog.showErrorBox('光影写手遇到问题', `${where}：\n${err && err.message ? err.message : String(err)}`);
    }
  } catch {
    /* ignore */
  }
}
process.on('uncaughtException', (err) => logFatal('uncaughtException', err));
process.on('unhandledRejection', (reason) => logFatal('unhandledRejection', reason));

const DEV = process.env.ZS_DEV === '1' && !app.isPackaged;
const RENDERER_FILE = path.join(__dirname, '..', 'dist-renderer', 'index.html');
const RENDERER_URL = DEV ? 'http://localhost:5178/' : pathToFileURL(RENDERER_FILE).href;

let win = null;
const fileAccess = createFileAccess({
  fileSystem: fs, pathApi: path, platform: process.platform,
  userData: () => app.getPath('userData'), protectedRoots: [path.resolve(__dirname, '..')],
  warn: message => { try { console.warn('[光影写手]', message); } catch { /* diagnostics only */ } },
});

const recentProjects = createRecentProjects({ fileSystem: fs, pathApi: path,
  userData: () => app.getPath('userData'), fileAccess });
const recoveryFile = createRecoveryFile({ fileSystem: fs, pathApi: path, userData: () => app.getPath('userData') });
// One uncommitted open per renderer. A new request, reload, or close invalidates
// it; the payload contains no renderer-selected path and expires after 10 min.
const pendingOpens = new Map();
let opening = false;

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 1024,
    minHeight: 680,
    title: '光影写手',
    // Keep native minimize/maximize/close controls on Windows. Traffic lights and
    // the inset title bar belong only to the existing macOS window chrome.
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 20 } }
      : { titleBarStyle: 'default' }),
    backgroundColor: '#f6f7f9',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      allowRunningInsecureContent: false,
      spellcheck: false,
    },
  });
  secureWindow(win);
  win.webContents.on('did-navigate', () => pendingOpens.clear());
  // 窗口自己的底色跟着界面的日间、夜间走。网页还没画到的地方（刚启动、正在拉大窗口）露出来的就是它，
  // 一直是浅色的话，夜间会闪一下白。
  win.webContents.on('did-change-theme-color', (_event, color) => {
    if (color && win && !win.isDestroyed()) win.setBackgroundColor(color);
  });

  win.once('ready-to-show', () => win.show());
  // beforeunload first flushes the latest recovery point in the renderer.
  // A recovery point is NOT a disk save: default to staying in the document.
  win.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning', title: '关闭前确认保存',
      message: '尚有未保存的修改、未确认的卡片文字，或保存仍在进行。',
      detail: '请先确认卡片文字，再使用“保存/另存为”。自动恢复点不能替代工程文件；恢复点保存失败时也请不要直接退出。',
      buttons: ['继续写作', '仍然离开'], defaultId: 0, cancelId: 0, noLink: true,
    });
    if (choice === 1) event.preventDefault(); // Electron: allow the unload.
  });
  // 窗口关闭后把引用置空，避免后续 send() 打到已销毁的窗口而抛错
  win.on('closed', () => {
    pendingOpens.clear();
    win = null;
  });

  if (DEV) {
    win.loadURL('http://localhost:5178');
  } else {
    win.loadFile(RENDERER_FILE);
  }
}

const send = (action) => {
  if (win && !win.isDestroyed()) win.webContents.send('menu:action', action);
};

function buildMenu() {
  const template = [
    {
      label: '文件',
      submenu: [
        { label: '启动页 / 最近项目', click: () => send('file:home') },
        { label: '新建剧本', accelerator: 'CmdOrCtrl+N', click: () => send('file:new') },
        { label: '打开…', accelerator: 'CmdOrCtrl+O', click: () => send('file:open') },
        { type: 'separator' },
        { label: '保存', accelerator: 'CmdOrCtrl+S', click: () => send('file:save') },
        { label: '另存为…', accelerator: 'CmdOrCtrl+Shift+S', click: () => send('file:saveAs') },
        { type: 'separator' },
        { label: '导入 Word / 文本剧本…', click: () => send('file:importText') },
        { label: '导入 Final Draft (FDX)…', click: () => send('file:importFdx') },
        { type: 'separator' },
        { label: '导出创作版 PDF（原位卡片）…', click: () => send('file:exportPdf') },
        { label: '导出 A4 纯文本 PDF…', accelerator: 'CmdOrCtrl+P', click: () => send('file:exportPrintPdf') },
        { label: '导出 FDX…', click: () => send('file:exportFdx') },
        { label: '导出纯文本…', click: () => send('file:exportText') },
        { label: '导出 Markdown…', click: () => send('file:exportMd') },
        { type: 'separator' },
        { label: '标题页…', click: () => send('file:titlePage') },
        { label: '显示简介设置…', click: () => send('file:settings') },
      ],
    },
    {
      label: '编辑',
      submenu: [
        // 注意：这两项绝对不要加 role。若同时写了 role 和 click，Electron 会优先执行
        // role 对应的原生撤销（只作用于原生输入框），click 被直接忽略，
        // 导致故事板 / 自由板等视图下 Cmd+Z 完全无反应。
        { label: '撤销', accelerator: 'CmdOrCtrl+Z', click: () => send('edit:undo') },
        { label: '重做', accelerator: 'CmdOrCtrl+Shift+Z', click: () => send('edit:redo') },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
        { type: 'separator' },
        { label: '查找…', accelerator: 'CmdOrCtrl+F', click: () => send('edit:find') },
      ],
    },
    {
      label: '元素',
      submenu: [
        { label: '场次标题', accelerator: 'CmdOrCtrl+1', click: () => send('element:scene_heading') },
        { label: '动作', accelerator: 'CmdOrCtrl+2', click: () => send('element:action') },
        { label: '人物', accelerator: 'CmdOrCtrl+3', click: () => send('element:character') },
        { label: '括号提示', accelerator: 'CmdOrCtrl+4', click: () => send('element:parenthetical') },
        { label: '对白', accelerator: 'CmdOrCtrl+5', click: () => send('element:dialogue') },
        { label: '转场', accelerator: 'CmdOrCtrl+6', click: () => send('element:transition') },
        { label: '镜头', accelerator: 'CmdOrCtrl+7', click: () => send('element:shot') },
        { label: '幕 / 分集', accelerator: 'CmdOrCtrl+8', click: () => send('element:act') },
        { type: 'separator' },
        { label: '插入场景', accelerator: 'CmdOrCtrl+Return', click: () => send('element:insertScene') },
        { label: '双列对白', accelerator: 'CmdOrCtrl+D', click: () => send('element:dual') },
        { label: '省略 / 恢复', click: () => send('element:omit') },
      ],
    },
    {
      label: '视图',
      submenu: [
        { label: '写作', accelerator: 'CmdOrCtrl+Alt+1', click: () => send('view:write') },
        { label: '故事板卡片', accelerator: 'CmdOrCtrl+Alt+2', click: () => send('view:cards') },
        { label: '自由板', click: () => send('view:board') },
        { label: '人物线', click: () => send('view:character-lines') },
        { label: '分页预览', accelerator: 'CmdOrCtrl+Alt+3', click: () => send('view:preview') },
        { label: '统计报表', accelerator: 'CmdOrCtrl+Alt+4', click: () => send('view:reports') },
        { type: 'separator' },
        { label: '显示 / 隐藏侧栏', accelerator: 'CmdOrCtrl+Alt+L', click: () => send('view:sidebar') },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { role: 'resetZoom' },
        { type: 'separator' },
        { role: 'reload' },
        { role: 'toggleDevTools' },
      ],
    },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize' },
        { role: 'close' },
        { type: 'separator' },
        { role: 'front' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* ---------------------------- IPC ---------------------------- */

function warnProjectSaveDurability(result) {
  const warning = result?.durabilityWarning;
  if (result?.directorySynced !== false || typeof warning !== 'string' ||
      !/^directory-sync-[A-Z][A-Z0-9_]{0,31}$/.test(warning)) return;
  // The atomic replacement already committed. Diagnostics must not include the
  // project path/content or turn a successful save into a failure dialog/null.
  // Unsupported directory fsync is an expected platform limitation, not an error.
  try {
    console.warn('[光影写手] 工程已写入；目录持久化同步未确认。', warning);
  } catch { /* logging failure cannot undo an already successful save */ }
}

function handle(channel, action) {
  ipcMain.handle(channel, async (event, payload) => {
    try {
      const checkSender = senderGuard(event, () => win, RENDERER_URL);
      const result = await action(payload, checkSender);
      checkSender();
      return result;
    } catch {
      // Do not forward filesystem paths, project text or arbitrary native errors
      // through rejected IPC promises. Rejections stay distinct from cancellation.
      rejectRequest();
    }
  });
}

function rememberSaved(selection) {
  try { fileAccess.grantProject(selection); }
  catch {
    try { console.warn('[光影写手] 文件已保存；保存位置授权未能更新，下次保存可能需要重新确认。'); }
    catch { /* logging cannot undo a successful save */ }
  }
}

function rememberSavedRecent(file) {
  try { recentProjects.commit({ path: file, opened: false }); }
  catch {
    // Disk save already succeeded. Report this independent metadata failure
    // without returning null or changing the renderer's saved/dirty state.
    try { dialog.showErrorBox('最近项目更新失败', '工程已保存，但最近项目列表未能更新。请稍后重试。'); }
    catch { /* A reporting failure cannot undo an already successful save. */ }
  }
}

function recentPayload(payload, extra = []) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || !validId(payload.id) ||
      Object.keys(payload).some(key => key !== 'id' && !extra.includes(key))) rejectRequest();
  return payload.id;
}

async function singleOpen(checkSender, action) {
  checkSender();
  if (opening) return null;
  opening = true;
  pendingOpens.clear();
  try { return await action(); }
  finally { opening = false; }
}

function openedResult(read, checkSender, replaceId, previousPath) {
  checkSender();
  const result = { path: read.selection.requested, content: read.content };
  if (read.word) result.word = read.word;
  if (path.extname(result.path).toLowerCase() === '.zhsp') {
    const openToken = randomUUID();
    pendingOpens.set(openToken, { path: result.path, replaceId, checkSender, expires: Date.now() + 10 * 60 * 1000 });
    result.openToken = openToken;
    if (previousPath && previousPath !== result.path) result.previousPath = previousPath;
  }
  return result;
}

async function selectOpen(checkSender, entry) {
  const res = await dialog.showOpenDialog(win, {
    properties: ['openFile'],
    ...(entry ? { title: '重新选择工程文件', defaultPath: entry.path, buttonLabel: '选择并打开' } : {}),
    filters: entry ? [{ name: '光影写手工程', extensions: ['zhsp'] }] : [
      // 旧版 .doc / .wps 也允许选中：读取时会说明怎样另存为 .docx，好过在列表里灰着点不动。
      { name: '剧本文件', extensions: ['zhsp', 'fdx', 'docx', 'doc', 'wps', 'txt', 'md'] },
      { name: '光影写手工程', extensions: ['zhsp'] },
      { name: 'Word 文档', extensions: ['docx', 'doc', 'wps'] },
      { name: 'Final Draft', extensions: ['fdx'] },
      { name: '文本', extensions: ['txt', 'md'] },
      { name: '所有文件', extensions: ['*'] },
    ],
  });
  checkSender();
  if (res.canceled || !res.filePaths.length) return null;
  const file = res.filePaths[0];
  try {
    if (entry && path.extname(file).toLowerCase() !== '.zhsp') rejectRequest();
    return openedResult(fileAccess.readSelected(file), checkSender, entry?.id, entry?.path);
  } catch (err) {
    if (err?.code === 'ESECURITY') throw err;
    dialog.showErrorBox('打开失败', err?.code === 'EDRAFT' ? err.message : '无法安全读取所选文件。请检查文件是否可用，或重新选择。');
    return null;
  }
}

handle('recovery:read', () => recoveryFile.read());
handle('recovery:write', payload => recoveryFile.write(recoveryPayload(payload)));

handle('dialog:open', async (_payload, checkSender) => singleOpen(checkSender, () => selectOpen(checkSender)));

/*
 * 在访达里双击 .zhsp（或把它拖到程序图标上）：macOS 通过 open-file 把路径交给主进程。
 * 路径只留在主进程里排队，渲染进程照常走「打开」流程（未保存提示、新版文件提示、最近项目）来取；
 * 取用时按「用户亲手选择的文件」读取并授权，与打开对话框完全一致。只接受 .zhsp。
 */
const finderOpens = [];
function queueFinderOpen(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || path.extname(file).toLowerCase() !== '.zhsp') return;
  if (!finderOpens.includes(file)) finderOpens.push(file);
  if (finderOpens.length > 16) finderOpens.splice(0, finderOpens.length - 16);
  if (!app.isReady()) return; // 启动时：窗口加载后由渲染进程主动来取。
  if (!win || win.isDestroyed()) { createWindow(); return; }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  send('file:openFromFinder');
}
app.on('open-file', (event, file) => {
  event.preventDefault();
  queueFinderOpen(file);
});

handle('finder:pending', () => finderOpens.length > 0);
handle('finder:open', async (_payload, checkSender) => singleOpen(checkSender, async () => {
  const file = finderOpens.shift();
  if (!file) return null;
  let read;
  // 路径来自系统而不是渲染进程：文件已删除、不是普通文件或读取被拒时，提示后放弃这一个。
  try { read = fileAccess.readSelected(file); }
  catch {
    dialog.showErrorBox('打开失败', '无法安全读取这个工程文件。请检查文件是否还在、能否读取，或在软件里用「打开」重新选择。');
    return null;
  }
  return openedResult(read, checkSender);
}));

handle('recent:open', async (payload, checkSender) => {
  const id = recentPayload(payload, ['allowPrompt']);
  if (payload.allowPrompt !== undefined && typeof payload.allowPrompt !== 'boolean') rejectRequest();
  return singleOpen(checkSender, async () => {
    const entry = recentProjects.find(id);
    if (fileAccess.projectStatus(entry.path).needsAuthorization) {
      return payload.allowPrompt === false ? null : selectOpen(checkSender, entry);
    }
    return openedResult(fileAccess.readAuthorizedProject(entry.path), checkSender, id);
  });
});

handle('recent:relocate', async (payload, checkSender) => {
  const id = recentPayload(payload);
  return singleOpen(checkSender, () => selectOpen(checkSender, recentProjects.find(id)));
});

handle('recent:commitOpen', (payload, checkSender) => {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || !validId(payload.token) ||
      Object.keys(payload).some(key => key !== 'token' && key !== 'name') ||
      (payload.name !== undefined && (typeof payload.name !== 'string' || payload.name.length > 4096 || /[\x00-\x1f\x7f]/.test(payload.name)))) rejectRequest();
  const pending = pendingOpens.get(payload.token);
  pendingOpens.delete(payload.token); // Success, rejection, and persistence failure all consume it.
  if (!pending || pending.expires < Date.now()) rejectRequest();
  pending.checkSender(); checkSender();
  recentProjects.commit({ path: pending.path, replaceId: pending.replaceId, name: payload.name });
  return true;
});

handle('recent:pin', payload => {
  const id = recentPayload(payload, ['pinned']);
  if (typeof payload.pinned !== 'boolean') rejectRequest();
  return recentProjects.pin(id, payload.pinned);
});

handle('recent:remove', payload => {
  const id = recentPayload(payload);
  const result = recentProjects.remove(id);
  for (const [token, pending] of pendingOpens) if (pending.replaceId === id) pendingOpens.delete(token);
  return result;
});

handle('dialog:save', async (payload, checkSender) => {
  const { content, path: target, name } = savePayload(payload);
  let selection = target ? fileAccess.authorizedProject(target) : null;
  if (!selection) {
    const res = await dialog.showSaveDialog(win, {
      ...(target ? { title: '确认恢复工程的保存位置', buttonLabel: '确认并保存' } : {}),
      defaultPath: target || dialogFileName(name || '未命名剧本.zhsp', process.platform),
      filters: [{ name: '光影写手工程', extensions: ['zhsp'] }],
    });
    checkSender();
    if (res.canceled || !res.filePath) return null;
    selection = fileAccess.selected(res.filePath, 'zhsp');
  }
  const file = selection.requested;
  try {
    checkSender();
    const current = fileAccess.check(selection, 'zhsp');
    warnProjectSaveDurability(await saveProjectFile(current.canonical, content, { path: path.dirname(current.canonical), ...current.parent }));
    checkSender();
    rememberSaved(current);
  } catch (err) {
    if (err?.code === 'ESECURITY') throw err;
    dialog.showErrorBox('保存失败', '工程保存未完成。请检查保存位置、文件权限和可用空间后重试。');
    return null;
  }
  rememberSavedRecent(file);
  return file;
});

handle('dialog:saveAs', async (payload, checkSender) => {
  const { content, name, ext } = savePayload(payload, true);
  const res = await dialog.showSaveDialog(win, {
    defaultPath: dialogFileName(`${name || '未命名剧本'}.${ext || 'zhsp'}`, process.platform),
    filters: [{ name: '导出文件', extensions: [ext || 'zhsp'] }],
  });
  checkSender();
  if (res.canceled || !res.filePath) return null;
  const selection = fileAccess.selected(res.filePath, ext || 'zhsp');
  try {
    if ((ext || 'zhsp').toLowerCase() === 'zhsp') {
      const current = fileAccess.check(selection, 'zhsp');
      warnProjectSaveDurability(await saveProjectFile(current.canonical, content, { path: path.dirname(current.canonical), ...current.parent }));
      checkSender();
      rememberSaved(selection);
      rememberSavedRecent(res.filePath);
    } else fileAccess.writeExport(selection, content, 'utf8');
  } catch (err) {
    if (err?.code === 'ESECURITY') throw err;
    dialog.showErrorBox('导出失败', '无法写入所选文件。请检查保存位置、文件权限和可用空间后重试。');
    return null;
  }
  return res.filePath;
});

handle('pdf:export', async (payload, checkSender) => {
  const opts = pdfPayload(payload);
  const res = await dialog.showSaveDialog(win, {
    defaultPath: dialogFileName(opts?.name || '剧本.pdf', process.platform),
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
  checkSender();
  if (res.canceled || !res.filePath) return null;
  const selection = fileAccess.selected(res.filePath, 'pdf');
  try {
    const data = await renderPdf(win, opts);
    checkSender();
    fileAccess.writeExport(selection, data);
    return res.filePath;
  } catch (err) {
    if (err?.code === 'ESECURITY') throw err;
    dialog.showErrorBox('导出失败', 'PDF 导出未完成。请检查保存位置后重试；工程内容没有被修改。');
    return null;
  }
});

handle('file:show', async (p) => {
  shell.showItemInFolder(fileAccess.shownPath(p));
});

handle('app:recent', () => recentProjects.list());
handle('app:info', () => ({ version: app.getVersion(), platform: process.platform }));

/* ---------------------------- 生命周期 ---------------------------- */

app.whenReady().then(() => {
  buildMenu();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

/* 单实例：重复打开只聚焦已有窗口，避免多个进程抢写同一份 userData / 自动保存 */
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    } else {
      createWindow();
    }
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
