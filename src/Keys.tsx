import { useEffect, useRef, useState } from 'react';
import type { Engine } from './engine.ts';

const MAP = 'awsedftgyhujkolp;';
const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.matches('textarea, select, input:not([type=range])') || t.isContentEditable);

export function Keys({ engine }: { engine: Engine }) {
  const [down, setDown] = useState<ReadonlySet<number>>(new Set());
  const [octave, setOctave] = useState(4);
  const oct = useRef(octave); oct.current = octave;
  const pointer = useRef<number | null>(null);
  const on = (p: number, v = 100) => { engine.noteOn(p, v); setDown((s) => new Set(s).add(p)); };
  const off = (p: number) => { engine.noteOff(p); setDown((s) => { const n = new Set(s); n.delete(p); return n; }); };

  useEffect(() => {
    const keys = new Map<string, number>();
    const kd = (e: KeyboardEvent) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return;
      const c = e.key.toLowerCase();
      if (c === 'z') return setOctave((o) => Math.max(1, o - 1));
      if (c === 'x') return setOctave((o) => Math.min(7, o + 1));
      const i = MAP.indexOf(c);
      if (i < 0 || keys.has(e.code)) return;
      const p = 12 * (oct.current + 1) + i;
      keys.set(e.code, p); on(p);
    };
    const ku = (e: KeyboardEvent) => { const p = keys.get(e.code); if (p !== undefined) { keys.delete(e.code); off(p); } };
    const blur = () => { keys.forEach(off); keys.clear(); };
    const up = () => { if (pointer.current !== null) off(pointer.current); pointer.current = null; };
    addEventListener('keydown', kd); addEventListener('keyup', ku); addEventListener('blur', blur);
    addEventListener('pointerup', up); addEventListener('pointercancel', up);
    return () => { removeEventListener('keydown', kd); removeEventListener('keyup', ku); removeEventListener('blur', blur); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); };
  }, [engine]);

  const [device, setDevice] = useState(''), [midiNote, setMidiNote] = useState('');
  const access = useRef<MIDIAccess | null>(null);
  const connect = async () => {
    if (!navigator.requestMIDIAccess) return setMidiNote('This browser has no MIDI support. Open this page in Chrome to use a MIDI keyboard.');
    setMidiNote('');
    try {
      // Ask once: a second access object would play every note twice.
      const m = (access.current ??= await navigator.requestMIDIAccess());
      const bind = () => {
        m.inputs.forEach((inp) => { inp.onmidimessage = (e) => { const [s, p, v] = e.data!; if ((s & 0xf0) === 0x90 && v) on(p, v); else if ((s & 0xf0) === 0x80 || (s & 0xf0) === 0x90) off(p); }; });
        const names = [...m.inputs.values()].filter((x) => x.state === 'connected').map((x) => x.name ?? 'keyboard');
        setDevice(names[0] ?? '');
        setMidiNote(names.length ? '' : 'No MIDI keyboard found. Plug one in and it will connect by itself.');
      };
      m.onstatechange = bind; bind();
    } catch (e) {
      setMidiNote((e as Error).name === 'NotAllowedError' || (e as Error).name === 'SecurityError'
        ? 'MIDI access was blocked. Allow it in the browser\u2019s settings for this page, then click Connect MIDI again.'
        : 'Could not connect to MIDI. Click Connect MIDI to try again.');
    }
  };

  const base = 12 * octave, whites: number[] = [];
  for (let p = base; p <= base + 36; p++) if (![1, 3, 6, 8, 10].includes(p % 12)) whites.push(p);
  const key = (p: number, cls: string, style?: React.CSSProperties) => (
    <button key={p} tabIndex={-1} aria-label={`Note ${p}`} className={`${cls}${down.has(p) ? ' down' : ''}`} style={style}
      onPointerDown={(e) => { e.currentTarget.releasePointerCapture(e.pointerId); pointer.current = p; on(p); }}
      onPointerEnter={() => { if (pointer.current !== null && pointer.current !== p) { off(pointer.current); pointer.current = p; on(p); } }}>
      {cls === 'white' && MAP[p - 12 * (octave + 1)]}{cls === 'black' && MAP[p - 12 * (octave + 1)]}
    </button>
  );
  return (
    <section className="keys">
      <div className="keys-head">
        <span role="status">{midiNote || 'Play with A–; on your keyboard'}</span>
        <span><button onClick={() => setOctave(Math.max(1, octave - 1))}>Octave down (Z)</button> <button onClick={() => setOctave(Math.min(7, octave + 1))}>Octave up (X)</button> <button onClick={connect}>{device ? `MIDI: ${device}` : 'Connect MIDI'}</button></span>
      </div>
      <div className="piano">
        {whites.map((p) => key(p, 'white'))}
        {whites.slice(0, -1).map((p, i) => (![4, 11].includes(p % 12) ? key(p + 1, 'black', { left: `${((i + 1) / whites.length) * 100}%`, width: `${60 / whites.length}%` }) : null))}
      </div>
    </section>
  );
}
