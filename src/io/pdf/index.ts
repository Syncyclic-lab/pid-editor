import type { App } from '../../app/app';
import type { Shell } from '../../ui/shell';
import { ICON_FADE, ICON_IMAGE, ICON_PDF_IMPORT, ICON_UNDERLAY, imageInsert, importCommands } from './commands';
import { ICON_PDF_EXPORT, ICON_PNG, ICON_PREVIEW, ICON_SVG, exportCommands, registerExporters } from './export-ui';
import { pdfInsert, pdfOpen } from './import-ui';
import './pdf.css';

/** PDF import (vectorize / underlay) and PDF, SVG, PNG export. */
export function registerPdfIO(app: App, shell: Shell) {
  // ------------------------------------------------------------ import
  app.registerImporter({ id: 'pdf', label: 'PDF (.pdf)', exts: ['.pdf'], open: pdfOpen, insert: pdfInsert });
  app.registerImporter({ id: 'image', label: 'Image (.png, .jpg)', exts: ['.png', '.jpg', '.jpeg'], insert: imageInsert });
  for (const c of importCommands(app)) app.register(c);

  // ------------------------------------------------------------ export
  registerExporters(app);
  for (const c of exportCommands(app)) app.register(c);

  // ------------------------------------------------------------ ribbon
  shell.addButton('insert', 'import', { cmd: 'PDFIMPORT', size: 'lg', label: 'PDF Import', icon: ICON_PDF_IMPORT });
  shell.addButton('insert', 'import', { cmd: 'PDFATTACH', size: 'lg', label: 'Attach PDF Underlay', icon: ICON_UNDERLAY });
  shell.addButton('insert', 'import', { cmd: 'IMAGEATTACH', size: 'lg', label: 'Attach Image', icon: ICON_IMAGE });
  shell.addButton('insert', 'reference', { cmd: 'UNDERLAYFADE', label: 'Underlay Fade', icon: ICON_FADE });
  shell.addButton('output', 'export', { cmd: 'PDFEXPORT', size: 'lg', label: 'Export PDF', icon: ICON_PDF_EXPORT });
  shell.addButton('output', 'export', { cmd: 'SVGEXPORT', label: 'SVG', icon: ICON_SVG });
  shell.addButton('output', 'export', { cmd: 'PNGEXPORT', label: 'PNG', icon: ICON_PNG });
  shell.addButton('output', 'plot', { cmd: 'PRINTPREVIEW', size: 'lg', label: 'Print Preview', icon: ICON_PREVIEW });
}
