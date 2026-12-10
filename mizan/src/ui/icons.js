// 24x24 stroke icons (stroke="currentColor", stroke-width 2, round caps).
// Shapes are adapted from Lucide (https://lucide.dev), ISC License.
// Copyright (c) for Lucide contributors. Permission to use, copy, modify, and/or
// distribute this software for any purpose with or without fee is hereby granted,
// provided that this notice appears in all copies.
import { svg } from './dom.js';

// A shape is a path string, or [tag, attrs].
const C = (cx, cy, r) => ['circle', { cx, cy, r }];
const R = (x, y, width, height, rx = 2) => ['rect', { x, y, width, height, rx }];
const L = (x1, y1, x2, y2) => ['line', { x1, y1, x2, y2 }];

const SHAPES = {
  home: ['M3 10.5 12 3l9 7.5', 'M5 9.5V20a1 1 0 0 0 1 1h4v-6h4v6h4a1 1 0 0 0 1-1V9.5'],
  list: [L(8, 6, 21, 6), L(8, 12, 21, 12), L(8, 18, 21, 18), L(3, 6, 3.01, 6), L(3, 12, 3.01, 12), L(3, 18, 3.01, 18)],
  wallet: ['M19 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0 0 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5', 'M16 13.5h.01'],
  bank: ['M3 10 12 4l9 6', L(5, 10, 5, 18), L(9.5, 10, 9.5, 18), L(14.5, 10, 14.5, 18), L(19, 10, 19, 18), L(3, 21, 21, 21), L(3, 18, 21, 18)],
  chart: ['M3 3v18h18', 'M7 15v2', 'M11 10v7', 'M15 6v11', 'M19 12v5'],
  pie: ['M21 12a9 9 0 1 1-9-9v9z', 'M15.5 3.5A9 9 0 0 1 20.5 8.5H15.5z'],
  target: [C(12, 12, 9), C(12, 12, 5), C(12, 12, 1)],
  handshake: ['m11 17 2 2a1.4 1.4 0 0 0 2-2', 'm14 14 2.5 2.5a1.4 1.4 0 0 0 2-2l-3.9-3.9', 'M2 8l3-3 5 1', 'm22 8-3-3-5 1', 'M10 6 7.5 8.5a2 2 0 0 0 0 2.8 2 2 0 0 0 2.8 0L13 8.7l3.4 3', 'M5 5 2 8l7.5 7.5', 'M19 5l3 3-6 6'],
  settings: [C(12, 12, 3), 'M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z'],
  plus: [L(12, 5, 12, 19), L(5, 12, 19, 12)],
  minus: [L(5, 12, 19, 12)],
  arrowUp: [L(12, 19, 12, 5), 'm5 12 7-7 7 7'],
  arrowDown: [L(12, 5, 12, 19), 'm19 12-7 7-7-7'],
  transfer: ['M17 3l4 4-4 4', 'M21 7H8', 'M7 21l-4-4 4-4', 'M3 17h13'],
  edit: ['M12 20h9', 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z'],
  trash: ['M3 6h18', 'M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2', 'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6', L(10, 11, 10, 17), L(14, 11, 14, 17)],
  check: ['M20 6 9 17l-5-5'],
  x: [L(18, 6, 6, 18), L(6, 6, 18, 18)],
  info: [C(12, 12, 10), L(12, 16, 12, 12), L(12, 8, 12.01, 8)],
  alert: ['M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z', L(12, 9, 12, 13), L(12, 17, 12.01, 17)],
  download: ['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'm7 10 5 5 5-5', L(12, 15, 12, 3)],
  upload: ['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'm17 8-5-5-5 5', L(12, 3, 12, 15)],
  book: ['M4 19.5A2.5 2.5 0 0 1 6.5 17H20', 'M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z'],
  moon: ['M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z'],
  sun: [C(12, 12, 4), L(12, 2, 12, 4), L(12, 20, 12, 22), L(4.9, 4.9, 6.3, 6.3), L(17.7, 17.7, 19.1, 19.1), L(2, 12, 4, 12), L(20, 12, 22, 12), L(4.9, 19.1, 6.3, 17.7), L(17.7, 6.3, 19.1, 4.9)],
  coins: [C(8, 8, 6), 'M18.1 10.4A6 6 0 1 1 10.4 18.1', 'M7 6h1v4', 'm16.7 13.9.7.7-2.8 2.8'],
  calendar: [R(3, 4, 18, 18), L(16, 2, 16, 6), L(8, 2, 8, 6), L(3, 10, 21, 10)],
  search: [C(11, 11, 8), L(21, 21, 16.7, 16.7)],
  filter: ['M22 3H2l8 9.5V19l4 2v-8.5z'],
  chevronLeft: ['m15 18-6-6 6-6'],
  chevronRight: ['m9 18 6-6-6-6'],
  chevronDown: ['m6 9 6 6 6-6'],
  more: [C(12, 12, 1), C(19, 12, 1), C(5, 12, 1)],
  refresh: ['M21 12a9 9 0 0 0-15-6.7L3 8', 'M3 3v5h5', 'M3 12a9 9 0 0 0 15 6.7L21 16', 'M16 16h5v5'],
  shield: ['M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z', 'm9 12 2 2 4-4'],
  sparkles: ['M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z', 'M19 3v4', 'M21 5h-4', 'M5 17v4', 'M7 19H3'],
  piggy: ['M19 10c1.7.3 3 1.7 3 3.5v1a1 1 0 0 1-1 1h-1.5c-.5 1.5-1.4 2.7-2.5 3.5V21h-3v-1.5h-4V21H7v-2.5C4.6 17.5 3 15.2 3 12.5 3 8.9 6.1 6 10 6h4.5L17 4v3.5', C(16, 11, 0.5), 'M2 9.5c0 1.4 1 2.5 2.5 2.5'],
  eye: ['M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z', C(12, 12, 3)],
  eyeOff: ['M9.9 4.2A10 10 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-2.5 3.4', 'M6.6 6.6A17 17 0 0 0 2 12s3.6 7 10 7a9.700 9.700 0 0 0 5.400-1.600', 'M14.100 14.100a3 3 0 1 1-4.200-4.200', L(2, 2, 22, 22)],
  repeat: ['m17 2 4 4-4 4', 'M3 11v-1a4 4 0 0 1 4-4h14', 'm7 22-4-4 4-4', 'M21 13v1a4 4 0 0 1-4 4H3'],
  lock: [R(3, 11, 18, 11), 'M7 11V7a5 5 0 0 1 10 0v4'],
  menu: [L(4, 6, 20, 6), L(4, 12, 20, 12), L(4, 18, 20, 18)],
  scale: ['m16 16 3-8 3 8c-.9.7-1.900 1-3 1s-2.100-.3-3-1z', 'm2 16 3-8 3 8c-.9.7-1.900 1-3 1s-2.100-.3-3-1z', 'M7 21h10', 'M12 3v18', 'M3 7h2c2 0 5-1 7-2 2 1 5 2 7 2h2'],
  gift: [R(3, 8, 18, 4, 1), 'M12 8v13', 'M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7', 'M7.500 8a2.500 2.500 0 0 1 0-5C11 3 12 8 12 8s1-5 4.500-5a2.500 2.500 0 0 1 0 5'],
  clock: [C(12, 12, 10), 'M12 6v6l4 2'],
  trendingUp: ['m22 7-8.500 8.500-5-5L2 17', 'M16 7h6v6'],
  layers: ['m12 2 10 5-10 5L2 7z', 'm2 17 10 5 10-5', 'm2 12 10 5 10-5'],
};

export const ICON_NAMES = Object.keys(SHAPES);

/** icon('wallet', { size: 20, cls: 'x' }) -> inline <svg> (decorative, aria-hidden). */
export function icon(name, { size = 20, cls = '' } = {}) {
  const shapes = Object.prototype.hasOwnProperty.call(SHAPES, name) ? SHAPES[name] : SHAPES.info; // never Object.prototype members
  const children = shapes.map((s) => (typeof s === 'string' ? svg('path', { d: s }) : svg(s[0], s[1])));
  return svg('svg', {
    class: ['icon', `icon-${shapes === SHAPES.info && name !== 'info' ? 'info' : name}`, cls].filter(Boolean).join(' '),
    width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false',
  }, children);
}
