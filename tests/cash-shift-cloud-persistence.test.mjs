import test from 'node:test';
import assert from 'node:assert/strict';
import {
  commitAfterCloudConfirmation,
  persistCashShiftWithClient
} from '../src/services/cashShiftCloudPersistence.ts';

const register = { id: 'cloud-register-1', branch_id: 'branch-1' };
const openShift = {
  id: 'local-shift-1',
  shiftNumber: 4,
  tenantId: 'tenant-1',
  terminalId: '00001',
  cashRegisterId: 'local-register-1',
  openedBy: { userId: 'user-1', userName: 'Cajero', userRole: 'CAJERO' },
  openedAt: '2026-12-07T09:00:00.000Z',
  initialCashFloat: 50000,
  status: 'OPEN',
  movements: [],
  systemSummary: {
    cashSales: 10000,
    cardSales: 0,
    sinpeSales: 0,
    totalSales: 10000,
    subtotal: 8850,
    totalTax: 1150,
    serviceTax10: 0,
    totalInflows: 0,
    totalOutflows: 0,
    expectedCashInDrawer: 60000,
    invoicesCount: 1
  }
};

function fakeClient({ updateResult = { data: { id: 'cloud-shift-1' }, error: null }, insertResult = { data: { id: 'cloud-shift-new' }, error: null } } = {}) {
  const calls = [];
  const builder = {
    update(payload) { calls.push({ method: 'update', payload }); return this; },
    insert(payload) { calls.push({ method: 'insert', payload }); return this; },
    eq(column, value) { calls.push({ method: 'eq', column, value }); return this; },
    select(columns) { calls.push({ method: 'select', columns }); return this; },
    maybeSingle() { return Promise.resolve(updateResult); },
    single() { return Promise.resolve(insertResult); }
  };
  return { client: { from(table) { calls.push({ method: 'from', table }); return builder; } }, calls };
}

test('actualiza el turno remoto encontrado por legacy_id dentro del tenant correcto', async () => {
  const { client, calls } = fakeClient();
  const existingShifts = [{
    id: 'cloud-shift-1',
    cash_register_id: 'cloud-register-1',
    status: 'OPEN',
    legacy_id: 'local-shift-1'
  }];
  const closedShift = {
    ...openShift,
    status: 'CLOSED',
    closedAt: '2026-12-07T17:00:00.000Z',
    countedCash: 60000,
    countedCards: 0,
    countedSinpe: 0,
    cashDifference: 0,
    zReportGenerated: true
  };

  const result = await persistCashShiftWithClient(client, {
    tenantId: 'tenant-1',
    register,
    shift: closedShift,
    existingShifts,
    deviceKey: 'device-key-12345678'
  });

  assert.deepEqual(result, { id: 'cloud-shift-1', kind: 'updated', status: 'CLOSED' });
  assert.equal(calls.some(call => call.method === 'insert'), false);
  assert.deepEqual(calls.filter(call => call.method === 'eq'), [
    { method: 'eq', column: 'tenant_id', value: 'tenant-1' },
    { method: 'eq', column: 'id', value: 'cloud-shift-1' }
  ]);
  const payload = calls.find(call => call.method === 'update').payload;
  assert.equal(payload.tenant_id, 'tenant-1');
  assert.equal(payload.status, 'CLOSED');
  assert.equal(payload.closed_at, '2026-12-07T17:00:00.000Z');
  assert.equal(payload.legacy_id, 'local-shift-1');
});

test('un error o una respuesta vacía no permite confirmar el cierre local', async () => {
  for (const updateResult of [
    { data: null, error: { message: 'network unavailable' } },
    { data: null, error: null }
  ]) {
    const { client } = fakeClient({ updateResult });
    let localCommitted = false;
    await assert.rejects(
      commitAfterCloudConfirmation(
        () => persistCashShiftWithClient(client, {
          tenantId: 'tenant-1',
          register,
          shift: { ...openShift, status: 'CLOSED', closedAt: '2026-12-07T17:00:00.000Z' },
          existingShifts: [{
            id: 'cloud-shift-1',
            cash_register_id: 'cloud-register-1',
            status: 'OPEN',
            legacy_id: 'local-shift-1'
          }],
          deviceKey: 'device-key-12345678'
        }),
        () => { localCommitted = true; }
      ),
      /Supabase|turno en Supabase/
    );
    assert.equal(localCommitted, false);
  }
});

test('la apertura no se inserta si otra fila del mismo tenant ya está abierta en esa caja', async () => {
  const { client, calls } = fakeClient();
  await assert.rejects(
    persistCashShiftWithClient(client, {
      tenantId: 'tenant-1',
      register,
      shift: openShift,
      existingShifts: [{
        id: 'other-cloud-shift',
        cash_register_id: 'cloud-register-1',
        status: 'OPEN',
        legacy_id: 'other-local-shift'
      }],
      deviceKey: 'device-key-12345678'
    }),
    /otro turno abierto/
  );
  assert.equal(calls.some(call => call.method === 'insert' || call.method === 'update'), false);
});
