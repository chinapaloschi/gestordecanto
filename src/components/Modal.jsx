import { useEffect } from 'react';
import { createPortal } from 'react-dom';

export const Modal = ({ isOpen, onClose, title, footer, children, size = 'xl' }) => {
  if (!isOpen) return null;

  useEffect(() => {
    return () => {};
  }, []);

  const width =
    size === 'sm'   ? 'max-w-md' :
    size === 'md'   ? 'max-w-xl' :
    size === 'lg'   ? 'max-w-2xl' :
    size === 'xl'   ? 'max-w-3xl' :
    size === '2xl'  ? 'max-w-4xl' :
    size === '3xl'  ? 'max-w-5xl' :
    size === '4xl'  ? 'max-w-6xl' :
    size === 'full' ? 'max-w-full sm:max-w-[90vw]' :
    'max-w-xl';

  const hasClose = typeof onClose === 'function';
  // Celular: hoja que sube desde abajo, sin barra vacía arriba ni botón
  // "Cerrar" repetido abajo (ya está la ×). Escritorio: igual que antes.
  // Se dibuja directo en <body>: si quedaba adentro del contenido de la
  // página, el encabezado y las pestañas fijas del portal le pasaban por
  // encima (tapaban la × y los botones de abajo de la entrada).
  const node = (
    <div role="dialog" aria-modal="true" className="fixed inset-x-0 top-0 z-[200] bg-gray-900/50 p-0 sm:p-4 flex items-end sm:items-center sm:justify-center" style={{ height: '100lvh', minHeight: '100%' }}>
      <div className={`relative bg-white w-full ${width} rounded-t-3xl sm:rounded-2xl shadow-2xl border border-gray-200 flex flex-col max-h-[92dvh] sm:max-h-[90vh] overflow-hidden`}>
        <div className="sm:hidden flex justify-center pt-2 pb-1 flex-shrink-0"><span className="w-10 h-1 rounded-full bg-gray-300" /></div>
        {(title || hasClose) && (
          <div className={`${title ? 'flex' : 'hidden sm:flex'} sticky top-0 z-10 items-center justify-between px-4 sm:px-6 py-2.5 sm:py-4 border-b bg-white flex-shrink-0`}>
            <h2 className="text-sm sm:text-base font-semibold text-gray-900 pr-10">{title || ''}</h2>
            {hasClose && (
              <button onClick={onClose} aria-label="Cerrar"
                className="w-8 h-8 rounded-full bg-gray-200 hover:bg-rose-500 hover:text-white transition grid place-items-center">×</button>
            )}
          </div>
        )}
        {!title && hasClose && (
          <button onClick={onClose} aria-label="Cerrar"
            className="sm:hidden absolute top-3 right-3 z-30 w-9 h-9 rounded-full bg-gray-100 text-gray-600 text-lg grid place-items-center shadow-sm">×</button>
        )}

        <div className="px-4 sm:px-6 py-3 sm:py-4 overflow-y-auto overscroll-contain flex-1 min-h-0 pb-[max(1rem,env(safe-area-inset-bottom))]">
          {children}
        </div>

        {footer ? (
          <div className="sticky bottom-0 z-10 px-4 sm:px-6 py-2 sm:py-3 border-t bg-white pb-[max(0.5rem,env(safe-area-inset-bottom))] flex-shrink-0">
            {footer}
          </div>
        ) : (
          <div className={`${hasClose ? 'hidden sm:block' : ''} sticky bottom-0 z-10 px-4 sm:px-6 py-2 sm:py-3 border-t bg-white flex-shrink-0`}>
            <div className="flex justify-end gap-2 my-1">
              <button onClick={onClose}
                className="px-4 sm:px-6 py-2 sm:py-2.5 rounded-lg sm:rounded-xl bg-gray-800 text-white text-sm font-semibold hover:bg-gray-900 transition">
                Cerrar
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
  return typeof document !== 'undefined' ? createPortal(node, document.body) : node;
};

export const ModalHeader = ({ icon = "💬", iconNode = null, title = "", subtitle = "" }) => (
  <div className="sticky top-0 z-20 bg-white/95 backdrop-blur border-b px-4 sm:px-6 pt-[env(safe-area-inset-top)]">
    <div className="py-2.5 sm:py-4">
      <div className="flex flex-row items-center text-left gap-3 pr-10 sm:pr-0">
        <div className="h-9 w-9 rounded-lg bg-gray-900 text-white grid place-items-center shadow-sm flex-shrink-0">
          {iconNode ? iconNode : <span className="text-base leading-none">{icon}</span>}
        </div>
        <div>
          <h2 className="text-base sm:text-lg font-extrabold tracking-tight text-gray-900">{title}</h2>
          {subtitle ? <p className="text-[11px] text-gray-600">{subtitle}</p> : null}
        </div>
      </div>
    </div>
  </div>
);
