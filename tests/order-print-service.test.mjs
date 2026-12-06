import test from 'node:test';
import assert from 'node:assert/strict';
import { PrinterService } from '../src/services/printerService.ts';
import { MemoryOrderPrintProgressCoordinator } from './order-print-coordinator-mock.mjs';

class MemoryStorage {
  values = new Map();
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
}

function makeHarness(fetchHandler, coordinator = new MemoryOrderPrintProgressCoordinator(), printerOverrides = {}) {
  const storage = new MemoryStorage();
  globalThis.window = { localStorage: storage };
  globalThis.fetch = fetchHandler;
  const service = new PrinterService(coordinator);
  service.setTenantContext('tenant-print-test');
  service.savePrinter({
    id: 'printer-kitchen-1',
    name: 'Cocina test',
    role: 'cocina',
    connectionType: 'network',
    ipAddress: '127.0.0.1',
    port: 9100,
    paperWidth: '80mm',
    enabled: true,
    ...printerOverrides
  });
  return { service, storage };
}

const order = {
  tableId: 'table-7',
  tableName: 'Mesa 7',
  orderNumber: 'ORD-1042',
  server: 'Salonero Test',
  items: [{ id: 'line-burger', name: 'Hamburguesa', quantity: 2, category: 'Cocina' }]
};

function acceptedResponse() {
  return new Response(JSON.stringify({ accepted: true }), { status: 200, headers: { 'content-type': 'application/json' } });
}

function relayRequests() {
  const requests = [];
  return {
    requests,
    fetch: async (_url, options) => {
      requests.push(JSON.parse(options.body));
      return acceptedResponse();
    }
  };
}

test('el servicio real envía el lote inicial y luego solo los aumentos/productos nuevos', async () => {
  const relay = relayRequests();
  const { service } = makeHarness(relay.fetch);

  const initial = await service.printPendingKitchenBarOrder(order);
  assert.equal(initial.length, 1);
  assert.equal(initial[0].success, true);
  assert.equal(initial[0].confirmed, false);
  assert.equal(relay.requests.length, 1);

  const noChange = await service.printPendingKitchenBarOrder(order);
  assert.deepEqual(noChange, []);
  assert.equal(relay.requests.length, 1);

  const noteOnlyChange = await service.printPendingKitchenBarOrder({
    ...order,
    items: [{ ...order.items[0], notes: 'sin cebolla' }]
  });
  assert.deepEqual(noteOnlyChange, []);
  assert.equal(relay.requests.length, 1);

  const updated = {
    ...order,
    items: [
      { ...order.items[0], quantity: 3, notes: 'sin cebolla' },
      { id: 'line-fries', name: 'Papas', quantity: 2, category: 'Cocina' }
    ]
  };
  const delta = await service.printPendingKitchenBarOrder(updated);
  assert.equal(delta.length, 1);
  assert.equal(delta[0].success, true);
  assert.equal(relay.requests.length, 2);
  assert.notEqual(relay.requests[0].printJobId, relay.requests[1].printJobId);
  const deltaText = Buffer.from(relay.requests[1].data, 'base64').toString('utf8');
  assert.match(deltaText, /1x\s+Hamburguesa/);
  assert.match(deltaText, /2x\s+Papas/);
});

test('un fallo del relay conserva el trabajo exacto y un reintento usa la misma clave', async () => {
  const requests = [];
  let attempt = 0;
  const { service, storage } = makeHarness(async (_url, options) => {
    requests.push(JSON.parse(options.body));
    attempt += 1;
    return attempt === 1
      ? new Response('relay unavailable', { status: 503 })
      : acceptedResponse();
  });

  const failed = await service.printPendingKitchenBarOrder(order);
  assert.equal(failed[0].success, false);
  assert.equal(failed[0].deliveryStatus, 'failed');
  const key = 'saborai:tenant:tenant-print-test:order_print_progress';
  const afterFailure = JSON.parse(storage.getItem(key));
  const failedDestination = Object.values(afterFailure.destinations)[0];
  assert.equal(failedDestination.pendingBatch.printJobId, requests[0].printJobId);
  assert.deepEqual(failedDestination.acknowledged, {});

  const retried = await service.printPendingKitchenBarOrder(order);
  assert.equal(retried[0].success, true);
  assert.equal(requests[1].printJobId, requests[0].printJobId);
  assert.equal(requests[1].idempotencyKey, requests[0].idempotencyKey);
  const afterRetry = JSON.parse(storage.getItem(key));
  const acknowledgedDestination = Object.values(afterRetry.destinations)[0];
  assert.equal(acknowledgedDestination.pendingBatch, undefined);
  assert.equal(acknowledgedDestination.acknowledged['line-burger'].quantity, 2);
});

test('dos llamadas simultáneas del mismo lote solo llegan una vez al relay', async () => {
  const requests = [];
  let release;
  const { service } = makeHarness(async (_url, options) => {
    requests.push(JSON.parse(options.body));
    await new Promise(resolve => { release = resolve; });
    return acceptedResponse();
  });

  const first = service.printPendingKitchenBarOrder(order);
  const second = service.printPendingKitchenBarOrder(order);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(requests.length, 1);
  release();
  const [firstResult, secondResult] = await Promise.all([first, second]);
  assert.equal(firstResult[0].success, true);
  assert.equal(secondResult[0].success, true);
  assert.equal(requests.length, 1);
});

test('dos terminales distintos comparten el lease y no envían dos veces el lote aceptado', async () => {
  const requests = [];
  let releaseRelay;
  const coordinator = new MemoryOrderPrintProgressCoordinator();
  const relay = async (_url, options) => {
    requests.push(JSON.parse(options.body));
    await new Promise(resolve => { releaseRelay = resolve; });
    return acceptedResponse();
  };
  const firstTerminal = makeHarness(relay, coordinator, { id: 'prn_terminal_a' }).service;
  const secondTerminal = makeHarness(relay, coordinator, { id: 'prn_terminal_b' }).service;

  const first = firstTerminal.printPendingKitchenBarOrder(order);
  await new Promise(resolve => setTimeout(resolve, 0));
  const second = secondTerminal.printPendingKitchenBarOrder(order);
  await new Promise(resolve => setTimeout(resolve, 0));

  assert.equal(requests.length, 1);
  releaseRelay();
  const [firstResult, secondResult] = await Promise.all([first, second]);
  assert.equal(firstResult[0].success, true);
  assert.equal(secondResult[0].success, false);
  assert.match(secondResult[0].error, /Otro terminal está procesando/);
  assert.equal(requests[0].idempotencyKey.endsWith(':network:127.0.0.1:9100'), true);
  assert.equal(requests.length, 1);

  assert.deepEqual(await secondTerminal.printPendingKitchenBarOrder(order), []);
  assert.equal(requests.length, 1);
});

test('un terminal retoma el lote exacto liberado tras fallo del relay', async () => {
  const requests = [];
  let attempt = 0;
  const coordinator = new MemoryOrderPrintProgressCoordinator();
  const firstTerminal = makeHarness(async (_url, options) => {
    requests.push(JSON.parse(options.body));
    attempt += 1;
    return new Response('relay unavailable', { status: 503 });
  }, coordinator).service;
  const failed = await firstTerminal.printPendingKitchenBarOrder(order);
  assert.equal(failed[0].success, false);

  const secondTerminal = makeHarness(async (_url, options) => {
    requests.push(JSON.parse(options.body));
    return acceptedResponse();
  }, coordinator, { id: 'prn_other_terminal' }).service;
  const retry = await secondTerminal.printPendingKitchenBarOrder(order);
  assert.equal(retry[0].success, true);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].printJobId, requests[0].printJobId);
  assert.equal(requests[1].idempotencyKey, requests[0].idempotencyKey);
});

test('la reimpresión manual imprime la comanda completa sin modificar el progreso incremental', async () => {
  const relay = relayRequests();
  const { service } = makeHarness(relay.fetch);
  const items = [
    { id: 'line-burger', name: 'Hamburguesa', quantity: 2, category: 'Cocina' },
    { id: 'line-fries', name: 'Papas', quantity: 1, category: 'Cocina' }
  ];
  await service.printPendingKitchenBarOrder({ ...order, items });
  const progressKey = 'saborai:tenant:tenant-print-test:order_print_progress';
  const before = storageSnapshot(service, progressKey);

  const manual = await service.printKitchenBarOrder({ ...order, items });
  assert.equal(manual.length, 1);
  assert.equal(manual[0].success, true);
  assert.match(relay.requests[1].printJobId, /:manual:cocina$/);
  const manualText = Buffer.from(relay.requests[1].data, 'base64').toString('utf8');
  assert.match(manualText, /2x\s+Hamburguesa/);
  assert.match(manualText, /1x\s+Papas/);
  assert.deepEqual(storageSnapshot(service, progressKey), before);
  assert.deepEqual(await service.printPendingKitchenBarOrder({ ...order, items }), []);
});

function storageSnapshot(service, key) {
  return JSON.parse(globalThis.window.localStorage.getItem(key));
}
