import React, { useState, useMemo, useEffect } from 'react';
import { paidByPeriodMonth } from '../utils/finance.js';
import { ErrorLogBanner, BackupStatusBanner } from './ErrorLogPanel.jsx';
import { collection as fsCollection, collectionGroup, query, where, getDocs, doc, updateDoc, onSnapshot } from 'firebase/firestore';
import { isPresent, isAbsent } from '../utils/studentHelpers.js';
import { formatMoneyAr } from '../utils/money.js';
import { mapClassTypeToSpanish, getClassTypeInfo } from '../utils/classHelpers.js';
import { surchargeDay } from '../utils/businessRules.js';
import { useAmountsHidden } from '../context/PrivacyContext.jsx';

// ── Helpers ──────────────────────────────────────────────────────────────────
const todayKey = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
};

const monthPrefix = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
};

const fmtHoy = () => new Date().toLocaleDateString('es-AR', {
  weekday: 'long', day: 'numeric', month: 'long'
});

// ── Alerta de cumpleaños ─────────────────────────────────────────────────────
function BirthdayBanner({ students }) {
  const today  = new Date();
  const mm     = today.getMonth() + 1;
  const dd     = today.getDate();

  const birthdays = useMemo(() => {
    return (students || []).filter(s => {
      if (!s.birthDate || s.isArchived) return false;
      try {
        const b = new Date(s.birthDate + 'T00:00:00');
        // Check today AND next 2 days
        for (let offset = 0; offset <= 2; offset++) {
          const check = new Date(today);
          check.setDate(check.getDate() + offset);
          if (b.getMonth() + 1 === check.getMonth() + 1 && b.getDate() === check.getDate()) {
            return true;
          }
        }
      } catch {}
      return false;
    }).map(s => {
      const b = new Date(s.birthDate + 'T00:00:00');
      const isToday = b.getMonth() + 1 === mm && b.getDate() === dd;
      return { ...s, isToday };
    });
  }, [students]);

  if (!birthdays.length) return null;

  return (
    <div className="flex items-start gap-3 px-4 py-3 bg-amber-50 border border-amber-200 rounded-xl">
      <span className="text-2xl flex-shrink-0">🎂</span>
      <div className="flex-1">
        {birthdays.map(s => (
          <p key={s.id} className="text-sm text-amber-800 font-semibold">
            {s.isToday ? '¡Hoy es el cumpleaños' : 'Próximo cumpleaños'} de{' '}
            <span className="font-black">{s.name}</span>
            {!s.isToday && (() => {
              const b = new Date(s.birthDate + 'T00:00:00');
              const diff = new Date(new Date().getFullYear(), b.getMonth(), b.getDate()) - new Date(new Date().getFullYear(), today.getMonth(), today.getDate());
              const days = Math.round(diff / 86400000);
              return <span className="font-normal text-amber-600"> — en {days} día{days !== 1 ? 's' : ''}</span>;
            })()}
          </p>
        ))}
      </div>
    </div>
  );
}

// ── Asistencia pendiente (hoy + atrasadas) ───────────────────────────────────
function UnmarkedAttendanceBanner({ scheduledClasses, students, onOpenAttendance, db, appId }) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const [localStatus, setLocalStatus] = useState({});
  const [busyId, setBusyId] = useState(null);

  const unmarked = useMemo(() => {
    return (scheduledClasses || [])
      .filter(c => {
        if (!c.classDate || c.status === 'cancelled') return false;
        if (localStatus[c.id]) return false; // ya lo marqué localmente, sacarlo de la lista
        try {
          const dt = new Date(c.classDate + 'T00:00:00');
          return dt <= today && !isPresent(c.attendanceStatus) && !isAbsent(c.attendanceStatus);
        } catch { return false; }
      })
      .sort((a, b) => {
        const dateCmp = (a.classDate || '').localeCompare(b.classDate || '');
        if (dateCmp !== 0) return dateCmp;
        return (a.startTime || a.classTime || '').localeCompare(b.startTime || b.classTime || '');
      });
  }, [scheduledClasses, localStatus]);

  const mark = async (cls, status) => {
    if (!db || !appId) return;
    setBusyId(cls.id);
    try {
      await updateDoc(doc(db, `artifacts/${appId}/scheduledClasses`, cls.id), { attendanceStatus: status });
      setLocalStatus(prev => ({ ...prev, [cls.id]: status }));
    } catch {} finally { setBusyId(null); }
  };

  if (!unmarked.length) return null;

  const isToday = (d) => d === todayKey();
  const oldest = unmarked[0];
  const atrasadasCount = unmarked.filter(c => !isToday(c.classDate)).length;

  return (
    <div className="rounded-xl border border-amber-300 bg-amber-50 p-3.5">
      <div className="flex items-start gap-2.5">
        <span className="text-xl flex-shrink-0">⏰</span>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-black text-amber-900">
            {unmarked.length} clase{unmarked.length !== 1 ? 's' : ''} sin marcar presente/ausente
          </p>
          <p className="text-xs text-amber-700 mt-0.5">
            {atrasadasCount > 0
              ? `Incluye ${atrasadasCount} de días anteriores — la más vieja es del ${formatDateShort(oldest.classDate)}.`
              : 'Todas son de hoy.'}
          </p>
        </div>
      </div>
      <div className="mt-2.5 space-y-1 max-h-52 overflow-y-auto">
        {unmarked.slice(0, 12).map(cls => {
          const stu = (students || []).find(s => s.id === cls.studentId);
          const name = stu?.name || cls.studentName || 'Alumno';
          const busy = busyId === cls.id;
          return (
            <div key={cls.id}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-white border border-amber-200">
              <button onClick={() => onOpenAttendance && onOpenAttendance([cls])}
                className="flex items-center gap-2 flex-1 min-w-0 text-left">
                <span className="text-[11px] font-bold text-amber-700 tabular-nums flex-shrink-0">{formatDateShort(cls.classDate)}</span>
                <span className="text-xs text-gray-700 font-medium truncate flex-1">{name}</span>
                <span className="text-[11px] text-gray-400 flex-shrink-0">{cls.startTime || cls.classTime || ''}</span>
              </button>
              <div className="flex gap-1 flex-shrink-0">
                <button onClick={() => mark(cls, 'presente')} disabled={busy}
                  title="Marcar presente"
                  className="w-7 h-7 rounded-lg text-xs font-bold bg-gray-100 text-gray-400 hover:bg-green-100 hover:text-green-600 transition disabled:opacity-40">
                  ✓
                </button>
                <button onClick={() => mark(cls, 'ausente')} disabled={busy}
                  title="Marcar ausente"
                  className="w-7 h-7 rounded-lg text-xs font-bold bg-gray-100 text-gray-400 hover:bg-red-100 hover:text-red-500 transition disabled:opacity-40">
                  ✗
                </button>
              </div>
            </div>
          );
        })}
        {unmarked.length > 12 && (
          <p className="text-[11px] text-amber-600 text-center pt-1">+ {unmarked.length - 12} más</p>
        )}
      </div>
    </div>
  );
}

function formatDateShort(dateStr) {
  try {
    const d = new Date(dateStr + 'T00:00:00');
    return d.toLocaleDateString('es-AR', { day: 'numeric', month: 'short' });
  } catch { return dateStr || ''; }
}

// ── Métricas ──────────────────────────────────────────────────────────────────
// Barritas de ecualizador — la misma firma visual del catálogo público y de
// la propuesta de rediseño, acá como acento discreto detrás del número.
function MiniWave({ bars, className = '' }) {
  return (
    <div className={`absolute right-2.5 bottom-2.5 flex items-end gap-[2.5px] h-4 opacity-40 ${className}`} aria-hidden="true">
      {bars.map((h, i) => <span key={i} className="w-[3px] rounded-sm bg-current" style={{ height: `${h}%` }} />)}
    </div>
  );
}

function MetricCard({ icon, value, label, color = 'gray', sub = '', isMoney = false }) {
  const { amountsHidden } = useAmountsHidden();
  const colors = {
    rose:   { card: 'bg-rose-50 border-rose-100', val: 'text-rose-700', icon: 'text-rose-400' },
    green:  { card: 'bg-green-50 border-green-100', val: 'text-green-700', icon: 'text-green-400' },
    blue:   { card: 'bg-blue-50 border-blue-100', val: 'text-blue-700', icon: 'text-blue-400' },
    amber:  { card: 'bg-amber-50 border-amber-100', val: 'text-amber-700', icon: 'text-amber-400' },
    gray:   { card: 'bg-gray-50 border-gray-100', val: 'text-gray-700', icon: 'text-gray-400' },
    purple: { card: 'bg-purple-50 border-purple-100', val: 'text-purple-700', icon: 'text-purple-400' },
  };
  const c = colors[color] || colors.gray;
  return (
    <div className={`relative overflow-hidden rounded-xl border p-3 ${c.card}`}>
      <div className={`mb-1.5 ${c.icon}`}>{icon}</div>
      <div className={`font-ticket text-xl font-semibold leading-none tabular-nums ${c.val}`}>{isMoney && amountsHidden ? '••••••' : value}</div>
      <div className="text-[11px] font-medium text-gray-500 mt-1 leading-tight">{label}</div>
      {sub && !(isMoney && amountsHidden) && <div className="text-[10px] text-gray-400 mt-0.5">{sub}</div>}
      <MiniWave bars={[40, 75, 55, 95]} className={c.val} />
    </div>
  );
}

// ── Clases de hoy: línea del día ─────────────────────────────────────────────
// Deuda "real" de hoy: lo pendiente de este mes y de meses anteriores. Los
// abonos ya cargados para el mes que viene no cuentan como deuda.
const curYM = () => monthPrefix();
const ymOfItem = (it) => String(it.classDate || it.periodStartDate || '').slice(0, 7);
export const debtNowOf = (stu) => {
  if (!stu) return 0;
  if (!Array.isArray(stu.unpaidItems)) return stu.pendingBalance || 0;
  const ym = curYM();
  return stu.unpaidItems
    .filter(it => { const m = ymOfItem(it); return !m || m <= ym; })
    .reduce((n, it) => n + (Number(it.amount || it.price) || 0), 0);
};

const hhmmToMin = (t) => { const [h, m] = String(t || '0:0').split(':').map(Number); return (h || 0) * 60 + (m || 0); };

const FACE_TINTS = ['bg-rose-100 text-rose-800', 'bg-sky-100 text-sky-800', 'bg-emerald-100 text-emerald-800', 'bg-amber-100 text-amber-800', 'bg-violet-100 text-violet-800'];
function Face({ stu, name, size = 40, ringCls = 'ring-gray-200', dim = false, ringW = 3, offset = true }) {
  const [broken, setBroken] = useState(false);
  const initials = (name || '?').split(' ').filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase();
  const tint = FACE_TINTS[(name || '').length % FACE_TINTS.length];
  const showImg = stu?.photoURL && !broken;
  return (
    <span className={`block rounded-full overflow-hidden ${ringW === 3 ? 'ring-[3px]' : 'ring-2'} ${ringCls} ${offset ? 'ring-offset-1' : ''} ${showImg ? 'bg-gray-100' : tint} flex-shrink-0 ${dim ? 'grayscale opacity-60' : ''}`}
      style={{ width: size, height: size }}>
      {showImg
        ? <img src={stu.photoURL} alt="" draggable={false} onError={() => setBroken(true)} className="w-full h-full object-cover pointer-events-none" />
        : <span className="w-full h-full flex items-center justify-center font-black" style={{ fontSize: Math.max(9, Math.round(size * 0.32)) }}>{initials}</span>}
    </span>
  );
}

// Clase compartida: hasta 3 caritas superpuestas y "+N" si hay más.
function FaceStack({ classes, stuOf, size, ringCls }) {
  const shown = classes.slice(0, classes.length > 3 ? 2 : 3);
  const extra = classes.length - shown.length;
  const mini = Math.round(size * 0.68);
  const step = Math.round(mini * 0.55);
  const count = shown.length + (extra > 0 ? 1 : 0);
  const width = mini + step * (count - 1);
  return (
    <span className="relative block flex-shrink-0" style={{ width, height: size }}>
      {shown.map((c, i) => {
        const s = stuOf(c);
        return (
          <span key={c.id} className="absolute rounded-full border-2 border-white" style={{ left: i * step, top: (size - mini) / 2, zIndex: 10 - i }}>
            <Face stu={s} name={s?.name || c.studentName} size={mini} ringCls={ringCls} ringW={2} offset={false} />
          </span>
        );
      })}
      {extra > 0 && (
        <span className={`absolute rounded-full border-2 border-white bg-gray-900 text-white flex items-center justify-center font-black ring-2 ${ringCls}`}
          style={{ left: shown.length * step, top: (size - mini) / 2, width: mini, height: mini, fontSize: Math.max(9, Math.round(mini * 0.34)), zIndex: 1 }}>
          +{extra}
        </span>
      )}
    </span>
  );
}

function LongPressButton({ onTap, onLong, children, ...rest }) {
  const t = React.useRef(null);
  const fired = React.useRef(false);
  const start = () => { fired.current = false; clearTimeout(t.current); t.current = setTimeout(() => { fired.current = true; onLong && onLong(); }, 500); };
  const end = () => clearTimeout(t.current);
  return (
    <button type="button" {...rest}
      onPointerDown={start} onPointerUp={end} onPointerLeave={end} onPointerCancel={end}
      onContextMenu={(e) => e.preventDefault()}
      onClick={() => { if (fired.current) return; onTap && onTap(); }}
      style={{ WebkitTouchCallout: 'none' }}>
      {children}
    </button>
  );
}

function TodayClasses({ classes, students, db, appId, onOpenAttendance }) {
  const [localStatus, setLocalStatus] = useState({});
  const [, setTick] = useState(0);
  useEffect(() => { const id = setInterval(() => setTick(t => t + 1), 60000); return () => clearInterval(id); }, []);

  const statusOf = (cls) => (cls.id in localStatus ? localStatus[cls.id] : cls.attendanceStatus);
  const mark = async (cls, status) => {
    setLocalStatus(prev => ({ ...prev, [cls.id]: status }));
    try { await updateDoc(doc(db, `artifacts/${appId}/scheduledClasses`, cls.id), { attendanceStatus: status }); }
    catch (e) { console.error(e); setLocalStatus(prev => { const n = { ...prev }; delete n[cls.id]; return n; }); }
  };
  const cycle = (cls) => {
    const st = statusOf(cls);
    mark(cls, isPresent(st) ? 'ausente' : isAbsent(st) ? null : 'presente');
  };

  // Agrupar por horario: una clase grupal (varios alumnos) es un solo lugar en la línea.
  const slots = useMemo(() => {
    const map = new Map();
    classes.forEach(c => {
      const t = c.startTime || c.classTime || '';
      const key = c.studentType && c.studentType !== 'individual' ? `${t}|${c.studentType}` : `${t}|${c.id}`;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(c);
    });
    return Array.from(map.values());
  }, [classes]);

  if (!slots.length) {
    return <div className="text-center py-6 text-gray-400 text-sm">Sin clases programadas para hoy</div>;
  }

  const stuOf = (c) => (students || []).find(s => s.id === c.studentId);
  const nowMin = new Date().getHours() * 60 + new Date().getMinutes();
  const startOf = (g) => hhmmToMin(g[0].startTime || g[0].classTime);
  const endOf = (g) => g[0].endTime ? hhmmToMin(g[0].endTime) : startOf(g) + (Number(g[0].duration) || 60);
  let nowIdx = slots.findIndex(g => startOf(g) <= nowMin && nowMin < endOf(g));
  const nextIdx = slots.findIndex(g => startOf(g) > nowMin);
  const focus = [nowIdx, nextIdx].filter((i, k, arr) => i >= 0 && arr.indexOf(i) === k);

  const all = classes.map(statusOf);
  const p = all.filter(isPresent).length, a = all.filter(isAbsent).length;

  const slotState = (g) => {
    const sts = g.map(statusOf);
    if (sts.every(isPresent)) return 'p';
    if (sts.every(isAbsent)) return 'a';
    if (sts.some(x => isPresent(x) || isAbsent(x))) return 'mix';
    return '';
  };
  const ringFor = (st) => st === 'p' ? 'ring-green-500' : st === 'a' ? 'ring-rose-500' : st === 'mix' ? 'ring-amber-400' : 'ring-gray-200';

  // Que entren todas sin pisarse: más clases = fotos un poco más chicas.
  const av = slots.length <= 5 ? 40 : slots.length <= 7 ? 34 : 30;
  return (
    <div className="space-y-3">
      <p className="text-[11px] text-gray-500 -mt-1">
        {classes.length} alumno{classes.length !== 1 ? 's' : ''} · <span className="text-green-600 font-semibold">{p} presente{p !== 1 ? 's' : ''}</span> · <span className="text-rose-500 font-semibold">{a} ausente{a !== 1 ? 's' : ''}</span> · {classes.length - p - a} sin marcar
      </p>

      {/* Línea del día */}
      <div className="bg-white border border-gray-100 rounded-2xl px-2 py-3 overflow-x-auto">
        <div className="flex items-start gap-1.5" style={{ minWidth: slots.length > 8 ? slots.length * 44 : undefined }}>
          {slots.map((g, i) => {
            const isGroup = g.length > 1 || (g[0].studentType && g[0].studentType !== 'individual');
            const st = slotState(g);
            const first = g[0];
            const stu = stuOf(first);
            const debt = g.some(c => debtNowOf(stuOf(c)) > 0);
            const isNow = i === nowIdx;
            const past = endOf(g) <= nowMin;
            return (
              <LongPressButton key={first.id}
                onTap={() => isGroup ? onOpenAttendance && onOpenAttendance(g) : cycle(first)}
                onLong={() => onOpenAttendance && onOpenAttendance(g)}
                title={isGroup ? `${mapClassTypeToSpanish(first.studentType)} · ${g.length} alumnos` : (stu?.name || first.studentName)}
                className="flex-1 min-w-0 flex flex-col items-center gap-1 select-none touch-manipulation">
                <span className={`relative rounded-full ${isNow ? 'outline outline-2 outline-offset-[4px] outline-violet-500' : ''}`}>
                  {isGroup ? (
                    <FaceStack classes={g} stuOf={stuOf} size={av} ringCls={ringFor(st)} />
                  ) : (
                    <Face stu={stu} name={stu?.name || first.studentName} size={av} ringCls={ringFor(st)} dim={st === 'a'} />
                  )}
                  {debt && <span className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-rose-500 border-2 border-white" />}
                </span>
                <span className={`text-[10px] tabular-nums font-semibold ${isNow ? 'text-violet-600' : past ? 'text-gray-400' : 'text-gray-600'}`}>
                  {first.startTime || first.classTime}
                </span>
                {isGroup && <span className={`text-[9px] font-bold leading-none -mt-0.5 truncate max-w-full ${getClassTypeInfo(first.studentType).text}`}>{mapClassTypeToSpanish(first.studentType)}</span>}
              </LongPressButton>
            );
          })}
        </div>
      </div>

      {/* Ahora y próxima */}
      {focus.length > 0 ? (
        <div className="space-y-2">
          {focus.map(i => {
            const g = slots[i];
            const first = g[0];
            const isGroup = g.length > 1 || (first.studentType && first.studentType !== 'individual');
            const stu = stuOf(first);
            const st = statusOf(first);
            const debt = debtNowOf(stu);
            const tag = i === nowIdx ? 'Ahora' : 'Próxima';
            return (
              <div key={first.id} className="flex items-center gap-3 bg-white border border-gray-100 rounded-2xl px-3 py-2.5">
                {isGroup
                  ? <FaceStack classes={g} stuOf={stuOf} size={44} ringCls={ringFor(slotState(g))} />
                  : <Face stu={stu} name={stu?.name || first.studentName} size={44} ringCls={ringFor(slotState(g))} dim={isAbsent(st)} />}
                <button type="button" onClick={() => onOpenAttendance && onOpenAttendance(g)} className="flex-1 min-w-0 text-left">
                  <p className={`text-[11px] font-bold ${tag === 'Ahora' ? 'text-violet-600' : 'text-gray-400'}`}>{tag} · {first.startTime || first.classTime}</p>
                  <p className="text-sm font-bold text-gray-900 truncate">
                    {isGroup ? `${mapClassTypeToSpanish(first.studentType)} · ${g.length} alumnos` : (stu?.name || first.studentName)}
                  </p>
                  {!isGroup && debt > 0 && <p className="text-[10px] font-semibold text-rose-500">Debe {formatMoneyAr(debt)}</p>}
                </button>
                {isGroup ? (
                  <button type="button" onClick={() => onOpenAttendance && onOpenAttendance(g)}
                    className="px-3 py-2 rounded-xl bg-gray-900 text-white text-xs font-bold flex-shrink-0">Tomar lista</button>
                ) : (
                  <div className="flex gap-1 flex-shrink-0">
                    <button type="button" onClick={() => mark(first, isPresent(st) ? null : 'presente')}
                      className={`w-9 h-9 rounded-xl text-sm font-bold transition ${isPresent(st) ? 'bg-green-500 text-white' : 'bg-gray-100 text-gray-400 hover:bg-green-100 hover:text-green-600'}`}>✓</button>
                    <button type="button" onClick={() => mark(first, isAbsent(st) ? null : 'ausente')}
                      className={`w-9 h-9 rounded-xl text-sm font-bold transition ${isAbsent(st) ? 'bg-rose-500 text-white' : 'bg-gray-100 text-gray-400 hover:bg-rose-100 hover:text-rose-500'}`}>✗</button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-xs text-gray-400 text-center">No quedan más clases hoy.</p>
      )}
      <p className="text-[10px] text-gray-400 text-center">Tocá una foto: presente → ausente → sin marcar · punto rojo = debe · mantené apretado para abrir la clase</p>
    </div>
  );
}

// ── Resumen del mes (plata) ───────────────────────────────────────────────────
function MonthMoneyCard({ metrics, mesNombre, mesSiguiente, onOpenStudent, onMarkPayment }) {
  const [showOverdue, setShowOverdue] = useState(false);
  const { amountsHidden } = useAmountsHidden();
  const money = (v) => amountsHidden ? '$ ••••••' : `$ ${formatMoneyAr(v)}`;
  const total = metrics.totalIfAllPaid || 0;
  const paidPct = total > 0 ? Math.min(100, Math.round(metrics.revenue / total * 100)) : 0;
  const now = new Date();
  const daysLeft = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate() - now.getDate();
  return (
    <div className="bg-white border border-gray-100 rounded-2xl p-4">
      <div className="flex items-baseline justify-between">
        <span className="text-sm text-gray-500 capitalize">{mesNombre}</span>
        <span className="text-[11px] text-gray-400">{daysLeft === 0 ? 'último día del mes' : `faltan ${daysLeft} día${daysLeft !== 1 ? 's' : ''}`}</span>
      </div>
      <div className="flex items-baseline gap-2 mt-1">
        <span className="font-ticket text-2xl sm:text-3xl font-semibold text-gray-900 tabular-nums whitespace-nowrap">{money(total)}</span>
        <span className="text-xs text-gray-500">facturado</span>
      </div>
      <div className="flex h-3 rounded-full overflow-hidden bg-gray-100 mt-3 mb-2">
        <div className="bg-green-500 transition-all" style={{ width: `${paidPct}%` }} />
        <div className="bg-rose-400 transition-all" style={{ width: `${total > 0 ? 100 - paidPct : 0}%` }} />
      </div>
      <div className="flex justify-between text-xs">
        <span className="text-gray-600"><span className="inline-block w-2 h-2 rounded-full bg-green-500 mr-1.5" />Cobrado <b className="text-gray-900">{money(metrics.revenue)}</b> · {paidPct}%</span>
        <span className="text-rose-600">Falta <b>{money(metrics.pendingAmount)}</b></span>
      </div>
      {metrics.overdueAmount > 0 && (
        <div className="text-right mt-0.5">
          <button type="button" onClick={() => setShowOverdue(v => !v)} className="text-[11px] text-gray-500 hover:text-rose-600">
            incluye <b>{money(metrics.overdueAmount)}</b> de meses anteriores · <span className="underline">{showOverdue ? 'ocultar' : 'ver quiénes'}</span>
          </button>
        </div>
      )}
      {showOverdue && (metrics.overdueList || []).length > 0 && (
        <div className="mt-2 rounded-xl border border-rose-100 bg-rose-50/40 divide-y divide-rose-100">
          {metrics.overdueList.map(({ stu, items, total }) => (
            <div key={stu.id} className="flex items-center gap-3 px-3 py-2.5">
              <span className="w-8 h-8 rounded-full overflow-hidden bg-gray-100 flex-shrink-0 flex items-center justify-center text-[11px] font-bold text-gray-500">
                {stu.photoURL ? <img src={stu.photoURL} alt="" className="w-full h-full object-cover" /> : (stu.name || '?').split(' ').map(w => w[0]).slice(0, 2).join('')}
              </span>
              <button type="button" onClick={() => onOpenStudent && onOpenStudent(stu)} className="flex-1 min-w-0 text-left">
                <p className="text-sm font-semibold text-gray-900 truncate">{stu.name}</p>
                <p className="text-[11px] text-gray-500 truncate">
                  {items.map(it => `${it.kind} ${new Date(it.ym + '-15T12:00:00').toLocaleDateString('es-AR', { month: 'long' })}`).join(' · ')}
                </p>
              </button>
              <span className="text-sm font-semibold text-rose-700 tabular-nums">{money(total)}</span>
              {onMarkPayment && (
                <button type="button" onClick={() => onMarkPayment(stu)}
                  className="px-2.5 py-1.5 rounded-lg bg-rose-600 text-white text-[11px] font-bold flex-shrink-0">Cobrar</button>
              )}
            </div>
          ))}
        </div>
      )}
      {metrics.nextMonthLoaded > 0 && (
        <div className="border-t border-gray-100 mt-3 pt-3 flex items-center gap-2 text-xs">
          <span className="flex-1 text-gray-600">{mesSiguiente} ya cargado</span>
          <b className="text-gray-900">{money(metrics.nextMonthLoaded)}</b>
          {metrics.nextMonthPaid > 0 && (
            <span className="bg-green-100 text-green-800 font-semibold px-2 py-0.5 rounded-full">{money(metrics.nextMonthPaid)} adelantado</span>
          )}
        </div>
      )}
    </div>
  );
}

function SmallStat({ label, value }) {
  return (
    <div className="bg-white border border-gray-100 rounded-xl px-3 py-2.5">
      <div className="text-[11px] text-gray-500">{label}</div>
      <div className="font-ticket text-xl font-semibold text-gray-900 tabular-nums leading-tight">{value}</div>
    </div>
  );
}

// ── Pendientes ────────────────────────────────────────────────────────────────
function PendingAlerts({ studentsWithStats, pendingReceiptsCount, onOpenReceipts, onFilterDebtors }) {
  // Separar "todavía en fecha" (cuota del mes antes del día de recargo) de
  // "atrasado" (meses anteriores, o este mes desde el día de recargo).
  const { debtors, overdue, inGrace } = useMemo(() => {
    const ym = monthPrefix();
    const day = new Date().getDate();
    const sDay = surchargeDay();
    const list = (studentsWithStats || []).filter(s => !s.isArchived && debtNowOf(s) > 0);
    const isOver = (s) => (s.unpaidItems || []).some(it => {
      const m = String(it.classDate || it.periodStartDate || '').slice(0, 7);
      return m && (m < ym || (m === ym && day >= sDay));
    });
    const over = list.filter(isOver);
    return { debtors: list, overdue: over.length, inGrace: list.length - over.length };
  }, [studentsWithStats]);

  const items = [
    pendingReceiptsCount > 0 && {
      icon: '🟡', color: 'text-amber-700 bg-amber-50 border-amber-200',
      label: `${pendingReceiptsCount} comprobante${pendingReceiptsCount !== 1 ? 's' : ''} sin revisar`,
      action: onOpenReceipts,
    },
    overdue > 0 && {
      icon: '🔴', color: 'text-rose-700 bg-rose-50 border-rose-200',
      label: `${overdue} alumno${overdue !== 1 ? 's' : ''} atrasado${overdue !== 1 ? 's' : ''}`,
      action: onFilterDebtors,
    },
    inGrace > 0 && {
      icon: '🟡', color: 'text-amber-800 bg-amber-50 border-amber-200',
      label: `${inGrace} por pagar · sin recargo hasta el ${Math.max(surchargeDay() - 1, 1)}`,
      action: onFilterDebtors,
    },
  ].filter(Boolean);

  if (!items.length) {
    return (
      <div className="flex items-center gap-2 text-green-600 text-sm font-semibold">
        <span>✅</span><span>Todo al día</span>
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      {items.map((item, i) => (
        <button key={i} onClick={item.action}
          disabled={!item.action}
          className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-xl border text-left text-sm font-semibold transition
            ${item.color} ${item.action ? 'hover:opacity-80 cursor-pointer' : 'cursor-default'}`}>
          <span>{item.icon}</span>
          <span>{item.label}</span>
          {item.action && <svg className="w-3.5 h-3.5 ml-auto opacity-60" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7"/></svg>}
        </button>
      ))}
    </div>
  );
}

// ── Componente principal ──────────────────────────────────────────────────────
export function TodayDashboard({
  studentsWithStats, scheduledClasses, allPayments,
  db, appId, onOpenAttendance, onOpenReceipts, onFilterDebtors, onOpenStudent, onMarkPayment,
}) {
  const [pendingReceipts, setPendingReceipts] = useState(0);
  const today = todayKey();
  const month = monthPrefix();

  // Escuchar comprobantes pendientes
  useEffect(() => {
    if (!db || !appId) return;
    try {
      const q = query(collectionGroup(db, 'receipts'), where('status', '==', 'pending'));
      const unsub = onSnapshot(q, snap => setPendingReceipts(snap.size), err => console.error('collectionGroup receipts (TodayDashboard):', err));
      return () => unsub();
    } catch { return undefined; }
  }, [db, appId]);

  // Clases de hoy ordenadas por hora
  const todayClasses = useMemo(() =>
    (scheduledClasses || [])
      .filter(c => c.classDate === today && c.status !== 'cancelled')
      .sort((a, b) => (a.startTime || a.classTime || '').localeCompare(b.startTime || b.classTime || '')),
  [scheduledClasses, today]);

  // Métricas del mes
  const metrics = useMemo(() => {
    const active   = (studentsWithStats || []).filter(s => !s.isArchived).length;
    // Todo se asigna al MES AL QUE CORRESPONDE el cobro (el mes del abono o
    // de la clase), no al día en que se pagó ni en que se cargó. Así el abono
    // de diciembre cargado/pagado a fin de noviembre no infla noviembre.
    const ymOf = (v) => {
      if (!v) return '';
      if (typeof v === 'string') return v.slice(0, 7);
      const d = v.toDate ? v.toDate() : new Date(v);
      return isNaN(d) ? '' : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    };
    const nm = (() => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; })();
    const paidBy = {}, pendBy = {};
    const add = (obj, ym, v) => { if (ym && v > 0) obj[ym] = (obj[ym] || 0) + v; };
    // Cobrado por mes del período: criterio único en utils/finance.js
    // (sin condonaciones; abonos + clases sueltas).
    Object.assign(paidBy, paidByPeriodMonth(allPayments || [], scheduledClasses || []));
    const overdueMap = new Map();
    (studentsWithStats || []).filter(s => !s.isArchived).forEach(s => {
      (s.unpaidItems || []).forEach(it => {
        const ym = ymOf(it.classDate || it.periodStartDate);
        const amt = Number(it.amount || it.price) || 0;
        add(pendBy, ym, amt);
        if (ym && ym < month && amt > 0) {
          if (!overdueMap.has(s.id)) overdueMap.set(s.id, { stu: s, items: [], total: 0 });
          const e = overdueMap.get(s.id);
          e.items.push({ ym, amount: amt, kind: it.type === 'class' ? 'Clase suelta' : it.type === 'flex_credit' ? 'Abono flexible' : 'Abono' });
          e.total += amt;
        }
      });
    });
    const overdueList = [...overdueMap.values()].sort((a, b) => b.total - a.total);
    const revenue = paidBy[month] || 0;
    // Por cobrar = este mes + meses anteriores atrasados (no los próximos).
    const pendingAmount = Object.entries(pendBy).filter(([ym]) => ym <= month).reduce((a, [, v]) => a + v, 0);
    const overdueAmount = Object.entries(pendBy).filter(([ym]) => ym < month).reduce((a, [, v]) => a + v, 0);
    const totalIfAllPaid = revenue + (pendBy[month] || 0);
    const nextMonthLoaded = (paidBy[nm] || 0) + (pendBy[nm] || 0);
    const nextMonthPaid = paidBy[nm] || 0;

    // Solo las clases que ya pasaron (hasta hoy): antes contaba también las
    // futuras y a principio de mes la asistencia daba 8%.
    const monthClasses = (scheduledClasses || []).filter(c =>
      (c.classDate || '').startsWith(month) && c.classDate <= today && c.status !== 'cancelled'
    );
    const attended = monthClasses.filter(c => isPresent(c.attendanceStatus)).length;
    const rate = monthClasses.length > 0 ? Math.round(attended / monthClasses.length * 100) : 0;
    const weekStart = (() => {
      const d = new Date(); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d;
    })();
    const weekEnd = new Date(weekStart); weekEnd.setDate(weekStart.getDate() + 6);
    const weekClasses = (scheduledClasses || []).filter(c => {
      if (!c.classDate || c.status === 'cancelled') return false;
      const d = new Date(c.classDate + 'T00:00:00');
      return d >= weekStart && d <= weekEnd;
    }).length;

    const today0 = new Date(); today0.setHours(0, 0, 0, 0);
    const unmarkedCount = (scheduledClasses || []).filter(c => {
      if (!c.classDate || c.status === 'cancelled') return false;
      try {
        const dt = new Date(c.classDate + 'T00:00:00');
        return dt <= today0 && !isPresent(c.attendanceStatus) && !isAbsent(c.attendanceStatus);
      } catch { return false; }
    }).length;

    return { active, revenue, rate, weekClasses, pendingAmount, overdueAmount, overdueList, totalIfAllPaid, nextMonthLoaded, nextMonthPaid, unmarkedCount };
  }, [studentsWithStats, allPayments, scheduledClasses, month, today]);

  const [open, setOpen] = useState(true);
  const mesNombre = new Date().toLocaleDateString('es-AR', { month: 'long' });
  const mesSiguiente = (() => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + 1); const m = d.toLocaleDateString('es-AR', { month: 'long' }); return m.charAt(0).toUpperCase() + m.slice(1); })();

  return (
    <div className="mb-4 bg-white rounded-2xl border border-ink/5 shadow-sm overflow-hidden">
      {/* Header */}
      <button
        onClick={() => setOpen(v => !v)}
        className="w-full flex items-center justify-between px-4 py-3 hover:bg-gray-50 transition text-left">
        <div>
          <h2 className="font-display font-semibold text-ink text-base">Panel de hoy</h2>
          <p className="text-xs text-ink-faint capitalize">{fmtHoy()}</p>
        </div>
        <div className="flex items-center gap-2">
          {metrics.unmarkedCount > 0 && (
            <span className="text-[11px] font-bold bg-amber-500 text-white px-2 py-0.5 rounded-full animate-pulse">
              ⏰ {metrics.unmarkedCount} sin marcar
            </span>
          )}
          {pendingReceipts > 0 && (
            <span className="text-[11px] font-bold bg-rose-500 text-white px-2 py-0.5 rounded-full animate-pulse">
              {pendingReceipts} comprobante{pendingReceipts !== 1 ? 's' : ''}
            </span>
          )}
          <svg className={`w-4 h-4 text-gray-400 transition-transform ${open ? 'rotate-180' : ''}`}
            fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7"/>
          </svg>
        </div>
      </button>

      {open && (
        <div className="px-4 pb-4 space-y-4 border-t border-gray-50">

          {/* Asistencia sin marcar (hoy + atrasadas) — lo más urgente, arriba de todo */}
          <div className="pt-3 space-y-3">
            <ErrorLogBanner db={db} appId={appId} students={studentsWithStats} />
            <BackupStatusBanner db={db} appId={appId} />
            <UnmarkedAttendanceBanner
              scheduledClasses={scheduledClasses}
              students={studentsWithStats}
              onOpenAttendance={onOpenAttendance}
              db={db}
              appId={appId}
            />
          </div>

          {/* Cumpleaños */}
          {studentsWithStats?.length > 0 && (
            <BirthdayBanner students={studentsWithStats} />
          )}

          {/* Resumen del mes */}
          {/* Mientras llegan los datos se mostraba "0 facturado · 0 alumnos"
              (parecía que se había borrado todo). Ahora dice que está cargando. */}
          {(studentsWithStats || []).length === 0 ? (
            <div className="bg-white border border-gray-100 rounded-2xl p-4 animate-pulse">
              <p className="text-sm text-gray-500">Cargando los datos del estudio…</p>
              <div className="h-8 w-40 bg-gray-100 rounded-lg mt-2" />
              <div className="h-3 bg-gray-100 rounded-full mt-3" />
              <div className="grid grid-cols-3 gap-2 mt-3">{[0, 1, 2].map(i => <div key={i} className="h-14 bg-gray-50 rounded-xl" />)}</div>
            </div>
          ) : (<>
          <MonthMoneyCard metrics={metrics} mesNombre={mesNombre} mesSiguiente={mesSiguiente} onOpenStudent={onOpenStudent} onMarkPayment={onMarkPayment} />
          <div className="grid grid-cols-3 gap-2">
            <SmallStat label="Alumnos activos" value={metrics.active} />
            <SmallStat label="Asistencia" value={`${metrics.rate}%`} />
            <SmallStat label="Clases semana" value={metrics.weekClasses} />
          </div>
          </>)}

          {/* Clases de hoy */}
          <div>
            <p className="font-display text-sm font-semibold text-ink mb-2">
              Clases de hoy <span className="font-ticket text-ink-faint text-xs align-middle">· {todayClasses.length}</span>
            </p>
            <TodayClasses
              classes={todayClasses}
              students={studentsWithStats}
              db={db}
              appId={appId}
              onOpenAttendance={onOpenAttendance}
            />
          </div>

          {/* Pendientes */}
          <div>
            <p className="font-display text-sm font-semibold text-ink mb-2">Pendientes</p>
            <PendingAlerts
              studentsWithStats={studentsWithStats}
              pendingReceiptsCount={pendingReceipts}
              onOpenReceipts={onOpenReceipts}
              onFilterDebtors={onFilterDebtors}
            />
          </div>
        </div>
      )}
    </div>
  );
}
