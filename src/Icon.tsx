import type { ReactNode } from 'react';

// Drawn on a 24 × 16 grid. A key of "type:option" overrides "type" for that menu choice.
const P = (d: string) => <path d={d} />;
const fill = { fill: 'currentColor', stroke: 'none' };
const SINE = 'M2 8C4.5 0.5 9 0.5 12 8S19.5 15.5 22 8';
const ICONS: Record<string, ReactNode> = {
  note: <><ellipse cx="9.5" cy="12.3" rx="3" ry="2.2" transform="rotate(-20 9.5 12.3)" {...fill} />{P('M12.3 11.5V2C13 4.5 16.5 4.5 16 8.5')}</>,
  audioin: P('M1.5 8H9M6 5L9 8L6 11M13 5.5v5M16 2v12M19 4.5v7M22 6.5v3'),
  'osc:saw': P('M2 13L12 3V13L22 3V13'),
  'osc:square': P('M2 13V3H8.7V13H15.3V3H22V13'),
  'osc:triangle': P('M2 13L7 3L12 13L17 3L22 13'),
  'osc:sine': P(SINE),
  noise: P('M2 8L4 4L5.5 11L7.5 2L9 13L11 6L12.5 10L14.5 1.5L16 14L18 5L19.5 11L22 7'),
  // LFO: one slow cycle of the chosen shape over a time axis
  'lfo:sine': <>{P(SINE)}<path d="M2 8H22" strokeDasharray="1 3" /></>,
  'lfo:triangle': <>{P('M2 8L7 2L17 14L22 8')}<path d="M2 8H22" strokeDasharray="1 3" /></>,
  'lfo:square': <>{P('M2 8V2.5H12V13.5H22V8')}<path d="M2 8H22" strokeDasharray="1 3" /></>,
  adsr: P('M2 14L6.5 2L10.5 7.5H16.5L22 14'),
  'filter:lowpass': P('M2 5H10C14 5 14.5 14 20 14'),
  'filter:bandpass': P('M2 14C8 14 9 3 12 3S16 14 22 14'),
  'filter:highpass': P('M4 14C9.5 14 10 5 14 5H22'),
  amp: P('M6 2V14L19 8ZM2 8H6M19 8H22'),
  drive: P('M2 13H6C9.5 13 14.5 3 18 3H22'),
  add: P('M12 2.5V13.5M6.5 8H17.5'),
  mul: P('M8 4L16 12M16 4L8 12'),
  range: P('M6 2H18M6 14H18M12 4.5V11.5M9.8 6.5L12 4.3L14.2 6.5M9.8 9.5L12 11.7L14.2 9.5'),
  transpose: P('M7.5 14V2.5M4.5 5.5L7.5 2.5L10.5 5.5M16.5 2V13.5M13.5 10.5L16.5 13.5L19.5 10.5'),
  value: P('M7.8 13A6 6 0 1 1 16.2 13M12 8.7L15.5 5'),
  delay: P('M3 1.5V14.5M9 4.5V14.5M15 8V14.5M21 11V14.5'),
  reverb: <><circle cx="5" cy="8" r="1.7" {...fill} />{P('M9 4.5A5 5 0 0 1 9 11.5M13 2.8A8 8 0 0 1 13 13.2M17 1.2A11 11 0 0 1 17 14.8')}</>,
  mix: <><circle cx="9" cy="8" r="6" /><circle cx="15" cy="8" r="6" /></>,
  pan: P('M2 8H22M5.5 4.5L2 8L5.5 11.5M18.5 4.5L22 8L18.5 11.5M12 4.5V11.5'),
  code: P('M7 3L2 8L7 13M17 3L22 8L17 13M13.8 2L10.2 14'),
  voicemix: P('M2 2.5H5C10 2.5 9 8 14 8H22M2 8H14M2 13.5H5C10 13.5 9 8 14 8'),
  inlet: P('M2 8H13M9.5 4L13.5 8L9.5 12M18 2V14'),
  outlet: P('M6 2V14M10 8H21M17.5 4L21.5 8L17.5 12'),
  group: <><rect x="3" y="1.5" width="18" height="13" rx="2.5" /><rect x="6.5" y="5.5" width="4" height="5" rx="1" {...fill} /><rect x="13.5" y="5.5" width="4" height="5" rx="1" {...fill} />{P('M10 8H14')}</>,
  output: <><path d="M3 5.5H6.5L11 2V14L6.5 10.5H3Z" fill="currentColor" />{P('M14.5 5.5A3.5 3.5 0 0 1 14.5 10.5M17.5 3A7 7 0 0 1 17.5 13')}</>,
};

export const Icon = ({ type, choice }: { type: string; choice?: string }) => (
  <svg className="icon" viewBox="0 0 24 16" width="24" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {ICONS[`${type}:${choice}`] ?? ICONS[type]}
  </svg>
);
