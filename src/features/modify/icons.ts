// 24x24 stroke icons (inner SVG markup, stroke = currentColor) for the modify commands.

const dot = (x: number, y: number, r = 1.3) => `<circle cx="${x}" cy="${y}" r="${r}" fill="currentColor" stroke="none"/>`;
const ghost = (d: string) => `<path d="${d}" stroke-dasharray="2 2" opacity=".65"/>`;

export const MODIFY_ICONS = {
  move: '<path d="M12 3v18M3 12h18"/><path d="M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/>',
  copy: `${ghost('M4 10h9v10H4z')}<path d="M11 4h9v10h-9z"/><path d="M8.5 13.5l4.5-4.5"/><path d="M10 9h3v3"/>`,
  rotate: `${ghost('M8 16h10v4H8z')}<path d="M5 13a8 8 0 0113-6"/><path d="M18 3v4h-4"/><rect x="8" y="9" width="8" height="4" transform="rotate(-30 12 11)"/>${dot(5, 20)}`,
  scale: `<rect x="3.5" y="11.5" width="9" height="9"/>${ghost('M3.5 4.5h16v16')}<path d="M12.5 11.5l6-6"/><path d="M14.5 5.5h4v4"/>`,
  mirror: `<path d="M12 3v18" stroke-dasharray="2.5 2"/><path d="M9 6L4 17h5z"/>${ghost('M15 6l5 11h-5z')}`,
  stretch: `<path d="M3 8h8v8H3"/>${ghost('M11 8h7v8h-7')}<path d="M10 4h11v16H10z" stroke-dasharray="1.5 2" opacity=".5"/><path d="M14 12h6"/><path d="M18 10l2 2-2 2"/>`,
  trim: `<path d="M12 3v18"/><path d="M3 12h9"/>${ghost('M12 12h9')}<path d="M16 9l4 6M20 9l-4 6"/>`,
  extend: `<path d="M20 3v18"/><path d="M3 12h8"/>${ghost('M11 12h9')}<path d="M14 9l3 3-3 3"/>`,
  offset: `<path d="M4 18V8a4 4 0 014-4h12"/><path d="M8 20v-9a3 3 0 013-3h9" stroke-dasharray="2.5 2"/>`,
  fillet: `<path d="M4 4v8a8 8 0 008 8h8"/>${ghost('M4 12v8h8')}${dot(4, 12)}${dot(12, 20)}`,
  chamfer: `<path d="M4 4v9l7 7h9"/>${ghost('M4 13v7h7')}${dot(4, 13)}${dot(11, 20)}`,
  array: '<rect x="3" y="3" width="5" height="5"/><rect x="10" y="3" width="5" height="5"/><rect x="17" y="3" width="4" height="5"/><rect x="3" y="10" width="5" height="5"/><rect x="10" y="10" width="5" height="5"/><rect x="17" y="10" width="4" height="5"/><rect x="3" y="17" width="5" height="4"/><rect x="10" y="17" width="5" height="4"/><rect x="17" y="17" width="4" height="4"/>',
  arraypolar: `<circle cx="12" cy="12" r="1.2"/><circle cx="12" cy="4.5" r="2.2"/><circle cx="19.5" cy="12" r="2.2"/><circle cx="12" cy="19.5" r="2.2"/><circle cx="4.5" cy="12" r="2.2"/>${ghost('M17.3 6.7a7.5 7.5 0 010 10.6')}`,
  explode: '<path d="M9 9l-5-5M15 9l5-5M9 15l-5 5M15 15l5 5"/><path d="M4 8V4h4M20 8V4h-4M4 16v4h4M20 16v4h-4"/><rect x="10" y="10" width="4" height="4"/>',
  break: `<path d="M3 12h6M15 12h6"/>${ghost('M9 12h6')}<path d="M9 9v6M15 9v6"/>`,
  breakatpoint: `<path d="M3 12h8.2M12.8 12H21"/><path d="M12 7v3M12 14v3"/>${dot(12, 12, 1.5)}`,
  join: `<path d="M3 16l6-6h3"/><path d="M14 10h2l5-5"/>${dot(12, 10)}${dot(14, 10)}<path d="M11 14l1.5 1.5L15 13" opacity=".8"/>`,
  matchprop: '<path d="M14 4l6 6-8.5 8.5a2 2 0 01-2.8 0L5.5 15.3a2 2 0 010-2.8z"/><path d="M5 21h6"/><path d="M14 4l-3-1"/><path d="M8.5 12.5l6 6"/>',
  pedit: `<path d="M3 20l4-9h6l3 5"/>${dot(7, 11)}${dot(13, 11)}<path d="M15 9l5-5 2 2-5 5-3 1z"/>`,
  overkill: `<path d="M4 16L16 4" /><path d="M7 19L19 7" stroke-dasharray="2.5 2" opacity=".6"/><path d="M15 15l5 5M20 15l-5 5"/>`,
  lengthen: `<path d="M3 12h11"/>${ghost('M14 12h7')}<path d="M17 9l3 3-3 3"/><path d="M3 9v6"/>`,
  align: `${ghost('M4 14l5-8 4 5')}<path d="M10 20l10-4"/><path d="M4 14l6 6M9 6l11 10"/>${dot(10, 20)}${dot(20, 16)}`,
  reverse: '<path d="M4 9h14"/><path d="M15 6l3 3-3 3"/><path d="M20 15H6"/><path d="M9 12l-3 3 3 3"/>',
  divide: `<path d="M3 15c4-6 14-6 18 0"/>${dot(6.4, 11.6)}${dot(12, 10.5)}${dot(17.6, 11.6)}<path d="M3 19h18" opacity=".5"/>`,
  measure: `<path d="M3 16h18"/><path d="M3 13v6M9 14v4M15 14v4M21 13v6"/>${dot(9, 16)}${dot(15, 16)}`,
  laymch: '<path d="M12 3l9 4.5-9 4.5-9-4.5z"/><path d="M3 12l9 4.5 9-4.5" opacity=".6"/><path d="M3 16.5L12 21l9-4.5"/><path d="M17 3l3 2" />',
  rectarray: '<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7" stroke-dasharray="2 2"/><rect x="3" y="14" width="7" height="7" stroke-dasharray="2 2"/><rect x="14" y="14" width="7" height="7" stroke-dasharray="2 2"/>',
};
