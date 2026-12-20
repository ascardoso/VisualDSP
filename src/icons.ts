// The block icons as plain path data, so the app and the plugin panels draw the same shapes.
/** look: outline unless it says otherwise. */
export type Shape = { d: string; look?: 'fill' | 'both' | 'dash' };

// Drawn on a 24 × 16 grid. A key of "type:option" overrides "type" for that menu choice.
const P = (d: string, look?: Shape['look']): Shape => ({ d, look });
const oval = (x: number, y: number, rx: number, ry = rx, turn = 0, look?: Shape['look']) => {
  const a = (turn * Math.PI) / 180, dx = Number((rx * Math.cos(a)).toFixed(3)), dy = Number((rx * Math.sin(a)).toFixed(3));
  return P(`M${x - dx} ${y - dy}A${rx} ${ry} ${turn} 1 1 ${x + dx} ${y + dy}A${rx} ${ry} ${turn} 1 1 ${x - dx} ${y - dy}Z`, look);
};
const box = (x: number, y: number, w: number, h: number, r: number, look?: Shape['look']) =>
  P(`M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`, look);
const SINE = 'M2 8C4.5 0.5 9 0.5 12 8S19.5 15.5 22 8';
const AXIS = P('M2 8H22', 'dash');

export const ICONS: Record<string, Shape[]> = {
  note: [oval(9.5, 12.3, 3, 2.2, -20, 'fill'), P('M12.3 11.5V2C13 4.5 16.5 4.5 16 8.5')],
  audioin: [P('M1.5 8H9M6 5L9 8L6 11M13 5.5V10.5M16 2V14M19 4.5V11.5M22 6.5V9.5')],
  'osc:saw': [P('M2 13L12 3V13L22 3V13')],
  'osc:square': [P('M2 13V3H8.7V13H15.3V3H22V13')],
  'osc:triangle': [P('M2 13L7 3L12 13L17 3L22 13')],
  'osc:sine': [P(SINE)],
  noise: [P('M2 8L4 4L5.5 11L7.5 2L9 13L11 6L12.5 10L14.5 1.5L16 14L18 5L19.5 11L22 7')],
  // LFO: one slow cycle of the chosen shape over a time axis
  'lfo:sine': [P(SINE), AXIS],
  'lfo:triangle': [P('M2 8L7 2L17 14L22 8'), AXIS],
  'lfo:square': [P('M2 8V2.5H12V13.5H22V8'), AXIS],
  adsr: [P('M2 14L6.5 2L10.5 7.5H16.5L22 14')],
  'filter:lowpass': [P('M2 5H10C14 5 14.5 14 20 14')],
  'filter:bandpass': [P('M2 14C8 14 9 3 12 3S16 14 22 14')],
  'filter:highpass': [P('M4 14C9.5 14 10 5 14 5H22')],
  amp: [P('M6 2V14L19 8ZM2 8H6M19 8H22')],
  drive: [P('M2 13H6C9.5 13 14.5 3 18 3H22')],
  add: [P('M12 2.5V13.5M6.5 8H17.5')],
  mul: [P('M8 4L16 12M16 4L8 12')],
  range: [P('M6 2H18M6 14H18M12 4.5V11.5M9.8 6.5L12 4.3L14.2 6.5M9.8 9.5L12 11.7L14.2 9.5')],
  transpose: [P('M7.5 14V2.5M4.5 5.5L7.5 2.5L10.5 5.5M16.5 2V13.5M13.5 10.5L16.5 13.5L19.5 10.5')],
  value: [P('M7.8 13A6 6 0 1 1 16.2 13M12 8.7L15.5 5')],
  delay: [P('M3 1.5V14.5M9 4.5V14.5M15 8V14.5M21 11V14.5')],
  reverb: [oval(5, 8, 1.7, 1.7, 0, 'fill'), P('M9 4.5A5 5 0 0 1 9 11.5M13 2.8A8 8 0 0 1 13 13.2M17 1.2A11 11 0 0 1 17 14.8')],
  mix: [oval(9, 8, 6), oval(15, 8, 6)],
  pan: [P('M2 8H22M5.5 4.5L2 8L5.5 11.5M18.5 4.5L22 8L18.5 11.5M12 4.5V11.5')],
  code: [P('M7 3L2 8L7 13M17 3L22 8L17 13M13.8 2L10.2 14')],
  voicemix: [P('M2 2.5H5C10 2.5 9 8 14 8H22M2 8H14M2 13.5H5C10 13.5 9 8 14 8')],
  inlet: [P('M2 8H13M9.5 4L13.5 8L9.5 12M18 2V14')],
  outlet: [P('M6 2V14M10 8H21M17.5 4L21.5 8L17.5 12')],
  group: [box(3, 1.5, 18, 13, 2.5), box(6.5, 5.5, 4, 5, 1, 'fill'), box(13.5, 5.5, 4, 5, 1, 'fill'), P('M10 8H14')],
  output: [P('M3 5.5H6.5L11 2V14L6.5 10.5H3Z', 'both'), P('M14.5 5.5A3.5 3.5 0 0 1 14.5 10.5M17.5 3A7 7 0 0 1 17.5 13')],
  // MusicKit: the oscillators show the points of their table, joined or as steps
  mkosc: [P('M2 8L5 3.5L8.5 2.5L12 8L15.5 13.5L19 12.5L22 8'), oval(5, 3.5, 1, 1, 0, 'fill'), oval(8.5, 2.5, 1, 1, 0, 'fill'), oval(12, 8, 1, 1, 0, 'fill'), oval(15.5, 13.5, 1, 1, 0, 'fill'), oval(19, 12.5, 1, 1, 0, 'fill')],
  mkraw: [P('M2 8V4.5H5V2H9V5H12V11H15V14H19V11.5H22V8')],
  mknoise: [P('M2 8V4H6V12H10V2H14V10H18V6H22V13')],
  mkar: [P('M2 14C3 5 5 3 11 3C12.5 11 16 14 22 14')],
  mkglide: [P('M2 13H6C8 5 12 3 22 3'), P('M6 13V3H11', 'dash')],
  mkfollow: [P('M2 12L4 6L6 12L8 9L10 12L12 5L14 12L16 8L18 12L20 10L22 12'), P('M4 3C8 7 9 6 12 2C15 5 19 7 22 7', 'dash')],
  mkswitch: [P('M2 3H7M2 13H7M9 4.5L15.5 8H22'), oval(8, 3, 1.4), oval(8, 13, 1.4)],
  mkdelay: [P('M2 3V13M6 8H18M15 5L18 8L15 11M22 3V13')],
  mktune: [P('M2 8C6 1.5 18 1.5 22 8C18 14.5 6 14.5 2 8M2 8H22')],
  mkbright: [oval(12, 8, 3), P('M12 1V2.5M12 13.5V15M5 8H6.5M17.5 8H19M7 3L8.2 4.2M15.8 11.8L17 13M7 13L8.2 11.8M15.8 4.2L17 3')],
  mkonepole: [P('M2 3H7C11 3 12 13 22 13'), P('M15 3L19 7M19 3L15 7')],
  mkonezero: [P('M2 3C9 3 14 6 17 13.5'), oval(19, 5, 2.4)],
  mkallpass: [P('M2 4H22'), P('M2 8C9 8 14 13.5 22 13.5', 'dash')],
  mkbiquad: [oval(12, 8, 6.5), P('M13.5 3.5L16 6M16 3.5L13.5 6M13.5 10L16 12.5M16 10L13.5 12.5')],
  mkshaper: [P('M3 13.5C8 13.5 9 11 12 8S16 2.5 21 2.5'), P('M12 2V14M3 8H21', 'dash')],
  mkmuladd: [P('M3 5L9 11M9 5L3 11M14 8H22M18 4V12')],
  mkscaleadd: [P('M2 3H8L13 7M2 13H8L13 9M19 8H22'), oval(16, 8, 3)],
};
export const iconOf = (type: string, choice?: string): Shape[] => ICONS[`${type}:${choice}`] ?? ICONS[type];

type XY = [number, number];
/** Straight lines that follow a path closely enough to draw it small. Knows the commands used above: M L H V C S A Z. */
export function lines(d: string): XY[][] {
  const out: XY[][] = []; let at: XY = [0, 0], handle: XY | null = null;
  const go = (p: XY) => { out.at(-1)!.push(p); at = p; };
  for (const [, cmd, rest] of d.matchAll(/([A-Za-z])([^A-Za-z]*)/g)) {
    const n = (rest.match(/-?[\d.]+/g) ?? []).map(Number); let next: XY | null = null;
    const curve = (a: XY, b: XY, c: XY) => {
      const s = at;
      for (let i = 1; i <= 12; i++) { const t = i / 12, u = 1 - t; go([0, 1].map((k) => u ** 3 * s[k] + 3 * u * u * t * a[k] + 3 * u * t * t * b[k] + t ** 3 * c[k]) as XY); }
      next = b;
    };
    if (cmd === 'M') { out.push([]); go([n[0], n[1]]); }
    else if (cmd === 'L') go([n[0], n[1]]);
    else if (cmd === 'H') go([n[0], at[1]]);
    else if (cmd === 'V') go([at[0], n[0]]);
    else if (cmd === 'Z') go(out.at(-1)![0]);
    else if (cmd === 'C') curve([n[0], n[1]], [n[2], n[3]], [n[4], n[5]]);
    else if (cmd === 'S') curve(handle ? [2 * at[0] - handle[0], 2 * at[1] - handle[1]] : at, [n[0], n[1]], [n[2], n[3]]);
    else if (cmd === 'A') {
      // Turn and squash the ellipse into a unit circle, where the centre is easy to find.
      const [rx0, ry0, turn, large, sweep, x, y] = n, f = (turn * Math.PI) / 180, cos = Math.cos(f), sin = Math.sin(f);
      const hx = (at[0] - x) / 2, hy = (at[1] - y) / 2, px = cos * hx + sin * hy, py = cos * hy - sin * hx;
      const grow = Math.max(1, Math.hypot(px / rx0, py / ry0)), rx = rx0 * grow, ry = ry0 * grow;
      const u = px / rx, v = py / ry, q = u * u + v * v, k = Math.sqrt(Math.max(0, (1 - q) / q)) * (large === sweep ? -1 : 1);
      const cu = k * v, cv = -k * u, from = Math.atan2(v - cv, u - cu); let span = Math.atan2(-v - cv, -u - cu) - from;
      if (sweep && span < 0) span += 2 * Math.PI; if (!sweep && span > 0) span -= 2 * Math.PI;
      const mx = (at[0] + x) / 2, my = (at[1] + y) / 2;
      for (let i = 1; i <= 16; i++) { const a = from + (span * i) / 16, X = rx * (cu + Math.cos(a)), Y = ry * (cv + Math.sin(a)); go(i === 16 ? [x, y] : [mx + cos * X - sin * Y, my + sin * X + cos * Y]); }
    } else throw new Error(`Path command ${cmd} is not supported.`);
    handle = next;
  }
  return out;
}
