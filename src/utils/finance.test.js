import { describe, it, expect } from 'vitest';
import { collectIncome, incomeByMonth, isPaidPayment, isPaidSingleClass, ymOf, paidByPeriodMonth, computeStudentDebt } from './finance.js';

const ts = (iso) => ({ toDate: () => new Date(iso) });

describe('isPaidPayment', () => {
  it('abono pagado cuenta', () => expect(isPaidPayment({ amount: 50000, paidAt: ts('2026-12-03T10:00:00') })).toBe(true));
  it('abono pendiente no cuenta', () => expect(isPaidPayment({ amount: 50000, status: 'pending', paidAt: null })).toBe(false));
  it('condonado no cuenta aunque tenga paidAt', () => expect(isPaidPayment({ amount: 50000, paidAt: ts('2026-12-03'), status: 'paid', paymentMethod: 'condonado' })).toBe(false));
  it('monto 0 (beca) no cuenta', () => expect(isPaidPayment({ amount: 0, paidAt: ts('2026-12-03') })).toBe(false));
  it('status paid sin paidAt cuenta', () => expect(isPaidPayment({ amount: 1000, status: 'paid' })).toBe(true));
  it('flexible pagado completo cuenta', () => expect(isPaidPayment({ amount: 60000, paymentMethod: 'abono_flexible', isPaidForPackage: true, paymentDate: ts('2026-11-02') })).toBe(true));
});

describe('isPaidSingleClass', () => {
  it('clase suelta paga cuenta con el monto con recargo', () => {
    const c = { scheduleType: 'single', isPaid: true, price: 20000, paidAmount: 22000, classDate: '2026-12-10' };
    expect(isPaidSingleClass(c)).toBe(true);
    expect(collectIncome({ classes: [c] })[0].amount).toBe(22000);
  });
  it('sin paidAmount usa price', () => expect(collectIncome({ classes: [{ scheduleType: 'single', isPaid: true, price: 20000, classDate: '2026-12-10' }] })[0].amount).toBe(20000));
  it('cancelada no cuenta', () => expect(isPaidSingleClass({ scheduleType: 'single', isPaid: true, price: 1, status: 'cancelled' })).toBe(false));
  it('clase de abono no cuenta (ya está en el abono)', () => expect(isPaidSingleClass({ scheduleType: 'monthly', isPaid: true, price: 1 })).toBe(false));
  it('condonada no cuenta', () => expect(isPaidSingleClass({ scheduleType: 'single', isPaid: true, price: 1, paymentMethod: 'condonado' })).toBe(false));
});

describe('agrupar por mes', () => {
  // Abono de diciembre pagado el 28/11: por período es diciembre, por fecha de pago es noviembre.
  const payments = [{ id: 'a', amount: 80000, paidAt: ts('2026-11-28T15:00:00'), periodStartDate: '2026-12-01', paymentMethod: 'monthly_package_payment' }];
  const classes = [{ id: 'c', scheduleType: 'single', isPaid: true, price: 20000, classDate: '2026-12-05', paidAt: ts('2026-12-05T18:00:00') }];
  const e = collectIncome({ payments, classes, extraIncomes: [{ id: 'x', amount: 5000, date: '2026-11-15' }] });
  it('por período', () => expect(incomeByMonth(e, 'period')).toEqual({ '2026-12': 100000, '2026-11': 5000 }));
  it('por fecha de pago', () => expect(incomeByMonth(e, 'paid')).toEqual({ '2026-11': 85000, '2026-12': 20000 }));
  it('atajo del Panel sin ingresos extra', () => expect(paidByPeriodMonth(payments, classes)).toEqual({ '2026-12': 100000 }));
  it('ymOf acepta string, Date y Timestamp', () => {
    expect(ymOf('2026-03-15')).toBe('2026-03');
    expect(ymOf(new Date(2026, 2, 15))).toBe('2026-03');
    expect(ymOf(ts('2026-03-15T12:00:00'))).toBe('2026-03');
  });
});

describe('computeStudentDebt', () => {
  const today = '2026-12-14';
  const payments = [
    { id: 'nov', paymentMethod: 'monthly_package_payment', isPaidForPackage: false, amount: 80000, periodStartDate: '2026-11-01' },
    { id: 'dic', paymentMethod: 'monthly_package_payment', isPaidForPackage: true, amount: 80000, periodStartDate: '2026-12-01' },
    { id: 'ene', paymentMethod: 'monthly_package_payment', isPaidForPackage: false, amount: 90000, periodStartDate: '2027-01-01' },
    { id: 'flex', paymentMethod: 'abono_flexible', isPaidForPackage: false, amount: 60000, clasesTotal: 4, clasesPagadas: 1 },
  ];
  const classes = [
    { id: 's1', scheduleType: 'single', isPaid: false, price: 20000, classDate: '2026-12-10', status: 'scheduled' },
    { id: 's2', scheduleType: 'single', isPaid: false, price: 20000, classDate: '2026-12-11', status: 'cancelled' },
    { id: 'm1', scheduleType: 'monthly', isPaid: false, price: 20000, classDate: '2026-12-12' },
  ];
  const d = computeStudentDebt({ classes, payments, todayYmd: today });
  it('deuda = abono de noviembre + clase suelta + saldo del flexible', () => expect(d.pendingBalance).toBe(80000 + 20000 + 45000));
  it('el abono de enero es próximo, no deuda', () => expect(d.upcomingBalance).toBe(90000));
  it('la clase suelta cancelada no es deuda', () => expect(d.unpaidSingles.map(c => c.id)).toEqual(['s1']));
  it('las clases del abono no se cuentan aparte', () => expect(d.unpaidItems.some(i => i.id === 'm1')).toBe(false));
  it('sin nada impago, deuda 0', () => expect(computeStudentDebt({ classes: [], payments: [payments[1]], todayYmd: today }).pendingBalance).toBe(0));
  it('aplica el recargo que se le pase', () => {
    const r = computeStudentDebt({ classes, payments, todayYmd: today, surcharge: (items, amt) => ({ total: items.reduce((s, i) => s + amt(i), 0) * 1.1, anyApplied: true }) });
    expect(r.surchargeApplies).toBe(true);
    expect(Math.round(r.pendingBalanceWithSurcharge)).toBe(Math.round(145000 * 1.1));
  });
});
