import { useStore } from '../store/store';
import type { recoveryDisk } from '../io/native';
import { createRecoveryWriter, recoveryErrorMessage } from './autosaveStorage';
import { subscribeAutosave } from './autosaveSubscription';
import { useRecoveryStatus } from './recoveryStatus';

interface Job { raw: string; at: number; epoch: number; edit: number }

const RETRY_MS = 10_000;
/** 等了这么久才轮到写，内容已经旧了，先换成此刻的；刚交出来的不必重做一遍。 */
const STALE_MS = 500;
/**
 * 超过这个大小（多半是图片多），平时只写硬盘，关窗口或硬盘写不进去时才写 localStorage。
 * 15 MB 的剧本写一次 localStorage，界面会停零点几秒，打字能感觉到；而 Chromium 要很久才把它落盘，意外退出时本来就用不上。
 */
const LOCAL_LIMIT = 2_000_000;
/** 剧本越大写得越稀，但再大也不超过十秒：意外退出最多丢约十秒的字。 */
const spacing = (raw: string) => Math.min(10_000, Math.max(2_000, raw.length / 256));

/**
 * 把最新的一份恢复点写进硬盘。只留最新的，写完一份再写下一份；失败后隔一会儿自动再试。
 * 等间隔的时候作者往往还在写，所以轮到时先让 refresh 换成此刻的内容；
 * 否则写进去的已经是几秒前的，停笔保存和写盘的两段等待会加在一起。
 */
export function createDiskRecovery(
  write: (raw: string) => Promise<void>,
  report: { saved: (job: Job) => void; failed: (error: unknown) => void },
  refresh: (job: Job) => void = () => {},
) {
  let latest: Job | null = null;
  let writing = false;
  let stopped = false;
  let readyAt = 0;
  let pushedAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    if (!stopped && latest && !writing && timer === undefined) timer = setTimeout(send, Math.max(0, readyAt - performance.now()));
  };
  const send = async () => {
    timer = undefined;
    writing = true; // 先占住：refresh 里的 push 只换内容，不再另外排队。
    const startedAt = performance.now();
    if (startedAt - pushedAt >= STALE_MS) refresh(latest!);
    const job = latest!;
    latest = null;
    try {
      await write(job.raw);
      readyAt = startedAt + spacing(job.raw);
      if (!stopped) report.saved(job);
    } catch (error) {
      latest ??= job;
      readyAt = performance.now() + RETRY_MS;
      if (!stopped) report.failed(error);
    }
    writing = false;
    arm();
  };
  return {
    push(job: Job) { latest = job; pushedAt = performance.now(); arm(); },
    /** 窗口要关了：不等间隔，立刻交出最新的一份。 */
    hurry() {
      if (!latest) return;
      clearTimeout(timer);
      if (!writing) { void send(); return; }
      const job = latest; // 上一份还在写：主进程按先后排队，这一份跟在后面。
      latest = null;
      void write(job.raw).then(() => report.saved(job), () => {});
    },
    stop() { stopped = true; clearTimeout(timer); },
  };
}

/**
 * 当前剧本的恢复点。停笔后写 localStorage，同时由主进程写进硬盘；
 * 状态栏的时间只在硬盘确认写好以后才出现，写的是那份内容的时间。
 */
export function startRecoverySession({ disk, origin, isSaving, flushContext }: {
  disk: ReturnType<typeof recoveryDisk>;
  /** 启动时读到的情况，见 newestRecovery。 */
  origin: { seq: number; keepDisk: boolean; follows?: string };
  isSaving: () => boolean;
  flushContext: () => void;
}) {
  let failureReported = false;
  /** 最近一次的内容做成了快照并交给了硬盘。没做成（工程不合规）就是两处都没有，不能等硬盘的结果。 */
  let handedToDisk = false;
  let diskWorks = true;
  let closing = false;
  let epoch = useStore.getState().documentEpoch;
  let edit = 0;
  const saved = (at: number, latest = true) => {
    failureReported = false;
    useRecoveryStatus.setState({ phase: latest ? 'saved' : 'pending', error: null, lastSuccess: at });
  };
  const failed = (error: unknown) => {
    const message = recoveryErrorMessage(error);
    useRecoveryStatus.setState({ phase: 'error', error: message });
    // One toast per failure episode, not a modal on every keystroke.
    if (!failureReported) useStore.getState().notify(message, 'error');
    failureReported = true;
  };
  const diskRecovery = disk && createDiskRecovery(async (content) => {
    await disk.write({ content, ...(origin.keepDisk ? { keepPrevious: true } : {}) });
    origin.keepDisk = false;
  }, {
    // 写盘期间换了剧本，或者又写了新的内容：时间不能算在现在这份头上；新的内容做不成快照时，失败提示也不能被旧的一份盖掉。
    saved: (job) => {
      diskWorks = true;
      if (job.epoch !== useStore.getState().documentEpoch) return;
      if (handedToDisk) saved(job.at, job.edit === edit); else useRecoveryStatus.setState({ lastSuccess: job.at });
    },
    failed: (error) => {
      diskWorks = false;
      subscription.flush(); // 平时只写硬盘的大剧本，这时马上补上 localStorage。
      failed(error);
    },
  }, (job) => { if (job.edit !== edit) subscription.flush(); });
  const writeRecovery = createRecoveryWriter(() => window.localStorage, (raw) => {
    if (!diskRecovery) return false;
    handedToDisk = true;
    diskRecovery.push({ raw, at: Date.now(), epoch: useStore.getState().documentEpoch, edit });
    return raw.length > LOCAL_LIMIT && diskWorks && !closing;
  });
  const subscription = subscribeAutosave(useStore, (snapshot) => {
    handedToDisk = false;
    try {
      const stored = writeRecovery({ ...snapshot, ...(disk ? { seq: origin.seq += 1, ...(origin.follows ? { follows: origin.follows } : {}) } : {}) });
      if (!disk) saved(Date.now());
      return stored; // localStorage 还没有的，下次 flush（关窗口）会补写。
    } catch (error) {
      // 只是 localStorage 写不进去：关闭前仍会提醒，状态以硬盘那份的结果为准。
      if (!handedToDisk) failed(error);
      return false;
    }
  }, undefined, () => {
    edit += 1;
    const currentEpoch = useStore.getState().documentEpoch;
    if (currentEpoch !== epoch) {
      epoch = currentEpoch;
      useRecoveryStatus.setState({ lastSuccess: null });
    }
    // 连续打字时状态已是「待更新」，不必每个字都通知一次状态栏。
    const phase = useRecoveryStatus.getState().phase;
    if (phase !== 'error' && phase !== 'pending') useRecoveryStatus.setState({ phase: 'pending' });
  });
  const flush = () => {
    flushContext();
    closing = true;
    const written = subscription.flush();
    closing = false;
    diskRecovery?.hurry();
    return written;
  };
  const beforeUnload = (event: BeforeUnloadEvent) => {
    const recovered = flush();
    const state = useStore.getState();
    const uncommittedDraft = !!document.querySelector('[data-project-draft-pending="true"]');
    if (state.dirty || uncommittedDraft || !recovered || isSaving()) {
      event.preventDefault();
      event.returnValue = '';
    }
  };
  window.addEventListener('pagehide', flush);
  window.addEventListener('beforeunload', beforeUnload);
  return () => {
    window.removeEventListener('pagehide', flush);
    window.removeEventListener('beforeunload', beforeUnload);
    subscription();
    diskRecovery?.stop();
  };
}
