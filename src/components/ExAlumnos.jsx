// Ex alumnos: los archivados (y, si se quiere, los activos que hace más de 2
// meses que no tienen clases) para escribirles por WhatsApp y que vuelvan.
// Guarda en la ficha del alumno `reactivation: { contactedAt, status, note }`
// para saber a quién ya se le escribió y qué respondió.
import React from 'react';
import { doc, updateDoc, serverTimestamp, deleteField } from 'firebase/firestore';
import { Modal, ModalHeader } from './Modal.jsx';
import { buildWhatsappLink } from '../utils/whatsapp.js';
import { getClassTypeInfo } from '../utils/classHelpers.js';
import { getLocalToday, toLocalYYYYMMDD } from '../utils/dateHelpers.js';

const MES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const toDate = (v) => (v?.toDate ? v.toDate() : v?.seconds ? new Date(v.seconds * 1000) : v ? new Date(v) : null);
const fmtYm = (s) => { if (!s) return '—'; const [y, m] = s.split('-'); return `${MES[Number(m) - 1]} ${y}`; };
const fmtDay = (d) => (d ? `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}` : '');
const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || '';
const MSG_KEY = 'sp_exalumnos_msg';
const DEFAULT_MSG = '¡Hola {nombre}! ¿Cómo estás? Te escribo del Estudio de Canto Sandra Paloschi 🎶 Ya abrimos la inscripción 2027 y nos encantaría que vuelvas a cantar con nosotros. ¿Te gustaría que te cuente los horarios disponibles?';
const STATUS = {
  interesado: { label: 'Interesado/a', cls: 'bg-sky-100 text-sky-800' },
  vuelve: { label: 'Vuelve', cls: 'bg-emerald-100 text-emerald-800' },
  no: { label: 'No por ahora', cls: 'bg-gray-100 text-gray-600' },
  sinrespuesta: { label: 'No respondió', cls: 'bg-amber-100 text-amber-800' },
};

export const ExAlumnosModal = ({ isOpen, onClose, db, appId, students = [], scheduledClasses = [], allPayments = [] }) => {
  const [withInactive, setWithInactive] = React.useState(true);
  const [filter, setFilter] = React.useState('todos');
  const [search, setSearch] = React.useState('');
  const [msg, setMsg] = React.useState(() => { try { return localStorage.getItem(MSG_KEY) || DEFAULT_MSG; } catch { return DEFAULT_MSG; } });
  const [editMsg, setEditMsg] = React.useState(false);
  const [busy, setBusy] = React.useState('');
  const [toast, setToast] = React.useState('');
  const say = (t) => { setToast(t); setTimeout(() => setToast(''), 2500); };

  const rows = React.useMemo(() => {
    if (!isOpen) return [];
    const today = getLocalToday();
    const cut = (() => { const d = new Date(); d.setDate(d.getDate() - 60); return toLocalYYYYMMDD(d); })();
    const last = new Map(), first = new Map(), months = new Map(), lastType = new Map(), hasFuture = new Set();
    for (const c of scheduledClasses || []) {
      if (!c?.studentId || !c.classDate || c.status === 'cancelled') continue;
      if (c.classDate > today) { hasFuture.add(c.studentId); continue; }
      if (!last.has(c.studentId) || c.classDate > last.get(c.studentId)) { last.set(c.studentId, c.classDate); lastType.set(c.studentId, c.studentType); }
      if (!first.has(c.studentId) || c.classDate < first.get(c.studentId)) first.set(c.studentId, c.classDate);
      if (!months.has(c.studentId)) months.set(c.studentId, new Set());
      months.get(c.studentId).add(c.classDate.slice(0, 7));
    }
    // Pagos: alcanzan más atrás que las clases cargadas (18 meses).
    for (const p of allPayments || []) {
      const ym = (p.periodStartDate || p.classDate || '').slice(0, 7);
      if (!p?.studentId || !ym || !(Number(p.amount) > 0)) continue;
      if (!months.has(p.studentId)) months.set(p.studentId, new Set());
      months.get(p.studentId).add(ym);
      const d = `${ym}-01`;
      if (!last.has(p.studentId) || d > last.get(p.studentId)) last.set(p.studentId, (last.get(p.studentId) || '') > d ? last.get(p.studentId) : d);
    }
    return (students || [])
      .filter(s => s && s.archivedReason !== 'limpieza (prueba)')
      .filter(s => s.isArchived || (withInactive && !hasFuture.has(s.id) && (last.get(s.id) || '') < cut && months.has(s.id)))
      .map(s => ({
        s, id: s.id, name: (s.name || 'Sin nombre').trim(), phone: s.whatsapp || s.phone || '',
        last: last.get(s.id) || '', months: months.get(s.id)?.size || 0,
        type: lastType.get(s.id) || s.classType || '', archived: !!s.isArchived,
        r: s.reactivation || null,
      }))
      .sort((a, b) => (b.last || '').localeCompare(a.last || '') || a.name.localeCompare(b.name, 'es'));
  }, [isOpen, students, scheduledClasses, allPayments, withInactive]);

  const shown = rows.filter(r => {
    if (search && !r.name.toLowerCase().includes(search.toLowerCase())) return false;
    if (filter === 'sin') return !r.r?.contactedAt;
    if (filter === 'contactados') return !!r.r?.contactedAt;
    if (filter === 'interesados') return ['interesado', 'vuelve'].includes(r.r?.status);
    return true;
  });
  const stats = {
    total: rows.length,
    contacted: rows.filter(r => r.r?.contactedAt).length,
    interested: rows.filter(r => r.r?.status === 'interesado').length,
    back: rows.filter(r => r.r?.status === 'vuelve').length,
  };

  const saveMsg = (t) => { setMsg(t); try { localStorage.setItem(MSG_KEY, t); } catch {} };
  const ref = (id) => doc(db, `artifacts/${appId}/students/${id}`);
  const write = async (id, data, okText) => {
    setBusy(id);
    try { await updateDoc(ref(id), data); if (okText) say(okText); }
    catch (e) { say('No se pudo guardar: ' + e.message); }
    finally { setBusy(''); }
  };
  const sendWa = (r) => {
    const link = buildWhatsappLink(r.phone, msg.replace(/\{nombre\}/g, firstName(r.name)));
    if (!link) { say('Este alumno no tiene WhatsApp cargado.'); return; }
    window.open(link, '_blank', 'noopener');
    write(r.id, { 'reactivation.contactedAt': serverTimestamp(), ...(r.r?.status ? {} : { 'reactivation.status': 'sinrespuesta' }) });
  };
  const setStatus = (r, st) => write(r.id, { 'reactivation.status': st, ...(r.r?.contactedAt ? {} : { 'reactivation.contactedAt': serverTimestamp() }) });
  const reactivate = (r) => write(r.id, { isArchived: false, 'reactivation.status': 'vuelve', 'reactivation.reactivatedAt': serverTimestamp() }, `${firstName(r.name)} vuelve a estar en la lista de alumnos.`);
  const clearContact = (r) => write(r.id, { reactivation: deleteField() });

  if (!isOpen) return null;
  return (
    <Modal isOpen={isOpen} onClose={onClose} size="3xl" footer={<></>}>
      <ModalHeader icon="💬" title="Ex alumnos" subtitle="Para escribirles y que vuelvan. Los más recientes primero." />
      <div className="py-3 space-y-3">
        <div className="grid grid-cols-4 gap-2">
          {[[stats.total, 'En la lista'], [stats.contacted, 'Contactados'], [stats.interested, 'Interesados'], [stats.back, 'Vuelven']].map(([v, l]) => (
            <div key={l} className="rounded-2xl bg-gray-50 px-3 py-2.5"><p className="text-lg font-bold text-gray-900 tabular-nums leading-tight">{v}</p><p className="text-[11px] text-gray-500">{l}</p></div>
          ))}
        </div>

        <div className="rounded-2xl border border-gray-200 p-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold text-gray-700">Mensaje <span className="font-normal text-gray-400">({'{nombre}'} se reemplaza por el nombre)</span></p>
            <button type="button" onClick={() => setEditMsg(v => !v)} className="text-xs font-semibold text-[#993556]">{editMsg ? 'Listo' : 'Editar'}</button>
          </div>
          {editMsg ? (
            <>
              <textarea value={msg} onChange={(e) => saveMsg(e.target.value)} rows={4} className="mt-2 w-full rounded-xl border border-gray-200 p-2 text-sm" />
              <button type="button" onClick={() => saveMsg(DEFAULT_MSG)} className="text-[11px] text-gray-500 underline">Volver al mensaje original</button>
            </>
          ) : <p className="mt-1 text-sm text-gray-600 whitespace-pre-line">{msg}</p>}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {[['todos', 'Todos'], ['sin', 'Sin contactar'], ['contactados', 'Contactados'], ['interesados', 'Interesados']].map(([k, l]) => (
            <button key={k} type="button" onClick={() => setFilter(k)}
              className={`px-2.5 py-1 rounded-full font-semibold border ${filter === k ? 'bg-[#993556] text-white border-[#993556]' : 'bg-white text-gray-600 border-gray-200'}`}>{l}</button>
          ))}
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar…" className="ml-auto w-32 rounded-full border border-gray-200 px-3 py-1" />
        </div>
        <label className="flex items-center gap-1.5 text-xs text-gray-600">
          <input type="checkbox" checked={withInactive} onChange={(e) => setWithInactive(e.target.checked)} className="accent-[#993556]" />
          Incluir también alumnos activos sin clases hace más de 2 meses
        </label>

        <div className="divide-y divide-gray-100 rounded-2xl border border-gray-100">
          {shown.length === 0 && <p className="p-4 text-sm text-gray-500">No hay nadie con este filtro.</p>}
          {shown.map(r => {
            const st = r.r?.status && STATUS[r.r.status];
            const when = toDate(r.r?.contactedAt);
            return (
              <div key={r.id} className={`p-3 ${busy === r.id ? 'opacity-60' : ''}`}>
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-gray-900 truncate">{r.name}
                      {!r.archived && <span className="ml-1.5 text-[10px] font-semibold text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded">activo sin clases</span>}
                    </p>
                    <p className="text-[11px] text-gray-500">
                      Última clase: {fmtYm(r.last.slice(0, 7))} · {r.months} {r.months === 1 ? 'mes' : 'meses'} en el estudio{r.type ? ` · ${getClassTypeInfo(r.type).label}` : ''}
                      {when ? ` · le escribiste el ${fmtDay(when)}` : ''}
                    </p>
                  </div>
                  {st && <span className={`shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full ${st.cls}`}>{st.label}</span>}
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <button type="button" onClick={() => sendWa(r)} disabled={!r.phone}
                    className="px-2.5 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold disabled:opacity-40">
                    {r.phone ? (when ? 'Escribir de nuevo' : 'WhatsApp') : 'Sin WhatsApp'}
                  </button>
                  {['interesado', 'no', 'sinrespuesta'].map(k => (
                    <button key={k} type="button" onClick={() => setStatus(r, k)}
                      className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold border ${r.r?.status === k ? 'border-[#993556] text-[#993556] bg-rose-50' : 'border-gray-200 text-gray-600'}`}>{STATUS[k].label}</button>
                  ))}
                  {r.archived
                    ? <button type="button" onClick={() => reactivate(r)} className="px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-emerald-300 text-emerald-700">Vuelve: reactivar</button>
                    : <button type="button" onClick={() => setStatus(r, 'vuelve')} className="px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-emerald-300 text-emerald-700">Vuelve</button>}
                  {r.r && <button type="button" onClick={() => clearContact(r)} className="px-2 py-1.5 text-[11px] text-gray-400 underline">borrar seguimiento</button>}
                </div>
              </div>
            );
          })}
        </div>
        <p className="text-[11px] text-gray-400">"Vuelve: reactivar" saca al alumno del archivo; después le asignás el horario como siempre. Al tocar WhatsApp queda registrado que le escribiste.</p>
        {toast && <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[100] rounded-full bg-gray-900 text-white text-sm px-4 py-2 shadow-lg">{toast}</div>}
      </div>
    </Modal>
  );
};
