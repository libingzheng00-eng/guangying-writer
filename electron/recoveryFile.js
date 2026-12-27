'use strict';

const { MAX_CONTENT_BYTES } = require('./security');
const FILE_NAME = 'recovery-v1.json';

/*
 * 恢复点的硬盘副本，只有一份，放在本机数据目录里。
 * localStorage 由 Chromium 自行安排落盘，连续写作时会晚一分钟以上，软件意外退出就丢这一分钟；
 * 这里写临时文件、fsync、再改名，全部完成才答复渲染进程，状态栏据此显示时间。
 * 内容原样存取，不解析：能不能读、和 localStorage 哪份更新，由渲染进程判断。
 */
function createRecoveryFile({ fileSystem, pathApi, userData, now = Date.now }) {
  const disk = () => fileSystem.promises;
  const file = () => pathApi.join(userData(), FILE_NAME);
  let queue = Promise.resolve();

  /** 等正在写的写完再读：窗口关掉后马上重开时，拿到的是最后一份。 */
  async function read() {
    await queue;
    try {
      const stat = await disk().stat(file());
      if (!stat.isFile() || stat.size > MAX_CONTENT_BYTES) throw Object.assign(new Error('unusable recovery file'), { code: 'EINVAL' });
      return await disk().readFile(file(), 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw failure('读取', error);
    }
  }

  async function replace(from, to) {
    for (let attempt = 1; ; attempt += 1) {
      try { return await disk().rename(from, to); }
      catch (error) {
        // Windows 上杀毒或索引程序可能正占着旧文件，稍等再换。
        if (attempt === 5 || !/^E(?:PERM|BUSY|ACCES)$/.test(error.code)) throw error;
        await new Promise(resolve => { setTimeout(resolve, attempt * 40); });
      }
    }
  }

  async function commit(content, keepPrevious) {
    const temporary = `${file()}.tmp`;
    const handle = await disk().open(temporary, 'w', 0o600);
    try { await handle.writeFile(content, 'utf8'); await handle.sync(); }
    finally { await handle.close(); }
    // 读不懂的旧恢复点换个名字留着，不覆盖、不删除。
    if (keepPrevious) {
      try { await replace(file(), pathApi.join(userData(), `recovery-unreadable-${now()}.json`)); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    await replace(temporary, file());
  }

  /** 逐个写，后来的排在后面；一次失败不影响下一次。 */
  function write({ content, keepPrevious = false }) {
    const result = queue.then(() => commit(content, keepPrevious)).catch(error => { throw failure('写入', error); });
    queue = result.catch(() => {});
    return result;
  }

  return { read, write };
}

/** 只把错误代号交给渲染进程，不带本机路径。 */
function failure(action, error) {
  const code = typeof error?.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? error.code : 'EUNKNOWN';
  return Object.assign(new Error(`恢复点${action}失败（${code}）`), { code });
}

module.exports = { createRecoveryFile, FILE_NAME };
