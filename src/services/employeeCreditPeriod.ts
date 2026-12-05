import type { EmployeeCreditTransaction } from './employeeCreditService.ts';

export type EmployeeConsumptionPeriod = 'day' | 'week' | 'month' | 'year';

export interface EmployeeCreditPeriodRange {
  startAt: string;
  endAt: string;
  label: string;
}

export interface EmployeeConsumptionSummary {
  employeeId: string;
  employeeName: string;
  charges: number;
  voids: number;
  netConsumption: number;
  chargeCount: number;
  movementCount: number;
}

const COSTA_RICA_TIME_ZONE = 'America/Costa_Rica';
const COSTA_RICA_UTC_OFFSET = '-06:00';

function dateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function parseDateKey(value: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('Selecciona una fecha válida.');
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || dateKey(parsed) !== value) throw new Error('Selecciona una fecha válida.');
  return parsed;
}

function costaRicaDateParts(now: Date): { year: string; month: string; day: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: COSTA_RICA_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return { year: values.year, month: values.month, day: values.day };
}

function toCostaRicaStart(date: string): string {
  return new Date(`${date}T00:00:00.000${COSTA_RICA_UTC_OFFSET}`).toISOString();
}

function formatDate(date: string): string {
  return new Intl.DateTimeFormat('es-CR', {
    timeZone: COSTA_RICA_TIME_ZONE,
    day: 'numeric',
    month: 'short',
    year: 'numeric'
  }).format(new Date(`${date}T12:00:00.000Z`));
}

function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function getDefaultEmployeeCreditPeriodValue(period: EmployeeConsumptionPeriod, now = new Date()): string {
  const { year, month, day } = costaRicaDateParts(now);
  if (period === 'year') return year;
  if (period === 'month') return `${year}-${month}`;
  return `${year}-${month}-${day}`;
}

export function getEmployeeCreditPeriodRange(
  period: EmployeeConsumptionPeriod,
  value: string
): EmployeeCreditPeriodRange {
  let startDate: string;
  let endDate: string;
  let label: string;

  if (period === 'day' || period === 'week') {
    const chosen = parseDateKey(value);
    if (period === 'day') {
      startDate = dateKey(chosen);
      const nextDay = new Date(chosen);
      nextDay.setUTCDate(nextDay.getUTCDate() + 1);
      endDate = dateKey(nextDay);
      label = formatDate(startDate);
    } else {
      const monday = new Date(chosen);
      const daysSinceMonday = (monday.getUTCDay() + 6) % 7;
      monday.setUTCDate(monday.getUTCDate() - daysSinceMonday);
      const nextMonday = new Date(monday);
      nextMonday.setUTCDate(nextMonday.getUTCDate() + 7);
      const lastDay = new Date(nextMonday);
      lastDay.setUTCDate(lastDay.getUTCDate() - 1);
      startDate = dateKey(monday);
      endDate = dateKey(nextMonday);
      label = `Semana del ${formatDate(startDate)} al ${formatDate(dateKey(lastDay))}`;
    }
  } else if (period === 'month') {
    const match = /^(\d{4})-(\d{2})$/.exec(value);
    const month = match ? Number(match[2]) : 0;
    if (!match || month < 1 || month > 12) throw new Error('Selecciona un mes válido.');
    const year = Number(match[1]);
    startDate = `${match[1]}-${match[2]}-01`;
    const nextMonth = new Date(Date.UTC(year, month, 1));
    endDate = dateKey(nextMonth);
    label = new Intl.DateTimeFormat('es-CR', { timeZone: COSTA_RICA_TIME_ZONE, month: 'long', year: 'numeric' })
      .format(new Date(`${startDate}T12:00:00.000Z`));
  } else {
    if (!/^\d{4}$/.test(value) || Number(value) < 1 || Number(value) > 9998) throw new Error('Selecciona un año válido.');
    const year = Number(value);
    startDate = `${value}-01-01`;
    endDate = `${String(year + 1).padStart(4, '0')}-01-01`;
    label = value;
  }

  return {
    startAt: toCostaRicaStart(startDate),
    endAt: toCostaRicaStart(endDate),
    label
  };
}

export function summarizeEmployeeConsumption(
  transactions: EmployeeCreditTransaction[]
): EmployeeConsumptionSummary[] {
  const summaries = new Map<string, EmployeeConsumptionSummary>();
  transactions.forEach(transaction => {
    if (transaction.type !== 'CHARGE' && transaction.type !== 'VOID') return;
    const summary = summaries.get(transaction.employeeId) || {
      employeeId: transaction.employeeId,
      employeeName: transaction.employeeName,
      charges: 0,
      voids: 0,
      netConsumption: 0,
      chargeCount: 0,
      movementCount: 0
    };
    if (transaction.type === 'CHARGE') {
      summary.charges = roundMoney(summary.charges + transaction.amount);
      summary.chargeCount += 1;
    } else {
      summary.voids = roundMoney(summary.voids + transaction.amount);
    }
    summary.netConsumption = roundMoney(summary.charges - summary.voids);
    summary.movementCount += 1;
    summaries.set(transaction.employeeId, summary);
  });
  return [...summaries.values()].sort((left, right) => left.employeeName.localeCompare(right.employeeName, 'es'));
}
