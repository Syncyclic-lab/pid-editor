import type { App } from '../../app/app';
import type { CommandContext, CommandDef } from '../../app/commands';
import { IMAGE_EXTS } from '../../core/images';
import type { Shell } from '../../ui/shell';
import './pdf.css';

const ICON_PDF_IMPORT = '<path d="M6 3h9l4 4v14H6z"/><path d="M15 3v4h4"/><path d="M12 10v7"/><path d="M9 14l3 3 3-3"/>';
const ICON_UNDERLAY = '<rect x="3" y="5" width="14" height="11" rx="1"/><path d="M7 19h14V9"/><path d="M5 13l4-4 3 3 2-2 3 3"/>';
const ICON_IMAGE = '<rect x="3" y="4" width="18" height="16" rx="1"/><circle cx="9" cy="9" r="1.6"/><path d="M4 18l6-6 4 4 2-2 4 4"/>';
const ICON_FADE = '<rect x="3" y="3" width="18" height="18" rx="1"/><path d="M3 21L21 3"/><path d="M9 21L21 9" opacity=".6"/><path d="M15 21l6-6" opacity=".35"/>';
const ICON_PDF_EXPORT = '<path d="M6 3h9l4 4v14H6z"/><path d="M15 3v4h4"/><path d="M12 17v-7"/><path d="M9 13l3-3 3 3"/>';
const ICON_SVG = '<path d="M4 18c4 0 4-12 8-12s4 12 8 12"/><circle cx="4" cy="18" r="1.5"/><circle cx="20" cy="18" r="1.5"/><circle cx="12" cy="6" r="1.5"/>';
const ICON_PNG = '<rect x="3" y="4" width="18" height="16" rx="1"/><path d="M4 17l5-5 4 4 3-3 4 4"/><circle cx="16" cy="8.5" r="1.5"/>';
const ICON_PREVIEW = '<path d="M7 3h8l4 4v8"/><path d="M5 7h10v14H5z"/><circle cx="16" cy="17" r="3"/><path d="M18.2 19.2L21 22"/>';

/** PDF import (vectorize / underlay) and PDF, SVG, PNG export (lazy-loaded on first use). */
export function registerPdfIO(app: App, shell: Shell) {
  let importCmdsPromise: Promise<Map<string, CommandDef>> | null = null;
  const getImportCmd = async (name: string) => {
    if (!importCmdsPromise) {
      importCmdsPromise = import('./commands').then((m) => new Map(m.importCommands(app).map((c) => [c.name, c])));
    }
    return (await importCmdsPromise).get(name)!;
  };

  let exportReady: Promise<Map<string, CommandDef>> | null = null;
  const ensureExport = async () => {
    if (!exportReady) {
      exportReady = import('./export-ui').then((m) => {
        m.registerExporters(app);
        return new Map(m.exportCommands(app).map((c) => [c.name, c]));
      });
    }
    return exportReady;
  };

  // ------------------------------------------------------------ import
  app.registerImporter({
    id: 'pdf',
    label: 'PDF (.pdf)',
    exts: ['.pdf'],
    open: async (f, a) => (await import('./import-ui')).pdfOpen(f, a),
    insert: async (f, a) => (await import('./import-ui')).pdfInsert(f, a),
  });
  app.registerImporter({
    id: 'image',
    label: 'Image (.png, .jpg…)',
    exts: IMAGE_EXTS,
    insert: async (f, a) => (await import('./commands')).imageInsert(f, a),
  });

  const lazyImportCmd = (meta: Omit<CommandDef, 'run'>): CommandDef => ({
    ...meta,
    run: async (ctx: CommandContext) => (await getImportCmd(meta.name)).run(ctx),
  });

  app.register(
    lazyImportCmd({
      name: 'PDFIMPORT',
      aliases: ['PDFI', 'IMPORTPDF'],
      label: 'PDF Import',
      icon: ICON_PDF_IMPORT,
      repeatable: false,
      description: 'Import one PDF page with all options (editable lines, arcs, circles, fills, text, or an underlay). Multi-page packages: Open them as a drawing set.',
    }),
  );
  app.register(
    lazyImportCmd({
      name: 'PDFATTACH',
      aliases: ['PDFUNDERLAY', 'ATTACHPDF'],
      label: 'Attach PDF Underlay',
      icon: ICON_UNDERLAY,
      repeatable: false,
      description: 'Attach a PDF page as a raster underlay image at a picked point',
    }),
  );
  app.register(
    lazyImportCmd({
      name: 'IMAGEATTACH',
      aliases: ['IAT', 'IMAGE'],
      label: 'Image',
      icon: ICON_IMAGE,
      repeatable: false,
      description: 'Add a picture (PNG, JPG…): a logo, a seal, a photo. Move, size and turn it like a symbol',
    }),
  );
  app.register(
    lazyImportCmd({
      name: 'IMAGEREPLACE',
      label: 'Replace Image',
      icon: ICON_IMAGE,
      repeatable: false,
      description: 'Put another picture in the place of a picked image',
    }),
  );
  app.register(
    lazyImportCmd({
      name: 'UNDERLAYFADE',
      aliases: ['FADE', 'IMAGEFADE', 'PDFADJUST', 'IMAGEADJUST'],
      label: 'Underlay Fade',
      icon: ICON_FADE,
      description: 'Set the fade (transparency) of selected images / underlays (Enter = all)',
    }),
  );

  // ------------------------------------------------------------ export
  for (const [id, label, ext] of [
    ['pdf', 'PDF (.pdf)', '.pdf'],
    ['svg', 'SVG (.svg)', '.svg'],
    ['png', 'PNG image (.png)', '.png'],
  ] as const) {
    app.registerExporter({
      id,
      label,
      ext,
      export: async (a) => {
        await ensureExport();
        return a.exporters.find((x) => x.id === id)!.export(a);
      },
    });
  }

  const lazyExportCmd = (meta: Omit<CommandDef, 'run'>): CommandDef => ({
    ...meta,
    run: async (ctx: CommandContext) => (await ensureExport()).get(meta.name)!.run(ctx),
  });

  app.register(
    lazyExportCmd({
      name: 'PDFEXPORT',
      aliases: ['PDFOUT'],
      label: 'Export PDF',
      icon: ICON_PDF_EXPORT,
      repeatable: false,
      description: 'Plot the drawing to a vector PDF with searchable text (optionally editable / overlaid on the original PDF)',
    }),
  );
  app.register(
    lazyExportCmd({
      name: 'SVGEXPORT',
      aliases: ['SVGOUT', 'EXPORTSVG'],
      label: 'Export SVG',
      icon: ICON_SVG,
      repeatable: false,
      description: 'Export the drawing as a layered vector SVG',
    }),
  );
  app.register(
    lazyExportCmd({
      name: 'PNGEXPORT',
      aliases: ['PNGOUT', 'EXPORTPNG'],
      label: 'Export PNG',
      icon: ICON_PNG,
      repeatable: false,
      description: 'Export the drawing as a PNG image',
    }),
  );
  app.register(
    lazyExportCmd({
      name: 'PRINTPREVIEW',
      aliases: ['PREVIEW', 'PRE'],
      label: 'Print Preview',
      icon: ICON_PREVIEW,
      repeatable: false,
      description: 'Preview the plotted sheet, then download the PDF or print it',
    }),
  );

  // ------------------------------------------------------------ all tools
  shell.addButton('insert', 'import', { cmd: 'PDFIMPORT', size: 'lg', label: 'PDF Import', icon: ICON_PDF_IMPORT });
  shell.addButton('insert', 'import', { cmd: 'PDFATTACH', size: 'lg', label: 'Attach PDF Underlay', icon: ICON_UNDERLAY });
  shell.addButton('insert', 'import', { cmd: 'IMAGEATTACH', size: 'lg', label: 'Image', icon: ICON_IMAGE });
  shell.addButton('insert', 'reference', { cmd: 'UNDERLAYFADE', label: 'Underlay Fade', icon: ICON_FADE });
  shell.addButton('output', 'export', { cmd: 'PDFEXPORT', size: 'lg', label: 'Export PDF', icon: ICON_PDF_EXPORT });
  shell.addButton('output', 'export', { cmd: 'SVGEXPORT', label: 'SVG', icon: ICON_SVG });
  shell.addButton('output', 'export', { cmd: 'PNGEXPORT', label: 'PNG', icon: ICON_PNG });
  shell.addButton('output', 'plot', { cmd: 'PRINTPREVIEW', size: 'lg', label: 'Print Preview', icon: ICON_PREVIEW });
}
