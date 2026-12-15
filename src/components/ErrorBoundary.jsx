// Si una pantalla falla al dibujarse, antes quedaba todo en blanco. Ahora se
// muestra un aviso con "Recargar" y el error queda registrado (errorLog).
import React from 'react';
import { logError } from '../utils/errorLog.js';

export class ErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { failed: false }; }
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error, info) {
    const e = error instanceof Error ? error : new Error(String(error));
    if (info?.componentStack) e.stack = `${e.stack || ''}\n--- componentes ---${info.componentStack}`.slice(0, 1500);
    logError(e, 'pantalla');
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="min-h-dvh w-full flex items-center justify-center bg-[#FBF6F3] p-6">
        <div className="max-w-sm w-full rounded-3xl bg-white shadow-sm border border-rose-100 p-6 text-center">
          <p className="text-3xl mb-2">🎵</p>
          <h2 className="text-lg font-bold text-gray-900">Algo no salió bien</h2>
          <p className="mt-2 text-sm text-gray-600">Ya quedó avisado al estudio. Probá recargar; si vuelve a pasar, escribinos.</p>
          <div className="mt-5 flex gap-2 justify-center">
            <button type="button" onClick={() => window.location.reload()} className="px-4 py-2.5 rounded-xl bg-[#993556] text-white text-sm font-semibold">Recargar</button>
            <button type="button" onClick={() => this.setState({ failed: false })} className="px-4 py-2.5 rounded-xl border border-gray-200 text-gray-700 text-sm font-semibold">Volver</button>
          </div>
        </div>
      </div>
    );
  }
}
