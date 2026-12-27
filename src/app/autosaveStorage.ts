import { parseProjectValue } from '../io/zhsp';
import type { ScriptProject } from '../model/types';
import { readWritingContext, validateWritingContext, type WritingContext } from './writingContext';

export const AUTOSAVE_KEY = 'guangying:autosave';
export const LEGACY_AUTOSAVE_KEY = 'mojiang:autosave';
// Only used to protect an unreadable recovery payload before replacing it.
// Never delete or overwrite a different payload already protected here.
export const UNREADABLE_AUTOSAVE_KEY = 'guangying:autosave:unreadable';
export interface RecoverySnapshot {
  project: ScriptProject;
  filePath: string | null;
  context?: WritingContext;
  /** 只增不减的序号，用来判断 localStorage 和硬盘上哪一份更新；不用时钟，改系统时间也不会选错。 */
  seq?: number;
  /** 旧版本留在 localStorage 的那份没有序号；这里记下它的指纹，表示这一份是接着它写的，比它新。 */
  follows?: string;
}
type StoragePort = Pick<Storage, 'getItem' | 'setItem'>;

function validateSnapshot(value: unknown): RecoverySnapshot {
  const saved = value as Partial<RecoverySnapshot> | null;
  if (!saved || typeof saved !== 'object' || Array.isArray(saved) ||
      typeof saved.project !== 'object' || !saved.project || !Array.isArray(saved.project.elements)) {
    throw new Error('Invalid recovery snapshot');
  }
  const project = parseProjectValue(saved.project);
  const context = validateWritingContext(saved.context, project.id);
  return { project,
    filePath: typeof saved.filePath === 'string' && saved.filePath ? saved.filePath : null,
    ...(context ? { context } : {}),
    ...(Number.isSafeInteger(saved.seq) ? { seq: saved.seq } : {}),
    ...(typeof saved.follows === 'string' ? { follows: saved.follows } : {}) };
}

function decode(raw: string): RecoverySnapshot { return validateSnapshot(JSON.parse(raw)); }

/** The independent table can be newer than the last full project write.
 * Read only the supplied storage, including in isolated test environments. */
function withLatestContext(storage: StoragePort, snapshot: RecoverySnapshot): RecoverySnapshot {
  const context = readWritingContext(storage, snapshot.project.id, snapshot.filePath);
  if (context && (!snapshot.context || (context.updatedAt || 0) >= (snapshot.context.updatedAt || 0))) snapshot.context = context;
  return snapshot;
}

const FALLBACK_WARNING = '已从备用恢复点恢复；原恢复点读取异常，未删除。请另存工程文件。';
const UNREADABLE_WARNING = '自动恢复点无法解析，原数据仍保留。请打开已保存的工程文件。';
const UNAVAILABLE_WARNING = '无法读取自动恢复存储。请手动保存工程文件。';

/** Reading/restoring must not depend on a later migration write succeeding. */
export function readRecovery(storage: StoragePort): {
  snapshot: RecoverySnapshot | null;
  source: 'current' | 'legacy' | null;
  warning: string | null;
} {
  let unreadable = false;
  let unavailable = false;
  for (const [key, source] of [[AUTOSAVE_KEY, 'current'], [LEGACY_AUTOSAVE_KEY, 'legacy']] as const) {
    let raw: string | null;
    try { raw = storage.getItem(key); }
    catch { unavailable = true; continue; }
    if (!raw) continue;
    try {
      const snapshot = withLatestContext(storage, decode(raw));
      return { snapshot, source, warning: unreadable || unavailable ? FALLBACK_WARNING : null };
    } catch { unreadable = true; }
  }
  return { snapshot: null, source: null, warning: unavailable ? UNAVAILABLE_WARNING : unreadable ? UNREADABLE_WARNING : null };
}

/** 长度加 FNV-1a，只用来认出 localStorage 里是不是还是同一份。 */
function fingerprint(raw: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < raw.length; i += 1) hash = Math.imul(hash ^ raw.charCodeAt(i), 0x01000193);
  return `${raw.length}-${(hash >>> 0).toString(16)}`;
}

/**
 * 启动时在 localStorage 和硬盘副本里取较新的一份。软件意外退出时 localStorage 往往停在一分钟前。
 * 旧版本只写 localStorage 且不带序号：硬盘副本若是接着那一份写的，就用硬盘副本；
 * 否则说明中途又用旧版本写过，用 localStorage。
 */
export function newestRecovery(getStorage: () => StoragePort, disk: { raw: string | null; failed?: boolean }): {
  snapshot: RecoverySnapshot | null;
  warning: string | null;
  /** 已用过的最大序号；接着往后编。 */
  seq: number;
  /** localStorage 里现在是旧版本留下的那份时，它的指纹。 */
  follows?: string;
  /** 硬盘上那一份读不懂：替换之前要先改名留着。 */
  keepDisk: boolean;
} {
  let storage: StoragePort | null = null;
  let local: ReturnType<typeof readRecovery> = { snapshot: null, source: null, warning: UNAVAILABLE_WARNING };
  let follows: string | undefined;
  // Obtaining window.localStorage itself can throw in a restricted context.
  try {
    storage = getStorage();
    local = readRecovery(storage);
    if (local.source === 'current' && local.snapshot!.seq === undefined) follows = fingerprint(storage.getItem(AUTOSAVE_KEY)!);
  } catch { /* 仍可用硬盘副本 */ }
  let saved: RecoverySnapshot | null = null;
  let keepDisk = !!disk.failed;
  if (disk.raw) try { saved = decode(disk.raw); } catch { keepDisk = true; }
  const savedSeq = saved?.seq || 0;
  const localSeq = local.source === 'current' ? local.snapshot!.seq || 0 : -1;
  const next = { seq: Math.max(savedSeq, localSeq, 0), keepDisk, ...(follows ? { follows } : {}) };
  if (saved && (follows ? saved.follows === follows : savedSeq > localSeq)) {
    return { snapshot: storage ? withLatestContext(storage, saved) : saved, warning: local.warning ? FALLBACK_WARNING : null, ...next };
  }
  return { snapshot: local.snapshot, warning: local.warning ?? (keepDisk ? local.snapshot ? FALLBACK_WARNING : UNREADABLE_WARNING : null), ...next };
}

/** localStorage.setItem replaces a value atomically; a failed write must leave
 * the previous recovery point intact. No second full-image copy for normal saves.
 */
export function createRecoveryWriter(getStorage: () => StoragePort, onSerialized: (raw: string) => boolean | void = () => {}) {
  // One result only; do not retain a sequence of image-heavy serialized drafts.
  let validatedRaw: string | null = null;
  /** 返回 localStorage 里是不是已经有了这一份。 */
  return (snapshot: RecoverySnapshot): boolean => {
    // Apply exactly the reader's decision to outgoing snapshots as well. This
    // works on the immutable model without parsing another image-heavy string.
    // Only a successful, validated write may establish the old-raw cache.
    validateSnapshot(snapshot);
    const next = JSON.stringify(snapshot);
    // 同一份内容也交给硬盘副本；localStorage 写不进去时，硬盘那份仍然有效。返回 true 表示这次只写硬盘。
    if (onSerialized(next) === true) return false;
    const storage = getStorage();
    const current = storage.getItem(AUTOSAVE_KEY);
    if (current && current !== validatedRaw) {
      let invalid = false;
      try { decode(current); } catch { invalid = true; }
      if (invalid) {
        const protectedRaw = storage.getItem(UNREADABLE_AUTOSAVE_KEY);
        if (protectedRaw !== null && protectedRaw !== current) throw new Error('Unreadable recovery already protected');
        if (protectedRaw === null) {
          storage.setItem(UNREADABLE_AUTOSAVE_KEY, current);
          if (storage.getItem(UNREADABLE_AUTOSAVE_KEY) !== current) throw new Error('Recovery protection failed');
        }
        // If protection fails (quota/permissions), do NOT replace the original.
      }
    }
    storage.setItem(AUTOSAVE_KEY, next);
    validatedRaw = next;
    return true;
  };
}

export function writeRecovery(storage: StoragePort, snapshot: RecoverySnapshot): void {
  createRecoveryWriter(() => storage)(snapshot);
}

export function recoveryErrorMessage(error: unknown): string {
  const name = error && typeof error === 'object' && 'name' in error ? String(error.name) : '';
  if (error instanceof Error && /（ENOSPC）/.test(error.message)) return '硬盘空间不足，恢复点没有写进去。请先腾出空间，并手动保存工程文件。';
  return name === 'QuotaExceededError'
    ? '自动恢复空间不足，请立即保存或另存为工程文件。'
    : '自动恢复点保存失败，请手动保存或另存为工程文件。';
}
