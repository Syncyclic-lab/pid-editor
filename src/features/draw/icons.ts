// 24x24 stroke icons (inner SVG markup, stroke = currentColor) for the draw & annotation commands.

const dot = (x: number, y: number, r = 1.4) => `<circle cx="${x}" cy="${y}" r="${r}" fill="currentColor" stroke="none"/>`;

export const DRAW_ICONS = {
  line: `<path d="M4.5 19.5L19.5 4.5"/>${dot(4.5, 19.5)}${dot(19.5, 4.5)}`,
  pline: `<path d="M3.5 19.5L7.5 8.5H13a4.5 4.5 0 014.5 4.5v0a3 3 0 003 3"/>${dot(3.5, 19.5)}${dot(7.5, 8.5)}${dot(13, 8.5)}`,
  circle: `<circle cx="12" cy="12" r="8"/><path d="M12 12l5.6-5.6"/>${dot(12, 12, 1.2)}`,
  arc: `<path d="M4 18a8.5 8.5 0 0116 0"/>${dot(4, 18)}${dot(12, 9.5)}${dot(20, 18)}`,
  rect: `<rect x="3.5" y="6" width="17" height="12" rx=".5"/>${dot(3.5, 18)}${dot(20.5, 6)}`,
  polygon: `<path d="M12 3.5l7.4 4.25v8.5L12 20.5l-7.4-4.25v-8.5z"/>${dot(12, 12, 1.1)}`,
  ellipse: `<ellipse cx="12" cy="12" rx="9" ry="5.5"/><path d="M3 12h18" stroke-dasharray="1.5 2"/>`,
  spline: `<path d="M3 17c2.5-8 6-9.5 9-5s6.5 3 9-5.5"/>${dot(3, 17)}${dot(12, 12)}${dot(21, 6.5)}`,
  hatch: `<rect x="4" y="4" width="16" height="16" rx=".5"/><path d="M4 11l7-7M4 18L18 4M8.5 20L20 8.5M15.5 20l4.5-4.5"/>`,
  point: `${dot(12, 12, 2)}<path d="M12 4v4.5M12 15.5V20M4 12h4.5M15.5 12H20"/>`,
  xline: `<path d="M2.5 18.5l19-13"/><path d="M5 9l14 0" stroke-dasharray="1.5 2" opacity=".5"/>${dot(12, 12)}`,
  ray: `<path d="M5 18.5l16.5-12"/>${dot(5, 18.5, 1.8)}`,
  text: `<path d="M5 7V4.5h14V7"/><path d="M12 4.5v15"/><path d="M9 19.5h6"/>`,
  mtext: `<path d="M3.5 5h9M8 5v8"/><path d="M14.5 9h6M3.5 16h17M3.5 20h12"/>`,
  textedit: `<path d="M4 6V4h11v2M9.5 4v12M7.5 16h4"/><path d="M13.5 20.5l7-7 2 2-7 7h-2z" transform="translate(-1.5 -2)"/>`,
  scaletext: `<path d="M3 5h9M7.5 5v14"/><path d="M14 11h7M17.5 11v8"/><path d="M14.5 4.5h6v4" opacity=".7"/>`,
  justifytext: `<path d="M4 5.5h16M7 9.5h10M4 13.5h16M7 17.5h10"/><path d="M12 20.5v-2" opacity=".6"/>`,
  find: `<circle cx="10" cy="10" r="6.2"/><path d="M14.5 14.5L20.5 20.5"/><path d="M7.6 12.6l2.4-5.6 2.4 5.6M8.5 10.8h3"/>`,
  dimlinear: `<path d="M4 4v15M20 4v15"/><path d="M4 9h16"/><path d="M7.5 7.3L4 9l3.5 1.7zM16.5 7.3L20 9l-3.5 1.7z" fill="currentColor"/><path d="M7 19.5h10" opacity=".55"/>`,
  dimaligned: `<path d="M9 21l-5.5-5.5M21 9l-5.5-5.5"/><path d="M5 17L17 5"/><path d="M5 17l2.95-1.25-1.7-1.7zM17 5l-1.25 2.95-1.7-1.7z" fill="currentColor"/><path d="M9 21L21 9" opacity=".55"/>`,
  leader: `<path d="M4 20l7.5-8H20"/><path d="M4 20l1.2-4.5 3.3 3z" fill="currentColor"/><path d="M12 7.5h8M12 4h6" opacity=".7"/>`,
  revcloud: `<path d="M7 18.5a2.6 2.6 0 01-2.6-4.2 2.6 2.6 0 011.2-4.9 2.6 2.6 0 014.6-2.6 2.6 2.6 0 014.9.4 2.6 2.6 0 013.7 3.4 2.6 2.6 0 01-.6 4.9 2.6 2.6 0 01-4.1 3 2.6 2.6 0 01-4.6 0A2.6 2.6 0 017 18.5z"/>`,
  wipeout: `<path d="M4 5.5h16v13H4z" fill="currentColor" fill-opacity=".18" stroke-dasharray="2.5 2"/><path d="M8 10h8M8 14h5"/>`,
};
