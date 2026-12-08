// 24x24 stroke icons for the PHA tools.
export const PHA_ICONS = {
  node: '<circle cx="12" cy="12" r="7"/><path d="M12 9v6M9 12h6"/>',
  hline: '<path d="M3 15c4-6 8 2 12-4l6-3" stroke-width="5" opacity=".45"/><path d="M3 15c4-6 8 2 12-4l6-3"/>',
  harea: '<rect x="4" y="5" width="16" height="14" rx="2" fill="currentColor" fill-opacity=".2" stroke-dasharray="3 2"/>',
  flag: '<path d="M6 21V4"/><path d="M6 4h11l-2 3.5 2 3.5H6"/>',
  erase: '<path d="M4 15l7-7 7 7-4 4H8z"/><path d="M10 19h10"/>',
  cloud: '<path d="M6 17a3 3 0 0 1 0-6 4 4 0 0 1 7-3 3.5 3.5 0 0 1 6 2 3 3 0 0 1-1 7z"/>',
  add: '<path d="M4 18l6-6 4 3 6-8"/><path d="M17 4v6M14 7h6"/>',
  del: '<rect x="4" y="5" width="16" height="14" rx="3"/><path d="M8 9l8 6M16 9l-8 6"/>',
  note: '<path d="M4 20l6-6"/><path d="M10 14h10V5H10z"/><path d="M13 8h4M13 11h3"/>',
  tag: '<path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.5" cy="8.5" r="1.5"/>',
  panel: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M8 9h8M8 13h8M8 17h5"/>',
  share: '<circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.2 10.8l7.6-3.6M8.2 13.2l7.6 3.6"/>',
  prep: '<path d="M5 19V5"/><path d="M5 5h10l-2 3 2 3H5"/><path d="M15 19h4"/>',
  update: '<path d="M4 20l4-1 10-10-3-3L5 16z"/><path d="M13 7l3 3"/>',
  edit: '<path d="M4 20h16"/><path d="M6 16l8-8 3 3-8 8H6z"/>',
} as const;
