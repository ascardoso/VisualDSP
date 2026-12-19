import { useCallback, useEffect, useRef, useState } from 'react';
import type { Patch } from './compile.ts';

const LIMIT = 200;
/** path: the group that was open when the edit was made, so undo can show where it happened. */
type Snap = { patch: Patch; path: string[]; key: string; shape: string };
const shapeOf = (s: Pick<Patch, 'nodes' | 'wires'>): unknown => [s.nodes.map((n) => (n.group ? [n.id, shapeOf(n.group)] : n.id)), s.wires.map((w) => w.id)];
const snap = (patch: Patch, path: string[]): Snap => ({
  patch, path,
  // What Faust reports about a Code block is derived, so it is not an edit.
  key: JSON.stringify(patch, (k, v) => (k === 'iface' || k === 'good' || k === 'error' ? undefined : v)),
  shape: JSON.stringify(shapeOf(patch)),
});

/** Adding, deleting and wiring are one step each. Drags, knob sweeps and typing become a step once they pause. */
export function useHistory(patch: Patch, path: string[], restore: (p: Patch, path: string[]) => void) {
  const now = useRef<Snap>(undefined); now.current ??= snap(patch, path);
  const saved = useRef(now.current);
  const past = useRef<Snap[]>([]), future = useRef<Snap[]>([]);
  const timer = useRef(0);
  const [can, setCan] = useState({ canUndo: false, canRedo: false });
  const refresh = () => setCan({ canUndo: past.current.length > 0 || saved.current.key !== now.current!.key, canRedo: future.current.length > 0 });

  const commit = useCallback(() => {
    clearTimeout(timer.current);
    if (saved.current.key !== now.current!.key) {
      past.current = [...past.current, saved.current].slice(-LIMIT);
      future.current = [];
      saved.current = now.current!; // only for real edits, so the place of the last edit is kept
    }
    refresh();
  }, []);

  useEffect(() => {
    const next = snap(patch, path);
    if (next.path.join() !== now.current!.path.join()) commit(); // finish edits made in the group being left
    if (next.shape !== now.current!.shape) { commit(); now.current = next; commit(); return; }
    now.current = next;
    if (next.key === saved.current.key) { saved.current = { ...next, path: saved.current.path }; return; }
    clearTimeout(timer.current);
    timer.current = window.setTimeout(commit, 400);
    refresh();
  }, [patch, path, commit]);

  const step = useCallback((from: typeof past, to: typeof past) => {
    commit();
    const s = from.current.at(-1);
    if (!s) return;
    const where = from === past ? saved.current.path : s.path;
    from.current = from.current.slice(0, -1);
    to.current = [...to.current, saved.current];
    saved.current = s;
    now.current = { ...s, path: where };
    refresh();
    restore(s.patch, where);
  }, [commit, restore]);
  const undo = useCallback(() => step(past, future), [step]);
  const redo = useCallback(() => step(future, past), [step]);

  useEffect(() => {
    const kd = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      // Text fields keep their own undo.
      if (e.target instanceof HTMLElement && e.target.matches('textarea, input:not([type=range])')) return;
      const k = e.key.toLowerCase();
      if (k !== 'z' && k !== 'y') return;
      e.preventDefault();
      if (k === 'y' || e.shiftKey) redo(); else undo();
    };
    addEventListener('keydown', kd);
    return () => removeEventListener('keydown', kd);
  }, [undo, redo]);

  return { undo, redo, ...can };
}
