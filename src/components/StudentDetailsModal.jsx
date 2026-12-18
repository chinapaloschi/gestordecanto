import React, { useState, useEffect } from 'react';
import { collection as fsCollection, doc, getDoc, getDocs, addDoc, deleteDoc, updateDoc, setDoc, deleteField, increment, query, where, orderBy, limit, serverTimestamp } from 'firebase/firestore';
import { Modal } from './Modal.jsx';
import { formatMoneyAr, parseMoneyAr } from '../utils/money.js';
import { isValidArgWhatsappNumber, buildWhatsappLink } from '../utils/whatsapp.js';
import { formatDateToDDMMYYYY, mapClassTypeToSpanish, getClassTypeInfo } from '../utils/classHelpers.js';
import { ProfilePictureUploader } from './UploadComponents.jsx';
import { RepertoireModal } from './RepertoireModals.jsx';
import { CertificateGeneratorModal } from './CertificateModals.jsx';
import { ReceiptsModal } from './ReceiptsComponents.jsx';
import { UnpaidClassDeleteButton } from './PortalAlumnoComponents.jsx';
import { MoneyInput } from './MoneyInput.jsx';
import { isPresent, isAbsent } from '../utils/studentHelpers.js';
import {
  IconPlusCircle, IconRefresh, IconCalendar, IconCreditCard,
  IconMusic, IconReceipt, IconAward, IconArchive, IconTrash, IconEdit,
} from './Icons.jsx';
import { getLocalToday, toLocalYYYYMMDD } from '../utils/dateHelpers.js';
import { appConfirm } from '../utils/dialogs.js';
import { StudentMediaSummary } from './MuestraMedia.jsx';
import { StudentVideosSummary } from './StudentVideos.jsx';

const VOCAL_TYPES = ['Sin definir','Soprano','Mezzo-soprano','Contralto','Tenor','Barítono','Bajo'];
const inputCls = 'w-full px-3 py-2 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-rose-400 transition';
const labelCls = 'block text-[10px] font-bold text-gray-400 uppercase tracking-wider mb-1.5';

// ── Icono WhatsApp ────────────────────────────────────────────────────────────
const WaIcon = () => (
  <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24">
    <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347z"/>
    <path d="M12 0C5.373 0 0 5.373 0 12c0 2.123.557 4.116 1.533 5.847L.057 23.54a.75.75 0 00.915.976l5.876-1.54A11.944 11.944 0 0012 24c6.627 0 12-5.373 12-12S18.627 0 12 0zm0 22.5a10.453 10.453 0 01-5.374-1.48l-.385-.23-3.99 1.046 1.064-3.887-.253-.4A10.441 10.441 0 011.5 12C1.5 6.201 6.201 1.5 12 1.5S22.5 6.201 22.5 12 17.799 22.5 12 22.5z"/>
  </svg>
);

// ── Botón secundario ──────────────────────────────────────────────────────────
const SecBtn = ({ icon, label, onClick, iconColor = 'text-gray-500', danger = false }) => (
  <button onClick={onClick}
    className={`flex flex-col items-center gap-1 py-2.5 rounded-xl transition border text-center
      ${danger ? 'bg-red-50 hover:bg-red-100 border-red-100' : 'bg-gray-50 hover:bg-gray-100 border-gray-100'}`}>
    <span className={iconColor}>{icon}</span>
    <span className={`text-[10px] font-semibold leading-tight ${danger ? 'text-red-600' : 'text-gray-600'}`}>{label}</span>
  </button>
);

// ── Historial de notas de clase ───────────────────────────────────────────────
const ClassNotesHistory = ({ db, appId, studentId }) => {
  const [classNotesList, setClassNotesList] = useState([]);
  const [loadingNotes, setLoadingNotes] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);

  useEffect(() => {
    if (!db || !appId || !studentId) return;
    let cancelled = false;
    const loadNotes = async () => {
      setLoadingNotes(true);
      try {
        const q = query(
          fsCollection(db, `artifacts/${appId}/scheduledClasses`),
          where('studentId', '==', studentId),
          orderBy('classDate', 'desc'),
          limit(30)
        );
        const snap = await getDocs(q);
        const withNotes = snap.docs
          .map(d => ({ id: d.id, ...d.data() }))
          .filter(c => c.classNotes && c.classNotes.trim());
        if (!cancelled) setClassNotesList(withNotes);
      } catch {} finally { if (!cancelled) setLoadingNotes(false); }
    };
    loadNotes();
    return () => { cancelled = true; };
  }, [db, appId, studentId]);

  if (!classNotesList.length && !loadingNotes) return null;

  const fmt = (dateStr) => {
    try {
      const [y,m,d] = (dateStr || '').split('-');
      return `${d}/${m}/${y}`;
    } catch { return dateStr; }
  };

  return (
    <div className="border border-indigo-100 rounded-xl overflow-hidden">
      <button
        onClick={() => setNotesOpen(v => !v)}
        className="w-full flex items-center justify-between px-3 py-2.5 bg-indigo-50 hover:bg-indigo-100 transition text-left">
        <div className="flex items-center gap-2">
          <svg className="w-4 h-4 text-indigo-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/>
          </svg>
          <span className="text-xs font-bold text-indigo-700 uppercase tracking-wider">
            Notas de clase ({classNotesList.length})
          </span>
        </div>
        <svg className={`w-4 h-4 text-indigo-400 transition-transform ${notesOpen ? 'rotate-180' : ''}`}
          fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7"/>
        </svg>
      </button>
      {notesOpen && (
        <div className="divide-y divide-indigo-50 max-h-56 overflow-y-auto">
          {loadingNotes ? (
            <div className="p-4 text-center text-xs text-gray-400">Cargando...</div>
          ) : classNotesList.map(cls => (
            <div key={cls.id} className="px-3 py-2.5 hover:bg-indigo-50/50 transition">
              <p className="text-[10px] font-bold text-indigo-400 uppercase mb-0.5">
                {fmt(cls.classDate)} · {cls.startTime || cls.classTime || ''}
              </p>
              <p className="text-sm text-gray-700 leading-snug whitespace-pre-wrap">{cls.classNotes}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

const classTypeLabel = (t) => getClassTypeInfo(t).label;

// ── Historial de aumentos de cuota ────────────────────────────────────────────
// Combina tres fuentes de pagos ya cobrados (no hace falta cargar nada a
// mano): abono mensual, abono flexible (tarifa por clase) y clases sueltas
// — cubre individual, grupal y coral, sea cual sea el método que use cada
// alumno. Cada combinación (tipo de clase + forma de pago) se compara contra
// su propio aumento anterior, nunca entre sí, para no mostrar un "aumento"
// falso cuando en realidad el alumno cambió de abono mensual a clases
// sueltas (montos que no son comparables entre sí). Los registros manuales
// siguen disponibles para anotar un aumento antes de que exista el primer
// pago con el monto nuevo.
const PriceIncreaseHistory = ({ db, appId, studentId, defaultClassType, showMessage, defaultOpen = false }) => {
  const [autoEntries, setAutoEntries] = useState([]);
  const [manualEntries, setManualEntries] = useState([]);
  const [debugInfo, setDebugInfo] = useState(null);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(defaultOpen);
  const [showAddForm, setShowAddForm] = useState(false);
  const [newAmount, setNewAmount] = useState('');
  const [newDate, setNewDate] = useState(() => getLocalToday());
  const [newNote, setNewNote] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!db || !appId || !studentId) return;
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      try {
        const [manualSnap, paymentsSnap, classesSnap, receiptsSnap] = await Promise.all([
          getDocs(query(
            fsCollection(db, `artifacts/${appId}/students/${studentId}/priceIncreases`),
            orderBy('date', 'desc')
          )),
          // Sin orderBy: antes ordenaba por createdAt, un campo que los pagos
          // no tienen, y Firestore descarta los documentos sin ese campo — por
          // eso nunca detectaba ningún aumento. Se ordena en el cliente.
          getDocs(query(
            fsCollection(db, `artifacts/${appId}/payments`),
            where('studentId', '==', studentId)
          )),
          // Clases sueltas pagadas una por una (no abono) — reusa el índice
          // existente studentId + classDate.
          getDocs(query(
            fsCollection(db, `artifacts/${appId}/scheduledClasses`),
            where('studentId', '==', studentId),
            orderBy('classDate', 'asc'),
            limit(300)
          )),
          // Comprobantes aprobados con el monto anotado a mano (ver
          // ReceiptsComponents.jsx) — único rastro real para alumnos cuyo
          // pago nunca quedó en payments ni en scheduledClasses.
          getDocs(fsCollection(db, `artifacts/${appId}/students/${studentId}/receipts`)),
        ]);
        if (cancelled) return;

        setManualEntries(manualSnap.docs.map(d => ({ id: d.id, ...d.data() })));

        const dateKey = (p) => p.periodStartDate
          || (p.paidAt?.seconds ? toLocalYYYYMMDD(new Date(p.paidAt.seconds * 1000)) : '')
          || (p.paymentDate?.seconds ? toLocalYYYYMMDD(new Date(p.paymentDate.seconds * 1000)) : '')
          || (p.createdAt?.seconds ? toLocalYYYYMMDD(new Date(p.createdAt.seconds * 1000)) : '');

        const payments = paymentsSnap.docs.map(d => d.data());

        // Precio de la cuota de cada mes: pagado o ya cargado como pendiente
        // (así un aumento aparece apenas se carga el abono nuevo). Se usa la
        // cuota base — sin matrícula ni recargo por mora — para no confundir
        // esos cargos puntuales con un aumento.
        const monthly = payments
          .filter(p => p.paymentMethod === 'monthly_package_payment' && p.paymentMethod !== 'condonado')
          .map(p => {
            const type = p.classType || defaultClassType;
            let base = Number(p.baseAmount || 0);
            if (!base) {
              base = Number(p.amount || 0);
              if (p.surchargeApplied) base = Math.round(base / (Number(p.surchargeRate) > 1 ? Number(p.surchargeRate) : 1.1));
            }
            const slot = p.dayOfWeek != null && p.startTime ? `-${p.duration || 60}` : '';
            return { date: dateKey(p), amount: base, kind: `mensual-${type}${slot}`, label: `${classTypeLabel(type)} · Abono mensual${p.isPaidForPackage ? '' : ' (pendiente)'}` };
          });

        const flex = payments
          .filter(p => p.paymentMethod === 'abono_flexible')
          .map(p => {
            const perClase = p.montoPorClase || (p.clasesTotal ? Math.round((p.amount || 0) / p.clasesTotal) : 0);
            return { date: dateKey(p), amount: Number(perClase || 0), kind: `flex-${defaultClassType}`, label: `${classTypeLabel(defaultClassType)} · Abono flexible (por clase)` };
          });

        // No restringimos a scheduleType === 'single': muchos alumnos (como
        // los de abono mensual recurrente sin un doc en payments — se cobran
        // clase a clase marcando isPaid directo en scheduledClasses) sólo
        // tienen el precio ahí. Cada clase paga cuenta como un punto de
        // precio, agrupado por tipo de agenda + tipo de clase para no
        // comparar peras con manzanas.
        const loose = classesSnap.docs
          .map(d => d.data())
          .filter(c => c.isPaid)
          .map(c => {
            const type = c.studentType || c.classType || defaultClassType;
            const scheduleLabel = c.scheduleType === 'single' ? 'Clase suelta' : 'Clase (recurrente)';
            return { date: c.classDate, amount: Number(c.paidAmount ?? c.price ?? 0), kind: `clase-${c.scheduleType || 'na'}-${type}`, label: `${classTypeLabel(type)} · ${scheduleLabel}` };
          });

        // Comprobantes aprobados con monto anotado — un único timeline (no
        // sabemos a qué tipo de clase corresponde cada uno), fecha = cuando
        // se subió el comprobante.
        const receipts = receiptsSnap.docs
          .map(d => d.data())
          .filter(r => String(r.status || '').toLowerCase() === 'approved' && Number(r.amount || 0) > 0)
          .map(r => ({
            date: r.createdAt?.seconds ? toLocalYYYYMMDD(new Date(r.createdAt.seconds * 1000)) : '',
            amount: Number(r.amount),
            kind: 'comprobante',
            label: 'Comprobante',
          }));

        const all = [...monthly, ...flex, ...loose, ...receipts]
          .filter(p => p.date && p.amount > 0)
          .sort((a, b) => a.date.localeCompare(b.date));

        // Un punto nuevo en la línea de tiempo cada vez que el monto cambia
        // respecto al pago anterior DEL MISMO tipo — cada combinación se
        // compara solo contra sí misma.
        const lastByKind = {};
        const detected = [];
        all.forEach(p => {
          const prevAmount = lastByKind[p.kind];
          if (p.amount !== prevAmount) {
            const pct = (prevAmount != null && prevAmount > 0) ? ((p.amount - prevAmount) / prevAmount) * 100 : null;
            detected.push({ id: `auto-${p.kind}-${p.date}-${p.amount}`, date: p.date, amount: p.amount, auto: true, label: p.label, pct });
            lastByKind[p.kind] = p.amount;
          }
        });
        setAutoEntries(detected);
        setDebugInfo({
          payments: payments.length,
          monthlyPaid: payments.filter(p => p.paymentMethod === 'monthly_package_payment' && p.isPaidForPackage).length,
          monthlyUnpaid: payments.filter(p => p.paymentMethod === 'monthly_package_payment' && !p.isPaidForPackage).length,
          flex: payments.filter(p => p.paymentMethod === 'abono_flexible').length,
          otherMethods: [...new Set(payments.map(p => p.paymentMethod).filter(m => m && m !== 'monthly_package_payment' && m !== 'abono_flexible'))],
          classes: classesSnap.docs.length,
          classesSinglePaid: classesSnap.docs.filter(d => d.data().scheduleType === 'single' && d.data().isPaid).length,
          classesPaidTotal: classesSnap.docs.filter(d => d.data().isPaid).length,
          classesPaidWithPrice: classesSnap.docs.filter(d => d.data().isPaid && Number(d.data().paidAmount ?? d.data().price ?? 0) > 0).length,
          distinctPrices: [...new Set(classesSnap.docs.filter(d => d.data().isPaid).map(d => Number(d.data().paidAmount ?? d.data().price ?? 0)))].slice(0, 8),
          scheduleTypes: [...new Set(classesSnap.docs.map(d => d.data().scheduleType).filter(Boolean))],
          receipts: receiptsSnap.docs.length,
          receiptsApproved: receiptsSnap.docs.filter(d => String(d.data().status || '').toLowerCase() === 'approved').length,
          receiptsWithAmount: receiptsSnap.docs.filter(d => Number(d.data().amount || 0) > 0).length,
          autoEntriesFound: detected.length,
        });
      } catch (e) {
        console.error('Error cargando historial de aumentos:', e);
        setDebugInfo({ error: e.message });
      } finally { if (!cancelled) setLoading(false); }
    };
    load();
    return () => { cancelled = true; };
  }, [db, appId, studentId, defaultClassType]);

  const addEntry = async () => {
    const amount = parseMoneyAr(newAmount);
    if (!newDate || isNaN(amount) || amount <= 0) { showMessage?.('Ingresá fecha y monto válidos.', 'error'); return; }
    setSaving(true);
    try {
      const note = newNote.trim() || null;
      const ref = await addDoc(fsCollection(db, `artifacts/${appId}/students/${studentId}/priceIncreases`), {
        date: newDate, amount, note, createdAt: serverTimestamp(),
      });
      setManualEntries(prev => [...prev, { id: ref.id, date: newDate, amount, note }]
        .sort((a, b) => b.date.localeCompare(a.date)));
      setNewAmount(''); setNewNote(''); setShowAddForm(false);
      showMessage?.('Aumento registrado.', 'success');
    } catch (e) { showMessage?.('Error: ' + e.message, 'error'); }
    finally { setSaving(false); }
  };

  const removeEntry = async (id) => {
    if (!await appConfirm('¿Borrar este registro de aumento?')) return;
    try {
      await deleteDoc(doc(db, `artifacts/${appId}/students/${studentId}/priceIncreases`, id));
      setManualEntries(prev => prev.filter(e => e.id !== id));
    } catch (e) { showMessage?.('Error: ' + e.message, 'error'); }
  };

  const fmt = (dateStr) => {
    try { const [y, m, d] = (dateStr || '').split('-'); return `${d}/${m}/${y}`; } catch { return dateStr; }
  };

  // Mezcla ambas fuentes y ordena de más reciente a más viejo; el % de cada
  // una se calcula contra la que la precede cronológicamente (la siguiente
  // en esta lista, ya que está en orden descendente).
  const entries = [...autoEntries, ...manualEntries].sort((a, b) => b.date.localeCompare(a.date));

  return (
    <div className="border border-emerald-100 rounded-xl overflow-hidden">
      <button
        onClick={() => setOpen(v => !v)}
        className="w-full flex items-center justify-between px-3 py-2.5 bg-emerald-50 hover:bg-emerald-100 transition text-left">
        <div className="flex items-center gap-2">
          <svg className="w-4 h-4 text-emerald-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7h8m0 0v8m0-8L9 15l-4-4-6 6"/>
          </svg>
          <span className="text-xs font-bold text-emerald-700 uppercase tracking-wider">
            Historial de aumentos{entries.length > 0 ? ` (${entries.length})` : ''}
          </span>
        </div>
        <svg className={`w-4 h-4 text-emerald-400 transition-transform ${open ? 'rotate-180' : ''}`}
          fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7"/>
        </svg>
      </button>
      {open && (
        <div className="divide-y divide-emerald-50">
          {loading ? (
            <div className="p-4 text-center text-xs text-gray-400">Cargando...</div>
          ) : entries.length === 0 ? (
            <div className="p-4 text-center text-xs text-gray-400 space-y-2">
              <p>
                Todavía no hay pagos registrados para detectar aumentos.
                Si este alumno paga por comprobante, abrí "Comprobantes" y
                anotá el monto que ves en cada uno — eso alimenta este
                historial automáticamente. También podés anotar un aumento acá abajo a mano.
              </p>
              {debugInfo && (
                <p className="text-left bg-gray-50 border border-gray-100 rounded-lg p-2 text-[10px] text-gray-400 font-mono whitespace-pre-wrap">
                  {debugInfo.error
                    ? `Error: ${debugInfo.error}`
                    : `pagos: ${debugInfo.payments} (mensual pagado: ${debugInfo.monthlyPaid}, mensual sin pagar: ${debugInfo.monthlyUnpaid}, flex: ${debugInfo.flex}, otros métodos: ${debugInfo.otherMethods.join(', ') || 'ninguno'})\nclases: ${debugInfo.classes} (pagadas: ${debugInfo.classesPaidTotal}, con precio>0: ${debugInfo.classesPaidWithPrice}, tipos: ${debugInfo.scheduleTypes.join(', ') || 'ninguno'})\nprecios distintos encontrados: ${debugInfo.distinctPrices.join(', ') || 'ninguno'}\ncomprobantes: ${debugInfo.receipts} (aprobados: ${debugInfo.receiptsApproved}, con monto anotado: ${debugInfo.receiptsWithAmount})\npuntos detectados: ${debugInfo.autoEntriesFound}`}
                </p>
              )}
            </div>
          ) : entries.map((entry, i) => {
            const pct = entry.auto ? entry.pct : (() => {
              const prev = entries[i + 1];
              return prev && prev.amount ? ((entry.amount - prev.amount) / prev.amount) * 100 : null;
            })();
            return (
              <div key={entry.id} className="px-3 py-2.5 flex items-center justify-between gap-2 group">
                <div className="min-w-0">
                  <p className="text-[10px] font-bold text-emerald-500 uppercase">
                    {fmt(entry.date)}
                  </p>
                  <p className="text-sm font-bold text-gray-800">{formatMoneyAr(entry.amount)}</p>
                  {entry.auto && entry.label && <p className="text-[11px] text-gray-400">{entry.label}</p>}
                  {entry.note && <p className="text-xs text-gray-400 truncate">{entry.note}</p>}
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  {pct !== null && (
                    <span className={`text-[11px] font-bold px-1.5 py-0.5 rounded whitespace-nowrap ${pct > 0 ? 'text-rose-600 bg-rose-50' : pct < 0 ? 'text-emerald-600 bg-emerald-50' : 'text-gray-400 bg-gray-50'}`}>
                      {pct > 0 ? '↑' : pct < 0 ? '↓' : '—'} {Math.abs(pct).toFixed(1)}%
                    </span>
                  )}
                  {!entry.auto && (
                    <button onClick={() => removeEntry(entry.id)}
                      className="opacity-0 group-hover:opacity-100 text-red-300 hover:text-red-500 transition-opacity p-0.5">
                      <IconTrash />
                    </button>
                  )}
                </div>
              </div>
            );
          })}

          {showAddForm ? (
            <div className="p-3 space-y-2 bg-emerald-50/40">
              <div className="grid grid-cols-2 gap-2">
                <input type="date" value={newDate} onChange={e => setNewDate(e.target.value)}
                  className="px-2 py-1.5 border border-gray-200 rounded-lg text-xs" />
                <MoneyInput value={newAmount} onValueChange={setNewAmount} placeholder="Monto nuevo"
                  className="px-2 py-1.5 border border-gray-200 rounded-lg text-xs" autoFocus />
              </div>
              <input type="text" value={newNote} onChange={e => setNewNote(e.target.value)}
                placeholder="Nota (opcional)"
                className="w-full px-2 py-1.5 border border-gray-200 rounded-lg text-xs" />
              <div className="flex gap-2">
                <button onClick={() => setShowAddForm(false)}
                  className="flex-1 py-1.5 text-xs font-semibold bg-gray-100 text-gray-600 rounded-lg hover:bg-gray-200 transition">
                  Cancelar
                </button>
                <button onClick={addEntry} disabled={saving}
                  className="flex-1 py-1.5 text-xs font-bold bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 disabled:opacity-50 transition">
                  {saving ? 'Guardando...' : 'Guardar'}
                </button>
              </div>
            </div>
          ) : (
            <button onClick={() => setShowAddForm(true)}
              className="w-full py-2 text-xs font-bold text-emerald-700 hover:bg-emerald-50 transition">
              + Agregar aumento
            </button>
          )}
        </div>
      )}
    </div>
  );
};

export const StudentDetailsModal = ({
  onClose, studentData, db, userId, appId, showMessage,
  onDeleteStudentRequest, onGenerateCertificate, initialEditMode = false,
  onOpenScheduleClassModal, onOpenMarkPaymentModal, onOpenRenewSubscriptionModal,
  onOpenRescheduleClassModal, onArchiveStudentRequest,
}) => {
  const [localStudent,      setLocalStudent]      = useState(studentData);
  const [isEditing,         setIsEditing]         = useState(initialEditMode);
  const [saving,            setSaving]            = useState(false);
  const [showWaMenu,        setShowWaMenu]        = useState(false);
  const [showRepertoire,    setShowRepertoire]    = useState(false);
  const [showReceipts,      setShowReceipts]      = useState(false);
  const [showDeleteDebt,    setShowDeleteDebt]    = useState(false);
  const [deletingDebt,      setDeletingDebt]      = useState(false);
  const [pinBusy,           setPinBusy]           = useState(false);
  const [fichaTab,          setFichaTab]          = useState('pagos');
  const [allStudentPayments, setAllStudentPayments] = useState([]);
  const [monthClasses,      setMonthClasses]      = useState([]);
  const [showDangerZone,    setShowDangerZone]    = useState(false);
  // PIN del portal: se guarda en studentPins/{id} (privado), no en el doc
  // público del alumno. Mientras dure la migración, cae al campo viejo.
  const [portalPin,         setPortalPin]         = useState(null);
  useEffect(() => {
    const sid = localStudent?.id;
    if (!sid) return;
    let cancelled = false;
    getDoc(doc(db, `artifacts/${appId}/studentPins`, sid))
      .then(snap => { if (!cancelled) setPortalPin((snap.exists() && snap.data().pin) || localStudent.pin || null); })
      .catch(() => { if (!cancelled) setPortalPin(localStudent.pin || null); });
    return () => { cancelled = true; };
  }, [db, appId, localStudent?.id]);

  // Data fetched
  const [nextClass,      setNextClass]      = useState(null);
  const [recentClasses,  setRecentClasses]  = useState([]);
  const [recentPayments, setRecentPayments] = useState([]);
  const [flexCredits,    setFlexCredits]    = useState([]);
  const [adjustingFlexId, setAdjustingFlexId] = useState(null);
  const [registeringFlexPaymentId, setRegisteringFlexPaymentId] = useState(null);

  // Suma o resta una clase del total de un Abono Flexible (para corregirlo sobre la marcha,
  // ya que al crearlo no siempre se sabe cuántas clases va a haber realmente en el mes)
  const adjustFlexTotal = async (fc, delta) => {
    if (adjustingFlexId) return;
    const newTotal = (fc.clasesTotal || 0) + delta;
    if (newTotal < (fc.clasesUsadas || 0) || newTotal < 1) return;
    setAdjustingFlexId(fc.id);
    try {
      await updateDoc(doc(db, `artifacts/${appId}/payments`, fc.id), { clasesTotal: increment(delta) });
      setFlexCredits(prev => prev.map(c => c.id === fc.id ? { ...c, clasesTotal: newTotal } : c));
      showMessage(delta > 0 ? '+1 clase agregada al abono.' : 'Se quitó 1 clase del abono.', 'success');
    } catch (e) { showMessage('Error: ' + e.message, 'error'); }
    finally { setAdjustingFlexId(null); }
  };

  // Registra el cobro de 1 clase de un Abono Flexible "por clase" (pago incremental).
  // Cuando se cobran todas las clases del abono, queda marcado como pagado en su totalidad.
  const registerFlexClassPayment = async (fc) => {
    if (registeringFlexPaymentId) return;
    const total = fc.clasesTotal || 0;
    const paidSoFar = fc.clasesPagadas || 0;
    if (paidSoFar >= total) return;
    setRegisteringFlexPaymentId(fc.id);
    try {
      const newPaid = paidSoFar + 1;
      const updates = { clasesPagadas: increment(1) };
      if (newPaid >= total) { updates.isPaidForPackage = true; updates.paidAt = new Date(); updates.paymentDate = new Date(); }
      await updateDoc(doc(db, `artifacts/${appId}/payments`, fc.id), updates);
      setFlexCredits(prev => prev.map(c => c.id === fc.id
        ? { ...c, clasesPagadas: newPaid, ...(newPaid >= total ? { isPaidForPackage: true } : {}) }
        : c));
      showMessage(newPaid >= total
        ? `💰 Cobro registrado: abono completamente pagado (${newPaid}/${total} clases).`
        : `💰 Cobro registrado: ${newPaid}/${total} clases pagadas.`, 'success');
    } catch (e) { showMessage('Error: ' + e.message, 'error'); }
    finally { setRegisteringFlexPaymentId(null); }
  };

  // Edit form
  const [editedName,    setEditedName]    = useState(studentData?.name || '');
  const [editedDni,     setEditedDni]     = useState(studentData?.dni || '');
  const [editedWa,      setEditedWa]      = useState(studentData?.whatsapp || '');
  const [editedEmail,   setEditedEmail]   = useState(studentData?.email || '');
  const [editedBirth,   setEditedBirth]   = useState(studentData?.birthDate || '');
  const [editedVocal,   setEditedVocal]   = useState(studentData?.vocal || 'Sin definir');
  const [editedLevel,   setEditedLevel]   = useState(studentData?.level || 'Principiante');
  const [editedNotes,   setEditedNotes]   = useState(studentData?.notes || '');
  const [editedReceipt, setEditedReceipt] = useState(studentData?.manualReceiptEnabled || false);

  useEffect(() => {
    if (studentData) {
      setLocalStudent(studentData);
      setEditedName(studentData.name || '');
      setEditedDni(studentData.dni || '');
      setEditedWa(studentData.whatsapp || '');
      setEditedEmail(studentData.email || '');
      setEditedBirth(studentData.birthDate || '');
      setEditedVocal(studentData.vocal || 'Sin definir');
      setEditedLevel(studentData.level || 'Principiante');
      setEditedNotes(studentData.notes || '');
      setEditedReceipt(studentData.manualReceiptEnabled || false);
    }
  }, [studentData]);

  // Fetch data from Firestore
  useEffect(() => {
    if (!db || !appId || !localStudent?.id) return;
    const sid = localStudent.id;
    const today = getLocalToday();

    // Próxima clase — necesita el índice compuesto scheduledClasses(studentId, classDate, startTime)
    getDocs(query(
      fsCollection(db, `artifacts/${appId}/scheduledClasses`),
      where('studentId', '==', sid), where('classDate', '>=', today),
      orderBy('classDate'), orderBy('startTime'), limit(1)
    )).then(s => { if (!s.empty) setNextClass(s.docs[0].data()); }).catch(e => {
      console.error('Error cargando próxima clase:', e);
      showMessage?.('No se pudo cargar la próxima clase de este alumno.', 'error');
    });

    // Últimas 8 clases (asistencias dots)
    // Clases del alumno (sólo filtro por studentId: no necesita índice
    // compuesto) — se ordenan acá. Antes se pedían ordenadas en descendente
    // y faltaba el índice: la asistencia nunca se mostraba.
    getDocs(query(
      fsCollection(db, `artifacts/${appId}/scheduledClasses`),
      where('studentId', '==', sid)
    )).then(s => {
      const all = s.docs.map(d => d.data()).filter(c => c.classDate && c.status !== 'cancelled')
        .sort((a, b) => a.classDate.localeCompare(b.classDate) || String(a.startTime).localeCompare(String(b.startTime)));
      setRecentClasses(all.filter(c => c.classDate < today).slice(-8));
      const ym = today.slice(0, 7);
      setMonthClasses(all.filter(c => c.classDate.slice(0, 7) === ym));
    }).catch(e => console.error('Error cargando últimas clases:', e));

    // Últimos 3 pagos. Antes ordenaba por createdAt, un campo que los pagos no
    // tienen (y pedía un índice descendente inexistente): fallaba siempre.
    // Se traen los pagos del alumno y se ordenan acá por período / fecha.
    const payKey = (p) => {
      const ts = (v) => v?.toDate ? v.toDate().getTime() : (typeof v?.seconds === 'number' ? v.seconds * 1000 : 0);
      return String(p.periodStartDate || '') + '|' + String(ts(p.paidAt) || ts(p.recordedAt) || ts(p.paymentDate)).padStart(15, '0');
    };
    getDocs(query(
      fsCollection(db, `artifacts/${appId}/payments`),
      where('studentId', '==', sid)
    )).then(s => {
      const all = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => payKey(b).localeCompare(payKey(a)));
      setAllStudentPayments(all);
      setRecentPayments(all.slice(0, 3));
    }).catch(e => {
      console.error('Error cargando últimos pagos:', e);
      showMessage?.('No se pudieron cargar los últimos pagos de este alumno.', 'error');
    });

    // Abonos flexibles activos (incluye los "por clase" que todavía están pendientes de cobro)
    getDocs(query(
      fsCollection(db, `artifacts/${appId}/payments`),
      where('studentId', '==', sid),
      where('paymentMethod', '==', 'abono_flexible')
    )).then(s => {
      setFlexCredits(s.docs.map(d => ({ id: d.id, ...d.data() }))
        .filter(c => (c.clasesTotal || 0) > (c.clasesUsadas || 0) || c.isPaidForPackage === false));
    }).catch(e => console.error('Error cargando abonos flexibles:', e));
  }, [localStudent?.id, db, appId]);

  if (!localStudent) return null;

  const firstName = (localStudent.name || '').split(' ')[0];
  const debt = (localStudent.aplicaRecargo ? localStudent.pendingBalanceWithSurcharge : localStudent.pendingBalance) || 0;
  // Lo cargado para meses que todavía no empezaron (ej. el abono de
  // diciembre cargado a fin de noviembre) no es deuda: se muestra aparte.
  const thisYM = getLocalToday().slice(0, 7);
  const upcomingItems = allStudentPayments.filter(p => p.isPaidForPackage === false && p.periodStartDate && String(p.periodStartDate).slice(0, 7) > thisYM);
  const upcomingAmount = upcomingItems.reduce((n, p) => n + (Number(p.amount) || 0), 0);
  const upcomingMonth = upcomingItems[0] ? new Date(upcomingItems[0].periodStartDate + 'T12:00:00').toLocaleDateString('es-AR', { month: 'long' }) : '';
  // pendingBalance ya viene sin lo de meses próximos (ver MainApp).
  const debtNow = debt;
  const hasDebt = debtNow > 0;
  const waNumberRaw = localStudent.whatsapp || localStudent.contactInfo || '';
  const hasWa = isValidArgWhatsappNumber(waNumberRaw);

  const openWa = (msg) => {
    const link = buildWhatsappLink(waNumberRaw, msg);
    if (!link) { showMessage('No hay número de WhatsApp guardado. Editá el perfil.', 'error'); return; }
    window.open(link, '_blank');
    setShowWaMenu(false);
  };

  const month = new Date().toLocaleDateString('es-AR', { month: 'long' });
  const waMsgs = [
    hasDebt && {
      label: '💰 Recordatorio de pago',
      color: 'text-red-700',
      bg: 'hover:bg-red-50',
      msg: `Hola ${firstName}, te recuerdo que tenés ${formatMoneyAr(debtNow)} pendiente del mes de ${month}. Cualquier consulta escribime. ¡Saludos, Sandra! 🎵`,
    },
    {
      label: '📅 Recordar clase',
      color: 'text-blue-700',
      bg: 'hover:bg-blue-50',
      msg: `Hola ${firstName}, te recuerdo tu clase de mañana. ¡Hasta pronto! 🎵`,
    },
    {
      label: '👋 Saludo general',
      color: 'text-green-700',
      bg: 'hover:bg-green-50',
      msg: `Hola ${firstName}, ¿cómo estás? Te escribo desde el Estudio Sandra Paloschi 🎵`,
    },
  ].filter(Boolean);

  const handleAction = (action, shouldClose = true) => {
    if (action) action(localStudent);
    if (shouldClose) onClose();
  };

  const handleDeleteDebt = async () => {
    if (!db || !appId || !localStudent?.id) return;
    setDeletingDebt(true);
    try {
      const sid = localStudent.id;
      // Eliminar abonos mensuales pendientes
      const packSnap = await getDocs(query(
        fsCollection(db, `artifacts/${appId}/payments`),
        where('studentId', '==', sid),
        where('isPaidForPackage', '==', false),
      ));
      for (const d of packSnap.docs) {
        await deleteDoc(doc(db, `artifacts/${appId}/payments`, d.id));
      }
      // Marcar clases individuales impagás como "sin cobro"
      const clsSnap = await getDocs(query(
        fsCollection(db, `artifacts/${appId}/scheduledClasses`),
        where('studentId', '==', sid),
        where('isPaid', '==', false),
      ));
      for (const d of clsSnap.docs) {
        await deleteDoc(doc(db, `artifacts/${appId}/scheduledClasses`, d.id));
      }
      showMessage('Deuda eliminada correctamente.', 'success');
      setShowDeleteDebt(false);
      onClose();
    } catch (err) {
      showMessage('Error al eliminar deuda: ' + err.message, 'error');
    } finally {
      setDeletingDebt(false);
    }
  };

  const generatePin = async () => {
    if (pinBusy) return;
    setPinBusy(true);
    const newPin = String(Math.floor(1000 + Math.random() * 9000));
    try {
      await setDoc(doc(db, `artifacts/${appId}/studentPins`, localStudent.id), { pin: newPin, updatedAt: serverTimestamp() });
      await updateDoc(doc(db, `artifacts/${appId}/students`, localStudent.id), { pin: deleteField() });
      setPortalPin(newPin);
      showMessage(`PIN generado: ${newPin}. Compartíselo al alumno — desde ahora lo va a necesitar para entrar al portal.`, 'success');
    } catch (err) {
      showMessage('Error al generar el PIN: ' + err.message, 'error');
    } finally { setPinBusy(false); }
  };

  const removePin = async () => {
    if (pinBusy) return;
    if (!await appConfirm('¿Quitar el PIN? El alumno va a poder entrar solo con su DNI de nuevo.')) return;
    setPinBusy(true);
    try {
      await deleteDoc(doc(db, `artifacts/${appId}/studentPins`, localStudent.id));
      await updateDoc(doc(db, `artifacts/${appId}/students`, localStudent.id), { pin: deleteField() });
      setPortalPin(null);
      showMessage('PIN quitado.', 'success');
    } catch (err) {
      showMessage('Error al quitar el PIN: ' + err.message, 'error');
    } finally { setPinBusy(false); }
  };

  const toggleManualReceipt = async (val) => {
    setLocalStudent(p => ({ ...p, manualReceiptEnabled: val }));
    try {
      await updateDoc(doc(db, `artifacts/${appId}/students`, localStudent.id), { manualReceiptEnabled: val });
    } catch {
      setLocalStudent(p => ({ ...p, manualReceiptEnabled: !val }));
    }
  };

  const handleSave = async () => {
    if (!editedName.trim() || !editedDni.trim()) {
      showMessage('Nombre y DNI son obligatorios.', 'error'); return;
    }
    setSaving(true);
    try {
      const updates = {
        name: editedName.trim(), dni: editedDni.trim(),
        whatsapp: editedWa.trim(), email: editedEmail.trim(),
        birthDate: editedBirth || null, vocal: editedVocal,
        level: editedLevel, notes: editedNotes.trim(),
        manualReceiptEnabled: editedReceipt,
        contactInfo: [editedWa, editedEmail].filter(Boolean).join(' / ') || localStudent.contactInfo || '-',
      };
      await updateDoc(doc(db, `artifacts/${appId}/students`, localStudent.id), updates);
      setLocalStudent(p => ({ ...p, ...updates }));
      showMessage('Perfil actualizado.', 'success');
      setIsEditing(false);
    } catch (err) {
      showMessage('Error: ' + err.message, 'error');
    } finally { setSaving(false); }
  };

  // ── MODO EDICIÓN ────────────────────────────────────────────────────────────
  if (isEditing) return (
    <>
      <div className="bg-white rounded-xl overflow-hidden">
        <div className="bg-gradient-to-r from-rose-600 to-rose-500 px-5 py-4 flex items-center gap-3">
          <div className="p-2 bg-white/20 rounded-xl"><IconEdit /></div>
          <div>
            <h3 className="text-white font-bold">Editar Perfil</h3>
            <p className="text-rose-200 text-xs">Modificá los datos de {firstName}</p>
          </div>
        </div>
        <div className="p-5 space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2">
              <label className={labelCls}>Nombre completo *</label>
              <input type="text" value={editedName} onChange={e => setEditedName(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>DNI *</label>
              <input type="text" value={editedDni} onChange={e => setEditedDni(e.target.value)} className={inputCls} inputMode="numeric" />
            </div>
            <div>
              <label className={labelCls}>📅 Nacimiento</label>
              <input type="date" value={editedBirth} onChange={e => setEditedBirth(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>📱 WhatsApp</label>
              <input type="tel" value={editedWa} onChange={e => setEditedWa(e.target.value)} className={inputCls} placeholder="11 2345-6789" />
            </div>
            <div>
              <label className={labelCls}>📧 Email</label>
              <input type="email" value={editedEmail} onChange={e => setEditedEmail(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Clasificación vocal</label>
              <select value={editedVocal} onChange={e => setEditedVocal(e.target.value)} className={inputCls}>
                {VOCAL_TYPES.map(v => <option key={v}>{v}</option>)}
              </select>
            </div>
            <div>
              <label className={labelCls}>Nivel</label>
              <select value={editedLevel} onChange={e => setEditedLevel(e.target.value)} className={inputCls}>
                {['Principiante','Intermedio','Avanzado'].map(l => <option key={l}>{l}</option>)}
              </select>
            </div>
            <div className="col-span-2">
              <label className={labelCls}>Notas</label>
              <textarea value={editedNotes} onChange={e => setEditedNotes(e.target.value)} rows={3}
                className={inputCls + ' resize-none'} placeholder="Observaciones..." />
            </div>
            <div className="col-span-2 flex items-center gap-2 p-3 bg-gray-50 rounded-xl border border-gray-100">
              <input type="checkbox" id="rcpt" checked={editedReceipt} onChange={e => setEditedReceipt(e.target.checked)}
                className="h-4 w-4 text-rose-600 rounded" />
              <label htmlFor="rcpt" className="text-xs text-gray-600 cursor-pointer">Habilitar carga de comprobantes</label>
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <button onClick={() => setIsEditing(false)} className="px-4 py-2 rounded-xl bg-gray-100 text-gray-700 text-sm font-semibold hover:bg-gray-200 transition">Cancelar</button>
            <button onClick={handleSave} disabled={saving} className="px-5 py-2 rounded-xl bg-rose-600 text-white text-sm font-bold hover:bg-rose-700 disabled:opacity-50 transition">
              {saving ? 'Guardando...' : 'Guardar'}
            </button>
          </div>
        </div>
      </div>
      <RepertoireModal isOpen={false} onClose={() => {}} db={db} appId={appId} studentId={localStudent.id} showMessage={showMessage} />
    </>
  );

  // ── MODO VISUALIZACIÓN ──────────────────────────────────────────────────────
  // ── Ficha rediseñada: resumen arriba, 3 acciones principales, pestañas, y
  // lo que borra/archiva agrupado al final (cerrado por defecto). Mismas
  // funciones que antes; sólo cambia el orden y la presentación.
  const lastPay = recentPayments[0] || null;
  const lastPayDate = (() => {
    const v = lastPay && (lastPay.paidAt || lastPay.paymentDate);
    const ms = v?.toDate ? v.toDate().getTime() : (typeof v?.seconds === 'number' ? v.seconds * 1000 : null);
    return ms ? new Date(ms).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit' }) : null;
  })();
  const nextDayShort = nextClass ? new Date(nextClass.classDate + 'T12:00:00').toLocaleDateString('es-AR', { weekday: 'short' }) : '';
  const tabBtn = (id, label, count) => (
    <button key={id} type="button" onClick={() => setFichaTab(id)}
      className={`flex-1 py-2.5 text-xs font-bold transition border-b-2 ${fichaTab === id ? 'border-rose-600 text-rose-700' : 'border-transparent text-gray-400 hover:text-gray-600'}`}>
      {label}{count ? <span className="ml-1 text-[10px] font-black text-amber-600">({count})</span> : null}
    </button>
  );
  const pendingFlex = flexCredits.filter(fc => !fc.isPaidForPackage).length;

  return (
    <>
      <div className="bg-white rounded-xl overflow-hidden md:grid md:grid-cols-2">
        {/* COLUMNA IZQUIERDA (en el celu, todo va en una sola columna) */}
        <div className="md:border-r md:border-gray-100">

        {/* HEADER: foto + nombre + estado */}
        <div className={`px-4 sm:px-5 pt-4 sm:pt-5 pb-4 ${hasDebt ? 'bg-rose-50' : 'bg-emerald-50'}`}>
          <div className="flex items-center gap-3 sm:gap-4">
            <div className="flex-shrink-0">
              <ProfilePictureUploader db={db} appId={appId} student={localStudent} setStudent={setLocalStudent} />
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1.5">
                <h2 className="font-black text-gray-900 text-lg leading-tight truncate">{localStudent.name}</h2>
                <button onClick={() => setIsEditing(true)} className="p-1 rounded-full hover:bg-black/10 text-gray-400 flex-shrink-0" title="Editar perfil">
                  <IconEdit />
                </button>
              </div>
              <p className="text-xs text-gray-500 mt-0.5 truncate">
                {[
                  localStudent.level,
                  localStudent.vocal !== 'Sin definir' && localStudent.vocal,
                  nextClass && `${mapClassTypeToSpanish(nextClass.studentType || nextClass.classType)} · ${nextDayShort} ${nextClass.startTime}`,
                ].filter(Boolean).join(' · ')}
              </p>
              <div className="mt-1.5">
                <div className="flex flex-wrap gap-1.5">
                  {hasDebt ? (
                    <span className="inline-flex items-center text-xs font-bold text-rose-700 bg-rose-100 px-2.5 py-1 rounded-full">Debe {formatMoneyAr(debtNow)}</span>
                  ) : (
                    <span className="inline-flex items-center text-xs font-bold text-emerald-700 bg-emerald-100 px-2.5 py-1 rounded-full">Al día</span>
                  )}
                  {upcomingAmount > 0 && (
                    <span className="inline-flex items-center text-xs font-bold text-amber-700 bg-amber-100 px-2.5 py-1 rounded-full capitalize">{upcomingMonth}: {formatMoneyAr(upcomingAmount)} a pagar</span>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* WhatsApp */}
          <div className="mt-3 relative" onMouseLeave={() => setShowWaMenu(false)}>
            {hasWa ? (
              <>
                <button onClick={() => setShowWaMenu(p => !p)}
                  className="flex items-center gap-2 px-3 py-2 bg-green-600 hover:bg-green-700 text-white rounded-xl text-xs font-bold transition shadow-sm">
                  <WaIcon /> WhatsApp
                  <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M19 9l-7 7-7-7"/>
                  </svg>
                </button>
                {showWaMenu && (
                  <div className="absolute top-10 left-0 z-50 bg-white border border-gray-200 rounded-xl shadow-2xl min-w-[240px] overflow-hidden">
                    {waMsgs.map(m => (
                      <button key={m.label} onClick={() => openWa(m.msg)}
                        className={`w-full text-left px-4 py-3 text-sm border-b border-gray-100 last:border-0 transition ${m.bg}`}>
                        <p className={`font-bold ${m.color}`}>{m.label}</p>
                        <p className="text-[11px] text-gray-400 mt-0.5 line-clamp-1">{m.msg}</p>
                      </button>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <button onClick={() => setIsEditing(true)} className="text-xs text-gray-400 underline italic hover:text-gray-600 transition">
                + Agregar WhatsApp al perfil
              </button>
            )}
          </div>
        </div>

        <div className="px-5 py-4 space-y-4">

          {/* RESUMEN */}
          <div className="grid grid-cols-3 gap-2">
            <div className="bg-gray-50 rounded-xl px-2.5 py-2 min-w-0">
              <p className="text-[10px] text-gray-400 font-semibold">Próxima clase</p>
              <p className="text-xs font-bold text-gray-800 mt-0.5 truncate">
                {nextClass ? `${nextDayShort} ${formatDateToDDMMYYYY(new Date(nextClass.classDate + 'T12:00:00')).slice(0, 5)} · ${nextClass.startTime}` : '—'}
              </p>
            </div>
            <div className="bg-gray-50 rounded-xl px-2.5 py-2 min-w-0">
              <p className="text-[10px] text-gray-400 font-semibold">Último pago</p>
              <p className="text-xs font-bold text-gray-800 mt-0.5 truncate">
                {lastPay ? `${lastPayDate ? lastPayDate + ' · ' : ''}${formatMoneyAr(lastPay.amount || lastPay.monto || lastPay.total || 0)}` : '—'}
              </p>
            </div>
            <div className="bg-gray-50 rounded-xl px-2.5 py-2 min-w-0">
              <p className="text-[10px] text-gray-400 font-semibold capitalize">
                Asistencia {new Date().toLocaleDateString('es-AR', { month: 'long' })}
              </p>
              {monthClasses.length > 0 ? (
                <>
                  <div className="flex items-center gap-0.5 mt-1 flex-wrap">
                    {monthClasses.map((cls, i) => (
                      <span key={i} title={`${cls.classDate} ${cls.startTime}`}
                        className={`w-2.5 h-2.5 rounded-full ${isPresent(cls.attendanceStatus) ? 'bg-green-500' : isAbsent(cls.attendanceStatus) ? 'bg-red-400' : cls.classDate > getLocalToday() ? 'bg-white border border-gray-300' : 'bg-gray-300'}`} />
                    ))}
                  </div>
                  <p className="text-[10px] text-gray-500 mt-0.5">
                    {monthClasses.filter(c => isPresent(c.attendanceStatus)).length} de {monthClasses.filter(c => c.classDate <= getLocalToday()).length} presentes
                    {monthClasses.some(c => c.classDate > getLocalToday()) ? ` · faltan ${monthClasses.filter(c => c.classDate > getLocalToday()).length}` : ''}
                  </p>
                </>
              ) : recentClasses.length > 0 ? (
                <div className="flex items-center gap-0.5 mt-1">
                  {recentClasses.map((cls, i) => (
                    <span key={i} title={`${cls.classDate} ${cls.startTime}`}
                      className={`w-2 h-2 rounded-full ${isPresent(cls.attendanceStatus) ? 'bg-green-500' : isAbsent(cls.attendanceStatus) ? 'bg-red-400' : 'bg-gray-200'}`} />
                  ))}
                </div>
              ) : <p className="text-xs font-bold text-gray-800 mt-0.5">—</p>}
            </div>
          </div>

          {/* ACCIONES PRINCIPALES */}
          <div className="grid grid-cols-3 gap-2">
            <button
              onClick={() => handleAction(onOpenMarkPaymentModal)}
              disabled={!(localStudent.hasAnyPendingCharge ?? localStudent.hasAnyUnpaidItems)}
              title={(localStudent.hasAnyPendingCharge ?? localStudent.hasAnyUnpaidItems) ? 'Marcar un pago' : 'No tiene nada pendiente de cobro'}
              className={`flex flex-col items-center justify-center gap-1 py-3 rounded-xl font-bold text-xs transition
                ${(localStudent.hasAnyPendingCharge ?? localStudent.hasAnyUnpaidItems) ? 'bg-rose-600 hover:bg-rose-700 text-white shadow-md shadow-rose-100' : 'bg-gray-100 text-gray-300 cursor-default'}`}>
              <IconCreditCard /> Marcar pago
            </button>
            <button onClick={() => handleAction(onOpenRenewSubscriptionModal, false)}
              className="flex flex-col items-center justify-center gap-1 py-3 rounded-xl font-bold text-xs bg-white border border-gray-200 text-gray-700 hover:bg-gray-50 transition">
              <span className="text-green-600"><IconRefresh /></span> Renovar
            </button>
            <button onClick={() => handleAction(onOpenScheduleClassModal)}
              className="flex flex-col items-center justify-center gap-1 py-3 rounded-xl font-bold text-xs bg-white border border-gray-200 text-gray-700 hover:bg-gray-50 transition">
              <span className="text-blue-600"><IconPlusCircle /></span> Programar
            </button>
          </div>

          {/* ACCIONES SECUNDARIAS */}
          <div className="grid grid-cols-4 gap-1.5">
            <SecBtn icon={<IconCalendar/>} label="Cambiar horario" onClick={() => handleAction(onOpenRescheduleClassModal)} iconColor="text-orange-500" />
            <SecBtn icon={<IconMusic/>}    label="Repertorio"   onClick={() => setShowRepertoire(true)} iconColor="text-purple-600" />
            <SecBtn icon={<IconReceipt/>}  label="Comprobantes" onClick={() => setShowReceipts(true)}  iconColor="text-slate-600" />
            <SecBtn icon={<IconAward/>}    label="Certificado" onClick={() => handleAction(onGenerateCertificate, false)} iconColor="text-indigo-600" />
          </div>

        </div>
        </div>

        {/* COLUMNA DERECHA */}
        <div className="px-5 pb-4 md:pt-4 space-y-4">
          {/* PESTAÑAS */}
          <div>
            <div className="flex border-b border-gray-100">
              {tabBtn('pagos', 'Pagos', pendingFlex)}
              {tabBtn('clases', 'Clases')}
              {tabBtn('datos', 'Datos')}
              {tabBtn('aumentos', 'Aumentos')}
            </div>

            <div className="pt-3 space-y-4 md:h-[52vh] md:overflow-y-auto md:pr-1">
              {fichaTab === 'pagos' && (<>
                {recentPayments.length > 0 ? (
                  <div className="space-y-1.5">
                    {recentPayments.map(p => {
                      let dateLabel = '—';
                      try {
                        if (p.periodStartDate) {
                          dateLabel = new Date(p.periodStartDate + 'T12:00:00').toLocaleDateString('es-AR', { month: 'long', year: 'numeric' });
                        } else if ((p.paidAt || p.paymentDate || p.createdAt)?.seconds) {
                          dateLabel = new Date((p.paidAt || p.paymentDate || p.createdAt).seconds * 1000).toLocaleDateString('es-AR', { day: '2-digit', month: 'short', year: 'numeric' });
                        }
                      } catch {}
                      const paid = p.isPaidForPackage !== false;
                      return (
                        <div key={p.id} className="flex items-center justify-between px-3 py-2 bg-gray-50 rounded-xl border border-gray-100">
                          <div>
                            <p className="font-semibold text-gray-800 text-xs capitalize">{dateLabel}</p>
                            <p className="text-[10px] text-gray-400">{p.paymentMethod === 'monthly_package_payment' ? 'Abono mensual' : p.paymentMethod === 'abono_flexible' ? 'Abono flexible' : 'Clase suelta'}</p>
                          </div>
                          <span className={`font-bold text-sm ${paid ? 'text-emerald-700' : 'text-rose-600'}`}>
                            {paid ? '' : 'Pendiente · '}{formatMoneyAr(p.amount || p.monto || p.total || 0)}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                ) : <p className="text-xs text-gray-400 text-center py-3">Todavía no tiene pagos registrados.</p>}
            {/* ABONOS FLEXIBLES ACTIVOS */}
          {flexCredits.length > 0 && (
            <div>
              <p className={labelCls}>🎫 Abonos Flexibles</p>
              <div className="space-y-2">
                {flexCredits.map(fc => {
                  const rem = (fc.clasesTotal || 0) - (fc.clasesUsadas || 0);
                  const porClasePendiente = fc.cobroPorClase && !fc.isPaidForPackage;
                  const todoJuntoPendiente = !fc.cobroPorClase && !fc.isPaidForPackage;
                  const clasesPagadas = fc.clasesPagadas || 0;
                  const montoPorClase = fc.montoPorClase || (fc.clasesTotal ? Math.round((fc.amount || 0) / fc.clasesTotal) : 0);
                  return (
                    <div key={fc.id} className="bg-violet-50 border border-violet-200 rounded-xl overflow-hidden">
                    <div className="flex items-center gap-3 p-3">
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-bold text-violet-900">
                          {rem > 0
                            ? <>{rem} clase{rem !== 1 ? 's' : ''} restante{rem !== 1 ? 's' : ''} de {fc.clasesTotal}</>
                            : <>✅ Las {fc.clasesTotal} clases ya se dictaron</>}
                        </p>
                        <p className="text-xs text-violet-600">
                          {fc.periodStartDate ? `Mes: ${new Date(fc.periodStartDate + 'T12:00:00').toLocaleDateString('es-AR', { month: 'long', year: 'numeric' })}` : ''} · ${new Intl.NumberFormat('es-AR').format(fc.amount || 0)}
                        </p>
                      </div>
                      {/* Barra de progreso + ajuste de cantidad */}
                      <div className="flex flex-col items-end gap-1 flex-shrink-0">
                        <div className="w-20 h-2 bg-violet-200 rounded-full overflow-hidden">
                          <div className="h-full bg-violet-600 rounded-full transition-all"
                            style={{ width: `${(fc.clasesUsadas || 0) / (fc.clasesTotal || 1) * 100}%` }}/>
                        </div>
                        <p className="text-[9px] text-violet-500">{fc.clasesUsadas || 0}/{fc.clasesTotal} usadas</p>
                        <div className="flex items-center gap-1">
                          <button
                            onClick={() => adjustFlexTotal(fc, -1)}
                            disabled={adjustingFlexId === fc.id || (fc.clasesTotal || 0) <= Math.max(1, fc.clasesUsadas || 0)}
                            title="Quitar una clase de este abono"
                            className="w-5 h-5 rounded bg-violet-100 text-violet-600 hover:bg-violet-200 disabled:opacity-30 font-black text-xs leading-none flex items-center justify-center transition">−</button>
                          <span className="text-[9px] text-violet-400 font-semibold">ajustar</span>
                          <button
                            onClick={() => adjustFlexTotal(fc, 1)}
                            disabled={adjustingFlexId === fc.id}
                            title="Sumar una clase a este abono"
                            className="w-5 h-5 rounded bg-violet-100 text-violet-600 hover:bg-violet-200 disabled:opacity-30 font-black text-xs leading-none flex items-center justify-center transition">+</button>
                        </div>
                      </div>
                      {/* Botón cancelar */}
                      <button
                        onClick={async () => {
                          const piezas = [];
                          if (rem > 0) piezas.push(`las ${rem} clase${rem !== 1 ? 's' : ''} restante${rem !== 1 ? 's' : ''}`);
                          if (!fc.isPaidForPackage) piezas.push(`la deuda pendiente de $${new Intl.NumberFormat('es-AR').format(fc.amount || 0)}`);
                          const detalle = piezas.length ? ` Se eliminará ${piezas.join(' y ')}.` : '';
                          if (!await appConfirm(`¿Anular este abono flexible de ${fc.clasesTotal} clases?${detalle} Esta acción no se puede deshacer.`)) return;
                          try {
                            await deleteDoc(doc(db, `artifacts/${appId}/payments`, fc.id));
                            setFlexCredits(prev => prev.filter(c => c.id !== fc.id));
                            showMessage('Abono flexible anulado.', 'success');
                          } catch (e) { showMessage('Error: ' + e.message, 'error'); }
                        }}
                        className="p-1.5 rounded-lg bg-red-100 text-red-500 hover:bg-red-200 transition flex-shrink-0"
                        title="Anular abono flexible">
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/>
                        </svg>
                      </button>
                    </div>
                    {porClasePendiente && (
                      <div className="flex items-center justify-between gap-2 px-3 py-2 bg-amber-50 border-t border-amber-200">
                        <div className="min-w-0">
                          <p className="text-[11px] font-bold text-amber-800">💸 Cobro por clase: {clasesPagadas}/{fc.clasesTotal} pagadas</p>
                          <p className="text-[10px] text-amber-600">${new Intl.NumberFormat('es-AR').format(montoPorClase)} c/u · queda pendiente ${new Intl.NumberFormat('es-AR').format(Math.max((fc.amount || 0) - clasesPagadas * montoPorClase, 0))}</p>
                        </div>
                        <button
                          onClick={() => registerFlexClassPayment(fc)}
                          disabled={registeringFlexPaymentId === fc.id}
                          className="flex-shrink-0 px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-[11px] font-bold transition disabled:opacity-50 flex items-center gap-1.5">
                          {registeringFlexPaymentId === fc.id
                            ? <div className="w-3 h-3 border-2 border-white border-t-transparent rounded-full animate-spin"/>
                            : '💰'} Registrar cobro de 1 clase
                        </button>
                      </div>
                    )}
                    {todoJuntoPendiente && (
                      <div className="px-3 py-2 bg-amber-50 border-t border-amber-200">
                        <p className="text-[11px] font-bold text-amber-800">⏳ Pendiente de cobro — ${new Intl.NumberFormat('es-AR').format(fc.amount || 0)}</p>
                        <p className="text-[10px] text-amber-600">Cuando te pague el total, marcalo como cobrado con el botón <strong>"Marcar Pago"</strong> de arriba.</p>
                      </div>
                    )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

              </>)}

              {fichaTab === 'clases' && (<>
                {recentClasses.length > 0 ? (
                  <div>
                    <p className={labelCls}>Últimas {recentClasses.length} clases</p>
                    <div className="space-y-1">
                      {[...recentClasses].reverse().map((cls, i) => {
                        const pr = isPresent(cls.attendanceStatus), ab = isAbsent(cls.attendanceStatus);
                        return (
                          <div key={i} className="flex items-center justify-between gap-2 px-3 py-1.5 bg-gray-50 rounded-lg text-xs">
                            <span className="text-gray-700 flex items-center gap-2 min-w-0">
                              {formatDateToDDMMYYYY(new Date(cls.classDate + 'T12:00:00'))} · {cls.startTime}
                              {(() => {
                                const t = cls.studentType || cls.classType;
                                const tone = getClassTypeInfo(t).badge;
                                return t ? <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${tone}`}>{mapClassTypeToSpanish(t)}</span> : null;
                              })()}
                            </span>
                            <span className={`font-bold ${pr ? 'text-green-600' : ab ? 'text-red-500' : 'text-gray-400'}`}>{pr ? 'Presente' : ab ? 'Ausente' : 'Sin marcar'}</span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : <p className="text-xs text-gray-400 text-center py-3">Sin clases anteriores.</p>}
                <ClassNotesHistory db={db} appId={appId} studentId={localStudent.id} />
                <StudentMediaSummary db={db} appId={appId} studentId={localStudent.id} />
                <StudentVideosSummary db={db} appId={appId} studentId={localStudent.id} />
              </>)}

              {fichaTab === 'datos' && (<>
                {localStudent.notes && (
                  <div className="p-3 bg-amber-50 border border-amber-100 rounded-xl">
                    <p className="text-[10px] font-bold text-amber-600 uppercase tracking-wider mb-1">Notas</p>
                    <p className="text-sm text-amber-900 leading-relaxed">{localStudent.notes}</p>
                  </div>
                )}
                <div className="text-xs text-gray-600 space-y-1">
                  <p><span className="text-gray-400">DNI:</span> {localStudent.dni || '—'}</p>
                  <p><span className="text-gray-400">WhatsApp:</span> {waNumberRaw || '—'}</p>
                  {localStudent.email && <p><span className="text-gray-400">Email:</span> {localStudent.email}</p>}
                  {localStudent.birthDate && (
                    <p><span className="text-gray-400">Nacimiento:</span> {new Date(localStudent.birthDate + 'T12:00:00').toLocaleDateString('es-AR')}</p>
                  )}
                </div>
          {/* PIN del portal */}
          <div className="flex items-center justify-between p-3 bg-gray-50 rounded-xl border border-gray-100">
            <div>
              <p className={labelCls}>PIN del portal</p>
              {portalPin ? (
                <p className="text-sm font-black tracking-widest text-gray-800">{portalPin}</p>
              ) : (
                <p className="text-xs text-gray-400">Sin asignar — entra solo con DNI</p>
              )}
            </div>
            {portalPin ? (
              <div className="flex gap-1.5">
                <button onClick={generatePin} disabled={pinBusy}
                  className="px-3 py-1.5 rounded-lg bg-white border border-gray-200 text-gray-600 text-xs font-semibold hover:bg-gray-100 disabled:opacity-50 transition">
                  Regenerar
                </button>
                <button onClick={removePin} disabled={pinBusy}
                  className="px-3 py-1.5 rounded-lg bg-white border border-red-200 text-red-500 text-xs font-semibold hover:bg-red-50 disabled:opacity-50 transition">
                  Quitar
                </button>
              </div>
            ) : (
              <button onClick={generatePin} disabled={pinBusy}
                className="px-3 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-bold hover:bg-rose-700 disabled:opacity-50 transition">
                {pinBusy ? 'Generando...' : 'Generar PIN'}
              </button>
            )}
          </div>

          {/* Toggle comprobantes */}
          <label className="flex items-center gap-2 cursor-pointer p-2 rounded-lg hover:bg-gray-50 transition -mx-1">
            <span className="text-xs text-gray-400 flex-1">Habilitar carga de comprobantes</span>
            <div className="relative flex-shrink-0">
              <input type="checkbox" className="sr-only peer"
                checked={localStudent.manualReceiptEnabled || false}
                onChange={e => toggleManualReceipt(e.target.checked)} />
              <div className="w-9 h-5 bg-gray-200 rounded-full peer peer-checked:bg-rose-600
                after:content-[''] after:absolute after:top-0.5 after:left-0.5
                after:bg-white after:border after:border-gray-300 after:rounded-full
                after:h-4 after:w-4 after:transition-all
                peer-checked:after:translate-x-4 peer-checked:after:border-white" />
            </div>
          </label>

              </>)}

              {fichaTab === 'aumentos' && (
                <PriceIncreaseHistory db={db} appId={appId} studentId={localStudent.id} defaultClassType={localStudent.defaultClassType} showMessage={showMessage} defaultOpen />
              )}
            </div>
          </div>

          {/* ARCHIVAR O BORRAR — cerrado por defecto */}
          <div className="border border-red-100 rounded-xl overflow-hidden">
            <button type="button" onClick={() => setShowDangerZone(v => !v)}
              className="w-full flex items-center justify-between px-3 py-2.5 text-xs font-bold text-red-600 hover:bg-red-50 transition">
              <span>Archivar o borrar</span>
              <span className={`transition-transform ${showDangerZone ? 'rotate-180' : ''}`}>▾</span>
            </button>
            {showDangerZone && (
              <div className="p-2 pt-0 space-y-1.5">
                <div className="grid grid-cols-3 gap-1.5">
                  <SecBtn icon={<IconArchive/>} label="Archivar" onClick={() => handleAction(onArchiveStudentRequest)} iconColor="text-gray-500" />
                  <UnpaidClassDeleteButton db={db} appId={appId} student={localStudent}
                    renderTrigger={({ onClick }) => (
                      <SecBtn icon={<IconTrash/>} label="Elim. clase" onClick={onClick} iconColor="text-red-500" danger />
                    )}
                  />
                  <SecBtn icon={<IconTrash/>} label="Elim. alumno" onClick={() => handleAction(onDeleteStudentRequest)} iconColor="text-red-500" danger />
                </div>
                {hasDebt && (
                  <button onClick={() => setShowDeleteDebt(true)}
                    className="w-full flex items-center justify-center gap-2 py-2 rounded-xl border border-red-200 bg-red-50 hover:bg-red-100 text-red-600 text-xs font-bold transition">
                    <IconTrash /> Eliminar deuda pendiente
                  </button>
                )}
              </div>
            )}
          </div>

        </div>
      </div>

      <RepertoireModal isOpen={showRepertoire} onClose={() => setShowRepertoire(false)}
        db={db} appId={appId} studentId={localStudent.id} showMessage={showMessage} />
      <ReceiptsModal isOpen={showReceipts} onClose={() => setShowReceipts(false)}
        db={db} appId={appId} student={{ ...localStudent, debt: localStudent.pendingBalance || 0 }} />

      {/* Modal confirmar eliminar deuda */}
      {showDeleteDebt && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-4" style={{ background: 'rgba(0,0,0,0.5)' }}>
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm p-6 space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-full bg-red-100 flex items-center justify-center flex-shrink-0">
                <IconTrash />
              </div>
              <div>
                <h3 className="font-bold text-gray-900 text-base">¿Eliminar deuda?</h3>
                <p className="text-xs text-gray-500 mt-0.5">{localStudent.name}</p>
              </div>
            </div>
            <p className="text-sm text-gray-600">
              Esto va a eliminar todos los abonos y clases pendientes de cobro de este alumno. La acción <strong>no se puede deshacer</strong>.
            </p>
            <div className="bg-red-50 border border-red-100 rounded-xl px-4 py-3 text-center">
              <span className="text-2xl font-black text-red-600">{formatMoneyAr(debt)}</span>
              <p className="text-xs text-red-400 mt-0.5">deuda a eliminar</p>
            </div>
            <div className="flex gap-2 pt-1">
              <button
                onClick={() => setShowDeleteDebt(false)}
                disabled={deletingDebt}
                className="flex-1 py-2.5 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-700 text-sm font-semibold transition">
                Cancelar
              </button>
              <button
                onClick={handleDeleteDebt}
                disabled={deletingDebt}
                className="flex-1 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-bold transition disabled:opacity-60">
                {deletingDebt ? 'Eliminando...' : 'Sí, eliminar'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
