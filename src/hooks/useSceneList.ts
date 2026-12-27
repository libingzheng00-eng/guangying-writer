import { useMemo, useRef } from 'react';
import { deriveScenes } from '../model/project';
import type { Scene, ScriptProject } from '../model/types';

/** 两场的每一项都相同（全是数字、文字和开关，逐项比较即可）。 */
function sameScene(a: Scene, b: Scene): boolean {
  const keys = Object.keys(b) as (keyof Scene)[];
  return Object.keys(a).length === keys.length && keys.every((key) => Object.is(a[key], b[key]));
}

/**
 * 场景列表。没有变化的场景沿用上一次的同一个对象，场景卡据此只重画真正改动的那一张，
 * 写一张卡片的简介不会牵动其余一百多张。
 */
export function useSceneList(project: ScriptProject): Scene[] {
  const previous = useRef<Scene[]>([]);
  return useMemo(() => {
    const known = new Map(previous.current.map((scene) => [scene.elementId, scene]));
    const scenes = deriveScenes(project).map((scene) => {
      const before = known.get(scene.elementId);
      return before && sameScene(before, scene) ? before : scene;
    });
    // 整份列表都没变（例如只改了素材卡）时连数组也沿用。
    if (scenes.length === previous.current.length && scenes.every((scene, index) => scene === previous.current[index])) return previous.current;
    previous.current = scenes;
    return scenes;
  }, [project]);
}
