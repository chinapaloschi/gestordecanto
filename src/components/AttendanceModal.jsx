import React, { useState, useEffect } from 'react';
import { doc, getDoc, getDocs, updateDoc, deleteDoc, query, where, writeBatch, serverTimestamp, collection as fsCollection } from 'firebase/firestore';
import { Modal, ModalHeader } from './Modal.jsx';
import { IconCalendar, IconCreditCard, IconTrash } from './Icons.jsx';
import { MoneyInput } from './MoneyInput.jsx';
import { formatMoneyAr } from '../utils/money.js';
import { formatDateToDDMMYYYY, mapClassTypeToSpanish, isSharedClassType, normalizeClassType, CLASS_TYPES } from '../utils/classHelpers.js';
import { isPresent, isAbsent } from '../utils/studentHelpers.js';
import { ActionButton } from './ActionButton.jsx';
import { ClassScreen } from './ClassScreen.jsx';
import { appAlert, appConfirm } from '../utils/dialogs.js';

export const AttendanceModal = ({ classData, db, userId, appId, showMessage, onEditClass, onClose, onStudentRemovedFromClass, students, onGoToMarkPayment, onCloseAttendanceModalFromApp }) => {
    const [showClassScreen, setShowClassScreen] = useState(false);
    const [showConfirmDeleteSingleClassModal, setShowConfirmDeleteSingleClassModal] = useState(false);
    const [showMonthlyClassDeletionOptionsModal, setShowMonthlyClassDeletionOptionsModal] = useState(false);
    const [showConfirmDeleteGroupClassModal, setShowConfirmDeleteGroupClassModal] = useState(false);
    const [showConfirmRemoveStudentFromClassInstanceModal, setShowConfirmRemoveStudentFromClassInstanceModal] = useState(false);
    const [studentToRemoveFromClass, setStudentToRemoveFromClass] = useState(null);
    const [currentClassGroup, setCurrentClassGroup] = useState(Array.isArray(classData) ? classData : (classData ? [classData] : []));
    const [applyToMonth, setApplyToMonth] = React.useState(false);
    const [elapsed, setElapsed] = useState('');
    const [classNotes, setClassNotes] = useState('');
    const [notesSaved, setNotesSaved] = useState(false);
    const [typeChangeTarget, setTypeChangeTarget] = useState(null); // 'group' | 'choir' | 'harmony'
    const [changingType, setChangingType] = useState(false);

    useEffect(() => {
        setCurrentClassGroup(Array.isArray(classData) ? classData : (classData ? [classData] : []));
        const g = Array.isArray(classData) ? classData : (classData ? [classData] : []);
        setClassNotes(g[0]?.classNotes || '');
    }, [classData]);

    // ── Timer: cuánto lleva la clase ─────────────────────────────────────────
    useEffect(() => {
        const cls = Array.isArray(classData) ? classData[0] : classData;
        if (!cls?.startTime || !cls?.classDate) return;
        const update = () => {
            const start = new Date(`${cls.classDate}T${cls.startTime}:00`);
            const diff = Date.now() - start.getTime();
            if (diff <= 0) { setElapsed(''); return; }
            const mins = Math.floor(diff / 60000);
            const h = Math.floor(mins / 60), m = mins % 60;
            setElapsed(h > 0 ? `${h}h ${m}m` : `${m}m`);
        };
        update();
        const id = setInterval(update, 15000);
        return () => clearInterval(id);
    }, [classData]);

    // ── Guardar notas ────────────────────────────────────────────────────────
    const saveNotes = async () => {
        const note = classNotes.trim();
        const g = Array.isArray(classData) ? classData : (classData ? [classData] : []);
        if (!g.length) return;
        try {
            await Promise.all(g.map(cls =>
                updateDoc(doc(db, `artifacts/${appId}/scheduledClasses`, cls.id), { classNotes: note })
            ));
            setNotesSaved(true);
            setTimeout(() => setNotesSaved(false), 2000);
        } catch (e) { console.error(e); }
    };

    if (!currentClassGroup || currentClassGroup.length === 0) return null;

    const isGroupedClass = currentClassGroup.length > 1 || currentClassGroup[0].studentType !== 'individual';
    const classesToDisplay = currentClassGroup;
    const commonClassInfo = classesToDisplay[0] || {};
    const studentNamesInGroup = classesToDisplay.map(cls => cls.studentName).join(', ');
    const useRonda = isSharedClassType(commonClassInfo.studentType) && classesToDisplay.length <= 12;
    
    // Cambiar el tipo de una clase compartida (Grupal / Coral / Armonía).
    // scope 'one' = solo los alumnos de esta fecha; 'future' = esta fecha y
    // todas las siguientes del mismo grupo (mismo día de la semana + hora +
    // tipo actual). Solo cambia el campo studentType de las clases: no toca
    // pagos, asistencia ni materiales.
    const handleChangeClassType = async (newType, scope) => {
        if (!userId || !newType) return;
        const oldType = normalizeClassType(commonClassInfo.studentType);
        if (newType === oldType) { setTypeChangeTarget(null); return; }
        setChangingType(true);
        try {
            const col = fsCollection(db, `artifacts/${appId}/scheduledClasses`);
            let targets = classesToDisplay.map(c => c.id);
            if (scope === 'future' && commonClassInfo.classDate) {
                const dowOf = (d) => new Date(d + 'T12:00:00').getDay();
                const dow = dowOf(commonClassInfo.classDate);
                const snap = await getDocs(query(col, where('classDate', '>=', commonClassInfo.classDate)));
                const more = snap.docs
                    .filter(d => {
                        const c = d.data();
                        return c.startTime === commonClassInfo.startTime
                            && c.status !== 'cancelled'
                            && normalizeClassType(c.studentType) === oldType
                            && dowOf(c.classDate) === dow;
                    })
                    .map(d => d.id);
                targets = Array.from(new Set([...targets, ...more]));
            }
            for (let i = 0; i < targets.length; i += 400) {
                const batch = writeBatch(db);
                targets.slice(i, i + 400).forEach(id => batch.update(doc(col, id), { studentType: newType }));
                await batch.commit();
            }
            setCurrentClassGroup(prev => prev.map(c => ({ ...c, studentType: newType })));
            showMessage(`Clase cambiada a ${mapClassTypeToSpanish(newType)} (${targets.length} clase${targets.length !== 1 ? 's' : ''}).`, 'success');
            setTypeChangeTarget(null);
        } catch (e) {
            console.error('Error cambiando tipo de clase:', e);
            showMessage(`No se pudo cambiar el tipo: ${e.message}`, 'error');
        } finally { setChangingType(false); }
    };

    // --- Lógica de Handlers (sin cambios) ---
    const handleMarkAttendance = async (classDocId, status, silent = false) => {
        if (!userId) { showMessage('Error: Usuario no autenticado.', 'error'); return; }
        try {
            const classDocRef = doc(db, `artifacts/${appId}/scheduledClasses`, classDocId);
            await updateDoc(classDocRef, { attendanceStatus: status });
            if (!silent) showMessage(`Asistencia marcada como ${status}.`, 'success');
            setCurrentClassGroup(prevGroup => prevGroup.map(cls => cls.id === classDocId ? { ...cls, attendanceStatus: status } : cls));
        } catch (e) { console.error(e); showMessage(`Error: ${e.message}`, 'error'); }
    };
    const handleDeleteClick = () => {
        if (isGroupedClass && commonClassInfo.scheduleType === 'single') setShowConfirmDeleteGroupClassModal(true);
        else if (commonClassInfo.scheduleType === 'monthly') setShowMonthlyClassDeletionOptionsModal(true);
        else setShowConfirmDeleteSingleClassModal(true);
    };
    const confirmDeleteSingleClass = async () => {
      if (!userId) { showMessage('Error: Usuario no autenticado.', 'error'); return; }
      try {
          const source = Array.isArray(classData) ? (classData[0] || {}) : (classData || {});
          const classId = source.id || (commonClassInfo && commonClassInfo.id) || null;
          if (!classId) throw new Error('Clase sin ID (classId)');
          const classDocRef = doc(db, `artifacts/${appId}/scheduledClasses`, classId);
          await deleteDoc(classDocRef);
          showMessage('Clase eliminada exitosamente!', 'success');
          setShowConfirmDeleteSingleClassModal(false);
          onClose && onClose();
      } catch (e) { console.error("Error deleting single class: ", e); showMessage(`Error al eliminar la clase: ${e.message}`, 'error'); }
    };
    const confirmDeleteGroupClass = async () => { 
      if (!userId || !isGroupedClass) { showMessage('Error: Usuario no autenticado o clase de grupo no seleccionada.', 'error'); return; }
      try {
          const batch = writeBatch(db);
          for (const cls of classesToDisplay) { batch.delete(doc(db, `artifacts/${appId}/scheduledClasses`, cls.id)); }
          await batch.commit();
          showMessage('Clase grupal/coral eliminada exitosamente!', 'success');
          setShowConfirmDeleteGroupClassModal(false);
          onClose && onClose();
      } catch (e) { console.error("Error deleting group class: ", e); showMessage(`Error: ${e.message}`, 'error'); }
    };

    // --- PEGA ESTO AQUÍ ---
    const handleRemoveOneFromGroup = async (docId, studentName) => {
        const confirm = await appConfirm(`¿Sacar a ${studentName} de la clase?`);
        if (!confirm) return;

        try {
            await deleteDoc(doc(db, `artifacts/${appId}/scheduledClasses`, docId));
            
            // Actualizamos la lista para que desaparezca visualmente
            setCurrentClassGroup((prev) => prev.filter((c) => c.id !== docId));

            // Si era el último, cerramos el modal
            if (currentClassGroup.length <= 1) {
                setShowConfirmDeleteGroupClassModal(false);
                if (onClose) onClose();
            }
        } catch (e) {
            console.error(e);
            appAlert("Error al eliminar: " + e.message);
        }
    };
    // ----------------------
    const handleCancelSingleMonthlyClass = async () => { 
        if (!userId || !classData) { showMessage('Error: Usuario no autenticado o clase no seleccionada.', 'error'); return; }
        try {
            await deleteDoc(doc(db, `artifacts/${appId}/scheduledClasses`, commonClassInfo.id));
            showMessage('Clase individual del paquete eliminada!', 'success');
            setShowMonthlyClassDeletionOptionsModal(false);
            onClose && onClose();
        } catch (e) { console.error("Error deleting single monthly class: ", e); showMessage(`Error: ${e.message}`, 'error'); }
    };
// ▼▼▼ DENTRO de AttendanceModal, REEMPLAZA esta función ▼▼▼

const handleDeleteEntireMonthlyPackage = async () => {
    if (!userId || !classData || !commonClassInfo.monthlyPaymentRefId) {
        showMessage('Error: Usuario no autenticado o datos de paquete mensual incompletos.', 'error');
        return;
    }

    try {
        const batch = writeBatch(db);
        const monthlyPaymentDocRef = doc(db, `artifacts/${appId}/payments`, commonClassInfo.monthlyPaymentRefId);
        const monthlyPaymentSnapshot = await getDoc(monthlyPaymentDocRef);

        if (monthlyPaymentSnapshot.exists()) {
            const monthlyPaymentData = monthlyPaymentSnapshot.data();
            const associatedClassIds = monthlyPaymentData.associatedClassIds || [];

            // Borra cada clase asociada al paquete
            for (const classId of associatedClassIds) {
                const classDocRefToDelete = doc(db, `artifacts/${appId}/scheduledClasses`, classId);
                batch.delete(classDocRefToDelete);
            }
            
            // Opcional: Si quieres borrar también el registro del pago (el "abono")
            // descomenta la siguiente línea. Si no, solo se borrarán las clases del calendario.
            batch.delete(monthlyPaymentDocRef);

        } else {
             throw new Error("No se encontró el registro del paquete mensual para eliminar sus clases.");
        }

        await batch.commit();
        showMessage('Paquete mensual y todas sus clases eliminadas del calendario!', 'success');
        setShowMonthlyClassDeletionOptionsModal(false);
        onClose && onClose();
    } catch (e) {
        console.error("Error deleting entire monthly package: ", e);
        showMessage(`Error al eliminar el paquete mensual: ${e.message}`, 'error');
    }
};
    const cancelDeletion = () => {
        setShowConfirmDeleteSingleClassModal(false);
        setShowMonthlyClassDeletionOptionsModal(false);
        setShowConfirmDeleteGroupClassModal(false);
        cancelRemoveStudentFromClassInstance();
    };
    const handleRemoveStudentFromClassInstanceClick = (cls) => {
        setStudentToRemoveFromClass({
            id: cls.id,
            name: cls.studentName,
            // Si el alumno tiene un paquete mensual (ej. coral/grupal todos los
            // lunes), sacarlo de "esta clase" solo borra la ocurrencia de hoy
            // -- sigue apareciendo el resto de las semanas. Guardamos esto acá
            // para poder ofrecer también la opción de sacarlo del paquete
            // entero, sin tocar a los demás alumnos del mismo horario (cada
            // uno tiene su propio monthlyPaymentRefId, aunque compartan clase).
            monthlyPaymentRefId: cls.monthlyPaymentRefId || null,
            scheduleType: cls.scheduleType || null,
        });
        setShowConfirmRemoveStudentFromClassInstanceModal(true);
    };
    // El botón "Sí, Quitar" llamaba a esta función, pero quedó vacía en algún
    // refactor anterior (solo un comentario "sin cambios") -- confirmaba y no
    // pasaba absolutamente nada, para cualquier tipo de clase. La lógica real
    // (borrar solo el documento de este alumno, sin tocar su pago) ya existía
    // en handleRemoveOneFromGroup, usada en el modal "Gestionar Clase
    // Grupal" -- misma idea acá, adaptada al modal de confirmación propio en
    // vez de window.confirm.
    const confirmRemoveStudentFromClassInstance = async () => {
        if (!studentToRemoveFromClass) return;
        const { id: docId, name: studentName } = studentToRemoveFromClass;
        try {
            await deleteDoc(doc(db, `artifacts/${appId}/scheduledClasses`, docId));
            showMessage(`${studentName} fue quitado de la clase.`, 'success');
            setShowConfirmRemoveStudentFromClassInstanceModal(false);
            setStudentToRemoveFromClass(null);
            onStudentRemovedFromClass && onStudentRemovedFromClass(docId);
            setCurrentClassGroup(prev => {
                const next = prev.filter(c => c.id !== docId);
                // Si era el único alumno (clase individual), no queda nada que
                // mostrar -- cerramos el modal entero en vez de dejarlo vacío.
                if (next.length === 0) onClose && onClose();
                return next;
            });
        } catch (e) {
            console.error('Error removing student from class:', e);
            showMessage(`Error al quitar el alumno: ${e.message}`, 'error');
        }
    };
    // "Quitar alumno" solo borraba la ocurrencia de ese día -- si el alumno
    // tiene un paquete mensual (típico en coral/grupal, ej. todos los
    // lunes), seguía apareciendo el resto de las semanas. Esto saca al
    // alumno de TODO el paquete: sus propias clases futuras + su pago,
    // usando su monthlyPaymentRefId propio -- no toca a otros alumnos que
    // comparten el mismo horario, cada uno tiene su propio pago.
    const confirmRemoveStudentEntirePackage = async () => {
        if (!studentToRemoveFromClass?.monthlyPaymentRefId) return;
        const { id: docId, name: studentName, monthlyPaymentRefId } = studentToRemoveFromClass;
        try {
            const paymentRef = doc(db, `artifacts/${appId}/payments`, monthlyPaymentRefId);
            const paymentSnap = await getDoc(paymentRef);
            const batch = writeBatch(db);
            if (paymentSnap.exists()) {
                const associatedClassIds = paymentSnap.data().associatedClassIds || [];
                for (const classId of associatedClassIds) {
                    batch.delete(doc(db, `artifacts/${appId}/scheduledClasses`, classId));
                }
                batch.delete(paymentRef);
            } else {
                // Sin registro de pago (se borró antes, o nunca existió) --
                // al menos sacamos la clase de hoy para no dejar el botón sin efecto.
                batch.delete(doc(db, `artifacts/${appId}/scheduledClasses`, docId));
            }
            await batch.commit();
            showMessage(`${studentName} fue quitado de todo el paquete.`, 'success');
            setShowConfirmRemoveStudentFromClassInstanceModal(false);
            setStudentToRemoveFromClass(null);
            onStudentRemovedFromClass && onStudentRemovedFromClass(docId);
            setCurrentClassGroup(prev => {
                const next = prev.filter(c => c.id !== docId);
                if (next.length === 0) onClose && onClose();
                return next;
            });
        } catch (e) {
            console.error('Error removing student entire package:', e);
            showMessage(`Error al quitar el paquete: ${e.message}`, 'error');
        }
    };
    const cancelRemoveStudentFromClassInstance = () => {
        setShowConfirmRemoveStudentFromClassInstanceModal(false);
        setStudentToRemoveFromClass(null);
    };
    const handleGoToMarkPaymentFromAddStudent = (student) => {
        if (onCloseAttendanceModalFromApp) onCloseAttendanceModalFromApp(false);
        onGoToMarkPayment(student);
    };
    
    return (
        <>
            {showClassScreen && (
                <ClassScreen
                    classGroup={currentClassGroup}
                    students={students}
                    db={db}
                    appId={appId}
                    onClose={() => setShowClassScreen(false)}
                    onAttendanceChanged={(status) => {
                        setCurrentClassGroup(prev => prev.map(c => ({ ...c, attendanceStatus: status })));
                    }}
                />
            )}

            <div className="bg-white rounded-xl overflow-hidden">

                {/* ── HEADER: Iniciar Clase + info ── */}
                <div className="bg-gray-950 px-4 pt-4 pb-3 space-y-3">
                    <button
                        onClick={() => setShowClassScreen(true)}
                        className="w-full flex items-center justify-center gap-2 py-2.5 bg-white/10 hover:bg-white/20 active:bg-white/30 text-white rounded-xl font-bold text-sm transition"
                    >
                        <svg className="w-4 h-4 text-red-500 flex-shrink-0" fill="currentColor" viewBox="0 0 24 24">
                            <path d="M23.498 6.186a3.016 3.016 0 00-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 00.502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 002.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 002.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z"/>
                        </svg>
                        Iniciar Clase con YouTube
                    </button>

                    <div className="flex items-center justify-between">
                        <div>
                            <h2 className="text-white font-black text-base">{mapClassTypeToSpanish(commonClassInfo.studentType)}</h2>
                            <p className="text-gray-400 text-xs">{formatDateToDDMMYYYY(commonClassInfo.classDate)} · {commonClassInfo.startTime} – {commonClassInfo.endTime}</p>
                        </div>
                        {elapsed && (
                            <div className="text-right bg-white/10 rounded-xl px-3 py-1.5">
                                <div className="text-white font-black text-lg tabular-nums leading-none">{elapsed}</div>
                                <div className="text-gray-400 text-[9px] uppercase tracking-wider">transcurrido</div>
                            </div>
                        )}
                    </div>

                    {isSharedClassType(commonClassInfo.studentType) && (
                        <div className="space-y-2">
                            <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="text-gray-400 text-[10px] uppercase tracking-wider font-bold mr-1">Tipo</span>
                                {CLASS_TYPES.filter(t => t.value !== 'individual').map(t => {
                                    const active = normalizeClassType(commonClassInfo.studentType) === t.value;
                                    const picked = typeChangeTarget === t.value;
                                    return (
                                        <button key={t.value} type="button" disabled={changingType}
                                            onClick={() => setTypeChangeTarget(active ? null : t.value)}
                                            className={`px-2.5 py-1 rounded-full text-xs font-bold border transition ${active ? t.chip : picked ? 'bg-white text-gray-900 border-white' : 'bg-white/5 text-gray-300 border-white/20 hover:bg-white/15'}`}>
                                            {t.label}
                                        </button>
                                    );
                                })}
                            </div>
                            {typeChangeTarget && (
                                <div className="bg-white/10 rounded-xl p-2.5 space-y-2">
                                    <p className="text-gray-200 text-xs">Cambiar a <b>{mapClassTypeToSpanish(typeChangeTarget)}</b>:</p>
                                    <div className="grid grid-cols-2 gap-2">
                                        <button type="button" disabled={changingType} onClick={() => handleChangeClassType(typeChangeTarget, 'one')}
                                            className="py-2 rounded-lg bg-white/15 hover:bg-white/25 text-white text-xs font-bold disabled:opacity-50">Solo esta fecha</button>
                                        <button type="button" disabled={changingType} onClick={() => handleChangeClassType(typeChangeTarget, 'future')}
                                            className="py-2 rounded-lg bg-rose-500 hover:bg-rose-600 text-white text-xs font-bold disabled:opacity-50">{changingType ? 'Guardando…' : 'Esta y las próximas'}</button>
                                    </div>
                                </div>
                            )}
                        </div>
                    )}
                </div>

                <div className="p-4 space-y-4">
                {/* ── RONDA: clases compartidas (grupal / coral / armonía) ── */}
                {useRonda && (
                    <RondaAsistencia
                        classes={classesToDisplay}
                        students={students}
                        onCycle={(cls) => {
                            const next = isPresent(cls.attendanceStatus) ? 'ausente' : isAbsent(cls.attendanceStatus) ? null : 'presente';
                            setCurrentClassGroup(prev => prev.map(c => c.id === cls.id ? { ...c, attendanceStatus: next } : c));
                            handleMarkAttendance(cls.id, next, true);
                        }}
                        onAllPresent={async () => {
                            try {
                                const batch = writeBatch(db);
                                classesToDisplay.forEach(c => batch.update(doc(db, `artifacts/${appId}/scheduledClasses`, c.id), { attendanceStatus: 'presente' }));
                                await batch.commit();
                                setCurrentClassGroup(prev => prev.map(c => ({ ...c, attendanceStatus: 'presente' })));
                                showMessage('Todos presentes.', 'success');
                            } catch (e) { console.error(e); showMessage(`Error: ${e.message}`, 'error'); }
                        }}
                        onMarkPayment={(studentInfo) => handleGoToMarkPaymentFromAddStudent(studentInfo)}
                        onRemove={(cls) => handleRemoveStudentFromClassInstanceClick(cls)}
                    />
                )}
                {/* ── ALUMNOS + ASISTENCIA (individual / grupos muy grandes) ── */}
                {!useRonda && classesToDisplay.map(cls => {
                    const studentInfo = students?.find(s => s.id === cls.studentId);
                    const hasDebt = studentInfo?.hasAnyUnpaidItems;
                    return (
                        <div key={cls.id} className="border border-gray-100 rounded-xl overflow-hidden">
                            {/* Info alumno */}
                            <div className="flex items-center gap-3 px-4 py-3 bg-gray-50">
                                <div className="flex-1 min-w-0">
                                    <p className="font-bold text-gray-900 truncate">{cls.studentName}</p>
                                    {hasDebt ? (
                                        <span className="text-[11px] font-bold text-rose-600">🔴 Tiene saldo pendiente</span>
                                    ) : (
                                        <span className="text-[11px] font-semibold text-green-600">✅ Al día</span>
                                    )}
                                </div>
                                <div className="flex items-center gap-1 flex-shrink-0">
                                    {!cls.isPaid && studentInfo && (
                                        <button
                                            onClick={() => handleGoToMarkPaymentFromAddStudent(studentInfo)}
                                            className="p-1.5 rounded-lg bg-teal-100 text-teal-700 hover:bg-teal-200 transition"
                                            title="Marcar pago"
                                        >
                                            <IconCreditCard />
                                        </button>
                                    )}
                                    <button onClick={() => handleMarkAttendance(cls.id, null)}
                                        className="p-1.5 rounded-lg bg-gray-200 text-gray-500 hover:bg-gray-300 transition text-xs"
                                        title="Reiniciar">↻</button>
                                    {/* Antes solo aparecía en clases grupales/corales -- en una
                                        individual no había forma de sacar al alumno desde acá,
                                        solo el link "Eliminar esta clase" al fondo del modal, que
                                        no es obvio que hace lo mismo. Ahora confirmRemoveStudent...
                                        ya funciona de verdad, así que mostrarlo siempre es seguro:
                                        para una individual, quitar al único alumno cierra el modal
                                        igual que "Eliminar esta clase" ya hacía. */}
                                    <button onClick={() => handleRemoveStudentFromClassInstanceClick(cls)}
                                        className="p-1.5 rounded-lg bg-red-100 text-red-500 hover:bg-red-200 transition"
                                        title="Quitar alumno">
                                        <IconTrash />
                                    </button>
                                </div>
                            </div>
                            {/* Botones asistencia grandes */}
                            <div className="grid grid-cols-2">
                                <button onClick={() => handleMarkAttendance(cls.id, 'presente')}
                                    className={`py-4 font-black text-sm flex items-center justify-center gap-2 transition border-r border-gray-100
                                        ${isPresent(cls.attendanceStatus) ? 'bg-green-500 text-white' : 'bg-white text-green-600 hover:bg-green-50'}`}>
                                    ✓ Presente
                                </button>
                                <button onClick={() => handleMarkAttendance(cls.id, 'ausente')}
                                    className={`py-4 font-black text-sm flex items-center justify-center gap-2 transition
                                        ${isAbsent(cls.attendanceStatus) ? 'bg-rose-500 text-white' : 'bg-white text-rose-500 hover:bg-rose-50'}`}>
                                    ✗ Ausente
                                </button>
                            </div>
                        </div>
                    );
                })}

                {/* ── NOTAS DE LA CLASE ── */}
                <div>
                    <div className="flex items-center justify-between mb-1.5">
                        <label className="text-[10px] font-bold text-gray-400 uppercase tracking-widest">📝 Notas de hoy</label>
                        {notesSaved && <span className="text-[10px] text-green-500 font-semibold">✓ Guardado</span>}
                    </div>
                    <textarea
                        value={classNotes}
                        onChange={e => { setClassNotes(e.target.value); setNotesSaved(false); }}
                        onBlur={saveNotes}
                        placeholder="Qué se trabajó, observaciones del alumno..."
                        rows={2}
                        className="w-full px-3 py-2 border border-gray-200 rounded-xl text-sm resize-none focus:outline-none focus:ring-2 focus:ring-gray-300 transition"
                    />
                </div>

                {/* ── MATERIAL / LINK (colapsable) ── */}
                <details className="border border-gray-200 rounded-xl">
                    <summary className="px-4 py-3 cursor-pointer text-sm font-semibold text-gray-600 flex items-center gap-2 select-none hover:bg-gray-50 transition rounded-xl">
                        <span>🎵 Material del tema</span>
                        {commonClassInfo?.topicLink && <span className="text-[10px] text-blue-500 font-bold bg-blue-50 px-2 py-0.5 rounded-full">Link guardado</span>}
                    </summary>
                    <div className="px-4 pb-4 pt-1 space-y-2 border-t border-gray-100 mt-0">
                <div className="mb-4 p-3 bg-indigo-50 border border-indigo-200 rounded-lg">
    <label className="block text-xs font-bold text-indigo-800 uppercase mb-1">
        Link del Tema (Se enviará a todos)
    </label>
<label className="flex items-center gap-2 mb-2 cursor-pointer select-none">
    <input 
        type="checkbox" 
        checked={applyToMonth} 
        onChange={(e) => setApplyToMonth(e.target.checked)}
        className="w-4 h-4 rounded text-indigo-600 focus:ring-indigo-500 border-indigo-300"
    />
    <span className="text-[11px] font-bold text-indigo-700 uppercase">
        Asignar a todas las clases de este mes
    </span>
</label>
    <div className="flex gap-2">
        <input
            id="quick-link-input-group"
            type="url"
            placeholder="Pegar link aquí..."
            // Usamos el link del primer alumno como referencia para mostrarlo si ya existe
            defaultValue={commonClassInfo?.topicLink || ''}
            className="flex-1 p-2 text-sm border border-indigo-300 rounded focus:ring-2 focus:ring-indigo-500 outline-none"
        />
        
<button
    type="button"
    onClick={async () => {
        // 1. Obtenemos el valor del input
        const val = document.getElementById('quick-link-input-group').value;
        if (!classesToDisplay || classesToDisplay.length === 0) return appAlert("No hay alumnos cargados.");

        // 2. Determinamos la fecha Y LA HORA para diferenciar clases (Coral vs Individual)
        const firstClass = classesToDisplay[0];
        const fechaReferencia = commonClassInfo?.classDate || firstClass?.classDate;
        const horaInicio = commonClassInfo?.startTime || firstClass?.startTime; // <--- CLAVE PARA NO MEZCLAR

        if (!fechaReferencia) return appAlert("Error: No se pudo determinar la fecha.");

        const mensaje = applyToMonth 
            ? "¿Confirmas guardar este tema para TODAS las clases de este grupo/horario en el mes?" 
            : `¿Guardar este link para los ${classesToDisplay.length} alumnos de esta clase?`;

        if(await appConfirm(mensaje)) {
            try {
                const batch = writeBatch(db);
                
                if (applyToMonth) {
                    // --- LÓGICA MENSUAL CORREGIDA (FILTRO POR HORA) ---
                    const monthPrefix = fechaReferencia.substring(0, 7); // Extrae "2026-02"
                    
                    let constraints = [
                        where("classDate", ">=", `${monthPrefix}-01`),
                        where("classDate", "<=", `${monthPrefix}-31`),
                        where("studentType", "==", commonClassInfo.studentType)
                    ];

                    // Si tenemos la hora, filtramos por hora también.
                    if (horaInicio) {
                        constraints.push(where("startTime", "==", horaInicio));
                    }

                    // SEGURIDAD: Si es clase individual (1 alumno), filtramos por ID del alumno
                    // (studentType real es 'group'/'choir' en inglés, no 'grupal'/'coral' —
                    // con la comparación vieja esto nunca detectaba grupal/coral y terminaba
                    // filtrando por un solo alumno incluso en clases grupales)
                    if (classesToDisplay.length === 1 && !isSharedClassType(commonClassInfo.studentType)) {
                        constraints.push(where("studentId", "==", firstClass.studentId));
                    }

                    const q = query(
                        fsCollection(db, `artifacts/${appId}/scheduledClasses`),
                        ...constraints
                    );
                    
                    const snap = await getDocs(q);
                    
                    if (snap.empty) {
                        console.log("No se encontraron otras clases similares.");
                    }

                    snap.forEach(d => {
                        batch.update(d.ref, { topicLink: val });
                    });
                } else {
                    // --- LÓGICA NORMAL (Solo esta clase) ---
                    classesToDisplay.forEach(cls => {
                        batch.update(doc(db, `artifacts/${appId}/scheduledClasses`, cls.id), { 
                            topicLink: val 
                        });
                    });
                }

                // 3. Ejecutamos los cambios
                await batch.commit();
                
                // 4. Actualizamos la pantalla localmente
                classesToDisplay.forEach(c => c.topicLink = val);
                setApplyToMonth(false); 
                appAlert("✅ ¡Guardado correctamente!");

            } catch(e) {
                console.error("Error al guardar:", e);
                // Si el error pide un índice, avisamos claro
                if (e.message.includes("index")) {
                    appAlert("⚠️ FALTA UN ÍNDICE NUEVO: Abre la consola (F12) y haz clic en el link azul.");
                } else {
                    appAlert("Error al intentar guardar: " + e.message);
                }
            }
        }
    }}
    className="bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold px-3 py-2 rounded shadow-sm transition-colors uppercase"
>
    Guardar
</button>
        <button 
            type="button" 
            onClick={async () => {
                // 1. Validamos que haya clases cargadas
                if (!classesToDisplay || classesToDisplay.length === 0) return;
                
                // 2. Confirmación de seguridad
                if (!await appConfirm("⚠️ ¿Estás seguro de ELIMINAR el material para TODOS los alumnos de esta clase?")) return;

                try {
                    // 3. Recorremos todos los alumnos para borrar el link (seteamos topicLink a null)
                    const promises = classesToDisplay.map(cls => 
                        updateDoc(doc(db, `artifacts/${appId}/scheduledClasses`, cls.id), { 
                            topicLink: null 
                        })
                    );
                    
                    await Promise.all(promises);

                    // 4. Actualizamos la variable local para que el cambio se refleje sin recargar
                    classesToDisplay.forEach(c => c.topicLink = null);
                    
                    // 5. Limpiamos el input visualmente
                    const inputEl = document.getElementById('quick-link-input-group');
                    if (inputEl) inputEl.value = "";

                    appAlert("🗑️ Material eliminado correctamente.");
                } catch(e) { 
                    console.error(e); 
                    appAlert("Hubo un error al eliminar."); 
                }
            }}
            className="bg-red-100 hover:bg-red-200 text-red-700 border border-red-200 text-xs font-bold px-3 py-2 rounded shadow-sm transition-colors uppercase flex items-center justify-center"
            title="Borrar link de todos los alumnos"
        >
            {/* Icono de Basura SVG */}
            <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
            </svg>
        </button>
    </div>
</div>
                    </div>{/* cierra details content */}
                </details>

                {/* ── ELIMINAR (discreto al fondo) ── */}
                <button onClick={handleDeleteClick}
                    className="w-full py-2 text-xs text-gray-300 hover:text-rose-500 transition text-center rounded-lg hover:bg-rose-50">
                    Eliminar esta clase
                </button>

                </div>{/* cierra p-4 space-y-4 */}
            </div>{/* cierra bg-white rounded-xl */}

            {/* --- MODALES DE CONFIRMACIÓN CORREGIDOS --- */}
            <Modal
                isOpen={showConfirmDeleteSingleClassModal}
                onClose={cancelDeletion}
                title="Confirmar Eliminación"
                footer={
                    <div className="flex justify-end gap-2">
                        <button onClick={cancelDeletion} className="px-4 py-2 rounded-lg bg-gray-200 text-gray-800 font-semibold hover:bg-gray-300">Cancelar</button>
                        <button onClick={confirmDeleteSingleClass} className="px-4 py-2 rounded-lg bg-rose-600 text-white font-semibold hover:bg-rose-700">Sí, Eliminar</button>
                    </div>
                }
            >
                <p className="text-sm text-gray-700">
                    ¿Estás seguro de que deseas eliminar la clase de <b className="text-gray-900">{commonClassInfo?.studentName}</b> del día <b className="text-gray-900">{formatDateToDDMMYYYY(commonClassInfo?.classDate)}</b>?
                    <br/><br/>
                    <span className="font-semibold text-amber-700">Nota: El registro de pago (si existe) no se eliminará y deberás gestionarlo desde la sección de finanzas.</span>
                </p>
            </Modal>

       {/* --- REEMPLAZA TU MODAL ACTUAL POR ESTE --- */}
            <Modal isOpen={showConfirmDeleteGroupClassModal} onClose={() => setShowConfirmDeleteGroupClassModal(false)}>
                <div className="p-6">
                    {/* ENCABEZADO */}
                    <div className="flex items-center gap-3 mb-4 text-gray-800">
                        <div className="p-2 bg-blue-100 rounded-full text-blue-600">
                            <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z" /></svg>
                        </div>
                        <div>
                            <h3 className="text-lg font-bold">Gestionar Clase {mapClassTypeToSpanish(commonClassInfo.studentType)}</h3>
                            <p className="text-sm text-gray-500">Saca alumnos individuales o elimina la clase entera.</p>
                        </div>
                    </div>

                    {/* LISTA DE ALUMNOS (ESTO ES LO QUE TE FALTABA) */}
                    <div className="mb-6 bg-gray-50 border border-gray-200 rounded-xl overflow-hidden">
                        <div className="px-4 py-2 bg-gray-100 border-b border-gray-200 text-xs font-bold text-gray-500 uppercase flex justify-between">
                            <span>Alumno</span>
                            <span>Acción</span>
                        </div>
                        <div className="max-h-60 overflow-y-auto divide-y divide-gray-200 bg-white">
                            {currentClassGroup.map((cls) => (
                                <div key={cls.id} className="flex items-center justify-between p-3 hover:bg-gray-50 transition-colors">
                                    <div className="flex items-center gap-3">
                                        <div className="h-8 w-8 rounded-full bg-blue-100 text-blue-600 flex items-center justify-center text-xs font-bold">
                                            {cls.studentName ? cls.studentName.charAt(0) : "?"}
                                        </div>
                                        <span className="font-medium text-gray-700 text-sm">
                                            {cls.studentName || "Sin nombre"}
                                        </span>
                                    </div>
                                    
                                    {/* BOTÓN QUITAR INDIVIDUAL */}
                                    <button
                                        onClick={() => handleRemoveOneFromGroup(cls.id, cls.studentName)}
                                        className="text-red-500 hover:text-white hover:bg-red-500 border border-red-200 hover:border-red-500 px-3 py-1 rounded-md transition-all text-xs font-bold flex items-center gap-1"
                                        title="Sacar solo a este alumno"
                                    >
                                        <svg xmlns="http://www.w3.org/2000/svg" className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                                        QUITAR
                                    </button>
                                </div>
                            ))}
                        </div>
                    </div>

                    {/* BOTONES FINALES (Borrar todo o Cancelar) */}
                    <div className="flex justify-between items-center pt-4 border-t border-gray-100">
                        <button
                            onClick={() => setShowConfirmDeleteGroupClassModal(false)}
                            className="px-4 py-2 text-gray-500 hover:text-gray-700 font-medium text-sm"
                        >
                            Cerrar
                        </button>
                        
                        <button
                            onClick={async () => {
                                if(await appConfirm("¿Seguro que quieres eliminar la clase COMPLETA para TODOS?")) {
                                    confirmDeleteGroupClass();
                                }
                            }}
                            className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg text-sm font-bold shadow-sm"
                        >
                            Eliminar Grupo Completo
                        </button>
                    </div>
                </div>
            </Modal>

            <Modal isOpen={showMonthlyClassDeletionOptionsModal} onClose={cancelDeletion} title="Eliminar Clase de Paquete Mensual">
                <div className="space-y-4">
                    <p className="text-sm text-gray-700">Esta clase es parte de un paquete mensual. ¿Qué acción deseas realizar?</p>
                    <button onClick={handleCancelSingleMonthlyClass} className="w-full text-left p-3 bg-white hover:bg-amber-50 border border-gray-300 rounded-lg">
                        <span className="font-semibold text-amber-800">Eliminar solo esta clase</span>
                        <span className="block text-xs text-gray-600">Las demás clases del paquete y el registro de pago permanecerán.</span>
                    </button>
                    <button onClick={handleDeleteEntireMonthlyPackage} className="w-full text-left p-3 bg-white hover:bg-rose-50 border border-gray-300 rounded-lg">
                        <span className="font-semibold text-rose-800">Eliminar el paquete mensual completo</span>
                        <span className="block text-xs text-gray-600">Se eliminarán TODAS las clases de este abono del calendario. El registro de pago no se tocará.</span>
                    </button>
                </div>
            </Modal>

            <Modal isOpen={showConfirmRemoveStudentFromClassInstanceModal} onClose={cancelRemoveStudentFromClassInstance} title="Quitar Alumno de la Clase" footer={
                 <div className="flex justify-end gap-2">
                    <button onClick={cancelRemoveStudentFromClassInstance} className="px-4 py-2 rounded-lg bg-gray-200 text-gray-800 font-semibold hover:bg-gray-300">Cancelar</button>
                    <button onClick={confirmRemoveStudentFromClassInstance} className="px-4 py-2 rounded-lg bg-gray-700 text-white font-semibold hover:bg-gray-800">
                        {studentToRemoveFromClass?.monthlyPaymentRefId ? 'Solo esta clase' : 'Sí, Quitar'}
                    </button>
                    {studentToRemoveFromClass?.monthlyPaymentRefId && (
                        <button onClick={confirmRemoveStudentEntirePackage} className="px-4 py-2 rounded-lg bg-rose-600 text-white font-semibold hover:bg-rose-700">
                            Todo el paquete
                        </button>
                    )}
                </div>
            }>
                <p className="text-sm text-gray-700">
                    ¿Quitar a <b className="text-gray-900">{studentToRemoveFromClass?.name}</b> de esta clase? Su registro de pago no se verá afectado.
                </p>
                {studentToRemoveFromClass?.monthlyPaymentRefId && (
                    <p className="text-xs text-gray-500 mt-2">
                        Este alumno tiene un paquete mensual — "Solo esta clase" saca solo la de hoy (sigue viniendo el resto de las semanas); "Todo el paquete" lo saca de todas sus clases futuras de este horario y borra su registro de pago.
                    </p>
                )}
            </Modal>
        </>
    );
};

// ▼▼▼ REEMPLAZÁ TU COMPONENTE 'DebtDetailsModal' CON ESTA VERSIÓN MEJORADA ▼▼▼


// ── Ronda de asistencia ────────────────────────────────────────────────
// Los alumnos de una clase compartida en círculo (con su foto) alrededor de
// un anillo que muestra el avance. Tocar: presente → ausente → sin marcar.
// Mantener apretado: pago / quitar de la clase.
const RondaAvatar = ({ cls, student, onTap, onLong }) => {
    const timer = React.useRef(null);
    const longFired = React.useRef(false);
    const start = () => {
        longFired.current = false;
        clearTimeout(timer.current);
        timer.current = setTimeout(() => { longFired.current = true; onLong(); }, 500);
    };
    const end = () => clearTimeout(timer.current);
    const present = isPresent(cls.attendanceStatus);
    const absent = isAbsent(cls.attendanceStatus);
    const ring = present ? 'ring-green-500' : absent ? 'ring-rose-500' : 'ring-gray-200';
    const first = (cls.studentName || '?').split(' ')[0];
    const initials = (cls.studentName || '?').split(' ').filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase();
    const photo = student?.photoURL;
    return (
        <button type="button"
            onPointerDown={start} onPointerUp={end} onPointerLeave={end} onPointerCancel={end}
            onContextMenu={(e) => { e.preventDefault(); }}
            onClick={() => { if (longFired.current) return; onTap(); }}
            className="flex flex-col items-center gap-1 w-20 select-none touch-manipulation"
            style={{ WebkitTouchCallout: 'none' }}>
            <span className="relative">
                <span className={`block w-14 h-14 rounded-full overflow-hidden ring-4 ${ring} ring-offset-2 bg-gray-100 transition-transform active:scale-90 ${absent ? 'grayscale opacity-60' : ''}`}>
                    {photo
                        ? <img src={photo} alt="" draggable={false} className="w-full h-full object-cover pointer-events-none" />
                        : <span className="w-full h-full flex items-center justify-center text-base font-black text-gray-500">{initials}</span>}
                </span>
                {present && <span className="absolute -bottom-1 -right-1 w-5 h-5 rounded-full bg-green-500 text-white text-[11px] font-black flex items-center justify-center border-2 border-white">✓</span>}
                {absent && <span className="absolute -bottom-1 -right-1 w-5 h-5 rounded-full bg-rose-500 text-white text-[11px] font-black flex items-center justify-center border-2 border-white">✗</span>}
                {student?.hasAnyUnpaidItems && <span className="absolute -top-0.5 -right-0.5 w-3 h-3 rounded-full bg-rose-500 border-2 border-white" title="Tiene saldo pendiente" />}
            </span>
            <span className="text-xs font-bold text-gray-800 truncate max-w-full leading-tight">{first}</span>
            <span className={`text-[10px] font-semibold leading-none ${present ? 'text-green-600' : absent ? 'text-rose-500' : 'text-gray-400'}`}>
                {present ? 'presente' : absent ? 'ausente' : 'sin marcar'}
            </span>
        </button>
    );
};

const RondaAsistencia = ({ classes, students, onCycle, onAllPresent, onMarkPayment, onRemove }) => {
    const [menuFor, setMenuFor] = React.useState(null);
    const n = classes.length;
    const p = classes.filter(c => isPresent(c.attendanceStatus)).length;
    const a = classes.filter(c => isAbsent(c.attendanceStatus)).length;
    const marked = p + a;
    const C = 2 * Math.PI * 52;
    const height = n <= 4 ? 300 : n <= 8 ? 340 : 380;
    const menuCls = classes.find(c => c.id === menuFor);
    const menuStudent = menuCls && students?.find(s => s.id === menuCls.studentId);
    return (
        <div className="rounded-2xl border border-gray-100 bg-white">
            <div className="relative mx-auto" style={{ height, maxWidth: 380 }}>
                <svg width="130" height="130" viewBox="0 0 130 130" className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2">
                    <circle cx="65" cy="65" r="52" fill="none" stroke="#f3f4f6" strokeWidth="10" />
                    <circle cx="65" cy="65" r="52" fill="none" stroke="#22c55e" strokeWidth="10" strokeLinecap="round"
                        transform="rotate(-90 65 65)" strokeDasharray={`${C * p / n} ${C}`} style={{ transition: 'stroke-dasharray .3s' }} />
                    <circle cx="65" cy="65" r="52" fill="none" stroke="#f43f5e" strokeWidth="10" strokeLinecap="round"
                        transform={`rotate(${-90 + 360 * p / n} 65 65)`} strokeDasharray={`${C * a / n} ${C}`} style={{ transition: 'stroke-dasharray .3s' }} />
                </svg>
                <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-center pointer-events-none">
                    <div className="text-2xl font-black text-gray-900 tabular-nums">{marked}/{n}</div>
                    <div className="text-[11px] text-gray-500 font-semibold">
                        {marked === n ? (a ? `${a} ausente${a > 1 ? 's' : ''}` : 'todos presentes') : `${n - marked} sin marcar`}
                    </div>
                </div>
                {classes.map((cls, i) => {
                    const ang = (-90 + (360 * i) / n) * Math.PI / 180;
                    const x = 50 + 38 * Math.cos(ang);
                    const y = 50 + 40 * Math.sin(ang);
                    return (
                        <div key={cls.id} className="absolute -translate-x-1/2 -translate-y-1/2" style={{ left: `${x}%`, top: `${y}%` }}>
                            <RondaAvatar cls={cls}
                                student={students?.find(s => s.id === cls.studentId)}
                                onTap={() => { setMenuFor(null); onCycle(cls); }}
                                onLong={() => setMenuFor(cls.id)} />
                        </div>
                    );
                })}
            </div>

            {menuCls && (
                <div className="mx-3 mb-3 p-3 rounded-xl bg-gray-50 border border-gray-200">
                    <div className="flex items-center justify-between mb-2">
                        <p className="text-sm font-bold text-gray-900 truncate">{menuCls.studentName}</p>
                        <button type="button" onClick={() => setMenuFor(null)} className="text-gray-400 hover:text-gray-600 text-sm px-1">✕</button>
                    </div>
                    <p className={`text-[11px] font-semibold mb-2 ${menuStudent?.hasAnyUnpaidItems ? 'text-rose-600' : 'text-green-600'}`}>
                        {menuStudent?.hasAnyUnpaidItems ? 'Tiene saldo pendiente' : 'Al día'}
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                        {menuStudent && !menuCls.isPaid ? (
                            <button type="button" onClick={() => { setMenuFor(null); onMarkPayment(menuStudent); }}
                                className="py-2 rounded-lg bg-teal-100 text-teal-800 text-xs font-bold hover:bg-teal-200 flex items-center justify-center gap-1.5">
                                <IconCreditCard /> Marcar pago
                            </button>
                        ) : <div />}
                        <button type="button" onClick={() => { setMenuFor(null); onRemove(menuCls); }}
                            className="py-2 rounded-lg bg-red-50 text-red-600 text-xs font-bold hover:bg-red-100 border border-red-200 flex items-center justify-center gap-1.5">
                            <IconTrash /> Quitar de la clase
                        </button>
                    </div>
                </div>
            )}

            <div className="flex items-center gap-2 px-3 pb-3">
                <button type="button" onClick={onAllPresent}
                    className="flex-1 py-2.5 rounded-xl bg-green-500 hover:bg-green-600 text-white text-sm font-black transition">
                    ✓ Todos presentes
                </button>
            </div>
            <p className="text-[10px] text-gray-400 text-center pb-3 -mt-1">Tocá: presente → ausente → sin marcar · Mantené apretado para pago o quitar</p>
        </div>
    );
};
