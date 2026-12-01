import React from 'react';
import { collection as fsCollection, collectionGroup, getDocs, doc, getDoc, writeBatch, serverTimestamp } from 'firebase/firestore';
import { appConfirm } from '../utils/dialogs.js';
import { ModalHeader } from './Modal.jsx';
import { formatMoneyAr } from '../utils/money.js';
import { getLocalToday } from '../utils/dateHelpers.js';

// Diagnóstico de pagos — SOLO LECTURA. Paso previo a unificar los pagos:
// cuenta cuántos hay en cada lugar (lista general vs. students/{id}/payments,
// que hoy ya nadie escribe), con qué nombres de campo, y el total cobrado por
// mes, para poder comparar antes y después de migrar.

const AMOUNT_FIELDS = ['amount', 'monto', 'total', 'totalAmount', 'value', 'importe'];
const DATE_FIELDS = ['paidAt', 'paymentDate', 'fechaPago', 'date', 'createdAt'];

const toDate = (raw) => {
  if (!raw) return null;
  if (typeof raw?.toDate === 'function') return raw.toDate();
  if (typeof raw === 'object' && typeof raw.seconds === 'number') return new Date(raw.seconds * 1000);
  const d = new Date(raw);
  return isNaN(d.getTime()) ? null : d;
};
const firstField = (data, fields) => fields.find(f => data[f] !== undefined && data[f] !== null && data[f] !== '');
const monthOf = (d) => d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` : 'sin fecha';
const inc = (obj, key, n = 1) => { obj[key] = (obj[key] || 0) + n; };

function analyze(docs) {
  const r = { total: docs.length, byAmountField: {}, byDateField: {}, byMethod: {}, byStatus: {}, noStudentId: 0, noAmount: 0, paidByMonth: {}, unpaidCount: 0, unpaidAmount: 0 };
  for (const { data } of docs) {
    const af = firstField(data, AMOUNT_FIELDS); inc(r.byAmountField, af || '(ninguno)');
    const df = firstField(data, DATE_FIELDS); inc(r.byDateField, df || '(ninguno)');
    inc(r.byMethod, data.paymentMethod || '(sin paymentMethod)');
    const paid = data.isPaidForPackage === true || data.status === 'paid' || (data.isPaidForPackage === undefined && data.status === undefined);
    inc(r.byStatus, data.isPaidForPackage === true ? 'pagado' : data.isPaidForPackage === false ? 'pendiente' : `otro (${data.status || 'sin estado'})`);
    if (!data.studentId) r.noStudentId++;
    const amount = af ? Number(data[af]) || 0 : 0;
    if (!af) r.noAmount++;
    if (paid) inc(r.paidByMonth, monthOf(toDate(data[df])), amount);
    else { r.unpaidCount++; r.unpaidAmount += amount; }
  }
  return r;
}

export function PaymentsDiagnosticModal({ db, appId }) {
  const [running, setRunning] = React.useState(false);
  const [result, setResult] = React.useState(null);
  const [error, setError] = React.useState('');

  const run = async () => {
    setRunning(true); setError(''); setResult(null);
    try {
      const topSnap = await getDocs(fsCollection(db, `artifacts/${appId}/payments`));
      const top = topSnap.docs.map(d => ({ id: d.id, path: d.ref.path, data: d.data() }));
      const groupSnap = await getDocs(collectionGroup(db, 'payments'));
      const nested = groupSnap.docs
        .filter(d => d.ref.path.startsWith(`artifacts/${appId}/students/`) && d.ref.path.split('/').length === 6)
        .map(d => ({ id: d.id, path: d.ref.path, studentIdFromPath: d.ref.path.split('/')[3], data: d.data() }));

      // ¿Cuántos pagos viejos parecen estar TAMBIÉN en la lista general?
      // (mismo alumno, mismo día de pago y mismo monto)
      const key = (studentId, data) => {
        const af = firstField(data, AMOUNT_FIELDS); const df = firstField(data, DATE_FIELDS);
        const d = toDate(data[df]);
        return `${studentId}|${d ? getDayKey(d) : '?'}|${af ? Math.round(Number(data[af]) || 0) : '?'}`;
      };
      const topKeys = new Set(top.map(p => key(p.data.studentId, p.data)));
      const topIds = new Set(top.map(p => p.id));
      // La versión vieja guardaba cada pago dos veces: en la lista general y
      // una copia en el alumno con globalPaymentId = id del original. Si ese
      // id existe en la lista general, es un duplicado seguro.
      const hasOriginal = (p) => topIds.has(p.data.globalPaymentId) || topIds.has(p.data.packagePaymentId) || topIds.has(p.id);
      const nestedDup = nested.filter(p => hasOriginal(p) || topKeys.has(key(p.data.studentId || p.studentIdFromPath, p.data)));
      const nestedOnly = nested.filter(p => !nestedDup.includes(p));
      const fmtDate = (data) => { const d = toDate(data[firstField(data, DATE_FIELDS)]); return d ? getDayKey(d) : null; };
      const nestedOnlyList = nestedOnly.map(p => ({
        path: p.path, studentName: p.data.studentName || null, studentId: p.studentIdFromPath,
        date: fmtDate(p.data), amount: Number(p.data.amount) || 0,
        globalPaymentId: p.data.globalPaymentId || null, originalExists: hasOriginal(p),
      })).sort((a, b) => String(a.date).localeCompare(String(b.date)));
      const paidWithoutPaidAt = top.filter(p => p.data.isPaidForPackage === true && !p.data.paidAt).map(p => ({
        id: p.id, studentName: p.data.studentName || null, amount: Number(p.data.amount) || 0,
        paymentDate: fmtDate({ paymentDate: p.data.paymentDate }), method: p.data.paymentMethod || null,
      }));

      setResult({
        generatedAt: new Date().toISOString(),
        top: analyze(top), nested: analyze(nested),
        nestedDuplicates: nestedDup.length, nestedOnly: nestedOnly.length,
        nestedOnlyAnalysis: analyze(nestedOnly),
        studentsWithNested: new Set(nested.map(p => p.studentIdFromPath)).size,
        nestedByOriginalId: nested.filter(hasOriginal).length,
        nestedOnlyList, paidWithoutPaidAt,
        samples: { top: top.slice(0, 3), nestedOnly: nestedOnly.slice(0, 5) },
      });
    } catch (e) {
      setError(e.message);
    } finally { setRunning(false); }
  };

  // Corrige los pagos cobrados que tienen la fecha sólo en paymentDate:
  // copia esa misma fecha a paidAt (lo que usa Finanzas). No borra nada.
  const [fixing, setFixing] = React.useState(false);
  const fixPaidAt = async () => {
    const list = result?.paidWithoutPaidAt || [];
    if (!list.length) return;
    if (!(await appConfirm(`¿Copiar la fecha de pago a paidAt en ${list.length} pago${list.length !== 1 ? 's' : ''}? Solo agrega ese dato; no cambia montos ni borra nada.`))) return;
    setFixing(true);
    try {
      const batch = writeBatch(db);
      let n = 0;
      for (const p of list) {
        const ref = doc(db, `artifacts/${appId}/payments/${p.id}`);
        const snap = await getDoc(ref);
        const d = snap.exists() ? snap.data() : null;
        if (!d || d.paidAt || !d.paymentDate) continue;
        batch.update(ref, { paidAt: d.paymentDate, paidAtFixedFrom: 'paymentDate', paidAtFixedAt: serverTimestamp() });
        n++;
      }
      if (n) await batch.commit();
      await run();
      setError('');
    } catch (e) { setError('No se pudo corregir: ' + e.message); }
    finally { setFixing(false); }
  };

  const download = () => {
    const json = JSON.stringify(result, (k, v) => (v && typeof v.toDate === 'function') ? v.toDate().toISOString() : v, 2);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    a.download = `diagnostico-pagos-${getLocalToday()}.json`;
    document.body.appendChild(a); a.click(); a.remove();
  };

  const Table = ({ title, obj, money }) => (
    <div className="mt-3">
      <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-1">{title}</p>
      <div className="rounded-xl border border-gray-100 divide-y divide-gray-100 text-sm">
        {Object.entries(obj).sort(([a], [b]) => String(b).localeCompare(String(a))).map(([k, v]) => (
          <div key={k} className="flex justify-between px-3 py-1.5"><span className="text-gray-600">{k}</span><span className="font-semibold text-gray-900">{money ? formatMoneyAr(v) : v}</span></div>
        ))}
      </div>
    </div>
  );

  const Block = ({ title, a }) => (
    <div className="p-4 rounded-2xl border border-gray-200 bg-white">
      <p className="font-bold text-gray-900">{title}: {a.total} pagos</p>
      <p className="text-xs text-gray-500 mt-0.5">Sin alumno: {a.noStudentId} · Sin monto: {a.noAmount} · Pendientes: {a.unpaidCount} ({formatMoneyAr(a.unpaidAmount)})</p>
      <Table title="Campo usado para el monto" obj={a.byAmountField} />
      <Table title="Campo usado para la fecha" obj={a.byDateField} />
      <Table title="Tipo (paymentMethod)" obj={a.byMethod} />
      <Table title="Cobrado por mes" obj={a.paidByMonth} money />
    </div>
  );

  return (
    <div className="p-4 sm:p-6">
      <ModalHeader icon="🩺" title="Diagnóstico de pagos" subtitle="Analizar solo lee. Únicamente el botón de corregir escribe, y pide confirmación." />
      <div className="mt-5 space-y-4">
        {!result && (
          <button onClick={run} disabled={running}
            className="w-full py-3 rounded-xl bg-rose-600 text-white font-bold text-sm disabled:opacity-50">
            {running ? 'Leyendo todos los pagos…' : 'Analizar pagos'}
          </button>
        )}
        {error && <p className="text-sm text-red-600">Error: {error}</p>}
        {result && (
          <>
            <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-sm text-amber-900">
              <p className="font-bold">Resumen</p>
              <p>Lista general: <b>{result.top.total}</b> pagos.</p>
              <p>Dentro de alumnos (formato viejo): <b>{result.nested.total}</b> pagos de {result.studentsWithNested} alumnos.</p>
              <p>De esos, <b>{result.nestedDuplicates}</b> parecen repetidos en la lista general y <b>{result.nestedOnly}</b> están solo en el formato viejo.</p>
            </div>
            <button onClick={download} className="w-full py-3 rounded-xl bg-gray-900 text-white font-bold text-sm">Descargar informe (JSON)</button>
            <div className="p-4 rounded-2xl border border-gray-200 bg-white text-sm">
              <p className="font-bold text-gray-900">Pagos cobrados sin fecha en paidAt: {result.paidWithoutPaidAt.length}</p>
              <p className="text-xs text-gray-500">No aparecen en los reportes de Finanzas.</p>
              {result.paidWithoutPaidAt.length > 0 && (
                <button onClick={fixPaidAt} disabled={fixing}
                  className="mt-2 px-3 py-2 rounded-xl bg-rose-600 text-white text-xs font-bold disabled:opacity-50">
                  {fixing ? 'Corrigiendo…' : `Corregir ${result.paidWithoutPaidAt.length} pago${result.paidWithoutPaidAt.length !== 1 ? 's' : ''}`}
                </button>
              )}
              {result.paidWithoutPaidAt.map(p => <p key={p.id} className="text-xs text-gray-700 mt-1">{p.studentName} · {p.paymentDate || 'sin fecha'} · {formatMoneyAr(p.amount)}</p>)}
            </div>
            <div className="p-4 rounded-2xl border border-gray-200 bg-white text-sm">
              <p className="font-bold text-gray-900">Pagos viejos sin original: {result.nestedOnlyList.length}</p>
              <div className="max-h-64 overflow-y-auto mt-1">
                {result.nestedOnlyList.map(p => <p key={p.path} className={`text-xs mt-1 ${p.amount > 10000000 || p.amount < 1000 ? 'text-red-600 font-semibold' : 'text-gray-700'}`}>{p.date} · {p.studentName} · {formatMoneyAr(p.amount)}</p>)}
              </div>
            </div>
            <Block title="Lista general" a={result.top} />
            <Block title="Formato viejo — solo ahí" a={result.nestedOnlyAnalysis} />
          </>
        )}
      </div>
    </div>
  );
}

function getDayKey(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
