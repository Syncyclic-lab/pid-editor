// PDF-import change tracking lookup (kept separate so the export UI can read it
// without loading pdf-lib, which is only fetched when a PDF is actually written).
import type { Drawing } from '../../core/document';
import type { ImportTracking } from './import';
import { ASSET_PDF_IMPORT, ASSET_PDF_SOURCE } from './options';
import { dataUrlToText } from './util';

/** Source PDFs open in this session (drawing sets), so exports reuse them instead of re-opening. */
const live = new Map<string, unknown>();
export const registerLiveSource = (id: string, pdf: unknown | null) => (pdf ? live.set(id, pdf) : live.delete(id));
export const liveSource = <T>(id: string | undefined): T | null => (id ? ((live.get(id) as T) ?? null) : null);

export function readTracking(doc: Drawing): ImportTracking | null {
  const a = doc.assets.get(ASSET_PDF_IMPORT);
  if (!a) return null;
  try {
    const t = JSON.parse(dataUrlToText(a)) as ImportTracking;
    if (!t || t.v !== 1 || !Array.isArray(t.hashes)) return null;
    // the original page is either embedded (single-sheet import) or kept in the drawing-set store
    return doc.assets.has(ASSET_PDF_SOURCE) || t.sourceRef ? t : null;
  } catch {
    return null;
  }
}
