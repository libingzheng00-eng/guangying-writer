import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Icon } from './Icon';
import { useStore, type ViewMode } from '../store/store';
import { ELEMENT_META, ELEMENT_ORDER } from '../model/elements';
import type { ElementType } from '../model/types';
import type { useCommands } from '../app/useCommands';
import { runEditHistory } from '../utils/editHistory';
import { safeDisplayColor } from '../utils/displayValues';
import { usePagination } from '../hooks/PaginationProvider';
import { pageLockFromPages, plainPageNumber } from '../model/locks';
import { askChoice } from '../app/choiceDialog';
import { useSlidingHighlight } from '../hooks/useSlidingHighlight';
import { leaveCopyOf } from '../utils/motion';

const VIEWS: { key: ViewMode; label: string }[] = [
  { key: 'write', label: '写作' },
  { key: 'cards', label: '故事板' },
  { key: 'board', label: '自由板' },
  { key: 'character-lines', label: '人物线' },
  { key: 'preview', label: '预览' },
  { key: 'reports', label: '统计' },
  { key: 'bilingual', label: '双语' },
];

export function Toolbar({ commands, onOpenSettings, onOpenTitle, onOpenHome, onOpenReview, modalOpen = false }: { commands: ReturnType<typeof useCommands>; onOpenSettings: () => void; onOpenTitle: () => void; onOpenHome?: () => void; onOpenReview?: () => void; modalOpen?: boolean }) {
  const view = useStore((s) => s.view);
  const setView = useStore((s) => s.setView);
  // 只订阅顶栏真正显示的字段：打字不会让整条顶栏重画。
  const projectName = useStore((s) => s.project.name);
  const revisionMode = useStore((s) => s.project.settings.revisionMode);
  const revisions = useStore((s) => s.project.revisions);
  const documentEpoch = useStore((s) => s.documentEpoch);
  const activeId = useStore((s) => s.activeId);
  const activeRev = useStore((s) => s.activeRev);
  const setRevision = useStore((s) => s.setRevision);
  const toggleOmit = useStore((s) => s.toggleOmit);
  const canUndo = useStore((s) => s.past.length > 0);
  const canRedo = useStore((s) => s.future.length > 0);
  const undo = () => runEditHistory('undo');
  const redo = () => runEditHistory('redo');
  const dirty = useStore((s) => s.dirty);
  const filePath = useStore((s) => s.filePath);
  const writingSelectionMode = useStore((s) => s.writingSelectionMode);
  const writingSelectedIds = useStore((s) => s.writingSelectedIds);
  const setWritingSelectionMode = useStore((s) => s.setWritingSelectionMode);
  const setWritingSelectedIds = useStore((s) => s.setWritingSelectedIds);
  const deleteWritingElements = useStore((s) => s.deleteWritingElements);
  const [menu, setMenu] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const menuPopupRef = useRef<HTMLDivElement>(null);
  const menuFocusEdge = useRef<'first' | 'last'>('first');
  const viewTabs = useRef<HTMLDivElement>(null);
  useSlidingHighlight(viewTabs);
  const menuId = useId();
  const menuOpen = menu === 'file' && !modalOpen;

  const activeType = useStore((s) => (s.activeId ? s.project.elements.find((e) => e.id === s.activeId)?.type : undefined));
  const selecting = view === 'write' && writingSelectionMode;

  const closeMenu = (restoreFocus = false) => {
    setMenu(null);
    if (restoreFocus && !modalOpen) menuTriggerRef.current?.focus({ preventScroll: true });
  };
  const focusMenuEdge = (edge: 'first' | 'last') => {
    const items = menuPopupRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)');
    if (items?.length) items[edge === 'first' ? 0 : items.length - 1].focus({ preventScroll: true });
  };
  const openMenu = (edge: 'first' | 'last' = 'first') => {
    if (modalOpen) return;
    menuFocusEdge.current = edge;
    if (menuOpen) focusMenuEdge(edge);
    else setMenu('file');
  };
  const runMenuAction = (action: () => unknown) => {
    // Establish a stable return target before a native dialog or modal takes focus.
    closeMenu(true);
    action();
  };
  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const composing = event.nativeEvent.isComposing || event.keyCode === 229;
    if (menuOpen && composing) { event.stopPropagation(); return; }
    if (composing || event.altKey || event.ctrlKey || event.metaKey) return;
    // The closed trigger is a button too: Space must activate it rather than
    // start board panning, and Delete/L must never mutate a background card.
    // Keep native button activation and Tab defaults; app shortcuts may bubble.
    event.stopPropagation();
    if (!menuOpen) {
      if (event.target === menuTriggerRef.current && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        event.preventDefault(); event.stopPropagation();
        openMenu(event.key === 'ArrowUp' ? 'last' : 'first');
      }
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation(); closeMenu(true);
    } else if (event.key === 'Tab') {
      // Keep native Tab navigation, starting from the stable trigger rather than
      // the menu item that will be unmounted. This does not trap toolbar focus.
      closeMenu(true);
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault(); event.stopPropagation();
      const items = [...(menuPopupRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') || [])];
      const current = items.indexOf(document.activeElement as HTMLButtonElement);
      const index = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
        : current < 0 ? (event.key === 'ArrowDown' ? 0 : items.length - 1)
        : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items[index]?.focus({ preventScroll: true });
    }
  };

  useLayoutEffect(() => {
    if (!menuOpen) return;
    focusMenuEdge(menuFocusEdge.current);
    return leaveCopyOf(menuPopupRef.current!);
  }, [menuOpen]);
  useEffect(() => {
    if (modalOpen) setMenu(null);
  }, [modalOpen]);
  useEffect(() => {
    // Native commands can switch pages or documents without a pointer/focus event.
    if (!modalOpen && menuPopupRef.current?.contains(document.activeElement)) menuTriggerRef.current?.focus({ preventScroll: true });
    setMenu(null);
  }, [view, documentEpoch]);
  useEffect(() => {
    if (!menuOpen) return;
    const onDoc = (e: Event) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenu(null);
    };
    const onBlur = () => setMenu(null);
    document.addEventListener('mousedown', onDoc, true);
    document.addEventListener('focusin', onDoc, true);
    window.addEventListener('blur', onBlur);
    return () => {
      document.removeEventListener('mousedown', onDoc, true);
      document.removeEventListener('focusin', onDoc, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [menuOpen]);

  const fmt = (cmd: string) => {
    useStore.getState().breakHistoryGroup();
    try {
      document.execCommand('styleWithCSS', false, 'false');
      document.execCommand(cmd);
      const node = document.activeElement;
      if (node instanceof HTMLElement && node.matches('.sc-el--editable') && node.dataset.id) useStore.getState().setText(node.dataset.id, node.innerHTML);
    } catch {
      /* ignore */
    }
    useStore.getState().breakHistoryGroup();
  };

  return (
    <div className="toolbar" data-revisions={revisionMode || undefined} onClickCapture={(event) => {
      if (menuOpen && !menuRef.current?.contains(event.target as Node)) closeMenu();
    }}>
      <div className="toolbar__group toolbar__document">
        <button className="doc-title" onClick={onOpenTitle} title={`${filePath || '尚未保存为文件'} · 点击编辑剧本信息`}>
          {filePath?.split(/[\\/]/).pop() || projectName}
          {dirty ? <i className="dot-dirty" title="有未保存的修改">●</i> : null}
        </button>
      </div>

      <div ref={viewTabs} className="toolbar__group segmented toolbar__views">
        {VIEWS.map((v) => (
          <button key={v.key} className={view === v.key ? 'is-active' : ''} onClick={() => setView(v.key)}>
            {v.label}
          </button>
        ))}
      </div>
      <select className="type-select toolbar__view-select" aria-label="工作视图" value={view} onChange={(e) => setView(e.target.value as ViewMode)}>
        {VIEWS.map((v) => <option key={v.key} value={v.key}>{v.label}</option>)}
      </select>

      {/* 写作红线：多选只替换同宽工具区，不增加顶栏高度、不动正文或 Tab 逻辑。
          完成多选后恢复全部原格式入口，避免展开操作挤压文件菜单及视图按钮。 */}
      <div className="toolbar__group toolbar__context">
      {view === 'character-lines' ? <span className="toolbar__reader-hint">只读人物线 · 定位正文后编辑</span> : view === 'bilingual' ? <span className="toolbar__reader-hint">双语对照 · 原文在写作页改，这里只写译文</span> : selecting ? (
        <div className="toolbar__group writing-select-toolbar writing-select-toolbar--actions" role="group" aria-label="段落多选操作">
          <span className="writing-select-toolbar__count" title={`已选 ${writingSelectedIds.length} 段`} aria-live="polite">已选 {writingSelectedIds.length} 段</span>
          <button title="选择全部正文段落" onClick={() => setWritingSelectedIds(useStore.getState().project.elements.map((el) => el.id))}>全选</button>
          <button disabled={!writingSelectedIds.length} title="删除选中的正文段落" onClick={() => deleteWritingElements(writingSelectedIds)}>删除所选</button>
          <button disabled={!canUndo} title="撤销最近一次修改" onMouseDown={e => e.preventDefault()} onClick={undo}>撤销</button>
        </div>
      ) : <>
        <select
          className="type-select"
          value={activeType || 'action'}
          onChange={(e) => commands.setElementType(e.target.value as ElementType)}
          title="当前元素类型（Tab 键循环切换）"
        >
          {ELEMENT_ORDER.map((t) => (
            <option key={t} value={t}>
              {ELEMENT_META[t].label}
            </option>
          ))}
        </select>
        <button className="icon-btn" title="加粗 ⌘/Ctrl+B" onMouseDown={e => e.preventDefault()} onClick={() => fmt('bold')}>
          <b>B</b>
        </button>
        <button className="icon-btn" title="斜体 ⌘/Ctrl+I" onMouseDown={e => e.preventDefault()} onClick={() => fmt('italic')}>
          <i>I</i>
        </button>
        <button className="icon-btn" title="下划线 ⌘/Ctrl+U" onMouseDown={e => e.preventDefault()} onClick={() => fmt('underline')}>
          <u>U</u>
        </button>
        <span className="toolbar__sep" aria-hidden="true" />
        <button className="icon-btn toolbar__labeled" title="插入新场景 ⌘/Ctrl+Enter" onClick={commands.insertScene}>
          <Icon name="scene" /><span className="toolbar__label">场</span>
        </button>
        <button className="icon-btn" title="双列对白 ⌘/Ctrl+D" aria-label="双列对白" onClick={commands.makeDual}>
          <Icon name="dual" />
        </button>
        <button
          className="icon-btn"
          title="省略该元素"
          aria-label="省略该元素"
          onClick={() => activeType && activeId && toggleOmit(activeId)}
        >
          <Icon name="omit" />
        </button>
      </>}
      </div>

      {/* 只在某个视图出现的两组工具，在别的视图里也留着位置：左边的文件名和视图按钮从不因为切换而移动。 */}
      {revisionMode && view === 'character-lines' ? <div className="toolbar__group toolbar__revisions" aria-hidden="true" /> : null}
      {view !== 'character-lines' && revisionMode ? (
        <div className="toolbar__group toolbar__revisions" title="修订稿颜色（可横向滚动）">
          <span className="rev-label">修订</span>
          {revisions.slice(1).map((r) => (
            <button
              key={r.id}
              className={`rev-chip ${activeRev === r.id ? 'is-active' : ''}`}
              style={{ backgroundColor: safeDisplayColor(r.color) }}
              title={`把新输入的内容标记为 ${r.label} 稿`}
              onClick={() => {
                useStore.setState({ activeRev: activeRev === r.id ? null : r.id });
                setRevision(activeType && activeId ? activeId : '', activeRev === r.id ? null : r.id);
              }}
            >
              {r.label}
            </button>
          ))}
        </div>
      ) : null}

      {view === 'write' ? (
        <div className="toolbar__group writing-select-toolbar writing-select-toolbar--toggle">
          <button
            className={writingSelectionMode ? 'is-active' : ''}
            aria-pressed={writingSelectionMode}
            title="选择多个正文段落后统一删除"
            onClick={() => setWritingSelectionMode(!writingSelectionMode)}
          >
            {writingSelectionMode ? <>完成<span className="toolbar__label">多选</span></> : <><Icon name="select" /><span className="toolbar__label">多选段落</span></>}
          </button>
        </div>
      ) : <div className="toolbar__group toolbar__toggle-space" aria-hidden="true" />}

      <div className="spacer" />

      <div className="toolbar__group toolbar__file-actions">
        {onOpenReview ? <button className="icon-btn toolbar__labeled toolbar__review" disabled={modalOpen} title="改稿工作台：版本、批注、暂存与交稿检查" onMouseDown={event => event.preventDefault()} onClick={onOpenReview}><Icon name="review" /><span className="toolbar__label">改稿</span></button> : null}
        <button className="icon-btn toolbar__labeled" title="查找正文 ⌘/Ctrl+F" onClick={commands.openFind}><Icon name="search" /><span className="toolbar__label">查找</span></button>
        <span className="toolbar__sep" aria-hidden="true" />
        <button className="icon-btn" disabled={!canUndo} title="撤销 ⌘/Ctrl+Z" aria-label="撤销" onMouseDown={e => e.preventDefault()} onClick={undo}>
          <Icon name="undo" />
        </button>
        <button className="icon-btn" disabled={!canRedo} title="重做 ⌘/Ctrl+Shift+Z" aria-label="重做" onMouseDown={e => e.preventDefault()} onClick={redo}>
          <Icon name="redo" />
        </button>
        <span className="toolbar__sep" aria-hidden="true" />
        <button className="btn btn--ghost toolbar__save" onClick={() => commands.save(false)}>
          保存
        </button>
        <div className="menu-wrap" ref={menuRef} onKeyDown={onMenuKeyDown}>
          <button ref={menuTriggerRef} className="btn btn--ghost" aria-haspopup="menu" aria-expanded={menuOpen} aria-controls={menuId}
            disabled={modalOpen} onClick={() => menuOpen ? closeMenu(true) : openMenu()}>
            文件<Icon name="chevron" size={14} />
          </button>
          {menuOpen ? (
            <div className="menu" id={menuId} ref={menuPopupRef} role="menu" aria-label="文件">
              <Item label="新建剧本" onClick={() => runMenuAction(commands.newFile)} />
              <Item label="打开…" onClick={() => runMenuAction(commands.open)} />
              {onOpenHome ? <Item label="启动页 / 最近项目" onClick={() => runMenuAction(onOpenHome)} /> : null}
              <Item label="另存为…" onClick={() => runMenuAction(() => commands.save(true))} />
              <div className="menu__sep" role="separator" />
              <Item label="导入 Word / 文本 / FDX…" onClick={() => runMenuAction(commands.importAny)} />
              <div className="menu__sep" role="separator" />
              <Item label="导出创作版 PDF（原位卡片）…" onClick={() => runMenuAction(() => commands.exportPdf('creative'))} />
              <Item label="导出 A4 纯文本 PDF…" onClick={() => runMenuAction(() => commands.exportPdf('print'))} />
              <Item label="导出 Final Draft (FDX)…" onClick={() => runMenuAction(() => commands.exportAs('fdx'))} />
              <Item label="导出纯文本…" onClick={() => runMenuAction(() => commands.exportAs('txt'))} />
              <Item label="导出 Markdown…" onClick={() => runMenuAction(() => commands.exportAs('md'))} />
              <Item label="导出网页 HTML…" onClick={() => runMenuAction(() => commands.exportAs('html'))} />
              <div className="menu__sep" role="separator" />
              <Item label="标题页…" onClick={() => runMenuAction(onOpenTitle)} />
              <div className="menu__sep" role="separator" />
              <ShootingScriptLockItems run={runMenuAction} />
            </div>
          ) : null}
        </div>
        <button className="btn btn--ghost toolbar__labeled" title="设置" onClick={onOpenSettings}>
          <Icon name="settings" /><span className="toolbar__label">设置</span>
        </button>
      </div>
    </div>
  );
}

/**
 * 拍摄稿锁定菜单项。单独成组件：只有菜单打开时才订阅分页结果，工具栏不随每次重新分页重绘。
 * 锁定一步完成（可撤销）；解除会让编号重新连续排，先问一句。
 */
function ShootingScriptLockItems({ run }: { run: (action: () => unknown) => void }) {
  const sceneLocked = useStore((s) => !!s.project.sceneLock);
  const pageLocked = useStore((s) => !!s.project.pageLock);
  const { pages } = usePagination();
  const toggleSceneLock = async () => {
    const state = useStore.getState();
    if (!state.project.sceneLock) {
      if (!state.project.settings.autoNumberScenes) { state.notify('请先在设置里打开「自动场号」，再锁定场号。', 'error'); return; }
      state.lockSceneNumbers();
      state.notify('已锁定场号：之后新插入的场会编成 5A、5B，删掉的场号不再补位。', 'ok');
      return;
    }
    const choice = await askChoice({ title: '解除场号锁定', message: '解除后所有场次会重新按 1、2、3 连续编号，5A、5B 这类编号会消失。',
      options: [{ value: 'unlock', label: '解除并重新编号', tone: 'danger' }, { value: 'cancel', label: '保持锁定' }], cancelValue: 'cancel' });
    if (choice === 'unlock') useStore.getState().unlockSceneNumbers();
  };
  const togglePageLock = async () => {
    const state = useStore.getState();
    if (!state.project.pageLock) {
      // 页码以 A4 打印排版为准；写作页用其他纸张时分页不同，请先到「预览」里锁定。
      if (state.view !== 'preview' && state.project.settings.paper !== 'A4') {
        state.notify('页码按 A4 打印排版锁定：请先切到「预览」，再锁定页码。', 'error');
        return;
      }
      const separateTitle = state.project.titlePage.show && state.project.settings.titlePageBreak;
      const locked = pageLockFromPages(pages, (index) => plainPageNumber(index, separateTitle, state.project.settings.startPageAt));
      if (!locked.length) { state.notify('排版还没完成，请稍后再锁定页码。', 'error'); return; }
      state.lockPages(locked);
      state.notify(`已锁定 ${locked.length} 页的页码：之后加长的内容会编成 12A、12B 页，删短的页保留原页码。`, 'ok');
      return;
    }
    const choice = await askChoice({ title: '解除页码锁定', message: '解除后会重新连续分页，12A、12B 这类页码会消失。',
      options: [{ value: 'unlock', label: '解除并重新分页', tone: 'danger' }, { value: 'cancel', label: '保持锁定' }], cancelValue: 'cancel' });
    if (choice === 'unlock') useStore.getState().unlockPages();
  };
  return <>
    <Item label={sceneLocked ? '解除场号锁定…' : '锁定场号（拍摄稿）'} onClick={() => run(toggleSceneLock)} />
    <Item label={pageLocked ? '解除页码锁定…' : '锁定页码（拍摄稿）'} onClick={() => run(togglePageLock)} />
  </>;
}

function Item({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button className="menu__item" role="menuitem" tabIndex={-1} onClick={onClick}>
      {label}
    </button>
  );
}
