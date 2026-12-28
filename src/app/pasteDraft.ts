import { useStore } from '../store/store';
import { describeDraft, type Draft } from '../io/draftText';
import { keepOwnNumbers } from '../io/draftFile';
import { replaceWithDraft, type ClipboardFocus } from '../utils/writingClipboard';
import { askChoice } from './choiceDialog';

/** 粘贴的内容像剧本：问一次按剧本分段还是原样粘贴。分段是一步操作，撤销一次就能退回。 */
export async function pasteScriptDraft(draft: Draft, target: { ids: string[]; before: string; after: string }, pasteLiteral: () => void) {
  const { documentEpoch } = useStore.getState();
  const choice = await askChoice({
    title: '粘贴的内容像剧本',
    message: `${describeDraft(draft.elements)}。要按剧本分好段落吗？`,
    options: [
      { value: 'script', label: '按剧本分段', tone: 'primary' },
      { value: 'plain', label: '原样粘贴' },
      { value: 'cancel', label: '不粘贴' },
    ],
    cancelValue: 'cancel',
  });
  // 选择窗口关闭时会把光标还给原来的段落；等它还完再粘贴，光标才会停在粘贴内容的末尾。
  await new Promise((resolve) => { setTimeout(resolve, 0); });
  const state = useStore.getState();
  if (choice === 'cancel' || state.documentEpoch !== documentEpoch) return;
  if (choice === 'plain') { pasteLiteral(); return; }
  let focus: ClipboardFocus | null = null;
  state.mutate((project) => {
    keepOwnNumbers(project, draft, target.ids);
    focus = replaceWithDraft(project, target.ids, target.before, target.after, draft.elements);
  });
  if (!focus) { state.notify('粘贴的位置已经变化，请重新粘贴。', 'error'); return; }
  const { focusId, caret } = focus as ClipboardFocus;
  state.requestFocus(focusId, caret);
}
