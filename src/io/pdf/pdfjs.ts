// Lazy loader for pdf.js in the browser (modern ESM build matching es2022 target).

export type PdfJs = typeof import('pdfjs-dist');

let loading: Promise<PdfJs> | null = null;

export function loadPdfJs(): Promise<PdfJs> {
  if (!loading) {
    loading = (async () => {
      const [lib, worker] = await Promise.all([
        import('pdfjs-dist') as unknown as Promise<PdfJs>,
        import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
      ]);
      lib.GlobalWorkerOptions.workerSrc = (worker as { default: string }).default;
      return lib;
    })();
    loading.catch(() => (loading = null));
  }
  return loading;
}
