import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getDefaultEmployeeCreditPeriodValue,
  getEmployeeCreditPeriodRange,
  summarizeEmployeeConsumption
} from '../src/services/employeeCreditPeriod.ts';

test('el día usa medianoche de Costa Rica y un límite exclusivo al día siguiente', () => {
  assert.deepEqual(getEmployeeCreditPeriodRange('day', '2026-12-05'), {
    startAt: '2026-12-05T06:00:00.000Z',
    endAt: '2026-12-06T06:00:00.000Z',
    label: '5 dic 2026'
  });
});

test('la semana comienza lunes y cubre siete días calendario', () => {
  const range = getEmployeeCreditPeriodRange('week', '2026-12-05');
  assert.equal(range.startAt, '2026-11-30T06:00:00.000Z');
  assert.equal(range.endAt, '2026-12-07T06:00:00.000Z');
  assert.match(range.label, /Semana del/);
});

test('el mes y el año respetan límites de calendario', () => {
  assert.deepEqual(getEmployeeCreditPeriodRange('month', '2026-12'), {
    startAt: '2026-12-01T06:00:00.000Z',
    endAt: '2027-01-01T06:00:00.000Z',
    label: 'diciembre de 2026'
  });
  assert.deepEqual(getEmployeeCreditPeriodRange('year', '2026'), {
    startAt: '2026-01-01T06:00:00.000Z',
    endAt: '2027-01-01T06:00:00.000Z',
    label: '2026'
  });
});

test('valida fechas y períodos mal formados', () => {
  assert.throws(() => getEmployeeCreditPeriodRange('day', '2026-02-30'), /fecha válida/i);
  assert.throws(() => getEmployeeCreditPeriodRange('month', '2026-13'), /mes válido/i);
  assert.throws(() => getEmployeeCreditPeriodRange('year', '26'), /año válido/i);
});

test('el valor por defecto usa la fecha local de Costa Rica', () => {
  const now = new Date('2026-12-05T03:30:00.000Z');
  assert.equal(getDefaultEmployeeCreditPeriodValue('day', now), '2026-12-04');
  assert.equal(getDefaultEmployeeCreditPeriodValue('month', now), '2026-12');
  assert.equal(getDefaultEmployeeCreditPeriodValue('year', now), '2026');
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
