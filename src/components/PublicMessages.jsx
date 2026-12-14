// Mensajes del portal del alumno (avisos generales + mensajes directos).
// Separado de PortalAlumnoComponents.jsx para que el portal no descargue
// todos los componentes del admin que viven en ese archivo.
import React, { useState, useEffect } from 'react';
import { collection as fsCollection, query, orderBy, onSnapshot, limit } from 'firebase/firestore';
import { surchargePct, surchargeDay } from '../utils/businessRules.js';

// Componente público: muestra mensajes (broadcast + directos al alumno) con dismiss
export function PublicMessages({ db, appId, student }) {
  const [rows, setRows] = React.useState([]);
  const [loadError, setLoadError] = React.useState(false);
  const [dismissed, setDismissed] = React.useState(() => {
    try {
      const key = `dismissed_msgs_${student?.id}`;
      return new Set(JSON.parse(localStorage.getItem(key) || '[]'));
    } catch { return new Set(); }
  });

  // Si el componente llega a montarse antes de que student.id esté resuelto,
  // el estado inicial de arriba se calcula con "undefined" y los mensajes
  // que el alumno ya había ocultado antes podían volver a aparecer. Se
  // vuelve a leer del localStorage correcto en cuanto se conoce el id real.
  React.useEffect(() => {
    if (!student?.id) return;
    try {
      const key = `dismissed_msgs_${student.id}`;
      setDismissed(new Set(JSON.parse(localStorage.getItem(key) || '[]')));
    } catch {}
  }, [student?.id]);

  React.useEffect(() => {
    if (!db || !appId || !student?.id) return;

    const qBroadcast = query(
      fsCollection(db, `artifacts/${appId}/publicMessages`),
      orderBy("createdAt", "desc"),
      limit(20)
    );

    const qDirect = query(
      fsCollection(db, `artifacts/${appId}/studentMessages/${student.id}/messages`),
      orderBy("createdAt", "desc"),
      limit(20)
    );

    let broadcast = [], direct = [];
    const apply = () => {
      const merged = [...broadcast, ...direct]
        .sort((a,b) => (b?.createdAt?.toMillis?.()||0) - (a?.createdAt?.toMillis?.()||0))
        .slice(0, 20);
      setRows(merged);
    };

    // Antes ninguno de los dos listeners tenía callback de error — si
    // fallaban (permisos, conexión), la sección quedaba vacía y sin ningún
    // aviso de que algo salió mal, indistinguible de "no hay mensajes".
    const u1 = onSnapshot(qBroadcast, snap => {
      broadcast = snap.docs.map(d => ({ id: d.id, ...(d.data() || {}), scope: 'todos' }));
      apply();
    }, () => setLoadError(true));
    const u2 = onSnapshot(qDirect, snap => {
      direct = snap.docs.map(d => ({ id: d.id, ...(d.data() || {}), scope: 'directo' }));
      apply();
    }, () => setLoadError(true));

    return () => { try { u1(); u2(); } catch {} };
  }, [db, appId, student?.id]);

  const dismissMsg = (id) => {
    setDismissed(prev => {
      const next = new Set(prev);
      next.add(id);
      try { localStorage.setItem(`dismissed_msgs_${student?.id}`, JSON.stringify([...next])); } catch {}
      return next;
    });
  };

  const visible = rows.filter(m => !dismissed.has(m.id));

  if (!visible.length && !loadError) {
    return (
      <div className="rounded-xl border border-gray-100 bg-gray-50 mt-4 px-4 py-6 flex flex-col items-center text-center gap-1.5">
        <span className="text-2xl">💬</span>
        <p className="text-xs font-semibold text-gray-500">No tenés mensajes todavía</p>
        <p className="text-[11px] text-gray-400">Acá van a aparecer los avisos de Sandra.</p>
      </div>
    );
  }

  if (!visible.length && loadError) {
    return (
      <div className="rounded-xl border border-amber-100 bg-amber-50 shadow-sm mt-4 px-4 py-3 flex items-center gap-2">
        <span className="text-lg flex-shrink-0">⚠️</span>
        <p className="text-xs text-amber-800">No pudimos cargar tus mensajes. Revisá tu conexión y volvé a intentar.</p>
      </div>
    );
  }

  const fmt = (ts) => {
    try {
      const d = ts?.toDate?.() || new Date();
      return d.toLocaleString("es-AR", { dateStyle: "short", timeStyle: "short" });
    } catch { return ""; }
  };

  return (
    <div className="rounded-xl border border-rose-100 bg-white shadow-sm mt-4 overflow-hidden">
      <div className="px-4 py-2.5 bg-rose-50 border-b border-rose-100 flex items-center gap-2">
        <svg className="w-4 h-4 text-rose-500 flex-shrink-0" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z"/></svg>
        <span className="font-display font-semibold text-sm text-rose-900">Mensajes del Estudio</span>
        <span className="ml-auto text-[11px] text-rose-400 font-semibold">{visible.length} mensaje{visible.length !== 1 ? 's' : ''}</span>
      </div>
      <ul className="divide-y divide-gray-50">
        {visible.map(m => (
          <li key={m.id} className="flex items-start gap-3 px-4 py-3 hover:bg-gray-50 transition-colors group">
            <div className="flex-shrink-0 mt-0.5 w-7 h-7 rounded-full bg-rose-50 flex items-center justify-center">
              {m.scope === 'directo'
                ? <svg className="w-3.5 h-3.5 text-rose-400" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"/></svg>
                : <svg className="w-3.5 h-3.5 text-rose-400" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M11 5.882V19.24a1.76 1.76 0 01-3.417.592l-2.147-6.15M18 13a3 3 0 100-6M5.436 13.683A4.001 4.001 0 017 6h1.832c4.1 0 7.625-1.234 9.168-3v14c-1.543-1.766-5.067-3-9.168-3H7a3.988 3.988 0 01-1.564-.317z"/></svg>
              }
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-[11px] text-gray-400 mb-0.5">
                {m.scope === 'directo' ? 'Para vos' : 'Para todos'} · {fmt(m.createdAt)}
              </p>
              <p className="text-sm text-gray-800 font-medium whitespace-pre-wrap leading-snug">{m.text}</p>
            </div>
            {/* Botón ocultar */}
            <button
              onClick={() => dismissMsg(m.id)}
              title="Ocultar mensaje"
              className="flex-shrink-0 w-6 h-6 rounded-full bg-gray-100 hover:bg-rose-100 hover:text-rose-600 text-gray-400 flex items-center justify-center text-xs font-bold opacity-0 group-hover:opacity-100 transition-all mt-0.5"
            >
              ×
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}


// ▼▼▼ REEMPLAZA TU COMPONENTE AdminMessageComposer CON ESTA VERSIÓN ▼▼▼

// Función (no constante) para que el recordatorio de pago use el día y el
// porcentaje de recargo vigentes en la configuración.
const getMsgTemplates = () => [
  { icon:'📅', label:'Clase suspendida',    text:'Hola! La clase de esta semana está suspendida. Te aviso cuando se reprograme. ¡Saludos!' },
  { icon:'💳', label:'Recordatorio de pago', text:`Hola! Te recuerdo que tenés tu cuota pendiente. Podés abonarla desde el portal del estudio.\n\n⚠️ Importante: a partir del día ${surchargeDay()} de cada mes se aplica un recargo del ${surchargePct()}% sobre el monto. ¡Abonando antes lo evitás!\n\n¡Gracias y saludos!` },
  { icon:'🕐', label:'Cambio de horario',    text:'Hola! Hubo un cambio en el horario de tu clase. Me comunico pronto para coordinar. ¡Saludos!' },
  { icon:'🎉', label:'Aviso de muestra',     text:'Hola! Se acerca la muestra del estudio. Pronto te paso los detalles. ¡No te la pierdas!' },
];

