// The block library. Each block is data plus a function that returns a Faust expression.
// Every knob also has a jack: a wire into it replaces the knob value.
export type Knob = { id: string; label: string; min: number; max: number; init: number; step: number; unit?: string; log?: boolean };
export type Choice = { id: string; label: string; options: string[] };
export type Block = {
  name: string;
  group: 'Source' | 'Shape' | 'Math' | 'Effect' | 'Patch';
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
};

export const DEFAULT_CODE = `// Arguments become inputs.
process(x) = sin(x * fold * ma.PI)
with {
  fold = hslider("fold", 1, 0.2, 8, 0.01) : si.smoo;
};`;
