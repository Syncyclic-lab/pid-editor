// PDF-import change tracking lookup (kept separate so the export UI can read it
// without loading pdf-lib, which is only fetched when a PDF is actually written).
import type { Drawing } from '../../core/document';
import type { ImportTracking } from './import';
import { ASSET_PDF_IMPORT, ASSET_PDF_SOURCE } from './options';
import { dataUrlToText } from './util';

export function readTracking(doc: Drawing): ImportTracking | null {
  const a = doc.assets.get(ASSET_PDF_IMPORT);
  if (!a || !doc.assets.has(ASSET_PDF_SOURCE)) return null;
  try {
    const t = JSON.parse(dataUrlToText(a)) as ImportTracking;
    return t && t.v === 1 && Array.isArray(t.hashes) ? t : null;
  } catch {
    return null;
  }
}
