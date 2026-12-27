import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../store/store';
import { deriveScenes } from '../model/project';
import { ELEMENT_META } from '../model/elements';
import { plainOf } from '../model/textCache';
import type { ScriptElement } from '../model/types';
import { useContentFade } from '../hooks/useContentFade';
import { TRANSLATION_LANGUAGES, isTranslatable, translationProgress, translationState, type TranslationLanguage } from '../model/translation';

type Filter = 'all' | 'missing' | 'stale';
/** 每组多少行。只有画面附近的组才真正画出来，几千行的剧本切进来、滚动、切走都不卡。 */
const GROUP_SIZE = 40;
const ESTIMATED_ROW_PX = 66;

/**
 * 双语对照：左边原文只读，右边写译文，一段一行对齐。
 * 原文在写作页里改；这里只改译文，所以 Tab 只在译文框之间跳，智能输入不参与。
 * 原文改过之后，那一段标「原文已改，待复查」，看过不用改可以点「已复查」。
 */
export function BilingualView() {
  const project = useStore((s) => s.project);
  const shown = useStore((s) => s.shownTranslation);
  const [lang, setLang] = useState<TranslationLanguage>(shown || 'ja');
  const [filter, setFilter] = useState<Filter>('all');
  const [glossaryOpen, setGlossaryOpen] = useState(false);
  // 正在写的那一行。「只看未译」时，写下第一个字这行就算已译了；光标离开之前必须留着，不能写到一半消失。
  const [editing, setEditing] = useState<string | null>(null);
  const sceneNo = useMemo(() => new Map(deriveScenes(project).map((scene) => [scene.elementId, scene.number])), [project]);
  const rows = useMemo(() => project.elements.filter(isTranslatable), [project.elements]);
  const progress = useMemo(() => translationProgress(project.elements, lang), [project.elements, lang]);
  // 按在全部段落里的位置分组：筛选时少掉一行，后面的行不会换组，正在写的输入框不会被重建。
  const groups = useMemo(() => {
    const out: ScriptElement[][] = [];
    for (let i = 0; i < rows.length; i += GROUP_SIZE) out.push(rows.slice(i, i + GROUP_SIZE));
    return out;
  }, [rows]);
  const visibleCount = filter === 'all' ? progress.total : progress[filter];
  const store = useStore.getState;
  const list = useRef<HTMLDivElement>(null);
  useContentFade(list, `${lang}:${filter}`);

  return (
    <div className="bilingual">
      <div className="bilingual__bar">
        <span className="bilingual__title">双语对照</span>
        <div className="segmented" role="tablist" aria-label="译文语言">
          {TRANSLATION_LANGUAGES.map((item) => (
            <button key={item.code} role="tab" aria-selected={lang === item.code} className={lang === item.code ? 'is-active' : ''} onClick={() => setLang(item.code)}>{item.label}</button>
          ))}
        </div>
        <span className="bilingual__progress" aria-live="polite">
          已译 {progress.done}/{progress.total}{progress.stale ? ` · 待复查 ${progress.stale}` : ''}{progress.missing ? ` · 未译 ${progress.missing}` : ''}
        </span>
        <select aria-label="只看" value={filter} onChange={(event) => setFilter(event.target.value as Filter)}>
          <option value="all">全部段落</option>
          <option value="missing">只看未译</option>
          <option value="stale">只看待复查</option>
        </select>
        <div className="bilingual__spacer" />
        <label className="bilingual__shown">写作页 / 预览显示译文
          <select aria-label="写作页和预览显示的译文" value={shown || ''} onChange={(event) => store().setShownTranslation((event.target.value || null) as TranslationLanguage | null)}>
            <option value="">不显示</option>
            {TRANSLATION_LANGUAGES.map((item) => <option key={item.code} value={item.code}>{item.label}</option>)}
          </select>
        </label>
        <button className={`btn btn--ghost${glossaryOpen ? ' is-active' : ''}`} aria-pressed={glossaryOpen} onClick={() => setGlossaryOpen((open) => !open)}>译名表</button>
      </div>
      <div className="bilingual__body">
        <div ref={list} className="bilingual__list" role="list" aria-label="原文与译文"
          onFocus={(event) => setEditing((event.target as HTMLElement).closest<HTMLElement>('.bilingual__row')?.dataset.id ?? null)}
          onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setEditing(null); }}>
          <div className="bilingual__head" aria-hidden="true"><span>原文</span><span>{TRANSLATION_LANGUAGES.find((item) => item.code === lang)?.label}译文</span></div>
          {groups.map((group, index) => <BilingualGroup key={index} rows={group} lang={lang} filter={filter}
            editing={filter === 'all' ? null : editing} sceneNo={sceneNo} initiallyNear={index < 2} />)}
          {visibleCount || (filter !== 'all' && editing) ? null : <div className="bilingual__empty">{rows.length ? '没有符合条件的段落。' : '剧本里还没有可以翻译的段落。'}</div>}
        </div>
        {glossaryOpen ? <GlossaryPanel lang={lang} /> : null}
      </div>
    </div>
  );
}

interface BilingualGroupProps {
  rows: readonly ScriptElement[];
  lang: TranslationLanguage;
  filter: Filter;
  editing: string | null;
  sceneNo: ReadonlyMap<string, string>;
  initiallyNear: boolean;
}

/** 一组行。离画面远的时候只留一块同样高的空位；正在写的那一组不会撤掉。 */
const BilingualGroup = memo(function BilingualGroup({ rows, lang, filter, editing, sceneNo, initiallyNear }: BilingualGroupProps) {
  const root = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(initiallyNear || typeof IntersectionObserver === 'undefined');
  const shape = `${lang}:${filter}:${rows.length}`;
  const measured = useRef<{ shape: string; height: number } | null>(null);
  const latestShape = useRef(shape);
  latestShape.current = shape;
  const shown = filter === 'all' ? rows : rows.filter((el) => el.id === editing || translationState(el, lang) === filter);
  useEffect(() => {
    const node = root.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (!entry.isIntersecting && node.contains(document.activeElement)) return;
      if (!entry.isIntersecting && node.childElementCount) measured.current = { shape: latestShape.current, height: entry.boundingClientRect.height };
      setNear(entry.isIntersecting);
    }, { root: node.closest('.bilingual__list'), rootMargin: '1200px 0px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={root} role="presentation" style={near ? undefined : { height: measured.current?.shape === shape ? measured.current.height : shown.length * ESTIMATED_ROW_PX }}>
      {near ? shown.map((el) => <BilingualRow key={el.id} el={el} lang={lang} number={el.type === 'scene_heading' ? sceneNo.get(el.id) : undefined} />) : null}
    </div>
  );
}, (a, b) => a.lang === b.lang && a.filter === b.filter && a.editing === b.editing && a.initiallyNear === b.initiallyNear &&
  a.rows.length === b.rows.length && a.rows.every((el, i) => el === b.rows[i] && a.sceneNo.get(el.id) === b.sceneNo.get(el.id)));

/** 一段原文和它的译文。只在这一段、语言或场号变了才重画，写译文时其余几千行不动。 */
const BilingualRow = memo(function BilingualRow({ el, lang, number }: { el: ScriptElement; lang: TranslationLanguage; number?: string }) {
  const state = translationState(el, lang);
  return (
    <div className={`bilingual__row bilingual__row--${el.type} is-${state}`} role="listitem" data-id={el.id}>
      <div className="bilingual__source">
        <span className="bilingual__type">{number ? `${number} · ` : ''}{ELEMENT_META[el.type].short}</span>
        <div className="bilingual__source-text">{plainOf(el)}</div>
      </div>
      <div className="bilingual__target">
        <textarea
          aria-label={`${ELEMENT_META[el.type].short}译文`}
          data-native-edit-history
          value={el.tr?.[lang]?.text || ''}
          placeholder="（未翻译）"
          spellCheck={false}
          onChange={(event) => useStore.getState().setTranslation(el.id, lang, event.target.value)}
          onKeyDown={(event) => event.stopPropagation()}
        />
        {state === 'stale' ? (
          <div className="bilingual__stale">
            原文已改，待复查
            <button tabIndex={-1} onClick={() => useStore.getState().markTranslationReviewed(el.id, lang)}>已复查</button>
          </div>
        ) : null}
      </div>
    </div>
  );
});

/** 人名、地名等固定译名：翻译技能会先填一份，作者可以在这里改。 */
function GlossaryPanel({ lang }: { lang: TranslationLanguage }) {
  const saved = useStore((s) => s.project.translation?.glossary?.[lang]);
  const notes = useStore((s) => s.project.translation?.notes?.[lang]);
  const rows = saved || [];
  const update = (next: typeof rows) => useStore.getState().setGlossary(lang, next);
  return (
    <aside className="bilingual__glossary" aria-label="译名表">
      <h3>译名表</h3>
      <p className="bilingual__hint">人名、地名、专有名词的固定译法。翻译时会照这张表统一。</p>
      {rows.map((row, index) => (
        <div className="bilingual__glossary-row" key={index}>
          <input aria-label="原文名称" value={row.source} onChange={(event) => update(rows.map((r, i) => i === index ? { ...r, source: event.target.value } : r))} onKeyDown={(event) => event.stopPropagation()} />
          <span aria-hidden="true">→</span>
          <input aria-label="译名" value={row.target} onChange={(event) => update(rows.map((r, i) => i === index ? { ...r, target: event.target.value } : r))} onKeyDown={(event) => event.stopPropagation()} />
          <button aria-label="删除这一行" onClick={() => update(rows.filter((_, i) => i !== index))}>✕</button>
        </div>
      ))}
      <button className="btn btn--ghost" onClick={() => update([...rows, { source: '', target: '' }])}>＋ 添加一行</button>
      {notes ? <><h3>翻译说明</h3><p className="bilingual__notes">{notes}</p></> : null}
    </aside>
  );
}
