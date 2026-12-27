import { useLayoutEffect, useRef, type RefObject } from 'react';
import { fadeIn } from '../utils/motion';

/** 同一块地方换了一批内容（换人物、换语言、翻页）时，新内容淡进来；第一次出现不重复淡入。 */
export function useContentFade(target: RefObject<Element>, content: unknown) {
  const shown = useRef(content);
  useLayoutEffect(() => {
    if (Object.is(shown.current, content)) return;
    shown.current = content;
    fadeIn(target.current);
  }, [content, target]);
}
