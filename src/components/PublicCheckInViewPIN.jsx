import React, { useState, useEffect, useRef } from 'react';

import { collection as fsCollection, doc, getDoc, getDocs, addDoc as fsAddDoc, query, where, orderBy, onSnapshot, serverTimestamp, writeBatch, limit } from 'firebase/firestore';

import { getFunctions, httpsCallable } from 'firebase/functions';

import { signInWithCustomToken, signOut, signInAnonymously } from 'firebase/auth';

import { auth } from '../firebaseConfig.js';

import { Modal, ModalHeader } from './Modal.jsx';

import { MoneyInput } from './MoneyInput.jsx';

import { Toast } from './Toast.jsx';

import { formatMoneyAr, parseMoneyAr } from '../utils/money.js';
import { sumWithSurcharge, withSurcharge } from '../utils/lateSurcharge.js';

import { formatDateToDDMMYYYY } from '../utils/classHelpers.js';

import { useMergedValidatedPayments } from '../hooks/useMergedValidatedPayments.js';

import { useHasPaidThisMonth } from '../hooks/useHasPaidThisMonth.js';


import { PublicPaymentsList, PublicTicketsSection } from './PublicPortalComponents.jsx';

import { GracePeriodNotice, NextMonthInfoBox } from './PublicPortalWidgets.jsx';

import { SocialMediaLinks } from './SocialMediaLinks.jsx';

import { BrandLogo } from './AuthComponents.jsx';

import { ROUTES } from '../constants.js';

import { waitForAuthReady } from '../utils/authHelpers.js';

import { ASSET_VER, APP_BUILD } from '../constants.js';

import { Button, UpdateButton } from './AuthComponents.jsx';

import { EventConfirmationPopup, ConfirmedEventsSection } from './MiscComponents.jsx';

import { MinimalReceiptUpload, ProfilePictureUploader } from './UploadComponents.jsx';

import { PublicMessages } from './PublicMessages.jsx';
import { MassEventsStudentSection } from './MassEvents.jsx';
import { StudentMuestraCards } from './MuestraMedia.jsx';
import { useStudentVideos, StudentVideosList, NewVideosCard } from './StudentVideos.jsx';
import { EnrollmentStudentCard } from './Inscripcion.jsx';
import { ChromaticTuner } from './PitchPanel.jsx';
import { StudentTools } from './StudentTools.jsx';

import { useMemo } from 'react';

import { toLocalYYYYMMDD } from '../utils/dateHelpers.js';
import { app as firebaseApp } from '../firebaseConfig.js';
// Se carga recién cuando hace falta (el SDK de notificaciones pesa ~45 KB).
const registerNotifications = (...args) => import('../notifications.js').then(m => m.registerNotifications(...args));
import { FCM_VAPID_KEY } from '../constants.js';

import { isPresent, isAbsent } from '../utils/studentHelpers.js';
import { UpdateBanner } from './UpdateBanner.jsx';
import { isHolidayLogoOn, surchargePct, surchargeDay, matriculaPct, matriculaIsManual, getBusinessRules, useBusinessRules } from '../utils/businessRules.js';

// Mismo huso horario que usa confirmAttendance del lado del servidor
// (functions/index.js) — evita que "hoy" difiera entre cliente y servidor
// por el huso configurado en el dispositivo.
const ARGENTINA_TZ = 'America/Argentina/Buenos_Aires';
function getArgentinaDateKey() {
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: ARGENTINA_TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
  return fmt.format(new Date());
}
function getArgentinaTomorrowKey() {
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: ARGENTINA_TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return fmt.format(d);
}
// Ventana en la que se puede marcar presente/ausente: desde una semana antes
// de la clase hasta el día mismo (mismo límite que valida confirmAttendance
// del lado del servidor, functions/index.js).
const ATTENDANCE_WINDOW_DAYS = 6;
function daysBetweenKeys(fromKey, toKey) {
  const a = new Date(fromKey + 'T00:00:00Z');
  const b = new Date(toKey + 'T00:00:00Z');
  return Math.round((b - a) / 86400000);
}

const capitalize = (s) => s ? s.charAt(0).toUpperCase() + s.slice(1) : s;

const STUDENT_SESSION_KEY = 'sp_checkin_student_id';
// DNI del último ingreso en este celu: para completarlo solo si hay que
// volver a entrar (con las reglas cerradas ya no se puede leer de la ficha).
const STUDENT_DNI_KEY = 'sp_checkin_dni';

// Antes el registro de notificaciones del alumno era completamente
// silencioso (`.catch(() => {})`) — si fallaba, el alumno quedaba sin
// recordatorios para siempre sin ningún indicador, a diferencia del panel
// de Sandra que sí muestra el estado del permiso. Sólo se muestra cuando
// hay algo para resolver (no se pidió el permiso todavía, o está bloqueado)
// — si ya está activo, no ocupa lugar en la pantalla principal.
function NotificationStatusBanner({ db, appId, studentId, showToast }) {
  const [status, setStatus] = React.useState(() =>
    typeof Notification === 'undefined' ? 'unsupported' : Notification.permission
  );
  const [loading, setLoading] = React.useState(false);

  // En iPhone, Safari solo entrega notificaciones push si la app está
  // agregada a la pantalla de inicio (modo standalone) -- abierta como
  // pestaña normal, el botón de activar no tiene forma de funcionar nunca,
  // y antes el alumno sólo se enteraba (con suerte) después de tocarlo y
  // recibir un error genérico de "no soportado".
  const isIOS = React.useMemo(() => /iPhone|iPad|iPod/i.test(navigator.userAgent || ''), []);
  const isStandalone = React.useMemo(() => {
    try {
      return navigator.standalone === true || window.matchMedia?.('(display-mode: standalone)').matches === true;
    } catch { return false; }
  }, []);
  const iosNeedsInstall = isIOS && !isStandalone;

  if (status === 'unsupported' || status === 'granted') return null;

  if (iosNeedsInstall) {
    return (
      <div className="w-full rounded-xl p-3 flex items-center gap-3 bg-blue-50 border border-blue-200">
        <div className="w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0 bg-blue-100">
          <span className="text-sm">📲</span>
        </div>
        <div>
          <p className="font-display font-semibold text-xs text-blue-800">Sumá esta app a tu pantalla de inicio</p>
          <p className="text-[11px] mt-0.5 text-blue-700">
            En iPhone, las notificaciones solo llegan así: tocá <strong>Compartir</strong> y despues <strong>"Agregar a inicio"</strong>.
          </p>
        </div>
      </div>
    );
  }

  const activate = async () => {
    setLoading(true);
    try {
      const result = await registerNotifications({
        app: firebaseApp, db, auth, appId, studentId,
        vapidKey: FCM_VAPID_KEY,
        onToast: (msg, kind) => showToast?.(msg, kind === 'error' ? 'error' : 'success'),
      });
      const perm = typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;
      setStatus(perm);
      if (result.ok && result.persisted) {
        showToast?.('Notificaciones activadas — vas a recibir el recordatorio de tus clases.', 'success');
      } else if (perm === 'denied') {
        showToast?.('Permiso bloqueado. Activalo desde la configuración del navegador.', 'error');
      }
    } catch (e) {
      showToast?.('No se pudo activar: ' + e.message, 'error');
    } finally {
      setLoading(false);
    }
  };

  const isDenied = status === 'denied';

  return (
    <button onClick={activate} disabled={loading || isDenied}
      className={`w-full rounded-xl p-3 flex items-center gap-3 text-left transition
        ${isDenied ? 'bg-red-50 border border-red-200 cursor-not-allowed' : 'bg-amber-50 border border-amber-200 hover:bg-amber-100'}`}>
      <div className={`w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0 ${isDenied ? 'bg-red-100' : 'bg-amber-100'}`}>
        {loading
          ? <div className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin"/>
          : <span className="text-sm">{isDenied ? '🔴' : '🔔'}</span>}
      </div>
      <div>
        <p className={`font-display font-semibold text-xs ${isDenied ? 'text-red-800' : 'text-amber-800'}`}>
          {isDenied ? 'Notificaciones bloqueadas' : 'Activá las notificaciones'}
        </p>
        <p className={`text-[11px] mt-0.5 ${isDenied ? 'text-red-600' : 'text-amber-700'}`}>
          {isDenied ? 'No vas a recibir el recordatorio de tus clases.' : 'Así te llega el recordatorio de tu próxima clase.'}
        </p>
      </div>
    </button>
  );
}

export const PublicCheckInViewPIN = ({ db, forcedStudent = null, forcedAppId = null, onExitPreview = null }) => {

  const [activeTab, setActiveTab] = React.useState('inicio');

  const LOGO_URL = `/nuevologo.gif?v=${ASSET_VER}`;

  

  // Estados existentes

  const [currentMonthUnpaidPackages, setCurrentMonthUnpaidPackages] = React.useState([]);

  const [nextMonthPackage, setNextMonthPackage] = React.useState(null);

  const [unpaidClasses, setUnpaidClasses] = React.useState([]);

  const [unpaidFlexCredits, setUnpaidFlexCredits] = React.useState([]);

  const [dniInput, setDniInput] = React.useState('');
  const [pinInput, setPinInput] = React.useState('');
  const [needsPin, setNeedsPin] = React.useState(false);

  // Modo "vista previa" para el admin: entra directo con el alumno elegido
  // (estado inicial perezoso, para no mostrar ni una vez la pantalla de
  // DNI/PIN), sin persistir sesión en este dispositivo y sin registrar
  // notificaciones push a nombre del alumno.
  const [student, setStudent] = React.useState(() => forcedStudent || null);
  const [pendingAutoStudent, setPendingAutoStudent] = React.useState(null);
  const [secureNotice, setSecureNotice] = React.useState('');
  const [autoLoginChecked, setAutoLoginChecked] = React.useState(() => !!forcedStudent);

  // Antes esto usaba la hora local cruda del dispositivo (new Date().getDate()
  // etc.) calculada una sola vez al montar. La Cloud Function que confirma la
  // asistencia calcula "hoy" con el huso horario de Argentina explícito — si
  // el reloj/huso del celular está mal configurado, o si el estudiante dejó
  // la app abierta desde el día anterior, el botón "Presente" parecía no
  // hacer nada: el pedido se mandaba igual pero el servidor lo rechazaba por
  // no ser "hoy", y el modal se cierra en el finally tanto en éxito como en
  // error. Ahora usa el mismo huso horario que el servidor y se recalcula
  // periódicamente en vez de una sola vez. Declarado temprano en el
  // componente porque otros efectos más abajo lo usan en su lista de
  // dependencias — declararlo después de esos efectos revienta el render
  // entero con un ReferenceError ("Cannot access before initialization").
  const [todayKey, setTodayKey] = React.useState(() => getArgentinaDateKey());
  // El recordatorio push de "tenés clase mañana" llega la noche anterior —
  // dejamos confirmar presente/ausente desde ese momento, no solo el día,
  // para que Sandra sepa de antemano si el alumno viene. El servidor
  // (confirmAttendance) acepta exactamente estos mismos dos días.
  const [tomorrowKey, setTomorrowKey] = React.useState(() => getArgentinaTomorrowKey());
  React.useEffect(() => {
    const iv = setInterval(() => { setTodayKey(getArgentinaDateKey()); setTomorrowKey(getArgentinaTomorrowKey()); }, 60000);
    const onVisible = () => { if (document.visibilityState === 'visible') { setTodayKey(getArgentinaDateKey()); setTomorrowKey(getArgentinaTomorrowKey()); } };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(iv); document.removeEventListener('visibilitychange', onVisible); };
  }, []);

  // Todos los bugs de "pantalla vacía sin explicación" arreglados hoy eran
  // de permisos, pero un alumno con mal wifi/datos ve exactamente la misma
  // pantalla en blanco por un motivo totalmente distinto (sin conexión) —
  // este aviso es específico para ese caso, separado de paymentsLoadError.
  const [isOnline, setIsOnline] = React.useState(() => typeof navigator === 'undefined' || navigator.onLine !== false);
  React.useEffect(() => {
    const goOnline = () => setIsOnline(true);
    const goOffline = () => setIsOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => { window.removeEventListener('online', goOnline); window.removeEventListener('offline', goOffline); };
  }, []);

  const [status, setStatus] = React.useState({ step: 'ok', msg: 'Completá tu DNI para ingresar.' });

  const [saving, setSaving] = React.useState(false);

  const [toast, setToast] = React.useState({ open: false, kind: "success", text: "" });
  const [openProfile, setOpenProfile] = React.useState(false);
  const [showDebtDetail, setShowDebtDetail] = React.useState(false);
  const [openRepertoire, setOpenRepertoire] = React.useState(false);
  const [openNotes, setOpenNotes] = React.useState(false);
  const [repertoire, setRepertoire] = React.useState([]);
  const [receipts, setReceipts] = React.useState([]);
  const [classNotesList, setClassNotesList] = React.useState([]);
  const [pullDist, setPullDist] = React.useState(0);
  const [refreshing, setRefreshing] = React.useState(false);
  const pullStartY = React.useRef(0);
  const isPulling  = React.useRef(false);

  // ── Pull-to-refresh ───────────────────────────────────────────────────────
  React.useEffect(() => {
    const THRESHOLD = 70;
    // El contenido del portal scrollea dentro de un contenedor (no la
    // ventana): window.scrollY siempre era 0, así que cualquier deslizar
    // hacia abajo —por ejemplo para volver a subir desde el final— disparaba
    // la recarga. Ahora solo cuenta si el contenedor también está arriba de
    // todo, y nunca dentro de una ventana abierta.
    const scrolledAway = (target) => {
      if (window.scrollY > 0) return true;
      let el = target && target.nodeType === 1 ? target : target?.parentElement;
      while (el && el !== document.body) {
        if (el.getAttribute && el.getAttribute('aria-modal') === 'true') return true;
        const cs = getComputedStyle(el);
        if (cs.position === 'fixed' && el.classList.contains('inset-0')) return true;
        if ((cs.overflowY === 'auto' || cs.overflowY === 'scroll') && el.scrollTop > 0) return true;
        el = el.parentElement;
      }
      return false;
    };
    const onStart = (e) => {
      isPulling.current = false;
      if (scrolledAway(e.target)) { pullStartY.current = null; return; }
      pullStartY.current = e.touches[0].clientY;
      isPulling.current  = false;
    };
    const onMove = (e) => {
      if (pullStartY.current == null) return;
      const dy = e.touches[0].clientY - pullStartY.current;
      if (dy > 0 && !scrolledAway(e.target)) {
        isPulling.current = true;
        setPullDist(Math.min(dy * 0.5, THRESHOLD));
        if (dy > 10) e.preventDefault();
      }
    };
    const onEnd = () => {
      if (isPulling.current && pullDist >= THRESHOLD * 0.85) {
        setRefreshing(true);
        setPullDist(0);
        // Guardamos el student actual para no perderlo
        setStudent(prev => {
          if (!prev) { setRefreshing(false); return prev; }
          const saved = { ...prev };
          // Cicla student por null brevemente para re-trigger useEffects
          // El overlay cubre el login screen durante esos 400ms
          requestAnimationFrame(() => {
            setStudent(null);
            setTimeout(() => {
              setStudent(saved);
              setTimeout(() => setRefreshing(false), 300);
            }, 350);
          });
          return prev; // No cambia inmediatamente — el overlay ya está arriba
        });
      } else {
        setPullDist(0);
      }
      isPulling.current = false;
    };
    document.addEventListener('touchstart', onStart, { passive: true });
    document.addEventListener('touchmove',  onMove,  { passive: false });
    document.addEventListener('touchend',   onEnd,   { passive: true });
    return () => {
      document.removeEventListener('touchstart', onStart);
      document.removeEventListener('touchmove',  onMove);
      document.removeEventListener('touchend',   onEnd);
    };
  }, [pullDist]);



  const [showWelcomeModal, setShowWelcomeModal] = React.useState(false);

  const [selectedClassForAttendance, setSelectedClassForAttendance] = useState(null);

const [showAttendanceOptions, setShowAttendanceOptions] = useState(false);


  const [appId, setLocalAppId] = React.useState(forcedAppId || null);
  // Reglas de cobro (recargo, matrícula) configuradas en el panel.
  const portalRules = useBusinessRules(db, appId);
  // Diseño nuevo del portal: lo activa Sandra en Configuración (portalV2).
  // En "Ver como alumno" se puede alternar para probarlo antes de activarlo.
  const [previewNewLook, setPreviewNewLook] = React.useState(true);
  const newLook = forcedStudent ? previewNewLook : portalRules?.portalV2 === 1;
  // Videos que el estudio le subió a este alumno (pestaña Videos; solo aparece si tiene alguno).
  const myVideos = useStudentVideos(db, appId, student?.id, !!forcedStudent);
  const [openVideoId, setOpenVideoId] = React.useState(null);
  const VIDEO_TAB = { id: 'videos', label: myVideos.some(v => v.kind !== 'photo') ? 'Videos' : 'Fotos', d: 'M15 10l4.55-2.28A1 1 0 0121 8.62v6.76a1 1 0 01-1.45.9L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z' };
  const withVideoTab = (tabs) => (myVideos.length ? [...tabs.slice(0, 3), VIDEO_TAB, ...tabs.slice(3)] : tabs);

React.useEffect(() => {

  const initAuth = async () => {

    await waitForAuthReady();

  };

  initAuth();

}, []);

  const [frozenIds, setFrozenIds] = React.useState([]);

  const [monthlyByType, setMonthlyByType] = React.useState({ grupal: [], individual: [], otras: [] });

  const [publicTotalToday, setPublicTotalToday] = React.useState(null);
  const [publicSurchargeApplies, setPublicSurchargeApplies] = React.useState(false);
  // Varios alumnos reportaron la cuota pendiente invisible desde el celular
  // (funcionando bien desde una computadora) sin ningún error visible — las
  // consultas fallaban en silencio. Esto guarda el error real para poder
  // leerlo directo en pantalla en vez de adivinar a ciegas.
  const [paymentsLoadError, setPaymentsLoadError] = React.useState(null);

  const [showEventPopup, setShowEventPopup] = React.useState(false);

  // ✅ NUEVO: Estado para días bloqueados y clases planas para el calendario

  const [blockedSlots, setBlockedSlots] = React.useState([]);

  const [allMonthClasses, setAllMonthClasses] = React.useState([]);
  // Clases ya programadas del mes SIGUIENTE aunque todavía no se haya
  // pagado — se muestran en el calendario en otro color, separado del
  // fetch de "Tus clases"/estadísticas para no alterar esos filtros.
  const [nextMonthClasses, setNextMonthClasses] = React.useState([]);
  const [calMonthOffset, setCalMonthOffset] = React.useState(0); // 0 = mes actual, 1 = mes siguiente
  const [calSelected, setCalSelected] = React.useState(null); // diseño nuevo: día tocado en el calendario

const getCurrentWeekRange = () => {

  // Misma fecha de Argentina que todayKey, no new Date() cruda del
  // dispositivo — evita que el borde de semana caiga en un día distinto
  // si el huso horario del celular no coincide.
  const today = new Date(getArgentinaDateKey() + 'T12:00:00');

  const day = today.getDay(); // 0 domingo, 1 lunes ... 6 sábado

  // Calcular el lunes de esta semana

  const diffToMonday = day === 0 ? -6 : 1 - day;

  const monday = new Date(today);

  monday.setDate(today.getDate() + diffToMonday);

  // +6 (no +5) para que la semana llegue hasta el domingo inclusive --
  // antes se cortaba en sábado y una clase de domingo quedaba "fuera de
  // la semana actual" para el mensaje de "podés marcar esta semana".
  const sunday = new Date(monday);

  sunday.setDate(monday.getDate() + 6);

  return {

    start: toLocalYYYYMMDD(monday),

    end: toLocalYYYYMMDD(sunday),

  };

};



  // Fetch inicial de pagos y paquetes

  React.useEffect(() => {

    if (!db || !appId || !student?.id) {

      setCurrentMonthUnpaidPackages([]);

      setNextMonthPackage(null);

      setUnpaidClasses([]);

      setBlockedSlots([]); // Resetear bloqueos

      return;

    }

    // ... (Tu lógica existente de paquetes impagos se mantiene igual)

    const pCol = fsCollection(db, `artifacts/${appId}/payments`);

    const qPay = query(pCol, where("studentId", "==", student.id), where("paymentMethod", "==", "monthly_package_payment"), where("isPaidForPackage", "==", false));

    // La cuota pendiente estaba invisible para varios alumnos entrando desde
    // el celular (PWA o navegador móvil) mientras que desde una computadora
    // se veía bien — mismo código, mismos datos: apunta a que el listener en
    // vivo (onSnapshot) a veces no llega a establecer la conexión en una red
    // móvil y se queda pegado en "sin resultados todavía" para siempre. Se
    // agrega una lectura única (getDocs) en paralelo como respaldo — si el
    // listener en vivo nunca llega, esta al menos carga el estado correcto
    // una vez al entrar.
    const applyPackagesSnapshot = (docs) => {

      const allUnpaidPackages = docs.map(d => ({ id: d.id, ...(d.data() || {}) }));

      // Fecha de Argentina, no new Date() cruda del dispositivo.
      const [argYear, argMonth] = getArgentinaDateKey().split('-').map(Number);

      const currentYear = argYear;

      const currentMonth = argMonth - 1;

      const currentPackages = [];

      let futurePackage = null;

      allUnpaidPackages.forEach(pkg => {

          if (!pkg.periodStartDate) return;

          const pkgDate = new Date(pkg.periodStartDate + 'T12:00:00');

          const pkgYear = pkgDate.getFullYear();

          const pkgMonth = pkgDate.getMonth();

          if (pkgYear < currentYear || (pkgYear === currentYear && pkgMonth < currentMonth)) {

              currentPackages.push(pkg);

          } else if (pkgYear === currentYear && pkgMonth === currentMonth) {

              currentPackages.push(pkg);

          } else if ((pkgYear === currentYear && pkgMonth === currentMonth + 1) || (pkgYear === currentYear + 1 && currentMonth === 11 && pkgMonth === 0)) {

              if (!futurePackage || pkgDate < new Date(futurePackage.periodStartDate + 'T12:00:00')) {

                  futurePackage = pkg;

              }

          }

      });

      setCurrentMonthUnpaidPackages(currentPackages);

      setNextMonthPackage(futurePackage);

    };

    const unsubPay = onSnapshot(qPay, (snap) => applyPackagesSnapshot(snap.docs), (err) => setPaymentsLoadError(`paquetes (live): ${err.code || err.message}`));
    getDocs(qPay).then(snap => applyPackagesSnapshot(snap.docs)).catch((err) => setPaymentsLoadError(`paquetes: ${err.code || err.message}`));



    const cCol = fsCollection(db, `artifacts/${appId}/scheduledClasses`);

    const qCls = query(cCol, where("studentId", "==", student.id), where("scheduleType", "==", "single"), where("isPaid", "==", false));

    const applyClassesSnapshot = (docs) => setUnpaidClasses(docs.map(d => d.data() || {}));
    const unsubCls = onSnapshot(qCls, (snap) => applyClassesSnapshot(snap.docs), (err) => setPaymentsLoadError(`clases (live): ${err.code || err.message}`));
    getDocs(qCls).then(snap => applyClassesSnapshot(snap.docs)).catch((err) => setPaymentsLoadError(`clases: ${err.code || err.message}`));



    // Abonos flexibles pendientes de cobro
    const qFlex = query(pCol, where("studentId", "==", student.id), where("paymentMethod", "==", "abono_flexible"), where("isPaidForPackage", "==", false));
    const applyFlexSnapshot = (docs) => setUnpaidFlexCredits(docs.map(d => ({ id: d.id, ...(d.data() || {}) })));
    const unsubFlex = onSnapshot(qFlex, (snap) => applyFlexSnapshot(snap.docs), (err) => setPaymentsLoadError(`flex (live): ${err.code || err.message}`));
    getDocs(qFlex).then(snap => applyFlexSnapshot(snap.docs)).catch((err) => setPaymentsLoadError(`flex: ${err.code || err.message}`));

    // ✅ NUEVO: Escuchar días bloqueados (Globales)

    const bCol = fsCollection(db, `artifacts/${appId}/blockedSlots`);

    const unsubBlocked = onSnapshot(bCol, (snap) => {

        const blocks = snap.docs.map(d => d.data());

        setBlockedSlots(blocks);

    });



    return () => {

      try { unsubPay(); } catch {}

      try { unsubCls(); } catch {}

      try { unsubFlex(); } catch {}

      try { unsubBlocked(); } catch {} // Limpieza del listener de bloqueos

    };

  }, [db, appId, student?.id]);

  // Repertorio asignado por el docente
  React.useEffect(() => {
    if (!db || !appId || !student?.id) return;
    const qRep = query(
      fsCollection(db, `artifacts/${appId}/students/${student.id}/repertoire`),
      orderBy('createdAt', 'desc')
    );
    const unsub = onSnapshot(qRep, snap => setRepertoire(snap.docs.map(d => ({ id: d.id, ...d.data() }))), () => {});
    return unsub;
  }, [db, appId, student?.id]);

  // Comprobantes de pago del alumno (para mostrarle el estado: en revisión / aprobado / rechazado)
  React.useEffect(() => {
    if (!db || !appId || !student?.id) return;
    const qRec = query(
      fsCollection(db, `artifacts/${appId}/students/${student.id}/receipts`),
      orderBy('createdAt', 'desc'),
      limit(5)
    );
    const unsub = onSnapshot(qRec, snap => setReceipts(snap.docs.map(d => ({ id: d.id, ...d.data() }))), () => {});
    return unsub;
  }, [db, appId, student?.id]);

  // Material y notas de las últimas clases
  React.useEffect(() => {
    if (!db || !appId || !student?.id) return;
    let cancelled = false;
    (async () => {
      try {
        const qNotes = query(
          fsCollection(db, `artifacts/${appId}/scheduledClasses`),
          where('studentId', '==', student.id),
          orderBy('classDate', 'desc'),
          limit(30)
        );
        const snap = await getDocs(qNotes);
        const rows = snap.docs
          .map(d => ({ id: d.id, ...d.data() }))
          .filter(c => (c.classNotes && c.classNotes.trim()) || (c.topicLink && c.topicLink.length > 5));
        if (!cancelled) setClassNotesList(rows);
      } catch {}
    })();
    return () => { cancelled = true; };
  }, [db, appId, student?.id]);



  // Calculo de totales (existente)

  React.useEffect(() => {

    // El recargo del 10% sólo corresponde a la deuda del MES EN CURSO, igual que en
    // el panel (MainApp.jsx `pendingBalanceWithSurcharge`) y en Marcar Pago
    // (MarkPaymentForm.jsx `totalConRecargo`) — misma función compartida, ver
    // utils/lateSurcharge.js. Antes, acá se aplicaba a toda la deuda pendiente
    // (incluida la de meses anteriores) con sólo mirar la fecha de hoy, mostrando
    // un total más alto del que realmente se cobra. Se usa la fecha de
    // Argentina (todayKey), no new Date() cruda del dispositivo — mismo
    // motivo que confirmAttendance/todayKey más abajo: el reloj/huso del
    // celular del alumno puede no coincidir con el real.
    const now = new Date(todayKey + 'T12:00:00');

    const { total: packageSum, anyApplied: pkgApplied } = sumWithSurcharge(
      currentMonthUnpaidPackages,
      pkg => Number(pkg.amount ?? pkg.monto ?? pkg.total ?? 0),
      pkg => pkg.periodStartDate,
      now
    );

    const { total: classSum, anyApplied: clsApplied } = sumWithSurcharge(
      unpaidClasses,
      cls => Number(cls.price ?? cls.amount ?? 0),
      cls => cls.classDate,
      now
    );

    const { total: flexSum, anyApplied: flexApplied } = sumWithSurcharge(
      unpaidFlexCredits,
      fc => {
        const total = fc.amount || 0;
        const montoPorClase = fc.montoPorClase || (fc.clasesTotal ? Math.round(total / fc.clasesTotal) : total);
        return Math.max(total - (fc.clasesPagadas || 0) * montoPorClase, 0);
      },
      fc => fc.periodStartDate,
      now
    );

    const totalHoy = packageSum + classSum + flexSum;

    setPublicTotalToday(totalHoy > 0 ? totalHoy : null);
    setPublicSurchargeApplies(pkgApplied || clsApplied || flexApplied);

  }, [currentMonthUnpaidPackages, unpaidClasses, unpaidFlexCredits, todayKey]);



  const showToast = (text, kind = "success", ms = 2000) => {

    setToast({ open: true, kind, text });

    setTimeout(() => setToast({ open: false, kind, text: "" }), ms);

  };

  

  const { hasPaidThisMonth, checking: checkingPayment } = useHasPaidThisMonth(db, appId, student?.id);

  const [abonadas, setAbonadas] = React.useState(0);

  const [restantes, setRestantes] = React.useState(0);

  const onlyDigits = (s) => (s || '').replace(/\D+/g, '');

  

  

  const hoyStr = useMemo(() => {

      const [y, m, d] = todayKey.split("-");

      return `${d}/${m}/${y}`;

  }, [todayKey]);

  const mesActualLabel = useMemo(
    () => capitalize(new Date(todayKey + 'T12:00:00').toLocaleDateString('es-AR', { month: 'long', year: 'numeric' })),
    [todayKey]
  );



  const dayLabel = (dateStr) => {

    try {

      const [y,m,d] = (dateStr||'').split('-').map(Number);

      const dt = new Date(y,(m||1)-1,(d||1));

      const days = ['Dom','Lun','Mar','Mié','Jue','Vie','Sáb'];

      return `${days[dt.getDay()]} ${String(d).padStart(2,'0')}/${String(m).padStart(2,'0')}`;

    } catch { return dateStr; }

  };



  // Login logic (existente)

  React.useEffect(() => {
    if (forcedAppId) return; // vista previa del admin: el appId ya viene fijo por prop

    try {

      const getParam = (name) => new URLSearchParams(window.location.search || window.location.hash.split('?')[1] || '').get(name);

      setLocalAppId(getParam('a'));

    } catch (e) { console.error(e); }
  }, [forcedAppId]);

  // Sesión guardada: si el alumno ya inició sesión antes en este teléfono,
  // le preguntamos "¿sos vos?" antes de entrar directo — un celular puede
  // estar compartido entre hermanos, y así evitamos que uno entre sin querer
  // a la cuenta del otro.
  React.useEffect(() => {
    if (!db || !appId || student || autoLoginChecked) return;
    setAutoLoginChecked(true);
    const savedId = localStorage.getItem(STUDENT_SESSION_KEY);
    if (!savedId) return;
    (async () => {
      try {
        // Sesión propia del alumno (token firmado por loginStudent): el uid
        // de Firebase Auth es el id del alumno. Si este celu todavía tiene la
        // sesión vieja (anónima) y el servidor ya emite tokens, se le pide
        // reingresar UNA vez -- con el DNI ya completado -- para pasar a la
        // sesión propia. Si el servidor todavía no emite tokens, todo sigue
        // como antes. Ver "Plan: proteger los datos de los alumnos".
        const currentUser = await waitForAuthReady().catch(() => null);
        const hasOwnSession = !!currentUser && !currentUser.isAnonymous && currentUser.uid === savedId;
        let mustReauth = false;
        if (!hasOwnSession) {
          try {
            const flag = await getDoc(doc(db, `artifacts/${appId}/publicSettings/secureLogin`));
            mustReauth = flag.exists() && flag.data()?.available === true;
          } catch { mustReauth = false; }
        }
        if (mustReauth) {
          let savedDni = '';
          try { savedDni = localStorage.getItem(STUDENT_DNI_KEY) || ''; } catch {}
          if (!savedDni) {
            // Con las reglas viejas todavía se puede leer de la ficha; con las
            // nuevas esto falla y el alumno escribe su DNI.
            try {
              const s0 = await getDoc(doc(db, `artifacts/${appId}/students`, savedId));
              if (s0.exists() && s0.data()?.isArchived !== true && s0.data()?.dni) savedDni = String(s0.data().dni);
            } catch {}
          }
          if (savedDni) setDniInput(savedDni);
          setSecureNotice('Por seguridad, tocá "Continuar" para volver a entrar. Es una sola vez.');
          return;
        }
        const snap = await getDoc(doc(db, `artifacts/${appId}/students`, savedId));
        // Si el alumno fue archivado (o el registro ya no existe) desde que
        // este celular guardó la sesión, el auto-login lo llevaba igual a
        // esa ficha vieja/congelada — mostrando datos de pago desactualizados
        // aunque loginStudent (DNI/PIN) sí rechaza los archivados. Mismo
        // chequeo acá.
        if (snap.exists() && snap.data()?.isArchived !== true) {
          setPendingAutoStudent({ id: snap.id, ...snap.data() });
        } else {
          localStorage.removeItem(STUDENT_SESSION_KEY); localStorage.removeItem(STUDENT_DNI_KEY);
        }
      } catch (e) { console.error('Auto-login portal:', e); }
    })();

  }, [db, appId, student, autoLoginChecked]);

  const confirmAutoStudent = () => {
    const studentData = pendingAutoStudent;
    if (!studentData) return;
    setPendingAutoStudent(null);
    setStudent(studentData);
    setStatus({ step: 'confirm', msg: '' });
    registerNotifications({
      app: firebaseApp, db, auth, appId,
      studentId: studentData.id,
      vapidKey: FCM_VAPID_KEY,
      onToast: (msg, kind) => { if (kind === 'error') console.warn('[Push]', msg); },
    }).catch(() => {});
  };

  // Al cambiar de alumno en el mismo celu, la sesión propia del anterior no
  // tiene que quedar activa: se cierra y se vuelve a una anónima.
  const resetToAnonymousSession = async () => {
    try {
      if (auth.currentUser && !auth.currentUser.isAnonymous) {
        await signOut(auth);
        await signInAnonymously(auth);
      }
    } catch (e) { console.warn('No se pudo cerrar la sesión del alumno:', e); }
  };

  const rejectAutoStudent = () => {
    try { localStorage.removeItem(STUDENT_SESSION_KEY); localStorage.removeItem(STUDENT_DNI_KEY); } catch {}
    setPendingAutoStudent(null);
    resetToAnonymousSession();
  };



  const cambiarUsuario = () => {
    try { localStorage.removeItem(STUDENT_SESSION_KEY); localStorage.removeItem(STUDENT_DNI_KEY); } catch {}
    resetToAnonymousSession();
    setSecureNotice('');
    setStudent(null);
    setDniInput('');
    setPinInput('');
    setNeedsPin(false);
    setAutoLoginChecked(true); // evita que el auto-login lo vuelva a meter de inmediato
  };

  const continuar = async () => {

    if (!db || !appId) { setStatus({ step:'ok', msg:'No se pudo cargar el estudio.' }); return; }

    const dni = onlyDigits(dniInput);

    if (dni.length < 7 || dni.length > 8) { setStatus({ step:'ok', msg:'Ingresá tu DNI completo (7 u 8 dígitos).' }); return; }

    if (needsPin && onlyDigits(pinInput).length !== 4) { setStatus({ step:'ok', msg:'Ingresá tu PIN (4 dígitos).' }); return; }

    setSaving(true);

    setStatus({ step: 'ok', msg: '' });

    try {

      const loginFn = httpsCallable(getFunctions(), 'loginStudent');
      const res = await loginFn({ appId, dni, pin: onlyDigits(pinInput) });
      const studentData = res.data;

      if (studentData && studentData.id) {

        // Ata la sesión de Firebase Auth a este alumno (request.auth.uid ==
        // studentId) -- de esto dependen las reglas para que solo el propio
        // alumno (ya identificado con DNI+PIN) pueda tocar su foto de perfil
        // o el detector de rango vocal, no cualquier visitante anónimo. Si
        // falla, seguimos igual con la sesión anónima -- el check-in en sí
        // no depende de esto, sólo esas dos funciones de autoservicio.
        if (studentData.customToken) {
          try { await signInWithCustomToken(auth, studentData.customToken); }
          catch (e) { console.error('No se pudo atar la sesión al alumno:', e); }
        }

        setSecureNotice('');
        setStudent(studentData);
        setStatus({ step: 'confirm', msg: 'Hacé clic en la clase de hoy para marcar tu presente.' });
        try { localStorage.setItem(STUDENT_SESSION_KEY, studentData.id); localStorage.setItem(STUDENT_DNI_KEY, dni); } catch {}

        const welcomeKey = `welcome_seen_${studentData.id}`;
        if (!localStorage.getItem(welcomeKey)) {
          setShowWelcomeModal(true);
          localStorage.setItem(welcomeKey, '1');
        }

        // Registrar para notificaciones push (silencioso, no bloquea el login)
        registerNotifications({
          app: firebaseApp, db, auth, appId,
          studentId: studentData.id,
          vapidKey: FCM_VAPID_KEY,
          onToast: (msg, kind) => { if (kind === 'error') console.warn('[Push]', msg); },
        }).catch(() => {});

      } else {

        setStatus({ step: 'ok', msg: 'Error: No se encontró el perfil del alumno.' });

      }

    } catch (err) {

      if ((err?.message || '').includes('PIN_REQUIRED')) {
        setNeedsPin(true);
        setStatus({ step: 'ok', msg: 'Este DNI tiene un PIN asignado — ingresalo para continuar.' });
      } else {
        // loginStudent solo rechaza a propósito con código "failed-precondition"
        // (DNI no encontrado, PIN incorrecto) o "resource-exhausted" (muchos
        // intentos) -- esos mensajes están pensados para mostrarse tal cual.
        // Cualquier otro código es un error inesperado del servidor (ej. el
        // "INTERNAL" que vimos en producción) y mostrarlo crudo no le dice
        // nada al alumno -- mejor un mensaje genérico en español.
        const code = String(err?.code || '');
        const isExpectedRejection = code.includes('failed-precondition') || code.includes('resource-exhausted');
        const msg = isExpectedRejection
          ? (err?.message || 'Ocurrió un error al iniciar sesión.')
          : 'No se pudo iniciar sesión. Probá de nuevo en un momento.';
        setStatus({ step: 'ok', msg });
      }

    } finally {

      setSaving(false);

    }

  };



const saveAttendance = async (classId, status) => {

  if (!db || !appId || !student || !classId) return;

  setSaving(true);

  try {

    // Presente y ausente pasan los dos por la Cloud Function, que valida
    // server-side que la clase sea de este alumno y sea la de hoy/mañana
    // antes de escribir — antes "ausente" se guardaba directo desde el
    // cliente sin ese mismo chequeo de día.
    const confirmFn = httpsCallable(getFunctions(), 'confirmAttendance');
    await confirmFn({ appId, studentId: student.id, classId, status });

    setFrozenIds(prev => Array.from(new Set([...(prev||[]), classId])));

    showToast(`¡Asistencia marcada como ${status === 'presente' ? 'Presente' : 'Ausente'}!`, 'success', 2000);

  } catch (e) {

    console.error(e);

    // e.message trae el motivo real que devuelve confirmAttendance (ej. "La
    // clase no es hoy.") — antes se descartaba y sólo se mostraba un mensaje
    // genérico, así que nunca se sabía por qué había fallado.
    showToast(e?.message || 'No se pudo registrar. Probá de nuevo.', 'error');

  } finally {

    setSaving(false);

    setShowAttendanceOptions(false);

    setSelectedClassForAttendance(null);

  }

};

// confirmAttendance (la función que valida "presente" server-side) puede
// tardar varios segundos en un cold start — sin ningún indicador en el
// botón, tocar "Presente" parecía no hacer nada durante esa espera. Este
// wrapper guarda cuál de los dos botones está en curso para mostrar el
// spinner en el correcto.
const [pendingAttendanceAction, setPendingAttendanceAction] = React.useState(null); // 'presente' | 'ausente' | null
const markAttendance = async (classId, status) => {
  setPendingAttendanceAction(status);
  try {
    await saveAttendance(classId, status);
  } finally {
    setPendingAttendanceAction(null);
  }
};

// Si el alumno tocó "✅ Voy" / "❌ No puedo" directo desde los botones del
// push de recordatorio, el service worker abre la app con estos parámetros
// en el hash — se procesa automáticamente apenas hay sesión, sin que tenga
// que buscar la clase y tocarla de nuevo.
const [quickAttendanceHandled, setQuickAttendanceHandled] = React.useState(false);
React.useEffect(() => {
  if (!student?.id || quickAttendanceHandled) return;
  try {
    const [hashPath, hashQuery] = (window.location.hash || '').split('?');
    const qs = new URLSearchParams(hashQuery || '');
    const action = qs.get('quickAttendance');
    const classId = qs.get('classId');
    if ((action !== 'presente' && action !== 'ausente') || !classId) return;
    setQuickAttendanceHandled(true);
    saveAttendance(classId, action);
    // Limpiar los parámetros para que un refresh no vuelva a marcar.
    qs.delete('quickAttendance');
    qs.delete('classId');
    const rest = qs.toString();
    window.history.replaceState(null, '', window.location.pathname + window.location.search + hashPath + (rest ? `?${rest}` : ''));
  } catch (e) { console.error(e); }
}, [student?.id, quickAttendanceHandled]);

// Si tocó la notificación entera (no un botón), openAttendance trae el
// classId horneado en el link mismo — así funciona aunque el sistema
// resuelva el tap por su cuenta y nunca lleguen los datos al service
// worker (el caso típico en iOS). Busca la clase directo por ID (no
// depende de que ya esté en alguna lista filtrada) y abre el modal para
// que el alumno elija Presente/Ausente con un toque más.
const [openAttendanceHandled, setOpenAttendanceHandled] = React.useState(false);
React.useEffect(() => {
  if (!db || !appId || !student?.id || openAttendanceHandled) return;
  (async () => {
    try {
      const [hashPath, hashQuery] = (window.location.hash || '').split('?');
      const qs = new URLSearchParams(hashQuery || '');
      const classId = qs.get('openAttendance');
      if (!classId) return;
      setOpenAttendanceHandled(true);

      qs.delete('openAttendance');
      const rest = qs.toString();
      window.history.replaceState(null, '', window.location.pathname + window.location.search + hashPath + (rest ? `?${rest}` : ''));

      const snap = await getDoc(doc(db, `artifacts/${appId}/scheduledClasses/${classId}`));
      if (!snap.exists()) return;
      const cls = snap.data();
      if (cls.studentId !== student.id) return;

      if (isPresent(cls.attendanceStatus) || isAbsent(cls.attendanceStatus)) {
        showToast('Ya registraste tu estado para esta clase.', 'info');
        return;
      }

      setSelectedClassForAttendance({ id: classId, label: dayLabel(cls.classDate), time: cls.startTime || '--:--' });
      setShowAttendanceOptions(true);
    } catch (e) { console.error(e); }
  })();
}, [db, appId, student?.id, openAttendanceHandled]);

const handleClassClick = (classItem) => {

  if (saving) return;

  const alreadyMarked = isPresent(classItem.status) || isAbsent(classItem.status);
  // Se permite reabrir el diálogo una vez más aunque ya tenga un estado
  // registrado, para corregir un toque equivocado -- confirmAttendance
  // rechaza una segunda corrección del lado del servidor, esto solo
  // decide si vale la pena ofrecer el diálogo de nuevo.
  const canCorrect = alreadyMarked && !classItem.attendanceCorrected && classItem.canMark;

  if ((classItem.canMark && !alreadyMarked) || canCorrect) {

    setSelectedClassForAttendance(classItem);

    setShowAttendanceOptions(true);

  } else if (alreadyMarked) {

    showToast('Ya corregiste tu estado para esta clase.', 'info');

  } else if (classItem.isInCurrentWeek) {

    // Se puede marcar desde una semana antes de la clase hasta el día
    // mismo — el servidor rechaza cualquier otro día.
    showToast('Podés marcar tu asistencia desde una semana antes de la clase.', 'info');

  }

};

  // Fetch clases del mes (existente + guardado en allMonthClasses)

  React.useEffect(() => {

    if (!db || !appId || !student?.id) return;

    // Fecha de Argentina (todayKey), no new Date() cruda del dispositivo —
    // si el reloj/huso del celular estaba mal, este fetch podía traer el
    // mes equivocado (mismo motivo que todayKey más arriba).
    const [tYear, tMonth] = todayKey.split('-').map(Number);

    const monthStart = new Date(tYear, tMonth - 1, 1);

    const monthEnd   = new Date(tYear, tMonth, 0);

    const mk = (d) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;

    

    const qMonth = query(

      fsCollection(db, `artifacts/${appId}/scheduledClasses`),

      where('studentId', '==', student.id),

      where('status', '==', 'scheduled'),

      where('classDate', '>=', mk(monthStart)),

      where('classDate', '<=', mk(monthEnd))

    );



   const unsub = onSnapshot(qMonth, async (snap) => {

      try {

        const rawClasses = snap.docs.map(d => ({ id: d.id, ...(d.data() || {}) }));

        const weekRange = getCurrentWeekRange();

        setAllMonthClasses(rawClasses); // Guardamos todas para el calendario



        // Lógica de filtrado para las TARJETAS (existente)

     let rows = rawClasses.filter(cls => {

    // Clases pagadas → siempre se muestran

    if (cls.isPaid === true) return true;

    

    // Clases de los primeros 8 días del mes → se muestran (regla anterior)

    try {

        const classDayOfMonth = new Date(cls.classDate + 'T12:00:00Z').getUTCDate();

        if (classDayOfMonth <= surchargeDay() - 1) return true;

    } catch (e) { /* ignorar */ }

    

    // Clases dentro de la semana actual (lunes a sábado) → se muestran

    if (cls.classDate >= weekRange.start && cls.classDate <= weekRange.end) return true;

    

    return false;

});



        // Los valores crudos guardados en studentType son en inglés
        // ('group'/'choir'/'individual'); este chequeo comparaba contra las
        // palabras en español y nunca coincidía, así que toda clase grupal o
        // coral cae acá como individual — también se acepta 'grupal'/'coral'
        // por si hay datos históricos guardados así.
        const normType = (t) => {
          const s = String(t || '').toLowerCase();
          if (s === 'group' || s === 'grupal') return 'grupal';
          if (s === 'choir' || s === 'coral' || s === 'harmony' || s.startsWith('armon')) return 'otras';
          return 'individual';
        };

const groups = { grupal: [], individual: [], otras: [] };

for (const r of rows) {

  const g = normType(r.studentType || r.classType);

  const isInCurrentWeek = r.classDate >= weekRange.start && r.classDate <= weekRange.end;

  // El servidor (confirmAttendance) acepta marcar desde una semana antes de
  // la clase hasta el día mismo — cualquier otro día, antes se ofrecía
  // "Marcar →" igual, lo que hacía fallar el pedido en silencio.
  const isToday = r.classDate === todayKey;
  const isTomorrow = r.classDate === tomorrowKey;
  const daysAhead = daysBetweenKeys(todayKey, r.classDate);
  const canMark = daysAhead >= 0 && daysAhead <= ATTENDANCE_WINDOW_DAYS;

  groups[g].push({

    id: r.id,

    date: r.classDate,

    time: r.startTime || '--:--',

    label: dayLabel(r.classDate),

    status: r.attendanceStatus || 'pending',
    attendanceCorrected: r.attendanceCorrected === true,

    isInCurrentWeek,   // ← nueva propiedad

    isToday,
    isTomorrow,
    canMark,

    topicLink: r.topicLink || null,

    realType: r.studentType || r.classType || 'individual'

});

        }

        for (const k of Object.keys(groups)) {

          groups[k].sort((a,b) => (a.date||'').localeCompare(b.date||''));

        }

        setMonthlyByType(groups);

        // "Abonadas"/"Restantes" tienen que reflejar el total real del mes,
        // no el subconjunto ya filtrado para la lista "Tus clases" (pagadas +
        // primeros 8 días + semana actual) — antes el número podía "subir
        // solo" con el correr de la semana sin que hubiera pasado nada, y no
        // servía para verificar que se facturó bien.
        const activeClasses = rawClasses.filter(c => c.status !== 'cancelled');

        const abon = activeClasses.length;

        const usadas = activeClasses.filter(r => isPresent(r.attendanceStatus) || isAbsent(r.attendanceStatus)).length;

        setAbonadas(abon);

        setRestantes(Math.max(abon - usadas, 0));

        const presentToday = rows.filter(r => r.classDate === todayKey && isPresent(r.attendanceStatus)).map(r => r.id);

        setFrozenIds(presentToday || []);

      } catch (e) { console.error('onSnapshot monthly classes', e); }

    });

    return () => unsub();

  }, [db, appId, student?.id, todayKey, tomorrowKey]);

  // Clases del mes SIGUIENTE, ya programadas aunque todavía no se pagaron —
  // solo para el calendario, así el alumno ve de antemano qué días tiene
  // sin necesidad de haber pagado ese mes todavía.
  React.useEffect(() => {
    if (!db || !appId || !student?.id) { setNextMonthClasses([]); return; }
    // Fecha de Argentina, no new Date() cruda del dispositivo (ver el
    // mismo fix en el fetch de "clases del mes" más arriba).
    const [tYear, tMonth] = todayKey.split('-').map(Number);
    const nmStart = new Date(tYear, tMonth, 1);
    const nmEnd   = new Date(tYear, tMonth + 1, 0);
    const mk = (d) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
    const qNext = query(
      fsCollection(db, `artifacts/${appId}/scheduledClasses`),
      where('studentId', '==', student.id),
      where('status', '==', 'scheduled'),
      where('classDate', '>=', mk(nmStart)),
      where('classDate', '<=', mk(nmEnd))
    );
    const unsub = onSnapshot(qNext, snap => {
      setNextMonthClasses(snap.docs.map(d => ({ id: d.id, ...(d.data() || {}) })));
    }, () => setNextMonthClasses([]));
    return () => unsub();
  }, [db, appId, student?.id, todayKey]);

// Abrir popup de eventos al iniciar sesión si hay eventos no confirmados

React.useEffect(() => {

  if (!student?.id) return;

  const checkPendingEvents = async () => {

    try {

      // Fecha de Argentina -- toISOString() da la fecha en UTC, que ya es
      // "mañana" entre las 21:00 y la medianoche hora Argentina, haciendo
      // que un evento de mañana apareciera como si fuera de hoy desde esa
      // hora en adelante.
      const today = getArgentinaDateKey();

      const q = query(

        fsCollection(db, `artifacts/${appId}/massEvents`),

        orderBy('createdAt', 'asc')

      );

      const snap = await getDocs(q);

      let hasPending = false;

      for (const docSnap of snap.docs) {

        const eventId = docSnap.id;

        // Cargar opciones del evento

        const optionsSnap = await getDocs(fsCollection(db, `artifacts/${appId}/massEvents/${eventId}/options`));

        // Verificar si hay alguna opción con fecha >= hoy

        const hasFutureOption = optionsSnap.docs.some(optDoc => {

          const opt = optDoc.data();

          return opt.date >= today;

        });

        if (!hasFutureOption) continue;

        

        const attendeeRef = doc(db, `artifacts/${appId}/massEvents/${eventId}/attendees/${student.id}`);

        const attendeeSnap = await getDoc(attendeeRef);

        // ✅ SOLO considerar pendiente si el alumno FUE ASIGNADO al evento (existe attendee) Y no confirmó

        if (attendeeSnap.exists() && attendeeSnap.data().confirmed !== true) {

          hasPending = true;

          break;

        }

      }

      if (hasPending) setShowEventPopup(true);

    } catch (e) {

      console.warn("Error checking pending events", e);

    }

  };

  checkPendingEvents();

}, [student, db, appId]);

const renderCalendarGrid = () => {
  // Fecha de Argentina (todayKey), no new Date() cruda del dispositivo.
  const [tYear, tMonth] = todayKey.split('-').map(Number);
  const year  = new Date(tYear, (tMonth - 1) + calMonthOffset, 1).getFullYear();
  const month = new Date(tYear, (tMonth - 1) + calMonthOffset, 1).getMonth();
  // Mes actual → clases ya cargadas (allMonthClasses). Mes siguiente → el
  // fetch aparte que solo alimenta este calendario (nextMonthClasses), para
  // no tocar los filtros de "Tus clases"/estadísticas del mes actual.
  const classesSource = calMonthOffset === 0 ? allMonthClasses : nextMonthClasses;

  // Construir semanas del mes
  const firstDay  = new Date(year, month, 1);
  const lastDay   = new Date(year, month + 1, 0);
  const startOffset = (firstDay.getDay() + 6) % 7; // Monday=0

  const allDays = [];
  for (let i = 0; i < startOffset; i++) allDays.push(null); // blanks
  for (let d = 1; d <= lastDay.getDate(); d++) allDays.push(d);
  while (allDays.length % 7 !== 0) allDays.push(null);

  const weeks = [];
  for (let i = 0; i < allDays.length; i += 7) weeks.push(allDays.slice(i, i + 7));

  const monthLabel = firstDay.toLocaleDateString('es-AR', { month: 'long', year: 'numeric' });
  const DAY_NAMES  = ['L','M','M','J','V','S','D'];

  if (newLook) {
    const WD = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
    const typeEsCal = (t) => { const x = String(t || '').toLowerCase(); return x.startsWith('harm') || x.startsWith('armon') ? 'Armonía' : (x === 'choir' || x.startsWith('cor')) ? 'Coral' : (x === 'group' || x.startsWith('grup')) ? 'Grupal' : 'Individual'; };
    const infoFor = (day) => {
      const dateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const cls = classesSource.filter(c => c.classDate === dateStr && c.status !== 'cancelled')
        .sort((a, b) => String(a.startTime).localeCompare(String(b.startTime)));
      const blocked = blockedSlots.find(b => b.date === dateStr && (b.isAllDay !== false));
      const isToday = dateStr === todayKey;
      const isPast = dateStr < todayKey;
      let kind = 'none', label = '';
      if (blocked) { kind = 'off'; label = (blocked.reason || 'Sin clases').split(/[\s,.(]/)[0] || 'Sin clases'; }
      else if (cls.length) {
        const pres = cls.every(c => isPresent(c.attendanceStatus));
        const abs = cls.some(c => isAbsent(c.attendanceStatus));
        const unpaid = cls.every(c => c.isPaid !== true);
        kind = pres ? 'ok' : abs ? 'no' : (isPast ? 'pending' : unpaid ? 'unpaid' : 'class');
        label = pres ? 'Fuiste' : abs ? 'Faltaste' : cls.length > 1 ? `${cls.length} clases` : (cls[0].startTime || 'Clase');
      }
      const d = new Date(dateStr + 'T12:00:00');
      const head = `${WD[d.getDay()]} ${day}/${month + 1}`;
      let text;
      if (blocked) text = `${head} · No hay clases${blocked.reason ? ` (${blocked.reason})` : ''}.`;
      else if (cls.length) text = `${head} · ` + cls.map(c => {
        const st = isPresent(c.attendanceStatus) ? 'Fuiste' : isAbsent(c.attendanceStatus) ? 'Faltaste' : c.isPaid === true ? 'Paga' : 'Todavía sin pagar';
        return `Clase ${c.startTime || ''} · ${typeEsCal(c.studentType || c.classType)} · ${st}`;
      }).join(' — ') + '.';
      else text = `${head} · ${isToday ? 'Hoy no tenés clase.' : 'Sin clase.'}`;
      return { dateStr, kind, label, isToday, isPast, text };
    };
    const STYLE = {
      class:   { cell: 'bg-[#993556] text-white', pill: 'bg-white/25 text-white' },
      unpaid:  { cell: 'bg-amber-300 text-amber-950', pill: 'bg-white/70 text-amber-950' },
      ok:      { cell: 'bg-green-600 text-white', pill: 'bg-white/25 text-white' },
      no:      { cell: 'bg-red-500 text-white', pill: 'bg-white/25 text-white' },
      pending: { cell: 'bg-gray-200 text-gray-700', pill: 'bg-white text-gray-600' },
      off:     { cell: 'bg-gray-300 text-gray-600 bg-[repeating-linear-gradient(135deg,rgba(255,255,255,.35)_0_4px,transparent_4px_8px)]', pill: 'bg-white/60 text-gray-700' },
      none:    { cell: 'bg-[#faf7f5] text-gray-500', pill: '' },
    };
    const selDay = calSelected && calSelected.startsWith(`${year}-${String(month + 1).padStart(2, '0')}`) ? Number(calSelected.slice(8, 10)) : null;
    const tDay = todayKey.startsWith(`${year}-${String(month + 1).padStart(2, '0')}`) ? Number(todayKey.slice(8, 10)) : null;
    const shownDay = selDay || tDay;
    const shown = shownDay ? infoFor(shownDay) : null;
    return (
      <div className="mb-2">
        <div className="flex items-center justify-between mb-3">
          <button type="button" onClick={() => { setCalMonthOffset(0); setCalSelected(null); }} disabled={calMonthOffset === 0}
            className="w-9 h-9 flex items-center justify-center rounded-full text-gray-700 hover:bg-gray-100 disabled:opacity-0 disabled:pointer-events-none transition text-xl">‹</button>
          <p className="text-base font-semibold text-gray-900 capitalize">{monthLabel}</p>
          <button type="button" onClick={() => { setCalMonthOffset(1); setCalSelected(null); }} disabled={calMonthOffset === 1}
            className="w-9 h-9 flex items-center justify-center rounded-full text-gray-700 hover:bg-gray-100 disabled:opacity-0 disabled:pointer-events-none transition text-xl">›</button>
        </div>
        <div className="grid grid-cols-7 gap-[3px] mb-1">
          {DAY_NAMES.map((d, i) => <div key={i} className="text-center text-[11px] font-semibold text-gray-400">{d}</div>)}
        </div>
        <div className="grid grid-cols-7 gap-[3px]">
          {allDays.map((day, i) => {
            if (!day) return <div key={i} />;
            const info = infoFor(day);
            const st = STYLE[info.kind];
            const sel = shownDay === day;
            return (
              <button key={i} type="button" onClick={() => setCalSelected(info.dateStr)}
                className={`relative h-[58px] rounded-xl flex flex-col items-center justify-start pt-1.5 gap-1 transition ${st.cell}
                  ${info.isToday ? 'ring-[3px] ring-gray-900 ring-offset-1 ring-offset-white' : ''}
                  ${sel && !info.isToday ? 'ring-2 ring-gray-400' : ''}
                  ${info.kind === 'none' && info.isPast ? 'opacity-50' : ''}`}>
                <span className={`text-[13px] leading-none ${info.kind === 'none' ? '' : 'font-semibold'}`}>{day}</span>
                {info.isToday && info.kind === 'none'
                  ? <span className="text-[10px] leading-none font-bold px-1.5 py-[3px] rounded-md bg-gray-900 text-white">Hoy</span>
                  : info.label && <span className={`text-[10px] leading-none font-semibold px-1 py-[3px] rounded-md max-w-full truncate ${st.pill}`}>{info.label}</span>}
                {info.kind === 'unpaid' && <span className="text-[8px] leading-none font-bold uppercase tracking-wide">a pagar</span>}
              </button>
            );
          })}
        </div>
        {shown && (
          <div className="mt-3 rounded-2xl bg-[#faf7f5] px-3.5 py-3 text-[13px] text-gray-800">
            {shown.isToday && <span className="font-bold">Hoy · </span>}{shown.text}
          </div>
        )}
        <div className="flex flex-wrap gap-x-3 gap-y-1.5 mt-3 text-[11px] text-gray-600">
          {[['bg-[#993556]', 'Clase'], ['bg-amber-300', 'A pagar'], ['bg-green-600', 'Fuiste'], ['bg-red-500', 'Faltaste'], ['bg-gray-300', 'Sin clases']].map(([c, l]) => (
            <span key={l} className="flex items-center gap-1.5"><span className={`w-3 h-3 rounded ${c}`} />{l}</span>
          ))}
          <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded ring-2 ring-gray-900" />Hoy</span>
        </div>
      </div>
    );
  }

  return (
    <div className="mb-4">
      {/* Header + navegación mes actual / siguiente */}
      <div className="flex items-center justify-between mb-3">
        <button type="button" onClick={() => setCalMonthOffset(0)} disabled={calMonthOffset === 0}
          className="w-7 h-7 flex items-center justify-center rounded-full text-gray-400 hover:bg-gray-100 disabled:opacity-0 disabled:pointer-events-none transition">
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7"/></svg>
        </button>
        <p className="font-display italic text-sm text-gray-500 capitalize">{monthLabel}</p>
        <button type="button" onClick={() => setCalMonthOffset(1)} disabled={calMonthOffset === 1}
          className="w-7 h-7 flex items-center justify-center rounded-full text-gray-400 hover:bg-gray-100 disabled:opacity-0 disabled:pointer-events-none transition">
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7"/></svg>
        </button>
      </div>

      {/* Encabezados de columna */}
      <div className="grid grid-cols-7 mb-1">
        {DAY_NAMES.map((d, i) => (
          <div key={i} className="text-center text-[10px] font-bold text-gray-300">{d}</div>
        ))}
      </div>

      {/* Semanas */}
      <div className="space-y-1">
        {weeks.map((week, wi) => (
          <div key={wi} className="grid grid-cols-7">
            {week.map((day, di) => {
              if (!day) return <div key={di}/>;

              const dateStr  = `${year}-${String(month+1).padStart(2,'0')}-${String(day).padStart(2,'0')}`;
              // Antes esto tomaba una sola clase del día (allMonthClasses.find)
              // — si el alumno tenía dos clases el mismo día, el puntito solo
              // reflejaba el estado de una de las dos. Ahora mira todas las
              // clases reales (sin contar canceladas) y muestra ausente si
              // falta a alguna, y un contador chico si hay más de una.
              const classesForDay = classesSource.filter(c => c.classDate === dateStr && c.status !== 'cancelled');
              const blocked  = blockedSlots.find(b => b.date === dateStr);
              const isToday  = dateStr === todayKey;
              const hasClass = classesForDay.length > 0 && !blocked;
              const present  = hasClass && classesForDay.every(c => isPresent(c.attendanceStatus));
              const absent   = hasClass && classesForDay.some(c => isAbsent(c.attendanceStatus));
              // Ninguna de las clases de ese día está pagada todavía — se
              // muestra distinto para que se note que es un día ya
              // programado pero sin abonar (típico del mes siguiente, antes
              // de pagar la cuota).
              const unpaid   = hasClass && !present && !absent && classesForDay.every(c => c.isPaid !== true);
              const multi    = classesForDay.length > 1;

              // Días sin clase y sin hoy → número muy tenue
              if (!hasClass && !isToday && !blocked) {
                return (
                  <div key={di} className="flex items-center justify-center" style={{ height: 32 }}>
                    <span className="text-[11px] text-gray-200 select-none">{day}</span>
                  </div>
                );
              }

              return (
                <div key={di} className="relative flex items-center justify-center" style={{ height: 32 }}>
                  <div className={`w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-bold select-none
                    ${blocked  ? 'bg-rose-100 text-rose-400 ring-1 ring-rose-200' :
                      present  ? 'bg-green-500 text-white shadow-sm' :
                      absent   ? 'bg-red-400   text-white shadow-sm' :
                      isToday  ? 'bg-rose-600  text-white shadow-sm ring-2 ring-rose-300' :
                      unpaid   ? 'bg-blue-50   text-blue-600 ring-1 ring-blue-200' :
                      hasClass ? 'bg-amber-100 text-amber-800 ring-1 ring-amber-300' :
                      'bg-gray-100 text-gray-500'}`}>
                    {day}
                  </div>
                  {multi && (
                    <span className="absolute top-0 right-0 w-3.5 h-3.5 rounded-full bg-white ring-1 ring-gray-200 text-[8px] font-bold text-gray-500 flex items-center justify-center">
                      {classesForDay.length}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>

      {/* Leyenda compacta */}
      <div className="flex items-center gap-3 mt-3 flex-wrap">
        {[
          { color: 'bg-green-500', label: 'Presente' },
          { color: 'bg-amber-200 ring-1 ring-amber-300', label: 'Clase' },
          { color: 'bg-blue-50 ring-1 ring-blue-200', label: 'Sin pagar' },
          { color: 'bg-red-400', label: 'Ausente' },
        ].map(l => (
          <div key={l.label} className="flex items-center gap-1">
            <div className={`w-2.5 h-2.5 rounded-full ${l.color}`}/>
            <span className="text-[10px] text-gray-400">{l.label}</span>
          </div>
        ))}
      </div>
    </div>
  );

};

  const showGracePeriodNotice = !hasPaidThisMonth && (Number(todayKey.slice(8, 10)) <= surchargeDay() - 1) && (monthlyByType.individual?.length > 0 || monthlyByType.grupal?.length > 0 || monthlyByType.otras?.length > 0);



  return (
    <>
      {/* Banner de actualización (fijo arriba de todo) */}
      <div className="fixed top-0 left-0 right-0 z-[1000]" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
        <UpdateBanner />
      </div>

      {/* Pull-to-refresh overlay */}
      {refreshing && (
        <div className="fixed inset-0 z-[999] bg-white/95 flex flex-col items-center justify-center gap-3">
          <svg className="w-10 h-10 text-rose-500 animate-spin" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/>
          </svg>
          <p className="text-sm text-gray-500 font-medium">Actualizando...</p>
        </div>
      )}
      {(pullDist > 10 || refreshing) && (
        <div className="fixed top-0 left-0 right-0 z-50 flex justify-center"
          style={{ transform: `translateY(${refreshing ? 48 : pullDist - 12}px)`, transition: refreshing ? 'transform 0.2s' : 'none' }}>
          <div className="w-9 h-9 rounded-full bg-white shadow-lg border border-rose-100 flex items-center justify-center">
            <svg className={`w-5 h-5 text-rose-500 ${refreshing ? 'animate-spin' : ''}`}
              style={{ transform: refreshing ? '' : `rotate(${pullDist * 3.5}deg)` }}
              fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/>
            </svg>
          </div>
        </div>
      )}

      {/* ══ ¿SOS VOS? — confirmación en dispositivo compartido ══ */}
      {!student && !refreshing && pendingAutoStudent && (
        <div className="min-h-screen bg-gradient-to-br from-rose-950 via-rose-800 to-pink-700 flex items-center justify-center px-4"
          style={{ paddingTop: 'max(1.5rem, calc(env(safe-area-inset-top) + 1rem))' }}>
          <div className="bg-white rounded-3xl shadow-xl p-6 max-w-sm w-full text-center space-y-4">
            <div className="w-16 h-16 rounded-full bg-rose-50 mx-auto overflow-hidden flex items-center justify-center">
              {pendingAutoStudent.photoURL
                ? <img src={pendingAutoStudent.photoURL} alt="" className="w-full h-full object-cover object-top" />
                : <svg className="w-7 h-7 text-rose-300" fill="none" stroke="currentColor" strokeWidth={1.6} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"/></svg>}
            </div>
            <div>
              <p className="text-gray-400 text-sm">¿Sos vos,</p>
              <h2 className="font-display font-semibold text-xl text-gray-900">{pendingAutoStudent.name || pendingAutoStudent.fullName}?</h2>
            </div>
            <button onClick={confirmAutoStudent}
              className="w-full py-3.5 rounded-2xl bg-gradient-to-r from-rose-600 to-pink-500 text-white font-bold shadow-lg active:scale-[0.98] transition-all">
              Sí, soy yo
            </button>
            <button onClick={rejectAutoStudent}
              className="text-xs font-semibold text-gray-400 hover:text-gray-600 transition">No, cambiar de usuario</button>
          </div>
        </div>
      )}

      {/* ══ LOGIN ══ */}
      {!student && !refreshing && !pendingAutoStudent && (
        <div className="min-h-screen bg-gradient-to-br from-rose-950 via-rose-800 to-pink-700 flex flex-col items-center justify-center p-6"
          style={{ paddingTop: 'max(1.5rem, calc(env(safe-area-inset-top) + 1rem))' }}>
          <div className="w-full max-w-sm">
            <div className="text-center mb-8">
              <img src={isHolidayLogoOn() ? '/logo-navidad-blanco.png' : LOGO_URL} alt="Logo" className="h-20 w-auto mx-auto mb-4" style={isHolidayLogoOn() ? undefined : { filter: 'brightness(0) invert(1)', opacity: 0.9 }} onError={e => { e.currentTarget.style.display = 'none'; }} />
              <h1 className="text-white font-black text-2xl tracking-tight">Estudio de Canto</h1>
              <p className="text-rose-300 text-sm mt-1">Sandra Paloschi</p>
            </div>
            <div className="bg-white rounded-3xl p-7 shadow-2xl shadow-rose-900/30">
              <h2 className="text-gray-900 font-black text-lg mb-0.5">Bienvenida/o</h2>
              <p className="text-gray-400 text-sm mb-6">Ingresá tu DNI para acceder</p>
              <div className="space-y-4">
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-widest text-gray-400 mb-1.5">Número de DNI</label>
                  <input
                    id="dni-input"
                    value={String(dniInput || '').replace(/\B(?=(\d{3})+(?!\d))/g, '.')}
                    onChange={(e) => { setDniInput(onlyDigits(e.target.value).slice(0, 8)); setNeedsPin(false); setPinInput(''); }}
                    onKeyDown={(e) => e.key === 'Enter' && continuar()}
                    placeholder="Ej: 38.123.456"
                    inputMode="numeric"
                    autoComplete="off"
                    className="w-full px-4 py-3.5 rounded-2xl border border-gray-200 bg-gray-50 focus:bg-white focus:border-rose-400 focus:ring-2 focus:ring-rose-100 outline-none text-gray-900 font-medium transition text-xl text-center tracking-widest"
                  />
                </div>
                {needsPin && (
                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-widest text-gray-400 mb-1.5">PIN</label>
                    <input
                      id="pin-input"
                      value={pinInput}
                      onChange={(e) => setPinInput(onlyDigits(e.target.value).slice(0, 4))}
                      onKeyDown={(e) => e.key === 'Enter' && continuar()}
                      placeholder="••••"
                      inputMode="numeric"
                      autoComplete="off"
                      autoFocus
                      className="w-full px-4 py-3.5 rounded-2xl border border-gray-200 bg-gray-50 focus:bg-white focus:border-rose-400 focus:ring-2 focus:ring-rose-100 outline-none text-gray-900 font-medium transition text-xl text-center tracking-[0.5em]"
                    />
                  </div>
                )}
                {secureNotice && !status?.msg && (
                  <p className="text-rose-700 bg-rose-50 border border-rose-100 rounded-xl px-3 py-2 text-sm font-medium">{secureNotice}</p>
                )}
                {status?.msg && status.msg !== 'Completá tu DNI para ingresar.' && (
                  <p className="text-red-500 text-sm font-medium">{status.msg}</p>
                )}
                <button type="button" onClick={continuar} disabled={saving || onlyDigits(dniInput).length < 7}
                  className="w-full py-4 rounded-2xl bg-gradient-to-r from-rose-600 to-pink-500 text-white font-bold text-base shadow-lg hover:shadow-rose-300/40 active:scale-[0.98] transition-all disabled:opacity-60 flex items-center justify-center gap-2">
                  {saving
                    ? <><svg className="w-5 h-5 animate-spin" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/></svg>Buscando...</>
                    : <>Entrar <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M13 7l5 5m0 0l-5 5m5-5H6"/></svg></>
                  }
                </button>
                <a href="https://wa.me/5492216141254?text=Hola%20Sandra%2C%20no%20puedo%20entrar%20a%20la%20app%20del%20estudio"
                  target="_blank" rel="noopener noreferrer"
                  className="flex items-center justify-center gap-2 pt-1 text-sm text-gray-500 hover:text-gray-800">
                  <span className="text-base">💬</span> ¿No podés entrar? Escribile a Sandra
                </a>
                <p className="text-[10px] text-gray-300 text-center">Versión {APP_BUILD}</p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ══ APP ══ */}
      {forcedStudent && student && (
        <div className="bg-amber-400 text-amber-950 px-4 py-2 flex items-center gap-3 text-xs font-bold sticky top-0 z-[60]"
          style={{ paddingTop: 'max(0.5rem, env(safe-area-inset-top))' }}>
          <span className="flex-1">👁️ Vista previa — viendo como {student.name || student.fullName}</span>
          <button onClick={() => setPreviewNewLook(v => !v)}
            className="bg-white/60 text-amber-950 px-2.5 py-1 rounded-lg hover:bg-white transition">{previewNewLook ? 'Diseño nuevo ✓' : 'Diseño actual'}</button>
          <button onClick={() => onExitPreview && onExitPreview()}
            className="bg-amber-950 text-white px-3 py-1 rounded-lg hover:bg-amber-900 transition">Salir</button>
        </div>
      )}

      {student && !student.photoURL && (
        <div className="min-h-screen bg-gradient-to-br from-rose-950 via-rose-800 to-pink-700 flex items-center justify-center px-4"
          style={{ paddingTop: 'max(1.5rem, calc(env(safe-area-inset-top) + 1rem))' }}>
          <div className="bg-white rounded-3xl shadow-xl p-6 max-w-sm w-full text-center space-y-3">
            <p className="text-3xl">📸</p>
            <h2 className="font-display font-semibold text-lg text-gray-900">¡Sumá tu foto de perfil!</h2>
            <p className="text-sm text-gray-500">Para continuar necesitamos una foto tuya — así Sandra puede reconocerte. Es obligatoria para usar la app.</p>
            <ProfilePictureUploader db={db} appId={appId} student={student} setStudent={setStudent} />
            {!forcedStudent && <button onClick={cambiarUsuario}
              className="text-xs font-semibold text-gray-400 hover:text-gray-600 transition">Cambiar usuario</button>}
          </div>
        </div>
      )}

      {student && student.photoURL && (
        <div className={`min-h-screen ${newLook ? 'bg-[#faf7f5]' : 'bg-gray-50'} font-body text-gray-900 flex flex-col`}>

          {newLook && (
            <div className="sticky top-0 z-40 bg-[#993556] text-white px-4 pb-3.5 flex items-center gap-3.5"
              style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 22px)' }}>
              <ProfilePictureUploader db={db} appId={appId} student={student} setStudent={setStudent} size="sm" ringClassName="!h-14 !w-14 border-[3px] border-white/90" />
              <div className="flex-1 min-w-0">
                <p className="text-[20px] font-semibold leading-tight truncate">Hola, {capitalize((student.name || '').trim().split(' ')[0])}</p>
                <p className="text-[13px] text-white/80 mt-0.5 truncate">{capitalize(new Date(todayKey + 'T12:00:00').toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' }).replace(',', ''))}</p>
              </div>
              {isHolidayLogoOn() && <img src="/logo-navidad-blanco.png" alt="" className="h-10 w-auto flex-shrink-0 opacity-95" />}
              {hasPaidThisMonth
                ? <span className="text-[11px] font-semibold text-white bg-white/20 px-2.5 py-1 rounded-full whitespace-nowrap flex-shrink-0">Al día</span>
                : publicTotalToday > 0
                  ? <button onClick={() => setActiveTab('pagos')} className="text-[11px] font-semibold text-[#72243E] bg-white px-2.5 py-1 rounded-full whitespace-nowrap flex-shrink-0">A pagar</button>
                  : null}
            </div>
          )}

          {!newLook && (<>
          {/* Header */}
          <div className="bg-gradient-to-r from-rose-700 to-pink-600 px-4 pb-3 flex-shrink-0"
            style={{ paddingTop: 'max(3rem, calc(env(safe-area-inset-top) + 0.75rem))' }}>
            <div className="flex items-center gap-3">
              <UpdateButton className="!bg-white/10 !border-white/20 !text-rose-100 hover:!bg-white/20 flex-shrink-0" />
              <ProfilePictureUploader db={db} appId={appId} student={student} setStudent={setStudent} size="sm" ringClassName="border-2 border-white/80" />
              <div className="flex-1 min-w-0">
                <p className="font-display italic text-white text-lg truncate leading-tight">{student.name}</p>
                <p className="font-ticket text-[10px] text-rose-200 tracking-[0.15em] uppercase mt-0.5">Hoy · {hoyStr}</p>
              </div>
            </div>
            <div className="flex items-center justify-between mt-3 pt-2.5 border-t border-white/15">
              {hasPaidThisMonth
                ? <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-green-700 bg-white/95 px-2.5 py-1 rounded-full whitespace-nowrap">
                    <svg className="w-3 h-3" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7"/></svg>
                    Al día
                  </span>
                : publicTotalToday > 0
                  ? <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-white bg-white/20 border border-white/30 px-2.5 py-1 rounded-full whitespace-nowrap animate-pulse">
                      <svg className="w-3 h-3" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/></svg>
                      Debe
                    </span>
                  : <span />}
              {!forcedStudent && <button onClick={cambiarUsuario}
                className="text-[11px] font-medium text-rose-200 hover:text-white transition whitespace-nowrap flex-shrink-0">
                Cambiar usuario
              </button>}
            </div>
          </div>

          {/* Tab bar debajo del header */}
          <div className="bg-white border-b border-gray-100 flex flex-shrink-0">
            {withVideoTab([
              { id: 'inicio',       label: 'Inicio',       d: 'M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6' },
              { id: 'clases',       label: 'Clases',       d: 'M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z' },
              { id: 'pagos',        label: 'Pagos',        d: 'M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z' },
              { id: 'herramientas', label: 'Útiles', d: 'M9 19V6l12-3v13M9 19c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zm12-3c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2z' },
              { id: 'mensajes',     label: 'Mensajes',     d: 'M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z' },
            ]).map(tab => (
              <button key={tab.id} onClick={() => setActiveTab(tab.id)}
                className={`flex-1 flex flex-col items-center gap-0.5 py-2 transition-colors border-b-2 ${activeTab === tab.id ? 'border-rose-500 text-rose-600' : 'border-transparent text-gray-400'}`}>
                <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={activeTab === tab.id ? 2.5 : 1.8} viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d={tab.d}/>
                </svg>
                <span className="text-[9px] font-bold leading-none">{tab.label}</span>
              </button>
            ))}
          </div>

          </>)}

          {/* Contenido scrollable */}
          <div className="flex-1 overflow-y-auto">
            <div className={`max-w-md mx-auto px-4 py-3 space-y-3 ${newLook ? 'pb-28' : ''}`}>

          {!isOnline && (
            <div className="bg-gray-100 border border-gray-200 rounded-xl p-3 flex items-center gap-2.5">
              <span className="text-lg flex-shrink-0">📡</span>
              <div>
                <p className="text-xs font-bold text-gray-700">Sin conexión</p>
                <p className="text-[11px] text-gray-500">Algunas cosas pueden no cargar hasta que vuelvas a tener señal.</p>
              </div>
            </div>
          )}

          {paymentsLoadError && (
            <div className="bg-red-50 border border-red-300 rounded-xl p-3">
              <p className="text-xs font-bold text-red-800">No pudimos cargar tus pagos</p>
              <p className="text-[11px] text-red-600 mt-0.5">Deslizá hacia abajo para actualizar. Si sigue igual, avisale a Sandra.</p>
              <details className="mt-1"><summary className="text-[10px] text-red-400 cursor-pointer">Detalle técnico</summary>
                <p className="text-[10px] text-red-500 mt-0.5 font-mono break-all">{paymentsLoadError}</p>
              </details>
            </div>
          )}

          {/* ════════ TAB: INICIO ════════ */}
          {activeTab === 'inicio' && (() => {
            const aplicaRecargo = publicSurchargeApplies;
            // Antes salía de monthlyByType (el subconjunto ya filtrado para
            // la lista "Tus clases"): "Próxima clase" podía no aparecer si
            // caía fuera de los primeros 8 días/semana actual, y las stats
            // del mes (Abonadas, % de asistencia, barras) no reflejaban el
            // total real. Ahora sale de allMonthClasses, el set completo del
            // mes que ya se usa para el calendario.
            const allClasses = (allMonthClasses || [])
              .filter(c => c.status !== 'cancelled')
              .map(c => ({
                id: c.id,
                date: c.classDate,
                time: c.startTime || '--:--',
                status: c.attendanceStatus || 'pending',
                realType: c.studentType || c.classType || 'individual',
              }));
            const now = new Date();
            // -03:00 explícito (Argentina no tiene horario de verano desde
            // 2009) en vez de dejar que new Date() interprete la hora con el
            // huso horario del dispositivo -- si el celular tiene otro huso
            // configurado, "próxima clase" podía calcularse mal aunque el
            // reloj en sí estuviera bien.
            // Incluye el mes siguiente: a fin de mes la próxima clase ya es del
            // mes que viene (antes desaparecía los últimos días del mes).
            const nextPool = [
              ...allClasses,
              ...(nextMonthClasses || []).filter(c => c.status !== 'cancelled').map(c => ({
                id: c.id, date: c.classDate, time: c.startTime || '--:--',
                status: c.attendanceStatus || 'pending', realType: c.studentType || c.classType || 'individual',
              })),
            ];
            const next = nextPool
              .map(c => { try { return { ...c, __dt: new Date(`${c.date}T${c.time || '00:00'}:00-03:00`) }; } catch { return null; } })
              .filter(Boolean).filter(c => c.__dt > now && !isPresent(c.status) && !isAbsent(c.status))
              .sort((a, b) => a.__dt - b.__dt)[0];
            const totalMes = allClasses.length;
            const asistidas = allClasses.filter(c => isPresent(c.status)).length;
            const ausentes  = allClasses.filter(c => isAbsent(c.status)).length;
            // Sobre las clases que ya pasaron (no las que faltan del mes).
            const pasadasMes = allClasses.filter(c => c.date <= todayKey).length;
            const pct = pasadasMes > 0 ? Math.round((asistidas / pasadasMes) * 100) : 0;
            // Comparación de fechas como texto (todayKey ya es la fecha de
            // Argentina) -- evita reconstruir un Date local que dependa del
            // huso del dispositivo solo para comparar días calendario.
            const sinMarcar = allClasses.filter(c => c.date < todayKey && !isPresent(c.status) && !isAbsent(c.status));

            const showPaid = hasPaidThisMonth;
            const showDue = !hasPaidThisMonth && publicTotalToday > 0;
            const showCta = publicTotalToday > 0;
            const showNext = !!next;
            const showStats = totalMes > 0;
            const showSinMarcar = sinMarcar.length > 0;
            const hayAlgo = showPaid || showDue || showCta || showNext || showStats || showSinMarcar;

            let isToday = false, isTomorrow = false, ds = '', label = null;
            if (next) {
              isToday = next.date === todayKey;
              isTomorrow = next.date === tomorrowKey;
              ds = next.__dt.toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' });
              label = isToday ? '¡Hoy!' : isTomorrow ? 'Mañana' : null;
            }

            const eqBars = allClasses
              .slice()
              .sort((a, b) => a.__dt - b.__dt)
              .map(c => isPresent(c.status) ? 1 : isAbsent(c.status) ? 0.32 : 0.14);

            const typeEs = (t) => { const x = String(t || '').toLowerCase(); return x.startsWith('harm') || x.startsWith('armon') ? 'Armonía' : (x === 'choir' || x.startsWith('cor')) ? 'Coral' : (x === 'group' || x.startsWith('grup')) ? 'Grupal' : 'Individual'; };
            const heroDays = next ? daysBetweenKeys(todayKey, next.date) : null;
            const heroCanMark = next && heroDays >= 0 && heroDays <= ATTENDANCE_WINDOW_DAYS;
            const heroDone = next && (frozenIds || []).includes(next.id);
            // Detalle de lo que se debe (mismo cálculo que el cartel "Cuota pendiente").
            const debtNow = new Date(todayKey + 'T12:00:00');
            const debtItemsAll = [
              ...currentMonthUnpaidPackages.map(pkg => ({ label: 'Abono mensual', amount: withSurcharge(Number(pkg.amount ?? pkg.monto ?? pkg.total ?? 0), pkg.periodStartDate, debtNow).amount })),
              ...unpaidClasses.map(cls => ({ label: `Clase suelta · ${dayLabel(cls.classDate)}`, amount: withSurcharge(Number(cls.price ?? cls.amount ?? 0), cls.classDate, debtNow).amount })),
              ...unpaidFlexCredits.map(fc => {
                const total = fc.amount || 0;
                const mpc = fc.montoPorClase || (fc.clasesTotal ? Math.round(total / fc.clasesTotal) : total);
                return { label: 'Abono flexible', amount: withSurcharge(Math.max(total - (fc.clasesPagadas || 0) * mpc, 0), fc.periodStartDate, debtNow).amount };
              }),
            ].filter(it => it.amount > 0);
            const heroWhen = !next ? '' : isToday ? 'Hoy' : isTomorrow ? 'Mañana' : (() => {
              const d = next.__dt; const wd = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'][new Date(next.date + 'T12:00:00').getDay()];
              return `${wd} ${Number(next.date.slice(8, 10))}/${Number(next.date.slice(5, 7))}`;
            })();

            return <div className="space-y-3">

              {/* Videos y fotos de la muestra (solo si hay material publicado) */}
              <NewVideosCard rows={myVideos} onOpen={(id) => { setActiveTab('videos'); setOpenVideoId(id); try { window.scrollTo({ top: 0 }); } catch {} }} />

              <StudentMuestraCards db={db} appId={appId} studentId={student?.id} preview={!!forcedStudent} />

              {/* Inscripción al ciclo siguiente (solo si hay una activa) */}
              <EnrollmentStudentCard db={db} appId={appId} student={student} preview={!!forcedStudent} showToast={(t, k) => showToast(t, k === 'error' ? 'error' : 'success', 3000)} />

              {/* Diseño nuevo: tu próxima clase primero, con Voy / No puedo */}
              {newLook && showNext && (
                <div className="rounded-3xl bg-[#993556] text-white p-5">
                  <p className="text-[11px] uppercase tracking-[0.12em] text-white/70 font-semibold">Tu próxima clase</p>
                  <p className="text-2xl font-semibold mt-1">{heroWhen} · {next.time}</p>
                  <p className="text-sm text-white/80 mt-0.5">{(isToday || isTomorrow) ? `${capitalize(ds)} · ` : ''}Clase {typeEs(next.realType).toLowerCase()}</p>
                  {heroDone ? (
                    <p className="mt-4 text-sm bg-white/15 rounded-xl px-3 py-2.5">Listo, Sandra ya sabe tu respuesta. ¡Gracias!</p>
                  ) : heroCanMark ? (
                    <div className="flex gap-2 mt-4">
                      <button disabled={saving} onClick={() => markAttendance(next.id, 'presente')}
                        className="flex-1 py-3 rounded-2xl bg-white text-[#72243E] font-semibold text-sm active:scale-[0.98] transition disabled:opacity-60">
                        {pendingAttendanceAction === 'presente' ? 'Enviando…' : 'Voy'}
                      </button>
                      <button disabled={saving} onClick={() => markAttendance(next.id, 'ausente')}
                        className="flex-1 py-3 rounded-2xl bg-white/15 text-white font-semibold text-sm active:scale-[0.98] transition disabled:opacity-60">
                        {pendingAttendanceAction === 'ausente' ? 'Enviando…' : 'No puedo'}
                      </button>
                    </div>
                  ) : (
                    <p className="mt-3 text-xs text-white/70">Vas a poder confirmar si venís desde una semana antes.</p>
                  )}
                </div>
              )}

              {/* Banner pago */}
              {showPaid && (
                <div className="bg-white rounded-xl border border-green-100 p-4 flex items-center gap-3">
                  <div className="w-9 h-9 rounded-full bg-green-50 flex items-center justify-center flex-shrink-0">
                    <svg className="w-[18px] h-[18px] text-green-600" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7"/></svg>
                  </div>
                  <div><p className="font-display font-semibold text-green-800 text-sm">Cuota al día</p><p className="text-xs text-green-600 mt-0.5">{mesActualLabel} pagado. Gracias.</p></div>
                </div>
              )}
              {showDue && !newLook && (() => {
                // Antes el cartel sólo mostraba el total, sin decir de dónde
                // salía — un alumno con abono + una clase suelta sin pagar no
                // tenía forma de saber qué componía ese número sin
                // preguntarle a Sandra. Mismo cálculo ítem por ítem que ya usa
                // el total (utils/lateSurcharge.js).
                const now = new Date(todayKey + 'T12:00:00');
                const debtItems = [
                  ...currentMonthUnpaidPackages.map(pkg => {
                    const base = Number(pkg.amount ?? pkg.monto ?? pkg.total ?? 0);
                    return { label: 'Abono mensual', amount: withSurcharge(base, pkg.periodStartDate, now).amount };
                  }),
                  ...unpaidClasses.map(cls => {
                    const base = Number(cls.price ?? cls.amount ?? 0);
                    return { label: `Clase suelta · ${dayLabel(cls.classDate)}`, amount: withSurcharge(base, cls.classDate, now).amount };
                  }),
                  ...unpaidFlexCredits.map(fc => {
                    const total = fc.amount || 0;
                    const montoPorClase = fc.montoPorClase || (fc.clasesTotal ? Math.round(total / fc.clasesTotal) : total);
                    const base = Math.max(total - (fc.clasesPagadas || 0) * montoPorClase, 0);
                    return { label: 'Abono flexible', amount: withSurcharge(base, fc.periodStartDate, now).amount };
                  }),
                ];
                return (
                  <div className={`rounded-xl p-4 ${aplicaRecargo ? 'bg-red-50 border border-red-200' : 'bg-amber-50 border border-amber-200'}`}>
                    <div className="flex items-center gap-3">
                      <div className={`w-9 h-9 rounded-full flex items-center justify-center flex-shrink-0 ${aplicaRecargo ? 'bg-red-100' : 'bg-amber-100'}`}>
                        <svg className={`w-[18px] h-[18px] ${aplicaRecargo ? 'text-red-600' : 'text-amber-600'}`} fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/></svg>
                      </div>
                      <div className="flex-1">
                        <p className={`font-display font-semibold text-sm ${aplicaRecargo ? 'text-red-800' : 'text-amber-800'}`}>{aplicaRecargo ? `Cuota vencida — ${surchargePct()}% de recargo` : 'Cuota pendiente'}</p>
                        <p className={`text-xs mt-0.5 ${aplicaRecargo ? 'text-red-700' : 'text-amber-700'}`}>Total hoy: <strong className="font-ticket">${new Intl.NumberFormat('es-AR').format(publicTotalToday)}</strong></p>
                      </div>
                      {debtItems.length > 0 && (
                        <button onClick={() => setShowDebtDetail(v => !v)}
                          className={`text-[11px] font-bold underline flex-shrink-0 ${aplicaRecargo ? 'text-red-700' : 'text-amber-700'}`}>
                          {showDebtDetail ? 'Ocultar' : 'Ver detalle'}
                        </button>
                      )}
                    </div>
                    {showDebtDetail && debtItems.length > 0 && (
                      <div className={`mt-3 pt-3 border-t space-y-1.5 ${aplicaRecargo ? 'border-red-200' : 'border-amber-200'}`}>
                        {debtItems.map((it, i) => (
                          <div key={i} className={`flex items-center justify-between text-[11px] ${aplicaRecargo ? 'text-red-700' : 'text-amber-700'}`}>
                            <span>{it.label}</span>
                            <span className="font-ticket font-semibold">${new Intl.NumberFormat('es-AR').format(it.amount)}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}

              {!forcedStudent && <NotificationStatusBanner db={db} appId={appId} studentId={student?.id} showToast={showToast} />}

              {/* CTA pago — diseño nuevo: una sola tarjeta con monto, pasos y envío */}
              {showCta && newLook && (
                <MinimalReceiptUpload variant="v2" appId={appId} student={student} totalHoy={publicTotalToday}
                  aplicaRecargo={publicSurchargeApplies} receipts={receipts} debtItems={debtItemsAll}
                  title={debtItemsAll.length > 1 ? 'Total a pagar' : `Cuota de ${mesActualLabel.split(' ')[0].toLowerCase()}`} />
              )}
              {/* CTA pago */}
              {showCta && !newLook && (
                <div className="bg-white rounded-xl border border-gray-100 overflow-hidden">
                  <div className="bg-rose-600 text-white px-4 py-2.5 flex items-center gap-2">
                    <svg className="w-4 h-4 text-rose-100" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24"><rect x="2" y="5" width="20" height="14" rx="2.5"/><path strokeLinecap="round" d="M2 10h20"/></svg>
                    <p className="font-display font-semibold text-sm">Pagar mi cuota</p>
                  </div>
                  <MinimalReceiptUpload appId={appId} student={student} totalHoy={publicTotalToday} aplicaRecargo={publicSurchargeApplies} receipts={receipts} />
                </div>
              )}

              {/* Convocatorias / eventos masivos pendientes de confirmar */}
              <MassEventsStudentSection db={db} appId={appId} student={student} showMessage={(text, kind) => showToast(text, kind)} />

              {/* Muestras (entradas) y eventos confirmados -- antes vivían en
                  la pestaña Clases, donde quedaban escondidos; ahora se ven
                  apenas se entra al portal. */}
              <PublicTicketsSection db={db} appId={appId} student={student} v2={newLook} />
              <EventConfirmationPopup
                isOpen={showEventPopup}
                onClose={() => setShowEventPopup(false)}
                db={db}
                appId={appId}
                student={student}
                showMessage={showToast}
              />
              {!matriculaIsManual() && new Date().getMonth() + 1 === getBusinessRules().matriculaMonth && (
                <div className="rounded-xl border border-amber-300 bg-amber-50 p-4">
                  <p className="font-display font-semibold text-amber-900 text-sm">Matrícula Anual</p>
                  <p className="text-xs text-amber-800 mt-1">Para reservar tu vacante del año entrante se abona una matrícula única del {matriculaPct()}% de tu cuota mensual.</p>
                </div>
              )}
              <ConfirmedEventsSection db={db} appId={appId} student={student} />

              {/* Próxima clase — boleta de función */}
              {showNext && !newLook && (
                <div className="relative rounded-2xl border border-gray-100 shadow-md bg-white">
                  <div className={`rounded-t-2xl px-5 pt-4 pb-5 ${isToday ? 'bg-gradient-to-r from-rose-700 to-pink-600' : 'bg-white'}`}>
                    <div className="flex items-center justify-between">
                      <p className={`font-ticket text-[10px] tracking-[0.2em] uppercase ${isToday ? 'text-rose-200' : 'text-gray-400'}`}>
                        Próxima clase{label ? ` · ${label}` : ''}
                      </p>
                      <svg className={`w-4 h-4 flex-shrink-0 ${isToday ? 'text-rose-200' : 'text-gray-300'}`} fill="none" stroke="currentColor" strokeWidth={1.6} viewBox="0 0 24 24">
                        <circle cx="9" cy="18" r="3"/><path strokeLinecap="round" strokeLinejoin="round" d="M12 18V4l7 2v12"/>
                      </svg>
                    </div>
                    <p className={`font-display italic text-2xl mt-1.5 capitalize leading-snug ${isToday ? 'text-white' : 'text-gray-900'}`}>{ds}</p>
                  </div>

                  {/* Perforación */}
                  <div className="relative">
                    <div className="absolute -left-[9px] top-1/2 -translate-y-1/2 w-[18px] h-[18px] rounded-full bg-gray-50 border border-gray-100"/>
                    <div className="absolute -right-[9px] top-1/2 -translate-y-1/2 w-[18px] h-[18px] rounded-full bg-gray-50 border border-gray-100"/>
                    <div className="mx-5 border-t border-dashed border-gray-200"/>
                  </div>

                  <div className="rounded-b-2xl px-5 py-3 flex items-center justify-between bg-white">
                    <p className="font-ticket text-lg font-semibold text-gray-900 tracking-wide">{next.time}<span className="text-gray-400 text-xs font-body ml-1">hs</span></p>
                    <div className="text-right">
                      <p className="font-ticket text-[9px] text-gray-400 uppercase tracking-[0.15em]">Estudio de Canto</p>
                      <p className="text-xs text-rose-600">Sandra Paloschi</p>
                    </div>
                  </div>
                </div>
              )}

              {/* Stats del mes */}
              {showStats && (
                <div className={`bg-white ${newLook ? 'rounded-3xl' : 'rounded-xl'} border border-gray-100 p-4 space-y-4`}>
                  {newLook ? (
                  <div className="grid grid-cols-3 gap-2 text-center">
                    {[[abonadas, 'Abonadas'], [asistidas, 'Asistidas'], [restantes, 'Restantes']].map(([v, l]) => (
                      <div key={l} className="bg-[#faf7f5] rounded-2xl py-3">
                        <p className="text-2xl font-semibold text-gray-900 tabular-nums">{v}</p>
                        <p className="text-[11px] text-gray-500 mt-0.5">{l}</p>
                      </div>
                    ))}
                  </div>
                  ) : (
                  <div className="grid grid-cols-3 gap-2 text-center">
                    <div className="bg-blue-50 rounded-lg p-3 border-b-2 border-blue-300">
                      <p className="font-ticket text-2xl font-semibold text-blue-800">{abonadas}</p>
                      <p className="text-[10px] font-semibold text-blue-600 mt-0.5 uppercase tracking-wide">Abonadas</p>
                    </div>
                    <div className="bg-green-50 rounded-lg p-3 border-b-2 border-green-400">
                      <p className="font-ticket text-2xl font-semibold text-green-800">{asistidas}</p>
                      <p className="text-[10px] font-semibold text-green-600 mt-0.5 uppercase tracking-wide">Asistidas</p>
                    </div>
                    <div className="bg-rose-50 rounded-lg p-3 border-b-2 border-rose-300">
                      <p className="font-ticket text-2xl font-semibold text-rose-800">{restantes}</p>
                      <p className="text-[10px] font-semibold text-rose-600 mt-0.5 uppercase tracking-wide">Restantes</p>
                    </div>
                  </div>
                  )}
                  <div className="space-y-1.5">
                    <div className="flex justify-between text-[10px] font-medium text-gray-400 uppercase tracking-wide">
                      <span>Asistencia del mes</span>
                      <span className={`font-ticket font-semibold ${pct >= 80 ? 'text-green-600' : pct >= 50 ? 'text-amber-600' : 'text-red-500'}`}>{pct}%</span>
                    </div>
                    {eqBars.length > 0 && (
                      <div className="flex items-end gap-[3px] h-8">
                        {eqBars.map((h, i) => (
                          <div key={i} className={`flex-1 rounded-sm ${h === 1 ? 'bg-green-500' : h < 1 && h > 0.2 ? 'bg-red-400' : 'bg-rose-100'}`} style={{ height: `${Math.max(h * 100, 10)}%` }}/>
                        ))}
                      </div>
                    )}
                    <div className="flex gap-3 text-[10px] pt-0.5">
                      {asistidas > 0 && <span className="text-green-600 font-semibold">✓ {asistidas} presente{asistidas!==1?'s':''}</span>}
                      {ausentes  > 0 && <span className="text-red-500 font-semibold">✕ {ausentes} ausente{ausentes!==1?'s':''}</span>}
                    </div>
                  </div>
                </div>
              )}

              {/* Clases sin marcar */}
              {showSinMarcar && (
                <div className="bg-white rounded-xl border border-amber-200 p-4 flex items-center gap-3">
                  <div className="w-9 h-9 rounded-full bg-amber-50 flex items-center justify-center flex-shrink-0">
                    <svg className="w-[18px] h-[18px] text-amber-600" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="2"/><path strokeLinecap="round" d="M8 9h8M8 13h5"/></svg>
                  </div>
                  <div>
                    <p className="font-display font-semibold text-amber-800 text-sm">{sinMarcar.length} clase{sinMarcar.length>1?'s':''} sin marcar</p>
                    {/* Ya pasó la ventana para marcarla vos mismo (hasta el
                        día de la clase) -- antes decía "marcalas en la
                        pestaña Clases", una acción que ya no es posible y
                        dejaba al alumno sin poder hacer nada igual. */}
                    <p className="text-xs text-amber-600">Si fue un error, avisale a Sandra para que lo corrija.</p>
                  </div>
                </div>
              )}

              {/* Mi perfil — datos registrados, solo lectura */}
              <div className="bg-white rounded-xl border border-gray-100 overflow-hidden">
                <button onClick={() => setOpenProfile(p => !p)}
                  className="w-full flex items-center justify-between px-4 py-3.5 hover:bg-gray-50 transition text-left">
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-full bg-rose-50 flex items-center justify-center flex-shrink-0">
                      <svg className="w-4 h-4 text-rose-500" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"/></svg>
                    </div>
                    <span className="font-display font-semibold text-sm text-gray-800">Mi perfil</span>
                  </div>
                  <svg className={`w-4 h-4 text-gray-300 transition-transform ${openProfile ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7"/></svg>
                </button>
                {openProfile && (
                  <div className="p-4 border-t border-gray-100 space-y-2.5">
                    {[
                      ['Nombre', student.name || student.fullName],
                      ['DNI', student.dni],
                      ['WhatsApp', student.whatsapp],
                      ['Email', student.email],
                      ['Clasificación vocal', student.vocal && student.vocal !== 'Sin definir' ? student.vocal : null],
                      ['Nivel', student.level],
                    ].filter(([, v]) => !!v).map(([label, value]) => (
                      <div key={label} className="flex items-center justify-between gap-3 text-sm">
                        <span className="text-gray-400 text-xs uppercase tracking-wide font-ticket">{label}</span>
                        <span className="font-semibold text-gray-800 text-right">{value}</span>
                      </div>
                    ))}
                    <p className="text-[10px] text-gray-400 pt-1">¿Algún dato desactualizado? Avisale a Sandra para corregirlo.</p>
                  </div>
                )}
              </div>

              {/* Estado vacío — evita que la pestaña quede en blanco */}
              {!hayAlgo && (
                checkingPayment ? (
                  <div className="flex flex-col items-center justify-center py-16 gap-3 text-gray-400">
                    <div className="w-8 h-8 border-2 border-rose-200 border-t-rose-500 rounded-full animate-spin"/>
                    <p className="text-xs font-medium">Cargando tu información...</p>
                  </div>
                ) : (
                  <div className="bg-white rounded-xl border border-gray-100 p-6 text-center">
                    <svg className="w-7 h-7 mx-auto mb-2 text-rose-400" fill="none" stroke="currentColor" strokeWidth={1.6} viewBox="0 0 24 24"><circle cx="9" cy="18" r="3"/><path strokeLinecap="round" strokeLinejoin="round" d="M12 18V4l7 2v12"/></svg>
                    <p className="font-display font-semibold text-gray-700 text-sm">Todo en orden</p>
                    <p className="text-xs text-gray-400 mt-1">No tenés pagos pendientes ni clases para mostrar este mes.</p>
                  </div>
                )
              )}

            </div>;
          })()}{/* FIN INICIO */}

          {/* ════════ TAB: PAGOS ════════ */}
          {activeTab === 'pagos' && <div className="space-y-3">
            {hasPaidThisMonth ? (
              <div className="bg-white rounded-xl border border-green-100 p-4 flex items-center gap-3">
                <div className="w-9 h-9 rounded-full bg-green-50 flex items-center justify-center flex-shrink-0">
                  <svg className="w-[18px] h-[18px] text-green-600" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7"/></svg>
                </div>
                <div><p className="font-display font-semibold text-green-800 text-sm">Cuota al día</p><p className="text-xs text-green-600 mt-0.5">{mesActualLabel} pagado.</p></div>
              </div>
            ) : publicTotalToday > 0 && newLook ? (
              <MinimalReceiptUpload variant="v2" appId={appId} student={student} totalHoy={publicTotalToday}
                aplicaRecargo={publicSurchargeApplies} receipts={receipts} title="Total a pagar" />
            ) : publicTotalToday > 0 ? (
              <div className="bg-white rounded-xl border border-gray-100 overflow-hidden">
                <div className="bg-rose-600 text-white px-4 py-2.5 flex items-center gap-2">
                  <svg className="w-4 h-4 text-rose-100" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24"><rect x="2" y="5" width="20" height="14" rx="2.5"/><path strokeLinecap="round" d="M2 10h20"/></svg>
                  <p className="font-display font-semibold text-sm">Pagar mi cuota</p>
                </div>
                <MinimalReceiptUpload appId={appId} student={student} totalHoy={publicTotalToday} aplicaRecargo={publicSurchargeApplies} receipts={receipts} />
              </div>
            ) : null}
            <div className="bg-white rounded-xl border border-gray-100 p-4">
              <p className="text-[11px] font-ticket font-semibold text-gray-400 uppercase tracking-wider mb-3">Historial de pagos</p>
              <PublicPaymentsList db={db} appId={appId} student={student} />
            </div>
          </div>}{/* FIN PAGOS */}

          {/* ════════ TAB: MENSAJES ════════ */}
          {activeTab === 'mensajes' && <div className="space-y-3">
            <div className={newLook ? '' : 'bg-white rounded-xl border border-gray-100 p-4'}>
              <PublicMessages db={db} appId={appId} student={student} />
            </div>
            {newLook && (
              <a href="https://wa.me/5492216141254" target="_blank" rel="noopener noreferrer"
                className="flex items-center gap-3 bg-white rounded-2xl border border-gray-100 px-4 py-3.5">
                <span className="w-9 h-9 rounded-full bg-green-50 text-green-700 flex items-center justify-center text-lg">💬</span>
                <span className="flex-1 text-sm font-semibold text-gray-800">Escribirle a Sandra por WhatsApp</span>
                <span className="text-gray-300">›</span>
              </a>
            )}
            <SocialMediaLinks />
          </div>}{/* FIN MENSAJES */}

          {/* ════════ TAB: VIDEOS ════════ */}
          {activeTab === 'videos' && <div className="space-y-4">
            <StudentVideosList db={db} appId={appId} studentId={student?.id} rows={myVideos} preview={!!forcedStudent} openId={openVideoId} onOpened={() => setOpenVideoId(null)} />
          </div>}{/* FIN VIDEOS */}

          {/* ════════ TAB: HERRAMIENTAS ════════ */}
          {activeTab === 'herramientas' && <div className="space-y-2">
            <StudentTools db={db} appId={appId} student={student} grid={newLook} />
          </div>}{/* FIN HERRAMIENTAS */}

          {/* ════════ TAB: CLASES ════════ */}
          {activeTab === 'clases' && <div className="space-y-3">

            {classNotesList.length > 0 && (
              <div className="bg-white rounded-xl border border-gray-100 overflow-hidden">
                <button onClick={() => setOpenNotes(p => !p)}
                  className="w-full flex items-center justify-between px-4 py-3.5 hover:bg-gray-50 transition text-left">
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-full bg-rose-50 flex items-center justify-center flex-shrink-0">
                      <svg className="w-4 h-4 text-rose-500" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/></svg>
                    </div>
                    <span className="font-display font-semibold text-sm text-gray-800">Material y notas de clase</span>
                  </div>
                  <svg className={`w-4 h-4 text-gray-300 transition-transform ${openNotes ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7"/></svg>
                </button>
                {openNotes && (
                  <div className="divide-y divide-gray-50 max-h-72 overflow-y-auto">
                    {classNotesList.map(cls => (
                      <div key={cls.id} className="px-4 py-3">
                        <p className="font-ticket text-[10px] text-gray-400 uppercase tracking-wide mb-1">
                          {formatDateToDDMMYYYY(new Date(cls.classDate + 'T12:00:00'))} · {cls.startTime || cls.classTime || ''}
                        </p>
                        {cls.classNotes && cls.classNotes.trim() && (
                          <p className="text-sm text-gray-700 leading-snug whitespace-pre-wrap mb-1.5">{cls.classNotes}</p>
                        )}
                        {cls.topicLink && cls.topicLink.length > 5 && (
                          <a href={cls.topicLink} target="_blank" rel="noreferrer"
                            className="inline-flex items-center gap-1.5 text-xs font-semibold text-rose-600 hover:text-rose-700 transition">
                            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M13.828 10.172a4 4 0 010 5.656l-3 3a4 4 0 01-5.656-5.656l1.5-1.5M10.172 13.828a4 4 0 010-5.656l3-3a4 4 0 015.656 5.656l-1.5 1.5"/></svg>
                            Ver material
                          </a>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {repertoire.length > 0 && (() => {
              const ytId = (url) => url?.match(/(?:v=|youtu\.be\/|embed\/)([a-zA-Z0-9_-]{11})/)?.[1] || null;
              return (
                <div className="bg-white rounded-xl border border-gray-100 overflow-hidden">
                  <button onClick={() => setOpenRepertoire(p => !p)}
                    className="w-full flex items-center justify-between px-4 py-3.5 hover:bg-gray-50 transition text-left">
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-full bg-rose-50 flex items-center justify-center flex-shrink-0">
                        <svg className="w-4 h-4 text-rose-500" fill="none" stroke="currentColor" strokeWidth={1.6} viewBox="0 0 24 24"><circle cx="9" cy="18" r="3"/><path strokeLinecap="round" strokeLinejoin="round" d="M12 18V4l7 2v12"/></svg>
                      </div>
                      <span className="font-display font-semibold text-sm text-gray-800">Mi repertorio</span>
                      <span className="text-[11px] font-semibold text-gray-300">{repertoire.length}</span>
                    </div>
                    <svg className={`w-4 h-4 text-gray-300 transition-transform ${openRepertoire ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7"/></svg>
                  </button>
                  {openRepertoire && (
                    <div className="divide-y divide-gray-50">
                      {repertoire.map(song => {
                        const vid = ytId(song.url);
                        return (
                          <a key={song.id} href={song.url} target="_blank" rel="noopener noreferrer"
                            className="flex items-center gap-3 px-4 py-3 hover:bg-gray-50 transition group">
                            {vid ? (
                              <img src={`https://img.youtube.com/vi/${vid}/mqdefault.jpg`} alt=""
                                className="w-14 h-9 rounded-lg object-cover flex-shrink-0 bg-gray-100" />
                            ) : (
                              <div className="w-14 h-9 rounded-lg bg-rose-50 flex-shrink-0 flex items-center justify-center text-rose-400 font-bold text-lg">♪</div>
                            )}
                            <span className="flex-1 text-sm font-semibold text-gray-800 group-hover:text-rose-600 transition truncate">{song.title || '(sin título)'}</span>
                            <svg className="w-4 h-4 text-gray-300 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14"/>
                            </svg>
                          </a>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })()}

            <GracePeriodNotice shouldShow={showGracePeriodNotice} />
            <NextMonthInfoBox pkg={nextMonthPackage} />

            <div className="bg-white rounded-xl border border-gray-100 p-4">
                {renderCalendarGrid()}



                {(monthlyByType.individual?.length > 0 || monthlyByType.grupal?.length > 0 || monthlyByType.otras?.length > 0) && (() => {
                  const today = new Date(); today.setHours(0,0,0,0);
                  const classes = [...(monthlyByType.individual || []), ...(monthlyByType.grupal || []), ...(monthlyByType.otras || [])]
                    .sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.time || '').localeCompare(b.time || ''));

                  // Agrupar por semana
                  const weeks = [];
                  let currentWeek = null;
                  classes.forEach(c => {
                    const dt = new Date(c.date + 'T00:00:00');
                    const weekStart = new Date(dt);
                    weekStart.setDate(dt.getDate() - ((dt.getDay() + 6) % 7));
                    const wk = weekStart.toISOString().slice(0, 10);
                    if (!currentWeek || currentWeek.key !== wk) {
                      currentWeek = { key: wk, label: weekStart.toLocaleDateString('es-AR', { day: 'numeric', month: 'long' }), classes: [] };
                      weeks.push(currentWeek);
                    }
                    currentWeek.classes.push(c);
                  });

                  return (
                    <div className="mt-4">
                      <p className="font-display italic text-sm text-gray-500 mb-3">
                        Tus clases · {classes.length} este mes
                      </p>
                      <div className="space-y-4">
                        {weeks.map(wk => (
                          <div key={wk.key}>
                            <p className="text-[10px] font-bold text-gray-300 uppercase tracking-wider mb-1.5 pl-1">
                              Semana del {wk.label}
                            </p>
                            <div className="rounded-xl border border-gray-100 overflow-hidden divide-y divide-gray-100">
                              {wk.classes.map(c => {
                                const present  = isPresent(c.status);
                                const absent   = isAbsent(c.status);
                                const isWeek   = c.isInCurrentWeek;
                                const isPast   = new Date(c.date + 'T00:00:00') < today;
                                const canMark  = c.canMark && !present && !absent;
                                const tipo     = (c.realType || '').toLowerCase();
                                const typeLabel = (tipo === 'harmony' || String(tipo || '').toLowerCase().startsWith('armon')) ? 'Armonía' : (tipo === 'choir' || tipo === 'coral') ? 'Coral' : (tipo === 'group' || tipo === 'grupal') ? 'Grupal' : 'Individual';

                                return (
                                  <button key={c.id} onClick={() => handleClassClick(c)} disabled={!canMark && !isWeek}
                                    className={`w-full flex items-center gap-3 px-4 py-2.5 text-left transition-colors
                                      ${present ? 'bg-green-50' : absent ? 'bg-red-50' : canMark ? 'bg-amber-50 hover:bg-amber-100' : 'bg-white hover:bg-gray-50'}`}>
                                    {/* Dot status */}
                                    <div className={`w-2 h-2 rounded-full flex-shrink-0
                                      ${present ? 'bg-green-500' : absent ? 'bg-red-400' : canMark ? 'bg-amber-400 animate-pulse' : 'bg-gray-200'}`}/>
                                    {/* Date + type */}
                                    <div className="flex-1 min-w-0">
                                      <span className={`font-bold text-sm ${present ? 'text-green-800' : absent ? 'text-red-700' : canMark ? 'text-amber-900' : 'text-gray-700'}`}>
                                        {c.label}
                                      </span>
                                      <span className={`ml-2 text-xs ${present ? 'text-green-600' : absent ? 'text-red-500' : 'text-gray-400'}`}>
                                        {c.time} hs · {typeLabel}
                                      </span>
                                    </div>
                                    {/* Status tag */}
                                    {present && <span className="text-[10px] font-bold text-green-700 bg-green-100 px-2 py-0.5 rounded-full flex-shrink-0">✓ Presente</span>}
                                    {absent  && <span className="text-[10px] font-bold text-red-600 bg-red-100 px-2 py-0.5 rounded-full flex-shrink-0">✗ Ausente</span>}
                                    {canMark && <span className="text-[10px] font-bold text-amber-700 bg-amber-100 px-2 py-0.5 rounded-full flex-shrink-0">Marcar →</span>}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })()}

            </div>

          </div>}{/* FIN CLASES */}

            </div>{/* closes max-w-md */}
          </div>{/* closes overflow-y-auto */}

          {newLook && (
            <nav className="fixed bottom-0 left-0 right-0 z-40 bg-white border-t border-gray-100"
              style={{ paddingBottom: 'max(0.5rem, env(safe-area-inset-bottom))' }}>
              <div className="max-w-md mx-auto flex">
                {withVideoTab([
                  { id: 'inicio', label: 'Inicio', d: 'M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6' },
                  { id: 'clases', label: 'Clases', d: 'M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z' },
                  { id: 'pagos', label: 'Pagos', d: 'M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z' },
                  { id: 'herramientas', label: 'Útiles', d: 'M9 19V6l12-3v13M9 19c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zm12-3c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2z' },
                  { id: 'mensajes', label: 'Mensajes', d: 'M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z' },
                ]).map(tab => (
                  <button key={tab.id} onClick={() => { setActiveTab(tab.id); try { window.scrollTo({ top: 0 }); } catch {} }}
                    className={`flex-1 flex flex-col items-center gap-1 pt-2 pb-1 transition-colors ${activeTab === tab.id ? 'text-[#993556]' : 'text-gray-400'}`}>
                    <svg className="w-6 h-6" fill="none" stroke="currentColor" strokeWidth={activeTab === tab.id ? 2.2 : 1.7} viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" d={tab.d} />
                    </svg>
                    <span className="text-[11px] font-semibold leading-none">{tab.label}</span>
                  </button>
                ))}
              </div>
            </nav>
          )}
        </div>
      )}

      <Toast open={toast.open} kind={toast.kind}>{toast.text}</Toast>

          <Modal isOpen={showWelcomeModal} onClose={() => setShowWelcomeModal(false)} size="sm">
            <div className="bg-white rounded-xl overflow-hidden">

              {/* Header con gradiente y logo blanco */}
              <div className="bg-gradient-to-br from-rose-700 to-pink-500 px-6 py-7 text-center">
                <img
                  src={isHolidayLogoOn() ? '/logo-navidad-blanco.png' : LOGO_URL}
                  alt="Logo"
                  className="h-16 w-auto mx-auto mb-3"
                  style={isHolidayLogoOn() ? undefined : { filter: 'brightness(0) invert(1)' }}
                  onError={e => { e.currentTarget.style.display = 'none'; }}
                />
                <h3 className="text-white font-black text-2xl">¡Bienvenida/o!</h3>
                <p className="text-rose-100 text-sm mt-1">Estudio de Canto Sandra Paloschi</p>
              </div>

              {/* Contenido */}
              <div className="p-5 space-y-3">
                <div className="flex items-start gap-3 p-3 bg-rose-50 border border-rose-100 rounded-xl">
                  <span className="text-xl flex-shrink-0 mt-0.5">✅</span>
                  <p className="text-sm text-rose-900 font-medium">
                    Registrá tu asistencia tocando la clase — podés hacerlo desde una semana antes y hasta el día mismo
                  </p>
                </div>
                <div className="flex items-start gap-3 p-3 bg-amber-50 border border-amber-100 rounded-xl">
                  <span className="text-xl flex-shrink-0 mt-0.5">💰</span>
                  <p className="text-sm text-amber-800">
                    La cuota se ajusta <strong>trimestralmente</strong>. Consultá el monto vigente antes de pagar.
                  </p>
                </div>
                <button
                  onClick={() => setShowWelcomeModal(false)}
                  className="w-full py-3 bg-gradient-to-r from-rose-600 to-pink-500 hover:from-rose-700 hover:to-pink-600 text-white font-bold rounded-xl shadow-md transition active:scale-95"
                >
                  Entendido ✓
                </button>
              </div>

            </div>
          </Modal>

      <Modal isOpen={showAttendanceOptions} onClose={() => setShowAttendanceOptions(false)} size="sm">

  <div className="p-6 text-center">

    <h3 className="text-lg font-bold text-gray-900 mb-4">

      Marcar asistencia

    </h3>

    <p className="text-sm text-gray-600 mb-2">

      Clase del {selectedClassForAttendance?.label} a las {selectedClassForAttendance?.time} hs

    </p>

    {(isPresent(selectedClassForAttendance?.status) || isAbsent(selectedClassForAttendance?.status)) && (
      <p className="text-xs text-amber-600 bg-amber-50 border border-amber-100 rounded-lg px-3 py-2 mb-4">
        Ya habías marcado "{isPresent(selectedClassForAttendance?.status) ? 'Presente' : 'Ausente'}" — podés corregirlo, pero solo esta vez.
      </p>
    )}

    <div className="flex flex-col gap-3 mt-4">

      <button

        onClick={() => markAttendance(selectedClassForAttendance?.id, 'presente')}

        disabled={saving}

        className="w-full py-3 px-4 bg-green-600 hover:bg-green-700 text-white font-semibold rounded-xl shadow-sm flex items-center justify-center gap-2 disabled:opacity-60"

      >

        {pendingAttendanceAction === 'presente' ? (
          <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
        ) : (
          <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
            <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
          </svg>
        )}

        {pendingAttendanceAction === 'presente' ? 'Guardando...' : 'Presente'}

      </button>

      <button

        onClick={() => markAttendance(selectedClassForAttendance?.id, 'ausente')}

        disabled={saving}

        className="w-full py-3 px-4 bg-rose-600 hover:bg-rose-700 text-white font-semibold rounded-xl shadow-sm flex items-center justify-center gap-2 disabled:opacity-60"

      >

        {pendingAttendanceAction === 'ausente' ? (
          <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
        ) : (
          <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
            <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" />
          </svg>
        )}

        {pendingAttendanceAction === 'ausente' ? 'Guardando...' : 'Ausente'}

      </button>

      <button

        onClick={() => setShowAttendanceOptions(false)}

        className="mt-2 text-sm text-gray-500 hover:text-gray-700"

      >

        Cancelar

      </button>

    </div>

  </div>

</Modal>

    </>
  );

};









// ▼▼▼ REEMPLAZÁ TU COMPONENTE StudentDetailsModal CON ESTA VERSIÓN CORREGIDA ▼▼▼


