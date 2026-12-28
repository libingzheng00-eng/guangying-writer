import React, { memo, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { RichNoteField } from './RichNoteField';
import { useStore, type SidebarMode } from '../store/store';
import { reorderOutlineScene } from '../model/outline';
import { CARD_COLORS, ELEMENT_META, ELEMENT_ORDER } from '../model/elements';
import { usePagination } from '../hooks/PaginationProvider';
import type { ElementType, Scene } from '../model/types';
import { safeDisplayColor } from '../utils/displayValues';
import { SceneReviewFields } from './SceneReviewFields';
import { useSceneList } from '../hooks/useSceneList';
import { useStableActions } from '../hooks/useStableActions';
import { useReorderMotion } from '../hooks/useReorderMotion';
import type { GlideGroup } from '../utils/glide';
import { useSlidingHighlight } from '../hooks/useSlidingHighlight';
import { motionAllowed, revealIn } from '../utils/motion';

const TABS: { key: SidebarMode; label: string }[] = [
  { key: 'navigator', label: '导航' },
  { key: 'outline', label: '大纲' },
  { key: 'inspector', label: '属性' },
];

/** 侧栏收放用的时间，与 app.css 里 .sidebar 的 width 过渡相同。 */
const SIDEBAR_MOVE_MS = 220;

export function Sidebar() {
  const sidebar = useStore((s) => s.sidebar);
  // 页签先亮，几百条的列表在后台排好再换上来。
  const shown = useDeferredValue(sidebar);
  const open = useStore((s) => s.sidebarOpen);
  const setSidebar = useStore((s) => s.setSidebar);
  const toggleSidebar = useStore((s) => s.toggleSidebar);
  const tabs = useRef<HTMLDivElement>(null);
  useSlidingHighlight(tabs);
  // 收起时内容跟着边缘一起滑走，滑完再拿掉；不会先空掉、再收一块空板。
  const [present, setPresent] = useState(open);
  if (open && !present) setPresent(true);
  useEffect(() => {
    if (open) return;
    const timer = motionAllowed() ? setTimeout(() => setPresent(false), SIDEBAR_MOVE_MS) : undefined;
    if (timer === undefined) setPresent(false);
    return () => clearTimeout(timer);
  }, [open]);
  return (
    <aside className={`sidebar${open ? '' : ' is-collapsed'}`} aria-label={open ? '导航侧栏' : '已收起的侧栏'}>
      {open ? (
        <button key="collapse" className="sidebar__collapse" title="收起侧栏" aria-label="收起侧栏" onClick={toggleSidebar}>
          <span aria-hidden>‹</span>
        </button>
      ) : (
        <button key="reveal" className="sidebar__reveal" title="展开侧栏" aria-label="展开侧栏" onClick={toggleSidebar}>
          <span aria-hidden>›</span>
        </button>
      )}
      {open || present ? (
        <div className="sidebar__clip" aria-hidden={!open || undefined}>
          <div className="sidebar__content">
            <div className="sidebar__tabs" ref={tabs}>
              {TABS.map((t) => (
                <button
                  key={t.key}
                  className={`sidebar__tab ${sidebar === t.key ? 'is-active' : ''}`}
                  onClick={() => setSidebar(t.key)}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <div className="sidebar__body">
              {shown === 'navigator' ? <NavigatorPanel /> : null}
              {shown === 'outline' ? <OutlinePanel /> : null}
              {shown === 'inspector' ? <InspectorPanel /> : null}
            </div>
          </div>
        </div>
      ) : null}
    </aside>
  );
}

const NAV_ITEMS: GlideGroup = { selector: '[data-nav-scene]', keyOf: (node) => node.dataset.navScene };
const OUTLINE_ITEMS: GlideGroup = { selector: '[data-outline-scene]', keyOf: (node) => node.dataset.outlineScene };

function NavigatorPanel() {
  // 场景导航只读：打字时先沿用上一版列表，空闲时再更新，不占用输入的那一帧。
  // 光标跟着正文一起延后：否则按回车的那一帧，新段还不在上一版正文里，当前场的标记会闪掉一下。
  const project = useDeferredValue(useStore((s) => s.project));
  const activeId = useDeferredValue(useStore((s) => s.activeId));
  const scenes = useSceneList(project);
  const { pageOf } = usePagination();
  const [filter, setFilter] = React.useState('');
  const listRef = useRef<HTMLDivElement>(null);
  useReorderMotion(listRef, NAV_ITEMS, project);

  // 光标所在的那一场。写到下一场时，导航里的标记跟过去；它在列表外面就滚到看得见的地方。
  const currentScene = useMemo(() => {
    for (let index = project.elements.findIndex((el) => el.id === activeId); index >= 0; index--) {
      if (project.elements[index].type === 'scene_heading') return project.elements[index].id;
    }
    return null;
  }, [project.elements, activeId]);
  useEffect(() => {
    const list = listRef.current;
    const row = list?.querySelector('.nav-item.is-current');
    if (list && row) revealIn(list, row);
  }, [currentScene]);

  const list = scenes.filter((s) => !filter || s.heading.includes(filter) || s.title.includes(filter));
  const actTitle = new Map(project.acts.map((act) => [act.id, act.title]));
  return (
    <div className="panel">
      <input data-native-edit-history className="panel__search" placeholder="搜索场景…" value={filter} onChange={(e) => setFilter(e.target.value)} />
      <div className="panel__list" ref={listRef}>
        {list.map((s) => (
          <NavItem
            key={s.id}
            scene={s}
            page={pageOf[s.elementId]}
            act={(s.actId && actTitle.get(s.actId)) || '未归幕'}
            current={s.elementId === currentScene}
            previousId={scenes[s.index - 1]?.elementId}
            nextId={scenes[s.index + 1]?.elementId}
          />
        ))}
        {!list.length ? <div className="panel__empty">没有匹配的场景</div> : null}
      </div>
      <div className="panel__foot">
        {project.acts.map((a) => (
          <div key={a.id} className="panel__act">
            <span className="dot" style={{ backgroundColor: safeDisplayColor(a.color) }} />
            {a.title}
            <span className="panel__count">{scenes.filter((s) => s.actId === a.id).length} 场</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** 导航里的一场。只在自己的场名、页码、幕或标记变化时重画。 */
const NavItem = memo(function NavItem({ scene, page, act, current, previousId, nextId }: {
  scene: Scene; page: number | undefined; act: string; current: boolean; previousId?: string; nextId?: string;
}) {
  const { requestFocus, setView, moveReviewScene, toggleOmit } = useStore.getState();
  const id = scene.elementId;
  return (
    <div className={`nav-item${scene.omit ? ' is-omit' : ''}${current ? ' is-current' : ''}`} data-nav-scene={id}>
      <button
        className="nav-item__main"
        aria-current={current || undefined}
        onClick={() => {
          requestFocus(id, 'start', 'start');
          setView('write');
        }}
      >
        <span className="nav-item__no" style={{ backgroundColor: safeDisplayColor(scene.color) }}>
          {scene.number}
        </span>
        <span className="nav-item__text">
          <span className="nav-item__heading">{scene.title || scene.heading || '（未命名场景）'}</span>
          <span className="nav-item__sub">
            第 {page !== undefined ? page + 1 : '?'} 页 · {act}
          </span>
        </span>
      </button>
      <div className="nav-item__ops">
        <button title="上移" disabled={!previousId} onClick={() => { if (previousId) moveReviewScene(id, previousId, 'before'); }}>
          ↑
        </button>
        <button title="下移" disabled={!nextId} onClick={() => { if (nextId) moveReviewScene(id, nextId, 'after'); }}>
          ↓
        </button>
        <button title="省略" onClick={() => toggleOmit(id)}>
          {scene.omit ? '○' : '⊘'}
        </button>
      </div>
    </div>
  );
});

const OUTLINE_DRAG_TYPE = 'application/x-guangying-outline-scene';

function OutlinePanel() {
  const project = useStore((s) => s.project);
  const scenes = useSceneList(project);
  const updateSceneMeta = useStore((s) => s.updateSceneMeta);
  const requestFocus = useStore((s) => s.requestFocus);
  const setView = useStore((s) => s.setView);
  const drag = React.useRef<{ elementId: string; projectId: string } | null>(null);
  const [draggingId, setDraggingId] = React.useState<string | null>(null);
  const [over, setOver] = React.useState<{ elementId: string; edge: 'before' | 'after' } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const settleDropped = useReorderMotion(listRef, OUTLINE_ITEMS, project);
  const clearDrag = () => { drag.current = null; setDraggingId(null); setOver(null); };
  const validDrag = (event: React.DragEvent) => drag.current?.projectId === useStore.getState().project.id
    && Array.from(event.dataTransfer.types).includes(OUTLINE_DRAG_TYPE);
  const move = (sourceId: string, targetId: string, edge: 'before' | 'after') => {
    const state = useStore.getState();
    // 整场排序只提交一次；原位/相邻原位落下不调用 mutate，也不清空重做记录。
    if (!reorderOutlineScene(state.project.elements, sourceId, targetId, edge)) return;
    state.mutate((project) => {
      const elements = reorderOutlineScene(project.elements, sourceId, targetId, edge);
      if (elements) project.elements = elements;
    });
  };
  const actions = useStableActions<OutlineActions>({
    dragStart: (event, sceneId) => {
      drag.current = { elementId: sceneId, projectId: useStore.getState().project.id };
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData(OUTLINE_DRAG_TYPE, sceneId);
      const card = event.currentTarget.closest('.outline-item');
      if (card && event.dataTransfer.setDragImage) event.dataTransfer.setDragImage(card, 16, 14);
      setDraggingId(sceneId);
    },
    dragEnd: clearDrag,
    dragOver: (event, sceneId) => {
      if (!validDrag(event)) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = 'move';
      const edge = outlineEdgeAt(event);
      setOver((previous) => previous?.elementId === sceneId && previous.edge === edge ? previous : { elementId: sceneId, edge });
    },
    dragLeave: (sceneId) => setOver((previous) => previous?.elementId === sceneId ? null : previous),
    drop: (event, sceneId) => {
      if (!validDrag(event)) return;
      event.preventDefault();
      event.stopPropagation();
      const sourceId = drag.current!.elementId;
      const edge = outlineEdgeAt(event);
      clearDrag();
      settleDropped([sourceId]);
      move(sourceId, sceneId, edge);
    },
    jump: (sceneId) => {
      requestFocus(sceneId, 'start', 'start');
      setView('write');
    },
    step: (sceneId, direction) => {
      const neighbor = scenes[scenes.findIndex((scene) => scene.elementId === sceneId) + direction];
      if (neighbor) move(sceneId, neighbor.elementId, direction < 0 ? 'before' : 'after');
    },
    changeTitle: (sceneId, title) => updateSceneMeta(sceneId, { title }),
    changeSynopsis: (sceneId, synopsis) => updateSceneMeta(sceneId, { synopsis }),
  });
  return (
    <div className="panel">
      <div className="panel__hint">拖动场号到卡片上/下半部排序；双击场号定位正文</div>
      <div className="panel__list" ref={listRef}>
        {scenes.map((s) => (
          <OutlineItem key={s.id} scene={s} dragging={draggingId === s.elementId} drop={over?.elementId === s.elementId ? over.edge : null} actions={actions} />
        ))}
        {!scenes.length ? <div className="panel__empty">还没有场次</div> : null}
      </div>
    </div>
  );
}

const outlineEdgeAt = (event: React.DragEvent<HTMLDivElement>) => {
  const bounds = event.currentTarget.getBoundingClientRect();
  return event.clientY < bounds.top + bounds.height / 2 ? 'before' as const : 'after' as const;
};

interface OutlineActions extends Record<string, (...args: never[]) => unknown> {
  dragStart: (event: React.DragEvent<HTMLButtonElement>, sceneId: string) => void;
  dragEnd: () => void;
  dragOver: (event: React.DragEvent<HTMLDivElement>, sceneId: string) => void;
  dragLeave: (sceneId: string) => void;
  drop: (event: React.DragEvent<HTMLDivElement>, sceneId: string) => void;
  jump: (sceneId: string) => void;
  step: (sceneId: string, direction: -1 | 1) => void;
  changeTitle: (sceneId: string, title: string) => void;
  changeSynopsis: (sceneId: string, synopsis: string) => void;
}

/** 大纲里的一场。只在自己的内容或拖动状态变化时重画，写正文时打开着大纲也不拖慢输入。 */
const OutlineItem = memo(function OutlineItem({ scene, dragging, drop, actions }: {
  scene: Scene; dragging: boolean; drop: 'before' | 'after' | null; actions: OutlineActions;
}) {
  const id = scene.elementId;
  return (
    <div
      className={`outline-item${dragging ? ' is-dragging' : ''}${drop ? ` is-drop-${drop}` : ''}`}
      data-outline-scene={id}
      onDragOverCapture={(event) => actions.dragOver(event, id)}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) actions.dragLeave(id);
      }}
      onDropCapture={(event) => actions.drop(event, id)}
    >
      <div className="outline-item__head">
        <button
          type="button"
          className="outline-item__no outline-item__drag"
          style={{ backgroundColor: safeDisplayColor(scene.color) }}
          draggable
          aria-label={`拖动第 ${scene.number} 场排序`}
          title="拖动排序；双击定位正文；Alt+↑/↓ 上下移动"
          onDragStart={(event) => actions.dragStart(event, id)}
          onDragEnd={() => actions.dragEnd()}
          onDoubleClick={() => actions.jump(id)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') actions.dragEnd();
            if (!event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
            event.preventDefault();
            actions.step(id, event.key === 'ArrowUp' ? -1 : 1);
          }}
        >
          {scene.number}
        </button>
        <input
          className="outline-item__title"
          value={scene.title}
          placeholder={scene.heading || '场景标题'}
          onChange={(e) => actions.changeTitle(id, e.target.value)}
        />
      </div>
      <RichNoteField
        className="outline-item__synopsis"
        value={scene.synopsis}
        label={`第 ${scene.number} 场简介`}
        placeholder="这一场发生了什么？"
        onChange={(synopsis) => actions.changeSynopsis(id, synopsis)}
      />
      <SceneReviewFields scene={scene} />
    </div>
  );
});

function InspectorPanel() {
  const project = useStore((s) => s.project);
  const activeId = useStore((s) => s.activeId);
  const setType = useStore((s) => s.setType);
  const setRevision = useStore((s) => s.setRevision);
  const toggleOmit = useStore((s) => s.toggleOmit);
  const setDual = useStore((s) => s.setDual);
  const moveElement = useStore((s) => s.moveElement);
  const removeElement = useStore((s) => s.removeElement);
  const deleteScene = useStore((s) => s.deleteScene);
  const updateSceneMeta = useStore((s) => s.updateSceneMeta);
  const scenes = useSceneList(project);

  const el = project.elements.find((e) => e.id === activeId) || null;
  const scene = el ? scenes.find((s) => s.elementId === el.id) : null;

  return (
    <div className="panel">
      {el ? (
        <section className="insp">
          <h4>当前元素</h4>
          <div className="field">
            <label>类型</label>
            <select value={el.type} onChange={(e) => setType(el.id, e.target.value as ElementType)}>
              {ELEMENT_ORDER.map((t) => (
                <option key={t} value={t}>
                  {ELEMENT_META[t].label}
                </option>
              ))}
            </select>
          </div>
          <div className="field field--row">
            <button className="btn btn--ghost" onClick={() => moveElement(el.id, -1)}>
              上移
            </button>
            <button className="btn btn--ghost" onClick={() => moveElement(el.id, 1)}>
              下移
            </button>
            {scene ? (
              <button className="btn btn--danger" title="删除这场戏的标题及全部正文（可用撤销恢复）" onClick={() => deleteScene(scene.elementId)}>
                删除整场
              </button>
            ) : (
              <button className="btn btn--danger" onClick={() => removeElement(el.id)}>
                删除
              </button>
            )}
          </div>
          <div className="field">
            <label>
              <input type="checkbox" checked={!!el.omit} onChange={() => toggleOmit(el.id)} /> 省略（不参与排版）
            </label>
          </div>
          <div className="field">
            <label>
              <input
                type="checkbox"
                checked={!!el.dual}
                onChange={(e) => setDual(el.id, e.target.checked ? 'left' : null)}
              />{' '}
              双列对白（左）
            </label>
          </div>
          <div className="field">
            <label>修订</label>
            <div className="rev-picker">
              <button
                className={`rev-chip ${!el.rev ? 'is-active' : ''}`}
                onClick={() => setRevision(el.id, null)}
                style={{ background: '#fff' }}
              >
                —
              </button>
              {project.revisions.map((r) => (
                <button
                  key={r.id}
                  className={`rev-chip ${el.rev === r.id ? 'is-active' : ''}`}
                  style={{ backgroundColor: safeDisplayColor(r.color) }}
                  title={r.label}
                  aria-label={`修订稿：${r.label}`}
                  onClick={() => setRevision(el.id, r.id)}
                >
                  {revisionChipLabel(r.label)}
                </button>
              ))}
            </div>
          </div>
        </section>
      ) : (
        <div className="panel__empty">在编辑器中选择一个元素</div>
      )}

      {scene ? (
        <section className="insp">
          <h4>场景卡</h4>
          <div className="field">
            <label>卡片标题</label>
            <input value={scene.title} placeholder={scene.heading} onChange={(e) => updateSceneMeta(scene.elementId, { title: e.target.value })} />
          </div>
          <div className="field">
            <label>简介</label>
            <RichNoteField className="insp__synopsis" value={scene.synopsis} label="场景简介" placeholder="这一场发生了什么？"
              onChange={(synopsis) => updateSceneMeta(scene.elementId, { synopsis })} />
          </div>
          <SceneReviewFields scene={scene} expanded />
          <div className="field">
            <label>归属幕</label>
            <select
              value={scene.actId || ''}
              onChange={(e) => updateSceneMeta(scene.elementId, { actId: e.target.value || undefined })}
            >
              <option value="">未归幕</option>
              {project.acts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.title}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>卡片颜色</label>
            <div className="rev-picker">
              {CARD_COLORS.map((c) => (
                <button
                  key={c}
                  className={`rev-chip ${scene.color === c ? 'is-active' : ''}`}
                  style={{ background: c }}
                  onClick={() => updateSceneMeta(scene.elementId, { color: c })}
                />
              ))}
            </div>
          </div>
        </section>
      ) : null}

      <section className="insp">
        <h4>文档</h4>
        <div className="kv">
          <span>名称</span>
          <span>{project.name}</span>
        </div>
        <div className="kv">
          <span>元素数</span>
          <span>{project.elements.length}</span>
        </div>
        <div className="kv">
          <span>场次</span>
          <span>{scenes.length}</span>
        </div>
        <div className="kv">
          <span>创建</span>
          <span>{new Date(project.createdAt).toLocaleString('zh-CN')}</span>
        </div>
      </section>
    </div>
  );
}

/** 修订色块只有一个字宽：初稿显示为 1，其余取首字（完整名称在悬停提示中）。 */
export function revisionChipLabel(label: string) {
  const text = label.trim();
  if (text === '初稿') return '1';
  return Array.from(text)[0] || '·';
}
