import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useStore } from '../store/store';
import { newElement } from '../model/project';
import { CARD_COLORS } from '../model/elements';
import { storyboardPageCounts, type StoryboardPlacement } from '../model/storyboard';
import type { Scene, ScriptProject } from '../model/types';
import { usePagination } from '../hooks/PaginationProvider';
import { useSceneList } from '../hooks/useSceneList';
import { useStableActions } from '../hooks/useStableActions';
import { sceneOrderChanged, useReorderMotion } from '../hooks/useReorderMotion';
import { glideWhile, type GlideGroup } from '../utils/glide';
import { revealIn } from '../utils/motion';
import { safeDisplayColor } from '../utils/displayValues';
import { SCENE_REVIEW_LABELS } from './SceneReviewFields';
import { RichNoteField } from './RichNoteField';

type DragState = { elementId: string; ids: string[] } | null;

/** 换位置时会滑动的：每一幕和里面的场景卡（正文顺序里是每一行）。 */
const ACTS_AND_CARDS: GlideGroup = { selector: '.cards__act, [data-scene-id]', keyOf: (node) => node.dataset.sceneId ?? `act:${node.dataset.actId}` };
const boardOrderChanged = (before: ScriptProject, after: ScriptProject) => sceneOrderChanged(before, after)
  || before.acts.length !== after.acts.length || before.acts.some((act, index) => act.id !== after.acts[index].id);

export function CardsView() {
  const project = useStore((s) => s.project);
  const documentEpoch = useStore((s) => s.documentEpoch);
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const state = useStore.getState();
    if (scrollRef.current && state.view === 'cards' && !state.pdfExportMode) scrollRef.current.scrollTop = state.writingContext?.cardsScrollTop || 0;
  }, [documentEpoch]);
  const settleDropped = useReorderMotion(scrollRef, ACTS_AND_CARDS, project, boardOrderChanged);
  const setView = useStore((s) => s.setView);
  const requestFocus = useStore((s) => s.requestFocus);
  const updateSceneMeta = useStore((s) => s.updateSceneMeta);
  const moveScenesToAct = useStore((s) => s.moveScenesToAct);
  const addSceneAfter = useStore((s) => s.addSceneAfter);
  const updateAct = useStore((s) => s.updateAct);
  const addAct = useStore((s) => s.addAct);
  const removeAct = useStore((s) => s.removeAct);
  const version = useStore((s) => s.version);
  const pagination = usePagination();
  const [drag, setDrag] = useState<DragState>(null);
  const dragRef = useRef<DragState>(null);
  const [over, setOver] = useState<StoryboardPlacement | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const anchor = useRef<string | null>(null);
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [displayOrder, setDisplayOrder] = useState<'acts' | 'script'>('acts');
  useEffect(() => {
    setSelected([]); setCollapsed([]); setDeleting(null);
    anchor.current = null; dragRef.current = null; setDrag(null); setOver(null); setDropTarget(null);
  }, [documentEpoch]);

  const scenes = useSceneList(project);
  const grouped = useMemo(() => {
    const map = new Map<string, Scene[]>();
    project.acts.forEach((a) => map.set(a.id, []));
    const other: Scene[] = [];
    scenes.forEach((s) => {
      if (s.actId && map.has(s.actId)) map.get(s.actId)!.push(s);
      else other.push(s);
    });
    return { map, other };
  }, [scenes, project.acts]);
  // 页数只看正文、归幕和排版结果；写简介、改颜色时不必把每一页再数一遍。
  const actOfScene = scenes.map(scene => `${scene.elementId}:${scene.actId || ''}`).join('|');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const pageCounts = useMemo(() => storyboardPageCounts(project, pagination.pages), [project.elements, project.acts, actOfScene, pagination.pages]);
  const pagesReady = pagination.readyKey === `${version}:${project.settings.paper}`;
  const selectedIds = selected.filter(id => scenes.some(scene => scene.elementId === id));
  const selectedSet = new Set(selectedIds);
  const visibleOrder = (displayOrder === 'script' ? scenes : [...(collapsed.includes('') ? [] : grouped.other), ...project.acts.flatMap(act => collapsed.includes(act.id) ? [] : grouped.map.get(act.id) || [])])
    .map(scene => scene.elementId);
  const select = (id: string, range: boolean) => {
    useStore.getState().updateWritingContext({ sceneId: id }, documentEpoch);
    if (range && anchor.current && visibleOrder.includes(anchor.current)) {
      const from = visibleOrder.indexOf(anchor.current), to = visibleOrder.indexOf(id);
      setSelected(visibleOrder.slice(Math.min(from, to), Math.max(from, to) + 1));
    } else {
      setSelected(prev => prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]);
      anchor.current = id;
    }
  };
  const clearDrag = () => {
    dragRef.current = null; setDrag(null); setOver(null); setDropTarget(null);
  };
  const move = (ids: string[], actId: string | null, placement?: StoryboardPlacement) => {
    moveScenesToAct(ids, actId || undefined, placement);
    setSelected([]); anchor.current = null;
    setCollapsed(prev => prev.filter(id => id !== (actId || '')));
    clearDrag();
  };
  const moveOptions = useMemo(() => <><option value="">移至…</option><option value="__ungrouped__">未归幕（保留正文位置）</option>{project.acts.map(act => <option key={act.id} value={act.id}>{act.title}</option>)}</>, [project.acts]);

  // 收起、展开一幕，或弹出删除确认：下面的内容滑过去，不突然跳开。
  const toggleCollapsed = (id: string) => glideWhile(scrollRef.current, { selector: '.cards__act' },
    () => setCollapsed(prev => prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]));
  const askDelete = (id: string | null) => glideWhile(scrollRef.current, { selector: '.cards__act, .cards__grid' }, () => setDeleting(id));
  // 新增的幕、场景可能在很远的地方：加完就滚过去，让人看见它在哪里。
  const addAndReveal = (add: () => void, selector: string) => {
    const known = new Set(scrollRef.current?.querySelectorAll(selector));
    flushSync(add);
    const added = Array.from(scrollRef.current?.querySelectorAll(selector) ?? []).find(node => !known.has(node));
    if (added && scrollRef.current) revealIn(scrollRef.current, added);
  };

  const jump = (elementId: string) => {
    requestFocus(elementId, 'start', 'start');
    setView('write');
  };

  const dropInSection = (actId: string | null, placement?: StoryboardPlacement) => {
    if (!dragRef.current) return;
    settleDropped(dragRef.current.ids);
    move(dragRef.current.ids, actId, placement);
  };

  const cardActions = useStableActions<CardActions>({
    select,
    jump,
    moveTo: (sceneId, value) => move([sceneId], value === '__ungrouped__' ? null : value),
    isDragging: () => !!dragRef.current,
    beginDrag: (sceneId) => {
      const next = { elementId: sceneId, ids: selectedIds.includes(sceneId) ? selectedIds : [sceneId] };
      dragRef.current = next; setDrag(next);
    },
    endDrag: clearDrag,
    dragOver: (sceneId, actId, edge) => {
      if (!dragRef.current) return;
      setDropTarget(actId || '__ungrouped__');
      const next = actId && !dragRef.current.ids.includes(sceneId) ? { targetId: sceneId, edge } : null;
      // 指针在同一半边移动时落点没有变，不必重画。
      setOver(previous => previous?.targetId === next?.targetId && previous?.edge === next?.edge ? previous : next);
    },
    dropAt: (sceneId, actId, edge) => dropInSection(actId, actId ? { targetId: sceneId, edge } : undefined),
    changeSynopsis: (sceneId, synopsis) => updateSceneMeta(sceneId, { synopsis }),
    changeTitle: (sceneId, value) => updateSceneMeta(sceneId, { title: value }),
  });

  const renderSection = (actId: string | null, title: string, list: Scene[], color?: string) => (
    <section
      key={actId || '__ungrouped__'}
      data-act-id={actId || ''}
      style={{ '--act-color': color ? safeDisplayColor(color) : 'var(--muted)' } as React.CSSProperties}
      className={`cards__act${actId ? '' : ' cards__act--ungrouped'}${dropTarget === (actId || '__ungrouped__') ? ' is-drop-target' : ''}`}
      onDragOver={(e) => {
        if (!dragRef.current) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setDropTarget(actId || '__ungrouped__');
        setOver(null);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) { setDropTarget(null); setOver(null); }
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        dropInSection(actId);
      }}
    >
      <header className="cards__act-head">
        <button className="cards__collapse" aria-label={`${collapsed.includes(actId || '') ? '展开' : '收起'}${title}`} aria-expanded={!collapsed.includes(actId || '')}
          onClick={() => toggleCollapsed(actId || '')}>
          <span aria-hidden>▾</span>
        </button>
        {actId ? <input className="cards__act-title" aria-label="幕名称" value={title} onChange={e => updateAct(actId, { title: e.target.value })} />
          : <span className="cards__act-title">未归幕</span>}
        <span className="cards__act-count">{list.length} 场 · <span data-pending={pagesReady ? undefined : ''} title={pagesReady ? '当前排版中含本组场景正文的页数；同页多场不重复，跨幕共页各自计入，不含标题页。' : '正在重新排版，页数马上更新。'}>{pagesReady || pagination.pages.length ? `${pageCounts.get(actId || '') || 0} 页` : '排版中…'}</span></span>
        <span className="cards__act-hint">{dropTarget === (actId || '__ungrouped__')
          ? (actId ? `松开移入${title}` : '松开解除归幕，正文位置不变')
          : (!actId ? '暂存场景 · 保留正文位置' : '')}</span>
        {actId && <button className="btn btn--ghost cards__remove-act" onClick={() => askDelete(actId)}>删除幕</button>}
      </header>
      {deleting === actId && actId && <div className="cards__delete-confirm" role="alertdialog" aria-label={`删除${title}`}>
        <span>删除「{title}」？其中 {list.length} 场将移到未归幕，正文和素材保留原位。</span>
        <button className="btn btn--ghost" onClick={() => askDelete(null)}>取消</button>
        <button className="btn" onClick={() => { removeAct(actId); setDeleting(null); }}>确认删除幕</button>
      </div>}
      <div
        hidden={collapsed.includes(actId || '')}
        className={`cards__grid${!list.length ? ' is-empty-drop' : ''}`}
        onDragOver={(e) => {
          if (!dragRef.current) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          setDropTarget(actId || '__ungrouped__');
        }}
        onDrop={(e) => {
          e.preventDefault();
          // 关键：内层网格落点不能再冒泡给 section，否则会用已清空的 drag
          // 再执行一次归幕，造成场景卡看起来无法拖入目标幕。
          e.stopPropagation();
          dropInSection(actId);
        }}
      >
        {list.map((s) => (
          <Card
            key={s.elementId}
            scene={s}
            actId={actId}
            dragging={drag?.elementId === s.elementId}
            insert={over?.targetId === s.elementId ? over.edge : null}
            selected={selectedSet.has(s.elementId)}
            moveOptions={moveOptions}
            actions={cardActions}
          />
        ))}
        {!list.length ? <div className="cards__empty">{actId ? `拖动场景到这里，归入「${title}」` : '把场景暂放这里 · 拖回时保留正文位置'}</div> : null}
      </div>
    </section>
  );

  return (
    <div className="cards">
      <div className="cards__bar">
        <span className="cards__label">故事板 · {scenes.length} 场</span>
        <label className="scene-review__order">排列
          <select aria-label="故事板排列" value={displayOrder} onChange={event => { clearDrag(); setSelected([]); anchor.current = null; setDisplayOrder(event.target.value as 'acts' | 'script'); }}>
            <option value="acts">按幕分组</option><option value="script">正文顺序</option>
          </select>
        </label>
        <label className="cards__bulk-move">已选 {selectedIds.length} 场
          <select aria-label="移动选中的场景" disabled={!selectedIds.length} value="" onChange={e => {
            if (e.target.value) move(selectedIds, e.target.value === '__ungrouped__' ? null : e.target.value);
          }}>{moveOptions}</select>
        </label>
        {/* 说明和所选工具轮流占同一处，选中卡片时左边的「移至」不挪位。 */}
        {!selectedIds.length && <span className="hint">{displayOrder === 'acts' ? '拖动场号归幕 · Shift 连选 · ⌘/Ctrl 多选' : '上下移动整场 · Shift 连选'}</span>}
        {!!selectedIds.length && <div className="cards__selection-tools" role="group" aria-label="所选场景设置">
          <div className="cards__colors" aria-label="所选场景颜色">{CARD_COLORS.map((color, index) => <button key={color} aria-label={`场景颜色 ${index + 1}`} style={{ background: color }}
            onClick={() => useStore.getState().setBoardCardColors(selectedIds.map(id => `scene:${id}`), color)} />)}</div>
          <select aria-label="所选场景修改状态" value={(() => { const states = new Set(selectedIds.map(id => scenes.find(scene => scene.elementId === id)?.revisionStatus || '')); return states.size === 1 ? [...states][0] : '__mixed__'; })()}
            onChange={event => { if (event.target.value !== '__mixed__') useStore.getState().setScenesRevisionStatus(selectedIds, (event.target.value || null) as never); }}>
            <option value="__mixed__" disabled hidden>修改状态…</option><option value="">未标记</option><option value="todo">待修改</option><option value="revising">修改中</option><option value="done">已确认</option>
          </select>
          <button className="btn btn--ghost" onClick={() => { setSelected([]); anchor.current = null; }}>取消选择</button>
        </div>}
        <div className="spacer" />
        <button className="btn btn--ghost" onClick={() => addAndReveal(addAct, '.cards__act')}>
          + 新增幕
        </button>
        <button
          className="btn btn--primary"
          onClick={() => addAndReveal(() => {
            const last = scenes[scenes.length - 1];
            if (last) addSceneAfter(last.elementId);
            else useStore.getState().mutate(p => {
              // 无场景旧工程也可添加；复用既有元素工厂。
              p.elements.push(newElement('scene_heading', ''), newElement('action', ''));
            });
          }, '[data-scene-id]')}
        >
          + 新增场景
        </button>
      </div>
      <div className="cards__scroll" ref={scrollRef} onScroll={(event) => {
        if (useStore.getState().view === 'cards') useStore.getState().updateWritingContext({ cardsScrollTop: event.currentTarget.scrollTop }, documentEpoch);
      }} onFocusCapture={(event) => {
        const id = (event.target as HTMLElement).closest<HTMLElement>('[data-scene-id]')?.dataset.sceneId;
        if (id) useStore.getState().updateWritingContext({ sceneId: id }, documentEpoch);
      }}>
        {displayOrder === 'script' ? <div className="scene-review__list" aria-label="按正文顺序排列的场景">
          <p className="scene-review__hint">与正文顺序一致 · 摘要可自由填写 · 上下移动会移动整场正文</p>
          {scenes.map((scene, index) => <article className="scene-review__row" data-scene-id={scene.elementId} key={`${documentEpoch}:${scene.elementId}`}>
            <div className="scene-review__row-head">
              <input type="checkbox" aria-label={`选择第 ${scene.number} 场`} checked={selectedIds.includes(scene.elementId)} onChange={() => {}} onClick={event => select(scene.elementId, event.shiftKey)} />
              <button className="scene-review__jump" onClick={() => jump(scene.elementId)}>{scene.number} · {scene.title || scene.heading || '未命名场景'}</button>
              <button className="scene-review__move" aria-label={`上移第 ${scene.number} 场`} disabled={index === 0} onClick={() => useStore.getState().moveReviewScene(scene.elementId, scenes[index - 1].elementId, 'before', documentEpoch)}>↑</button>
              <button className="scene-review__move" aria-label={`下移第 ${scene.number} 场`} disabled={index === scenes.length - 1} onClick={() => useStore.getState().moveReviewScene(scene.elementId, scenes[index + 1].elementId, 'after', documentEpoch)}>↓</button>
            </div>
            <label className="scene-review__field"><span>简介</span><RichNoteField className="scene-review__summary-input" mode="commit" value={scene.synopsis} label={`第 ${scene.number} 场简介`} placeholder="这一场发生了什么？" onChange={synopsis => useStore.getState().commitReviewSceneMeta(scene.elementId, { synopsis }, documentEpoch)} /></label>
            <label className="scene-review__field"><span>修改状态</span><select className="scene-review__input" aria-label={`第 ${scene.number} 场修改状态`} value={scene.revisionStatus || ''}
              onChange={event => useStore.getState().commitReviewSceneMeta(scene.elementId, { revisionStatus: event.target.value ? event.target.value as NonNullable<typeof scene.revisionStatus> : undefined }, documentEpoch)}>
              <option value="">未标记</option><option value="todo">待修改</option><option value="revising">修改中</option><option value="done">已确认</option>
            </select></label>
          </article>)}
          {!scenes.length && <p className="scene-review__hint">还没有场景，可先新增场景。</p>}
        </div> : <>{renderSection(null, '未归幕', grouped.other)}
        {[...grouped.map.entries()].map(([actId, list]) => {
          const act = project.acts.find((a) => a.id === actId);
          if (!act) return null;
          return renderSection(
            actId,
            act.title,
            list,
            act.color,
          );
        })}</>}
      </div>
    </div>
  );
}

/** 卡片上的操作；整组回调身份固定，只有卡片自己的内容变了才重画。 */
interface CardActions extends Record<string, (...args: never[]) => unknown> {
  select: (sceneId: string, range: boolean) => void;
  jump: (sceneId: string) => void;
  moveTo: (sceneId: string, actId: string) => void;
  isDragging: () => boolean;
  beginDrag: (sceneId: string) => void;
  endDrag: () => void;
  dragOver: (sceneId: string, actId: string | null, edge: 'before' | 'after') => void;
  dropAt: (sceneId: string, actId: string | null, edge: 'before' | 'after') => void;
  changeSynopsis: (sceneId: string, synopsis: string) => void;
  changeTitle: (sceneId: string, title: string) => void;
}

interface CardProps {
  scene: Scene;
  /** 这张卡片所在的分组；null 是未归幕。 */
  actId: string | null;
  dragging: boolean;
  /** 松手会插在这张卡片的哪一侧 */
  insert: 'before' | 'after' | null;
  selected: boolean;
  moveOptions: React.ReactNode;
  actions: CardActions;
}

const Card = memo(function Card({ scene, actId, dragging, insert, selected, moveOptions, actions }: CardProps) {
  const id = scene.elementId;
  const [noteHover, setNoteHover] = useState(false);
  const edgeAt = (e: React.DragEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return e.clientX < box.left + box.width / 2 ? 'before' : 'after';
  };
  return (
    <div
      className={`card ${insert && !dragging ? `is-insert-${insert}` : ''} ${dragging ? 'is-dragging' : ''} ${selected ? 'is-selected' : ''} ${
        scene.omit ? 'is-omit' : ''
      }`}
      data-scene-id={id}
      style={{ backgroundColor: safeDisplayColor(scene.color) }}
      draggable={!noteHover}
      onDragStart={(e) => {
        if ((e.target as HTMLElement).closest('button, select, .scene-review')) { e.preventDefault(); return; }
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', id);
        actions.beginDrag(id);
      }}
      onDragEnd={() => actions.endDrag()}
      onDragOver={(e) => {
        if (!actions.isDragging()) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'move';
        actions.dragOver(id, actId, edgeAt(e));
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        actions.dropAt(id, actId, edgeAt(e));
      }}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('textarea, input, button, select')) return;
        if (e.shiftKey || e.metaKey || e.ctrlKey) { actions.select(id, e.shiftKey); return; }
        actions.jump(id);
      }}
    >
      <div className="card__head">
        <input type="checkbox" className="card__select" aria-label={`选择第 ${scene.number} 场`} checked={selected}
          onClick={e => { e.stopPropagation(); actions.select(id, e.shiftKey); }} onChange={() => {}} />
        <span className="card__no" draggable title="拖动整场：可移入任意幕或未归幕">{scene.number}</span>
        <input
          className="card__title"
          value={scene.title}
          placeholder={scene.heading || '场景标题'}
          aria-label={`第 ${scene.number} 场卡片标题`}
          onChange={(e) => actions.changeTitle(id, e.target.value)}
        />
        {scene.revisionStatus && <span className={`card__status is-${scene.revisionStatus}`}>{SCENE_REVIEW_LABELS[scene.revisionStatus]}</span>}
      </div>
      {/* 在简介里选字时暂停整卡拖动，否则浏览器会把选字当成拖卡。 */}
      <div className="card__synopsis-wrap" onMouseEnter={() => setNoteHover(true)} onMouseLeave={() => setNoteHover(false)}>
        <RichNoteField className="card__synopsis" label={`第 ${scene.number} 场简介`} placeholder="这一场发生了什么？" value={scene.synopsis} onChange={(synopsis) => actions.changeSynopsis(id, synopsis)} stopPointer />
      </div>
      <div className="card__footer" onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
        <span className="card__heading" title={scene.heading}>{scene.heading || '未命名场景'}</span>
        <select aria-label={`移动第 ${scene.number} 场`} value="" onChange={e => { if (e.target.value) actions.moveTo(id, e.target.value); }}>{moveOptions}</select>
        <button className="btn btn--ghost" title="跳转到该场正文" onClick={() => actions.jump(id)}>正文 ↗</button>
      </div>
    </div>
  );
});
