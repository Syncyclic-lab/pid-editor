// pdf.js (legacy build) for node-based tests.
import type { PdfJsLike } from '../../src/io/pdf/import';

let cached: PdfJsLike | null = null;

export async function nodePdfJs(): Promise<PdfJsLike> {
  if (!cached) cached = (await import('pdfjs-dist/legacy/build/pdf.mjs')) as unknown as PdfJsLike;
  return cached;
}
