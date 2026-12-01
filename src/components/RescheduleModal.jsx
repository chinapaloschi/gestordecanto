import React from 'react';
import { doc, writeBatch, arrayUnion } from 'firebase/firestore';
import { formatDateToDDMMYYYY, mapClassTypeToSpanish, daysOfWeekFull, isSharedClassType, normalizeClassType } from '../utils/classHelpers.js';
import { getLocalToday, toLocalYYYYMMDD, generateTimeOptions } from '../utils/dateHelpers.js';
import { buildWhatsappLink } from '../utils/whatsapp.js';

// Cambio de horario (reemplaza el modo "reprogramar" de ScheduleClassForm).
//  - Incluye clases sin pagar (antes sólo aparecían las pagadas).
//  - Tres alcances: una clase / la serie del alumno desde una fecha / todo
//    el grupo o coro de ese horario (todos los alumnos juntos).
//  - Vista previa clase por clase antes de guardar: nada se saltea en
//    silencio; las que no se pueden mover dicen por qué.
//  - Al cambiar el día de la semana nunca manda una clase al pasado.
//  - Guarda de dónde se movió cada clase (rescheduleHistory).

const isGroupish = (t) => !!t && isSharedClassType(t);
const toMin = (hhmm) => { const [h, m] = String(hhmm || '0:0').split(':').map(Number); return (h || 0) * 60 + (m || 0); };
const fromMin = (mins) => `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
const dowOf = (dateStr) => new Date(dateStr + 'T12:00:00').getDay();
const dayName = (dateStr) => new Date(dateStr + 'T12:00:00').toLocaleDateString('es-AR', { weekday: 'short' });
const monthKey = (dateStr) => String(dateStr || '').slice(0, 7);
const dowLabel = (dow) => daysOfWeekFull.find(d => Number(d.value) === Number(dow))?.label || '';
const isOpenClass = (c, today) => c && c.status !== 'cancelled' && (c.attendanceStatus == null) && c.classDate >= today;
// Clases pasadas que se pueden recuperar: sin marcar o ausente, de los últimos 60 días.
const PAST_DAYS = 60;
const isRecoverable = (c, today, minDate) => c && c.status !== 'cancelled' && c.classDate < today && c.classDate >= minDate &&
  (c.attendanceStatus == null || String(c.attendanceStatus).toLowerCase().startsWith('ausen'));
const isAbsentStatus = (st) => String(st || '').toLowerCase().startsWith('ausen');
const tsToDate = (v) => (v?.toDate ? v.toDate() : v ? new Date(v) : null);

const REASONS = [
  { id: 'illness', label: '🤒 Enfermedad' },
  { id: 'travel', label: '✈️ Viaje' },
  { id: 'student_request', label: '👤 Pedido alumno' },
  { id: 'teacher_request', label: '👩‍🏫 Pedido Sandra' },
];

const lbl = 'block text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-1.5';
const inp = 'w-full px-3 py-2.5 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-orange-300 bg-white';

export function RescheduleModal({ db, appId, student, students = [], scheduledClasses = [], blockedSlots = [], showMessage, onClose }) {
  const today = getLocalToday();

  const minPast = React.useMemo(() => { const d = new Date(today + 'T12:00:00'); d.setDate(d.getDate() - PAST_DAYS); return toLocalYYYYMMDD(d); }, [today]);
  const [showPast, setShowPast] = React.useState(false);
  const sortCls = (a, b) => a.classDate.localeCompare(b.classDate) || String(a.startTime).localeCompare(String(b.startTime));
  const myClasses = React.useMemo(() => (scheduledClasses || [])
    .filter(c => c.studentId === student?.id && isOpenClass(c, today))
    .sort(sortCls),
  [scheduledClasses, student?.id, today]); // eslint-disable-line react-hooks/exhaustive-deps
  const pastClasses = React.useMemo(() => (scheduledClasses || [])
    .filter(c => c.studentId === student?.id && isRecoverable(c, today, minPast))
    .sort(sortCls).reverse(),
  [scheduledClasses, student?.id, today, minPast]); // eslint-disable-line react-hooks/exhaustive-deps
  const selectable = showPast ? [...pastClasses, ...myClasses] : myClasses;

  // Último cambio de horario de este alumno que todavía se puede deshacer
  // (las clases siguen donde las dejó ese cambio).
  const lastChange = React.useMemo(() => {
    const byBatch = new Map();
    (scheduledClasses || []).forEach(c => {
      if (c.studentId !== student?.id) return;
      const hist = Array.isArray(c.rescheduleHistory) ? c.rescheduleHistory : [];
      const last = hist[hist.length - 1];
      if (!last || !last.batchId || last.undo) return;
      if (c.classDate !== last.toDate || c.startTime !== last.toTime) return;
      if (!byBatch.has(last.batchId)) byBatch.set(last.batchId, { batchId: last.batchId, at: tsToDate(last.at), items: [] });
      byBatch.get(last.batchId).items.push({ cls: c, h: last });
    });
    const all = [...byBatch.values()].sort((a, b) => (b.at?.getTime() || 0) - (a.at?.getTime() || 0));
    const latest = all[0];
    if (!latest) return null;
    const ageDays = latest.at ? (Date.now() - latest.at.getTime()) / 86400000 : 0;
    return ageDays <= 30 ? latest : null;
  }, [scheduledClasses, student?.id]);

  const [mode, setMode] = React.useState('one');
  const [refId, setRefId] = React.useState(myClasses[0]?.id || '');
  const ref = selectable.find(c => c.id === refId) || myClasses[0] || selectable[0] || null;
  const refIsPast = !!ref && ref.classDate < today;

  const [newDate, setNewDate] = React.useState(ref?.classDate || '');
  const [newDow, setNewDow] = React.useState(ref ? String(dowOf(ref.classDate)) : '1');
  const [newTime, setNewTime] = React.useState(ref?.startTime || '');
  const [fromDate, setFromDate] = React.useState(ref?.classDate || today);
  const [reason, setReason] = React.useState('');
  const [excluded, setExcluded] = React.useState(() => new Set());
  const [saving, setSaving] = React.useState(false);
  const [done, setDone] = React.useState(null); // resumen después de guardar

  // Al cambiar la clase de referencia, arrancar desde sus valores.
  React.useEffect(() => {
    if (!ref) return;
    setNewDate(ref.classDate < today ? today : ref.classDate); setNewTime(ref.startTime);
    if (ref.classDate < today) setMode('one');
    setNewDow(String(dowOf(ref.classDate))); setFromDate(ref.classDate);
    setExcluded(new Set());
  }, [ref?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const canGroup = !!ref && isGroupish(ref.studentType);
  React.useEffect(() => { if (mode === 'group' && !canGroup) setMode('series'); }, [mode, canGroup]);

  // Clases que se mueven según el alcance elegido.
  const toMove = React.useMemo(() => {
    if (!ref) return [];
    if (mode === 'one') return [ref];
    const sameSlot = (c) => c.studentType === ref.studentType && c.startTime === ref.startTime && dowOf(c.classDate) === dowOf(ref.classDate) && c.classDate >= fromDate;
    if (mode === 'series') return myClasses.filter(sameSlot);
    return (scheduledClasses || []).filter(c => isOpenClass(c, today) && sameSlot(c))
      .sort((a, b) => a.classDate.localeCompare(b.classDate) || String(a.studentName).localeCompare(String(b.studentName)));
  }, [ref, mode, fromDate, myClasses, scheduledClasses, today]);

  // Vista previa: a dónde va cada clase y qué problemas tiene.
  const plan = React.useMemo(() => {
    const movingIds = new Set(toMove.map(c => c.id));
    const others = (scheduledClasses || []).filter(c => !movingIds.has(c.id) && c.status !== 'cancelled' && c.startTime);
    return toMove.map(cls => {
      let toDate;
      if (mode === 'one') toDate = newDate;
      else {
        const d = new Date(cls.classDate + 'T12:00:00');
        d.setDate(d.getDate() + (Number(newDow) - d.getDay()));
        // Nunca al pasado: si en la misma semana ya pasó, va a la siguiente.
        if (toLocalYYYYMMDD(d) < today) d.setDate(d.getDate() + 7);
        toDate = toLocalYYYYMMDD(d);
      }
      const dur = Number(cls.duration) || 60;
      const start = toMin(newTime), end = start + dur;
      const blocking = [], warnings = [];
      if (!toDate || !newTime) blocking.push('Falta fecha u hora');
      else {
        if (toDate < today) blocking.push('La fecha ya pasó');
        const block = (blockedSlots || []).find(b => b.date === toDate && (b.isAllDay !== false || (b.startTime && b.endTime && start < toMin(b.endTime) && end > toMin(b.startTime))));
        if (block) blocking.push(`Horario bloqueado${block.reason ? ` (${block.reason})` : ''}`);
        const clash = others.find(o => o.classDate === toDate &&
          start < toMin(o.startTime) + (Number(o.duration) || 60) && end > toMin(o.startTime) &&
          (cls.studentType === 'individual' || o.studentType === 'individual'));
        if (clash) blocking.push(`Choca con ${clash.studentName || 'otra clase'} (${clash.startTime})`);
        const cross = others.find(o => o.classDate === toDate && o.startTime === newTime && isGroupish(o.studentType) && isGroupish(cls.studentType) && o.studentType !== cls.studentType);
        if (cross) warnings.push(`A esa hora hay una clase ${mapClassTypeToSpanish(cross.studentType)}`);
        if (monthKey(toDate) !== monthKey(cls.classDate)) warnings.push('Pasa a otro mes (sigue contando para el pago del mes original)');
        if (cls.classDate < today) warnings.push(isAbsentStatus(cls.attendanceStatus) ? 'Recupera una clase en la que estuvo ausente' : 'Recupera una clase pasada sin marcar');
        if (toDate === cls.classDate && newTime === cls.startTime) blocking.push('Queda igual');
      }
      return { cls, toDate, toTime: newTime, toEnd: fromMin(end), blocking, warnings };
    });
  }, [toMove, mode, newDate, newDow, newTime, scheduledClasses, blockedSlots, today]);

  const willMove = plan.filter(p => p.blocking.length === 0 && !excluded.has(p.cls.id));
  const toggle = (id) => setExcluded(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });

  const timeOptions = React.useMemo(() => {
    const opts = generateTimeOptions(30);
    if (ref?.startTime && !opts.includes(ref.startTime)) opts.push(ref.startTime);
    return opts.sort();
  }, [ref?.startTime]);

  const handleSave = async () => {
    if (willMove.length === 0) return;
    setSaving(true);
    try {
      const at = new Date();
      const batchId = `${at.getTime()}-${Math.random().toString(36).slice(2, 7)}`;
      for (let i = 0; i < willMove.length; i += 400) {
        const batch = writeBatch(db);
        for (const p of willMove.slice(i, i + 400)) {
          const recovering = p.cls.classDate < today;
          batch.update(doc(db, `artifacts/${appId}/scheduledClasses`, p.cls.id), {
            classDate: p.toDate, startTime: p.toTime, endTime: p.toEnd,
            rescheduleReason: reason || null, rescheduledAt: at,
            ...(recovering ? { attendanceStatus: null, recoveredFrom: p.cls.classDate } : {}),
            rescheduleHistory: arrayUnion({
              batchId, fromDate: p.cls.classDate, fromTime: p.cls.startTime, fromEnd: p.cls.endTime || null,
              fromAttendance: p.cls.attendanceStatus ?? null,
              toDate: p.toDate, toTime: p.toTime, reason: reason || null, at,
            }),
          });
        }
        await batch.commit();
      }
      const notMoved = plan.length - willMove.length;
      showMessage?.(`✅ ${willMove.length} clase${willMove.length !== 1 ? 's' : ''} reprogramada${willMove.length !== 1 ? 's' : ''}.${notMoved ? ` ${notMoved} quedaron como estaban.` : ''}`, notMoved ? 'info' : 'success');
      // Resumen por alumno para avisar por WhatsApp.
      const byStudent = new Map();
      for (const p of willMove) {
        const sid = p.cls.studentId;
        if (!byStudent.has(sid)) byStudent.set(sid, { sid, name: p.cls.studentName, items: [] });
        byStudent.get(sid).items.push(p);
      }
      setDone({ entries: [...byStudent.values()], batchId, moved: willMove.map(p => ({ cls: p.cls, toDate: p.toDate, toTime: p.toTime })) });
    } catch (e) {
      showMessage?.('No se pudo reprogramar: ' + e.message, 'error');
    } finally { setSaving(false); }
  };

  // Deshacer: vuelve cada clase a donde estaba (fecha, hora y asistencia).
  // Solo toca las que siguen donde las dejó el cambio; si alguna se volvió a
  // mover o se marcó asistencia después, queda como está.
  const [undoing, setUndoing] = React.useState(false);
  const undoItems = async (items, label) => {
    if (!items?.length) return;
    setUndoing(true);
    try {
      const at = new Date();
      let restored = 0, skipped = 0;
      for (let i = 0; i < items.length; i += 400) {
        const batch = writeBatch(db);
        for (const it of items.slice(i, i + 400)) {
          const current = (scheduledClasses || []).find(c => c.id === it.id) || it.current;
          if (current && (current.classDate !== it.toDate || current.startTime !== it.toTime || current.attendanceStatus != null)) { skipped++; continue; }
          const dur = Number(current?.duration) || 60;
          batch.update(doc(db, `artifacts/${appId}/scheduledClasses`, it.id), {
            classDate: it.fromDate, startTime: it.fromTime, endTime: it.fromEnd || fromMin(toMin(it.fromTime) + dur),
            attendanceStatus: it.fromAttendance ?? null,
            rescheduleReason: null, rescheduledAt: null, recoveredFrom: null,
            rescheduleHistory: arrayUnion({ batchId: it.batchId || null, undo: true, fromDate: it.toDate, fromTime: it.toTime, toDate: it.fromDate, toTime: it.fromTime, at }),
          });
          restored++;
        }
        await batch.commit();
      }
      showMessage?.(`↩️ ${label}: ${restored} clase${restored !== 1 ? 's' : ''} volvieron a su horario.${skipped ? ` ${skipped} ya se habían cambiado de nuevo y quedaron como están.` : ''}`, skipped ? 'info' : 'success');
      onClose?.();
    } catch (e) {
      showMessage?.('No se pudo deshacer: ' + e.message, 'error');
    } finally { setUndoing(false); }
  };
  const undoJustDone = () => undoItems(done.moved.map(m => ({
    id: m.cls.id, batchId: done.batchId, current: { ...m.cls, classDate: m.toDate, startTime: m.toTime, attendanceStatus: null },
    fromDate: m.cls.classDate, fromTime: m.cls.startTime, fromEnd: m.cls.endTime, fromAttendance: m.cls.attendanceStatus ?? null,
    toDate: m.toDate, toTime: m.toTime,
  })), 'Cambio deshecho');
  const undoLast = () => lastChange && undoItems(lastChange.items.map(({ cls, h }) => ({
    id: cls.id, batchId: h.batchId, fromDate: h.fromDate, fromTime: h.fromTime, fromEnd: h.fromEnd, fromAttendance: h.fromAttendance ?? null,
    toDate: h.toDate, toTime: h.toTime,
  })), 'Último cambio deshecho');

  const waLinkFor = (entry) => {
    const st = (students || []).find(s => s.id === entry.sid) || (entry.sid === student?.id ? student : null);
    const raw = st?.whatsapp || st?.contactInfo || '';
    const fn = String(entry.name || st?.name || '').split(' ')[0];
    const lines = entry.items.map(p => `• ${dayName(p.toDate)} ${formatDateToDDMMYYYY(p.toDate)} a las ${p.toTime} hs`);
    const msg = entry.items.length === 1
      ? `Hola ${fn}, tu clase del ${formatDateToDDMMYYYY(entry.items[0].cls.classDate)} pasa al ${dayName(entry.items[0].toDate)} ${formatDateToDDMMYYYY(entry.items[0].toDate)} a las ${entry.items[0].toTime} hs. ¡Saludos, Sandra! 🎵`
      : `Hola ${fn}, cambiamos el horario de tus clases. Las nuevas fechas son:\n${lines.join('\n')}\n¡Saludos, Sandra! 🎵`;
    return buildWhatsappLink(raw, msg);
  };

  // ── Pantalla final: avisos ────────────────────────────────────────────────
  if (done) return (
    <div className="bg-white rounded-xl p-5">
      <h2 className="text-lg font-black text-gray-900">Listo, horario cambiado</h2>
      <p className="text-sm text-gray-500 mt-1">Avisales por WhatsApp (se abre con el mensaje armado):</p>
      <div className="mt-4 space-y-2">
        {done.entries.map(entry => {
          const link = waLinkFor(entry);
          return (
            <div key={entry.sid} className="flex items-center justify-between gap-3 p-3 rounded-xl border border-gray-100">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-gray-800 truncate">{entry.name}</p>
                <p className="text-xs text-gray-500">{entry.items.length} clase{entry.items.length !== 1 ? 's' : ''}</p>
              </div>
              {link
                ? <a href={link} target="_blank" rel="noreferrer" className="px-3 py-2 rounded-xl bg-green-600 text-white text-xs font-bold hover:bg-green-700">WhatsApp</a>
                : <span className="text-xs text-gray-400">Sin WhatsApp cargado</span>}
            </div>
          );
        })}
      </div>
      <button type="button" onClick={undoJustDone} disabled={undoing}
        className="mt-5 w-full py-3 rounded-xl border border-gray-200 text-gray-700 text-sm font-bold hover:bg-gray-50 disabled:opacity-50">
        {undoing ? 'Deshaciendo…' : '↩️ Deshacer este cambio'}
      </button>
      <p className="text-[11px] text-gray-400 text-center mt-1.5">Si te equivocaste, vuelve todo como estaba. También podés deshacerlo después desde "Cambiar horario".</p>
    </div>
  );

  const lastChangeBanner = lastChange && (
    <div className="flex items-center gap-3 p-3 rounded-xl bg-amber-50 border border-amber-200">
      <div className="flex-1 min-w-0 text-xs text-amber-900">
        <p className="font-bold">Último cambio de horario{lastChange.at ? ` (${lastChange.at.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit' })})` : ''}</p>
        <p className="truncate">
          {lastChange.items.length} clase{lastChange.items.length !== 1 ? 's' : ''}: {formatDateToDDMMYYYY(lastChange.items[0].h.fromDate)} {lastChange.items[0].h.fromTime} → {formatDateToDDMMYYYY(lastChange.items[0].h.toDate)} {lastChange.items[0].h.toTime}{lastChange.items.length > 1 ? '…' : ''}
        </p>
      </div>
      <button type="button" onClick={undoLast} disabled={undoing}
        className="px-3 py-2 rounded-lg bg-white border border-amber-300 text-amber-800 text-xs font-bold flex-shrink-0 disabled:opacity-50">
        {undoing ? '…' : 'Deshacer'}
      </button>
    </div>
  );

  if (!ref) return (
    <div className="bg-white rounded-xl p-6 text-center space-y-3">
      <p className="text-4xl">📅</p>
      <p className="font-semibold text-gray-800">{student?.name} no tiene clases para mover.</p>
      <p className="text-sm text-gray-500">Si le falta el abono del mes, renovalo primero.</p>
      {pastClasses.length > 0 && (
        <button type="button" onClick={() => setShowPast(true)}
          className="w-full py-2.5 rounded-xl bg-orange-500 text-white text-sm font-bold">
          Recuperar una clase pasada ({pastClasses.length})
        </button>
      )}
      {lastChangeBanner}
    </div>
  );

  return (
    <div className="bg-white rounded-xl overflow-hidden">
      <div className="bg-gradient-to-r from-orange-600 to-amber-500 px-5 py-4">
        <p className="text-white font-black text-lg">Cambiar horario</p>
        <p className="text-orange-100 text-sm">{student?.name}</p>
      </div>

      <div className="p-5 space-y-5">
        {lastChangeBanner}

        {/* 1. Clase de referencia */}
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label className={lbl + ' !mb-0'}>Clase</label>
            {pastClasses.length > 0 && (
              <button type="button" onClick={() => { setShowPast(v => !v); if (showPast && refIsPast) setRefId(myClasses[0]?.id || ''); }}
                className={`text-[11px] font-bold px-2 py-1 rounded-lg ${showPast ? 'bg-orange-100 text-orange-700' : 'text-orange-600 hover:bg-orange-50'}`}>
                {showPast ? '✓ ' : ''}Recuperar clase pasada ({pastClasses.length})
              </button>
            )}
          </div>
          <select value={ref.id} onChange={e => setRefId(e.target.value)} className={inp}>
            {showPast && pastClasses.length > 0 && (
              <optgroup label="Pasadas (sin marcar o ausente)">
                {pastClasses.map(c => (
                  <option key={c.id} value={c.id}>
                    {dayName(c.classDate)} {formatDateToDDMMYYYY(c.classDate)} · {c.startTime} hs · {isAbsentStatus(c.attendanceStatus) ? 'ausente' : 'sin marcar'}
                  </option>
                ))}
              </optgroup>
            )}
            <optgroup label="Próximas">
              {myClasses.map(c => (
                <option key={c.id} value={c.id}>
                  {dayName(c.classDate)} {formatDateToDDMMYYYY(c.classDate)} · {c.startTime} hs · {mapClassTypeToSpanish(c.studentType)}{c.isPaid ? '' : ' · sin pagar'}
                </option>
              ))}
            </optgroup>
          </select>
          {refIsPast && <p className="text-xs text-orange-700 mt-1.5">Elegí la fecha nueva para recuperarla. La asistencia vuelve a "sin marcar".</p>}
        </div>

        {/* 2. Alcance */}
        <div>
          <label className={lbl}>Qué mover</label>
          <div className={`grid gap-1.5 ${refIsPast ? 'grid-cols-1' : canGroup ? 'grid-cols-3' : 'grid-cols-2'}`}>
            {[
              { id: 'one', label: 'Solo esta clase' },
              ...(!refIsPast ? [{ id: 'series', label: 'Sus clases de este horario' }] : []),
              ...(canGroup && !refIsPast ? [{ id: 'group', label: `Todo el ${normalizeClassType(ref.studentType) === 'choir' ? 'coro' : 'grupo'}` }] : []),
            ].map(o => (
              <button key={o.id} type="button" onClick={() => { setMode(o.id); setExcluded(new Set()); }}
                className={`py-2.5 px-2 rounded-xl text-xs font-bold border transition ${mode === o.id ? 'bg-orange-500 text-white border-orange-500' : 'bg-white text-gray-600 border-gray-200 hover:border-orange-300'}`}>
                {o.label}
              </button>
            ))}
          </div>
          {mode !== 'one' && (
            <p className="text-xs text-gray-500 mt-2">
              {mode === 'group' ? 'Todos los alumnos' : 'Las clases'} de los {dowLabel(dowOf(ref.classDate)).toLowerCase()} a las {ref.startTime} ({mapClassTypeToSpanish(ref.studentType)}), desde la fecha que elijas.
            </p>
          )}
        </div>

        {/* 3. Destino */}
        <div className="grid grid-cols-2 gap-3">
          {mode === 'one' ? (
            <div>
              <label className={lbl}>Nueva fecha</label>
              <input type="date" min={today} value={newDate} onChange={e => setNewDate(e.target.value)} className={inp} />
            </div>
          ) : (
            <>
              <div>
                <label className={lbl}>Desde</label>
                <input type="date" min={today} value={fromDate} onChange={e => setFromDate(e.target.value)} className={inp} />
              </div>
              <div>
                <label className={lbl}>Nuevo día</label>
                <select value={newDow} onChange={e => setNewDow(e.target.value)} className={inp}>
                  {daysOfWeekFull.map(d => <option key={d.value} value={d.value}>{d.label}</option>)}
                </select>
              </div>
            </>
          )}
          <div>
            <label className={lbl}>Nueva hora</label>
            <select value={newTime} onChange={e => setNewTime(e.target.value)} className={inp}>
              {timeOptions.map(t => <option key={t} value={t}>{t}</option>)}
            </select>
          </div>
        </div>

        {/* 4. Vista previa */}
        <div>
          <label className={lbl}>Vista previa ({willMove.length} de {plan.length} se mueven)</label>
          <div className="rounded-xl border border-gray-200 divide-y divide-gray-100 max-h-72 overflow-y-auto">
            {plan.map(p => {
              const blocked = p.blocking.length > 0;
              const on = !blocked && !excluded.has(p.cls.id);
              return (
                <label key={p.cls.id} className={`flex items-start gap-3 p-3 ${blocked ? 'bg-red-50/60' : on ? '' : 'bg-gray-50'} ${blocked ? '' : 'cursor-pointer'}`}>
                  <input type="checkbox" className="mt-1 w-4 h-4 accent-orange-500" checked={on} disabled={blocked} onChange={() => toggle(p.cls.id)} />
                  <div className="min-w-0 flex-1 text-sm">
                    {mode === 'group' && <p className="text-xs font-bold text-gray-500 truncate">{p.cls.studentName}</p>}
                    <p className="text-gray-800">
                      <span className="text-gray-500">{dayName(p.cls.classDate)} {formatDateToDDMMYYYY(p.cls.classDate)} {p.cls.startTime}</span>
                      {' → '}
                      <span className="font-semibold">{p.toDate ? `${dayName(p.toDate)} ${formatDateToDDMMYYYY(p.toDate)}` : '—'} {p.toTime}</span>
                      {!p.cls.isPaid && <span className="ml-1.5 text-[10px] font-bold text-amber-700 bg-amber-100 px-1.5 py-0.5 rounded">sin pagar</span>}
                    </p>
                    {p.blocking.map(b => <p key={b} className="text-xs text-red-600 mt-0.5">✕ {b} — queda como está</p>)}
                    {!blocked && p.warnings.map(w => <p key={w} className="text-xs text-amber-700 mt-0.5">⚠️ {w}</p>)}
                    {!blocked && !on && <p className="text-xs text-gray-500 mt-0.5">Destildada — queda como está</p>}
                  </div>
                </label>
              );
            })}
          </div>
        </div>

        {/* 5. Motivo */}
        <div>
          <label className={lbl}>Motivo (opcional)</label>
          <div className="grid grid-cols-2 gap-1.5">
            {REASONS.map(r => (
              <button key={r.id} type="button" onClick={() => setReason(reason === r.id ? '' : r.id)}
                className={`py-2 rounded-xl text-xs font-semibold border transition ${reason === r.id ? 'bg-orange-500 text-white border-orange-500' : 'bg-white text-gray-600 border-gray-200'}`}>
                {r.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex gap-2">
          <button type="button" onClick={onClose} className="flex-1 py-3 rounded-xl bg-gray-100 text-gray-700 font-semibold text-sm">Cancelar</button>
          <button type="button" onClick={handleSave} disabled={saving || willMove.length === 0}
            className="flex-[2] py-3 rounded-xl bg-gradient-to-r from-orange-600 to-amber-500 text-white font-black text-sm disabled:opacity-50">
            {saving ? 'Guardando…' : willMove.length === 0 ? 'Nada para mover' : `Mover ${willMove.length} clase${willMove.length !== 1 ? 's' : ''}`}
          </button>
        </div>
      </div>
    </div>
  );
}
