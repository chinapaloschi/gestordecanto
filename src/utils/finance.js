// Cálculo único de "lo cobrado". Antes cada pantalla (Panel de hoy,
// Finanzas, Estadísticas) tenía su propia versión y no coincidían:
//  - Finanzas no contaba las clases sueltas (su cobro se guarda en la clase,
//    no en payments).
//  - Panel y Estadísticas contaban como cobrada la deuda condonada.
// Reglas (una sola vez, acá):
//  - Un pago cuenta si tiene monto > 0, está pagado (paidAt, status 'paid'
//    o isPaidForPackage) y no es una condonación.
//  - Una clase suelta cuenta si está paga, no cancelada, no condonada; el
//    monto es paidAmount (con recargo) o, si no está, price.
//  - Dos formas de agrupar por mes:
//      'period' → el mes al que corresponde (el del abono o la clase).
//      'paid'   → el mes en que entró la plata (fecha de pago).

export const two = (n) => String(n).padStart(2, '0');

export function toJsDate(v) {
  if (!v) return null;
  if (v instanceof Date) return isNaN(v) ? null : v;
  if (typeof v.toDate === 'function') return v.toDate();
  if (typeof v.seconds === 'number') return new Date(v.seconds * 1000);
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return new Date(`${v}T12:00:00`);
  const d = new Date(v);
  return isNaN(d) ? null : d;
}

export function ymdOf(v) {
  if (!v) return '';
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
  const d = toJsDate(v);
  return d ? `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}` : '';
}
export const ymOf = (v) => ymdOf(v).slice(0, 7);

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

export function isPaidPayment(p) {
  if (!p || num(p.amount) <= 0) return false;
  if (p.paymentMethod === 'condonado') return false;
  return !!(p.paidAt || p.status === 'paid' || p.isPaidForPackage === true);
}

export function isPaidSingleClass(c) {
  if (!c || c.scheduleType !== 'single' || !c.isPaid) return false;
  if (c.status === 'cancelled' || c.paymentMethod === 'condonado') return false;
  return singleClassAmount(c) > 0;
}
export const singleClassAmount = (c) => num(c?.paidAmount ?? c?.price);

const KIND = { abono_flexible: 'flex', monthly_package_payment: 'abono' };

// Lista normalizada de todo lo cobrado (abonos, flexibles, clases sueltas
// y, si se pasan, ingresos extra).
export function collectIncome({ payments = [], classes = [], extraIncomes = [] } = {}) {
  const out = [];
  for (const p of payments) {
    if (!isPaidPayment(p)) continue;
    const paidYmd = ymdOf(p.paidAt) || ymdOf(p.paymentDate);
    out.push({
      kind: KIND[p.paymentMethod] || 'pago', id: p.id, studentId: p.studentId, studentName: p.studentName || '',
      amount: num(p.amount), paidYmd,
      periodYm: ymOf(p.periodStartDate) || ymOf(p.classDate) || paidYmd.slice(0, 7),
      src: p,
    });
  }
  for (const c of classes) {
    if (!isPaidSingleClass(c)) continue;
    const paidYmd = ymdOf(c.paidAt) || ymdOf(c.classDate);
    out.push({
      kind: 'clase', id: c.id, studentId: c.studentId, studentName: c.studentName || '',
      amount: singleClassAmount(c), paidYmd, periodYm: ymOf(c.classDate) || paidYmd.slice(0, 7), src: c,
    });
  }
  for (const e of extraIncomes) {
    const amount = num(e?.amount); if (amount <= 0) continue;
    const paidYmd = ymdOf(e.date) || ymdOf(e.paymentDate);
    out.push({ kind: 'extra', id: e.id, studentId: null, studentName: e.description || '', amount, paidYmd, periodYm: paidYmd.slice(0, 7), src: e });
  }
  return out;
}

export function incomeByMonth(entries, mode = 'period') {
  const by = {};
  for (const e of entries) {
    const k = mode === 'paid' ? e.paidYmd.slice(0, 7) : e.periodYm;
    if (k) by[k] = (by[k] || 0) + e.amount;
  }
  return by;
}

// Atajo para Panel y Estadísticas: cobrado por mes del período.
export const paidByPeriodMonth = (payments, classes) => incomeByMonth(collectIncome({ payments, classes }), 'period');

// ─── Deuda de un alumno ────────────────────────────────────────────────────
// Lo impago: abonos mensuales sin pagar, clases sueltas sin pagar (no
// canceladas) y el saldo de abonos flexibles. Es deuda lo de este mes y los
// anteriores; lo cargado para meses que no empezaron es "próximo".
// surcharge: (items, getAmount, getPeriodDate, refDate) => { total, anyApplied }
export function computeStudentDebt({ classes = [], payments = [], todayYmd, surcharge } = {}) {
  const unpaidSingles = classes.filter(c => c && !c.isPaid && c.scheduleType === 'single' && c.status !== 'cancelled');
  const unpaidPackages = payments.filter(p => p && !p.isPaidForPackage && p.paymentMethod === 'monthly_package_payment');
  const unpaidFlex = payments
    .filter(p => p && p.paymentMethod === 'abono_flexible' && p.isPaidForPackage === false)
    .map(p => {
      const total = num(p.amount);
      const porClase = num(p.montoPorClase) || (num(p.clasesTotal) ? Math.round(total / num(p.clasesTotal)) : total);
      return { ...p, amount: Math.max(total - num(p.clasesPagadas) * porClase, 0) };
    })
    .filter(p => p.amount > 0);

  const unpaidItems = [
    ...unpaidPackages.map(p => ({ type: 'package', ...p })),
    ...unpaidSingles.map(c => ({ type: 'class', ...c })),
    ...unpaidFlex.map(p => ({ type: 'flex_credit', ...p })),
  ].sort((a, b) => String(a.classDate || a.periodStartDate || '').localeCompare(String(b.classDate || b.periodStartDate || '')));

  const amountOf = (it) => num(it.amount || it.price);
  const curYM = String(todayYmd || ymdOf(new Date())).slice(0, 7);
  const itemYM = (it) => String(it.classDate || it.periodStartDate || '').slice(0, 7);
  const dueItems = unpaidItems.filter(it => { const m = itemYM(it); return !m || m <= curYM; });
  const upcomingItems = unpaidItems.filter(it => !dueItems.includes(it));
  const pendingBalance = dueItems.reduce((s, it) => s + amountOf(it), 0);
  const upcomingBalance = upcomingItems.reduce((s, it) => s + amountOf(it), 0);
  let withSurcharge = { total: pendingBalance, anyApplied: false };
  if (typeof surcharge === 'function') {
    withSurcharge = surcharge(dueItems, amountOf, (it) => it.periodStartDate || it.classDate, new Date(`${todayYmd || ymdOf(new Date())}T00:00:00`));
  }
  return {
    unpaidItems, dueItems, upcomingItems,
    unpaidSingles, unpaidPackages, unpaidFlex,
    pendingBalance, upcomingBalance,
    pendingBalanceWithSurcharge: withSurcharge.total, surchargeApplies: withSurcharge.anyApplied,
  };
}
