import { useEffect, useRef, useState } from 'react';

export function Scope({ analyser, label, playing }: { analyser: AnalyserNode; label: string | null; playing: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const read = useRef<HTMLSpanElement>(null);
  const [mode, setMode] = useState<'wave' | 'spectrum'>('wave');
  useEffect(() => {
    const cv = ref.current!, g = cv.getContext('2d')!;
    const t = new Float32Array(analyser.fftSize), f = new Float32Array(analyser.frequencyBinCount);
    let raf = 0;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const r = devicePixelRatio, W = (cv.width = cv.clientWidth * r), H = (cv.height = cv.clientHeight * r);
      g.clearRect(0, 0, W, H);
      if (!playing) { read.current!.textContent = ''; return; }
      g.strokeStyle = getComputedStyle(cv).color;
      g.lineWidth = 1.5 * r;
      g.beginPath();
      analyser.getFloatTimeDomainData(t);
      let lo = Infinity, hi = -Infinity;
      for (const v of t) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
      if (mode === 'wave') {
        // Autoscale, so a 0–1 envelope and a pitch in Hz are both readable.
        const top = Math.max(hi, 0), bot = Math.min(lo, 0), span = Math.max(top - bot, 0.02) * 1.15, mid = (top + bot) / 2, n = t.length / 2;
        let s = 0;
        const level = (lo + hi) / 2;
        for (let i = 1; i < n; i++) if (t[i - 1] < level && t[i] >= level) { s = i; break; }
        for (let i = 0; i < n; i++) g.lineTo((i / (n - 1)) * W, H / 2 - ((t[s + i] - mid) / span) * H);
      } else {
        analyser.getFloatFrequencyData(f);
        const sr = analyser.context.sampleRate, n = f.length;
        for (let x = 0; x <= W; x += r) {
          const a = Math.floor(((20 * 1000 ** (x / W)) / (sr / 2)) * n), b = Math.max(a + 1, Math.floor(((20 * 1000 ** ((x + r) / W)) / (sr / 2)) * n));
          let db = -110;
          for (let i = a; i < b && i < n; i++) db = Math.max(db, f[i]);
          g.lineTo(x, H - ((db + 110) / 110) * H);
        }
      }
      g.stroke();
      const fmt = (v: number) => (Math.abs(v) >= 100 ? v.toFixed(1) : v.toFixed(3));
      read.current!.textContent = hi - lo < 1e-4 * Math.max(1, Math.abs(hi)) ? fmt(hi) : `${fmt(lo)} to ${fmt(hi)}`;
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, [analyser, mode, playing]);
  return (
    <section className="scope">
      <div className="scope-head">
        <span>{label ?? 'Output'}</span><span ref={read} className="val" />
        <button onClick={() => setMode(mode === 'wave' ? 'spectrum' : 'wave')}>{mode === 'wave' ? 'Show spectrum' : 'Show wave'}</button>
      </div>
      <canvas ref={ref} />
      {!label && <p className="hint">Click any wire between two blocks to see its signal here.</p>}
    </section>
  );
}
