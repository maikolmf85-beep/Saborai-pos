import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getDefaultEmployeeCreditDateSelection,
  getEmployeeCreditDateRange,
  summarizeEmployeeConsumption
} from '../src/services/employeeCreditPeriod.ts';

test('un solo día usa medianoche de Costa Rica y un límite exclusivo al día siguiente', () => {
  const range = getEmployeeCreditDateRange('2026-12-05', '2026-12-05');
  assert.equal(range.startDate, '2026-12-05');
  assert.equal(range.endDate, '2026-12-05');
  assert.equal(range.startAt, '2026-12-05T06:00:00.000Z');
  assert.equal(range.endAt, '2026-12-06T06:00:00.000Z');
  assert.match(range.label, /^Del 5 dic 2026 al 5 dic 2026$/);
});

test('incluye las fechas Desde y Hasta al cruzar el mes o el año', () => {
  const range = getEmployeeCreditDateRange('2026-12-31', '2027-01-02');
  assert.equal(range.startAt, '2026-12-31T06:00:00.000Z');
  assert.equal(range.endAt, '2027-01-03T06:00:00.000Z');
  assert.match(range.label, /^Del 31 dic 2026 al 2 ene 2027$/);
});

test('valida fechas inexistentes, campos vacíos y rangos invertidos', () => {
  assert.throws(() => getEmployeeCreditDateRange('2026-02-30', '2026-03-01'), /fecha válida.*Desde/i);
  assert.throws(() => getEmployeeCreditDateRange('2026-02-28', '2026-02-29'), /fecha válida.*Hasta/i);
  assert.throws(() => getEmployeeCreditDateRange('', '2026-12-05'), /fecha válida.*Desde/i);
  assert.throws(() => getEmployeeCreditDateRange('2026-12-06', '2026-12-05'), /Desde.*no puede ser posterior.*Hasta/i);
});

test('inicializa Desde y Hasta con la fecha actual de Costa Rica', () => {
  const now = new Date('2026-12-05T03:30:00.000Z');
  assert.deepEqual(getDefaultEmployeeCreditDateSelection(now), {
    startDate: '2026-12-04',
    endDate: '2026-12-04'
  });
});

test('resume consumo por persona como cargos menos anulaciones, sin sumar abonos ni ajustes', () => {
  const summary = summarizeEmployeeConsumption([
    { employeeId: 'ana', employeeName: 'Ana', type: 'CHARGE', amount: 100.1 },
    { employeeId: 'ana', employeeName: 'Ana', type: 'CHARGE', amount: 50 },
    { employeeId: 'ana', employeeName: 'Ana', type: 'VOID', amount: 20.1 },
    { employeeId: 'ana', employeeName: 'Ana', type: 'PAYMENT', amount: 60 },
    { employeeId: 'ana', employeeName: 'Ana', type: 'ADJUSTMENT', amount: 10 },
    { employeeId: 'luz', employeeName: 'Luz', type: 'CHARGE', amount: 25 }
  ]);

  assert.deepEqual(summary, [
    { employeeId: 'ana', employeeName: 'Ana', charges: 150.1, voids: 20.1, netConsumption: 130, chargeCount: 2, movementCount: 3 },
    { employeeId: 'luz', employeeName: 'Luz', charges: 25, voids: 0, netConsumption: 25, chargeCount: 1, movementCount: 1 }
  ]);
});
