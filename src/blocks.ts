// The block library. Each block is data plus a function that returns a Faust expression.
// Every knob also has a jack: a wire into it replaces the knob value.
export type Knob = { id: string; label: string; min: number; max: number; init: number; step: number; unit?: string; log?: boolean };
export type Choice = { id: string; label: string; options: string[] };
export type Block = {
  name: string;
  group: 'Source' | 'Shape' | 'Math' | 'Effect' | 'Patch' | 'MusicKit';
  help: string;
  ins: string[];
  outs: string[];
  knobs?: Knob[];
  choice?: Choice;
  /** An unwired input copies another input (L feeding R). */
  normals?: Record<string, string>;
  /** i: expressions for inputs and knobs. c: selected option. Blocks without it are handled by the compiler. */
  faust?: (i: Record<string, string>, c: string, uid: number) => string;
};

const k = (id: string, label: string, min: number, max: number, init: number, step: number, unit?: string, log?: boolean): Knob =>
  ({ id, label, min, max, init, step, unit, log });

const TABLES = { sine: 'mk.sineTable', saw: 'mk.sawTable', square: 'mk.squareTable', triangle: 'mk.triangleTable' } as Record<string, string>;
const table = { id: 'table', label: 'table', options: Object.keys(TABLES) };
const tableKnobs = [k('hz', 'pitch', 20, 8000, 220, 0.01, 'Hz', true), k('ratio', 'ratio', 0, 16, 1, 0.001), k('fm', 'freq in', 0, 4, 1, 0.001), k('amp', 'amp', 0, 1, 0.5, 0.001)];

// Knob ids must never be freq, gain, gate, key or vel: Faust's polyphonic host claims those names.
export const BLOCKS: Record<string, Block> = {
  note: { name: 'Note', group: 'Source', help: 'Keyboard pitch, gate and velocity. Makes the patch polyphonic.', ins: [], outs: ['pitch', 'gate', 'vel'] },
  audioin: { name: 'Audio In', group: 'Source', help: 'The drum loop or your own audio file.', ins: [], outs: ['L', 'R'] },
  osc: {
    name: 'Oscillator', group: 'Source', help: 'Anti-aliased oscillator.', ins: [], outs: ['out'],
    knobs: [k('hz', 'pitch', 20, 8000, 220, 0.01, 'Hz', true)],
    choice: { id: 'shape', label: 'shape', options: ['saw', 'square', 'triangle', 'sine'] },
    faust: (i, c) => `(${i.hz}) : ${{ saw: 'os.sawtooth', square: 'os.square', triangle: 'os.triangle', sine: 'os.osc' }[c]}`,
  },
  noise: { name: 'Noise', group: 'Source', help: 'White noise.', ins: [], outs: ['out'], faust: (_i, _c, uid) => `no.multinoise(${uid + 1}) : ba.selector(${uid}, ${uid + 1})` },
  lfo: {
    name: 'LFO', group: 'Source', help: 'Slow modulation from 0 to 1. Scale it with Range.', ins: [], outs: ['out'],
    knobs: [k('rate', 'rate', 0.02, 20, 1, 0.01, 'Hz', true)],
    choice: { id: 'shape', label: 'shape', options: ['sine', 'triangle', 'square'] },
    faust: (i, c) => {
      const ph = `(os.phasor(1, ${i.rate}))`;
      return { sine: `0.5 + 0.5 * os.osc(${i.rate})`, triangle: `1 - abs(2 * ${ph} - 1)`, square: `(${ph} < 0.5) : si.smooth(0.99)` }[c]!;
    },
  },
  adsr: {
    name: 'Envelope', group: 'Shape', help: 'Attack, decay, sustain, release. Output 0 to 1.', ins: ['gate'], outs: ['out'],
    knobs: [k('a', 'attack', 0.001, 4, 0.005, 0.001, 's', true), k('d', 'decay', 0.001, 4, 0.3, 0.001, 's', true), k('s', 'sustain', 0, 1, 0.5, 0.01), k('r', 'release', 0.005, 8, 0.4, 0.001, 's', true)],
    faust: (i) => `en.adsr(max(0.001, ${i.a}), max(0.001, ${i.d}), ${i.s}, max(0.005, ${i.r}), ${i.gate})`,
  },
  filter: {
    name: 'Filter', group: 'Shape', help: '12 dB state-variable filter. Stays stable under fast modulation.', ins: ['in'], outs: ['out'],
    knobs: [k('cutoff', 'cutoff', 20, 18000, 1200, 0.1, 'Hz', true), k('q', 'resonance', 0.5, 20, 1, 0.01, undefined, true)],
    choice: { id: 'mode', label: 'mode', options: ['lowpass', 'bandpass', 'highpass'] },
    faust: (i, c) => `(${i.in}) : fi.svf.${{ lowpass: 'lp', bandpass: 'bp', highpass: 'hp' }[c]}(max(20, min(0.45 * ma.SR, ${i.cutoff})), max(0.5, ${i.q}))`,
  },
  amp: { name: 'Gain', group: 'Shape', help: 'Level control. Wire an envelope into level to shape a note.', ins: ['in'], outs: ['out'], knobs: [k('level', 'level', 0, 2, 1, 0.001)], faust: (i) => `(${i.in}) * (${i.level})` },
  drive: { name: 'Drive', group: 'Shape', help: 'Soft saturation.', ins: ['in'], outs: ['out'], knobs: [k('amount', 'drive', 1, 50, 4, 0.01, 'x', true)], faust: (i) => `ma.tanh((${i.in}) * (${i.amount}))` },
  add: { name: 'Add', group: 'Math', help: 'a + b', ins: ['a', 'b'], outs: ['out'], faust: (i) => `(${i.a}) + (${i.b})` },
  mul: { name: 'Multiply', group: 'Math', help: 'a × b. Two audio signals give ring modulation.', ins: ['a', 'b'], outs: ['out'], faust: (i) => `(${i.a}) * (${i.b})` },
  range: { name: 'Range', group: 'Math', help: 'Maps 0–1 onto low–high. Use it to aim an LFO or envelope at a knob.', ins: ['in'], outs: ['out'], knobs: [k('lo', 'low', 0, 18000, 200, 0.01, undefined, true), k('hi', 'high', 0, 18000, 4000, 0.01, undefined, true)], faust: (i) => `(${i.lo}) + (${i.in}) * ((${i.hi}) - (${i.lo}))` },
  transpose: { name: 'Transpose', group: 'Math', help: 'Shifts a pitch by semitones. Fractions detune.', ins: ['pitch'], outs: ['pitch'], knobs: [k('semi', 'semitones', -36, 36, 0, 0.01)], faust: (i) => `(${i.pitch}) * pow(2, (${i.semi}) / 12)` },
  value: { name: 'Value', group: 'Math', help: 'One knob to share between several blocks.', ins: [], outs: ['out'], knobs: [k('v', 'value', 0, 1, 0.5, 0.001)], faust: (i) => i.v },
  delay: { name: 'Delay', group: 'Effect', help: 'Delay line up to 2 s. Wire its output back to its input for echoes.', ins: ['in'], outs: ['out'], knobs: [k('ms', 'time', 0.1, 2000, 350, 0.1, 'ms', true)], faust: (i) => `(${i.in}) : de.fdelay(262144, max(0, min(262000, (${i.ms}) * ma.SR / 1000)))` },
  reverb: {
    name: 'Reverb', group: 'Effect', help: 'Stereo Freeverb. Output is wet only; blend it with Mix.', ins: ['L', 'R'], outs: ['L', 'R'], normals: { R: 'L' },
    knobs: [k('size', 'size', 0, 0.98, 0.8, 0.001), k('damp', 'damping', 0, 1, 0.4, 0.001)],
    faust: (i) => `((${i.L}) * 0.1, (${i.R}) * 0.1) : re.stereo_freeverb(${i.size}, 0.5, ${i.damp}, 23)`,
  },
  mix: { name: 'Mix', group: 'Effect', help: 'Blends dry and wet.', ins: ['dry', 'wet'], outs: ['out'], knobs: [k('blend', 'blend', 0, 1, 0.3, 0.001)], faust: (i) => `(${i.dry}) * (1 - (${i.blend})) + (${i.wet}) * (${i.blend})` },
  pan: { name: 'Pan', group: 'Effect', help: 'Equal-power mono to stereo.', ins: ['in'], outs: ['L', 'R'], knobs: [k('pos', 'position', 0, 1, 0.5, 0.001)], faust: (i) => `(${i.in}) * sqrt(1 - (${i.pos})), (${i.in}) * sqrt(${i.pos})` },
  code: { name: 'Code', group: 'Patch', help: 'Write Faust. Arguments of process become inputs, sliders become knobs.', ins: [], outs: [] },
  voicemix: { name: 'Voice Mix', group: 'Patch', help: 'Sums the voices. Blocks before it run once per note, blocks after it are shared.', ins: ['L', 'R'], outs: ['L', 'R'], normals: { R: 'L' } },
  inlet: { name: 'Inlet', group: 'Patch', help: 'A jack on the left of this group. Higher blocks come first.', ins: [], outs: ['out'] },
  outlet: { name: 'Outlet', group: 'Patch', help: 'A jack on the right of this group. Higher blocks come first.', ins: ['in'], outs: [] },
  group: { name: 'Group', group: 'Patch', help: 'Several blocks in one. Double-click to open.', ins: [], outs: [] },
  output: { name: 'Output', group: 'Patch', help: 'To your speakers.', ins: ['L', 'R'], outs: [], normals: { R: 'L' } },

  // The functions behind these are in musickit.ts. Help ends with the name of the original unit generator.
  mkosc: { name: 'Table Osc', group: 'MusicKit', help: 'Plays a wave of up to 8 harmonics. Its pitch is pitch × ratio × freq in: wire another oscillator into freq in for FM, and an envelope into amp. (OscgafiUG)', ins: [], outs: ['out'], knobs: tableKnobs, choice: table,
    faust: (i, c) => `mk.oscgafi(${TABLES[c]}, ${i.amp}, (${i.hz}) * (${i.ratio}) * (${i.fm}))` },
  mkraw: { name: 'Raw Osc', group: 'MusicKit', help: 'Like Table Osc, but with 256 points and no smoothing between them, which adds a little grit. (OscgafUG)', ins: [], outs: ['out'], knobs: tableKnobs, choice: table,
    faust: (i, c) => `mk.oscgaf(${TABLES[c]}, ${i.amp}, (${i.hz}) * (${i.ratio}) * (${i.fm}))` },
  mknoise: { name: 'Tick Noise', group: 'MusicKit', help: 'Noise with a new value every sample, or a rougher one that holds each value for 16 samples. (UnoiseUG, SnoiseUG)', ins: [], outs: ['out'], choice: { id: 'every', label: 'new value', options: ['every sample', 'every 16 samples'] },
    faust: (_i, c, uid) => `mk.${c === 'every sample' ? 'unoise' : 'snoise'}(${(uid + 1) * 12345})` },
  mkar: { name: 'Attack-Release', group: 'MusicKit', help: 'Rises to level while the gate is on, and falls back after it. Wire velocity into level. (AsympUG)', ins: ['gate'], outs: ['out'],
    knobs: [k('a', 'attack', 0.001, 4, 0.01, 0.001, 's', true), k('r', 'release', 0.005, 8, 0.5, 0.001, 's', true), k('level', 'level', 0, 1, 1, 0.001)], faust: (i) => `mk.ar(${i.gate}, ${i.level}, ${i.a}, ${i.r})` },
  mkglide: { name: 'Glide', group: 'MusicKit', help: 'Follows its input, fast at first and then slower. Smooths a pitch into portamento. (AsympUG)', ins: ['in'], outs: ['out'], knobs: [k('t', 'time', 0.001, 8, 0.1, 0.001, 's', true)], faust: (i) => `mk.asymp(${i.in}, ${i.t})` },
  mkfollow: { name: 'Follower', group: 'MusicKit', help: 'Tracks the peaks of a sound. Closer to 1 falls more slowly. (EnvFollowUG)', ins: ['in'], outs: ['out'], knobs: [k('r', 'release', 0.9, 0.9999, 0.999, 0.0001)], faust: (i) => `(${i.in}) : mk.follow(${i.r})` },
  mkswitch: { name: 'Burst Switch', group: 'MusicKit', help: 'Each time trigger rises, lets a through for a while, then b. A short burst of noise plucks a string. (DswitchUG, DswitchtUG)', ins: ['trigger', 'a', 'b'], outs: ['out'],
    knobs: [k('n', 'length', 0, 48000, 100, 1, undefined, true), k('ga', 'scale a', -2, 2, 1, 0.001), k('gb', 'scale b', -2, 2, 1, 0.001)], choice: { id: 'unit', label: 'length in', options: ['samples', 'ticks of 16'] },
    faust: (i, c) => `mk.dswitch(${c === 'samples' ? '' : '16 * '}(${i.n}), ${i.trigger}, (${i.a}) * (${i.ga}), (${i.b}) * (${i.gb}))` },
  mkdelay: { name: 'Sample Delay', group: 'MusicKit', help: 'Delays by whole samples, up to 65535. (DelayUG)', ins: ['in'], outs: ['out'], knobs: [k('n', 'samples', 0, 65535, 100, 1, undefined, true)], faust: (i) => `(${i.in}) : mk.delay(${i.n})` },
  mktune: { name: 'String Tuning', group: 'MusicKit', help: 'Tunes a plucked string. Wire length into a Sample Delay and tune into an Allpass, in a loop with a One-Zero. (as in Pluck)', ins: [], outs: ['length', 'tune'], knobs: [k('hz', 'pitch', 20, 8000, 220, 0.01, 'Hz', true)], faust: (i) => `mk.tuning(${i.hz})` },
  mkbright: { name: 'Brightness', group: 'MusicKit', help: 'A gentle lowpass with one knob: 1 is open, near 0 is dull. (OnepoleUG)', ins: ['in'], outs: ['out'], knobs: [k('b', 'brightness', 0.001, 1, 0.4, 0.001, undefined, true)], faust: (i) => `(${i.in}) : mk.bright(${i.b})` },
  mkonepole: { name: 'One-Pole', group: 'MusicKit', help: 'y = b0·x − a1·y[n−1]. Negative a1 darkens, positive a1 thins. (OnepoleUG)', ins: ['in'], outs: ['out'], knobs: [k('b0', 'b0', -1, 1, 0.5, 0.001), k('a1', 'a1', -0.999, 0.999, -0.5, 0.001)], faust: (i) => `(${i.in}) : mk.onepole(${i.b0}, ${i.a1})` },
  mkonezero: { name: 'One-Zero', group: 'MusicKit', help: 'y = b0·x + b1·x[n−1]. With both at 0.5 it softens the highs. (OnezeroUG)', ins: ['in'], outs: ['out'], knobs: [k('b0', 'b0', -1, 1, 0.5, 0.001), k('b1', 'b1', -1, 1, 0.5, 0.001)], faust: (i) => `(${i.in}) : mk.onezero(${i.b0}, ${i.b1})` },
  mkallpass: { name: 'Allpass', group: 'MusicKit', help: 'Shifts phase and keeps the level. Mix it with its input for a phaser. (Allpass1UG)', ins: ['in'], outs: ['out'], knobs: [k('c', 'coefficient', -0.999, 0.999, 0.5, 0.001)], faust: (i) => `(${i.in}) : mk.allpass1(${i.c})` },
  mkbiquad: { name: 'Biquad', group: 'MusicKit', help: 'Two poles and two zeros, set by their coefficients. Kept stable. (BiquadUG)', ins: ['in'], outs: ['out'],
    knobs: [k('g', 'scale', 0, 2, 1, 0.001), k('a1', 'a1', -2, 2, 0, 0.001), k('a2', 'a2', -1, 1, 0, 0.001), k('b1', 'b1', -2, 2, 0, 0.001), k('b2', 'b2', -1, 1, 0, 0.001)], faust: (i) => `(${i.in}) : mk.biquad(${i.g}, ${i.a1}, ${i.a2}, ${i.b1}, ${i.b2})` },
  mkshaper: { name: 'Table Shaper', group: 'MusicKit', help: 'Bends a sound through a curve. Chebyshev turns a full-level sine into its third harmonic. (TablookiUG)', ins: ['in'], outs: ['out'], choice: { id: 'curve', label: 'curve', options: ['soft clip', 'Chebyshev'] },
    faust: (i, c) => `mk.tablooki(${c === 'soft clip' ? 'mk.softClip' : 'mk.chebyshev'}, ${i.in})` },
  mkmuladd: { name: 'Multiply-Add', group: 'MusicKit', help: 'in × times + add. Puts an FM index on a modulator: add 1, then wire it into freq in. (Mul1add2UG)', ins: ['in'], outs: ['out'], knobs: [k('times', 'times', 0, 10, 1, 0.001), k('plus', 'add', -10, 10, 0, 0.001)], faust: (i) => `(${i.plus}) + (${i.in}) * (${i.times})` },
  mkscaleadd: { name: 'Scale-Add', group: 'MusicKit', help: 'Mixes two signals, each with its own level. Negative turns one upside down. (Scl1add2UG, Scl2add2UG)', ins: ['a', 'b'], outs: ['out'], knobs: [k('ga', 'scale a', -2, 2, 0.5, 0.001), k('gb', 'scale b', -2, 2, 0.5, 0.001)], faust: (i) => `(${i.a}) * (${i.ga}) + (${i.b}) * (${i.gb})` },
};

export const DEFAULT_CODE = `// Arguments become inputs.
process(x) = sin(x * fold * ma.PI)
with {
  fold = hslider("fold", 1, 0.2, 8, 0.01) : si.smoo;
};`;
