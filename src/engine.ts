import { FaustCompiler, FaustMonoDspGenerator, FaustPolyDspGenerator, LibFaust, instantiateFaustModule, type FaustMonoAudioWorkletNode, type FaustPolyAudioWorkletNode } from '@grame/faustwasm';
import FaustModule from '@grame/faustwasm/libfaust-wasm/libfaust-wasm.mjs';
import wasmUrl from '@grame/faustwasm/libfaust-wasm/libfaust-wasm.wasm?url';
import dataUrl from '@grame/faustwasm/libfaust-wasm/libfaust-wasm.data?url';
import { inspectSource, readIface, type Compiled, type Iface } from './compile.ts';

type Live = { node: FaustMonoAudioWorkletNode | FaustPolyAudioWorkletNode; fade: GainNode; split: ChannelSplitterNode; poly: boolean; params: string[] };
const FADE = 0.03;

export class Engine {
  readonly ctx = new AudioContext({ latencyHint: 'interactive' });
  readonly scope = new AnalyserNode(this.ctx, { fftSize: 4096, smoothingTimeConstant: 0.6 });
  private master = new GainNode(this.ctx, { gain: 0.7 });
  private input = new GainNode(this.ctx);
  private source?: AudioBufferSourceNode;
  private live?: Live;
  private held = new Map<number, number>();
  private compiler: Promise<FaustCompiler>;
  private serial = 0;
  private count = 0;

  constructor() {
    this.master.connect(this.ctx.destination);
    this.compiler = instantiateFaustModule(FaustModule as never, { wasm: wasmUrl, data: dataUrl }).then((m) => new FaustCompiler(new LibFaust(m)));
    this.play(drumLoop(this.ctx));
  }

  ready = () => this.compiler.then(() => undefined);
  setVolume(v: number) { this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02); }

  play(buffer: AudioBuffer) {
    this.source?.stop();
    this.source?.disconnect();
    this.source = new AudioBufferSourceNode(this.ctx, { buffer, loop: true });
    this.source.connect(this.input);
    this.source.start();
  }

  inspect = async (code: string): Promise<Iface> => readIface(code, (await this.meta(code)) as never);

  /** Faust's own description of some code: its jacks and its sliders. */
  meta = async (code: string): Promise<unknown> => {
    const faust = await this.compiler;
    const gen = new FaustMonoDspGenerator();
    let made;
    try { made = await gen.compile(faust, `inspect${this.count++}`, inspectSource(code), '-ftz 2'); }
    catch (e) { throw new Error(tidy(faust.getErrorMessage() || String(e))); }
    if (!made) throw new Error(tidy(faust.getErrorMessage()));
    return gen.getMeta();
  };

  /** Compiles beside the running patch, then crossfades to it. Returns false if a newer call overtook this one. */
  async load(c: Compiled, knobs: () => [string, number][], probing: boolean): Promise<boolean> {
    const mine = ++this.serial;
    const faust = await this.compiler;
    if (mine !== this.serial) return false;
    const name = `patch${this.count++}`;
    let node: Live['node'] | null = null;
    try {
      if (c.poly) {
        const gen = new FaustPolyDspGenerator();
        if (await gen.compile(faust, name, c.source, '-ftz 2')) node = await gen.createNode(this.ctx, 8, name);
      } else {
        const gen = new FaustMonoDspGenerator();
        if (await gen.compile(faust, name, c.source, '-ftz 2')) node = await gen.createNode(this.ctx, name);
      }
    } catch (e) { throw new Error(tidy(faust.getErrorMessage() || String(e))); }
    if (!node) throw new Error(tidy(faust.getErrorMessage() || 'Faust could not compile this patch.'));
    if (mine !== this.serial) { node.destroy(); return false; }

    const split = new ChannelSplitterNode(this.ctx, { numberOfOutputs: 3 });
    const stereo = new ChannelMergerNode(this.ctx, { numberOfInputs: 2 });
    const fade = new GainNode(this.ctx, { gain: 0 });
    node.connect(split);
    split.connect(stereo, 0, 0);
    split.connect(stereo, 1, 1);
    stereo.connect(fade).connect(this.master);
    if (c.usesInput) this.input.connect(node);
    const old = this.live;
    old?.split.disconnect(this.scope);
    split.connect(this.scope, probing ? 2 : 0); // the picked wire, or the left output
    this.live = { node, fade, split, poly: c.poly, params: node.getParams() };
    for (const [path, v] of knobs()) this.setKnob(path, v);
    if (c.poly) for (const [p, v] of this.held) (node as FaustPolyAudioWorkletNode).keyOn(0, p, v);
    const t = this.ctx.currentTime;
    fade.gain.setValueAtTime(0, t);
    fade.gain.linearRampToValueAtTime(1, t + FADE);
    if (old) this.retire(old);
    return true;
  }

  private retire(l: Live) {
    const t = this.ctx.currentTime;
    l.fade.gain.cancelScheduledValues(t);
    l.fade.gain.setValueAtTime(l.fade.gain.value, t);
    l.fade.gain.linearRampToValueAtTime(0, t + FADE);
    setTimeout(() => {
      try { this.input.disconnect(l.node); } catch { /* was not an effect */ }
      l.fade.disconnect();
      l.node.disconnect();
      l.node.destroy();
    }, FADE * 1000 + 50);
  }

  /** Silences the patch while it has errors. */
  unload() {
    this.serial++;
    if (this.live) this.retire(this.live);
    this.live = undefined;
  }

  setKnob(suffix: string, v: number) {
    const l = this.live;
    for (const p of l?.params ?? []) if (p.endsWith(suffix)) l!.node.setParamValue(p, v);
  }
  noteOn(pitch: number, vel: number) {
    void this.ctx.resume();
    if (this.held.has(pitch)) return;
    this.held.set(pitch, vel);
    if (this.live?.poly) (this.live.node as FaustPolyAudioWorkletNode).keyOn(0, pitch, vel);
  }
  noteOff(pitch: number) {
    if (!this.held.delete(pitch)) return;
    if (this.live?.poly) (this.live.node as FaustPolyAudioWorkletNode).keyOff(0, pitch, 0);
  }
}

/** Code block errors count lines from the user's first line; two wrapper lines come before it. */
const tidy = (s: string) => s.replace(/^(?:Error:\s*)?inspect\d+:(\d+)\s*:\s*ERROR\s*:\s*/, (_m, n) => `Line ${Number(n) - 2}: `).replace(/^Error:\s*/, '').replace(/\S*\.dsp\s*:\s*\d+\s*:\s*/g, '').replace(/^ERROR\s*:\s*/, '').trim() || 'Faust could not compile this.';

/** Two bars of drums at 120 bpm, synthesized so the app ships no samples. */
function drumLoop(ctx: AudioContext) {
  const sr = ctx.sampleRate, step = sr / 8, buf = ctx.createBuffer(1, sr * 4, sr), y = buf.getChannelData(0);
  const hit = (at: number, len: number, f: (t: number) => number) => {
    for (let i = 0, o = Math.round(at * step); i < len * sr; i++) y[(o + i) % y.length] += f(i / sr);
  };
  for (const s of [0, 7, 10, 16, 23, 26, 29]) hit(s, 0.3, (t) => 0.75 * Math.sin(2 * Math.PI * (48 * t + 5 * (1 - Math.exp(-t * 35)))) * Math.exp(-t * 11));
  for (const s of [4, 12, 20, 28, 31]) hit(s, 0.2, (t) => (0.35 * (Math.random() * 2 - 1) + 0.25 * Math.sin(2 * Math.PI * 190 * t)) * Math.exp(-t * 22));
  for (let s = 0; s < 32; s += 2) hit(s, 0.05, (t) => 0.13 * (Math.random() * 2 - 1) * Math.exp(-t * 90));
  return buf;
}
