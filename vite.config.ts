import { defineConfig, type Plugin } from 'vite';
import { createReadStream, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, normalize } from 'node:path';

// pdf.js loads these at run time by URL: WebAssembly image decoders (CCITT fax / JBIG2 scans, JPEG 2000),
// the standard 14 fonts, CJK CMaps and the CMYK ICC profile. They are served as-is under pdfjs/.
const PDFJS_DIRS = ['wasm', 'standard_fonts', 'cmaps', 'iccs'];
const PDFJS_ROOT = join(import.meta.dirname, 'node_modules', 'pdfjs-dist');

function pdfjsAssets(): Plugin {
  return {
    name: 'pdfjs-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const m = /\/pdfjs\/([\w-]+)\/([\w.-]+)$/.exec((req.url ?? '').split('?')[0]);
        if (!m || !PDFJS_DIRS.includes(m[1])) return next();
        const file = normalize(join(PDFJS_ROOT, m[1], m[2]));
        if (!file.startsWith(PDFJS_ROOT)) return next();
        try {
          if (!statSync(file).isFile()) return next();
        } catch {
          return next();
        }
        if (file.endsWith('.wasm')) res.setHeader('Content-Type', 'application/wasm');
        createReadStream(file).pipe(res);
      });
    },
    generateBundle() {
      for (const dir of PDFJS_DIRS) {
        for (const name of readdirSync(join(PDFJS_ROOT, dir))) {
          this.emitFile({ type: 'asset', fileName: `pdfjs/${dir}/${name}`, source: readFileSync(join(PDFJS_ROOT, dir, name)) });
        }
      }
    },
  };
}

// Relative base so the build works on GitHub Pages under /<repo>/.
export default defineConfig({
  base: './',
  plugins: [pdfjsAssets()],
  server: {
    // Allow disabling HMR in CI/test runs via VITE_HMR=false.
    hmr: process.env.VITE_HMR !== 'false',
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1500,
  },
  optimizeDeps: {
    exclude: ['@mlightcad/libredwg-web'],
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
} as any);
