// Comunicación directa entre el menú del panel y los paneles que manejan su
// propio estado de apertura (Recibos, Mensajes, Grabaciones). Antes el menú
// los abría buscando un botón oculto por su título (querySelector), y si
// alguien cambiaba ese texto dejaban de abrir sin ningún aviso.
import { useEffect } from 'react';

const EVENT = 'sp-admin-open-panel';

export function openAdminPanel(name) {
  window.dispatchEvent(new CustomEvent(EVENT, { detail: name }));
}

export function useAdminPanelListener(name, onOpen) {
  useEffect(() => {
    const handler = (e) => { if (e.detail === name) onOpen(); };
    window.addEventListener(EVENT, handler);
    return () => window.removeEventListener(EVENT, handler);
  }, [name, onOpen]);
}
