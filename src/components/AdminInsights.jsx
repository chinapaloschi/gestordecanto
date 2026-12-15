// Mapa de horarios y Estadísticas del estudio (admin). Solo lectura: arma
// todo con lo que el admin ya tiene cargado (alumnos, clases y pagos), más
// las respuestas de la inscripción activa para el mapa.
import React from 'react';
import { overlapsLunch } from '../utils/businessRules.js';
import { paidByPeriodMonth } from '../utils/finance.js';
import { collection as fsCollection, onSnapshot, query, where } from 'firebase/firestore';
import { Modal, ModalHeader } from './Modal.jsx';
import { getClassTypeInfo, normalizeClassType, isSharedClassType } from '../utils/classHelpers.js';
import { isPresent, isAbsent } from '../utils/studentHelpers.js';
import { getLocalToday, toLocalYYYYMMDD } from '../utils/dateHelpers.js';
import { formatMoneyAr } from '../utils/money.js';

const DAY = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const DAY_KEY = ['dom', 'lun', 'mar', 'mie', 'jue', 'vie', 'sab'];
const MES = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
const nameOf = (s) => (s?.name || s?.fullName || 'Sin nombre').trim();
const short = (n) => { const p = n.split(/\s+/); return p.length > 1 ? `${p[0]} ${p[1][0]}.` : p[0]; };
const toDate = (v) => (v?.toDate ? v.toDate() : v?.seconds ? new Date(v.seconds * 1000) : v ? new Date(v) : null);
const ymOf = (v) => { if (!v) return ''; if (typeof v === 'string') return v.slice(0, 7); const d = toDate(v); return d && !isNaN(d) ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` : ''; };
const addDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return toLocalYYYYMMDD(d); };

// Turnos fijos de cada alumno: el día+hora+tipo que se repite en sus clases
// de las últimas 5 semanas y las próximas 5.
export function regularSlots(students, classes) {
  const from = addDays(-35), to = addDays(35);
  const by = new Map();
  for (const c of classes || []) {
    if (!c?.studentId || !c.classDate || !c.startTime || c.status === 'cancelled') continue;
    if (c.classDate < from || c.classDate > to) continue;
    const dow = new Date(`${c.classDate}T12:00:00`).getDay();
    const k = `${dow}|${c.startTime.slice(0, 5)}|${normalizeClassType(c.studentType)}`;
    if (!by.has(c.studentId)) by.set(c.studentId, new Map());
    const m = by.get(c.studentId); m.set(k, (m.get(k) || 0) + 1);
  }
  const out = [];
  const active = new Map((students || []).filter(s => s && !s.isArchived).map(s => [s.id, s]));
  for (const [sid, m] of by) {
    const s = active.get(sid); if (!s) continue;
    const list = [...m.entries()].sort((a, b) => b[1] - a[1]);
    const top = list[0][1];
    for (const [k, n] of list) {
      if (n < Math.max(2, top / 2)) continue;
      const [dow, time, type] = k.split('|');
      out.push({ sid, name: nameOf(s), dow: Number(dow), time, type, n });
    }
  }
  return out;
}

// =====================================================================
// MAPA DE HORARIOS
// =====================================================================
const ST = {
  paid: ['✓', 'Inscripto/a 2027', 'text-emerald-700'],
  keep: ['$', 'Sigue (falta matrícula)', 'text-amber-700'],
  change: ['↔', 'Pide cambio', 'text-[#993556]'],
  leave: ['✕', 'No sigue: se libera', 'text-red-600'],
  none: ['?', 'Sin responder', 'text-gray-400'],
};
const stOf = (r) => !r || !r.choice ? 'none' : r.released || r.choice === 'leave' ? 'leave' : r.choice === 'change' && !r.assignedSchedule ? 'change' : r.matriculaPaid ? 'paid' : 'keep';
const SLOT_RANGES = { '12-14': [12, 13], '14-16': [14, 16], '16-19': [16, 19] }; // '12-14' quedó como clave: es de 12 a 13 (13 a 14 almuerzo)

export const HorariosMapModal = ({ isOpen, onClose, db, appId, students = [], scheduledClasses = [] }) => {
  const [withFriSat, setWithFriSat] = React.useState(false);
  const [cfg, setCfg] = React.useState(null);
  const [resps, setResps] = React.useState({});
  const [pub, setPub] = React.useState([]);
  const [sel, setSel] = React.useState(null);

  React.useEffect(() => {
    if (!isOpen || !db || !appId) return;
    return onSnapshot(query(fsCollection(db, `artifacts/${appId}/enrollments`), where('active', '==', true)),
      (s) => setCfg(s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => String(b.cycle).localeCompare(String(a.cycle)))[0] || null), () => setCfg(null));
  }, [isOpen, db, appId]);
  React.useEffect(() => {
    if (!isOpen || !db || !appId || !cfg?.id) return;
    const u1 = onSnapshot(fsCollection(db, `artifacts/${appId}/enrollments/${cfg.id}/students`), (s) => { const m = {}; s.docs.forEach(d => { m[d.id] = d.data(); }); setResps(m); }, () => setResps({}));
    const u2 = onSnapshot(fsCollection(db, `artifacts/${appId}/enrollments/${cfg.id}/public`), (s) => setPub(s.docs.map(d => ({ id: d.id, ...d.data() })).filter(p => !p.test && !['descartado', 'alumno'].includes(p.status))), () => setPub([]));
    return () => { u1(); u2(); };
  }, [isOpen, db, appId, cfg?.id]);

  const slots = React.useMemo(() => regularSlots(students, scheduledClasses), [students, scheduledClasses]);
  const days = withFriSat ? [1, 2, 3, 4, 5, 6] : [1, 2, 3, 4];
  const times = React.useMemo(() => {
    const t = new Set(['12:00', '14:00', '15:00', '16:00', '17:00', '18:00']); // 13 a 14: almuerzo
    slots.filter(s => days.includes(s.dow)).forEach(s => t.add(s.time));
    return [...t].sort();
  }, [slots, withFriSat]); // eslint-disable-line react-hooks/exhaustive-deps

  const cell = (dow, time) => slots.filter(s => s.dow === dow && s.time === time);
  const interested = (dow, time) => {
    const h = Number(time.slice(0, 2));
    return pub.filter(p => {
      if (['group', 'choir', 'harmony'].includes(p.classType)) return false;
      const dOk = !(p.days || []).length || (p.days || []).includes(DAY_KEY[dow]);
      const sOk = !(p.slots || []).length || (p.slots || []).some(k => SLOT_RANGES[k] && h >= SLOT_RANGES[k][0] && h < SLOT_RANGES[k][1]);
      return dOk && sOk;
    });
  };
  const cellsAll = days.flatMap(d => times.map(t => ({ d, t, list: cell(d, t) })));
  const free = cellsAll.filter(c => !c.list.length && !overlapsLunch(c.t, 60)).length;
  const freeing = cellsAll.filter(c => c.list.length && c.list.every(x => stOf(resps[x.sid]) === 'leave')).length;
  const changes = Object.entries(resps).filter(([, r]) => stOf(r) === 'change');
  const nameById = new Map(students.map(s => [s.id, nameOf(s)]));

  if (!isOpen) return null;
  return (
    <Modal isOpen={isOpen} onClose={onClose} size="4xl" footer={<></>}>
      <ModalHeader icon="🗓" title="Mapa de horarios" subtitle="Turnos fijos de cada alumno según sus clases de las últimas y próximas semanas" />
      <div className="py-3 space-y-4">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 font-semibold">{free} turnos libres</span>
          {cfg && <span className="px-2.5 py-1 rounded-full bg-red-50 text-red-700 font-semibold">{freeing} se liberan en {cfg.id}</span>}
          {cfg && <span className="px-2.5 py-1 rounded-full bg-rose-50 text-[#72243E] font-semibold">{changes.length} piden cambio</span>}
          {cfg && <span className="px-2.5 py-1 rounded-full bg-sky-50 text-sky-800 font-semibold">{pub.length} anotados nuevos (individual)</span>}
          <label className="ml-auto flex items-center gap-1.5 text-gray-600"><input type="checkbox" checked={withFriSat} onChange={(e) => setWithFriSat(e.target.checked)} className="accent-[#993556]" /> Ver viernes y sábado</label>
        </div>
        {cfg && (
          <p className="text-[11px] text-gray-500">
            Inscripción {cfg.id}: {Object.entries(ST).map(([k, [ic, l, c]]) => <span key={k} className="mr-3"><b className={c}>{ic}</b> {l}</span>)}
          </p>
        )}

        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] border-separate border-spacing-1 text-xs">
            <thead><tr><th className="w-14" />{days.map(d => <th key={d} className="text-left font-semibold text-gray-700 px-1">{DAY[d]}</th>)}</tr></thead>
            <tbody>
              {times.map(t => (
                <tr key={t}>
                  <td className="text-right pr-1 font-semibold text-gray-500 tabular-nums align-top pt-2">{t}</td>
                  {days.map(d => {
                    const list = cell(d, t);
                    const isSel = sel && sel.d === d && sel.t === t;
                    if (!list.length) {
                      const n = cfg ? interested(d, t).length : 0;
                      return (
                        <td key={d} onClick={() => setSel(isSel ? null : { d, t })}
                          className={`align-top rounded-lg border border-dashed cursor-pointer px-2 py-2 ${isSel ? 'border-emerald-500 bg-emerald-50' : 'border-emerald-200 bg-emerald-50/40 hover:bg-emerald-50'}`}>
                          <span className="font-semibold text-emerald-700">Libre</span>
                          {n > 0 && <span className="block text-[10px] text-sky-700">{n} interesado{n === 1 ? '' : 's'}</span>}
                        </td>
                      );
                    }
                    const leaving = list.every(x => stOf(resps[x.sid]) === 'leave');
                    const shared = list.some(x => isSharedClassType(x.type));
                    return (
                      <td key={d} onClick={() => setSel(isSel ? null : { d, t })}
                        className={`align-top rounded-lg border px-2 py-1.5 cursor-pointer ${leaving ? 'border-red-200 bg-red-50/60' : isSel ? 'border-[#993556] bg-rose-50' : 'border-gray-200 bg-white hover:bg-gray-50'}`}>
                        {shared && <span className={`inline-block mb-0.5 px-1.5 rounded text-[10px] font-semibold ${getClassTypeInfo(list[0].type).badge}`}>{getClassTypeInfo(list[0].type).label} · {list.length}</span>}
                        {list.slice(0, shared ? 3 : 4).map(x => { const k = stOf(resps[x.sid]); return (
                          <span key={x.sid} className="block truncate text-gray-800" title={`${x.name} · ${ST[k][1]}`}>
                            {cfg && <b className={`${ST[k][2]} mr-1`}>{ST[k][0]}</b>}{short(x.name)}
                          </span>); })}
                        {list.length > (shared ? 3 : 4) && <span className="text-[10px] text-gray-400">+{list.length - (shared ? 3 : 4)} más</span>}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {sel && (() => {
          const list = cell(sel.d, sel.t);
          const ints = cfg && !list.length ? interested(sel.d, sel.t) : [];
          return (
            <div className="rounded-2xl border border-gray-200 bg-gray-50 p-3 text-sm">
              <p className="font-semibold text-gray-900">{DAY[sel.d]} {sel.t}</p>
              {list.length ? list.map(x => <p key={x.sid} className="text-gray-700">· {x.name} <span className="text-gray-400">({getClassTypeInfo(x.type).label}{cfg ? ` · ${ST[stOf(resps[x.sid])][1]}` : ''})</span></p>)
                : <p className="text-emerald-700">Turno libre.</p>}
              {ints.length > 0 && (<>
                <p className="mt-2 text-xs font-semibold text-sky-800">Anotados nuevos a los que les queda bien:</p>
                {ints.map(p => <p key={p.id} className="text-xs text-gray-700">· {p.firstName} {p.lastName} ({p.age} años) · {p.whatsapp}{p.status === 'asignado' ? ' · ya tiene horario asignado' : ''}</p>)}
              </>)}
            </div>
          );
        })()}

        {changes.length > 0 && (
          <div className="rounded-2xl border border-rose-100 bg-rose-50/50 p-3">
            <p className="text-sm font-semibold text-[#72243E]">Alumnos que piden cambio de horario</p>
            {changes.map(([sid, r]) => <p key={sid} className="text-xs text-gray-700 mt-1">· <b>{nameById.get(sid) || r.studentName}</b> (hoy {r.currentSchedule || 'sin horario fijo'}){r.comment ? `: “${r.comment}”` : ''}</p>)}
          </div>
        )}
        <p className="text-[11px] text-gray-400">Tocá un turno para ver el detalle. Un turno es "fijo" si el alumno lo tiene al menos 2 veces en las últimas y próximas 5 semanas.</p>
      </div>
    </Modal>
  );
};

// =====================================================================
// ESTADÍSTICAS
// =====================================================================
const Bars = ({ data, fmt = (v) => v, color = 'bg-[#993556]', height = 120, sub }) => {
  const max = Math.max(1, ...data.map(d => d.v));
  return (
    <div>
      <div className="flex items-end gap-1" style={{ height }}>
        {data.map(d => (
          <div key={d.k} className="flex-1 min-w-0 h-full flex flex-col justify-end items-center" title={`${d.label}: ${fmt(d.v)}`}>
            <span className="text-[9px] text-gray-600 tabular-nums leading-none mb-0.5 truncate max-w-full">{d.v ? fmt(d.v) : ''}</span>
            <div className={`w-full rounded-t ${d.current ? 'opacity-60' : ''} ${color}`} style={{ height: `${(d.v / max) * 85}%`, minHeight: d.v ? 2 : 0 }} />
          </div>
        ))}
      </div>
      <div className="flex gap-1 mt-1">{data.map(d => <span key={d.k} className="flex-1 min-w-0 text-center text-[9px] text-gray-400 truncate">{d.label}</span>)}</div>
      {sub && <p className="text-[10px] text-gray-400 mt-1">{sub}</p>}
    </div>
  );
};
const kfmt = (v) => (v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `${Math.round(v / 1e3)}k` : String(Math.round(v)));

export const EstadisticasModal = ({ isOpen, onClose, students = [], scheduledClasses = [], allPayments = [] }) => {
  const data = React.useMemo(() => {
    if (!isOpen) return null;
    const now = new Date();
    const months = [];
    for (let i = 11; i >= 0; i--) { const d = new Date(now.getFullYear(), now.getMonth() - i, 1); months.push({ k: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`, label: `${MES[d.getMonth()]}${d.getMonth() === 0 || i === 11 ? ` ${String(d.getFullYear()).slice(2)}` : ''}`, current: i === 0 }); }
    const keys = new Set(months.map(m => m.k));
    const paid = {}, classesN = {}, pres = {}, abs = {}, activeSets = {}, altas = {};
    const add = (o, k, v) => { if (keys.has(k)) o[k] = (o[k] || 0) + v; };
    Object.entries(paidByPeriodMonth(allPayments || [], scheduledClasses || [])).forEach(([k, v]) => add(paid, k, v));
    const today = getLocalToday();
    (scheduledClasses || []).forEach(c => {
      if (!c?.classDate || c.status === 'cancelled') return;
      const ym = c.classDate.slice(0, 7);
      if (!keys.has(ym) || c.classDate > today) return;
      add(classesN, ym, 1);
      if (isPresent(c.attendanceStatus)) add(pres, ym, 1);
      if (isAbsent(c.attendanceStatus)) add(abs, ym, 1);
      if (c.studentId) { (activeSets[ym] = activeSets[ym] || new Set()).add(c.studentId); }
    });
    (students || []).forEach(s => add(altas, ymOf(s.createdAt), 1));
    const series = (o) => months.map(m => ({ ...m, v: o[m.k] || 0 }));
    const att = months.map(m => { const p = pres[m.k] || 0, a = abs[m.k] || 0; return { ...m, v: p + a ? Math.round((p / (p + a)) * 100) : 0 }; });
    // Ocupación: clases de las últimas 8 semanas por día y hora
    const from8 = addDays(-56);
    const heat = {}; let heatMax = 1;
    const typeCount = {};
    (scheduledClasses || []).forEach(c => {
      if (!c?.classDate || !c.startTime || c.status === 'cancelled' || c.classDate < from8 || c.classDate > today) return;
      const dow = new Date(`${c.classDate}T12:00:00`).getDay(); const h = Number(c.startTime.slice(0, 2));
      const k = `${dow}|${h}`; heat[k] = (heat[k] || 0) + 1; heatMax = Math.max(heatMax, heat[k]);
      const t = getClassTypeInfo(c.studentType).label; typeCount[t] = (typeCount[t] || 0) + 1;
    });
    const last12 = months.filter(m => !m.current);
    const total12 = last12.reduce((n, m) => n + (paid[m.k] || 0), 0);
    const activeNow = (students || []).filter(s => !s.isArchived).length;
    const curActive = activeSets[months[11].k]?.size || 0;
    const prevActive = activeSets[months[10].k]?.size || 0;
    return { months, paid: series(paid), classes: series(classesN), att, active: months.map(m => ({ ...m, v: activeSets[m.k]?.size || 0 })), altas: series(altas), heat, heatMax, typeCount, total12, avg: total12 / Math.max(1, last12.filter(m => paid[m.k]).length), activeNow, curActive, prevActive };
  }, [isOpen, students, scheduledClasses, allPayments]);

  const [pdfBusy, setPdfBusy] = React.useState(false);
  const exportPdf = async () => {
    if (!data || pdfBusy) return;
    setPdfBusy(true);
    try {
      const [{ default: jsPDF }, { buildEstadisticasPdf }] = await Promise.all([import('jspdf'), import('../utils/estadisticasPdf.js')]);
      buildEstadisticasPdf(jsPDF, data).save(`estadisticas-estudio-${getLocalToday()}.pdf`);
    } catch (e) {
      console.error(e); alert('No se pudo generar el PDF: ' + e.message);
    } finally { setPdfBusy(false); }
  };

  if (!isOpen || !data) return null;
  const hours = [12, 13, 14, 15, 16, 17, 18, 19, 20];
  const typeTotal = Object.values(data.typeCount).reduce((a, b) => a + b, 0) || 1;
  const Card = ({ title, children }) => <div className="rounded-2xl border border-gray-100 bg-white p-4"><p className="text-sm font-semibold text-gray-900 mb-3">{title}</p>{children}</div>;
  return (
    <Modal isOpen={isOpen} onClose={onClose} size="3xl" footer={<></>}>
      <ModalHeader icon="📊" title="Estadísticas del estudio" subtitle="Últimos 12 meses (el mes actual va más claro porque todavía no terminó)" />
      <div className="py-3 space-y-4">
        <div className="flex justify-end">
          <button type="button" onClick={exportPdf} disabled={pdfBusy}
            className="px-3.5 py-2 rounded-xl bg-[#993556] hover:bg-[#72243E] text-white text-xs font-semibold disabled:opacity-50">
            {pdfBusy ? 'Generando…' : '⬇ Exportar PDF'}
          </button>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {[[`$ ${formatMoneyAr(data.total12)}`, 'Cobrado (11 meses cerrados)'], [`$ ${formatMoneyAr(Math.round(data.avg))}`, 'Promedio por mes'], [String(data.curActive), `Alumnos con clases este mes (${data.curActive - data.prevActive >= 0 ? '+' : ''}${data.curActive - data.prevActive})`], [String(data.activeNow), 'Alumnos activos en la lista']].map(([v, l]) => (
            <div key={l} className="rounded-2xl bg-gray-50 px-3 py-3"><p className="text-lg font-bold text-gray-900 tabular-nums leading-tight">{v}</p><p className="text-[11px] text-gray-500">{l}</p></div>
          ))}
        </div>
        <Card title="Cobrado por mes"><Bars data={data.paid} fmt={kfmt} sub="Por el mes al que corresponde el cobro (abonos y clases sueltas), igual que el Panel de hoy." /></Card>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Card title="Alumnos con clases por mes"><Bars data={data.active} color="bg-sky-500" /></Card>
          <Card title="Clases dadas por mes"><Bars data={data.classes} color="bg-amber-500" /></Card>
          <Card title="Asistencia por mes (%)"><Bars data={data.att} fmt={(v) => `${v}%`} color="bg-emerald-500" sub="Presentes sobre clases marcadas (presente o ausente)." /></Card>
          <Card title="Alumnos nuevos por mes"><Bars data={data.altas} color="bg-violet-500" sub="Según la fecha en que se cargó cada alumno." /></Card>
        </div>
        <Card title="Horarios más usados (últimas 8 semanas)">
          <div className="overflow-x-auto">
            <table className="border-separate border-spacing-1 text-[11px]">
              <thead><tr><th />{hours.map(h => <th key={h} className="font-semibold text-gray-500 px-1">{h}h</th>)}</tr></thead>
              <tbody>{[1, 2, 3, 4, 5, 6].map(d => (
                <tr key={d}><td className="pr-2 font-semibold text-gray-600">{DAY[d]}</td>
                  {hours.map(h => { const n = data.heat[`${d}|${h}`] || 0; return <td key={h} title={`${DAY[d]} ${h}h: ${n} clases`} className="w-10 h-7 rounded text-center tabular-nums" style={{ background: n ? `rgba(153,53,86,${0.12 + 0.88 * (n / data.heatMax)})` : '#f6f3f4', color: n / data.heatMax > 0.5 ? '#fff' : '#555' }}>{n || ''}</td>; })}
                </tr>))}</tbody>
            </table>
          </div>
        </Card>
        <Card title="Tipo de clase (últimas 8 semanas)">
          <div className="flex h-4 rounded-full overflow-hidden">{Object.entries(data.typeCount).map(([t, n]) => <div key={t} className={getClassTypeInfo(t === 'Grupal' ? 'group' : t === 'Coral' ? 'choir' : t === 'Armonía' ? 'harmony' : 'individual').legend.split(' ')[0]} style={{ width: `${(n / typeTotal) * 100}%` }} />)}</div>
          <p className="text-xs text-gray-600 mt-2">{Object.entries(data.typeCount).map(([t, n]) => `${t}: ${n} (${Math.round((n / typeTotal) * 100)}%)`).join(' · ')}</p>
        </Card>
      </div>
    </Modal>
  );
};

// =====================================================================
// HORARIOS 2027 (dentro de Inscripción): qué turnos quedan ocupados por
// quienes confirmaron, cuáles se liberan y cuáles están en duda.
// rows: las filas de la inscripción ({ s, r, st }) · pub: anotados públicos.
// =====================================================================
const DAY_RX = [[/lun/i, 1], [/mar(?!z)/i, 2], [/mi[eé]/i, 3], [/jue/i, 4], [/vie/i, 5], [/s[aá]b/i, 6]];
export function parseSchedule(text) {
  const t = String(text || '');
  const day = DAY_RX.find(([rx]) => rx.test(t))?.[1];
  const m = t.match(/(\d{1,2})(?:[:.h](\d{2}))?\s*(?:hs?)?/i);
  if (!day || !m) return null;
  return { dow: day, time: `${String(Number(m[1])).padStart(2, '0')}:${m[2] || '00'}` };
}
const CONFIRMED = ['keep', 'keepSent', 'keepPaid'];
const FREEING = ['leave', 'released'];

export const Horarios2027Panel = ({ students = [], scheduledClasses = [], rows = [], pub = [] }) => {
  const [withFriSat, setWithFriSat] = React.useState(false);
  const [sel, setSel] = React.useState(null);
  const slots = React.useMemo(() => regularSlots(students, scheduledClasses), [students, scheduledClasses]);
  const rowBy = React.useMemo(() => new Map(rows.map(x => [x.s.id, x])), [rows]);

  // Lo nuevo que entra: cambios ya asignados y anotados públicos con horario.
  const incoming = React.useMemo(() => {
    const out = [];
    for (const x of rows) {
      if (!x.r?.assignedSchedule || FREEING.includes(x.st)) continue;
      const p = parseSchedule(x.r.assignedSchedule);
      if (p) out.push({ ...p, name: nameOf(x.s), kind: 'cambio' });
    }
    for (const p of pub) {
      if (p.test || p.status === 'descartado' || !p.assignedSchedule) continue;
      const q = parseSchedule(p.assignedSchedule);
      if (q) out.push({ ...q, name: `${p.firstName || ''} ${p.lastName || ''}`.trim(), kind: 'nuevo' });
    }
    return out;
  }, [rows, pub]);

  const occStatus = (o) => {
    const x = rowBy.get(o.sid);
    if (!x) return 'duda';
    if (FREEING.includes(x.st)) return 'libera';
    if (x.r?.assignedSchedule) {
      const p = parseSchedule(x.r.assignedSchedule);
      if (p && !(p.dow === o.dow && p.time === o.time)) return 'libera'; // se muda a otro turno
    }
    if (CONFIRMED.includes(x.st)) return x.st === 'keepPaid' ? 'pagado' : 'sigue';
    if (x.st === 'change') return 'cambio';
    return 'duda';
  };

  const days = withFriSat ? [1, 2, 3, 4, 5, 6] : [1, 2, 3, 4];
  const times = React.useMemo(() => {
    const t = new Set(['12:00', '14:00', '15:00', '16:00', '17:00', '18:00']); // 13 a 14: almuerzo
    slots.filter(s => days.includes(s.dow)).forEach(s => t.add(s.time));
    incoming.filter(s => days.includes(s.dow)).forEach(s => t.add(s.time));
    return [...t].sort();
  }, [slots, incoming, withFriSat]); // eslint-disable-line react-hooks/exhaustive-deps

  // Cada turno queda en uno de 3 estados, en palabras simples:
  //  disponible → nadie lo va a usar en 2027 (estaba libre o el alumno se va)
  //  pendiente  → todavía no se sabe (no respondió o pidió cambio)
  //  tomado     → alguien confirmó que sigue o tiene ese horario asignado
  const cellInfo = (dow, time) => {
    const occ = slots.filter(s => s.dow === dow && s.time === time).map(o => ({ ...o, st: occStatus(o) }));
    const inc = incoming.filter(s => s.dow === dow && s.time === time);
    const shared = occ.some(o => isSharedClassType(o.type));
    const staying = occ.filter(o => ['sigue', 'pagado'].includes(o.st));
    const unsure = occ.filter(o => ['duda', 'cambio'].includes(o.st));
    const leaving = occ.filter(o => o.st === 'libera');
    let state;
    if (staying.length || inc.length) state = 'tomado';
    else if (unsure.length) state = 'pendiente';
    else state = 'disponible';
    return { occ, inc, shared, staying, unsure, leaving, state };
  };
  const all = days.flatMap(d => times.map(t => ({ d, t, ...cellInfo(d, t) })));
  const byState = (st) => all.filter(c => c.state === st && !(st === 'disponible' && overlapsLunch(c.t, 60)));
  const why = (o) => o.st === 'cambio'
    ? `pidió cambio${rowBy.get(o.sid)?.r?.comment ? `: “${rowBy.get(o.sid).r.comment}”` : ''}`
    : 'todavía no respondió';
  const COLOR = { disponible: 'bg-emerald-100 border-emerald-300 text-emerald-900', pendiente: 'bg-amber-50 border-amber-300 text-amber-900', tomado: 'bg-gray-50 border-gray-200 text-gray-500', almuerzo: 'bg-gray-100 border-gray-200 text-gray-400' };
  const WORD = { disponible: 'Disponible', pendiente: 'Pendiente', tomado: 'Tomado', almuerzo: 'Almuerzo' };

  return (
    <div className="space-y-4">
      {/* 1. Lo que se puede ofrecer ya */}
      <div className="rounded-2xl border-2 border-emerald-300 bg-emerald-50 p-4">
        <p className="text-base font-bold text-emerald-900">✅ Horarios disponibles para ofrecer ({byState('disponible').length})</p>
        <p className="text-xs text-emerald-800 mb-2">Nadie los va a usar en {new Date().getFullYear() + 1}: estaban libres o el alumno dijo que no sigue.</p>
        <div className="flex flex-wrap gap-1.5">
          {byState('disponible').map(c => (
            <span key={`${c.d}${c.t}`} className="px-2.5 py-1 rounded-full bg-white border border-emerald-300 text-sm font-semibold text-emerald-900">
              {DAY[c.d]} {c.t}{c.leaving.length ? <span className="font-normal text-emerald-700"> · deja {c.leaving.map(o => o.name.split(' ')[0]).join(', ')}</span> : null}
            </span>
          ))}
          {!byState('disponible').length && <span className="text-sm text-emerald-800">Por ahora ninguno.</span>}
        </div>
      </div>

      {/* 2. Lo que todavía no se sabe */}
      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4">
        <p className="text-base font-bold text-amber-900">⏳ Pendientes: todavía no se sabe ({byState('pendiente').length})</p>
        <p className="text-xs text-amber-800 mb-2">Se liberan si el alumno no sigue o se cambia de horario.</p>
        <div className="divide-y divide-amber-100">
          {byState('pendiente').map(c => (
            <div key={`${c.d}${c.t}`} className="py-1.5 flex flex-wrap gap-x-2 text-sm">
              <span className="font-semibold text-amber-950 w-24 shrink-0">{DAY[c.d]} {c.t}</span>
              <span className="text-gray-700">{c.unsure.map(o => <span key={o.sid} className="block">{o.name} <span className="text-gray-500">— {why(o)}</span></span>)}</span>
            </div>
          ))}
          {!byState('pendiente').length && <p className="text-sm text-amber-800">Ninguno: ya respondieron todos.</p>}
        </div>
      </div>

      {/* 3. Tomados */}
      <details className="rounded-2xl border border-gray-200 p-4">
        <summary className="text-base font-bold text-gray-800 cursor-pointer">🔒 Tomados: confirmaron que siguen ({byState('tomado').length})</summary>
        <div className="mt-2 divide-y divide-gray-100">
          {byState('tomado').map(c => (
            <div key={`${c.d}${c.t}`} className="py-1.5 flex flex-wrap gap-x-2 text-sm">
              <span className="font-semibold text-gray-900 w-24 shrink-0">{DAY[c.d]} {c.t}</span>
              <span className="text-gray-700">
                {c.staying.map(o => <span key={o.sid} className="block">{o.name} <span className={o.st === 'pagado' ? 'text-emerald-700' : 'text-gray-500'}>— {o.st === 'pagado' ? 'matrícula pagada' : 'falta la matrícula'}</span></span>)}
                {c.inc.map((i, k) => <span key={k} className="block text-sky-800">{i.name} <span className="text-gray-500">— {i.kind === 'nuevo' ? 'alumno nuevo' : 'se cambia a este horario'}</span></span>)}
                {c.unsure.map(o => <span key={o.sid} className="block text-gray-500">{o.name} — {why(o)}</span>)}
              </span>
            </div>
          ))}
        </div>
      </details>

      {/* 4. Grilla, solo con 3 colores */}
      <div>
        <div className="flex items-center gap-3 text-xs text-gray-600 mb-1">
          <span className="font-semibold text-gray-800">Grilla semanal</span>
          <span><span className="inline-block w-3 h-3 rounded bg-emerald-200 border border-emerald-400 align-middle" /> Disponible</span>
          <span><span className="inline-block w-3 h-3 rounded bg-amber-100 border border-amber-300 align-middle" /> Pendiente</span>
          <span><span className="inline-block w-3 h-3 rounded bg-gray-100 border border-gray-300 align-middle" /> Tomado</span>
          <label className="ml-auto flex items-center gap-1.5"><input type="checkbox" checked={withFriSat} onChange={(e) => setWithFriSat(e.target.checked)} className="accent-[#993556]" /> Viernes y sábado</label>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] border-separate border-spacing-1 text-xs">
            <thead><tr><th className="w-12" />{days.map(d => <th key={d} className="text-left font-semibold text-gray-700 px-1">{DAY[d]}</th>)}</tr></thead>
            <tbody>
              {times.map(t => (
                <tr key={t}>
                  <td className="text-right pr-1 font-semibold text-gray-500 tabular-nums">{t}</td>
                  {days.map(d => {
                    const c0 = cellInfo(d, t);
                    const c = (c0.state === 'disponible' && overlapsLunch(t, 60)) ? { ...c0, state: 'almuerzo' } : c0;
                    const names = c.state === 'tomado' ? [...c.staying.map(o => o.name), ...c.inc.map(i => i.name)] : c.state === 'pendiente' ? c.unsure.map(o => o.name) : [];
                    return (
                      <td key={d} className={`rounded-lg border px-2 py-1.5 ${COLOR[c.state]}`}>
                        <span className="block font-bold">{WORD[c.state]}{c.shared ? ` · ${getClassTypeInfo(c.occ[0].type).label}` : ''}</span>
                        {names.length > 0 && <span className="block truncate text-[11px] opacity-80">{names.map(n => short(n)).join(', ')}</span>}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <p className="text-[11px] text-gray-400">Se arma con el horario fijo de cada alumno (sus clases de las últimas y próximas 5 semanas) y lo que respondió en la inscripción. Se actualiza solo.</p>
    </div>
  );
};
