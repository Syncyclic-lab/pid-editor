// Web Worker: runs PDF page vectorization off the main thread (see vector-job.ts).

import { type VectorJob, runVectorJobInline } from './vector-job';

const ctx = self as unknown as { onmessage: ((e: MessageEvent) => void) | null; postMessage: (m: unknown) => void };

ctx.onmessage = async (e: MessageEvent<{ id: number; job: VectorJob }>) => {
  const { id, job } = e.data;
  let last = 0;
  try {
    const result = await runVectorJobInline(job, (text) => {
      const now = performance.now();
      if (now - last < 100) return;
      last = now;
      ctx.postMessage({ id, progress: text });
    });
    ctx.postMessage({ id, result });
  } catch (err) {
    ctx.postMessage({ id, error: String((err as Error)?.message ?? err) });
  }
};
