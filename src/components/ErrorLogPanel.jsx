// Aviso en el Panel de hoy cuando hay errores nuevos registrados en la app,
// y la lista agrupada para verlos. "Visto" se guarda en este dispositivo.
import React from 'react';
import { collection, query, orderBy, limit, onSnapshot, deleteDoc, doc, where, getDocs, Timestamp } from 'firebase/firestore';
import { Modal, ModalHeader } from './Modal.jsx';
import { appConfirm } from '../utils/dialogs.js';

const SEEN_KEY = 'sp_errorlog_seen';
const toDate = (v) => (v?.toDate ? v.toDate() : v?.seconds ? new Date(v.seconds * 1000) : null);
const fmt = (d) => (d ? d.toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '');
const who = (e) => e.email || (e.uid ? `alumno ${e.uid.slice(0, 6)}…` : '—');
const device = (ua = '') => /iPhone|iPad/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'PC' : /Mac/.test(ua) ? 'Mac' : 'otro';

export function ErrorLogBanner({ db, appId, students = [] }) {
  const [rows, setRows] = React.useState([]);
  const [open, setOpen] = React.useState(false);
  const [seenAt, setSeenAt] = React.useState(() => { try { return Number(localStorage.getItem(SEEN_KEY)) || 0; } catch { return 0; } });

  React.useEffect(() => {
    if (!db || !appId) return;
    const q = query(collection(db, `artifacts/${appId}/errorLog`), orderBy('at', 'desc'), limit(200));
    return onSnapshot(q, (s) => setRows(s.docs.map(d => ({ id: d.id, ...d.data() }))), () => setRows([]));
  }, [db, appId]);

  const nameByUid = React.useMemo(() => new Map(students.map(s => [s.id, s.name || s.fullName])), [students]);
  const fresh = rows.filter(r => (toDate(r.at)?.getTime() || Date.now()) > seenAt);
  const groups = React.useMemo(() => {
    const m = new Map();
    for (const r of rows) {
      const k = r.message;
      if (!m.has(k)) m.set(k, { message: r.message, items: [] });
      m.get(k).items.push(r);
    }
    return [...m.values()];
  }, [rows]);

  const markSeen = () => { const t = Date.now(); setSeenAt(t); try { localStorage.setItem(SEEN_KEY, String(t)); } catch {} };
  const clearOld = async () => {
    if (!(await appConfirm('¿Borrar los errores de más de 30 días?'))) return;
    const cut = Timestamp.fromDate(new Date(Date.now() - 30 * 864e5));
    const s = await getDocs(query(collection(db, `artifacts/${appId}/errorLog`), where('at', '<', cut)));
    await Promise.all(s.docs.map(d => deleteDoc(d.ref)));
  };
  const removeGroup = async (g) => { await Promise.all(g.items.map(r => deleteDoc(doc(db, `artifacts/${appId}/errorLog/${r.id}`)))); };

  if (!fresh.length && !open) return null;
  return (
    <>
      {fresh.length > 0 && (
        <button type="button" onClick={() => setOpen(true)} className="w-full flex items-center gap-2 rounded-2xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-left">
          <span className="text-lg">⚠️</span>
          <span className="flex-1 text-sm text-amber-900"><b>{fresh.length} error{fresh.length === 1 ? '' : 'es'} nuevo{fresh.length === 1 ? '' : 's'}</b> en la app. Tocá para verlos.</span>
          <span className="text-amber-700">›</span>
        </button>
      )}
      <Modal isOpen={open} onClose={() => { setOpen(false); markSeen(); }} size="2xl" footer={<></>}>
        <ModalHeader icon="⚠️" title="Errores de la app" subtitle="Lo que falló en los celulares o computadoras de alumnos y staff. Al cerrar quedan como vistos." />
        <div className="py-3 space-y-3">
          {groups.length === 0 && <p className="text-sm text-gray-500">No hay errores registrados. 🎉</p>}
          {groups.map(g => {
            const last = g.items[0];
            const isNew = g.items.some(r => (toDate(r.at)?.getTime() || 0) > seenAt);
            const people = [...new Set(g.items.map(r => nameByUid.get(r.uid) || who(r)))];
            return (
              <div key={g.message} className={`rounded-2xl border p-3 ${isNew ? 'border-amber-200 bg-amber-50/50' : 'border-gray-100'}`}>
                <div className="flex items-start gap-2">
                  <p className="flex-1 text-sm font-semibold text-gray-900 break-words">{g.message}</p>
                  <span className="shrink-0 text-[11px] font-semibold text-gray-600 bg-gray-100 rounded-full px-2 py-0.5">{g.items.length}×</span>
                </div>
                <p className="text-[11px] text-gray-500 mt-1">
                  Última vez {fmt(toDate(last.at))} · {last.route || '—'} · {device(last.ua)} · {people.slice(0, 3).join(', ')}{people.length > 3 ? ` y ${people.length - 3} más` : ''}
                </p>
                <details className="mt-1">
                  <summary className="text-[11px] text-gray-400 cursor-pointer">Detalle técnico (para Claude)</summary>
                  <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap text-[10px] text-gray-600 bg-gray-50 rounded-lg p-2">{`${last.where || ''}\n${last.stack || ''}`}</pre>
                </details>
                <button type="button" onClick={() => removeGroup(g)} className="mt-1 text-[11px] text-gray-400 underline">Ya está resuelto: borrar</button>
              </div>
            );
          })}
          {rows.length > 0 && <button type="button" onClick={clearOld} className="text-xs text-gray-500 underline">Borrar los de más de 30 días</button>}
        </div>
      </Modal>
    </>
  );
}

// Aviso si el backup automático de la noche falló o hace más de 2 días que
// no corre (lee settings/lastBackup, que escribe la función de backup).
export function BackupStatusBanner({ db, appId }) {
  const [info, setInfo] = React.useState(undefined);
  React.useEffect(() => {
    if (!db || !appId) return;
    return onSnapshot(doc(db, `artifacts/${appId}/settings/lastBackup`), (s) => setInfo(s.exists() ? s.data() : null), () => setInfo(undefined));
  }, [db, appId]);
  if (info === undefined) return null;
  const at = toDate(info?.at);
  const hours = at ? (Date.now() - at.getTime()) / 36e5 : Infinity;
  const failed = info && info.ok === false;
  if (!failed && hours < 50) return null;
  return (
    <div className="flex items-start gap-2 rounded-2xl border border-rose-200 bg-rose-50 px-3 py-2.5">
      <span className="text-lg">💾</span>
      <p className="flex-1 text-sm text-rose-900">
        {failed
          ? <><b>El backup de la noche falló</b> ({fmt(at)}): {String(info.error || '').slice(0, 120)}. Avisale a Javier.</>
          : <><b>El backup automático no corre {at ? `desde el ${fmt(at)}` : 'todavía'}.</b> Avisale a Javier.</>}
      </p>
    </div>
  );
}
