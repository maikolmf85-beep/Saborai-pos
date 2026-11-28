import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  OFFLINE_INVENTORY_SYNC_PAUSED_CODE,
  isOfflineInventorySyncPaused,
  shouldPauseOfflineSyncAction
} from '../api/_utils/offlineInventoryMaintenance.ts';
import { SaboraiLocalDB } from '../src/services/db.ts';

function installStorage() {
  const values = new Map([
    ['saborai_token', 'synthetic-token'],
    ['saborai_account_user_id', 'user-a'],
    ['saborai_employee_id', 'employee-a'],
    ['saborai_active_tenant_id', 'tenant-a']
  ]);
  globalThis.localStorage = {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); }
  };
}

function makeItem(action, id, timestamp, overrides = {}) {
  return {
    id,
    action,
    payload: action === 'DEDUCT_INVENTORY'
      ? { orderNumber: 'SYNTHETIC-ORDER-1', items: [{ menuItemId: 'menu-a', name: 'Platillo de prueba', quantity: 2 }] }
      : { synthetic: true },
    timestamp,
    tenantId: 'tenant-a',
    actorUserId: 'user-a',
    actorEmployeeId: 'employee-a',
    synced: false,
    status: 'PENDING',
    attemptCount: 0,
    description: `Prueba ${action}`,
    ...overrides
  };
}

function prepareLocalQueue(items) {
  const db = new SaboraiLocalDB();
  db.isOnline = () => true;
  db.getPendingItems = async tenantId => items
    .filter(item => item.tenantId === tenantId && item.status !== 'SYNCED' && !item.synced)
    .sort((left, right) => left.timestamp.localeCompare(right.timestamp));
  db.getPendingCount = async tenantId => items
    .filter(item => item.tenantId === tenantId && item.status !== 'SYNCED' && !item.synced).length;
  db.updateQueueItem = async item => {
    const index = items.findIndex(existing => existing.id === item.id);
    assert.notEqual(index, -1, 'la operación debe seguir existente en la cola local');
    items[index] = { ...item };
  };
  db.notifyActiveTenantCount = async () => {};
  return db;
}

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return body; }
  };
}

test('la bandera server-side está desactivada por defecto y pausa solo DEDUCT_INVENTORY', () => {
  const original = process.env.PAUSE_OFFLINE_INVENTORY_SYNC;
  try {
    delete process.env.PAUSE_OFFLINE_INVENTORY_SYNC;
    assert.equal(isOfflineInventorySyncPaused(), false);
    assert.equal(isOfflineInventorySyncPaused('false'), false);
    assert.equal(isOfflineInventorySyncPaused(''), false);
    assert.equal(isOfflineInventorySyncPaused(' TRUE '), true);
    assert.equal(isOfflineInventorySyncPaused('1'), true);
    assert.equal(shouldPauseOfflineSyncAction('DEDUCT_INVENTORY', 'true'), true);
    assert.equal(shouldPauseOfflineSyncAction('PAYMENT', 'true'), false);
    assert.equal(shouldPauseOfflineSyncAction('EMIT_INVOICE', 'true'), false);
  } finally {
    if (original === undefined) delete process.env.PAUSE_OFFLINE_INVENTORY_SYNC;
    else process.env.PAUSE_OFFLINE_INVENTORY_SYNC = original;
  }
});

test('el handler pausa inventario antes de auditar o despachar cualquier operación de negocio', () => {
  const endpoint = readFileSync(new URL('../api/offline/sync.ts', import.meta.url), 'utf8');
  const handlerStart = endpoint.indexOf('export default async function handler');
  const handler = endpoint.slice(handlerStart);
  const gate = handler.indexOf('if (shouldPauseOfflineSyncAction(action))');
  const auditLookup = handler.indexOf("const existingAudit = await supabaseAdmin");
  const actionDispatch = handler.indexOf('const result = action === \'PAYMENT\'');

  assert.ok(handlerStart >= 0);
  assert.ok(gate >= 0 && gate < auditLookup && gate < actionDispatch);
  assert.match(handler, /return res\.status\(423\)\.json\([\s\S]*?code: OFFLINE_INVENTORY_SYNC_PAUSED_CODE/);
  assert.equal(OFFLINE_INVENTORY_SYNC_PAUSED_CODE, 'INVENTORY_SYNC_PAUSED');
});

test('la pausa conserva ID, payload e intentos; no reintenta automáticamente y reanuda con la misma clave', async () => {
  installStorage();
  const original = makeItem('DEDUCT_INVENTORY', 'sync_1700000000000_same-id', '2026-11-28T19:00:00.000Z', {
    attemptCount: 3,
    nextAttemptAt: '2000-01-01T00:00:00.000Z'
  });
  const items = [original];
  const db = prepareLocalQueue(items);
  const requests = [];
  let maintenanceEnabled = true;
  globalThis.fetch = async (_url, options) => {
    requests.push(JSON.parse(options.body));
    return maintenanceEnabled
      ? response(423, { error: 'Mantenimiento de prueba', code: OFFLINE_INVENTORY_SYNC_PAUSED_CODE })
      : response(200, { success: true, alreadyApplied: false, result: { appliedCount: 1 } });
  };

  const first = await db.syncAllPending('tenant-a');
  assert.deepEqual(first, { syncedCount: 0, failedCount: 0, pausedCount: 1, remainingCount: 1 });
  assert.equal(items[0].id, original.id);
  assert.deepEqual(items[0].payload, original.payload);
  assert.equal(items[0].status, 'PAUSED');
  assert.equal(items[0].synced, false);
  assert.equal(items[0].attemptCount, 3);
  assert.equal(items[0].nextAttemptAt, undefined);

  await db.syncAllPending('tenant-a');
  assert.equal(requests.length, 1, 'la sincronización automática debe omitir la operación ya pausada');

  maintenanceEnabled = false;
  const resumed = await db.syncAllPending('tenant-a', { retryPaused: true });
  assert.deepEqual(resumed, { syncedCount: 1, failedCount: 0, pausedCount: 0, remainingCount: 0 });
  assert.deepEqual(requests[1], requests[0], 'el reintento usa exactamente operationId, tenant, actor y payload originales');
  assert.equal(items[0].id, original.id);
  assert.equal(items[0].status, 'SYNCED');
  assert.equal(items[0].synced, true);
});

test('la pausa de inventario no bloquea pagos ni facturas que siguen en la cola', async () => {
  installStorage();
  const items = [
    makeItem('PAYMENT', 'sync-payment', '2026-11-28T19:00:00.000Z'),
    makeItem('DEDUCT_INVENTORY', 'sync-inventory', '2026-11-28T19:00:01.000Z'),
    makeItem('EMIT_INVOICE', 'sync-invoice', '2026-11-28T19:00:02.000Z')
  ];
  const db = prepareLocalQueue(items);
  globalThis.fetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    return body.action === 'DEDUCT_INVENTORY'
      ? response(423, { error: 'Mantenimiento de prueba', code: OFFLINE_INVENTORY_SYNC_PAUSED_CODE })
      : response(200, { success: true });
  };

  const result = await db.syncAllPending('tenant-a');
  assert.deepEqual(result, { syncedCount: 2, failedCount: 0, pausedCount: 1, remainingCount: 1 });
  assert.deepEqual(items.map(item => item.status), ['SYNCED', 'PAUSED', 'SYNCED']);
  assert.equal(items[1].synced, false);
});
