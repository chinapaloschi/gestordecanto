// Limpieza de datos (admin): pagos con formato viejo y alumnos de prueba.
// Nada se borra sin pasar antes por un archivo o sin confirmación.
import React from 'react';
import { collection as fsCollection, collectionGroup, getDocs, doc, writeBatch, serverTimestamp, updateDoc } from 'firebase/firestore';
import { appConfirm } from '../utils/dialogs.js';
import { formatMoneyAr } from '../utils/money.js';

const TEST_RX = /\b(prueba|test|testing|demo|ejemplo|asdf|qwerty|xxx|borrar)\b/i;
const toDate = (v) => (v?.toDate ? v.toDate() : v ? new Date(v) : null);
const AMOUNT_FIELDS = ['amount', 'monto', 'total', 'paidAmount', 'price'];
const DATE_FIELDS = ['paidAt', 'paymentDate', 'date', 'createdAt', 'periodStartDate'];
const first = (o, fs) => { for (const f of fs) if (o?.[f] != null && o[f] !== '') return o[f]; return null; };

export const DataCleanupModal = ({ db, appId, students = [], allPayments = [], scheduledClasses = [], showMessage }) => {
  const say = (t, k = 'success') => { try { showMessage && showMessage(t, k); } catch {} };
  const [nested, setNested] = React.useState(null);
  const [loading, setLoading] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [sel, setSel] = React.useState(() => new Set());
  const [q, setQ] = React.useState('');
  const [secure, setSecure] = React.useState(null);
  React.useEffect(() => {
    if (!db || !appId) return;
    getDocs(fsCollection(db, `artifacts/${appId}/secureLogins`)).then(s => {
      const m = {}; s.docs.forEach(d => { m[d.id] = d.data(); }); setSecure(m);
    }).catch(() => setSecure({}));
  }, [db, appId]);

  // ---- 1) Pagos con formato viejo (dentro de cada alumno) ----
  const loadNested = async () => {
    setLoading(true);
    try {
      const snap = await getDocs(collectionGroup(db, 'payments'));
      const list = snap.docs
        .filter(d => d.ref.path.startsWith(`artifacts/${appId}/students/`) && d.ref.path.split('/').length === 6)
        .map(d => ({ id: d.id, path: d.ref.path, studentId: d.ref.path.split('/')[3], data: d.data() }));
      setNested(list);
    } catch (e) { console.error(e); say(`No se pudieron leer: ${e.message}`, 'error'); }
    finally { setLoading(false); }
  };
  React.useEffect(() => { if (db && appId) loadNested(); /* eslint-disable-next-line */ }, [db, appId]);

  const nameOf = (id) => { const s = students.find(x => x.id === id); return s ? (s.name || s.fullName) : '(alumno borrado)'; };
  const archiveNested = async () => {
    if (!nested?.length) return;
    if (!(await appConfirm(`¿Archivar y sacar ${nested.length} pagos con formato viejo?\n\nSe copian a "legacyPaymentsArchive" (no se pierden) y se borran de adentro de cada alumno. La app ya no los usa para ninguna cuenta. Además queda el backup diario.`))) return;
    setBusy(true);
    try {
      for (let i = 0; i < nested.length; i += 200) {
        const b = writeBatch(db);
        for (const p of nested.slice(i, i + 200)) {
          b.set(doc(db, `artifacts/${appId}/legacyPaymentsArchive/${p.studentId}_${p.id}`), { ...p.data, originalPath: p.path, studentIdFromPath: p.studentId, archivedAt: serverTimestamp() });
          b.delete(doc(db, p.path));
        }
        await b.commit();
      }
      say(`${nested.length} pagos viejos archivados.`);
      await loadNested();
    } catch (e) { console.error(e); say(`Error: ${e.message}`, 'error'); }
    finally { setBusy(false); }
  };

  // ---- 2) Alumnos de prueba ----
  const activity = React.useMemo(() => {
    const m = new Map();
    const bump = (id, k) => { if (!id) return; const v = m.get(id) || { classes: 0, payments: 0 }; v[k]++; m.set(id, v); };
    (scheduledClasses || []).forEach(c => bump(c.studentId, 'classes'));
    (allPayments || []).forEach(p => bump(p.studentId, 'payments'));
    return m;
  }, [scheduledClasses, allPayments]);
  const rows = React.useMemo(() => (students || []).filter(s => s && !s.isArchived).map(s => {
    const a = activity.get(s.id) || { classes: 0, payments: 0 };
    const name = s.name || s.fullName || '';
    const reasons = [];
    if (TEST_RX.test(name)) reasons.push('nombre de prueba');
    if (!a.classes && !a.payments) reasons.push('sin clases ni pagos');
    if (!String(s.dni || '').replace(/\D/g, '')) reasons.push('sin DNI');
    return { s, name, a, reasons, suspect: TEST_RX.test(name) || (!a.classes && !a.payments) };
  }).sort((x, y) => (y.suspect - x.suspect) || x.name.localeCompare(y.name, 'es')), [students, activity]);
  const shown = rows.filter(r => q ? r.name.toLowerCase().includes(q.toLowerCase()) : r.suspect);
  const toggle = (id) => setSel(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const archiveSel = async () => {
    const ids = [...sel]; if (!ids.length) return;
    if (!(await appConfirm(`¿Archivar ${ids.length} alumno(s)?\n\n${ids.map(nameOf).join(', ')}\n\nSe ocultan de las listas pero no se borra nada: se pueden recuperar desde Archivados.`))) return;
    setBusy(true);
    try { for (const id of ids) await updateDoc(doc(db, `artifacts/${appId}/students/${id}`), { isArchived: true, archivedReason: 'limpieza (prueba)' }); setSel(new Set()); say(`${ids.length} alumno(s) archivados.`); }
    catch (e) { console.error(e); say(`Error: ${e.message}`, 'error'); }
    finally { setBusy(false); }
  };

  const nestedTotal = (nested || []).reduce((n, p) => n + (Number(first(p.data, AMOUNT_FIELDS)) || 0), 0);
  return (
    <div className="space-y-5">
      <div>
        <h3 className="text-base font-bold text-gray-900">🧹 Limpieza de datos</h3>
        <p className="text-xs text-gray-500">Nada se pierde: los pagos se archivan y los alumnos se archivan (se pueden recuperar).</p>
      </div>

      {secure && (() => {
        const act = (students || []).filter(s => s && !s.isArchived);
        const ok = act.filter(s => secure[s.id]);
        const missing = act.filter(s => !secure[s.id]).map(s => s.name || s.fullName).sort((a, b) => a.localeCompare(b, 'es'));
        return (
          <section className="rounded-2xl border border-sky-100 bg-sky-50/50 p-4 space-y-1.5">
            <p className="text-sm font-semibold text-gray-900">🔒 Ingreso seguro al portal: {ok.length} de {act.length} alumnos</p>
            <p className="text-xs text-gray-600">Los que ya entraron con su DNI desde el 30/11 tienen sesión propia. Cuando se cierren las fichas, a los demás el portal les va a pedir volver a entrar una vez.</p>
            {missing.length > 0 && <p className="text-[11px] text-gray-500">Todavía no: {missing.join(', ')}</p>}
          </section>
        );
      })()}

      <section className="rounded-2xl border border-gray-100 bg-white p-4 space-y-2">
        <p className="text-sm font-semibold text-gray-900">1. Pagos con formato viejo</p>
        <p className="text-xs text-gray-500">Pagos guardados adentro de cada alumno con el sistema anterior. La app ya no los usa para ninguna cuenta.</p>
        {loading && <p className="text-xs text-gray-400">Buscando…</p>}
        {nested && !loading && (nested.length === 0 ? <p className="text-sm text-emerald-700 font-semibold">✓ No quedan pagos con formato viejo.</p> : (<>
          <p className="text-sm text-gray-800"><b>{nested.length}</b> pagos de <b>{new Set(nested.map(p => p.studentId)).size}</b> alumnos · total {formatMoneyAr(nestedTotal)}</p>
          <div className="max-h-40 overflow-y-auto rounded-xl bg-gray-50 p-2 text-[11px] text-gray-600 space-y-0.5">
            {nested.slice(0, 200).map(p => { const d = toDate(first(p.data, DATE_FIELDS)); return <p key={p.path}>{d ? d.toLocaleDateString('es-AR') : 's/f'} · {nameOf(p.studentId)} · {formatMoneyAr(Number(first(p.data, AMOUNT_FIELDS)) || 0)}</p>; })}
          </div>
          <button onClick={archiveNested} disabled={busy} className="px-4 py-2 rounded-xl text-xs font-bold text-white bg-gray-900 disabled:opacity-50">{busy ? 'Archivando…' : `Archivar los ${nested.length} pagos viejos`}</button>
        </>))}
      </section>

      <section className="rounded-2xl border border-gray-100 bg-white p-4 space-y-2">
        <p className="text-sm font-semibold text-gray-900">2. Alumnos de prueba</p>
        <p className="text-xs text-gray-500">Sugeridos: nombre tipo "prueba/test" o sin ninguna clase ni pago. Revisá bien: puede haber alumnos reales recién cargados. Buscá por nombre para agregar otros.</p>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar alumno…" className="w-full px-3 py-2 rounded-xl border border-gray-200 text-sm" />
        <div className="max-h-72 overflow-y-auto divide-y divide-gray-50 rounded-xl border border-gray-100">
          {shown.length === 0 && <p className="p-3 text-xs text-gray-400 text-center">{q ? 'Nadie coincide.' : 'No hay alumnos sospechosos.'}</p>}
          {shown.map(r => (
            <label key={r.s.id} className="flex items-center gap-2 px-3 py-2 text-sm cursor-pointer">
              <input type="checkbox" checked={sel.has(r.s.id)} onChange={() => toggle(r.s.id)} className="accent-gray-900" />
              <span className="flex-1 min-w-0 truncate text-gray-900">{r.name}</span>
              <span className="text-[11px] text-gray-500 whitespace-nowrap">{r.a.classes} clases · {r.a.payments} pagos</span>
              {r.reasons.length > 0 && <span className="text-[10px] text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded hidden sm:inline">{r.reasons.join(' · ')}</span>}
            </label>
          ))}
        </div>
        <button onClick={archiveSel} disabled={busy || !sel.size} className="px-4 py-2 rounded-xl text-xs font-bold text-white bg-gray-900 disabled:opacity-40">Archivar {sel.size || ''} seleccionado(s)</button>
      </section>
    </div>
  );
};
