import React from 'react';
import { registerDialogHost } from '../utils/dialogs.js';

// Muestra los diálogos de utils/dialogs.js de a uno (los demás esperan en
// fila). Enter confirma, Escape cancela.
export function DialogHost() {
  const [queue, setQueue] = React.useState([]);
  const [value, setValue] = React.useState('');
  const current = queue[0] || null;

  React.useEffect(() => registerDialogHost((d) => setQueue(q => [...q, d])), []);
  React.useEffect(() => { if (current?.kind === 'prompt') setValue(String(current.opts?.defaultValue ?? '')); }, [current]);

  const close = React.useCallback((result) => {
    if (!current) return;
    current.resolve(result);
    setQueue(q => q.slice(1));
  }, [current]);

  const onOk = React.useCallback(() => {
    if (!current) return;
    close(current.kind === 'confirm' ? true : current.kind === 'prompt' ? value : undefined);
  }, [current, value, close]);
  const onCancel = React.useCallback(() => {
    if (!current) return;
    close(current.kind === 'confirm' ? false : current.kind === 'prompt' ? null : undefined);
  }, [current, close]);

  React.useEffect(() => {
    if (!current) return;
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
      else if (e.key === 'Enter') { e.preventDefault(); onOk(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [current, onOk, onCancel]);

  if (!current) return null;
  const { kind, message, opts } = current;
  const danger = opts?.danger ?? (kind === 'confirm' && /elimin|borrar|quitar|irreversible|no se puede deshacer/i.test(message));
  const okText = opts?.confirmText || (kind === 'confirm' ? 'Aceptar' : 'Entendido');

  return (
    <div className="fixed inset-0 z-[10000] flex items-center justify-center p-4" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-black/40" onClick={kind === 'alert' ? onOk : undefined} />
      <div className="relative w-full max-w-sm bg-white rounded-2xl shadow-2xl p-5">
        {opts?.title && <h3 className="text-base font-bold text-gray-900 mb-2">{opts.title}</h3>}
        <p className="text-sm text-gray-700 whitespace-pre-line">{message}</p>
        {kind === 'prompt' && (opts?.multiline
          ? <textarea autoFocus rows={6} value={value} onChange={e => setValue(e.target.value)}
              className="mt-3 w-full px-3 py-2.5 rounded-xl border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-rose-300" />
          : <input autoFocus value={value} onChange={e => setValue(e.target.value)}
              className="mt-3 w-full px-3 py-2.5 rounded-xl border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-rose-300" />
        )}
        <div className="mt-5 flex justify-end gap-2">
          {kind !== 'alert' && (
            <button type="button" onClick={onCancel}
              className="px-4 py-2.5 text-sm rounded-xl bg-gray-100 text-gray-700 font-semibold hover:bg-gray-200 transition">
              {opts?.cancelText || 'Cancelar'}
            </button>
          )}
          <button type="button" onClick={onOk} autoFocus={kind !== 'prompt'}
            className={`px-4 py-2.5 text-sm rounded-xl text-white font-semibold transition ${danger ? 'bg-red-600 hover:bg-red-700' : 'bg-rose-600 hover:bg-rose-700'}`}>
            {okText}
          </button>
        </div>
      </div>
    </div>
  );
}
