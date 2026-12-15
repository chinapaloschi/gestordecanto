// Registro de errores de la app (admin y portal). Cada error que ve un
// usuario queda en artifacts/{appId}/errorLog para que el staff lo vea en el
// Panel de hoy, en vez de enterarse cuando alguien lo cuenta.
// Es "mejor esfuerzo": si no se puede guardar (sin sesión, sin conexión),
// no hace nada. Máximo 10 por sesión y sin repetir el mismo error.
import { collection, addDoc, serverTimestamp } from 'firebase/firestore';
import { db, auth, firebaseConfig } from '../firebaseConfig.js';

const MAX_PER_SESSION = 10;
const seen = new Set();
let count = 0;

const NOISE = [
  /ResizeObserver loop/i,
  /^Script error\.?$/i,
  /chrome-extension:|moz-extension:|safari-extension:/i,
  /Non-Error promise rejection captured/i,
  /AbortError/i,
  /The operation was aborted/i,
  /Load failed$/i,
];

const clip = (s, n) => String(s || '').slice(0, n);

export function logError(err, where = '') {
  try {
    const message = clip(err?.message || err?.reason?.message || String(err || 'Error desconocido'), 300);
    const stack = clip(err?.stack || err?.reason?.stack || '', 1500);
    if (NOISE.some(rx => rx.test(message) || rx.test(stack.split('\n').slice(0, 3).join(' ')))) return;
    const key = `${message}|${stack.split('\n')[1] || ''}`;
    if (seen.has(key) || count >= MAX_PER_SESSION) return;
    seen.add(key); count++;
    const user = auth?.currentUser;
    if (!user) return; // las reglas exigen sesión (staff o alumno)
    const appId = firebaseConfig.appId;
    const route = clip((typeof location !== 'undefined' && (location.hash || location.pathname)) || '', 120);
    addDoc(collection(db, `artifacts/${appId}/errorLog`), {
      message, stack, where: clip(where, 80), route,
      uid: user.uid, email: clip(user.email || '', 120),
      ua: clip(typeof navigator !== 'undefined' ? navigator.userAgent : '', 200),
      at: serverTimestamp(),
    }).catch(() => {});
  } catch { /* nunca romper por registrar un error */ }
}

let installed = false;
export function installGlobalErrorHandlers() {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('error', (e) => {
    // Errores de carga de recursos (img/script) no traen e.error: se ignoran.
    if (e?.error) logError(e.error, 'window.error');
  });
  window.addEventListener('unhandledrejection', (e) => logError(e?.reason || e, 'promesa sin catch'));
}
