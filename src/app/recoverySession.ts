import { useStore } from '../store/store';
import type { recoveryDisk } from '../io/native';
import { createRecoveryWriter, recoveryErrorMessage } from './autosaveStorage';
import { subscribeAutosave } from './autosaveSubscription';
import { useRecoveryStatus } from './recoveryStatus';

interface Job { raw: string; at: number; epoch: number; edit: number }

const RETRY_MS = 10_000;
/** 剧本越大写得越稀：平均每秒不超过约 256 KB，最密两秒一次，最疏三十秒一次。 */
const spacing = (raw: string) => Math.min(30_000, Math.max(2_000, raw.length / 256));

/** 把最新的一份恢复点写进硬盘。只留最新的，写完一份再写下一份；失败后隔一会儿自动再试。 */
export function createDiskRecovery(
  write: (raw: string) => Promise<void>,
  report: { saved: (job: Job) => void; failed: (error: unknown) => void },
) {
  let latest: Job | null = null;
  let writing = false;
  let stopped = false;
  let readyAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    if (!stopped && latest && !writing && timer === undefined) timer = setTimeout(send, Math.max(0, readyAt - performance.now()));
  };
  const send = async () => {
    timer = undefined;
    const job = latest!;
    latest = null;
    writing = true;
    const startedAt = performance.now();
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
    push(job: Job) { latest = job; arm(); },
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
 * 当前剧本的恢复点。停笔后先写 localStorage，再由主进程写进硬盘；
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
    // 写盘期间换了剧本，或者又写了新的内容：时间不能算在现在这份头上。
    saved: (job) => { if (job.epoch === useStore.getState().documentEpoch) saved(job.at, job.edit === edit); },
    failed,
  });
  const writeRecovery = createRecoveryWriter(() => window.localStorage, (raw) => {
    diskRecovery?.push({ raw, at: Date.now(), epoch: useStore.getState().documentEpoch, edit });
  });
  const subscription = subscribeAutosave(useStore, (snapshot) => {
    try {
      writeRecovery({ ...snapshot, ...(disk ? { seq: origin.seq += 1, ...(origin.follows ? { follows: origin.follows } : {}) } : {}) });
      if (!disk) saved(Date.now());
      return true;
    } catch (error) {
      // localStorage 写不进去时，关闭前仍会提醒；状态以硬盘那份的结果为准。
      if (!disk) failed(error);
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
  const flush = () => { flushContext(); const written = subscription.flush(); diskRecovery?.hurry(); return written; };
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
