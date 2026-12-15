// Inscripción al ciclo siguiente (ej. 2027).
//
// Los alumnos actuales, desde su portal, eligen: seguir con su horario,
// pedir un cambio (sin ver horarios libres: se coordina por WhatsApp) o no
// seguir. Si siguen, pagan la matrícula subiendo el comprobante.
// El staff ve todo desde "Inscripción" en el menú del admin.
//
// Datos:
//   artifacts/{appId}/enrollments/{cycle}                 configuración
//   artifacts/{appId}/enrollments/{cycle}/students/{id}   respuesta de cada alumno
// No toca entradas, clases ni pagos existentes.
import React from 'react';
import { collection as fsCollection, doc, onSnapshot, query, where, setDoc, deleteDoc, updateDoc, addDoc, serverTimestamp, Timestamp, deleteField } from 'firebase/firestore';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { Modal, ModalHeader } from './Modal.jsx';
import { MinimalReceiptUpload } from './UploadComponents.jsx';
import { getClassTypeInfo } from '../utils/classHelpers.js';
import { buildWhatsappLink, isValidArgWhatsappNumber } from '../utils/whatsapp.js';
import { appConfirm, appPrompt } from '../utils/dialogs.js';
import { getLocalToday } from '../utils/dateHelpers.js';
import { auth } from '../firebaseConfig.js';
import { Horarios2027Panel } from './AdminInsights.jsx';

const cfgPath = (appId, cycle) => `artifacts/${appId}/enrollments/${cycle}`;
const respPath = (appId, cycle, sid) => `artifacts/${appId}/enrollments/${cycle}/students/${sid}`;

// Texto que acompaña a la matrícula (se puede editar desde el admin).
export const DEFAULT_ENROLLMENT_NOTE = 'La matrícula reserva tu lugar para empezar el ciclo. Durante el año, tu horario se mantiene mientras sigas viniendo con la cuota al día: si en algún momento hacés una pausa (por ejemplo, en las vacaciones de invierno), ese horario puede pasar a otra persona y, cuando vuelvas, buscamos juntos uno nuevo.';

const DAYS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const fmtMoney = (n) => new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 }).format(Number(n) || 0);
const fmtDMY = (ymd) => { const [y, m, d] = String(ymd || '').split('-'); return d ? `${Number(d)}/${Number(m)}` : ''; };
const toDate = (v) => (v?.toDate ? v.toDate() : v ? new Date(v) : null);
const fmtWhen = (v) => {
  const d = toDate(v); if (!d) return '';
  return `${DAYS[d.getDay()].toLowerCase()} ${d.getDate()}/${d.getMonth() + 1} a las ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const nameOf = (s) => s?.name || s?.fullName || 'Sin nombre';

// Horario actual: el día+hora+tipo que más se repite en sus clases de las
// últimas semanas y las próximas. Si tiene dos por semana, devuelve los dos.
export const currentScheduleFrom = (classes = []) => {
  const today = getLocalToday();
  const from = new Date(); from.setDate(from.getDate() - 35);
  const fromStr = `${from.getFullYear()}-${String(from.getMonth() + 1).padStart(2, '0')}-${String(from.getDate()).padStart(2, '0')}`;
  const counts = new Map();
  for (const c of classes) {
    if (!c?.classDate || !c?.startTime || c.status === 'cancelled') continue;
    if (c.classDate < fromStr) continue;
    const dow = new Date(`${c.classDate}T12:00:00`).getDay();
    const key = `${dow}|${c.startTime}|${c.studentType || 'individual'}`;
    const prev = counts.get(key) || { n: 0, future: false };
    counts.set(key, { n: prev.n + 1, future: prev.future || c.classDate >= today });
  }
  const list = [...counts.entries()].map(([k, v]) => { const [dow, time, type] = k.split('|'); return { dow: Number(dow), time, type, ...v }; })
    .sort((a, b) => b.n - a.n);
  if (!list.length) return null;
  const top = list.filter(x => x.n >= Math.max(2, list[0].n / 2)).slice(0, 3);
  const chosen = top.length ? top : [list[0]];
  chosen.sort((a, b) => ((a.dow + 6) % 7) - ((b.dow + 6) % 7) || a.time.localeCompare(b.time));
  const label = chosen.map(x => `${DAYS[x.dow]} ${x.time}`).join(' y ');
  const typeLabel = getClassTypeInfo(chosen[0].type)?.label || '';
  return { label, typeLabel, full: typeLabel ? `${label} · ${typeLabel}` : label };
};

const useActiveEnrollment = (db, appId) => {
  const [cfg, setCfg] = React.useState(null);
  React.useEffect(() => {
    if (!db || !appId) return;
    return onSnapshot(query(fsCollection(db, `artifacts/${appId}/enrollments`), where('active', '==', true)),
      (s) => { const d = s.docs.map(x => ({ id: x.id, ...x.data() })).sort((a, b) => String(b.cycle).localeCompare(String(a.cycle)))[0]; setCfg(d || null); },
      () => setCfg(null));
  }, [db, appId]);
  return cfg;
};

const useNow = (ms = 30000) => {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t); }, [ms]);
  return now;
};

// =====================================================================
// PORTAL DEL ALUMNO
// =====================================================================
export const EnrollmentStudentCard = ({ db, appId, student, preview = false, showToast }) => {
  const cfg = useActiveEnrollment(db, appId);
  const [resp, setResp] = React.useState(undefined);
  const [classes, setClasses] = React.useState([]);
  const [mode, setMode] = React.useState(null); // 'change' | 'leave' | null
  const [comment, setComment] = React.useState('');
  const [editing, setEditing] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const now = useNow(preview ? 60000 : 30000);
  const sid = student?.id;
  const cycle = cfg?.id;
  const toast = (t, k) => { try { showToast && showToast(t, k); } catch {} };

  React.useEffect(() => {
    if (!db || !appId || !cycle || !sid) return;
    return onSnapshot(doc(db, respPath(appId, cycle, sid)), (s) => setResp(s.exists() ? s.data() : null), () => setResp(null));
  }, [db, appId, cycle, sid]);
  React.useEffect(() => {
    if (!db || !appId || !sid || !cycle) return;
    return onSnapshot(query(fsCollection(db, `artifacts/${appId}/scheduledClasses`), where('studentId', '==', sid)),
      (s) => setClasses(s.docs.map(d => d.data())), () => setClasses([]));
  }, [db, appId, sid, cycle]);

  const sched = React.useMemo(() => currentScheduleFrom(classes), [classes]);
  if (!cfg || !sid || resp === undefined) return null;
  // Modo prueba: solo la ven los alumnos elegidos (y, si se pidió, abierta ya).
  const testIds = Array.isArray(cfg.testStudentIds) ? cfg.testStudentIds : [];
  const isTester = testIds.includes(sid);
  if (cfg.testOnly && !isTester) return null;

  const openAt = toDate(cfg.studentsOpenAt)?.getTime() || 0;
  const announceDays = Number(cfg.announceDays ?? 7);
  const today = getLocalToday();
  const deadline = cfg.payDeadline || '';
  const baseFee = Number(cfg.fee) || 0;
  const newFee = Number(cfg.publicFee ?? 80000) || 0;
  const pastDeadline = !!deadline && today > deadline;
  // Beneficio de alumno actual: precio especial hasta la fecha límite; después,
  // el mismo precio que un alumno nuevo. (Los dados de alta desde el
  // formulario público ya traen su precio en resp.fee.)
  const hasOwnFee = resp?.fee != null;
  const fee = hasOwnFee ? Number(resp.fee) || 0 : (pastDeadline ? newFee : baseFee);
  const promo = !hasOwnFee && newFee > baseFee;
  const isOpen = now >= openAt || (isTester && cfg.testOpenNow === true);
  if (!isOpen && now < openAt - announceDays * 86400000) return null;
  if (today > `${cycle}-03-31` && (!resp || resp.matriculaPaid || resp.choice === 'leave')) return null;
  if (resp && deadline) { const end = new Date(`${deadline}T12:00:00`); end.setDate(end.getDate() + 45); if (Date.now() > end.getTime() && resp.matriculaPaid) return null; }

  const save = async (choice, extra = {}) => {
    if (preview) { toast('Vista previa: no se guarda nada.', 'info'); return; }
    setSaving(true);
    try {
      await setDoc(doc(db, respPath(appId, cycle, sid)), {
        studentId: sid, studentName: nameOf(student), cycle, choice,
        comment: extra.comment || '', currentSchedule: sched?.full || '',
        respondedAt: resp?.respondedAt || serverTimestamp(), updatedAt: serverTimestamp(),
      }, { merge: true });
      setMode(null); setEditing(false); setComment('');
    } catch (e) { console.error(e); toast('No se pudo guardar. Probá de nuevo.', 'error'); }
    finally { setSaving(false); }
  };
  const markReceipt = async () => {
    if (preview) return;
    try { await setDoc(doc(db, respPath(appId, cycle, sid)), { receiptSentAt: serverTimestamp(), updatedAt: serverTimestamp() }, { merge: true }); } catch {}
  };

  const Head = ({ badge }) => (
    <div className="bg-[#993556] text-white px-4 py-3.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold opacity-80">Ciclo {cycle}{cfg.testOnly ? ' · PRUEBA' : ''}</span>
        {badge}
      </div>
      <p className="text-base font-semibold leading-tight mt-0.5">{cfg.title || `Inscripción ${cycle}`}</p>
      <p className="text-xs opacity-85 mt-0.5">Reservá tu lugar para el año que viene</p>
    </div>
  );
  const contact = cfg.contactName || 'China';
  const note = (cfg.note ?? DEFAULT_ENROLLMENT_NOTE) || '';
  const NoteBox = () => (note ? (
    <div className="rounded-2xl bg-gray-50 px-3 py-2.5 text-xs text-gray-600 leading-relaxed"><b className="text-gray-800">Para tener en cuenta:</b> {note}</div>
  ) : null);
  const PromoBox = () => (promo ? (
    pastDeadline ? (
      <div className="rounded-2xl bg-gray-50 px-3 py-2.5 text-xs text-gray-700">El beneficio para alumnos actuales venció el {fmtDMY(deadline)}. La matrícula {cycle} ahora es de <b>${fmtMoney(newFee)}</b>, igual que para alumnos nuevos, y el lugar se confirma según disponibilidad.</div>
    ) : (
      <div className="rounded-2xl border border-amber-200 bg-amber-50 px-3 py-2.5">
        <p className="text-[11px] font-semibold text-amber-900">🎁 Beneficio exclusivo para alumnos del estudio</p>
        <p className="mt-0.5 text-gray-900"><span className="text-sm text-gray-400 line-through mr-1.5">${fmtMoney(newFee)}</span><span className="text-xl font-semibold">${fmtMoney(baseFee)}</span></p>
        <p className="text-xs text-amber-900 mt-0.5">Pagando hasta el <b>{fmtDMY(deadline)}</b>. Desde el día siguiente, la matrícula pasa a ${fmtMoney(newFee)} (precio de alumnos nuevos) y el lugar deja de estar reservado.</p>
      </div>
    )
  ) : null);
  const SchedBox = () => (
    <div className="rounded-2xl bg-rose-50 px-3 py-2.5 text-sm text-gray-900 flex items-center gap-2">
      <span>📅</span>
      <span>{sched ? <><b className="font-semibold">{sched.label}</b>{sched.typeLabel ? ` · ${sched.typeLabel}` : ''}</> : 'Tu horario lo confirmamos por WhatsApp'}</span>
    </div>
  );
  const wrap = (children, strong = false) => (
    <div className={`rounded-3xl overflow-hidden bg-white ${strong ? 'border-2 border-[#993556]' : 'border border-gray-100'}`}>{children}</div>
  );

  // ---- Antes de abrir: aviso con cuenta regresiva ----
  if (!isOpen) {
    const diff = Math.max(0, openAt - now);
    const d = Math.floor(diff / 86400000), h = Math.floor((diff % 86400000) / 3600000), m = Math.floor((diff % 3600000) / 60000);
    return wrap(<>
      <Head />
      <div className="p-4 space-y-3">
        <p className="text-sm text-gray-700">Abre para alumnos del estudio el <b>{fmtWhen(cfg.studentsOpenAt)}</b>, antes que el público.</p>
        <div className="flex justify-center gap-6 py-1">
          {[[d, 'días'], [h, 'horas'], [m, 'min']].map(([v, l]) => (
            <div key={l} className="text-center"><p className="text-2xl font-semibold text-gray-900 tabular-nums leading-none">{v}</p><p className="text-[11px] text-gray-500 mt-1">{l}</p></div>
          ))}
        </div>
        <SchedBox />
        <p className="text-xs text-gray-500">Ese día vas a poder confirmar que seguís con tu horario.</p>
        <PromoBox />
      </div>
    </>);
  }

  const paidBlock = (
    <div className="space-y-2">
      {resp?.matriculaPaid ? (
        <div className="rounded-2xl bg-emerald-50 px-3 py-2.5 text-sm text-emerald-800"><b>✓ Matrícula {cycle} pagada.</b> ¡Ya estás inscripto/a!</div>
      ) : (<>
        <p className="text-sm text-gray-700">Para confirmar tu lugar, solo tenés que abonar la matrícula {cycle} de <b>${fmtMoney(fee)}</b> y mandar el comprobante acá abajo. No hace falta completar nada más.</p>
        <PromoBox />
        <NoteBox />
        {resp?.receiptSentAt && <div className="rounded-2xl bg-amber-50 px-3 py-2.5 text-xs text-amber-900"><b>🕐 Comprobante enviado.</b> Lo revisamos y te avisamos.</div>}
        {!preview && (
          <MinimalReceiptUpload appId={appId} student={student} totalHoy={fee} variant="v2" title={`Matrícula ${cycle}`}
            chip={{ text: deadline ? `Hasta el ${fmtDMY(deadline)}` : 'Matrícula', cls: 'bg-amber-100 text-amber-900' }}
            receipts={[]} onUploaded={markReceipt} />
        )}
      </>)}
    </div>
  );

  // ---- Ya respondió ----
  if (resp && resp.choice && !editing) {
    const canEdit = !resp.matriculaPaid && !resp.released;
    if (resp.released) {
      return wrap(<><Head /><div className="p-4 text-sm text-gray-700">Tu reserva para {cycle} se liberó porque no se registró el pago de la matrícula. Si querés seguir, escribinos por WhatsApp.</div></>);
    }
    if (resp.choice === 'leave') {
      return wrap(<><Head /><div className="p-4 space-y-2">
        <p className="text-sm text-gray-700">Nos contaste que en {cycle} no vas a seguir. ¡Gracias por este año! 💛</p>
        {canEdit && <button onClick={() => setEditing(true)} className="text-xs font-semibold text-[#993556]">Cambié de idea</button>}
      </div></>);
    }
    if (resp.choice === 'change' && !resp.assignedSchedule) {
      return wrap(<><Head badge={<span className="text-[11px] font-semibold bg-white/20 px-2 py-0.5 rounded-full">Pedido enviado</span>} /><div className="p-4 space-y-2">
        <p className="text-sm text-gray-800"><b>Recibimos tu pedido de cambio de horario.</b> {contact} te va a escribir por WhatsApp para coordinarlo. Cuando tengas el horario nuevo, acá vas a poder mandar el comprobante de la matrícula.</p>
        {resp.comment ? <p className="text-xs text-gray-500">Tu comentario: “{resp.comment}”</p> : null}
        {canEdit && <button onClick={() => setEditing(true)} className="text-xs font-semibold text-[#993556]">Cambiar mi respuesta</button>}
      </div></>);
    }
    const finalSched = resp.assignedSchedule || sched?.full || resp.currentSchedule || '';
    return wrap(<>
      <Head badge={resp.matriculaPaid ? <span className="text-[11px] font-semibold bg-emerald-400 text-emerald-950 px-2 py-0.5 rounded-full">Inscripto/a</span> : <span className="text-[11px] font-semibold bg-amber-300 text-amber-950 px-2 py-0.5 rounded-full">Falta la matrícula</span>} />
      <div className="p-4 space-y-3">
        <div className="text-center">
          <div className="w-11 h-11 rounded-full bg-emerald-50 text-emerald-600 grid place-items-center mx-auto text-xl">✓</div>
          <p className="text-base font-semibold text-gray-900 mt-1.5">Tu lugar {cycle} está reservado</p>
          {finalSched && <p className="text-sm text-gray-600">{finalSched}</p>}
        </div>
        {paidBlock}
        {canEdit && <button onClick={() => setEditing(true)} className="text-xs font-semibold text-[#993556]">Cambiar mi respuesta</button>}
      </div>
    </>, !resp.matriculaPaid);
  }

  // ---- Abierto, sin responder (o editando) ----
  return wrap(<>
    <Head badge={<span className="text-[11px] font-semibold bg-amber-300 text-amber-950 px-2 py-0.5 rounded-full">Abierto</span>} />
    <div className="p-4 space-y-3">
      {mode === null && (<>
        <p className="text-sm text-gray-700">Ya podés reservar tu lugar para {cycle}. Contanos cómo seguís:</p>
        <p className="text-sm font-semibold text-gray-900">¿Seguís en {cycle} con tu horario?</p>
        <SchedBox />
        <button disabled={saving} onClick={() => save('keep')} className="w-full py-3 rounded-2xl text-sm font-semibold text-white bg-[#993556] active:bg-[#72243E] disabled:opacity-60">
          {saving ? 'Guardando…' : 'Sí, sigo con mi horario'}
        </button>
        <button onClick={() => setMode('change')} className="w-full py-3 rounded-2xl text-sm font-semibold text-gray-800 bg-white border border-gray-300">Quiero cambiar de horario</button>
        <p className="text-[11px] text-gray-500 text-center -mt-1">El cambio lo coordinás con {contact} por WhatsApp.</p>
        <button onClick={() => setMode('leave')} className="w-full text-xs text-gray-500 py-1">No voy a seguir en {cycle}</button>
        <PromoBox />
        <NoteBox />
        {editing && <button onClick={() => setEditing(false)} className="w-full text-xs text-gray-400">Cancelar</button>}
      </>)}
      {mode === 'change' && (<>
        <p className="text-sm font-semibold text-gray-900">Pedir cambio de horario</p>
        <p className="text-xs text-gray-500">Contanos qué te queda mejor y {contact} te escribe por WhatsApp para coordinarlo.</p>
        <textarea value={comment} onChange={(e) => setComment(e.target.value.slice(0, 300))} rows={3} placeholder="Ej.: desde marzo salgo del trabajo a las 19"
          className="w-full rounded-2xl border border-gray-200 p-3 text-base focus:outline-none focus:ring-2 focus:ring-rose-200" />
        <button disabled={saving} onClick={() => save('change', { comment: comment.trim() })} className="w-full py-3 rounded-2xl text-sm font-semibold text-white bg-[#993556] disabled:opacity-60">{saving ? 'Enviando…' : 'Enviar pedido'}</button>
        <button onClick={() => setMode(null)} className="w-full text-xs text-gray-500">Volver</button>
      </>)}
      {mode === 'leave' && (<>
        <p className="text-sm text-gray-800">¿Confirmás que en {cycle} no vas a seguir? Tu horario va a quedar libre.</p>
        <button disabled={saving} onClick={() => save('leave')} className="w-full py-3 rounded-2xl text-sm font-semibold text-white bg-gray-800 disabled:opacity-60">{saving ? 'Guardando…' : 'Sí, no sigo'}</button>
        <button onClick={() => setMode(null)} className="w-full text-xs text-gray-500">Volver</button>
      </>)}
    </div>
  </>, true);
};

// =====================================================================
// ADMIN
// =====================================================================
const toLocalInput = (v) => {
  const d = toDate(v); if (!d) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
const STATUS = {
  keepPaid: { label: 'Inscripto/a', cls: 'bg-emerald-50 text-emerald-700' },
  keep: { label: 'Sigue · falta pagar', cls: 'bg-amber-50 text-amber-800' },
  keepSent: { label: 'Sigue · comprobante enviado', cls: 'bg-sky-50 text-sky-800' },
  change: { label: 'Pide cambio', cls: 'bg-rose-50 text-[#72243E]' },
  leave: { label: 'No sigue', cls: 'bg-gray-100 text-gray-600' },
  released: { label: 'Liberado', cls: 'bg-gray-100 text-gray-500 line-through' },
  none: { label: 'Sin responder', cls: 'bg-orange-50 text-orange-700' },
};
const statusOf = (r) => {
  if (!r || !r.choice) return 'none';
  if (r.released) return 'released';
  if (r.choice === 'leave') return 'leave';
  if (r.choice === 'change' && !r.assignedSchedule) return 'change';
  if (r.matriculaPaid) return 'keepPaid';
  return r.receiptSentAt ? 'keepSent' : 'keep';
};

export const EnrollmentAdminModal = ({ isOpen, onClose, db, appId, userId, students = [], scheduledClasses = [], showMessage }) => {
  const say = (t, k = 'success') => { try { showMessage && showMessage(t, k); } catch {} };
  const nextYear = String(new Date().getFullYear() + 1);
  const [cycle, setCycle] = React.useState(nextYear);
  const [cfg, setCfg] = React.useState(undefined);
  const [form, setForm] = React.useState(null);
  const [resps, setResps] = React.useState({});
  const [filter, setFilter] = React.useState('all');
  const [q, setQ] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [showCfg, setShowCfg] = React.useState(false);
  const [tab, setTab] = React.useState('alumnos');
  const [pub, setPub] = React.useState([]);
  const [pubFilter, setPubFilter] = React.useState('activos');

  React.useEffect(() => {
    if (!isOpen || !db || !appId) return;
    return onSnapshot(doc(db, cfgPath(appId, cycle)), (s) => setCfg(s.exists() ? s.data() : null), () => setCfg(null));
  }, [isOpen, db, appId, cycle]);
  React.useEffect(() => {
    if (!isOpen || !db || !appId) return;
    return onSnapshot(fsCollection(db, `${cfgPath(appId, cycle)}/students`), (s) => {
      const m = {}; s.docs.forEach(d => { m[d.id] = d.data(); }); setResps(m);
    }, () => setResps({}));
  }, [isOpen, db, appId, cycle]);
  React.useEffect(() => {
    if (!isOpen || !db || !appId) return;
    return onSnapshot(fsCollection(db, `${cfgPath(appId, cycle)}/public`), (s) => {
      setPub(s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (toDate(b.createdAt)?.getTime() || 0) - (toDate(a.createdAt)?.getTime() || 0)));
    }, () => setPub([]));
  }, [isOpen, db, appId, cycle]);
  React.useEffect(() => {
    if (cfg === undefined) return;
    const y = Number(cycle) - 1;
    setForm({
      title: cfg?.title || `Inscripción ${cycle}`,
      studentsOpenAt: cfg ? toLocalInput(cfg.studentsOpenAt) : `${y}-12-21T09:00`,
      publicOpenAt: cfg ? toLocalInput(cfg.publicOpenAt) : `${y}-12-22T09:00`,
      fee: cfg?.fee ?? 50000,
      payDeadline: cfg?.payDeadline || `${y}-12-31`,
      announceDays: cfg?.announceDays ?? 7,
      contactName: cfg?.contactName || 'China',
      publicFee: cfg?.publicFee ?? 80000,
      publicClosed: !!cfg?.publicClosed,
      note: cfg?.note ?? DEFAULT_ENROLLMENT_NOTE,
      active: cfg?.active ?? true,
      testOnly: cfg ? !!cfg.testOnly : true,
      testOpenNow: cfg ? !!cfg.testOpenNow : true,
      testStudentIds: Array.isArray(cfg?.testStudentIds) ? cfg.testStudentIds : [],
    });
    if (!cfg) setShowCfg(true);
  }, [cfg, cycle]);

  const classesBy = React.useMemo(() => {
    const m = new Map();
    for (const c of scheduledClasses || []) { if (!c?.studentId) continue; if (!m.has(c.studentId)) m.set(c.studentId, []); m.get(c.studentId).push(c); }
    return m;
  }, [scheduledClasses]);
  const rows = React.useMemo(() => (students || [])
    .filter(s => s && !s.isArchived)
    .map(s => ({ s, r: resps[s.id] || null, sched: currentScheduleFrom(classesBy.get(s.id) || []) }))
    .map(x => ({ ...x, st: statusOf(x.r) }))
    .sort((a, b) => nameOf(a.s).localeCompare(nameOf(b.s), 'es', { sensitivity: 'base' })), [students, resps, classesBy]);

  const count = (k) => rows.filter(x => (Array.isArray(k) ? k.includes(x.st) : x.st === k)).length;
  const unpaidKeep = rows.filter(x => ['keep', 'keepSent'].includes(x.st));
  // Dijeron que siguen pero todavía no mandaron el comprobante.
  const noReceipt = rows.filter(x => x.st === 'keep');
  const pastDeadline = cfg?.payDeadline && getLocalToday() > cfg.payDeadline;
  const FILTERS = [
    ['all', 'Todos', rows.length], ['none', 'Sin responder', count('none')], ['change', 'Piden cambio', count('change')],
    ['unpaid', 'Falta pagar', unpaidKeep.length], ['keepPaid', 'Inscriptos', count('keepPaid')], ['leave', 'No siguen', count(['leave', 'released'])],
  ];
  const visible = rows.filter(x => {
    if (q && !nameOf(x.s).toLowerCase().includes(q.toLowerCase())) return false;
    if (filter === 'all') return true;
    if (filter === 'unpaid') return ['keep', 'keepSent'].includes(x.st);
    if (filter === 'leave') return ['leave', 'released'].includes(x.st);
    return x.st === filter;
  });

  const saveCfg = async () => {
    if (!form) return;
    const a = new Date(form.studentsOpenAt), b = new Date(form.publicOpenAt);
    if (isNaN(a) || isNaN(b)) { say('Revisá las fechas.', 'error'); return; }
    if (b < a) { say('El público tiene que abrir después que los alumnos.', 'error'); return; }
    setBusy(true);
    try {
      await setDoc(doc(db, cfgPath(appId, cycle)), {
        cycle, title: form.title || `Inscripción ${cycle}`, studentsOpenAt: Timestamp.fromDate(a), publicOpenAt: Timestamp.fromDate(b),
        fee: Number(form.fee) || 0, payDeadline: form.payDeadline, announceDays: Number(form.announceDays) || 0, active: !!form.active,
        contactName: (form.contactName || '').trim() || 'China', note: (form.note || '').trim(),
        publicFee: Number(form.publicFee) || 0, publicClosed: !!form.publicClosed,
        publicTestToken: cfg?.publicTestToken || Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10),
        testOnly: !!form.testOnly, testOpenNow: !!form.testOpenNow, testStudentIds: form.testStudentIds || [],
        updatedAt: serverTimestamp(),
      }, { merge: true });
      say('Configuración guardada'); setShowCfg(false);
    } catch (e) { console.error(e); say(`Error: ${e.message}`, 'error'); }
    finally { setBusy(false); }
  };

  const resetTests = async () => {
    const ids = cfg?.testStudentIds || [];
    if (!ids.length || !(await appConfirm(`¿Borrar las respuestas de ${ids.length} alumno(s) de prueba? Vuelven a empezar de cero.`))) return;
    setBusy(true);
    try { for (const id of ids) await deleteDoc(doc(db, `${cfgPath(appId, cycle)}/students/${id}`)); say('Respuestas de prueba borradas'); }
    catch (e) { console.error(e); say(`Error: ${e.message}`, 'error'); }
    finally { setBusy(false); }
  };
  const patch = async (sid, data, msg) => {
    try {
      const st = students.find(s => s.id === sid);
      await setDoc(doc(db, `${cfgPath(appId, cycle)}/students/${sid}`), { studentId: sid, studentName: nameOf(st), cycle, ...data, updatedAt: serverTimestamp() }, { merge: true });
      if (msg) say(msg);
    } catch (e) { console.error(e); say(`Error: ${e.message}`, 'error'); }
  };
  const setChoice = (x, choice) => patch(x.s.id, { choice, currentSchedule: x.sched?.full || '', respondedAt: x.r?.respondedAt || serverTimestamp(), byStaff: true }, 'Respuesta cargada');
  const assign = async (x) => {
    const v = await appPrompt(`Horario ${cycle} para ${nameOf(x.s)} (ej. "Miércoles 16:00 · Individual"):`, x.r?.assignedSchedule || '');
    if (v === null || v === undefined) return;
    const t = String(v).trim();
    await patch(x.s.id, t ? { assignedSchedule: t } : { assignedSchedule: deleteField() }, t ? 'Horario asignado' : 'Horario quitado');
  };
  const togglePaid = async (x) => {
    const paid = !x.r?.matriculaPaid;
    if (!paid && !(await appConfirm('¿Desmarcar la matrícula como pagada?'))) return;
    await patch(x.s.id, paid ? { matriculaPaid: true, paidAt: serverTimestamp(), released: false } : { matriculaPaid: false, paidAt: deleteField() }, paid ? 'Matrícula marcada como pagada' : 'Desmarcada');
  };
  const release = async (x) => {
    const rel = !x.r?.released;
    if (rel && !(await appConfirm(`¿Liberar el horario de ${nameOf(x.s)}? Va a ver en su portal que su reserva se liberó.`))) return;
    await patch(x.s.id, { released: rel }, rel ? 'Horario liberado' : 'Reserva restaurada');
  };
  const releaseAllUnpaid = async () => {
    if (!unpaidKeep.length) return;
    if (!(await appConfirm(`¿Liberar ${unpaidKeep.length} horario(s) de quienes no pagaron la matrícula?\n\n${unpaidKeep.map(x => nameOf(x.s)).join(', ')}`))) return;
    setBusy(true);
    for (const x of unpaidKeep) await patch(x.s.id, { released: true });
    setBusy(false); say(`Se liberaron ${unpaidKeep.length} horario(s)`);
  };

  // Recordatorio de pago: queda como mensaje en el portal del alumno y le
  // llega la notificación al celular (si la tiene activada). Se anota la
  // fecha en su respuesta para ver a quién ya se le recordó.
  const payReminderText = (first) => `Hola${first ? ' ' + first : ''}! 🎶 Gracias por confirmar que seguís en ${cycle}. Para reservar tu lugar falta la matrícula de $${fmtMoney(cfg?.fee)}${cfg?.payDeadline ? ` (precio de beneficio hasta el ${fmtDMY(cfg.payDeadline)})` : ''}. La podés pagar y subir el comprobante desde tu portal, en Inicio. ¡Gracias!`;
  const sendPayReminder = async (list, { ask = true } = {}) => {
    const targets = cfg?.testOnly ? list.filter(x => (cfg.testStudentIds || []).includes(x.s.id)) : list;
    if (!targets.length) { say('No hay a quién recordarle.', 'info'); return; }
    let text = payReminderText(targets.length === 1 ? nameOf(targets[0].s).split(' ')[0] : '');
    if (ask) {
      const edited = await appPrompt(targets.length === 1 ? `Mensaje para ${nameOf(targets[0].s)}:` : `Mensaje para ${targets.length} alumnos (le llega a cada uno con su nombre):`, text, { multiline: true });
      if (edited == null || !String(edited).trim()) return;
      text = String(edited).trim();
    }
    setBusy(true);
    let ok = 0;
    try {
      for (const x of targets) {
        const first = nameOf(x.s).split(' ')[0];
        const personal = targets.length > 1 ? text.replace(/^Hola!/, `Hola ${first}!`) : text;
        await addDoc(fsCollection(db, `artifacts/${appId}/studentMessages/${x.s.id}/messages`), {
          text: personal, createdAt: serverTimestamp(), author: auth?.currentUser?.email || '', type: 'direct',
          studentId: x.s.id, studentName: nameOf(x.s),
        });
        await setDoc(doc(db, respPath(appId, cycle, x.s.id)), { payReminderAt: serverTimestamp(), payReminders: (x.r?.payReminders || 0) + 1 }, { merge: true });
        ok++;
      }
      let sent = 0;
      try {
        const fn = httpsCallable(getFunctions(), 'sendPushNotification');
        const r = await fn({ studentIds: targets.map(x => x.s.id), title: 'Estudio Sandra Paloschi 🎵', body: targets.length === 1 ? text : `Recordá pagar la matrícula ${cycle} para confirmar tu lugar 🎶`, appId, url: `/#/checkin?a=${appId}` });
        sent = r.data?.sent || 0;
      } catch (e) { console.error(e); }
      say(`Mensaje enviado a ${ok} alumno${ok === 1 ? '' : 's'}${sent ? ` (+${sent} notificación${sent === 1 ? '' : 'es'})` : ''}.`);
    } catch (e) { console.error(e); say(`Se enviaron ${ok}; falló el resto: ${e.message}`, 'error'); }
    finally { setBusy(false); }
  };

  const notify = async (idsIn, body) => {
    const ids = cfg?.testOnly ? idsIn.filter(id => (cfg.testStudentIds || []).includes(id)) : idsIn;
    if (!ids.length) { say('No hay a quién avisar.', 'info'); return; }
    if (!(await appConfirm(`¿Mandar una notificación a ${ids.length} alumno(s)?\n\n"${body}"`))) return;
    setBusy(true);
    try {
      const fn = httpsCallable(getFunctions(), 'sendPushNotification');
      const r = await fn({ studentIds: ids, title: 'Estudio Sandra Paloschi 🎵', body, appId, url: `/#/checkin?a=${appId}` });
      say(`Notificación enviada a ${r.data?.sent || 0} celular(es).`);
    } catch (e) { console.error(e); say('No se pudo enviar la notificación.', 'error'); }
    finally { setBusy(false); }
  };

  const waLink = (x) => {
    const raw = x.s.whatsapp || x.s.contactInfo || '';
    if (!isValidArgWhatsappNumber(raw)) return null;
    const first = nameOf(x.s).split(' ')[0];
    const msg = x.st === 'change'
      ? `Hola ${first}! Vimos tu pedido de cambio de horario para ${cycle}${x.r?.comment ? ` ("${x.r.comment}")` : ''}. Te podemos ofrecer: `
      : x.st === 'none' ? `Hola ${first}! Ya está abierta la inscripción ${cycle} en tu portal del estudio. ¿Seguís con tu horario? `
      : `Hola ${first}! Te recordamos que para confirmar tu lugar en ${cycle} falta la matrícula de $${fmtMoney(cfg?.fee)}${cfg?.payDeadline ? ` (hasta el ${fmtDMY(cfg.payDeadline)})` : ''}. La podés pagar desde tu portal subiendo el comprobante.`;
    return buildWhatsappLink(raw, msg);
  };

  if (!isOpen) return null;
  const opened = cfg && Date.now() >= (toDate(cfg.studentsOpenAt)?.getTime() || 0);

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="2xl" footer={<></>}>
      <ModalHeader icon="📝" title={`Inscripción ${cycle}`} subtitle={cfg ? `Alumnos: ${fmtWhen(cfg.studentsOpenAt)} · Público: ${fmtWhen(cfg.publicOpenAt)}` : 'Sin configurar todavía'} />
      <div className="py-3 space-y-4">

        <div className="flex flex-wrap items-center gap-2">
          <select value={cycle} onChange={(e) => setCycle(e.target.value)} className="px-2 py-1.5 rounded-lg border border-gray-200 text-sm">
            {[Number(nextYear) - 1, Number(nextYear), Number(nextYear) + 1].map(y => <option key={y} value={String(y)}>Ciclo {y}</option>)}
          </select>
          {cfg && <span className={`text-[11px] font-semibold px-2 py-1 rounded-full ${cfg.active ? (opened ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-800') : 'bg-gray-100 text-gray-500'}`}>
            {!cfg.active ? 'Desactivada (los alumnos no la ven)' : cfg.testOnly ? `🧪 Modo prueba: solo ${(cfg.testStudentIds || []).length} alumno(s)` : opened ? 'Abierta para alumnos' : `Se anuncia ${cfg.announceDays ?? 7} días antes`}
          </span>}
          <button onClick={() => setShowCfg(v => !v)} className="ml-auto px-3 py-1.5 rounded-lg text-xs font-semibold text-gray-700 bg-gray-100 hover:bg-gray-200">⚙ Configurar</button>
        </div>

        {showCfg && form && (
          <div className="rounded-2xl border border-gray-200 bg-gray-50 p-3 sm:p-4 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs text-gray-700">
            <label className="flex flex-col gap-1">Abre para alumnos<input type="datetime-local" value={form.studentsOpenAt} onChange={(e) => setForm(f => ({ ...f, studentsOpenAt: e.target.value }))} className="px-2 py-2 rounded-lg border border-gray-200 bg-white text-sm" /></label>
            <label className="flex flex-col gap-1">Abre para el público<input type="datetime-local" value={form.publicOpenAt} onChange={(e) => setForm(f => ({ ...f, publicOpenAt: e.target.value }))} className="px-2 py-2 rounded-lg border border-gray-200 bg-white text-sm" /></label>
            <label className="flex flex-col gap-1">Matrícula ($)<input type="number" min="0" value={form.fee} onChange={(e) => setForm(f => ({ ...f, fee: e.target.value }))} className="px-2 py-2 rounded-lg border border-gray-200 bg-white text-sm" /></label>
            <label className="flex flex-col gap-1">Pagar hasta<input type="date" value={form.payDeadline} onChange={(e) => setForm(f => ({ ...f, payDeadline: e.target.value }))} className="px-2 py-2 rounded-lg border border-gray-200 bg-white text-sm" /></label>
            <label className="flex flex-col gap-1">Mostrar el aviso desde (días antes)<input type="number" min="0" max="60" value={form.announceDays} onChange={(e) => setForm(f => ({ ...f, announceDays: e.target.value }))} className="px-2 py-2 rounded-lg border border-gray-200 bg-white text-sm" /></label>
            <label className="flex flex-col gap-1">Matrícula para alumnos nuevos ($)<input type="number" min="0" value={form.publicFee} onChange={(e) => setForm(f => ({ ...f, publicFee: e.target.value }))} className="px-2 py-2 rounded-lg border border-gray-200 bg-white text-sm" /></label>
            <label className="flex items-center gap-2 mt-5"><input type="checkbox" checked={!!form.publicClosed} onChange={(e) => setForm(f => ({ ...f, publicClosed: e.target.checked }))} className="accent-[#993556]" /> Cerrar el formulario público</label>
            <label className="flex flex-col gap-1">Quién coordina los cambios<input value={form.contactName} onChange={(e) => setForm(f => ({ ...f, contactName: e.target.value }))} className="px-2 py-2 rounded-lg border border-gray-200 bg-white text-sm" /></label>
            <label className="flex flex-col gap-1 sm:col-span-2">Aclaración sobre la matrícula (la ven los alumnos)<textarea rows={3} value={form.note} onChange={(e) => setForm(f => ({ ...f, note: e.target.value }))} className="px-2 py-2 rounded-lg border border-gray-200 bg-white text-sm" /></label>
            <label className="flex items-center gap-2 mt-5"><input type="checkbox" checked={!!form.active} onChange={(e) => setForm(f => ({ ...f, active: e.target.checked }))} className="accent-[#993556]" /> Activa (los alumnos la ven en su portal)</label>
            <div className="sm:col-span-2 rounded-xl border border-amber-200 bg-amber-50 p-3 space-y-2">
              <label className="flex items-center gap-2 font-semibold text-amber-900"><input type="checkbox" checked={!!form.testOnly} onChange={(e) => setForm(f => ({ ...f, testOnly: e.target.checked }))} className="accent-[#993556]" /> 🧪 Modo prueba: solo la ven los alumnos de abajo</label>
              <label className="flex items-center gap-2 text-amber-900"><input type="checkbox" checked={!!form.testOpenNow} onChange={(e) => setForm(f => ({ ...f, testOpenNow: e.target.checked }))} className="accent-[#993556]" /> Para ellos, abrirla ya (sin esperar la fecha)</label>
              <div className="flex flex-wrap items-center gap-1.5">
                {(form.testStudentIds || []).map(id => (
                  <span key={id} className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-white border border-amber-200 text-[11px]">{nameOf(students.find(s => s.id === id)) || id}
                    <button onClick={() => setForm(f => ({ ...f, testStudentIds: f.testStudentIds.filter(x => x !== id) }))} className="text-gray-400 hover:text-red-600">✕</button></span>
                ))}
                <select value="" onChange={(e) => { const v = e.target.value; if (v) setForm(f => ({ ...f, testStudentIds: [...new Set([...(f.testStudentIds || []), v])] })); }} className="px-2 py-1 rounded-lg border border-amber-200 bg-white text-[11px]">
                  <option value="">+ Agregar alumno de prueba</option>
                  {[...(students || [])].filter(s => s && !s.isArchived && !(form.testStudentIds || []).includes(s.id)).sort((a, b) => nameOf(a).localeCompare(nameOf(b), 'es')).map(s => <option key={s.id} value={s.id}>{nameOf(s)}</option>)}
                </select>
              </div>
              <p className="text-[11px] text-amber-800">Cuando termines de probar: tocá "Borrar respuestas de prueba", destildá el modo prueba y guardá. Ahí la ven todos, en la fecha configurada.</p>
            </div>
            <div className="sm:col-span-2 flex justify-end gap-2">
              {cfg && (cfg.testStudentIds || []).length > 0 && <button onClick={resetTests} disabled={busy} className="mr-auto px-3 py-2 rounded-lg text-xs font-semibold text-amber-900 bg-amber-100 disabled:opacity-50">Borrar respuestas de prueba</button>}
              {cfg && <button onClick={() => setShowCfg(false)} className="px-3 py-2 rounded-lg text-xs font-semibold text-gray-600">Cancelar</button>}
              <button onClick={saveCfg} disabled={busy} className="px-4 py-2 rounded-lg text-xs font-bold text-white bg-[#993556] disabled:opacity-50">{cfg ? 'Guardar' : `Crear inscripción ${cycle}`}</button>
            </div>
          </div>
        )}

        {cfg && (
          <div className="flex gap-1 p-1 rounded-xl bg-gray-100 w-fit">
            {[['alumnos', `Alumnos actuales (${rows.length})`], ['publico', `Público (${pub.filter(p => p.status !== 'descartado' && !p.test).length})`], ['horarios', `Horarios ${cycle}`]].map(([k, l]) => (
              <button key={k} onClick={() => setTab(k)} className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${tab === k ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500'}`}>{l}</button>
            ))}
          </div>
        )}

        {cfg && tab === 'horarios' && (
          <Horarios2027Panel students={students} scheduledClasses={scheduledClasses} rows={rows} pub={pub} />
        )}

        {cfg && tab === 'publico' && (
          <PublicPanel db={db} appId={appId} userId={userId} cycle={cycle} cfg={cfg} pub={pub} filter={pubFilter} setFilter={setPubFilter} say={say} students={students} />
        )}

        {cfg && tab === 'alumnos' && (<>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
            {[['Inscriptos', count('keepPaid'), 'text-emerald-700'], ['Falta pagar', unpaidKeep.length, 'text-amber-700'], ['Piden cambio', count('change'), 'text-[#993556]'], ['No siguen', count(['leave', 'released']), 'text-gray-500'], ['Sin responder', count('none'), 'text-orange-600']].map(([l, n, c]) => (
              <div key={l} className="rounded-xl bg-gray-50 px-3 py-2 text-center"><p className={`text-xl font-bold tabular-nums ${c}`}>{n}</p><p className="text-[11px] text-gray-500">{l}</p></div>
            ))}
          </div>

          <div className="flex flex-wrap gap-2">
            <button disabled={busy} onClick={() => notify(rows.filter(x => x.st === 'none').map(x => x.s.id), `Ya podés confirmar tu lugar para ${cycle} desde tu portal 🎵`)} className="px-3 py-2 rounded-xl text-xs font-bold text-white bg-[#993556] disabled:opacity-50">🔔 Avisar a los {count('none')} sin responder</button>
            <button disabled={busy || !noReceipt.length} onClick={() => sendPayReminder(noReceipt)} className="px-3 py-2 rounded-xl text-xs font-bold text-[#72243E] bg-white border border-[#993556]/30 disabled:opacity-50">💬 Recordar pago a los {noReceipt.length} sin comprobante</button>
          </div>

          {pastDeadline && unpaidKeep.length > 0 && (
            <div className="rounded-2xl border border-red-200 bg-red-50 p-3 flex flex-wrap items-center gap-2 text-sm text-red-800">
              <span className="flex-1 min-w-[200px]"><b>Venció el beneficio ({fmtDMY(cfg.payDeadline)}).</b> {unpaidKeep.length} alumno(s) no pagaron: si siguen, ahora pagan ${fmtMoney(cfg.publicFee ?? 80000)} y su horario ya no está reservado.</span>
              <button onClick={releaseAllUnpaid} disabled={busy} className="px-3 py-2 rounded-xl text-xs font-bold text-white bg-red-600 disabled:opacity-50">Revisar y liberar horarios</button>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-1.5">
            {FILTERS.map(([k, l, n]) => (
              <button key={k} onClick={() => setFilter(k)} className={`px-2.5 py-1 rounded-full text-[11px] font-semibold ${filter === k ? 'bg-[#993556] text-white' : 'bg-white border border-gray-200 text-gray-600'}`}>{l} {n}</button>
            ))}
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar alumno…" className="ml-auto w-40 px-2 py-1 rounded-lg border border-gray-200 text-xs" />
          </div>

          <div className="rounded-2xl border border-gray-100 bg-white overflow-hidden divide-y divide-gray-50">
            {visible.length === 0 && <p className="p-4 text-xs text-gray-400 text-center">No hay alumnos en este filtro.</p>}
            {visible.map(x => {
              const S = STATUS[x.st]; const wa = waLink(x);
              return (
                <div key={x.s.id} className="px-3 py-2.5 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="flex-1 min-w-[140px] font-semibold text-gray-900 truncate">{nameOf(x.s)}</span>
                    <span className="text-xs text-gray-500">{x.r?.assignedSchedule ? <>{x.sched?.label || x.r?.currentSchedule || '—'} → <b className="text-gray-800">{x.r.assignedSchedule}</b></> : (x.sched?.full || x.r?.currentSchedule || 'Sin horario fijo')}</span>
                    <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full whitespace-nowrap ${S.cls}`}>{S.label}</span>
                  </div>
                  {x.r?.comment && <p className="text-xs text-[#72243E] mt-1">💬 “{x.r.comment}”</p>}
                  <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                    {x.st === 'keep' && <button disabled={busy} onClick={() => sendPayReminder([x])} className="px-2 py-1 rounded-lg text-[11px] font-semibold text-white bg-[#993556] disabled:opacity-50">💬 Recordar pago</button>}
                    {x.st === 'keep' && x.r?.payReminderAt && <span className="text-[10px] text-gray-400">recordado {x.r.payReminders > 1 ? `${x.r.payReminders} veces, ` : ''}el {(() => { const d = toDate(x.r.payReminderAt); return d ? `${d.getDate()}/${d.getMonth() + 1}` : ''; })()}</span>}
                    {wa && <a href={wa} target="_blank" rel="noreferrer" className="px-2 py-1 rounded-lg text-[11px] font-semibold text-white bg-[#25D366]">WhatsApp</a>}
                    {(x.st === 'change' || x.r?.assignedSchedule) && <button onClick={() => assign(x)} className="px-2 py-1 rounded-lg text-[11px] font-semibold text-[#72243E] bg-rose-50">{x.r?.assignedSchedule ? 'Cambiar horario' : 'Asignar horario'}</button>}
                    {x.r?.choice && x.r.choice !== 'leave' && !x.r?.released && (x.st !== 'change') && (
                      <button onClick={() => togglePaid(x)} className={`px-2 py-1 rounded-lg text-[11px] font-semibold ${x.r?.matriculaPaid ? 'text-emerald-700 bg-emerald-50' : 'text-gray-700 bg-gray-100'}`}>{x.r?.matriculaPaid ? '✓ Matrícula pagada' : 'Marcar matrícula pagada'}</button>
                    )}
                    {['keep', 'keepSent', 'released'].includes(x.st) && <button onClick={() => release(x)} className="px-2 py-1 rounded-lg text-[11px] font-semibold text-gray-500 bg-gray-50">{x.r?.released ? 'Restaurar reserva' : 'Liberar'}</button>}
                    <select value="" title="Solo si te contestó por WhatsApp: lo que responde desde la app se carga solo" onChange={(e) => { if (e.target.value) setChoice(x, e.target.value); }} className="ml-auto px-1.5 py-1 rounded-lg border border-dashed border-gray-200 text-[11px] text-gray-400 bg-white">
                      <option value="">✎ Cargar a mano…</option>
                      <option value="keep">Sigue con su horario</option>
                      <option value="change">Pide cambio</option>
                      <option value="leave">No sigue</option>
                    </select>
                  </div>
                </div>
              );
            })}
          </div>
          <p className="text-[11px] text-gray-400">Lo que cada alumno responde desde su app aparece acá solo, al instante. Los comprobantes de matrícula llegan a <b>Recibos</b> como siempre: cuando lo valides, marcá acá "Matrícula pagada". "Cargar a mano" es solo para los que te contestan por WhatsApp.</p>
        </>)}
      </div>
    </Modal>
  );
};


// ---------------- Pestaña "Público" ----------------
const PUB_STATUS = {
  nuevo: ['Nuevo', 'bg-sky-50 text-sky-800'],
  contactado: ['Contactado', 'bg-amber-50 text-amber-800'],
  asignado: ['Horario asignado', 'bg-rose-50 text-[#72243E]'],
  alumno: ['Ya es alumno', 'bg-emerald-50 text-emerald-700'],
  descartado: ['Descartado', 'bg-gray-100 text-gray-500'],
};
const L = {
  classType: { individual: 'Individual', group: 'Grupal', choir: 'Coral', harmony: 'Armonía', unsure: 'No sabe' },
  experience: { none: 'nunca cantó', some: 'un poco', yes: 'con profe' },
  days: { lun: 'Lun', mar: 'Mar', mie: 'Mié', jue: 'Jue', vie: 'Vie', sab: 'Sáb' },
  slots: { manana: 'mañana', tarde: 'tarde', noche: 'noche', '12-14': '12-13 hs', '14-16': '14-16 hs', '16-19': '16-19 hs' },
  source: { instagram: 'Instagram', recomendacion: 'Recomendación', google: 'Google', muestra: 'Muestra', otro: 'Otro' },
};

const PublicPanel = ({ db, appId, userId, cycle, cfg, pub, filter, setFilter, say, students }) => {
  const link = `${window.location.origin}/inscripcion${cycle}`;
  const testLink = `${window.location.origin}/#/anotarme?t=${cfg.publicTestToken || ''}`;
  const copy = async (t) => { try { await navigator.clipboard.writeText(t); say('Link copiado'); } catch { say(t, 'info'); } };
  const ref = (id) => doc(db, `${cfgPath(appId, cycle)}/public/${id}`);
  const upd = async (p, data, msg) => { try { await updateDoc(ref(p.id), { ...data, updatedAt: serverTimestamp() }); if (msg) say(msg); } catch (e) { console.error(e); say(`Error: ${e.message}`, 'error'); } };

  const assign = async (p) => {
    const v = await appPrompt(`Horario ${cycle} para ${p.firstName} ${p.lastName} (ej. "Miércoles 16:00 · Individual"):`, p.assignedSchedule || '');
    if (v === null || v === undefined) return;
    const t = String(v).trim();
    await upd(p, t ? { assignedSchedule: t, status: p.status === 'alumno' ? 'alumno' : 'asignado' } : { assignedSchedule: deleteField() }, t ? 'Horario asignado' : 'Horario quitado');
  };
  const toStudent = async (p) => {
    if (!userId) { say('Falta la sesión del admin. Recargá la página.', 'error'); return; }
    let dni = String(p.dni || '').replace(/\D/g, '');
    if (dni.length < 7) {
      const v = await appPrompt(`DNI de ${p.firstName} ${p.lastName} (lo usa para entrar a su portal):`, dni);
      if (v === null || v === undefined) return;
      dni = String(v).replace(/\D/g, '');
      if (dni.length < 7) { say('DNI inválido.', 'error'); return; }
    }
    const fullName = `${p.firstName} ${p.lastName}`.trim();
    const dup = (students || []).find(s => String(s.dni || '') === dni);
    if (dup && !(await appConfirm(`Ya hay un alumno con ese DNI (${dup.name || dup.fullName}). ¿Crear otro igual?`))) return;
    if (!(await appConfirm(`¿Dar de alta a ${fullName} como alumno?\n\nVa a poder entrar al portal con su DNI y ahí pagar la matrícula de $${fmtMoney(cfg.publicFee ?? 80000)}.`))) return;
    try {
      const pin4 = dni.slice(-4);
      const wa = p.minor && p.guardianWhatsapp ? p.guardianWhatsapp : p.whatsapp;
      const typeMap = { individual: 'individual', group: 'group', choir: 'choir', harmony: 'harmony' };
      const notes = [
        `Inscripción ${cycle} (formulario público).`,
        p.minor ? `Menor (${p.age}). Responsable: ${p.guardianName} · ${p.guardianWhatsapp}. WhatsApp propio: ${p.whatsapp}.` : `Edad: ${p.age}.`,
        p.comment ? `Comentario: ${p.comment}` : '',
      ].filter(Boolean).join(' ');
      const st = await addDoc(fsCollection(db, `artifacts/${appId}/students`), {
        name: fullName, contactInfo: [wa, p.email].filter(Boolean).join(' / ') || '-',
        whatsapp: wa, email: p.email || '', dni, pin4, birthDate: null, vocal: '', level: '',
        defaultClassType: typeMap[p.classType] || 'individual', notes, createdAt: new Date(), userId,
      });
      await setDoc(doc(db, `artifacts/${appId}/pinIndex/${pin4}/entries/${st.id}`), { studentId: st.id, studentName: fullName, dniLast4: pin4, createdAt: new Date() });
      await setDoc(doc(db, `${cfgPath(appId, cycle)}/students/${st.id}`), {
        studentId: st.id, studentName: fullName, cycle, choice: 'keep', fromPublic: true,
        fee: Number(cfg.publicFee ?? 80000), currentSchedule: '', ...(p.assignedSchedule ? { assignedSchedule: p.assignedSchedule } : {}),
        respondedAt: serverTimestamp(), updatedAt: serverTimestamp(), byStaff: true,
      }, { merge: true });
      await upd(p, { status: 'alumno', studentId: st.id, dni });
      say(`${fullName} ya es alumno. Entra al portal con su DNI.`);
    } catch (e) { console.error(e); say(`Error: ${e.message}`, 'error'); }
  };
  const remove = async (p) => {
    if (!(await appConfirm(`¿Borrar la inscripción de prueba de ${p.firstName} ${p.lastName}?`))) return;
    try { await deleteDoc(ref(p.id)); say('Borrada'); } catch (e) { say(`Error: ${e.message}`, 'error'); }
  };
  const waLink = (p) => {
    const raw = p.minor && p.guardianWhatsapp ? p.guardianWhatsapp : p.whatsapp;
    const hi = p.minor ? `Hola ${p.guardianName.split(' ')[0] || ''}! Te escribo del Estudio de Canto Sandra Paloschi por la inscripción de ${p.firstName} para ${cycle}.` : `Hola ${p.firstName}! Te escribo del Estudio de Canto Sandra Paloschi por tu inscripción ${cycle}.`;
    return buildWhatsappLink(raw, `${hi} `);
  };

  const shown = pub.filter(p => filter === 'todos' ? true : filter === 'activos' ? (p.status !== 'descartado' && p.status !== 'alumno') : p.status === filter);
  return (
    <div className="space-y-3">
      <div className="rounded-2xl border border-gray-100 bg-gray-50 p-3 text-xs text-gray-700 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold">Link para compartir:</span>
          <code className="px-2 py-1 rounded bg-white border border-gray-200 text-[11px] break-all">{link}</code>
          <button onClick={() => copy(link)} className="px-2 py-1 rounded-lg bg-[#993556] text-white font-semibold">Copiar</button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span>Abre: <b>{fmtWhen(cfg.publicOpenAt)}</b>{cfg.publicClosed ? ' · ahora está CERRADO' : ''} · Matrícula nuevos: <b>${fmtMoney(cfg.publicFee ?? 80000)}</b></span>
          {cfg.publicTestToken && <button onClick={() => copy(testLink)} className="px-2 py-1 rounded-lg bg-amber-100 text-amber-900 font-semibold">🧪 Copiar link de prueba (abre ya)</button>}
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {[['activos', 'Pendientes'], ['nuevo', 'Nuevos'], ['contactado', 'Contactados'], ['asignado', 'Con horario'], ['alumno', 'Ya alumnos'], ['descartado', 'Descartados'], ['todos', 'Todos']].map(([k, l]) => (
          <button key={k} onClick={() => setFilter(k)} className={`px-2.5 py-1 rounded-full text-[11px] font-semibold ${filter === k ? 'bg-[#993556] text-white' : 'bg-white border border-gray-200 text-gray-600'}`}>
            {l} {k === 'todos' ? pub.length : k === 'activos' ? pub.filter(p => p.status !== 'descartado' && p.status !== 'alumno').length : pub.filter(p => p.status === k).length}
          </button>
        ))}
      </div>
      <div className="rounded-2xl border border-gray-100 bg-white divide-y divide-gray-50">
        {shown.length === 0 && <p className="p-4 text-xs text-gray-400 text-center">No hay anotados en este filtro.</p>}
        {shown.map(p => {
          const S = PUB_STATUS[p.status] || PUB_STATUS.nuevo; const wa = waLink(p);
          const when = toDate(p.createdAt);
          return (
            <div key={p.id} className="px-3 py-3 text-sm space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="flex-1 min-w-[150px] font-semibold text-gray-900">{p.firstName} {p.lastName}{p.test ? <span className="ml-1.5 text-[10px] font-bold text-amber-700">PRUEBA</span> : null}</span>
                <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${S[1]}`}>{S[0]}</span>
              </div>
              <p className="text-xs text-gray-600">
                {p.age} años · {L.classType[p.classType] || '—'} · {L.experience[p.experience] || '—'}
                {(p.days || []).length ? ` · ${(p.days || []).map(d => L.days[d]).join(', ')}` : ''}{(p.slots || []).length ? ` (${(p.slots || []).map(x => L.slots[x]).join(', ')})` : ''}
                {p.source ? ` · ${L.source[p.source]}` : ''}{when ? ` · ${when.toLocaleDateString('es-AR')} ${when.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })}` : ''}
              </p>
              <p className="text-xs text-gray-500">📱 {p.whatsapp} · ✉️ {p.email}{p.dni ? ` · DNI ${p.dni}` : ''}</p>
              {p.minor && <p className="text-xs text-[#72243E]">Menor · Responsable: {p.guardianName} · {p.guardianWhatsapp}</p>}
              {p.comment && <p className="text-xs text-gray-700">💬 “{p.comment}”</p>}
              {p.assignedSchedule && <p className="text-xs text-gray-800">🗓 Horario: <b>{p.assignedSchedule}</b></p>}
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                {wa && <a href={wa} target="_blank" rel="noreferrer" onClick={() => { if (p.status === 'nuevo') upd(p, { status: 'contactado' }); }} className="px-2 py-1 rounded-lg text-[11px] font-semibold text-white bg-[#25D366]">WhatsApp</a>}
                {p.status !== 'alumno' && <button onClick={() => assign(p)} className="px-2 py-1 rounded-lg text-[11px] font-semibold text-[#72243E] bg-rose-50">{p.assignedSchedule ? 'Cambiar horario' : 'Asignar horario'}</button>}
                {p.status !== 'alumno' && <button onClick={() => toStudent(p)} className="px-2 py-1 rounded-lg text-[11px] font-semibold text-emerald-800 bg-emerald-50">Pasar a alumno</button>}
                {p.status !== 'alumno' && (
                  <select value={p.status || 'nuevo'} onChange={(e) => upd(p, { status: e.target.value })} className="px-1.5 py-1 rounded-lg border border-gray-200 text-[11px] text-gray-600 bg-white">
                    {['nuevo', 'contactado', 'asignado', 'descartado'].map(k => <option key={k} value={k}>{PUB_STATUS[k][0]}</option>)}
                  </select>
                )}
                {p.test && <button onClick={() => remove(p)} className="ml-auto px-2 py-1 rounded-lg text-[11px] font-semibold text-gray-500 bg-gray-50">Borrar prueba</button>}
              </div>
            </div>
          );
        })}
      </div>
      <p className="text-[11px] text-gray-400">"Pasar a alumno" lo da de alta con su DNI (entra al portal con él) y le deja lista la matrícula para pagar desde su portal. Después agendale sus clases como siempre.</p>
    </div>
  );
};
