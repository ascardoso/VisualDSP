import type { Patch, Wire } from './compile.ts';

const w = (s: string): Wire[] => s.trim().split(/\s*\n\s*/).map((l) => {
  const [a, b] = l.split('>').map((p) => { const [node, port] = p.trim().split('.'); return { node, port }; });
  return { id: l.replace(/\s/g, ''), from: a, to: b };
});

export const PATCHES: Patch[] = [
  {
    name: 'Poly synth',
    nodes: [
      { id: 'note', type: 'note', x: 0, y: 140 },
      { id: 'det', type: 'transpose', x: 200, y: 0, values: { semi: 0.09 } },
      { id: 'o1', type: 'osc', x: 420, y: 0 },
      { id: 'o2', type: 'osc', x: 420, y: 150 },
      { id: 'fenv', type: 'adsr', x: 200, y: 310, values: { a: 0.004, d: 0.5, s: 0.15, r: 0.4 } },
      { id: 'rng', type: 'range', x: 420, y: 320, values: { lo: 250, hi: 4200 } },
      { id: 'flt', type: 'filter', x: 640, y: 100, values: { q: 2.5 } },
      { id: 'aenv', type: 'adsr', x: 640, y: 320, values: { a: 0.005, d: 0.4, s: 0.6, r: 0.5 } },
      { id: 'vca', type: 'amp', x: 860, y: 140 },
      { id: 'lvl', type: 'amp', x: 1080, y: 140, values: { level: 0.18 } },
      { id: 'vm', type: 'voicemix', x: 1300, y: 140 },
      { id: 'echo', type: 'delay', x: 1520, y: 270, values: { ms: 330 } },
      { id: 'fb', type: 'amp', x: 1520, y: 420, values: { level: 0.4 } },
      { id: 'mx', type: 'mix', x: 1740, y: 140, values: { blend: 0.25 } },
      { id: 'out', type: 'output', x: 1960, y: 150 },
    ],
    wires: w(`note.pitch > o2.hz
      note.pitch > det.pitch
      det.pitch > o1.hz
      note.gate > fenv.gate
      note.gate > aenv.gate
      o1.out > flt.in
      o2.out > flt.in
      fenv.out > rng.in
      rng.out > flt.cutoff
      flt.out > vca.in
      aenv.out > vca.level
      vca.out > lvl.in
      lvl.out > vm.L
      vm.L > mx.dry
      vm.L > echo.in
      echo.out > fb.in
      fb.out > echo.in
      echo.out > mx.wet
      mx.out > out.L`),
  },
  {
    name: 'Dub echo',
    nodes: [
      { id: 'in', type: 'audioin', x: 0, y: 60 },
      { id: 'dl', type: 'delay', x: 240, y: 180, values: { ms: 375 } },
      { id: 'flt', type: 'filter', x: 460, y: 180, choice: 'bandpass', values: { cutoff: 900, q: 0.7 } },
      { id: 'sat', type: 'drive', x: 680, y: 180, values: { amount: 1.5 } },
      { id: 'fb', type: 'amp', x: 460, y: 370, values: { level: 0.6 } },
      { id: 'mx', type: 'mix', x: 900, y: 40, values: { blend: 0.4 } },
      { id: 'rv', type: 'reverb', x: 900, y: 220, values: { size: 0.85 } },
      { id: 'out', type: 'output', x: 1130, y: 90 },
    ],
    wires: w(`in.L > dl.in
      in.L > mx.dry
      dl.out > flt.in
      flt.out > sat.in
      sat.out > fb.in
      fb.out > dl.in
      sat.out > mx.wet
      sat.out > rv.L
      mx.out > out.L
      mx.out > out.R
      rv.L > out.L
      rv.R > out.R`),
  },
  {
    name: 'Code wavefolder',
    nodes: [
      { id: 'note', type: 'note', x: 0, y: 120 },
      { id: 'osc', type: 'osc', x: 220, y: 0, choice: 'sine' },
      { id: 'env', type: 'adsr', x: 220, y: 170, values: { a: 0.01, d: 1.2, s: 0.3, r: 0.6 } },
      { id: 'fold', type: 'code', x: 450, y: 0, code: `// Wavefolder: env opens the folds.
process(x, env) = sin(x * depth * ma.PI) * env
with {
  depth = 0.2 + env * folds;
  folds = hslider("folds", 2.5, 0, 8, 0.01) : si.smoo;
};` },
      { id: 'lvl', type: 'amp', x: 830, y: 60, values: { level: 0.25 } },
      { id: 'vm', type: 'voicemix', x: 1050, y: 60 },
      { id: 'rv', type: 'reverb', x: 1230, y: 170 },
      { id: 'out', type: 'output', x: 1460, y: 70 },
    ],
    wires: w(`note.pitch > osc.hz
      note.gate > env.gate
      osc.out > fold.x
      env.out > fold.env
      fold.out > lvl.in
      lvl.out > vm.L
      vm.L > out.L
      vm.R > out.R
      vm.L > rv.L
      rv.L > out.L
      rv.R > out.R`),
  },
  {
    name: 'MusicKit wave',
    nodes: [
      { id: 'note', type: 'note', x: 0, y: 60 },
      { id: 'env', type: 'mkar', x: 220, y: 120, values: { a: 0.01, r: 0.6 } },
      { id: 'osc', type: 'mkosc', x: 440, y: 0, choice: 'saw' },
      { id: 'br', type: 'mkbright', x: 660, y: 40, values: { b: 0.4 } },
      { id: 'lvl', type: 'amp', x: 880, y: 40, values: { level: 0.4 } },
      { id: 'vm', type: 'voicemix', x: 1100, y: 40 },
      { id: 'out', type: 'output', x: 1320, y: 40 },
    ],
    wires: w(`note.gate > env.gate
      note.vel > env.level
      note.pitch > osc.hz
      env.out > osc.amp
      osc.out > br.in
      br.out > lvl.in
      lvl.out > vm.L
      vm.L > out.L`),
  },
  {
    name: 'MusicKit FM',
    nodes: [
      { id: 'note', type: 'note', x: 0, y: 140 },
      { id: 'menv', type: 'mkar', x: 220, y: 0, values: { a: 0.005, r: 0.9 } },
      { id: 'cenv', type: 'mkar', x: 220, y: 270, values: { a: 0.005, r: 0.7 } },
      { id: 'mod', type: 'mkosc', x: 440, y: 0, values: { ratio: 2 } },
      { id: 'idx', type: 'mkmuladd', x: 660, y: 0, values: { times: 2, plus: 1 } },
      { id: 'car', type: 'mkosc', x: 880, y: 120 },
      { id: 'lvl', type: 'amp', x: 1100, y: 140, values: { level: 0.35 } },
      { id: 'vm', type: 'voicemix', x: 1320, y: 140 },
      { id: 'out', type: 'output', x: 1540, y: 140 },
    ],
    wires: w(`note.gate > menv.gate
      note.gate > cenv.gate
      note.vel > cenv.level
      note.pitch > mod.hz
      menv.out > mod.amp
      mod.out > idx.in
      idx.out > car.fm
      note.pitch > car.hz
      cenv.out > car.amp
      car.out > lvl.in
      lvl.out > vm.L
      vm.L > out.L`),
  },
  {
    name: 'MusicKit pluck',
    nodes: [
      { id: 'note', type: 'note', x: 0, y: 100 },
      { id: 'noise', type: 'mknoise', x: 220, y: 0 },
      { id: 'tune', type: 'mktune', x: 220, y: 190 },
      { id: 'burst', type: 'mkswitch', x: 440, y: 0 },
      { id: 'str', type: 'mkdelay', x: 660, y: 0 },
      { id: 'ap', type: 'mkallpass', x: 880, y: 0 },
      { id: 'soft', type: 'mkonezero', x: 880, y: 250 },
      { id: 'damp', type: 'mkar', x: 440, y: 270, values: { a: 0.002, r: 0.3, level: 0.996 } },
      { id: 'decay', type: 'amp', x: 660, y: 250 },
      { id: 'lvl', type: 'amp', x: 1100, y: 0, values: { level: 0.5 } },
      { id: 'vm', type: 'voicemix', x: 1320, y: 0 },
      { id: 'out', type: 'output', x: 1540, y: 0 },
    ],
    wires: w(`note.pitch > tune.hz
      note.gate > burst.trigger
      note.vel > burst.ga
      noise.out > burst.a
      tune.length > burst.n
      burst.out > str.in
      tune.length > str.n
      str.out > ap.in
      tune.tune > ap.c
      ap.out > soft.in
      soft.out > decay.in
      note.gate > damp.gate
      damp.out > decay.level
      decay.out > str.in
      ap.out > lvl.in
      lvl.out > vm.L
      vm.L > out.L`),
  },
];
