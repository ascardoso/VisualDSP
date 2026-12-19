import { useEffect, useRef } from 'react';

/** A Code block's text in a large window. Edits go to the block as you type. */
export function CodeEditor({ code, problem, change, close }: { code: string; problem?: string; change(code: string): void; close(): void }) {
  const dialog = useRef<HTMLDialogElement>(null), gutter = useRef<HTMLPreElement>(null), text = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { dialog.current!.showModal(); text.current!.focus(); text.current!.setSelectionRange(0, 0); }, []);
  const lines = code.split('\n').length;
  return (
    // Keys pressed in here must not play notes or delete the selected block.
    <dialog ref={dialog} className="editor" aria-label="Faust code" onClose={close} onKeyDown={(e) => e.stopPropagation()}>
      <header><h2>Faust code</h2><span>{lines} {lines === 1 ? 'line' : 'lines'}</span><button onClick={() => dialog.current!.close()}>Done</button></header>
      <div className="sheet">
        <pre ref={gutter} aria-hidden="true">{Array.from({ length: lines }, (_, i) => i + 1).join('\n')}</pre>
        <textarea ref={text} aria-label="Faust code" spellCheck={false} value={code} onChange={(e) => change(e.target.value)} onScroll={(e) => { gutter.current!.scrollTop = e.currentTarget.scrollTop; }} />
      </div>
      <p role="status" className={problem ? 'bad' : ''}>{problem ?? 'No errors. Changes are applied as you type.'}</p>
    </dialog>
  );
}
