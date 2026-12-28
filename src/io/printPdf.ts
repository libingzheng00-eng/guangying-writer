import { FrozenSnapshot } from './frozenSnapshot';
import { PAPER_MM } from '../model/stats';
import type { Rest } from '../utils/rest';

// These are the existing app.css @media print overrides. The preview has already
// chosen every page, line window, continuation offset, margin and dual column.
// Freeze those nodes; do not run another pagination or change project settings.
const BLACK_PRINT_TEXT = '.preview__page, .sc-el, .title-page, .page__body, .sc-scene-no, .sc-contd, .sc-more';

export async function buildPrintPdf(preview: HTMLElement, rest?: Rest) {
  const pages = Array.from(preview.querySelectorAll<HTMLElement>('.preview__scroll > .preview__page'));
  if (!pages.length) throw new Error('A4 排版尚未就绪，请稍后重试。');
  const snapshot = new FrozenSnapshot(preview.querySelector<HTMLElement>('.preview__scroll')!, {
    adjust: (source, color, parentColor) => {
      // Computed styles resolve inherited colors. Preserve that inheritance so
      // bold/italic text also follows print's black text, while explicit title
      // subtitle/footer shades retain the existing print appearance.
      const ink = source.matches(BLACK_PRINT_TEXT) ? 'color:#000;' : color === parentColor ? 'color:inherit;' : '';
      return `${ink}-webkit-text-fill-color:currentcolor;text-decoration-color:currentcolor`;
    },
  });
  const sheets: string[] = [];
  for (const page of pages) {
    const box = snapshot.box(page, snapshot.outside);
    // The page geometry is the inline A4 size chosen by PreviewView, never a
    // computed size that a short window or flex layout may have shrunk.
    if (box) sheets.push(`<section class="print-sheet">${box.open(`width:${page.style.width};height:${page.style.height};flex:none;zoom:1;box-shadow:none;margin:0;background:#fff;break-after:auto;page-break-after:auto;break-inside:avoid;page-break-inside:avoid`)}${box.inner()}${box.close}</section>`);
    await rest?.();
  }
  return {
    mode: 'print' as const,
    pageSize: { width: PAPER_MM.A4.w * 1000, height: PAPER_MM.A4.h * 1000 },
    html: `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:"><style>@page{size:A4;margin:0}html,body{margin:0;padding:0;height:auto;background:#fff}.print-sheet{break-after:page;page-break-after:always;break-inside:avoid;page-break-inside:avoid}.print-sheet:last-child{break-after:auto;page-break-after:auto}\n${snapshot.css}</style></head><body>${sheets.join('\n')}</body></html>`,
  };
}
