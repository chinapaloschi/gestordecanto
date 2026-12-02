import React, { useEffect, useState } from 'react';
import { Modal, ModalHeader } from './Modal.jsx';
import { PricingSettingsModal } from './PricingSettingsModal.jsx';
import { useBusinessRules, saveBusinessRules, DEFAULT_BUSINESS_RULES, MONTHS_ES } from '../utils/businessRules.js';

// Configuración del estudio: reglas de cobro que antes estaban fijas en el
// código (recargo, matrícula, ventana de renovación) + acceso al tarifario.
const inputCls = 'w-20 px-2 py-2 rounded-xl border border-gray-200 text-center text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-rose-300';

const Row = ({ title, help, children }) => (
  <div className="flex items-center justify-between gap-3 py-3 border-b border-gray-100 last:border-0">
    <div className="min-w-0">
      <p className="text-sm font-semibold text-gray-800">{title}</p>
      {help && <p className="text-xs text-gray-500 mt-0.5">{help}</p>}
    </div>
    <div className="flex-shrink-0 flex items-center gap-1.5">{children}</div>
  </div>
);

export const SettingsModal = ({ isOpen, onClose, db, appId, showMessage }) => {
  const rules = useBusinessRules(db, appId);
  const [draft, setDraft] = useState(rules);
  const [saving, setSaving] = useState(false);
  const [showPricing, setShowPricing] = useState(false);

  useEffect(() => { if (isOpen) setDraft(rules); }, [isOpen, rules]);

  const set = (key) => (e) => setDraft(d => ({ ...d, [key]: e.target.value }));

  const handleSave = async () => {
    setSaving(true);
    try {
      await saveBusinessRules(db, appId, draft);
      showMessage?.('Configuración guardada.', 'success');
      onClose?.();
    } catch (e) {
      showMessage?.('Error al guardar la configuración: ' + e.message, 'error');
    } finally { setSaving(false); }
  };

  const changedFromDefault = Object.keys(DEFAULT_BUSINESS_RULES).some(k => Number(draft[k]) !== DEFAULT_BUSINESS_RULES[k]);

  return (
    <>
      <Modal isOpen={isOpen} onClose={onClose} size="md">
        <div className="p-4 sm:p-6">
          <ModalHeader icon="⚙️" title="Configuración" subtitle="Reglas de cobro del estudio. Se aplican en el panel y en el portal de los alumnos." />

          <div className="mt-5 p-4 bg-white rounded-2xl border border-gray-200">
            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-1">Recargo por mora</p>
            <Row title="Porcentaje de recargo" help="Se suma a la cuota del mes en curso si no se pagó a tiempo.">
              <input type="number" min="0" max="100" value={draft.lateSurchargePercent} onChange={set('lateSurchargePercent')} className={inputCls} />
              <span className="text-sm text-gray-500">%</span>
            </Row>
            <Row title="Desde qué día del mes" help="A partir de este día se aplica el recargo. Nunca sobre deudas de meses anteriores.">
              <span className="text-sm text-gray-500">día</span>
              <input type="number" min="1" max="28" value={draft.lateSurchargeDay} onChange={set('lateSurchargeDay')} className={inputCls} />
            </Row>
          </div>

          <div className="mt-4 p-4 bg-white rounded-2xl border border-gray-200">
            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-1">Matrícula anual</p>
            <Row title="Porcentaje de la cuota" help="Porcentaje de la cuota mensual que se cobra como matrícula.">
              <input type="number" min="0" max="200" value={draft.matriculaPercent} onChange={set('matriculaPercent')} className={inputCls} />
              <span className="text-sm text-gray-500">%</span>
            </Row>
            <Row title="Mes en que se cobra" help={Number(draft.matriculaMonth) === 0 ? "Manual: no se suma sola. La agregás vos al renovar o al agendar." : "La renovación de ese mes incluye la matrícula automáticamente."}>
              <select value={draft.matriculaMonth} onChange={set('matriculaMonth')}
                className="px-3 py-2 rounded-xl border border-gray-200 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-rose-300 capitalize">
                <option value={0}>Manual</option>
                {MONTHS_ES.map((m, i) => <option key={m} value={i + 1} className="capitalize">{m}</option>)}
              </select>
            </Row>
          </div>

          <div className="mt-4 p-4 bg-white rounded-2xl border border-gray-200">
            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-1">Renovación de abonos</p>
            <Row title="Recordatorio automático de cuota" help={`A las 10 de la mañana del día ${Math.max(1, Number(draft.lateSurchargeDay || 9) - 2)}, mensaje y notificación solo a quien tiene la cuota del mes sin pagar y no mandó comprobante.`}>
              <button type="button" onClick={() => setDraft(d => ({ ...d, autoPaymentReminder: Number(d.autoPaymentReminder) === 1 ? 0 : 1 }))}
                aria-pressed={Number(draft.autoPaymentReminder) === 1}
                className={`relative w-12 h-7 rounded-full transition ${Number(draft.autoPaymentReminder) === 1 ? 'bg-rose-600' : 'bg-gray-300'}`}>
                <span className={`absolute top-0.5 w-6 h-6 rounded-full bg-white shadow transition-all ${Number(draft.autoPaymentReminder) === 1 ? 'left-[22px]' : 'left-0.5'}`} />
              </button>
            </Row>
            <Row title="Días para considerar un abono activo" help="Al renovar, solo se ofrecen los horarios con clases en estos últimos días.">
              <input type="number" min="7" max="365" value={draft.renewalWindowDays} onChange={set('renewalWindowDays')} className={inputCls} />
              <span className="text-sm text-gray-500">días</span>
            </Row>
          </div>

          <div className="mt-4 p-4 bg-white rounded-2xl border border-gray-200">
            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-1">Portal de alumnos</p>
            <Row title="Logo navideño" help="Gorrito de Navidad en el logo. Se ve solo del 1 de diciembre al 6 de enero; después vuelve el logo normal sin hacer nada.">
              <button type="button" onClick={() => setDraft(d => ({ ...d, navidad: Number(d.navidad) === 1 ? 0 : 1 }))}
                aria-pressed={Number(draft.navidad) === 1}
                className={`relative w-12 h-7 rounded-full transition ${Number(draft.navidad) === 1 ? 'bg-rose-600' : 'bg-gray-300'}`}>
                <span className={`absolute top-0.5 w-6 h-6 rounded-full bg-white shadow transition-all ${Number(draft.navidad) === 1 ? 'left-[22px]' : 'left-0.5'}`} />
              </button>
            </Row>
            <Row title="Diseño nuevo" help={Number(draft.portalV2) === 1 ? "Los alumnos ven el diseño nuevo (próxima clase arriba, pestañas abajo)." : "Los alumnos ven el diseño actual. Podés probar el nuevo en 'Ver como alumno'."}>
              <button type="button" onClick={() => setDraft(d => ({ ...d, portalV2: Number(d.portalV2) === 1 ? 0 : 1 }))}
                aria-pressed={Number(draft.portalV2) === 1}
                className={`relative w-12 h-7 rounded-full transition ${Number(draft.portalV2) === 1 ? 'bg-rose-600' : 'bg-gray-300'}`}>
                <span className={`absolute top-0.5 w-6 h-6 rounded-full bg-white shadow transition-all ${Number(draft.portalV2) === 1 ? 'left-[22px]' : 'left-0.5'}`} />
              </button>
            </Row>
          </div>

          <button type="button" onClick={() => setShowPricing(true)}
            className="mt-4 w-full flex items-center justify-between px-4 py-3 rounded-2xl border border-gray-200 bg-white hover:bg-rose-50 transition">
            <span className="text-left">
              <span className="block text-sm font-semibold text-gray-800">Tarifario</span>
              <span className="block text-xs text-gray-500">Precio de lista por tipo de clase</span>
            </span>
            <span className="text-gray-400">›</span>
          </button>

          <div className="mt-6 flex items-center justify-between gap-2">
            <button type="button" disabled={!changedFromDefault}
              onClick={() => setDraft({ ...DEFAULT_BUSINESS_RULES })}
              className="text-xs text-gray-500 hover:text-gray-800 underline disabled:opacity-40 disabled:no-underline">
              Volver a los valores originales
            </button>
            <div className="flex gap-2">
              <button onClick={onClose} className="px-4 py-2.5 text-sm rounded-xl bg-gray-100 text-gray-600 font-semibold hover:bg-gray-200 transition">Cancelar</button>
              <button onClick={handleSave} disabled={saving}
                className="px-4 py-2.5 text-sm rounded-xl bg-rose-600 text-white font-semibold hover:bg-rose-700 disabled:opacity-50 transition">
                {saving ? 'Guardando…' : 'Guardar'}
              </button>
            </div>
          </div>
        </div>
      </Modal>
      <PricingSettingsModal isOpen={showPricing} onClose={() => setShowPricing(false)} db={db} appId={appId} showMessage={showMessage} />
    </>
  );
};
