import { iconOf } from './icons.ts';

const LOOK = { fill: { fill: 'currentColor', stroke: 'none' }, both: { fill: 'currentColor' }, dash: { strokeDasharray: '1 3' } };

export const Icon = ({ type, choice }: { type: string; choice?: string }) => (
  <svg className="icon" viewBox="0 0 24 16" width="24" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {iconOf(type, choice).map((s) => <path key={s.d} d={s.d} {...(s.look && LOOK[s.look])} />)}
  </svg>
);
