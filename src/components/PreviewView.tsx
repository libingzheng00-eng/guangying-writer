import React, { memo, useMemo, useRef } from 'react';
import { useStore } from '../store/store';
import type { ScriptProject, ScriptSettings } from '../model/types';
import { usePagination, type Placed, type PageInfo } from '../hooks/PaginationProvider';
import { useGradualCount } from '../hooks/useGradualCount';
import { plainPageNumber } from '../model/locks';
import { TRANSLATION_LANGUAGES, type TranslationLanguage } from '../model/translation';
import { StaticBlock } from './ScriptBlock';
import { ReadingPlace } from './ReadingPlace';
import { fontStackOf } from '../model/elements';
import { PAPER_MM } from '../model/stats';
import { deriveScenes } from '../model/project';
import { stripSceneNumber } from '../utils/text';
import { safeDisplayColor } from '../utils/displayValues';

const PX_PER_MM = 96 / 25.4;

/** 先认出正在看哪一页，再认出页里的哪一段。 */
const PAGE_THEN_LINE = ['.preview__page', '[data-id]'];

export function PreviewView({ onExportPdf }: { onExportPdf: (mode?: 'creative' | 'print') => void }) {
  const shownTranslation = useStore((s) => s.shownTranslation);
  const project = useStore((s) => s.project);
  const version = useStore((s) => s.version);
  const zoom = useStore((s) => s.zoom);
  const setZoom = useStore((s) => s.setZoom);
  const { pages, lineHeightPx, contentWidthPx, readyKey } = usePagination();
  const scroller = useRef<HTMLDivElement>(null);

  const geo = useMemo(() => {
    const paper = PAPER_MM.A4;
    const s = project.settings;
    return {
      w: paper.w * PX_PER_MM,
      h: paper.h * PX_PER_MM,
      pt: s.marginTop * 10 * PX_PER_MM,
      pb: s.marginBottom * 10 * PX_PER_MM,
      pl: s.marginLeft * 10 * PX_PER_MM,
      pr: s.marginRight * 10 * PX_PER_MM,
    };
  }, [project.settings]);

  const revMap = useMemo(() => {
    const m: Record<string, string> = {};
    project.revisions.forEach((r) => {
      m[r.id] = r.color;
    });
    return m;
  }, [project.revisions]);

  const sceneNo = useMemo(() => {
    const m: Record<string, string> = {};
    deriveScenes(project).forEach((s) => {
      m[s.elementId] = s.number;
    });
    return m;
  }, [project]);

  const settings = project.settings;
  const showTitle = project.titlePage.show && settings.titlePageBreak;
  // 核心红线：这里仅为 A4 纯文本打印。含卡片的创作版由写作布局导出，
  // 保留图片与正文的原位置关系，禁止把卡片统一搬到文末附页。

  // 先画前几页，其余随后分批补上。没画全之前不能声明就绪，否则 PDF 会缺页；导出会等到画全再开始抄。
  // 重新分页时已经画出的页不收回，正在看的位置不会跳。
  const exporting = useStore((s) => !!s.pdfExportMode);
  const documentEpoch = useStore((s) => s.documentEpoch);
  const mounted = useGradualCount(pages.length, { first: 3, step: 8, resetKey: documentEpoch });
  const ready = readyKey === `${version}:A4` && mounted === pages.length;

  return (
    <div className="preview" data-ready={ready ? 'true' : 'false'} data-pagination-key={readyKey || ''} data-exporting={exporting || undefined}>
      <div className="preview__bar">
        <span className="preview__label">A4 纯文本打印预览 · 剧本 {pages.length} 页</span>
        <div className="spacer" />
        {/* 对照版：在每段下面跟上译文，导出 A4 PDF 就是双语对照稿。 */}
        <label className="preview__translation">对照
          <select aria-label="预览中显示的译文" value={shownTranslation || ''} onChange={(event) => useStore.getState().setShownTranslation((event.target.value || null) as TranslationLanguage | null)}>
            <option value="">不显示译文</option>
            {TRANSLATION_LANGUAGES.map((item) => <option key={item.code} value={item.code}>{item.label}</option>)}
          </select>
        </label>
        <button className="btn btn--ghost" onClick={() => setZoom(zoom - 0.1)}>
          －
        </button>
        <span className="preview__zoom">{Math.round(zoom * 100)}%</span>
        <button className="btn btn--ghost" onClick={() => setZoom(zoom + 0.1)}>
          ＋
        </button>
        <button className="btn btn--ghost" onClick={() => onExportPdf('creative')}>
          导出创作版（含卡片）
        </button>
        <button className="btn btn--primary" disabled={!ready} onClick={() => onExportPdf('print')}>
          导出 A4 纯文本
        </button>
      </div>
      <ReadingPlace host={scroller} lines={PAGE_THEN_LINE} sheets=".preview__page" zoom={zoom} layout={[pages]} epoch={documentEpoch} />
      <div ref={scroller} className="preview__scroll" style={{ ['--zoom' as string]: zoom }}>
        {pages.slice(0, mounted).map((page, i) => (
          <PageCard
            key={i}
            page={page}
            index={i}
            geo={geo}
            showTitle={showTitle && i === 0}
            titlePage={project.titlePage}
            settings={settings}
            contentWidthPx={contentWidthPx}
            lineHeightPx={lineHeightPx}
            revMap={revMap}
            sceneNo={sceneNo}
          />
        ))}
      </div>
    </div>
  );
}

interface PageCardProps {
  page: PageInfo;
  index: number;
  geo: { w: number; h: number; pt: number; pb: number; pl: number; pr: number };
  showTitle: boolean;
  titlePage: ScriptProject['titlePage'];
  settings: ScriptSettings;
  contentWidthPx: number;
  lineHeightPx: number;
  revMap: Record<string, string>;
  sceneNo: Record<string, string>;
}

/** 一页。只在这一页的内容或版式变了才重画：缩放、换译文显示时其余页不动。 */
const PageCard = memo(function PageCard({ page, index, geo, showTitle, titlePage, settings: s, contentWidthPx, lineHeightPx, revMap, sceneNo }: PageCardProps) {
  const num = index + (titlePage.show && s.titlePageBreak ? 0 : s.startPageAt);
  const showNum = s.showPageNumbers && !showTitle && (page.label !== undefined || num >= s.startPageAt);
  return (
    <div
      className="preview__page"
      style={{
        width: geo.w,
        height: Math.max(120, geo.h - 0.3 * PX_PER_MM),
        paddingTop: geo.pt,
        paddingBottom: geo.pb,
        paddingLeft: geo.pl,
        paddingRight: geo.pr,
        backgroundColor: safeDisplayColor(page.revColor, '#fff'),
      }}
    >
      {showNum ? (
        <div
          className="page__num"
          style={{ top: Math.max(6, geo.pt * 0.42), right: Math.max(8, geo.pr * 0.5), fontSize: `${s.fontSize}pt` }}
        >
          {page.label ?? plainPageNumber(index, titlePage.show && s.titlePageBreak, s.startPageAt)}
        </div>
      ) : null}
      {showTitle ? (
        <TitlePageBlock titlePage={titlePage} settings={s} />
      ) : (
        <div
          className="page__body"
          style={{
            width: contentWidthPx,
            fontFamily: fontStackOf(s.fontKey),
            fontSize: `${s.fontSize}pt`,
            lineHeight: s.lineHeight,
          }}
        >
          {page.items.map((item) => <PlacedBlock key={item.key} placed={item} settings={s} lineHeightPx={lineHeightPx} revMap={revMap} sceneNo={sceneNo} />)}
        </div>
      )}
    </div>
  );
});

function PlacedBlock({ placed: p, settings, lineHeightPx, revMap, sceneNo }: { placed: Placed } & Pick<PageCardProps, 'settings' | 'lineHeightPx' | 'revMap' | 'sceneNo'>) {
  const el = p.elements[0];
  const revColor = settings.revisionMode && el.rev ? revMap[el.rev] : undefined;
  // 双列的实测高度已经包含列内各段的 margin；保留其内部排版，
  // 但必须与单列一样服从分页的行窗口及续页偏移，不能每页重画完整双列。
  // 两栏断在不同的行时，上一页已经露出的、留给下一页的，这一页都不画；和行窗口一样只裁上下。
  const block = p.kind === 'dual' ? (
    <div className="sc-dual-row">
      {(['left', 'right'] as const).map((side, index) => {
        const shown = p.columns?.[index];
        return (
          <div
            key={side}
            className="sc-dual-col"
            style={shown && { clipPath: `inset(${shown.from * lineHeightPx}px -100vw calc(100% - ${shown.to * lineHeightPx}px))` }}
          >
            {p.elements.filter((e) => (e.dual || 'left') === side).map((e) => (
              <StaticBlock key={e.id} el={e} settings={settings} half />
            ))}
          </div>
        );
      })}
    </div>
  ) : (
    <StaticBlock
      el={el}
      settings={settings}
      spaceBefore={0}
      revColor={revColor}
      sceneNumber={
        el.type === 'scene_heading' && settings.autoNumberScenes
          ? {
              left: settings.sceneNumber === 'left' || settings.sceneNumber === 'both' ? sceneNo[el.id] : undefined,
              right: settings.sceneNumber === 'right' || settings.sceneNumber === 'both' ? sceneNo[el.id] : undefined,
              text: stripSceneNumber(el.text),
            }
          : undefined
      }
    />
  );

  const skip = p.skipLines || 0;
  // 打印红线：段前留白不能进入正文的行数裁剪窗，否则场次标题和末行会被截掉。
  // 续页偏移只移动正文；续说/更多提示各占独立一行，不随正文向上移走。
  return (
    <div className="preview__placed" style={{ paddingTop: skip || p.kind === 'dual' ? 0 : p.spaceBefore * lineHeightPx }}>
      {p.contd ? <div className="sc-contd" style={{ height: lineHeightPx, lineHeight: `${lineHeightPx}px` }}>{p.contd}</div> : null}
      {p.lines === undefined ? block : (
        // 只裁上下：修订色条画在正文左边一点，左右也裁就会被切掉。
        <div className="preview__line-window" style={{ height: p.lines * lineHeightPx, overflow: 'visible clip' }}>
          <div style={{ transform: skip ? `translateY(${-skip * lineHeightPx}px)` : undefined }}>
            {block}
          </div>
        </div>
      )}
      {p.more ? <div className="sc-more" style={{ height: lineHeightPx, lineHeight: `${lineHeightPx}px` }}>{settings.moreText}</div> : null}
    </div>
  );
}

function TitlePageBlock({ titlePage: tp, settings: s }: Pick<PageCardProps, 'titlePage' | 'settings'>) {
  return (
    <div className="title-page" style={{ fontFamily: fontStackOf(s.fontKey) }}>
      <div className="title-page__main">
        <div className="title-page__title">{tp.title || '未命名剧本'}</div>
        {tp.subtitle ? <div className="title-page__subtitle">{tp.subtitle}</div> : null}
        {tp.basedOn ? <div className="title-page__based">改编自 {tp.basedOn}</div> : null}
        {tp.author ? (
          <div className="title-page__author">
            <div>编剧</div>
            <div className="title-page__author-name">{tp.author}</div>
          </div>
        ) : null}
      </div>
      <div className="title-page__foot">
        <div className="title-page__foot-left">{tp.contact}</div>
        <div className="title-page__foot-right">
          {tp.version ? <div>{tp.version}</div> : null}
          {tp.date ? <div>{tp.date}</div> : null}
        </div>
      </div>
    </div>
  );
}
