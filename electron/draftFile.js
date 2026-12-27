'use strict';

const { inflateRawSync } = require('node:zlib');

/*
 * 旧稿文件的读取：文本的编码、Word（.docx）里的正文。只读取作者亲手选择的文件，不写任何东西。
 * 这里只把文件变成文字；哪一行是场次、人物还是对白，由渲染进程的 src/io/draftText.ts 判断。
 */
const MAX_WORD_PART_BYTES = 64 * 1024 * 1024;

/** 给作者看的原因；其他错误一律只说「无法安全读取」。 */
function draftError(message) {
  const error = new Error(message);
  error.code = 'EDRAFT';
  return error;
}

const decode = (encoding, data, fatal = false) => new TextDecoder(encoding, { fatal }).decode(data);
const damaged = text => text.split('\ufffd').length - 1;

/** Windows 记事本、WPS 存的旧 TXT 常是 GBK 或 UTF-16；按 UTF-8 硬读会整篇乱码。 */
function decodeText(data) {
  if (data[0] === 0xff && data[1] === 0xfe) return decode('utf-16le', data);
  if (data[0] === 0xfe && data[1] === 0xff) return decode('utf-16be', data);
  try { return decode('utf-8', data, true); } catch { /* 不是完好的 UTF-8 */ }
  // 个别字节损坏的 UTF-8 仍按 UTF-8 读：坏字只占非英文字符的极少数。
  const utf8 = decode('utf-8', data);
  if (damaged(utf8) * 20 < utf8.replace(/[\x00-\x7f]/g, '').length) return utf8;
  return decode('gb18030', data);
}

/** ZIP 目录：部件名 → 取出内容的函数。只解压真正要用的部件，且限制大小。 */
function zipEntries(data) {
  let end = data.length - 22;
  const stop = Math.max(0, end - 0xffff);
  while (end >= stop && data.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < stop) throw new Error('not a zip file');
  const entries = new Map();
  let at = data.readUInt32LE(end + 16);
  for (let left = data.readUInt16LE(end + 10); left > 0; left -= 1) {
    if (data.readUInt32LE(at) !== 0x02014b50) throw new Error('bad zip directory');
    const method = data.readUInt16LE(at + 10);
    const packed = data.readUInt32LE(at + 20);
    const local = data.readUInt32LE(at + 42);
    const nameLength = data.readUInt16LE(at + 28);
    entries.set(data.toString('utf8', at + 46, at + 46 + nameLength), () => {
      const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28);
      const body = data.subarray(start, start + packed);
      if (method === 0) return body;
      if (method !== 8) throw new Error('unsupported zip method');
      return inflateRawSync(body, { maxOutputLength: MAX_WORD_PART_BYTES });
    });
    at += 46 + nameLength + data.readUInt16LE(at + 30) + data.readUInt16LE(at + 32);
  }
  return entries;
}

/** 取出 .docx 的正文和样式（XML 文字）；图片、批注、页眉都不读。 */
function readWord(data) {
  if (data.length >= 8 && data.readUInt32BE(0) === 0xd0cf11e0) {
    throw draftError('这是旧版 Word / WPS 文件（.doc、.wps），或者加了打开密码。请在 Word 或 WPS 里另存为不加密的 .docx，再打开。');
  }
  try {
    const entries = zipEntries(data);
    // 有的在线 Office 把正文存成 document2.xml。
    const part = kind => {
      const names = [...entries.keys()].filter(name => new RegExp(`^word/${kind}\\d*\\.xml$`, 'i').test(name));
      return names.length ? decode('utf-8', entries.get(names.sort()[0])()) : '';
    };
    const word = { document: part('document'), styles: part('styles') };
    if (word.document) return word;
  } catch { /* 损坏、过大或不是 Word 文件：下面统一说明怎么办 */ }
  throw draftError('没能读出这个 Word 文件的正文。请用 Word 或 WPS 打开，另存一份 .docx 后再试。');
}

module.exports = { decodeText, readWord };
