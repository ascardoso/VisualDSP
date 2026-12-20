import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Background, Controls, Panel, ReactFlow, addEdge, useEdgesState, useNodesState, useReactFlow, type Connection, type Edge } from '@xyflow/react';
import { BLOCKS, DEFAULT_CODE } from './blocks.ts';
import { CodeEditor } from './CodeEditor.tsx';
import { compile, knobPath, type GNode, type Patch, type Placed, type Wire } from './compile.ts';
import { asBlock, canBeBlock, flatten, groupAt, knobsOf, ownerOf, scopeAt, titleOf, ungroupAt, updateIn, writeScope, type Tap } from './group.ts';
import { Actions, BlockNode, portsOf, type BlockData, type BlockNodeT } from './BlockNode.tsx';
import { asDesign, byName, sync, uniqueName, type Design } from './designs.ts';
import { Engine } from './engine.ts';
import { program, type OutKnob } from './export.ts';
import { useHistory } from './history.ts';
import { importFaust } from './import.ts';
import { Icon } from './Icon.tsx';
import { Keys } from './Keys.tsx';
import { isPatch, isScope, withDesign } from './origin.ts';
import { PATCHES } from './patches.ts';
import { Scope } from './Scope.tsx';

const engine = new Engine();
const STORE = 'faust-blocks';
const nodeTypes = { block: BlockNode };
const GROUPS = ['Source', 'Shape', 'Math', 'Effect', 'Patch', 'MusicKit'] as const;

type Scope = { nodes: Placed[]; wires: Wire[] };
const toNodes = (p: Scope): BlockNodeT[] => p.nodes.map(({ id, x, y, ...d }) => ({ id, type: 'block', position: { x, y }, data: d }));
const toEdges = (p: Scope): Edge[] => p.wires.map((w) => ({ id: w.id, source: w.from.node, sourceHandle: w.from.port, target: w.to.node, targetHandle: w.to.port }));
const toScope = (nodes: BlockNodeT[], edges: Edge[]): Scope => ({
  nodes: nodes.map((n) => ({ ...n.data, id: n.id, x: Math.round(n.position.x), y: Math.round(n.position.y) })),
  wires: edges.map((e) => ({ id: e.id, from: { node: e.source, port: e.sourceHandle! }, to: { node: e.target, port: e.targetHandle! } })),
});
const stored = (): Design => {
  try { const p = JSON.parse(localStorage.getItem(STORE)!); if (isPatch(p)) return asDesign(p, p.id); } catch { /* fall through */ }
  return asDesign(PATCHES[0]);
};
const DESIGNS = 'faust-blocks-designs';
const storedDesigns = (): Design[] => {
  try {
    const l = JSON.parse(localStorage.getItem(DESIGNS)!);
    if (Array.isArray(l)) return l.filter((d): d is Design => isPatch(d) && typeof d.id === 'string' && typeof d.name === 'string');
  } catch { /* fall through */ }
  return [];
};
const LIBRARY = 'faust-blocks-library';
type Saved = { name: string; data: BlockData };
const storedLibrary = (): Saved[] => {
  try {
    const l = JSON.parse(localStorage.getItem(LIBRARY)!);
    if (Array.isArray(l)) return l.filter((s) => typeof s?.name === 'string' && isScope({ nodes: [{ ...s.data, id: 'x' }], wires: [] }));
  } catch { /* fall through */ }
  return [];
};
const download = (name: string, text: string) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};

export function App() {
  const first = useRef<Patch>(undefined); first.current ??= stored();
  const [name, setName] = useState(first.current.name);
  // base holds the whole patch; nodes and edges are the part on screen, found at path.
  const [base, setBase] = useState(first.current);
  const [path, setPath] = useState<string[]>([]);
  const pathRef = useRef(path); pathRef.current = path;
  const [library, setLibrary] = useState(storedLibrary);
  const [designs, setDesigns] = useState(storedDesigns);
  const nameRef = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [nodes, setNodes, onNodesChange] = useNodesState<BlockNodeT>(toNodes(first.current));
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(toEdges(first.current));
  const [probe, setProbe] = useState<Tap | null>(null);
  const [showCode, setShowCode] = useState(false);
  const [status, setStatus] = useState('Loading Faust…');
  const [failed, setFailed] = useState('');
  const [running, setRunning] = useState(engine.ctx.state === 'running');
  const [volume, setVolume] = useState(0.7);
  const flow = useReactFlow();

  const graph = useMemo<Patch>(() => ({ ...writeScope(base, path, toScope(nodes, edges)), name }), [base, path, name, nodes, edges]);
  const graphRef = useRef(graph); graphRef.current = graph;
  const flat = useMemo(() => flatten(graph, probe), [graph, probe]);
  const flatRef = useRef(flat); flatRef.current = flat;
  const compiled = useMemo(() => compile(flat.graph, flat.probe), [flat]);
  const compiledRef = useRef(compiled); compiledRef.current = compiled;

  useEffect(() => {
    const f = () => setRunning(engine.ctx.state === 'running');
    engine.ctx.addEventListener('statechange', f);
    return () => engine.ctx.removeEventListener('statechange', f);
  }, []);

  // Recompile only when the structure changes; knobs go straight to the running DSP.
  useEffect(() => {
    setFailed('');
    if (!compiled.ok) {
      setStatus('Not playing');
      const t = setTimeout(() => engine.unload(), 300);
      return () => clearTimeout(t);
    }
    setStatus('Compiling…');
    const t = setTimeout(async () => {
      const t0 = performance.now();
      try {
        const done = await engine.load(compiledRef.current, () => {
          const g = flatRef.current.graph;
          return g.nodes.flatMap((n) => Object.entries(n.values ?? {}).map(([k, v]): [string, number] => [knobPath(g, n.id, k), v]));
        }, !!flatRef.current.probe && flatRef.current.graph.nodes.some((n) => n.id === flatRef.current.probe!.node));
        if (done) setStatus(`${compiledRef.current.poly ? '8 voices' : 'Effect'}, compiled in ${Math.round(performance.now() - t0)} ms`);
      } catch (e) { setFailed((e as Error).message); setStatus('Not playing'); }
    }, 120);
    return () => clearTimeout(t);
  }, [compiled.ok, compiled.key]);

  /** Changes one block anywhere in the patch, on screen or not. full is its path from the top. */
  const change = useCallback((full: string[], fn: (n: GNode) => Partial<GNode>) => {
    const here = pathRef.current;
    if (full.length <= here.length || here.some((id, i) => full[i] !== id)) {
      setBase((b) => ({ ...b, nodes: updateIn(b.nodes, full, (n) => ({ ...n, ...fn(n) })) }));
      return;
    }
    const [head, ...rest] = full.slice(here.length);
    setNodes((ns) => ns.map((n) => {
      if (n.id !== head) return n;
      const was: Placed = { ...n.data, id: n.id, x: 0, y: 0 };
      const { id: _i, x: _x, y: _y, ...data } = updateIn([was], [head, ...rest], (m) => ({ ...m, ...fn(m) }))[0];
      return { ...n, data };
    }));
  }, [setNodes]);
  const patch = useCallback((id: string, d: Partial<BlockData>) => change([...pathRef.current, id], () => d), [change]);
  const knob = useCallback((id: string, k: string, v: number) => {
    const block = scopeAt(graphRef.current, pathRef.current)?.nodes.find((n) => n.id === id);
    if (!block) return;
    const at = ownerOf(block, k), full = [...pathRef.current, ...at.path];
    change(full, (n) => ({ values: { ...n.values, [at.knob]: v } }));
    engine.setKnob(knobPath(flatRef.current.graph, full.join('/'), at.knob), v);
  }, [change]);
  const shown = useMemo(() => (path.length ? new Set((scopeAt(base, path) as { exposed?: string[] } | null)?.exposed) : null), [base, path]);
  const show = useCallback((ref: string, on: boolean) => {
    const toggle = (n: GNode) => ({ group: { ...n.group!, exposed: on ? [...n.group!.exposed, ref] : n.group!.exposed.filter((e) => e !== ref) } });
    change(pathRef.current, toggle);
  }, [change]);

  // Ask Faust for the ports and knobs of each Code block whose text changed.
  const inspected = useRef(new Map<string, string>());
  const codes = JSON.stringify(flat.graph.nodes.filter((n) => n.type === 'code').map((n) => [n.id, n.code, !!(n.iface || n.error)]));
  useEffect(() => {
    const t = setTimeout(() => {
      for (const [id, code, known] of JSON.parse(codes) as [string, string, boolean][]) {
        if (known && inspected.current.get(id) === code) continue;
        inspected.current.set(id, code);
        engine.inspect(code).then(
          (iface) => { if (inspected.current.get(id) === code) change(id.split('/'), () => ({ iface, good: code, error: undefined })); },
          (e: Error) => { if (inspected.current.get(id) === code) change(id.split('/'), () => ({ error: e.message })); },
        );
      }
    }, 350);
    return () => clearTimeout(t);
  }, [codes, change]);

  /** Starts from what is stored, because another tab may have changed the menu. */
  const changeDesigns = useCallback((fn: (l: Design[]) => Design[]) => {
    const was = storedDesigns(), next = fn(was);
    if (next !== was) localStorage.setItem(DESIGNS, JSON.stringify(next));
    setDesigns(next);
  }, []);
  useEffect(() => {
    const f = (e: StorageEvent) => { if (e.key === DESIGNS) setDesigns(storedDesigns()); };
    addEventListener('storage', f);
    return () => removeEventListener('storage', f);
  }, []);
  // The design on screen is kept, and so is its entry if it is in the menu.
  useEffect(() => {
    const t = setTimeout(() => { localStorage.setItem(STORE, JSON.stringify(graph)); changeDesigns((l) => sync(l, graph)); }, 300);
    return () => clearTimeout(t);
  }, [graph, changeDesigns]);

  /** Puts a whole patch on screen at the given group. */
  const display = useCallback((p: Patch, at: string[]) => {
    const s = scopeAt(p, at);
    if (!s) at = [];
    setBase(p); setPath(at); setName(p.name);
    setNodes(toNodes(s ?? p)); setEdges(toEdges(s ?? p));
  }, [setNodes, setEdges]);

  const restore = useCallback((p: Patch, at: string[]) => {
    const before = flatRef.current.graph, after = flatten(p).graph;
    const s = scopeAt(p, at);
    if (!s || at.join() !== pathRef.current.join()) display(p, at);
    else {
    setBase(p); setName(p.name);
    setEdges(toEdges(s));
    setNodes((ns) => toNodes(s).map((n) => {
      const cur = ns.find((c) => c.id === n.id);
      if (!cur || cur.data.type !== n.data.type) return n;
      // Same code: what Faust last said about it still holds.
      const same = n.data.type === 'code' && cur.data.code === n.data.code;
      return { ...cur, position: n.position, data: same ? { ...n.data, iface: cur.data.iface, good: cur.data.good, error: cur.data.error } : n.data };
    }));
    }
    inspected.current.clear();
    // Knob moves alone do not recompile, so send the old positions to the running DSP.
    const ids = (g: typeof after) => g.nodes.map((n) => n.id).filter((id) => id !== '~probe').join();
    if (ids(before) === ids(after)) for (const n of after.nodes) for (const k of knobsOf(n)) engine.setKnob(knobPath(after, n.id, k.id), k.value);
  }, [setNodes, setEdges, display]);
  const history = useHistory(graph, path, restore);

  const go = useCallback((to: string[]) => display(graphRef.current, to), [display]);
  const openGroup = useCallback((id: string) => go([...pathRef.current, id]), [go]);
  const chosen = nodes.filter((n) => n.selected);
  const groupable = chosen.filter((n) => n.data.type !== 'inlet' && n.data.type !== 'outlet');
  const one = chosen.length === 1 && chosen[0].data.group ? chosen[0] : null;
  const group = () => {
    if (!groupable.length) return;
    const id = `group-${crypto.randomUUID().slice(0, 8)}`;
    const p = groupAt(graph, path, groupable.map((n) => n.id), id);
    display(p, path);
    setNodes((ns) => ns.map((n) => ({ ...n, selected: n.id === id })));
    setTimeout(() => document.querySelector<HTMLInputElement>('.groupname')?.select(), 60);
  };
  const ungroup = () => {
    if (!one) return;
    const old = new Set(nodes.map((n) => n.id));
    display(ungroupAt(graph, path, one.id), path);
    setNodes((ns) => ns.map((n) => ({ ...n, selected: !old.has(n.id) })));
  };
  const keys = useRef({ group, ungroup }); keys.current = { group, ungroup };
  useEffect(() => {
    const kd = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'g') return;
      e.preventDefault();
      if (e.shiftKey) keys.current.ungroup(); else keys.current.group();
    };
    addEventListener('keydown', kd);
    return () => removeEventListener('keydown', kd);
  }, []);
  const keep = (l: Saved[]) => { setLibrary(l); localStorage.setItem(LIBRARY, JSON.stringify(l)); };
  const toPalette = () => {
    if (!one) return;
    const s = { name: titleOf({ ...one.data, id: one.id }), data: one.data };
    keep([...library.filter((x) => x.name !== s.name), s].sort((a, b) => a.name.localeCompare(b.name)));
  };
  const crumbs = path.map((_, i) => titleOf(scopeAt(base, path.slice(0, i))!.nodes.find((n) => n.id === path[i])!));

  const open = (p: Patch) => {
    changeDesigns((l) => sync(l, graphRef.current)); // the last edit may not be stored yet
    inspected.current.clear(); setProbe(null);
    display(p, []);
    // Blocks count towards the view only once they are measured, which takes longer for big ones.
    const fit = (tries: number) => {
      if (tries && !flow.getNodes().every((n) => n.measured?.width)) setTimeout(fit, 30, tries - 1);
      else void flow.fitView({ padding: 0.12, maxZoom: 1.25 });
    };
    // With nothing to fit, React Flow would wait and then move the first block away from where it was dropped.
    if (p.nodes.length) setTimeout(fit, 50, 30);
    else void flow.setViewport({ x: 0, y: 0, zoom: 1 });
  };
  const rename = () => { nameRef.current?.focus(); nameRef.current?.select(); };
  const designBlocks = useMemo(() => [...designs.map((d) => ({ key: `design:${d.id}`, d: d as Patch })), ...PATCHES.map((d, i) => ({ key: `example:${i}`, d }))].map(({ key, d }) => ({ key, name: d.name, usable: canBeBlock(d) })), [designs]);
  const inMenu = designs.some((d) => d.id === graph.id);
  // Points out a design just added to the palette, which may be scrolled away.
  const [added, setAdded] = useState('');
  const showAdded = useCallback((b: HTMLButtonElement | null) => b?.scrollIntoView({ block: 'center' }), []);
  const toMenu = () => {
    const free = uniqueName(name, [...storedDesigns(), ...PATCHES].map((d) => d.name));
    setName(free);
    changeDesigns((l) => byName([...l, { ...graph, id: graph.id!, name: free }]));
    setAdded(`design:${graph.id}`);
    if (!name.trim() || name === 'Untitled') setTimeout(rename);
  };
  const offMenu = () => { if (confirm(`Remove "${name}" from the menu? It stays on screen until you open something else.`)) changeDesigns((l) => l.filter((d) => d.id !== graph.id)); };
  const pick = (v: string) => {
    if (v.startsWith('example:')) return open(asDesign(PATCHES[Number(v.slice(8))]));
    const d = storedDesigns().find((x) => x.id === v);
    if (d && d.id !== graph.id) open(d);
  };
  const add = (what: string, at?: { x: number; y: number }) => {
    const saved = what.startsWith('saved:') ? library.find((s) => s.name === what.slice(6)) : undefined;
    const design = what.startsWith('example:') ? PATCHES[Number(what.slice(8))] : what.startsWith('design:') ? storedDesigns().find((d) => d.id === what.slice(7)) : undefined;
    const ready = saved ? structuredClone(saved.data) : design && asBlock(design);
    if (!ready && what.includes(':')) return;
    const type = ready ? 'group' : what;
    const box = document.querySelector('.canvas')!.getBoundingClientRect();
    const j = () => (Math.random() - 0.5) * 80;
    const position = flow.screenToFlowPosition(at ?? { x: box.x + box.width / 2 + j(), y: box.y + box.height / 2 + j() });
    const id = `${type}-${crypto.randomUUID().slice(0, 8)}`;
    setNodes((ns) => [...ns.map((n) => ({ ...n, selected: false })), { id, type: 'block', position, selected: true, data: ready ? { ...ready } : { type, ...(type === 'code' ? { code: DEFAULT_CODE } : {}) } }]);
  };
  const connect = useCallback((c: Connection) => setEdges((es) => addEdge(c, es)), [setEdges]);

  const loadFile = (accept: string, use: (f: File) => Promise<void>) => {
    const i = document.createElement('input');
    i.type = 'file'; i.accept = accept;
    i.onchange = () => { if (i.files?.[0]) use(i.files[0]).catch((e: Error) => setFailed(e.message)); };
    i.click();
  };
  const openPatch = () => loadFile('.json', async (f) => {
    let p: unknown; try { p = JSON.parse(await f.text()); } catch { /* reported below */ }
    if (!isPatch(p)) throw new Error(`${f.name} is not a Faust Blocks patch.`);
    open(asDesign(p)); // a copy of its own, even if it was saved from a design in the menu
  });
  const importDsp = () => loadFile('.dsp,.lib,.txt,.md', async (f) => {
    setFailed('');
    open(asDesign(await importFaust(await f.text(), f.name, engine.meta)));
  });
  const openAudio = () => loadFile('audio/*', async (f) => {
    try { engine.play(await engine.ctx.decodeAudioData(await f.arrayBuffer())); } catch { throw new Error(`${f.name} could not be decoded as audio.`); }
  });
  const exported = () => program(graph);
  const [native, setNative] = useState<{ state: 'building'; kind: Built['kind'] } | { state: 'done'; built: Built } | { state: 'failed'; message: string } | null>(null);
  const call = async (what: string, data: unknown) => {
    const r = await fetch(`/api/${what}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error);
    return j;
  };
  const exportFailed = (e: unknown) => setNative({ state: 'failed', message: (e as Error).message });
  const build = async (kind: Built['kind']) => {
    setNative({ state: 'building', kind });
    try { setNative({ state: 'done', built: { ...(await call(kind, graph)), kind } }); } catch (e) { exportFailed(e); }
  };
  const install = async (b: Built) => {
    try { await call(`${b.kind}/install`, { name: b.name }); setNative({ state: 'done', built: { ...b, installed: true } }); } catch (e) { exportFailed(e); }
  };
  const slug = name.toLowerCase().replace(/\W+/g, '-');

  // Mark the block with the problem, or the group on screen that contains it.
  const at = path.join('/');
  const [problems, elsewhere] = useMemo(() => {
    const here = new Map<string, string>(), pre = at ? `${at}/` : '';
    let far = '';
    const note = (id: string, text: string) => {
      if (!id.startsWith(pre)) { far ||= `Outside this group: ${text}`; return; }
      const [head, ...rest] = id.slice(pre.length).split('/');
      if (!here.has(head)) here.set(head, rest.length ? `Inside: ${text}` : text);
    };
    for (const p of compiled.problems) if (p.node) note(p.node, p.message);
    for (const n of flat.graph.nodes) if (n.error) note(n.id, n.error);
    return [here, far];
  }, [compiled, flat, at]);
  const empty = !graph.nodes.length;
  const general = empty ? '' : failed || compiled.problems.find((p) => !p.node)?.message || elsewhere;
  const actions = useMemo(() => ({ knob, patch, problems, open: openGroup, edit: setEditing, shown, show }), [knob, patch, problems, openGroup, shown, show]);
  const probed = (e: Edge) => probe?.scope === at && probe.node === e.source && probe.port === e.sourceHandle;
  const loops = new Set(compiled.feedback.flatMap((id) => flat.via.get(id) ?? []));
  // Wires to a jack that was deleted inside a group stay in the patch, so undo brings them back, but are not drawn.
  const groups = new Map(nodes.filter((n) => n.data.group).map((n) => {
    const g = { ...n.data, id: n.id }, p = portsOf(g);
    return [n.id, new Set([...p.ins, ...p.outs, ...knobsOf(g)].map((x) => x.id))];
  }));
  const exists = (node: string, port?: string | null) => groups.get(node)?.has(port!) ?? true;
  const shownEdges = edges.filter((e) => exists(e.source, e.sourceHandle) && exists(e.target, e.targetHandle)).map((e) => {
    const loop = loops.has(`${at}|${e.id}`);
    return { ...e, interactionWidth: 30, className: `${probed(e) ? 'probed' : ''}${loop ? ' loop' : ''}`, label: loop ? 'z⁻¹' : undefined };
  });
  const pn = probe && scopeAt(graph, probe.scope ? probe.scope.split('/') : [])?.nodes.find((n) => n.id === probe.node);
  const probeLabel = pn && `${titleOf(pn)}${pn.type === 'inlet' ? '' : `: ${portsOf(pn).outs.find((o) => o.id === probe!.port)?.label ?? probe!.port}`}`;
  const edited = nodes.find((n) => n.id === editing && n.data.type === 'code');
  const hasInput = flat.graph.nodes.some((n) => n.type === 'audioin');

  return (
    <Actions.Provider value={actions}>
      <div className="app">
        <header className="bar">
          <input ref={nameRef} className="name" aria-label="Design name" title="Name of this design" value={name} onChange={(e) => setName(e.target.value)} onBlur={() => { if (!name.trim()) setName('Untitled'); }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
          <button onClick={rename}>Rename</button>
          <button onClick={() => open(asDesign({ name: 'Untitled', nodes: [], wires: [] }))} title="Start an empty design. Undo brings this one back.">New</button>
          <select aria-label="Open a design" value="" onChange={(e) => pick(e.target.value)}>
            <option value="" disabled>Designs</option>
            {designs.length > 0 && <optgroup label="My designs">{designs.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</optgroup>}
            <optgroup label="Examples">{PATCHES.map((p, i) => <option key={p.name} value={`example:${i}`}>{p.name}</option>)}</optgroup>
          </select>
          {inMenu ? <button onClick={offMenu}>Remove from menu</button> : <button onClick={toMenu} title="Keep this design under Designs. Later edits are saved to it as you work.">Add to menu</button>}
          <button disabled={!history.canUndo} onClick={history.undo} title="Undo (Cmd/Ctrl+Z)">Undo</button>
          <button disabled={!history.canRedo} onClick={history.redo} title="Redo (Shift+Cmd/Ctrl+Z)">Redo</button>
          <button onClick={openPatch}>Open</button>
          <button onClick={importDsp} title="Open a Faust program. Ones exported from here come back as blocks, others as a Code block. Undo brings this design back.">Import .dsp</button>
          <button onClick={() => download(`${slug}.json`, JSON.stringify({ ...graph, id: undefined }, null, 2))}>Save</button>
          <button disabled={!compiled.ok || flat.graph.nodes.some((n) => n.error)} onClick={() => download(`${slug}.dsp`, withDesign(exported().source, graph))}>Export .dsp</button>
          {import.meta.env.DEV && ([['max', 'Export for Max'], ['au', 'Export Audio Unit'], ['vst3', 'Export VST3']] as const).map(([kind, text]) => (
            <button key={kind} disabled={!compiled.ok || native?.state === 'building' || flat.graph.nodes.some((n) => n.error)} onClick={() => build(kind)}>{native?.state === 'building' && native.kind === kind ? 'Building…' : text}</button>
          ))}
          <button aria-pressed={showCode} onClick={() => setShowCode(!showCode)}>Faust source</button>
          <span className={`status${general ? ' error' : ''}`} role="status">{general || (empty ? 'Empty design' : status)}</span>
          {hasInput && <button onClick={openAudio}>Load audio file</button>}
          <label className="vol">Volume <input type="range" min={0} max={1} step={0.01} value={volume} onChange={(e) => { const v = Number(e.target.value); setVolume(v); engine.setVolume(v); }} /></label>
          <button className="power" aria-pressed={running} onClick={() => void (running ? engine.ctx.suspend() : engine.ctx.resume())}>{running ? 'Stop audio' : 'Start audio'}</button>
        </header>
        <nav className="palette" aria-label="Blocks">
          <div className="g-patch">
            <h2>Designs</h2>
            {designBlocks.map(({ key, name, usable }) => (
              <button key={key} ref={key === added ? showAdded : undefined} className={key === added ? 'added' : undefined} onAnimationEnd={() => setAdded('')} disabled={!usable} title={usable ? `${name}: add a copy as one block` : `${name} needs an Output block first`} draggable={usable} onDragStart={(e) => e.dataTransfer.setData('block', key)} onClick={() => add(key)}><span>{name}</span><Icon type="group" /></button>
            ))}
          </div>
          {GROUPS.map((g) => (
            <div key={g} className={`g-${g.toLowerCase()}`}>
              <h2>{g}</h2>
              {Object.entries(BLOCKS).filter(([t, b]) => b.group === g && t !== 'group' && (path.length > 0 || (t !== 'inlet' && t !== 'outlet'))).map(([t, b]) => (
                <button key={t} title={b.help} draggable onDragStart={(e) => e.dataTransfer.setData('block', t)} onClick={() => add(t)}>{b.name}<Icon type={t} choice={b.choice?.options[0]} /></button>
              ))}
            </div>
          ))}
          <div className="g-patch">
            <h2>My blocks</h2>
            {library.map((s) => (
              <div className="saved" key={s.name}>
                <button title="Add a copy to the patch" draggable onDragStart={(e) => e.dataTransfer.setData('block', `saved:${s.name}`)} onClick={() => add(`saved:${s.name}`)}><span>{s.name}</span><Icon type="group" /></button>
                <button className="forget" aria-label={`Remove ${s.name} from My blocks`} title="Remove from My blocks" onClick={() => { if (confirm(`Remove "${s.name}" from My blocks? Copies already in patches stay.`)) keep(library.filter((x) => x !== s)); }}>×</button>
              </div>
            ))}
            {!library.length && <p>Group some blocks, then add the group here to reuse it.</p>}
          </div>
          <p className="about"><a href="https://github.com/ascardoso/VisualDSP" target="_blank" rel="noreferrer">Source</a>{import.meta.env.PROD && <> · <a href="./licenses.txt" target="_blank">Licenses</a></>}</p>
        </nav>
        <main className="canvas" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { const t = e.dataTransfer.getData('block'); if (t) add(t, { x: e.clientX, y: e.clientY }); }}>
          <ReactFlow key={at} nodes={nodes} edges={shownEdges} nodeTypes={nodeTypes} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onConnect={connect}
            onEdgeClick={(_, e) => setProbe({ scope: at, node: e.source, port: e.sourceHandle! })} onPaneClick={() => setProbe(null)}
            deleteKeyCode={['Backspace', 'Delete']} multiSelectionKeyCode={['Meta', 'Control', 'Shift']} fitView fitViewOptions={{ padding: 0.12, maxZoom: 1.25 }} minZoom={0.2} connectionRadius={28}>
            {empty && <Panel position="top-center" className="hint">Click a block on the left to start. Output makes it audible.</Panel>}
            <Background gap={24} size={1.5} />
            <Controls showInteractive={false} fitViewOptions={{ padding: 0.12, maxZoom: 1.25 }} />
            {path.length > 0 && (
              <Panel position="top-left" className="crumbs">
                <button onClick={() => go([])}>{name || 'Patch'}</button>
                {crumbs.map((c, i) => <span key={path[i]}>/ {i < path.length - 1 ? <button onClick={() => go(path.slice(0, i + 1))}>{c}</button> : <strong>{c}</strong>}</span>)}
              </Panel>
            )}
            {one ? (
              <Panel position="top-center" className="tools">
                <input className="groupname" aria-label="Group name" value={one.data.name ?? ''} placeholder="Group" onChange={(e) => patch(one.id, { name: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
                <button onClick={() => openGroup(one.id)}>Open</button>
                <button onClick={ungroup} title="Shift+Cmd/Ctrl+G">Ungroup</button>
                <button onClick={toPalette}>{library.some((s) => s.name === titleOf({ ...one.data, id: one.id })) ? 'Update in My blocks' : 'Add to My blocks'}</button>
              </Panel>
            ) : groupable.length > 1 && (
              <Panel position="top-center" className="tools"><button onClick={group} title="Cmd/Ctrl+G">Group {groupable.length} blocks</button></Panel>
            )}
          </ReactFlow>
          {native && native.state !== 'building' && <Exported {...{ native, install }} reveal={(b) => call('reveal', { name: b.name, kind: b.kind }).catch(exportFailed)} close={() => setNative(null)} />}
          {edited && <CodeEditor key={edited.id} code={edited.data.code ?? ''} problem={problems.get(edited.id) ?? edited.data.error} change={(code) => patch(edited.id, { code })} close={() => setEditing(null)} />}
          {showCode && <pre className="program">{compiled.ok ? exported().source : 'Fix the marked blocks to see the program.'}</pre>}
        </main>
        <footer>
          <Keys engine={engine} />
          <Scope analyser={engine.scope} label={probeLabel || null} playing={compiled.ok} />
        </footer>
      </div>
    </Actions.Provider>
  );
}

type Native = { state: 'done'; built: Built } | { state: 'failed'; message: string };
type Built = { kind: 'max' | 'au' | 'vst3'; name: string; shown?: string; type?: string; installed?: boolean; knobs: OutKnob[]; warnings: string[]; poly: boolean; usesInput: boolean };
function Exported({ native, install, reveal, close }: { native: Native; install(b: Built): void; reveal(b: Built): void; close(): void }) {
  if (native.state === 'failed') return <section className="built" aria-label="Export"><h3>Export failed</h3><pre>{native.message}</pre><button onClick={close}>Close</button></section>;
  const b = native.built, plugin = b.kind !== 'max', vst = b.kind === 'vst3', where = b.type === 'aufx' || b.type === 'effect' ? 'an audio effect' : 'an instrument';
  return (
    <section className="built" aria-label="Export">
      <h3>{plugin ? `${b.shown} plugin` : `${b.name}~`} is ready</h3>
      {!plugin && <p>Open <strong>{b.name}-demo.maxpat</strong> in Max to try it. {b.poly ? 'It plays 8 voices from MIDI.' : b.usesInput ? 'It has two audio inlets.' : ''}</p>}
      {plugin && !b.installed && <p>It is {where} in {vst ? "VST3 format, and it passed Steinberg's plugin checks. Install it to use it in REAPER, Ableton Live, Cubase and others. GarageBand and Logic need an Audio Unit instead." : 'Audio Unit format. Install it to use it in GarageBand, Logic or REAPER.'}</p>}
      {plugin && b.installed && <p role="status">Installed. Restart your music app, then look for {where} called <strong>{b.shown}</strong> under {vst ? 'VST3' : 'Audio Units'}, Faust Blocks.</p>}
      {b.warnings.map((w) => <p className="warn" key={w}>{w}</p>)}
      {b.knobs.length > 0 && <>
        <p>{plugin ? 'Knobs you can turn and automate:' : 'Messages it understands:'}</p>
        <ul>{b.knobs.map((k) => <li key={k.name}><code>{k.name} {Number(k.value.toFixed(3))}</code><span>{k.min} to {k.max}{k.unit ? ` ${k.unit}` : ''}</span></li>)}</ul>
      </>}
      {plugin && !b.installed && <button className="go" onClick={() => install(b)}>Install</button>}
      <button onClick={() => reveal(b)}>Show in Finder</button>
      <button onClick={close}>Close</button>
    </section>
  );
}
