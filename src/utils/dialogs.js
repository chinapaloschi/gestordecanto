// Diálogos propios de la app (confirmar / avisar / pedir un dato), en lugar
// de las ventanas grises del navegador (window.confirm/alert/prompt).
// Se usan desde cualquier lado, también desde utils, porque no dependen de
// un componente: <DialogHost/> (montado una vez en App.jsx) los muestra.
// Si por algún motivo el host no está montado, caen a las del navegador.

let host = null;
export function registerDialogHost(fn) { host = fn; return () => { if (host === fn) host = null; }; }

function open(kind, message, opts = {}) {
  if (!host) {
    if (kind === 'confirm') return Promise.resolve(window.confirm(message));
    if (kind === 'prompt') return Promise.resolve(window.prompt(message, opts.defaultValue ?? ''));
    window.alert(message);
    return Promise.resolve();
  }
  return new Promise((resolve) => host({ kind, message: String(message ?? ''), opts, resolve }));
}

// await appConfirm('¿Seguro?') → true / false
export const appConfirm = (message, opts) => open('confirm', message, opts);
// appAlert('Listo') → se muestra y el código sigue (devuelve una promesa por si se quiere esperar)
export const appAlert = (message, opts) => open('alert', message, opts);
// await appPrompt('Monto', '1000') → texto ingresado, o null si se cancela
export const appPrompt = (message, defaultValue = '', opts = {}) => open('prompt', message, { ...opts, defaultValue });
