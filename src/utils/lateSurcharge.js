// Recargo por mora: 10% desde el día 9 del mes, y sólo sobre la deuda del
// mes en curso — nunca sobre saldo arrastrado de meses anteriores.
//
// Ver [[MainApp.jsx pendingBalanceWithSurcharge]], [[MarkPaymentForm.jsx
// totalConRecargo]] y el portal del alumno — las tres pantallas deben decidir
// "¿corresponde recargo?" de la misma forma, así que esa decisión vive acá.

import { getBusinessRules } from './businessRules.js';

// Porcentaje y día ahora salen de la configuración (utils/businessRules.js).
// Valores por defecto: 10% desde el día 9.
export const getLateSurchargeRate = () => 1 + getBusinessRules().lateSurchargePercent / 100;
export const getLateSurchargeDay = () => getBusinessRules().lateSurchargeDay;

export function isSamePeriodMonth(periodDateStr, refDate) {
  if (!periodDateStr) return false;
  const d = new Date(String(periodDateStr) + 'T12:00:00');
  if (isNaN(d.getTime())) return false;
  return d.getFullYear() === refDate.getFullYear() && d.getMonth() === refDate.getMonth();
}

export function surchargeApplies(periodDateStr, refDate) {
  return refDate.getDate() >= getLateSurchargeDay() && isSamePeriodMonth(periodDateStr, refDate);
}

export function withSurcharge(baseAmount, periodDateStr, refDate) {
  const applies = surchargeApplies(periodDateStr, refDate);
  return { amount: applies ? Math.round(baseAmount * getLateSurchargeRate()) : baseAmount, applies };
}

// Suma una lista de ítems de deuda, aplicando el recargo ítem por ítem según
// el período propio de cada uno (nunca sobre backlog de meses anteriores).
export function sumWithSurcharge(items, getAmount, getPeriodDate, refDate = new Date()) {
  let total = 0;
  let anyApplied = false;
  for (const item of items) {
    const { amount, applies } = withSurcharge(getAmount(item), getPeriodDate(item), refDate);
    total += amount;
    if (applies) anyApplied = true;
  }
  return { total, anyApplied };
}
