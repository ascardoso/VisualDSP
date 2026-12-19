import type { Patch } from './compile.ts';

/** Every design has an id for life, so renaming it or undoing past it still finds its entry in the menu. */
export type Design = Patch & { id: string };
export const asDesign = (p: Patch, id: string = crypto.randomUUID()): Design => ({ ...p, id });

export const uniqueName = (name: string, taken: string[]) => {
  const base = name.trim() || 'Untitled';
  let free = base;
  for (let i = 2; taken.includes(free); i++) free = `${base} ${i}`;
  return free;
};
export const byName = (l: Design[]) => [...l].sort((a, b) => a.name.localeCompare(b.name));
/** Brings the menu entry of a design up to date. Designs that are not in the menu change nothing. */
export const sync = (l: Design[], p: Patch): Design[] => {
  const old = l.find((d) => d.id === p.id);
  if (!old) return l;
  const next = { ...p, id: old.id, name: p.name.trim() || old.name }; // the name is empty for a moment while it is retyped
  return JSON.stringify(old) === JSON.stringify(next) ? l : byName(l.map((d) => (d === old ? next : d)));
};
