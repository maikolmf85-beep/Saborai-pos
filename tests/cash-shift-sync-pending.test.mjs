import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { isCloudTenantUuid } from '../src/services/cloudTenantUuid.ts';
import {
  mergePendingCashShiftState,
  syncPendingCashShiftBatch,
  updatePendingCashShiftSnapshots
} from '../src/services/pendingCashShiftSync.ts';
import { getTenantItem, setTenantItem } from '../src/services/tenantStorage.ts';

const tenantId = '550e8400-e29b-41d4-a716-446655440000';
const shift = (overrides = {}) => ({
  id: 'shift-local-1',
  shiftNumber: 1,
  tenantId,
  terminalId: '00001',
  cashRegisterId: 'register-local-1',
  cashRegisterName: 'Caja 01',
  terminalCode: '00001',
  openedBy: { userId: 'user-test', userName: 'Usuario de prueba', userRole: 'ADMIN' },
  participants: [],
  openedAt: '2026-12-17T20:00:00.000Z',
  initialCashFloat: 0,
  status: 'OPEN',
  notes: '',
  movements: [],
  systemSummary: { expectedCashInDrawer: 0 },
  ...overrides
});

function makeMemoryStorage() {
  const values = new Map();
  return {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); }
  };
}

test('el turno queda visible y en outbox durante inserción demorada/fallida; un reintento confirmado lo retira', async () => {
  const pending = { 'shift-local-1': shift() };
  let rejectInsert;
  const delayedInsert = syncPendingCashShiftBatch(pending, () => new Promise((resolve, reject) => {
    rejectInsert = reject;
  }));

  assert.deepEqual(Object.keys(pending), ['shift-local-1']);
  const visibleWhileWaiting = mergePendingCashShiftState(
    { activeShiftsMap: {}, shiftsHistory: [] }, pending
  );
  assert.equal(visibleWhileWaiting.state.activeShiftsMap['register-local-1'].status, 'OPEN');
  assert.deepEqual(Object.keys(visibleWhileWaiting.pending), ['shift-local-1']);

  rejectInsert(new Error('HTTP 500: respuesta de inserción no confirmada'));
  await assert.rejects(delayedInsert, /HTTP 500/);
  assert.deepEqual(Object.keys(pending), ['shift-local-1']);

  const retry = await syncPendingCashShiftBatch(pending, async () => ({
    confirmedShiftIds: ['shift-local-1']
  }));
  assert.deepEqual(retry.confirmedShiftIds, ['shift-local-1']);
  assert.deepEqual(retry.pending, {});
});

test('un refresh sin el turno remoto conserva la apertura; al leer su legacy_id confirmado deja el overlay', () => {
  const pending = { 'shift-local-1': shift() };
  const firstRefresh = mergePendingCashShiftState(
    { registers: [], activeShiftsMap: {}, shiftsHistory: [] },
    pending
  );
  assert.equal(firstRefresh.state.activeShiftsMap['register-local-1'].id, 'shift-local-1');
  assert.deepEqual(Object.keys(firstRefresh.pending), ['shift-local-1']);

  const confirmedRefresh = mergePendingCashShiftState(
    { registers: [], activeShiftsMap: {}, shiftsHistory: [] },
    pending,
    ['shift-local-1']
  );
  assert.deepEqual(confirmedRefresh.state.activeShiftsMap, {});
  assert.deepEqual(confirmedRefresh.pending, {});
});

test('recarga y cambio de vista recuperan solo el turno explícitamente pendiente, no una caché vieja', () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  globalThis.window = {};
  globalThis.localStorage = makeMemoryStorage();

  try {
    setTenantItem('shifts_map', { 'register-local-1': shift({ id: 'stale-shift' }) }, tenantId);
    setTenantItem('shifts_outbox', { 'shift-local-1': shift() }, tenantId);

    // Simula un contexto nuevo después de navegar o recargar: solo se rehidrata la outbox.
    const reloadedOutbox = getTenantItem('shifts_outbox', tenantId);
    const reloaded = mergePendingCashShiftState(
      { registers: [], activeShiftsMap: {}, shiftsHistory: [] },
      reloadedOutbox
    );

    assert.equal(reloaded.state.activeShiftsMap['register-local-1'].id, 'shift-local-1');
    assert.deepEqual(Object.keys(reloaded.pending), ['shift-local-1']);
    assert.equal(Object.values(reloaded.state.activeShiftsMap).some(item => item.id === 'stale-shift'), false);
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    if (previousStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = previousStorage;
  }
});

test('los cambios locales al turno pendiente actualizan la copia recuperable', () => {
  const opened = shift();
  const updated = shift({ systemSummary: { expectedCashInDrawer: 2500 } });
  const next = updatePendingCashShiftSnapshots(
    { 'shift-local-1': opened },
    { 'register-local-1': updated },
    []
  );
  assert.equal(next['shift-local-1'].systemSummary.expectedCashInDrawer, 2500);
});

test('tenant_default y tenants demo no cumplen el límite UUID requerido por cloud', () => {
  assert.equal(isCloudTenantUuid('tenant_default'), false);
  assert.equal(isCloudTenantUuid('tenant_demo_123'), false);
  assert.equal(isCloudTenantUuid('not-a-uuid'), false);
  assert.equal(isCloudTenantUuid(tenantId), true);
});

test('las operaciones de cash control validan UUID antes de tocar Supabase', async () => {
  const source = await readFile(new URL('../src/services/cashControlCloudService.ts', import.meta.url), 'utf8');
  assert.match(source, /async getCloudSnapshot\(tenantId: string\)[\s\S]*?if \(!isCloudTenantUuid\(tenantId\)\) throw/);
  assert.match(source, /async importLocalConfiguration\(tenantId: string[\s\S]*?if \(!isCloudTenantUuid\(tenantId\)\) throw/);
  assert.match(source, /subscribe\(tenantId: string, onChange: \(\) => void\): \(\) => void \{\s*if \(!isCloudTenantUuid\(tenantId\) \|\| !supabaseClient\)/);
});

test('CashShiftService persiste y rehidrata la outbox, mezcla tras refresh y no fabrica tenant_default', async () => {
  const source = await readFile(new URL('../src/services/cashShiftService.ts', import.meta.url), 'utf8');
  assert.match(source, /setTenantItem\(TENANT_KEY_SHIFTS_OUTBOX, this\.pendingCloudShifts, this\.tenantId\)/);
  assert.match(source, /getTenantItem<PendingCashShifts>\(TENANT_KEY_SHIFTS_OUTBOX, tenantId\)/);
  assert.match(source, /mergePendingCashShiftState\(cloudState, this\.pendingCloudShifts, confirmedPendingIds\)/);
  assert.match(source, /if \(isCloudTenantUuid\(activeTenantId\)\) this\.pendingCloudShifts\[newShift\.id\] = newShift/);
  assert.doesNotMatch(source, /tenantId: tenant\?\.id \|\| 'tenant_default'/);
});
