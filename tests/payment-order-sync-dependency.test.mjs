import assert from 'node:assert/strict';
import test from 'node:test';
import { SaboraiLocalDB } from '../src/services/db.ts';
import { buildOrderPaymentOperationId } from '../src/services/paymentOrder.ts';
import { filterPendingItemsForTenant } from '../src/services/db.ts';

function makeMemoryStorage() {
  const values = new Map();
  return {
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
    clear() { values.clear(); },
    key(index) { return [...values.keys()][index] ?? null; },
    get length() { return values.size; }
  };
}

test('el pago queda después de todas las actualizaciones pendientes de su orden', () => {
  const items = [
    {
      id: 'order-update-before', action: 'UPDATE_TABLE',
      payload: { activeOrder: { orderNumber: 'ORD-2001' } },
      timestamp: '2026-12-08T04:00:00.000Z', tenantId: 'tenant-test', synced: false,
      status: 'PENDING', description: 'Comanda anterior'
    },
    {
      id: 'payment-op', action: 'PAYMENT', payload: { orderNumber: 'ORD-2001' },
      timestamp: '2026-12-08T04:00:01.000Z', tenantId: 'tenant-test', synced: false,
      status: 'PENDING', dependsOnOperationId: 'order-update-before', description: 'Pago'
    },
    {
      id: 'other-order-update', action: 'UPDATE_TABLE',
      payload: { activeOrder: { orderNumber: 'ORD-OTHER' } },
      timestamp: '2026-12-08T04:00:02.000Z', tenantId: 'tenant-test', synced: false,
      status: 'PENDING', description: 'Otra orden'
    },
    {
      id: 'order-update-after', action: 'UPDATE_TABLE',
      payload: { activeOrder: { orderNumber: 'ORD-2001' } },
      timestamp: '2026-12-08T04:00:03.000Z', tenantId: 'tenant-test', synced: false,
      status: 'PENDING', description: 'Comanda posterior'
    }
  ];

  const ordered = filterPendingItemsForTenant(items, 'tenant-test');
  assert.deepEqual(ordered.map(item => item.id), [
    'order-update-before', 'order-update-after', 'payment-op', 'other-order-update'
  ]);
  assert.equal(ordered.find(item => item.id === 'payment-op').dependsOnOperationId, 'order-update-after');
});

test('no envía un pago si aparece una actualización de esa orden durante la sincronización', async () => {
  const originalStorage = globalThis.localStorage;
  const originalFetch = globalThis.fetch;
  const storage = makeMemoryStorage();
  globalThis.localStorage = storage;
  storage.setItem('saborai_token', 'test-token');
  storage.setItem('saborai_account_user_id', 'test-owner');
  storage.setItem('saborai_active_tenant_id', 'tenant-test');

  const db = new SaboraiLocalDB();
  db.isOnline = () => true;
  const requests = [];
  const syncedUpdates = new Set();
  let laterUpdateQueued = false;
  const laterUpdateId = 'order-update-later';
  const paymentOperationId = buildOrderPaymentOperationId('tenant-test', 'ORD-2002', 'ALL');
  globalThis.fetch = async (_url, options) => {
    const request = JSON.parse(options.body);
    requests.push(request);
    if (request.action === 'UPDATE_TABLE') {
      if (!laterUpdateQueued) {
        laterUpdateQueued = true;
        await db.enqueueOfflineAction(
          'UPDATE_TABLE',
          { name: 'Mesa 2', activeOrder: { orderNumber: 'ORD-2002', items: [{ id: 'item-2', quantity: 1 }] } },
          'Comanda posterior',
          'tenant-test',
          laterUpdateId
        );
      }
      syncedUpdates.add(request.operationId);
      return { ok: true, status: 200, json: async () => ({ result: { tableId: 'table-2', orderId: 'order-2' } }) };
    }
    if (request.action === 'PAYMENT') {
      assert.equal(syncedUpdates.has(laterUpdateId), true, 'la actualización posterior debe confirmarse antes del pago');
      return { ok: true, status: 200, json: async () => ({ result: { orderId: 'order-2', orderClosed: true } }) };
    }
    throw new Error(`Acción inesperada: ${request.action}`);
  };

  try {
    await db.enqueueOfflineAction(
      'UPDATE_TABLE',
      { name: 'Mesa 2', activeOrder: { orderNumber: 'ORD-2002', items: [] } },
      'Comanda inicial',
      'tenant-test',
      'order-update-initial'
    );
    await db.enqueueOfflineAction(
      'PAYMENT',
      { orderNumber: 'ORD-2002', accountId: 'ALL', payments: [{ amount: 100, method: 'CASH' }] },
      'Pago de prueba',
      'tenant-test',
      paymentOperationId,
      'order-update-initial'
    );

    await db.syncAllPending('tenant-test');
    let queue = await db.getAllItems('sync_queue');
    let payment = queue.find(item => item.id === paymentOperationId);
    assert.deepEqual(requests.map(request => request.action), ['UPDATE_TABLE']);
    assert.equal(payment.status, 'PENDING');
    assert.match(payment.lastError, /actualización de la comanda pendiente/i);

    const retry = await db.syncAllPending('tenant-test');
    queue = await db.getAllItems('sync_queue');
    payment = queue.find(item => item.id === paymentOperationId);
    assert.deepEqual(requests.map(request => request.action), ['UPDATE_TABLE', 'UPDATE_TABLE', 'PAYMENT']);
    assert.equal(retry.syncedCount, 2);
    assert.equal(payment.status, 'SYNCED');
    assert.equal(payment.serverResult.orderClosed, true);
  } finally {
    globalThis.localStorage = originalStorage;
    globalThis.fetch = originalFetch;
  }
});

test('un pago sin operación de comanda asociada se conserva pendiente y no se envía', async () => {
  const originalStorage = globalThis.localStorage;
  const originalFetch = globalThis.fetch;
  const storage = makeMemoryStorage();
  globalThis.localStorage = storage;
  storage.setItem('saborai_token', 'test-token');
  storage.setItem('saborai_account_user_id', 'test-owner');
  storage.setItem('saborai_active_tenant_id', 'tenant-test');

  const db = new SaboraiLocalDB();
  db.isOnline = () => true;
  const requests = [];
  globalThis.fetch = async (_url, options) => {
    requests.push(JSON.parse(options.body));
    return { ok: true, status: 200, json: async () => ({ result: {} }) };
  };

  try {
    await db.enqueueOfflineAction(
      'PAYMENT',
      { orderNumber: 'ORD-MISSING', accountId: 'ALL', payments: [{ amount: 50, method: 'CASH' }] },
      'Pago sin comanda',
      'tenant-test',
      'payment-without-order'
    );
    const result = await db.syncAllPending('tenant-test');
    const payment = (await db.getAllItems('sync_queue')).find(item => item.id === 'payment-without-order');

    assert.equal(result.syncedCount, 0);
    assert.equal(payment.status, 'PENDING');
    assert.match(payment.lastError, /no se encontró una operación de comanda asociada/i);
    assert.deepEqual(requests, []);
  } finally {
    globalThis.localStorage = originalStorage;
    globalThis.fetch = originalFetch;
  }
});

test('una orden fallida mantiene PAYMENT pendiente; al confirmar la orden, el pago se aplica una vez y no se repite', async () => {
  const originalStorage = globalThis.localStorage;
  const originalFetch = globalThis.fetch;
  const originalDateNow = Date.now;
  const realNow = Date.now();
  const storage = makeMemoryStorage();
  globalThis.localStorage = storage;
  storage.setItem('saborai_token', 'test-token');
  storage.setItem('saborai_account_user_id', 'test-owner');
  storage.setItem('saborai_active_tenant_id', 'tenant-test');

  const requests = [];
  const appliedPayments = new Map();
  let orderExists = false;
  let failOrderOnce = true;
  globalThis.fetch = async (_url, options) => {
    const request = JSON.parse(options.body);
    requests.push(request);
    if (request.action === 'UPDATE_TABLE' && failOrderOnce) {
      failOrderOnce = false;
      return {
        ok: false,
        status: 409,
        json: async () => ({ error: 'La comanda no pudo guardarse.' })
      };
    }
    if (request.action === 'UPDATE_TABLE') {
      orderExists = true;
      return { ok: true, status: 200, json: async () => ({ result: { tableId: 'table-1', orderId: 'order-1' } }) };
    }
    if (request.action === 'PAYMENT') {
      assert.equal(orderExists, true, 'el pago no debe enviarse antes de confirmar la orden');
      const prior = appliedPayments.get(request.operationId);
      if (prior) return { ok: true, status: 200, json: async () => ({ result: { ...prior, alreadyApplied: true } }) };
      const result = { orderId: 'order-1', orderClosed: true };
      appliedPayments.set(request.operationId, result);
      return { ok: true, status: 200, json: async () => ({ result: { ...result, alreadyApplied: false } }) };
    }
    throw new Error(`Acción inesperada: ${request.action}`);
  };

  const db = new SaboraiLocalDB();
  db.isOnline = () => true;
  const orderOperationId = 'sale:tenant-test:invoice-1:order';
  const paymentOperationId = buildOrderPaymentOperationId('tenant-test', 'ORD-1001', 'ALL');

  try {
    await db.enqueueOfflineAction(
      'UPDATE_TABLE',
      { name: 'Mesa 1', activeOrder: { orderNumber: 'ORD-1001', items: [] } },
      'Comanda para prueba',
      'tenant-test',
      orderOperationId
    );
    await db.enqueueOfflineAction(
      'PAYMENT',
      { orderNumber: 'ORD-1001', accountId: 'ALL', payments: [{ amount: 100, method: 'CASH' }] },
      'Pago para prueba',
      'tenant-test',
      paymentOperationId,
      orderOperationId
    );

    const firstAttempt = await db.syncAllPending('tenant-test');
    let queue = await db.getAllItems('sync_queue');
    let payment = queue.find(item => item.id === paymentOperationId);
    assert.deepEqual(requests.map(request => request.action), ['UPDATE_TABLE']);
    assert.equal(firstAttempt.failedCount, 1);
    assert.equal(payment.status, 'PENDING');
    assert.equal(payment.attemptCount, 0);
    assert.equal(payment.dependsOnOperationId, orderOperationId);
    assert.match(payment.lastError, /no se envió el pago/i);
    assert.equal(appliedPayments.size, 0);

    Date.now = () => realNow + 60_000;
    const retry = await db.syncAllPending('tenant-test');
    queue = await db.getAllItems('sync_queue');
    payment = queue.find(item => item.id === paymentOperationId);
    assert.deepEqual(requests.map(request => request.action), ['UPDATE_TABLE', 'UPDATE_TABLE', 'PAYMENT']);
    assert.equal(requests[2].operationId, paymentOperationId);
    assert.equal(retry.syncedCount, 2);
    assert.equal(payment.status, 'SYNCED');
    assert.equal(payment.serverResult.orderClosed, true);
    assert.equal(appliedPayments.size, 1);

    await db.syncAllPending('tenant-test');
    assert.equal(requests.filter(request => request.action === 'PAYMENT').length, 1);
    assert.equal(appliedPayments.size, 1);

    await db.enqueueOfflineAction(
      'PAYMENT',
      { orderNumber: 'ORD-1001', accountId: 'ALL', payments: [{ amount: 100, method: 'CASH' }] },
      'Reentrega idempotente para prueba',
      'tenant-test',
      paymentOperationId,
      orderOperationId
    );
    await db.syncAllPending('tenant-test');
    queue = await db.getAllItems('sync_queue');
    payment = queue.find(item => item.id === paymentOperationId);
    assert.equal(requests.filter(request => request.action === 'PAYMENT').length, 2);
    assert.equal(requests.filter(request => request.action === 'PAYMENT').every(request => request.operationId === paymentOperationId), true);
    assert.equal(appliedPayments.size, 1);
    assert.equal(payment.status, 'SYNCED');
    assert.equal(payment.serverResult.alreadyApplied, true);
  } finally {
    globalThis.localStorage = originalStorage;
    globalThis.fetch = originalFetch;
    Date.now = originalDateNow;
  }
});
