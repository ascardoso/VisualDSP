import { createContext, memo, useContext, useEffect, useRef } from 'react';
import { Handle, Position, useNodeConnections, useReactFlow, useUpdateNodeInternals, type Node, type NodeProps } from '@xyflow/react';
import { BLOCKS } from './blocks.ts';
import { Icon } from './Icon.tsx';
import { insOf, outsOf, type GNode, type Sub } from './compile.ts';
import { jacksOf, knobsOf, titleOf, type Face, type Jack } from './group.ts';

export type BlockData = Omit<GNode, 'id'> & Record<string, unknown>;
export type BlockNodeT = Node<BlockData, 'block'>;
export const Actions = createContext<{ knob(id: string, knob: string, v: number): void; patch(id: string, d: Partial<BlockData>): void; problems: Map<string, string>; open(id: string): void; /** Shows a Code block's text in the large editor. */ edit(id: string): void; /** Inside a group: the knobs shown on it. */ shown: Set<string> | null; show(ref: string, on: boolean): void }>(null!);

export const portsOf = (n: GNode): { ins: Jack[]; outs: Jack[] } => {
  if (n.group) return { ins: jacksOf(n.group as Sub, 'inlet'), outs: jacksOf(n.group as Sub, 'outlet') };
  const plain = (p: string) => ({ id: p, label: p });
  return { ins: insOf(n).map(plain), outs: outsOf(n).map(plain) };
};

function KnobRow({ node, kb }: { node: string; kb: Face }) {
  const { knob, shown, show } = useContext(Actions);
  const { value, jack } = kb;
  const ref = `${node}/${kb.id}`, isShown = !!shown?.has(ref);
  const wired = useNodeConnections({ id: node, handleType: 'target', handleId: kb.id }).length > 0;
  const lo = kb.log ? Math.max(kb.min, 0.001, kb.min || kb.max / 1e4) : kb.min;
  const pos = kb.log ? Math.log(Math.max(value, lo) / lo) / Math.log(kb.max / lo) : (value - kb.min) / (kb.max - kb.min);
  const at = (p: number) => {
    const raw = kb.log ? (p <= 0 ? kb.min : lo * (kb.max / lo) ** p) : kb.min + p * (kb.max - kb.min);
    return Math.min(kb.max, Math.max(kb.min, Number((Math.round(raw / kb.step) * kb.step).toFixed(6))));
  };
  const text = value >= 1000 ? value.toFixed(0) : value >= 100 ? value.toFixed(1) : String(Number(value.toFixed(3)));
  return (
    <div className={`row knob${wired ? ' wired' : ''}`}>
      {jack && <Handle type="target" position={Position.Left} id={kb.id} />}
      <label htmlFor={`${node}-${kb.id}`} title={kb.label}>{kb.label}</label>
      <span className="val">{wired ? 'wired' : `${text}${kb.unit ? ` ${kb.unit}` : ''}`}</span>
      {shown && <button className="show nodrag" aria-pressed={isShown} disabled={wired} aria-label={`Show ${kb.label} on the group`} title={wired ? 'A wired knob cannot be shown on the group' : isShown ? 'Shown on the group. Click to hide.' : 'Show on the group'} onClick={() => show(ref, !isShown)} />}
      <input id={`${node}-${kb.id}`} className="nodrag" type="range" min={0} max={1} step={0.0005} value={pos} disabled={wired} title="Double-click to reset"
        onChange={(e) => knob(node, kb.id, at(Number(e.target.value)))} onDoubleClick={() => knob(node, kb.id, kb.init)} />
    </div>
  );
}

export const BlockNode = memo(({ id, data, selected }: NodeProps<BlockNodeT>) => {
  const { patch, problems, open, edit } = useContext(Actions);
  const { deleteElements } = useReactFlow();
  const b = BLOCKS[data.type];
  const g: GNode = { ...data, id };
  const { ins, outs } = portsOf(g);
  const knobs = knobsOf(g);
  const io = data.type === 'inlet' || data.type === 'outlet';
  const title = data.group ? titleOf(g) : b.name;
  const ports = [...ins, { id: '|' }, ...outs].map((p) => p.id).join();
  const remeasure = useUpdateNodeInternals();
  const measured = useRef(ports);
  useEffect(() => {
    if (measured.current === ports) return; // React Flow measures new blocks itself
    measured.current = ports;
    remeasure(id);
  }, [id, ports, remeasure]);
  const problem = problems.get(id) ?? data.error;
  return (
    <div className={`block g-${b.group.toLowerCase()} t-${data.type}${selected ? ' selected' : ''}${problem ? ' bad' : ''}`}>
      <button className="remove nodrag" aria-label={`Delete ${title}`} title="Delete block" onClick={() => void deleteElements({ nodes: [{ id }] })}>
        <svg viewBox="0 0 10 10" width="8" height="8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M1.5 1.5L8.5 8.5M8.5 1.5L1.5 8.5" /></svg>
      </button>
      <header title={b.help} onDoubleClick={data.group ? () => open(id) : data.type === 'code' ? () => edit(id) : undefined}><span>{title}</span><Icon type={data.type} choice={data.choice ?? b.choice?.options[0]} /></header>
      {(ins.length > 0 || outs.length > 0) && (
        <div className="ports">
          <div>{ins.map((p) => <div className="row" key={p.id}><Handle type="target" position={Position.Left} id={p.id} />{!io && p.label}</div>)}</div>
          <div>{outs.map((p) => <div className="row out" key={p.id}>{!io && p.label}<Handle type="source" position={Position.Right} id={p.id} /></div>)}</div>
        </div>
      )}
      {io && <input className="nodrag jackname" aria-label="Jack name" placeholder={b.name} value={data.name ?? ''} onChange={(e) => patch(id, { name: e.target.value })} />}
      {b.choice && (
        <select className="nodrag" aria-label={b.choice.label} value={data.choice ?? b.choice.options[0]} onChange={(e) => patch(id, { choice: e.target.value })}>
          {b.choice.options.map((o) => <option key={o}>{o}</option>)}
        </select>
      )}
      {data.type === 'code' && (
        <textarea className="nodrag nowheel nopan" aria-label="Faust code" spellCheck={false} value={data.code ?? ''} rows={Math.min(16, Math.max(6, (data.code ?? '').split('\n').length))}
          onChange={(e) => patch(id, { code: e.target.value })} />
      )}
      {data.type === 'code' && <button className="enter nodrag" onClick={() => edit(id)}>Open large editor</button>}
      {knobs.map((kb) => <KnobRow key={kb.id} node={id} kb={kb} />)}
      {data.group && <button className="enter nodrag" onClick={() => open(id)}>Open</button>}
      {problem && <p className="problem">{problem}</p>}
    </div>
  );
});
