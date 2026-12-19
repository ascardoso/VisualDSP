// A ready-to-play Max patch around an exported external.
import type { Program } from './export.ts';

type Box = { box: Record<string, unknown> };
export function maxpat(name: string, p: Program): string {
  const boxes: Box[] = [], lines: unknown[] = [];
  let n = 0;
  const box = (maxclass: string, text: string | null, x: number, y: number, w: number, h: number, ins: number, outs: string[], extra = {}) => {
    const id = `obj-${++n}`;
    boxes.push({ box: { id, maxclass, ...(text === null ? {} : { text }), patching_rect: [x, y, w, h], numinlets: ins, numoutlets: outs.length, outlettype: outs, ...extra } });
    return id;
  };
  const wire = (a: string, o: number, b: string, i: number) => lines.push({ patchline: { source: [a, o], destination: [b, i] } });
  const obj = (text: string, x: number, y: number, ins: number, outs: string[], w = Math.max(50, text.length * 7 + 10)) => box('newobj', text, x, y, w, 22, ins, outs);
  const note = (text: string, x: number, y: number, w = 320) => box('comment', text, x, y, w, 20, 1, []);

  const top = 110, perRow = 6, rows = Math.max(1, Math.ceil(p.knobs.length / perRow));
  // Wide enough for the longest "prepend <name>" box.
  const col = Math.max(130, ...p.knobs.map((k) => (k.name.length + 8) * 7 + 25));
  const y = top + rows * 110 + 30;
  const audioIns = p.usesInput ? 2 : 0;
  const ext = obj(`${name}~`, 30, y + 60, Math.max(1, audioIns), ['signal', 'signal', ...(p.poly ? ['int'] : []), 'list'], 220);
  note(`${name}~ was made with Faust Blocks. Click the speaker to start.`, 30, 15, 480);

  p.knobs.forEach((k, i) => {
    const x = 30 + (i % perRow) * col, ky = top + Math.floor(i / perRow) * 110;
    note(`${k.name}${k.unit ? ` (${k.unit})` : ''}`, x, ky - 22, col - 5);
    const init = obj(`loadmess ${Number(k.value.toFixed(6))}`, x, ky, 1, ['']);
    const num = box('flonum', null, x, ky + 28, 70, 22, 1, ['', 'bang'], { minimum: k.min, maximum: k.max, parameter_enable: 0 });
    const pre = obj(`prepend ${k.name}`, x, ky + 56, 1, ['']);
    wire(init, 0, num, 0); wire(num, 0, pre, 0); wire(pre, 0, ext, 0);
  });

  const kx = 30 + Math.min(perRow, Math.max(3, p.knobs.length)) * col + 30;
  if (p.poly) {
    note('Play here, or connect a MIDI keyboard.', kx, top - 22);
    const keys = box('kslider', null, kx, top, 336, 53, 2, ['int', 'int'], { mode: 1, parameter_enable: 0 });
    const midi = obj('notein', kx, top + 65, 1, ['int', 'int', 'int']);
    const pack = obj('pack 0 0', kx + 120, top + 65, 2, ['']);
    const pre = obj('prepend midievent 144', kx + 120, top + 95, 1, ['']);
    for (const s of [keys, midi]) { wire(s, 1, pack, 1); wire(s, 0, pack, 0); }
    wire(pack, 0, pre, 0); wire(pre, 0, ext, 0);
  }
  if (p.usesInput) {
    note('Test loop. Replace it with your own signal.', kx, top - 22);
    obj(`buffer~ ${name}-loop drumLoop.aif`, kx, top, 1, ['float', 'bang']);
    const go = obj('loadmess startloop', kx, top + 32, 1, ['']);
    const one = obj('sig~ 1', kx + 140, top + 32, 1, ['signal']);
    const play = obj(`groove~ ${name}-loop @loop 1`, kx, top + 64, 3, ['signal', 'signal']);
    wire(go, 0, play, 0); wire(one, 0, play, 0); wire(play, 0, ext, 0); wire(play, 0, ext, 1);
  }
  const vol = box('gain~', null, 30, y + 100, 24, 110, 1, ['signal', ''], { parameter_enable: 0 });
  const volR = box('gain~', null, 137, y + 100, 24, 110, 1, ['signal', ''], { parameter_enable: 0 });
  const loud = obj('loadmess 110', 180, y + 100, 1, ['']);
  const dac = box('ezdac~', null, 60, y + 225, 45, 45, 2, []);
  wire(loud, 0, vol, 0); wire(vol, 1, volR, 0);
  wire(ext, 0, vol, 0); wire(ext, 1, volR, 0); wire(vol, 0, dac, 0); wire(volR, 0, dac, 1);

  return JSON.stringify({ patcher: { fileversion: 1, appversion: { major: 8, minor: 6, revision: 5, architecture: 'x64', modernui: 1 }, classnamespace: 'box', rect: [80, 100, kx + 400, y + 330], default_fontsize: 12, default_fontname: 'Arial', boxes, lines } }, null, 1);
}
