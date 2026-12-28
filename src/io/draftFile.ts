import type { ScriptElement, ScriptProject } from '../model/types';
import { createProject, newElement } from '../model/project';
import { isBlank } from '../utils/text';
import type { NativeOpenResult } from './native';
import { fromFdx } from './fdx';
import { describeDraft, draftFromText } from './draftText';
import { draftFromWord } from './wordText';

/** 从别的格式读进来的剧本：不是 .zhsp，第一次保存时另选位置。 */
export interface ImportedDraft {
  elements: ScriptElement[];
  sceneMeta: ScriptProject['sceneMeta'];
  title?: ReturnType<typeof fromFdx>['title'];
  /** 原稿自带场号，和自动场号对不上：新建工程时关掉自动场号，避免一个标题两个场号。 */
  ownNumbers: boolean;
  /** 告诉作者认出了什么；FDX 自带段落类型，不需要认。 */
  summary: string;
}

const extensionOf = (path: string) => /\.([^.\\/]+)$/.exec(path)?.[1].toLowerCase() || '';

/** .fdx / .docx / .txt / .md；其他文件由「打开」按工程文件处理。 */
export const isDraftFile = (file: NativeOpenResult) => !!file.word || /^(?:fdx|txt|md)$/.test(extensionOf(file.path));

export function readDraftFile(file: NativeOpenResult): ImportedDraft {
  if (extensionOf(file.path) === 'fdx') {
    const { elements, title, sceneMeta } = fromFdx(file.content);
    return { elements, title, sceneMeta, ownNumbers: false, summary: '' };
  }
  const { elements, ownNumbers } = file.word ? draftFromWord(file.word) : draftFromText(file.content);
  return { elements, sceneMeta: [], ownNumbers, summary: `${describeDraft(elements)}${ownNumbers ? '，沿用原稿场号' : ''}` };
}

/** 剧本里还没有别的场次时，沿用原稿场号；已经有场次，就保持这部剧本自己的编号方式。 */
export function keepOwnNumbers(project: ScriptProject, draft: Pick<ImportedDraft, 'ownNumbers'>, replaced: readonly string[] = []) {
  if (!draft.ownNumbers) return;
  const others = project.elements.some((element) => element.type === 'scene_heading' && !replaced.includes(element.id) && !isBlank(element.text));
  if (!others) project.settings.autoNumberScenes = false;
}

export const draftName = (path: string) => path.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '') || '导入的剧本';

export function projectFromDraft(name: string, draft: ImportedDraft): ScriptProject {
  const project = createProject(name);
  project.elements = [];
  keepOwnNumbers(project, draft);
  project.elements = draft.elements.length ? draft.elements : [newElement('action', '')];
  project.sceneMeta = draft.sceneMeta;
  if (draft.title && Object.values(draft.title).some(Boolean)) Object.assign(project.titlePage, draft.title, { show: true });
  return project;
}
