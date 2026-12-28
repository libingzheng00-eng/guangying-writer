import { useCallback, useRef, useState } from 'react';
import { useStore } from '../store/store';
import { bridge } from '../io/native';
import { parseProject, projectFileNotice, serializeProject } from '../io/zhsp';
import { toFdx } from '../io/fdx';
import { draftName, isDraftFile, keepOwnNumbers, projectFromDraft, readDraftFile } from '../io/draftFile';
import { toHtml, toMarkdown, toPlainText } from '../io/textscript';
import { newElement, sceneHeadings } from '../model/project';
import { isBlank } from '../utils/text';
import type { ElementType } from '../model/types';
import { buildCreativePdf } from '../io/creativePdf';
import { buildPrintPdf } from '../io/printPdf';
import { createRest } from '../utils/rest';
import { loadStoredWritingContext } from './writingContext';
import { askChoice } from './choiceDialog';

/** 等待图片解码完成，避免 printToPDF 在图片卡尚未绘制时抢先输出。 */
async function waitForPrintableAssets() {
  const images = Array.from(document.images);
  await Promise.all(images.map(async (image) => {
    if (!image.complete) {
      await new Promise<void>((resolve) => {
        image.addEventListener('load', () => resolve(), { once: true });
        image.addEventListener('error', () => resolve(), { once: true });
      });
    }
    try { await image.decode(); } catch { /* 损坏图片仍保留原位卡片的标题和备注 */ }
  }));
}

export function useCommands(options: { onActivate?: () => void; beforeReplace?: () => void } = {}) {
  const store = useStore;
  const activate = useRef(options.onActivate);
  activate.current = options.onActivate;
  const beforeReplace = useRef(options.beforeReplace);
  beforeReplace.current = options.beforeReplace;
  const saving = useRef(false);
  const isSaving = useCallback(() => saving.current, []);
  const openingRequest = useRef(0);
  const opening = useRef(false);
  const pdfRequest = useRef(0);
  const exporting = useRef(false);
  const [isOpening, setIsOpening] = useState(false);
  const [isExporting, setIsExporting] = useState(false);

  const save = useCallback(
    async (asNew = false) => {
      const { project, documentEpoch, filePath, markSaved, notify } = store.getState();
      if (saving.current) {
        notify('保存正在进行，请等待完成');
        return false;
      }
      saving.current = true;
      try {
        const content = serializeProject(project);
        const name = `${project.name}.zhsp`;
        const target = asNew
          ? await bridge.saveProjectAs({ content, name: project.name, ext: 'zhsp' })
          : await bridge.saveProject({ content, path: filePath, name });
        if (target) {
          const belongsToCurrent = markSaved(target, { project, documentEpoch });
          const message = !belongsToCurrent ? `已保存先前剧本：${target}`
            : store.getState().dirty ? `已保存先前版本：${target}；当前修改尚未保存`
            : `已保存：${target}`;
          notify(message, 'ok');
        }
        return target;
      } catch (err) {
        notify(`保存失败：${(err as Error).message}`, 'error');
        return null;
      } finally {
        saving.current = false;
      }
    },
    [store],
  );

  const openFile = useCallback(async (source: 'dialog' | 'recent' | 'relocate' | 'finder', id?: string, options?: { allowPrompt?: boolean }) => {
    const { loadProject, notify } = store.getState();
    if (opening.current) return false;
    opening.current = true;
    setIsOpening(true);
    const epochAtOpen = store.getState().documentEpoch;
    const request = ++openingRequest.current;
    try {
      const res = await (source === 'dialog' ? bridge.openProject()
        : source === 'finder' ? bridge.openFromFinder()
        : source === 'recent' ? bridge.openRecent(id!, options) : bridge.relocateRecent(id!));
      if (!res) return false;
      if (request !== openingRequest.current) return false;
      if (store.getState().documentEpoch !== epochAtOpen) {
        notify('打开期间已切换剧本，请重新选择要打开的文件。', 'error');
        return false;
      }
      // Parse before asking to discard anything. Invalid files cannot replace a
      // document, recovery draft or the last successfully opened recent entry.
      let project;
      let filePath: string | null = null;
      let summary = '';
      if (isDraftFile(res)) {
        const draft = readDraftFile(res);
        project = projectFromDraft(draftName(res.path), draft);
        summary = draft.summary;
      } else {
        project = parseProject(res.content);
        filePath = res.path;
        const notice = projectFileNotice(res.content, project);
        if (notice.newerFormat || notice.preservedFields.length) {
          const choice = await askChoice({
            title: '这个工程来自更新的版本',
            message: '它由较新版本的光影写手保存，含有本版不认识的内容。\n可以照常打开和编辑；这些内容会原样保留，保存时一并写回，但在本版中看不到、也不会导出。',
            warning: '建议先保留一份原文件副本，或改用新版编辑。',
            options: [{ value: 'open', label: '打开并保留新版内容', tone: 'primary' }, { value: 'cancel', label: '不打开' }],
            cancelValue: 'cancel',
          });
          if (choice !== 'open' || store.getState().documentEpoch !== epochAtOpen) return false;
        }
      }
      const hasDraft = !!document.querySelector('[data-project-draft-pending="true"]');
      if ((store.getState().dirty || hasDraft) && !window.confirm('当前剧本有未保存的修改或未确认的文字，打开其他剧本将放弃这些内容。确定继续吗？')) return false;
      beforeReplace.current?.();
      const relocatedContext = filePath && res.previousPath
        ? loadStoredWritingContext(project.id, filePath) || loadStoredWritingContext(project.id, res.previousPath) : undefined;
      loadProject(project, filePath, relocatedContext || undefined);
      if (!filePath) store.setState({ dirty: true });
      activate.current?.();
      notify(summary ? `已打开剧本：${summary}` : '已打开剧本', 'ok');
      if (res.openToken) {
        try {
          if (!await bridge.commitOpen(res.openToken, project.name)) notify('剧本已打开，但最近项目记录未能更新。', 'error');
        } catch { notify('剧本已打开，但最近项目记录未能更新。', 'error'); }
      }
      return true;
    } catch (err) {
      notify(`打开失败：${(err as Error).message}`, 'error');
      return false;
    } finally {
      opening.current = false;
      setIsOpening(false);
    }
  }, [store]);
  const open = useCallback(() => openFile('dialog'), [openFile]);
  const openRecent = useCallback((id: string, options?: { allowPrompt?: boolean }) => openFile('recent', id, options), [openFile]);
  const relocateRecent = useCallback((id: string) => openFile('relocate', id), [openFile]);
  const openFromFinder = useCallback(() => openFile('finder'), [openFile]);

  const importAny = useCallback(async () => {
    const { loadProject, notify, mutate, documentEpoch } = store.getState();
    if (opening.current) return false;
    opening.current = true;
    setIsOpening(true);
    try {
      const res = await bridge.openProject();
      if (!res) return false;
      if (store.getState().documentEpoch !== documentEpoch) {
        notify('导入期间已切换剧本，请重新选择要导入的文件。', 'error');
        return false;
      }
      if (res.openToken) {
        notify('这是光影写手的工程文件，请从「文件 → 打开…」打开。', 'error');
        return false;
      }
      const draft = readDraftFile(res);
      const { elements } = draft;
      if (!elements.length) {
        notify('没有识别到内容', 'error');
        return false;
      }
      const current = store.getState();
      const hasDraft = !!document.querySelector('[data-project-draft-pending="true"]');
      const choice = await askChoice({
        title: '导入 Word / 文本 / FDX',
        message: `${draft.summary || `识别到 ${elements.length} 个元素`}。要怎样放进当前剧本？`,
        warning: current.dirty || hasDraft ? '当前剧本有未保存的修改。选择「替换整个剧本」会放弃这些修改。' : undefined,
        options: [
          { value: 'append', label: '追加到剧本末尾', tone: 'primary' },
          { value: 'replace', label: '替换整个剧本', tone: 'danger' },
          { value: 'cancel', label: '不导入' },
        ],
        cancelValue: 'cancel',
      });
      // The document may have changed while the dialog was open.
      if (choice === 'cancel' || store.getState().documentEpoch !== documentEpoch) return false;
      if (choice === 'append') {
        mutate((p) => {
          keepOwnNumbers(p, draft);
          // 当前剧本还没动笔时，不留下前面那个空场次，免得导入的第一场变成第 2 场。
          if (!p.sceneMeta.length && p.elements.every((element) => isBlank(element.text))) p.elements = [];
          p.elements.push(...elements);
          p.sceneMeta.push(...draft.sceneMeta);
        });
      } else {
        beforeReplace.current?.();
        loadProject(projectFromDraft(store.getState().project.name, draft), null);
        store.setState({ dirty: true });
      }
      activate.current?.();
      notify('导入完成', 'ok');
      return true;
    } catch (err) {
      notify(`导入失败：${(err as Error).message}`, 'error');
      return false;
    } finally {
      opening.current = false;
      setIsOpening(false);
    }
  }, [store]);

  const exportPdf = useCallback(async (mode: 'creative' | 'print' = 'creative') => {
    const { project, documentEpoch, version, setView, notify, view, pdfExportMode, setPdfExportMode } = store.getState();
    if (pdfExportMode || exporting.current) return;
    exporting.current = true;
    setIsExporting(true);
    const request = ++pdfRequest.current;
    const exportView = mode === 'creative' ? 'write' : 'preview';
    const scrollTop = document.querySelector('.editor')?.scrollTop || 0;
    setPdfExportMode(mode);
    setView(exportView);
    let invalidated = false;
    let interruptWait!: () => void;
    const interrupted = new Promise<void>(resolve => { interruptWait = resolve; });
    const sameScript = () => {
      const state = store.getState();
      return state.documentEpoch === documentEpoch && state.project === project && state.version === version;
    };
    const isCurrent = () => {
      const state = store.getState();
      return request === pdfRequest.current && sameScript() && state.view === exportView && state.pdfExportMode === mode;
    };
    const unsubscribe = store.subscribe(() => {
      if (!isCurrent()) { invalidated = true; interruptWait(); }
    });
    const assertCurrent = () => {
      if (invalidated || !isCurrent()) throw new Error('剧本、内容或视图已改变，请重新导出。');
    };
    // A document/view change also releases a font/image wait that belongs to a
    // detached old view. The losing promise cannot later continue this export.
    const waitFor = async (promise: PromiseLike<unknown> | undefined) => {
      await Promise.race([Promise.resolve(promise), interrupted]);
      assertCurrent();
    };
    let exportViewLeft = false;
    const leaveExportView = () => {
      if (exportViewLeft) return;
      exportViewLeft = true;
      unsubscribe();
      if (request !== pdfRequest.current) return;
      const restoreView = !invalidated && isCurrent();
      // Keep context persistence suppressed while undoing our temporary view.
      // A later document or an explicit user view choice owns its own position.
      if (restoreView) setView(view);
      if (store.getState().pdfExportMode === mode) setPdfExportMode(null);
      if (!restoreView && store.getState().documentEpoch === documentEpoch) {
        setView(store.getState().view);
      }
      if (restoreView && view === 'write' && exportView !== 'write') {
        const focus = store.getState().focus;
        // 写作页在后台准备好才换上来，等它出现再放回原来的滚动位置。
        const restoreScroll = (attempts: number) => requestAnimationFrame(() => {
          const current = store.getState();
          if (request !== pdfRequest.current || current.documentEpoch !== documentEpoch ||
              current.view !== 'write' || current.pdfExportMode || current.focus !== focus) return;
          const editor = document.querySelector('.editor');
          if (editor) editor.scrollTop = scrollTop;
          else if (attempts > 1) restoreScroll(attempts - 1);
        });
        restoreScroll(120);
      }
    };
    try {
      const selector = mode === 'creative' ? '.editor__scroll[data-ready="true"]' : '.preview[data-ready="true"]';
      const paginationKey = `${version}:${mode === 'creative' ? project.settings.paper : 'A4'}`;
      let ready: HTMLElement | null = null;
      for (let i = 0; i < 160; i++) {
        assertCurrent();
        ready = document.querySelector<HTMLElement>(selector);
        if (ready?.dataset.paginationKey === paginationKey) break;
        ready = null;
        await waitFor(new Promise(r => setTimeout(r, 50)));
      }
      if (!ready) throw new Error('排版尚未就绪，请稍后重试。');
      const canvas = ready;
      await waitFor(document.fonts?.ready);
      await waitFor(waitForPrintableAssets());
      // 刚放大、刚收起进度栏就导出时，稿纸还在半路滑动：先让它一步到位，不把途中的大小和位置抄进文件。
      canvas.getAnimations?.({ subtree: true }).forEach((motion) => motion.finish());
      const assertSameLayout = () => {
        if (document.querySelector(selector) !== canvas || canvas.dataset.paginationKey !== paginationKey) {
          throw new Error('排版已经改变，请重新导出。');
        }
      };
      assertSameLayout();
      // Both modes hand native code a frozen display snapshot before any Save
      // dialog opens. A4 must never print the later live main-window document.
      // 长剧本分段抄写，界面不用停着等；每次接着抄之前都核对稿子、外观和窗口大小没变，前后不会拼成两种样子。
      const appearance = () => {
        const { appTheme, fontColor, shownTranslation } = store.getState();
        return [appTheme, fontColor, shownTranslation, canvas.offsetWidth, canvas.offsetHeight].join();
      };
      const frozen = appearance();
      const rest = createRest(() => {
        assertCurrent();
        assertSameLayout();
        if (appearance() !== frozen) throw new Error('窗口或外观已经改变，请重新导出。');
      });
      const opts = await (mode === 'creative' ? buildCreativePdf(canvas, rest) : buildPrintPdf(canvas, rest));
      assertCurrent();
      // 版面已经冻结，后面不再看界面：先回到作者原来的页面，选位置、生成文件时可以接着写。
      leaveExportView();
      const file = await bridge.exportPdf({ ...opts, name: `${project.name}-${mode === 'creative' ? '创作版' : 'A4纯文本'}.pdf` });
      if (file) {
        notify(`已导出${sameScript() ? '' : '先前版本'} PDF：${file}`, 'ok');
        bridge.showInFolder(file);
      }
    } catch (err) {
      notify(`导出失败：${(err as Error).message}`, 'error');
    } finally {
      leaveExportView();
      exporting.current = false;
      setIsExporting(false);
    }
  }, [store]);

  const exportAs = useCallback(
    async (kind: 'fdx' | 'txt' | 'md' | 'html') => {
      const { project, notify } = store.getState();
      const map = {
        fdx: toFdx,
        txt: toPlainText,
        md: toMarkdown,
        html: toHtml,
      } as const;
      try {
        const content = map[kind](project);
        const file = await bridge.saveProjectAs({ content, name: project.name, ext: kind });
        if (file) notify(`已导出：${file}`, 'ok');
      } catch (err) {
        notify(`导出失败：${(err as Error).message}`, 'error');
      }
    },
    [store],
  );

  const newFile = useCallback(() => {
    const { dirty, notify } = store.getState();
    if (opening.current) return false;
    const hasDraft = !!document.querySelector('[data-project-draft-pending="true"]');
    if ((dirty || hasDraft) && !window.confirm('当前剧本有未保存的修改或未确认的文字，确定新建吗？')) return false;
    openingRequest.current++;
    beforeReplace.current?.();
    store.getState().newProject();
    activate.current?.();
    // 新稿直接可写：光标放进第一行，不用再点一下，立刻打的字也不会丢。
    const first = store.getState().project.elements[0];
    if (first) store.getState().requestFocus(first.id, 'start');
    notify('已新建剧本');
    return true;
  }, [store]);

  const setElementType = useCallback(
    (type: ElementType) => {
      if (store.getState().view === 'character-lines' || store.getState().view === 'bilingual') { store.getState().notify('请先回到写作页，再编辑段落。'); return; }
      const { activeId, setType, requestFocus, project } = store.getState();
      if (!activeId) return;
      setType(activeId, type);
      const el = project.elements.find((e) => e.id === activeId);
      if (el) requestFocus(activeId, 'end');
    },
    [store],
  );

  const insertScene = useCallback(() => {
    if (store.getState().view === 'character-lines' || store.getState().view === 'bilingual') { store.getState().notify('请先回到写作页，再编辑段落。'); return; }
    const { activeId, project, insertSceneAfter } = store.getState();
    if (!activeId) return;
    const idx = project.elements.findIndex((e) => e.id === activeId);
    if (idx < 0) return;
    let end = idx + 1;
    while (end < project.elements.length && project.elements[end].type !== 'scene_heading') end += 1;
    insertSceneAfter(project.elements[end - 1].id);
  }, [store]);

  const makeDual = useCallback(() => {
    if (store.getState().view === 'character-lines' || store.getState().view === 'bilingual') { store.getState().notify('请先回到写作页，再编辑段落。'); return; }
    const { activeId, project, mutate, requestFocus } = store.getState();
    if (!activeId) return;
    const idx = project.elements.findIndex((e) => e.id === activeId);
    if (idx < 0) return;
    // 找到当前所在的对白组（人物 → 提示 → 对白）
    let start = idx;
    while (start > 0 && ['character', 'parenthetical', 'dialogue'].includes(project.elements[start - 1].type)) start -= 1;
    let end = idx;
    while (end + 1 < project.elements.length && ['parenthetical', 'dialogue'].includes(project.elements[end + 1].type)) end += 1;
    const group = `dg-${Date.now().toString(36)}`;
    const rightIds: string[] = [];
    mutate((p) => {
      for (let i = start; i <= end; i += 1) {
        p.elements[i].dual = 'left';
        p.elements[i].dualGroup = group;
      }
      const insertAt = end + 1;
      const c = newElement('character', '');
      const d = newElement('dialogue', '');
      c.dual = 'right';
      c.dualGroup = group;
      d.dual = 'right';
      d.dualGroup = group;
      p.elements.splice(insertAt, 0, c, d);
      rightIds.push(c.id);
    });
    if (rightIds[0]) requestFocus(rightIds[0], 'end');
  }, [store]);

  const openFind = useCallback(() => {
    if (store.getState().pdfExportMode) return;
    if (store.getState().view === 'character-lines') {
      window.dispatchEvent(new Event('guangying:character-lines-find'));
      return;
    }
    store.getState().setView('write');
    window.dispatchEvent(new Event('guangying:find'));
  }, [store]);

  return { save, isSaving, isOpening, isExporting, open, openRecent, relocateRecent, openFromFinder, importAny, exportPdf, exportAs, newFile, setElementType, insertScene, makeDual, openFind, sceneHeadings };
}
