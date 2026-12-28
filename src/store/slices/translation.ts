import { isTranslationLanguage, sourceHash, type TranslationLanguage } from '../../model/translation';
import { hashOf } from '../../model/textCache';
import { elementsChange, resetCoalesce } from '../history';
import type { StoreState, SetState, GetState } from '../types';

/* 双语对照：写译文、标记已复查，以及「写作页 / 预览里显示哪种译文」这个本机偏好。 */
const LS_SHOWN_TRANSLATION = 'guangying:shownTranslation';

export function loadShownTranslation(): TranslationLanguage | null {
  try {
    const value = localStorage.getItem(LS_SHOWN_TRANSLATION);
    return isTranslationLanguage(value) ? value : null;
  } catch { return null; }
}

export const createTranslationSlice = (set: SetState, get: GetState): Partial<StoreState> => ({
  /** 连续输入同一段同一语言的译文合并为一步撤销；清空即删除这条译文。 */
  setTranslation: (id, lang, text) => {
    const state = get();
    const index = state.project.elements.findIndex((e) => e.id === id);
    const el = state.project.elements[index];
    const before = el?.tr?.[lang];
    const srcHash = el && text.trim() ? hashOf(el, sourceHash) : undefined;
    if (!el || (srcHash ? before?.text === text && before.srcHash === srcHash : !before)) {
      // 与 mutate 的 no-op 一致：没有实际变化就不产生撤销点，只切断合并窗口。
      resetCoalesce();
      return;
    }
    const tr = { ...el.tr };
    if (srcHash) tr[lang] = { text, srcHash };
    else delete tr[lang];
    const next = { ...el, tr };
    if (!Object.keys(tr).length) delete (next as Partial<typeof next>).tr;
    const elements = state.project.elements.slice();
    elements[index] = next;
    set(elementsChange(state, elements, undefined, { coalesce: `tr:${id}:${lang}` }));
  },
  /** 原文改过、但译文看过不用改：只更新指纹，去掉「待复查」。 */
  markTranslationReviewed: (id, lang) => get().mutate((p) => {
    const el = p.elements.find((e) => e.id === id);
    const entry = el?.tr?.[lang];
    if (el && entry) entry.srcHash = sourceHash(el.text);
  }),
  /** 译名表整表替换；同一种语言的连续编辑合并为一步撤销。 */
  setGlossary: (lang, rows) => get().mutate((p) => {
    const clean = rows.map((row) => ({ source: row.source.slice(0, 200), target: row.target.slice(0, 200), ...(row.note ? { note: row.note.slice(0, 1000) } : {}) }));
    p.translation = { ...(p.translation || {}), glossary: { ...(p.translation?.glossary || {}), [lang]: clean } };
  }, { coalesce: `glossary:${lang}` }),
  setShownTranslation: (lang) => {
    try { if (lang) localStorage.setItem(LS_SHOWN_TRANSLATION, lang); else localStorage.removeItem(LS_SHOWN_TRANSLATION); } catch { /* 只影响本机显示 */ }
    set({ shownTranslation: lang });
  },
});
