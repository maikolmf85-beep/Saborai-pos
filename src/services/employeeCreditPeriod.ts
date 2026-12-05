import type { EmployeeCreditTransaction } from './employeeCreditService.ts';

export interface EmployeeCreditDateSelection {
  startDate: string;
  endDate: string;
}

export interface EmployeeCreditDateRange extends EmployeeCreditDateSelection {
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

function parseDateKey(value: string, field: 'Desde' | 'Hasta'): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`Selecciona una fecha válida para «${field}».`);
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || dateKey(parsed) !== value) {
    throw new Error(`Selecciona una fecha válida para «${field}».`);
  }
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

export function getDefaultEmployeeCreditDateSelection(now = new Date()): EmployeeCreditDateSelection {
  const { year, month, day } = costaRicaDateParts(now);
  const today = `${year}-${month}-${day}`;
  return { startDate: today, endDate: today };
}

export function getEmployeeCreditDateRange(startDate: string, endDate: string): EmployeeCreditDateRange {
  const parsedStart = parseDateKey(startDate, 'Desde');
  const parsedEnd = parseDateKey(endDate, 'Hasta');
  if (parsedStart.getTime() > parsedEnd.getTime()) {
    throw new Error('La fecha «Desde» no puede ser posterior a «Hasta».');
  }

  const endExclusive = new Date(parsedEnd);
  endExclusive.setUTCDate(endExclusive.getUTCDate() + 1);
  const exclusiveEndDate = dateKey(endExclusive);
  return {
    startDate,
    endDate,
    startAt: toCostaRicaStart(startDate),
    endAt: toCostaRicaStart(exclusiveEndDate),
    label: `Del ${formatDate(startDate)} al ${formatDate(endDate)}`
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
