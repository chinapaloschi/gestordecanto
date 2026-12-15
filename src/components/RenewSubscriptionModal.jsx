import React, { useState } from 'react';
import { Modal } from './Modal.jsx';
import { MoneyInput } from './MoneyInput.jsx';
import { formatMoneyAr } from '../utils/money.js';
import { mapClassTypeToSpanish, daysOfWeekFull } from '../utils/classHelpers.js';
import { usePricing, getTariff } from '../hooks/usePricing.js';
import { matriculaPct } from '../utils/businessRules.js';

const PAYMENT_METHODS = [
  { id: 'transferencia', label: 'Transferencia', icon: '🏦' },
  { id: 'efectivo',      label: 'Efectivo',      icon: '💵' },
  { id: 'mercadopago',   label: 'MercadoPago',   icon: '📱' },
];

// Devuelve las fechas exactas de cada clase en el período
function getClassDatesInPeriod(dayOfWeek, nextPeriodLabel) {
  try {
    const meses = { enero:0,febrero:1,marzo:2,abril:3,mayo:4,junio:5,julio:6,agosto:7,septiembre:8,octubre:9,noviembre:10,diciembre:11 };
    const parts = (nextPeriodLabel || '').toLowerCase().split(' de ');
    if (parts.length < 2) return [];
    const month = meses[parts[0].trim()];
    const year  = parseInt(parts[1].trim());
    if (month === undefined || isNaN(year)) return [];
    const target = parseInt(dayOfWeek);
    const days = new Date(year, month + 1, 0).getDate();
    const dates = [];
    for (let d = 1; d <= days; d++) {
      if (new Date(year, month, d).getDay() === target) dates.push(d);
    }
    return dates;
  } catch { return []; }
}

const MESES = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];
const ymToLabel = (ym) => { const [y, m] = ym.split('-').map(Number); const l = `${MESES[m - 1]} de ${y}`; return l.charAt(0).toUpperCase() + l.slice(1); };
const labelToYm = (label) => {
  const parts = (label || '').toLowerCase().split(' de ');
  const m = MESES.indexOf((parts[0] || '').trim()); const y = parseInt(parts[1], 10);
  return m >= 0 && y ? `${y}-${String(m + 1).padStart(2, '0')}` : '';
};
const addMonths = (ym, n) => { const [y, m] = ym.split('-').map(Number); const d = new Date(y, m - 1 + n, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
const thisYm = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };

function countClassesInPeriod(dayOfWeek, nextPeriodLabel) {
  const dates = getClassDatesInPeriod(dayOfWeek, nextPeriodLabel);
  return dates.length > 0 ? dates.length : null;
}

// Una card de renovación por paquete
const RenewalCard = ({ pkg, index, onRenew, onDelete, pricing, existingPeriods = [] }) => {
  // Mes a generar: antes era siempre "el mes siguiente al último abono", y si
  // el alumno había salteado un mes se generaba el que no correspondía. Ahora
  // se elige; por defecto el sugerido, salvo que ya haya pasado (entonces el
  // mes actual).
  const suggestedYm = labelToYm(pkg.nextPeriodLabel) || thisYm();
  const [targetYm, setTargetYm] = useState(() => (suggestedYm < thisYm() ? thisYm() : suggestedYm));
  const monthOptions = [...new Set([suggestedYm, thisYm(), addMonths(thisYm(), 1), addMonths(thisYm(), 2)])].sort();
  const slotKey = `${pkg.dayOfWeek}|${pkg.startTime}`;
  const alreadyHas = existingPeriods.includes(`${targetYm}|${slotKey}`);
  const periodLabel = ymToLabel(targetYm);
  const prevAmount      = pkg.baseAmount || pkg.amount || 0;
  const tariff           = getTariff(pricing, pkg.classType, pkg.duration);
  const [newAmount, setNewAmount]   = useState(pkg.amount || 0);
  const [payMethod, setPayMethod]   = useState('transferencia');
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting]     = useState(false);
  // Matrícula agregada a mano (cuando no se sumó sola por configuración).
  const [addMatricula, setAddMatricula] = useState(false);
  const canAddMatricula = !(pkg.isDecemberRenewal && pkg.matricula > 0);
  const manualMatricula = addMatricula && canAddMatricula ? Math.round((Number(newAmount) || 0) * matriculaPct() / 100) : 0;
  const totalToCharge   = (Number(newAmount) || 0) + manualMatricula;

  const quickOptions = [
    { label: 'Sin cambio',    value: prevAmount },
    { label: '+10%', value: Math.round(prevAmount * 1.10) },
    { label: '+15%', value: Math.round(prevAmount * 1.15) },
  ];

  const diff     = newAmount - prevAmount;
  const diffPct  = prevAmount > 0 ? ((diff / prevAmount) * 100).toFixed(0) : 0;
  // En el mes en curso solo se generan las clases de hoy en adelante.
  const isCurrentMonth = targetYm === thisYm();
  const classDates  = getClassDatesInPeriod(pkg.dayOfWeek, periodLabel).filter(d => !isCurrentMonth || d >= new Date().getDate());
  const classCount  = classDates.length > 0 ? classDates.length : null;
  const dayLabel    = daysOfWeekFull.find(d => d.value === pkg.dayOfWeek)?.label || '';
  const monthShort  = periodLabel.split(' de ')[0];

  const handleConfirm = async () => {
    setConfirming(true);
    try {
      await onRenew(pkg, totalToCharge, payMethod, targetYm);
    } finally {
      setConfirming(false);
    }
  };

  const handleDelete = async () => {
    setDeleting(true);
    try { await onDelete(pkg); } finally { setDeleting(false); }
  };

  return (
    <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">

      {/* Header de la clase */}
      <div className="bg-gradient-to-r from-violet-700 to-violet-500 px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex-1 min-w-0">
            <p className="text-white font-bold text-sm">
              {mapClassTypeToSpanish(pkg.classType)} · {dayLabel} {pkg.startTime}
            </p>
            <p className="text-violet-200 text-xs mt-0.5">
              Mes a generar:{' '}
              <select value={targetYm} onChange={(e) => setTargetYm(e.target.value)}
                className="ml-1 rounded-lg bg-white/20 text-white font-bold text-xs px-1.5 py-0.5 border border-white/30 focus:outline-none">
                {monthOptions.map(ym => <option key={ym} value={ym} className="text-gray-900">{ymToLabel(ym)}{ym === suggestedYm ? ' (sigue al último)' : ''}{ym === thisYm() ? ' (este mes)' : ''}</option>)}
              </select>
            </p>
            {suggestedYm < thisYm() && targetYm !== suggestedYm && (
              <p className="text-[10px] text-violet-100 mt-1">El último abono termina antes de {ymToLabel(suggestedYm).split(' de ')[0]}: te propongo este mes.</p>
            )}
            {isCurrentMonth && <p className="text-[10px] text-violet-100 mt-1">Mes en curso: solo se agendan las clases desde hoy. Ajustá el monto si corresponde.</p>}
            {alreadyHas && <p className="text-[11px] font-semibold text-amber-200 mt-1">⚠️ Ya tiene un abono cargado en este horario para {periodLabel}.</p>}
          </div>
          <div className="flex items-center gap-2 flex-shrink-0">
            {classCount && (
              <div className="text-right bg-white/15 rounded-xl px-3 py-1.5">
                <p className="text-white font-black text-lg leading-none">{classCount}</p>
                <p className="text-violet-200 text-[9px] uppercase tracking-wide">clases</p>
              </div>
            )}
            <button
              onClick={handleDelete}
              disabled={deleting}
              title="Quitar este abono de la renovación"
              className="w-7 h-7 flex items-center justify-center rounded-lg bg-white/15 hover:bg-red-500 text-white transition disabled:opacity-50"
            >
              {deleting
                ? <div className="w-3 h-3 border-2 border-white border-t-transparent rounded-full animate-spin"/>
                : <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/>
                  </svg>
              }
            </button>
          </div>
        </div>
      </div>

      {/* Fechas de las clases */}
      {classDates.length > 0 && (
        <div className="px-4 py-2.5 bg-violet-50 border-b border-violet-100 flex flex-wrap gap-1.5">
          {classDates.map(d => (
            <span key={d} className="inline-flex items-center text-[11px] font-bold text-violet-700 bg-white border border-violet-200 rounded-lg px-2 py-0.5">
              {dayLabel.slice(0,3)} {d}
            </span>
          ))}
        </div>
      )}

      <div className="p-4 space-y-4">

        {/* Matrícula de diciembre */}
        {pkg.isDecemberRenewal && pkg.matricula > 0 && (
          <div className="flex items-center gap-3 p-3 bg-amber-50 border border-amber-200 rounded-xl">
            <span className="text-2xl">🎓</span>
            <div>
              <p className="text-xs font-bold text-amber-800 uppercase">Matrícula anual incluida</p>
              <p className="text-xs text-amber-700">Cuota base {formatMoneyAr(pkg.baseAmount)} + Matrícula {formatMoneyAr(pkg.matricula)}</p>
            </div>
          </div>
        )}

        {/* Comparativa de monto */}
        <div>
          <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-2">Monto del abono</p>

          {/* Monto anterior */}
          <div className="flex items-center justify-between text-sm text-gray-500 mb-2">
            <span>Período anterior</span>
            <span className="font-semibold">{formatMoneyAr(prevAmount)}</span>
          </div>

          {/* Botones rápidos */}
          <div className="grid grid-cols-3 gap-1.5 mb-2">
            {quickOptions.map(opt => (
              <button key={opt.label} type="button" onClick={() => setNewAmount(opt.value)}
                className={`py-2 rounded-xl text-[11px] font-bold transition border
                  ${newAmount === opt.value
                    ? 'bg-violet-600 text-white border-violet-600'
                    : 'bg-gray-50 text-gray-600 border-gray-200 hover:border-violet-300'}`}>
                {opt.label}
                <span className="block text-[9px] font-normal opacity-80">{formatMoneyAr(opt.value)}</span>
              </button>
            ))}
          </div>

          {/* Input monto */}
          <MoneyInput
            value={newAmount}
            onValueChange={setNewAmount}
            className="w-full px-3 py-2.5 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-violet-400 transition"
            placeholder="0"
          />

          {/* Precio de lista — sólo referencia, no reemplaza el monto propuesto arriba (basado en el último pago real) */}
          {tariff > 0 && (
            <button type="button" onClick={() => setNewAmount(tariff)}
              className="w-full mt-1.5 py-1.5 rounded-lg text-[10px] font-semibold border border-dashed border-gray-300 text-gray-500 hover:border-violet-300 hover:text-violet-600 transition flex items-center justify-center gap-1.5">
              Precio de lista: <span className="font-black">{formatMoneyAr(tariff)}</span>
            </button>
          )}

          {/* Diferencia */}
          {diff !== 0 && (
            <div className={`mt-2 flex items-center gap-2 text-xs font-semibold ${diff > 0 ? 'text-amber-600' : 'text-green-600'}`}>
              <span>{diff > 0 ? '↑' : '↓'} {diff > 0 ? '+' : ''}{formatMoneyAr(diff)} ({diff > 0 ? '+' : ''}{diffPct}% vs período anterior)</span>
            </div>
          )}
        </div>

        {/* Matrícula manual */}
        {canAddMatricula && (
          <label className="flex items-center gap-3 p-3 rounded-xl border border-gray-200 bg-white cursor-pointer hover:border-amber-300 transition">
            <input type="checkbox" checked={addMatricula} onChange={e => setAddMatricula(e.target.checked)} className="w-4 h-4 accent-amber-500" />
            <span className="flex-1">
              <span className="block text-sm font-semibold text-gray-800">Sumar matrícula ({matriculaPct()}%)</span>
              {addMatricula && <span className="block text-xs text-amber-700">+ {formatMoneyAr(manualMatricula)} sobre la cuota</span>}
            </span>
          </label>
        )}

        {/* Método de pago */}
        <div>
          <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-2">Método de pago</p>
          <div className="grid grid-cols-3 gap-1.5">
            {PAYMENT_METHODS.map(m => (
              <button key={m.id} type="button" onClick={() => setPayMethod(m.id)}
                className={`py-2 rounded-xl text-[11px] font-bold flex flex-col items-center gap-0.5 transition border
                  ${payMethod === m.id
                    ? 'bg-violet-600 text-white border-violet-600'
                    : 'bg-gray-50 text-gray-600 border-gray-200 hover:border-violet-300'}`}>
                <span className="text-base">{m.icon}</span>
                {m.label}
              </button>
            ))}
          </div>
        </div>

        {/* Resumen final */}
        <div className={`flex items-center justify-between p-3 rounded-xl font-bold
          ${(pkg.isDecemberRenewal && pkg.matricula > 0) || manualMatricula > 0 ? 'bg-amber-50 border border-amber-200' : 'bg-violet-50 border border-violet-100'}`}>
          <span className="text-sm text-gray-700">Total a cobrar</span>
          <span className="text-lg text-violet-800">{formatMoneyAr(totalToCharge)}</span>
        </div>

        {/* Botón confirmar */}
        <button onClick={handleConfirm} disabled={confirming}
          className="w-full py-3 rounded-xl bg-gradient-to-r from-violet-600 to-violet-500 hover:from-violet-700 hover:to-violet-600 text-white font-black text-sm shadow-lg shadow-violet-200 transition disabled:opacity-50 flex items-center justify-center gap-2">
          {confirming
            ? <><div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"/>Generando...</>
            : <>
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/>
                </svg>
                Confirmar renovación{classCount ? ` (${classCount} clases)` : ''}
              </>
          }
        </button>
      </div>
    </div>
  );
};

export const RenewSubscriptionModal = ({ isOpen, onClose, renewalData, onRenew, onDeletePackage, db, appId }) => {
  const { pricing } = usePricing(db, appId);
  if (!isOpen || !renewalData) return null;
  const { student, packages } = renewalData;

  const handleRenew = (pkg, amount, payMethod, targetYm) => onRenew(student, pkg, amount, payMethod, targetYm);

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="md">
      <div className="flex flex-col max-h-[90vh]">

        {/* Header */}
        <div className="flex-shrink-0 px-5 py-4 border-b border-gray-100">
          <div className="flex items-center gap-3">
            {student?.photoURL ? (
              <img src={student.photoURL} className="w-10 h-10 rounded-full object-cover flex-shrink-0 ring-2 ring-violet-200" alt="" />
            ) : (
              <div className="w-10 h-10 rounded-full bg-violet-100 flex items-center justify-center text-violet-700 font-black flex-shrink-0">
                {(student?.name || '?')[0].toUpperCase()}
              </div>
            )}
            <div className="flex-1 min-w-0">
              <h2 className="font-black text-gray-900 text-base truncate">Renovar abono</h2>
              <p className="text-violet-600 text-sm font-semibold truncate">{student?.name}</p>
            </div>
          </div>
        </div>

        {/* Contenido scrollable */}
        <div className="flex-grow overflow-y-auto p-4 space-y-4 bg-gray-50">
          {packages.length > 0 ? (
            packages.map((pkg, index) => (
              <RenewalCard key={`${pkg.classType}-${pkg.dayOfWeek}-${pkg.startTime}`} pkg={pkg} index={index} onRenew={handleRenew} onDelete={onDeletePackage} pricing={pricing} existingPeriods={renewalData.existingPeriods || []} />
            ))
          ) : (
            <div className="text-center py-10 text-gray-500">
              <div className="text-4xl mb-2">📦</div>
              <p className="font-medium">Sin abonos para renovar</p>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex-shrink-0 px-5 py-3 border-t border-gray-100">
          <button onClick={onClose}
            className="w-full py-2.5 rounded-xl bg-gray-100 text-gray-600 text-sm font-semibold hover:bg-gray-200 transition">
            Cerrar
          </button>
        </div>
      </div>
    </Modal>
  );
};
