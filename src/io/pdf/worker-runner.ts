// Runs PDF vectorization jobs in a Web Worker; falls back to the main thread when workers are
// unavailable or the worker crashes.

import { type VectorJob, type VectorJobResult, type VectorJobRunner, runVectorJobInline } from './vector-job';

interface Pending {
  resolve: (r: VectorJobResult) => void;
  reject: (e: Error) => void;
  progress?: (t: string) => void;
  job: VectorJob;
}

/** A runner with a worker of its own. */
export function createWorkerRunner(): { run: VectorJobRunner; close: () => void } {
  let worker: Worker | null = null;
  let broken = false;
  let seq = 0;
  const pending = new Map<number, Pending>();

  function failAll() {
    broken = true;
    worker?.terminate();
    worker = null;
    const list = [...pending.values()];
    pending.clear();
    // a crashed worker should not lose the user's import: redo the jobs on the main thread
    for (const p of list) runVectorJobInline(p.job, p.progress).then(p.resolve, p.reject);
  }

  function getWorker(): Worker | null {
    if (broken || typeof Worker === 'undefined') return null;
    if (worker) return worker;
    try {
      worker = new Worker(new URL('./vectorize.worker.ts', import.meta.url), { type: 'module', name: 'pdf-vectorize' });
    } catch {
      broken = true;
      return null;
    }
    worker.onmessage = (e: MessageEvent<{ id: number; progress?: string; result?: VectorJobResult; error?: string }>) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      if (e.data.progress !== undefined) {
        p.progress?.(e.data.progress);
        return;
      }
      pending.delete(e.data.id);
      if (e.data.error !== undefined) p.reject(new Error(e.data.error));
      else p.resolve(e.data.result!);
    };
    worker.onerror = (e) => {
      console.warn('PDF vectorize worker failed; continuing on the main thread', e.message);
      e.preventDefault();
      failAll();
    };
    // a result that cannot be deserialized would otherwise leave its job (and the busy spinner) waiting forever
    worker.onmessageerror = () => {
      console.warn('PDF vectorize worker message error; continuing on the main thread');
      failAll();
    };
    return worker;
  }

  const run: VectorJobRunner = (job, progress) => {
    const w = getWorker();
    if (!w) return runVectorJobInline(job, progress);
    return new Promise<VectorJobResult>((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject, progress, job });
      try {
        w.postMessage({ id, job });
      } catch {
        // data that cannot be cloned: run here instead
        pending.delete(id);
        runVectorJobInline(job, progress).then(resolve, reject);
      }
    });
  };

  return {
    run,
    close: () => {
      worker?.terminate();
      worker = null;
    },
  };
}

export const workerVectorRunner: VectorJobRunner = createWorkerRunner().run;
