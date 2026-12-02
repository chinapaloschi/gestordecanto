// src/registerPublicSW.js
const PUBLIC_APP_ID = '1:786390581865:web:ed47531cf7415ae5ca18f8';
// Panel y portal comparten el mismo alcance ('/') y el navegador permite UN
// solo service worker por alcance. Antes el portal registraba sw-public.js y
// el panel sw-admin.js: en un dispositivo que usa los dos (el celular o la
// compu de Sandra/Javier) se pisaban todo el tiempo y el cartel "Hay una
// versión nueva" aparecía sin parar. Ahora los dos usan el mismo archivo.
// La página de escaneo de la puerta (#/scan) se deja como estaba
// (sw-public.js): es un dispositivo aparte y no se toca antes de la muestra.
const swUrlFor = () => ((window.location.hash || '').includes('/scan') ? '/sw-public.js' : '/sw-admin.js');

export function isPublicPortal() {
  try {
    const hash = window.location.hash || '';
    // La página de escaneo es standalone y pública (sin login de admin) --
    // no lleva el query param ?a= como /checkin, así que no pasa por el
    // chequeo de PUBLIC_APP_ID de abajo.
    if (hash.includes('/scan')) return true;
    if (!hash.includes('/checkin')) return false;
    const q = new URLSearchParams(hash.split('?')[1] || '');
    return q.get('a') === PUBLIC_APP_ID;
  } catch {
    return false;
  }
}

// Solo registra el service worker público. La detección y aplicación de
// actualizaciones (SKIP_WAITING + reload) la maneja exclusivamente
// <UpdateBanner/> — tener dos consumidores del mismo "waiting" worker
// causaba que el banner se quedara pegado mostrando "nueva versión disponible"
// sin aplicarla nunca.
export async function registerPublicSW() {
  if (!('serviceWorker' in navigator)) return;
  if (!isPublicPortal()) return;

  // Un mismo dispositivo puede haber visitado el panel admin en algún
  // momento (sw-admin.js) — ambos comparten scope '/', así que si no se
  // limpia, quedan las dos registraciones para siempre y el banner de
  // actualización puede terminar reaccionando a la que no corresponde.
  // OJO: nunca tocar firebase-messaging-sw.js acá — es el que procesa los
  // taps de las notificaciones push (incluidos los botones "Voy"/"No
  // puedo"). Antes esta limpieza lo desregistraba en cada visita al
  // portal, dejando las notificaciones sin nadie que las escuchara.
  try {
    const regs = await navigator.serviceWorker.getRegistrations();
    await Promise.all(regs.filter(r => {
      const url = r.active?.scriptURL || r.installing?.scriptURL || r.waiting?.scriptURL || '';
      return url && !url.endsWith(swUrlFor()) && !url.endsWith('/firebase-messaging-sw.js');
    }).map(r => r.unregister().catch(() => {})));
  } catch {}

  navigator.serviceWorker.register(swUrlFor(), { scope: '/' })
    .catch(err => console.error('SW público ERROR', err));
}
