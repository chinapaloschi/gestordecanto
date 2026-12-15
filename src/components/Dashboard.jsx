import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useAmountsHidden } from '../context/PrivacyContext.jsx';
import { collection as fsCollection, doc, getDocs, updateDoc, addDoc as fsAddDoc, deleteDoc, query, where, orderBy, onSnapshot, writeBatch, getDoc, serverTimestamp } from 'firebase/firestore';
import { Modal, ModalHeader } from './Modal.jsx';
import { MoneyInput } from './MoneyInput.jsx';
import { formatMoneyAr, parseMoneyAr } from '../utils/money.js';
import { formatDateToDDMMYYYY, mapClassTypeToSpanish, daysOfWeekFull, getClassTypeInfo } from '../utils/classHelpers.js';
import { isPresent, isAbsent } from '../utils/studentHelpers.js';
import { getLocalToday, toLocalYYYYMMDD, generateTimeOptions } from '../utils/dateHelpers.js';
import { cancelScheduledClass, hardDeleteScheduledClass, hardDeleteUnpaidMonthlyPackage } from '../utils/classActions.js';
import { ScheduleClassForm } from './ScheduleClassForm.jsx';
import { MarkPaymentForm } from './MarkPaymentForm.jsx';
import { AttendanceModal } from './AttendanceModal.jsx';
import { AddStudentForm } from './AddStudentForm.jsx';
import { StudentDetailsModal } from './StudentDetailsModal.jsx';
import { StudentCard } from './StudentCard.jsx';
import { CalendarView } from './CalendarView.jsx';
import { DatePicker } from './DatePicker.jsx';
import { BlockDaysModal, BackupRestoreModal } from './AdminModals.jsx';
import { EventModal } from './EventModal.jsx';
import { EventDetailModal, EventsListModal } from './EventModals.jsx';
import { FinancialManagementModal } from './FinancialManagementModal.jsx';
import { LenceriaStockModal } from './LenceriaStockModal.jsx';
import { MassEventsAdminModal } from './MassEvents.jsx';
import { GlobalRepertoireModal } from './RepertoireModals.jsx';
import { FloatingAdminMessagesButton } from './PortalAlumnoComponents.jsx';
import { ReceiptsCenter } from './ReceiptsComponents.jsx';
import { useStudents } from '../hooks/useStudents.js';
import { IconUsers, IconCalendar, IconCreditCard, IconBanknote, IconHardDrive, IconMusic, IconQrCode, IconTag, IconRefresh } from './Icons.jsx';
export const Dashboard = ({
    studentsWithStats,
    onOpenStudentDetailsModal,
    onRestoreStudent,
    scheduledClasses,
    db,
    appId,
    showMessage,
    studentsWithNewReceipts = new Set(),
    filterDebtorsSignal,
}) => {

    const [expandedStudentId, setExpandedStudentId] = React.useState(null);
    const [searchTerm, setSearchTerm] = useState('');
    const [filterDate, setFilterDate] = useState("");
    const [showDebtorsOnly, setShowDebtorsOnly] = useState(false);
    const [showPaidOnly, setShowPaidOnly] = useState(false);
    const [showReceiptsOnly, setShowReceiptsOnly] = useState(false);

    // Disparado desde "Pendientes" en TodayDashboard (tocar "N alumnos con
    // deuda este mes") — activa el mismo filtro que el botón "Con saldo
    // pendiente" de acá abajo y lleva la vista hasta la grilla de alumnos.
    useEffect(() => {
        if (!filterDebtorsSignal) return;
        setShowDebtorsOnly(true);
        setShowPaidOnly(false);
        requestAnimationFrame(() => {
            document.getElementById('alumnos-dashboard-anchor')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
    }, [filterDebtorsSignal]);
    const [studentFilter, setStudentFilter] = useState('active'); // 'active' o 'archived'
    const [sortBy, setSortBy] = useState('name'); // 'name' | 'debt' | 'restantes'
    
    // --- ESTADO PARA EL SELECTOR DE FECHA ---
    const [selectedDate, setSelectedDate] = useState(getLocalToday()); // Hoy en YYYY-MM-DD
const classesOnSelectedDate = React.useMemo(() => {
  if (!scheduledClasses || !selectedDate) return [];

  const normalizeDate = (dateInput) => {
    if (!dateInput) return null;
    if (typeof dateInput.toDate === 'function') return toLocalYYYYMMDD(dateInput.toDate());
    if (dateInput instanceof Date && !isNaN(dateInput)) return toLocalYYYYMMDD(dateInput);
    if (typeof dateInput === 'string') {
      if (/^\d{4}-\d{2}-\d{2}/.test(dateInput)) return dateInput.split('T')[0];
      const parts = dateInput.split('/');
      if (parts.length === 3 && parts[0].length === 2) return `${parts[2]}-${parts[1]}-${parts[0]}`;
    }
    return null;
  };

  const targetDate = normalizeDate(selectedDate);

  const dayClasses = scheduledClasses.filter(cls => {
    const clsDateStr = normalizeDate(cls.classDate);
    return clsDateStr === targetDate && (!cls.status || cls.status === 'scheduled');
  });

  // Agrupamos por horario
  const groups = {};
  dayClasses.forEach(cls => {
    const start = cls.startTime || '--:--';
    const key = `${start} - ${cls.studentType || 'individual'}`;
    if (!groups[key]) {
      groups[key] = {
        startTime: start,
        type: cls.studentType,
        duration: Number(cls.duration) || null,
        students: []
      };
    }
    groups[key].students.push({
      id: cls.id,
      studentId: cls.studentId,
      name: cls.studentName,
      attendance: cls.attendanceStatus
    });
  });

  return Object.values(groups).sort((a, b) =>
    (a.startTime || '').localeCompare(b.startTime || '')
  );
}, [scheduledClasses, selectedDate]);
    const goToToday = () => {
        setSelectedDate(getLocalToday());
    };

    // --- Lógica de filtros de alumnos (existente) ---
    const today = new Date();
    const todayFormatted = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, "0"), String(today.getDate()).padStart(2, "0")].join("-");
    const upcomingClassesToday = studentsWithStats.flatMap(student => 
        student.scheduledClassesDetailed.filter(cls => 
            cls.isPaid && (cls.status === 'scheduled' || cls.status === undefined) && cls.classDate === todayFormatted
        )
    );

    const filteredStudents = useMemo(() => {
        return studentsWithStats
            .filter(student => {
                const isArchived = student.isArchived === true;
                if (studentFilter === 'active') return !isArchived;
                if (studentFilter === 'archived') return isArchived;
                return true;
            })
            .filter(student => {
                const balance = student.pendingBalance || 0;
                if (showDebtorsOnly) return balance > 0;
                if (showPaidOnly) return balance <= 0;
                return true;
            })
            .filter(student => !showReceiptsOnly || studentsWithNewReceipts.has(student.id))
            .filter(student => student.name && student.name.toLowerCase().includes(searchTerm.toLowerCase()))
            .sort((a, b) => {
                if (sortBy === 'debt') return (b.pendingBalance || 0) - (a.pendingBalance || 0);
                if (sortBy === 'restantes') return (b.totalPaidUnconsumedClasses || 0) - (a.totalPaidUnconsumedClasses || 0);
                return (a.name || "").localeCompare(b.name || "", 'es', { sensitivity: 'base' });
            });
    }, [studentsWithStats, searchTerm, studentFilter, showDebtorsOnly, showPaidOnly, showReceiptsOnly, studentsWithNewReceipts, sortBy]);

    const activeCount = studentsWithStats.filter(s => !s.isArchived).length;
    const archivedCount = studentsWithStats.length - activeCount;
    const paidCount = studentsWithStats.filter(s => !s.isArchived && !s.hasAnyUnpaidItems).length;
    const scheduledUnpaidCount = studentsWithStats.filter(s => !s.isArchived && s.hasAnyUnpaidItems).length;

    const handleToggleExpand = useCallback((studentId) => {
        setExpandedStudentId(prevId => (prevId === studentId ? null : studentId));
    }, []);

        // ── Funciones de navegación de día y asistencia inline ───────────────
        const prevDay = () => {
            const d = new Date(selectedDate + 'T12:00:00');
            d.setDate(d.getDate() - 1);
            setSelectedDate(toLocalYYYYMMDD(d));
        };
        const nextDay = () => {
            const d = new Date(selectedDate + 'T12:00:00');
            d.setDate(d.getDate() + 1);
            setSelectedDate(toLocalYYYYMMDD(d));
        };
        const markAttendanceInline = async (classId, newStatus) => {
            try {
                await updateDoc(doc(db, `artifacts/${appId}/scheduledClasses`, classId), {
                    attendanceStatus: newStatus
                });
            } catch (e) { console.error('Attendance error:', e); }
        };

        // Estadísticas del día
        const allStudentsToday = classesOnSelectedDate.flatMap(g => g.students);
        const todayPresent  = allStudentsToday.filter(s => isPresent(s.attendance)).length;
        const todayAbsent   = allStudentsToday.filter(s => isAbsent(s.attendance)).length;
        const todayPending  = allStudentsToday.filter(s => !s.attendance).length;
        const isToday = selectedDate === getLocalToday();

        const typeLabel = (type) => type ? getClassTypeInfo(type).label : 'Clase';
        const typeColor = (type) => getClassTypeInfo(type).badge;

    return (
        <div className="space-y-6" id="alumnos-dashboard-anchor">

            {/* ── CLASES DEL DÍA — solo desktop (en mobile lo cubre TodayDashboard) ── */}
            <div className="hidden sm:block bg-white rounded-xl border border-line shadow-sm overflow-hidden">

                {/* Header */}
                <div className="flex items-center justify-between px-4 py-3 border-b border-line flex-wrap gap-2">
                    <div className="min-w-0">
                        <div className="flex items-center gap-2">
                            <h3 className="font-display font-semibold text-ink text-base">Clases del día</h3>
                            {isToday && <span className="text-[9px] font-bold bg-rose-600 text-white px-2 py-0.5 rounded-full uppercase tracking-wider">Hoy</span>}
                        </div>
                        {allStudentsToday.length > 0 && (
                            <div className="flex h-1.5 w-56 max-w-full rounded-full overflow-hidden bg-gray-100 mt-1.5">
                                <div className="bg-green-500" style={{ width: `${todayPresent / allStudentsToday.length * 100}%` }} />
                                <div className="bg-red-400" style={{ width: `${todayAbsent / allStudentsToday.length * 100}%` }} />
                            </div>
                        )}
                        {allStudentsToday.length > 0 && (
                            <div className="flex gap-3 text-xs mt-0.5 flex-wrap font-ticket tabular-nums">
                                <span className="text-ink-faint font-medium">{allStudentsToday.length} alumno{allStudentsToday.length !== 1 ? 's' : ''} · {classesOnSelectedDate.length} clase{classesOnSelectedDate.length !== 1 ? 's' : ''}</span>
                                {todayPresent > 0 && <span className="text-green-600 font-bold">✓ {todayPresent} presente{todayPresent !== 1 ? 's' : ''}</span>}
                                {todayAbsent  > 0 && <span className="text-red-500 font-bold">✗ {todayAbsent} ausente{todayAbsent !== 1 ? 's' : ''}</span>}
                                {todayPending > 0 && <span className="text-ink-faint">— {todayPending} pendiente{todayPending !== 1 ? 's' : ''}</span>}
                            </div>
                        )}
                    </div>

                    {/* Navegación de fecha */}
                    <div className="flex items-center gap-1 flex-shrink-0">
                        <button onClick={prevDay} className="p-2 rounded-lg hover:bg-gray-100 transition text-gray-500">
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7"/></svg>
                        </button>
                        <div className="w-36">
                            <DatePicker value={selectedDate} onChange={setSelectedDate} />
                        </div>
                        <button onClick={nextDay} className="p-2 rounded-lg hover:bg-gray-100 transition text-gray-500">
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7"/></svg>
                        </button>
                        {!isToday && (
                            <button onClick={() => setSelectedDate(getLocalToday())}
                                className="px-2 py-1.5 rounded-lg bg-rose-50 text-rose-600 text-xs font-bold hover:bg-rose-100 transition whitespace-nowrap">
                                Hoy
                            </button>
                        )}
                    </div>
                </div>

                {/* Lista de clases */}
                {classesOnSelectedDate.length === 0 ? (
                    <div className="py-10 text-center">
                        <div className="text-3xl mb-2">📅</div>
                        <p className="text-ink-faint font-medium text-sm">Sin clases programadas para este día</p>
                    </div>
                ) : (
                    <div className="divide-y divide-line/60">
                        {classesOnSelectedDate.map(group => {
                            const info = getClassTypeInfo(group.type);
                            const shared = group.students.length > 1 || (group.type && group.type !== 'individual');
                            const presentCount = group.students.filter(st => isPresent(st.attendance)).length;
                            const faceOf = (st) => {
                                const full = studentsWithStats.find(x => x.id === st.studentId);
                                const initials = (full?.name || st.name || '?').split(' ').map(w => w[0]).slice(0, 2).join('').toUpperCase();
                                return { full, photoURL: full?.photoURL, initials };
                            };
                            return (
                                <div key={`${group.startTime}-${group.type}`} className="flex gap-4 px-4 py-3">
                                    {/* Hora + duración */}
                                    <div className="w-12 flex-shrink-0 pt-1.5 text-center">
                                        <p className="font-ticket tabular-nums text-sm font-semibold text-ink leading-none">{group.startTime}</p>
                                        {group.duration && <p className="text-[10px] text-ink-faint mt-1">{group.duration} min</p>}
                                    </div>

                                    {!shared ? (() => {
                                        const st = group.students[0];
                                        const { full, photoURL, initials } = faceOf(st);
                                        const pres = isPresent(st.attendance), abs = isAbsent(st.attendance);
                                        return (
                                            <div className={`flex-1 flex items-center gap-3 rounded-xl px-2 py-1 ${pres ? 'bg-green-50' : abs ? 'bg-red-50/60' : ''}`}>
                                                <div className="w-9 h-9 rounded-full overflow-hidden flex-shrink-0 ring-2 ring-white shadow-sm bg-blue-100">
                                                    {photoURL ? <img src={photoURL} alt="" className="w-full h-full object-cover" />
                                                        : <div className="w-full h-full flex items-center justify-center text-xs font-bold text-blue-700">{initials}</div>}
                                                </div>
                                                <div className="flex-1 min-w-0">
                                                    <button onClick={() => full && onOpenStudentDetailsModal(full)}
                                                        className="font-semibold text-gray-900 text-sm truncate hover:text-rose-600 transition text-left block w-full">{st.name}</button>
                                                    <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full ${info.badge}`}>{info.label}</span>
                                                </div>
                                                <div className="flex gap-1 flex-shrink-0">
                                                    <button onClick={() => markAttendanceInline(st.id, pres ? null : 'presente')} title="Marcar presente"
                                                        className={`w-8 h-8 rounded-full text-sm font-black transition flex items-center justify-center ${pres ? 'bg-green-500 text-white shadow-md' : 'bg-gray-100 text-green-600 hover:bg-green-100'}`}>✓</button>
                                                    <button onClick={() => markAttendanceInline(st.id, abs ? null : 'ausente')} title="Marcar ausente"
                                                        className={`w-8 h-8 rounded-full text-sm font-black transition flex items-center justify-center ${abs ? 'bg-red-500 text-white shadow-md' : 'bg-gray-100 text-red-500 hover:bg-red-100'}`}>✗</button>
                                                </div>
                                            </div>
                                        );
                                    })() : (
                                        <div className={`flex-1 rounded-xl px-3 py-2.5 ${info.bgPaid}`}>
                                            <div className="flex items-center gap-2 flex-wrap">
                                                <span className={`text-sm font-semibold ${info.text}`}>{info.label} · {group.students.length} alumnos</span>
                                                <span className={`text-xs ${info.text} opacity-80`}>{presentCount} presente{presentCount !== 1 ? 's' : ''}</span>
                                                <span className="flex-1" />
                                                <button onClick={async () => {
                                                        const batch = writeBatch(db);
                                                        group.students.forEach(st => batch.update(doc(db, `artifacts/${appId}/scheduledClasses`, st.id), { attendanceStatus: 'presente' }));
                                                        try { await batch.commit(); } catch (e) { console.error('Attendance batch error:', e); }
                                                    }}
                                                    className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-white border border-gray-200 hover:bg-gray-50 transition">
                                                    Todos presentes
                                                </button>
                                            </div>
                                            <div className="flex flex-wrap gap-1.5 mt-2">
                                                {group.students.map(st => {
                                                    const { full, photoURL, initials } = faceOf(st);
                                                    const pres = isPresent(st.attendance), abs = isAbsent(st.attendance);
                                                    const next = pres ? 'ausente' : abs ? null : 'presente';
                                                    return (
                                                        <button key={st.id} type="button" onClick={() => markAttendanceInline(st.id, next)}
                                                            onDoubleClick={() => full && onOpenStudentDetailsModal(full)}
                                                            title="Tocá: presente → ausente → sin marcar · doble clic: ficha"
                                                            className={`flex items-center gap-1.5 pl-1 pr-2.5 py-1 rounded-full border-[1.5px] text-xs font-semibold transition
                                                                ${pres ? 'bg-green-50 border-green-500 text-green-800' : abs ? 'bg-red-50 border-red-400 text-red-700 line-through' : 'bg-white border-gray-300 text-gray-800 hover:border-gray-400'}`}>
                                                            <span className="w-6 h-6 rounded-full overflow-hidden bg-white flex items-center justify-center text-[9px] font-bold text-gray-500 flex-shrink-0">
                                                                {photoURL ? <img src={photoURL} alt="" className="w-full h-full object-cover" /> : initials}
                                                            </span>
                                                            {(st.name || '').split(' ')[0]}
                                                            {pres && <span className="no-underline">✓</span>}
                                                        </button>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>

            {/* --- RESTO DEL DASHBOARD (FILTROS Y TARJETAS DE ALUMNOS) --- */}
            <div className="bg-white p-6 rounded-xl shadow-sm border border-line">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-4">
                    <div>
                        <h3 className="font-display font-semibold text-lg text-ink">Alumnos Registrados</h3>
                        <div className="flex items-center gap-2 mt-1.5">
                            <button
                                onClick={() => setStudentFilter('active')}
                                className={`px-3 py-1 text-xs rounded-full font-semibold transition ${studentFilter === 'active' ? 'bg-green-600 text-white' : 'bg-paper-2 text-ink-soft hover:bg-line'}`}
                            >
                                Activos ({activeCount})
                            </button>
                            <button
                                onClick={() => setStudentFilter('archived')}
                                className={`px-3 py-1 text-xs rounded-full font-semibold transition ${studentFilter === 'archived' ? 'bg-ink text-white' : 'bg-paper-2 text-ink-soft hover:bg-line'}`}
                            >
                                Archivados ({archivedCount})
                            </button>
                        </div>
                    </div>
                    <div className="flex gap-2 w-full sm:w-auto">
                        <input
                            type="text"
                            placeholder="Buscar alumno..."
                            value={searchTerm}
                            onChange={(e) => setSearchTerm(e.target.value)}
                            className="flex-1 sm:w-56 p-2 border border-line rounded-lg focus:outline-none focus:ring-2 focus:ring-rose-300 text-sm"
                        />
                        <select
                            value={sortBy}
                            onChange={e => setSortBy(e.target.value)}
                            className="px-2 py-2 border border-line rounded-lg text-sm text-ink-soft bg-white focus:outline-none focus:ring-2 focus:ring-rose-300 cursor-pointer"
                        >
                            <option value="name">A–Z</option>
                            <option value="debt">Mayor deuda</option>
                            <option value="restantes">Más restantes</option>
                        </select>
                    </div>
                </div>

                {studentFilter === 'active' && (
                    <div className="flex flex-wrap items-center gap-2 mb-4">
                        <button
                            onClick={() => {
                                setShowPaidOnly(!showPaidOnly);
                                setShowDebtorsOnly(false);
                            }}
                            className={`inline-flex items-center px-2 py-0.5 sm:px-4 sm:py-1.5 rounded-full text-xs sm:text-sm font-semibold border whitespace-nowrap transition-all cursor-pointer ${
                                showPaidOnly
                                    ? 'bg-green-600 text-white border-green-700 shadow-md transform scale-105'
                                    : 'bg-green-100 text-green-800 border-green-200 hover:bg-green-200'
                            }`}
                        >
                            {showPaidOnly ? 'Viendo Al Día: ' : 'Abono pago: '} {paidCount}
                            {showPaidOnly && (
                                <span className="ml-2 bg-white text-green-600 rounded-full px-1.5 text-[10px]">✕</span>
                            )}
                        </button>

                        <button
                            onClick={() => {
                                setShowDebtorsOnly(!showDebtorsOnly);
                                setShowPaidOnly(false);
                            }}
                            className={`inline-flex items-center px-2 py-0.5 sm:px-4 sm:py-1.5 rounded-full text-xs sm:text-sm font-semibold border whitespace-nowrap transition-all cursor-pointer ${
                                showDebtorsOnly
                                    ? 'bg-rose-600 text-white border-rose-700 shadow-md transform scale-105'
                                    : 'bg-amber-100 text-amber-800 border-amber-200 hover:bg-amber-200'
                            }`}
                        >
                            {showDebtorsOnly ? 'Viendo Deudores: ' : 'Con saldo pendiente: '} {scheduledUnpaidCount}
                            {showDebtorsOnly && (
                                <span className="ml-2 bg-white text-rose-600 rounded-full px-1.5 text-[10px]">✕</span>
                            )}
                        </button>

                        {studentsWithNewReceipts.size > 0 && (
                            <button onClick={() => { setShowReceiptsOnly(v => !v); setShowDebtorsOnly(false); setShowPaidOnly(false); }}
                                className={`inline-flex items-center px-2 py-0.5 sm:px-4 sm:py-1.5 rounded-full text-xs sm:text-sm font-semibold border whitespace-nowrap transition-all ${showReceiptsOnly ? 'bg-sky-600 text-white border-sky-700' : 'bg-sky-50 text-sky-800 border-sky-200'}`}>
                                Comprobante para revisar: {studentsWithNewReceipts.size}{showReceiptsOnly && <span className="ml-2 bg-white text-sky-600 rounded-full px-1.5 text-[10px]">✕</span>}
                            </button>
                        )}
                        <button
                            onClick={() => {
                                const total = studentsWithStats
                                    .filter(s => !s.isArchived && s.hasAnyUnpaidItems)
                                    .reduce((sum, s) => sum + (s.pendingBalance || 0), 0);
                                alert(`💰 Total deuda de alumnos activos: $${total.toLocaleString('es-AR')}`);
                            }}
                            className="inline-flex items-center px-2 py-0.5 sm:px-4 sm:py-1.5 rounded-full text-xs sm:text-sm font-semibold border border-line bg-white text-ink-soft hover:bg-paper-2 whitespace-nowrap"
                        >
                            Total en pesos
                        </button>
                    </div>
                )}

                {filteredStudents.length === 0 ? (
                    <p className="text-ink-soft text-center py-4">
                        No se encontraron alumnos en esta vista.
                    </p>
                ) : (
                    <>
                    {/* Celular: lista compacta (entran ~10 por pantalla en vez de 4) */}
                    <div className="sm:hidden rounded-2xl border border-line bg-white divide-y divide-line/60 overflow-hidden">
                        {filteredStudents.map((student) => <StudentRow key={student.id} student={student} hasNewReceipt={studentsWithNewReceipts.has(student.id)} onOpen={() => onOpenStudentDetailsModal(student)} onRestore={onRestoreStudent} />)}
                    </div>
                    <div className="hidden sm:grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3">
                        {filteredStudents.map((student) => (
                            <StudentCard
                                key={student.id}
                                student={student}
                                onOpenStudentDetailsModal={onOpenStudentDetailsModal}
                                db={db}
                                appId={appId}
                                showMessage={showMessage}
                                onRestoreStudent={onRestoreStudent}
                                hasNewReceipt={studentsWithNewReceipts.has(student.id)}
                            />
                        ))}
                    </div>
                    </>
                )}
            </div>
        </div>
    );
};

// Fila compacta de alumno para el celular.
const DAY_SHORT = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
function StudentRow({ student, hasNewReceipt, onOpen, onRestore }) {
    const today = getLocalToday();
    const next = (student.scheduledClassesDetailed || [])
        .filter(c => c.classDate >= today && c.status !== 'cancelled')
        .sort((a, b) => (a.classDate + (a.startTime || '')).localeCompare(b.classDate + (b.startTime || '')))[0];
    const nextLabel = next ? `${next.classDate === today ? 'hoy' : DAY_SHORT[new Date(`${next.classDate}T12:00:00`).getDay()] + ' ' + Number(next.classDate.slice(8))} ${next.startTime || ''}` : 'sin clases agendadas';
    const { amountsHidden } = useAmountsHidden();
    const debt = student.pendingBalanceWithSurcharge || student.pendingBalance || 0;
    const initials = (student.name || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();
    let chip;
    if (student.isArchived) chip = <span className="text-[10px] font-semibold text-gray-500 bg-gray-100 rounded-full px-2 py-0.5">Archivado</span>;
    else if (hasNewReceipt) chip = <span className="text-[10px] font-semibold text-sky-800 bg-sky-50 rounded-full px-2 py-0.5">Comprobante</span>;
    else if (debt > 0) chip = <span className="text-[10px] font-semibold text-rose-700 bg-rose-50 rounded-full px-2 py-0.5">Debe {amountsHidden ? '$ •••' : `$ ${formatMoneyAr(debt)}`}</span>;
    else chip = <span className="text-[10px] font-semibold text-emerald-700 bg-emerald-50 rounded-full px-2 py-0.5">Al día</span>;
    return (
        <div className="flex items-center gap-3 px-3 py-2.5 active:bg-gray-50" onClick={onOpen} role="button">
            {student.photoURL
                ? <img src={student.photoURL} alt="" loading="lazy" className="w-10 h-10 rounded-full object-cover shrink-0" />
                : <div className="w-10 h-10 rounded-full bg-rose-50 text-[#993556] font-bold text-sm flex items-center justify-center shrink-0">{initials}</div>}
            <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-gray-900 truncate">{student.name}</p>
                <p className="text-[11px] text-gray-500 truncate">Próxima: {nextLabel}</p>
            </div>
            {student.isArchived && onRestore
                ? <button type="button" onClick={(e) => { e.stopPropagation(); onRestore(student.id); }} className="text-[11px] font-semibold text-emerald-700 border border-emerald-200 rounded-lg px-2 py-1">Restaurar</button>
                : chip}
            <span className="text-gray-300">›</span>
        </div>
    );
}
