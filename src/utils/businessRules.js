// Reglas de cobro del estudio, configurables desde el panel
// (Configuración → Reglas de cobro). Antes estaban fijas en el código en
// varios lugares (10% / día 9 / matrícula 50% en diciembre / 45 días).
//
// Se guardan en artifacts/{appId}/settings/business. El portal del alumno
// también las lee, para calcular el recargo igual que el panel.
//
// Los valores viven en una variable del módulo (no sólo en estado de React)
// porque las funciones de cálculo (utils/lateSurcharge.js) se llaman desde
// muchos componentes; useBusinessRules() los mantiene al día y fuerza el
// re-render de quien lo use.
import { useEffect, useState } from 'react';
import { doc, onSnapshot, setDoc, serverTimestamp } from 'firebase/firestore';

export const DEFAULT_BUSINESS_RULES = Object.freeze({
  lateSurchargePercent: 10, // % de recargo por mora
  lateSurchargeDay: 9,      // desde qué día del mes corre el recargo
  matriculaPercent: 50,     // % de la cuota que se cobra como matrícula
  matriculaMonth: 12,       // mes (1-12) cuya renovación incluye matrícula; 0 = manual (nunca se suma sola)
  renewalWindowDays: 45,    // días hacia atrás para considerar un abono activo
  portalV2: 0,              // 1 = los alumnos ven el diseño nuevo del portal
  navidad: 1,               // 1 = logo con gorrito navideño (solo del 1/12 al 6/1)
  autoPaymentReminder: 1,   // 1 = recordatorio automático de cuota 2 días antes del recargo
});

const LIMITS = {
  lateSurchargePercent: [0, 100],
  lateSurchargeDay: [1, 28],
  matriculaPercent: [0, 200],
  matriculaMonth: [0, 12],
  renewalWindowDays: [7, 365],
  portalV2: [0, 1],
  navidad: [0, 1],
  autoPaymentReminder: [0, 1],
};

export function sanitizeBusinessRules(raw) {
  const out = { ...DEFAULT_BUSINESS_RULES };
  for (const key of Object.keys(DEFAULT_BUSINESS_RULES)) {
    const n = Number(raw?.[key]);
    if (!Number.isFinite(n)) continue;
    const [min, max] = LIMITS[key];
    out[key] = Math.min(max, Math.max(min, Math.round(n)));
  }
  return out;
}

let current = { ...DEFAULT_BUSINESS_RULES };

export function getBusinessRules() { return current; }
export function setBusinessRules(raw) { current = sanitizeBusinessRules(raw); return current; }

export const businessRulesDocRef = (db, appId) => doc(db, `artifacts/${appId}/settings/business`);

export function useBusinessRules(db, appId) {
  const [rules, setRules] = useState(current);
  useEffect(() => {
    if (!db || !appId) return;
    const unsub = onSnapshot(businessRulesDocRef(db, appId),
      (snap) => setRules(setBusinessRules(snap.exists() ? snap.data() : {})),
      () => {} // si no se puede leer, quedan los valores por defecto
    );
    return unsub;
  }, [db, appId]);
  return rules;
}

export async function saveBusinessRules(db, appId, raw) {
  const clean = sanitizeBusinessRules(raw);
  await setDoc(businessRulesDocRef(db, appId), { ...clean, updatedAt: serverTimestamp() }, { merge: true });
  setBusinessRules(clean);
  return clean;
}

// Atajos para textos en pantalla.
export const surchargePct = () => current.lateSurchargePercent;
export const surchargeDay = () => current.lateSurchargeDay;
export const matriculaPct = () => current.matriculaPercent;
export const matriculaIsManual = () => current.matriculaMonth === 0;
// Logo navideño: prendido en Configuración y SOLO entre el 1 de diciembre
// y el 6 de enero (Reyes), con la fecha de Argentina. El 7 de enero vuelve
// solo el logo normal, sin tocar nada.
export function isHolidayLogoOn() {
  if (current.navidad !== 1) return false;
  try {
    const [, m, d] = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).split('-').map(Number);
    return m === 12 || (m === 1 && d <= 6);
  } catch { return false; }
}
export const MONTHS_ES = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];

// Horario de almuerzo de Sandra: de 13 a 14 no se ofrece nunca (ni en
// Disponibilidad, ni en la página de clase de prueba, ni en los horarios
// libres de la inscripción).
export const LUNCH = { start: '13:00', end: '14:00' };
const toMin = (hhmm) => { const [h, m] = String(hhmm || '0:0').split(':').map(Number); return (h || 0) * 60 + (m || 0); };
export const overlapsLunch = (startTime, durationMin = 60) => {
  const s = toMin(startTime), e = s + (Number(durationMin) || 60);
  return s < toMin(LUNCH.end) && e > toMin(LUNCH.start);
};
