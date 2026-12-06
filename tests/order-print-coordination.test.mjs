import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { HttpOrderPrintProgressCoordinator } from '../src/services/orderPrintCloudService.ts';
import { createEmptyOrderPrintDestinationProgress } from '../src/services/orderPrintProgress.ts';
import { MemoryOrderPrintProgressCoordinator } from './order-print-coordinator-mock.mjs';

const destination = {
  orderKey: 'table-7:ORD-1042',
  station: 'cocina',
  printerId: 'printer-kitchen-1'
};
const firstBatch = {
  printJobId: 'order-test-1',
  snapshots: [{ lineKey: 'line-1', fingerprint: '["Hamburguesa"]', quantity: 2 }],
  receipt: { title: 'Cocina', items: [{ id: 'line-1', name: 'Hamburguesa', quantity: 2 }] }
};

function tenantInput(tenantId) {
  return { tenantId, ...destination, seedState: createEmptyOrderPrintDestinationProgress() };
}

test('dos claims concurrentes para el mismo tenant y destino solo obtienen una reserva', async () => {
  const coordinator = new MemoryOrderPrintProgressCoordinator();
  const input = tenantInput('tenant-a');
  const initial = await coordinator.read(input);
  const results = await Promise.all([
    coordinator.claim({ ...destination, tenantId: 'tenant-a', expectedVersion: initial.version, leaseToken: '00000000-0000-4000-8000-000000000001', pendingBatch: firstBatch }),
    coordinator.claim({ ...destination, tenantId: 'tenant-a', expectedVersion: initial.version, leaseToken: '00000000-0000-4000-8000-000000000002', pendingBatch: firstBatch })
  ]);

  assert.equal(results.filter(result => result.status === 'claimed').length, 1);
  assert.equal(results.filter(result => result.status === 'busy' || result.status === 'conflict').length, 1);
  assert.equal(results[0].state.pendingBatch.printJobId, firstBatch.printJobId);
  assert.equal(results[1].state.pendingBatch.printJobId, firstBatch.printJobId);
});

test('el checkpoint del mismo número de orden se separa entre tenants', async () => {
  const coordinator = new MemoryOrderPrintProgressCoordinator();
  const first = await coordinator.read(tenantInput('tenant-a'));
  const second = await coordinator.read(tenantInput('tenant-b'));
  const claim = await coordinator.claim({
    ...destination,
    tenantId: 'tenant-a',
    expectedVersion: first.version,
    leaseToken: '00000000-0000-4000-8000-000000000003',
    pendingBatch: firstBatch
  });

  assert.equal(claim.status, 'claimed');
  assert.equal(second.state.pendingBatch, undefined);
  assert.equal(second.version, 0);
});

test('el cliente usa únicamente la API autenticada y no envía si no existe token', async () => {
  const calls = [];
  const seedState = createEmptyOrderPrintDestinationProgress();
  const coordinator = new HttpOrderPrintProgressCoordinator(async (url, options) => {
    calls.push({ url, options });
    return new Response(JSON.stringify({ status: 'ready', state: seedState, version: 0 }), { status: 200 });
  }, () => 'test-session-token');
  const result = await coordinator.read({ ...tenantInput('tenant-a'), seedState });

  assert.equal(result.version, 0);
  assert.equal(calls[0].url, '/api/order-print-progress');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer test-session-token');
  assert.equal(JSON.parse(calls[0].options.body).tenantId, 'tenant-a');

  const noSession = new HttpOrderPrintProgressCoordinator(async () => {
    throw new Error('No debe hacer fetch sin sesión');
  }, () => null);
  await assert.rejects(() => noSession.read({ ...tenantInput('tenant-a'), seedState }), /No hay una sesión autenticada/);
});

test('migración y endpoint cierran el acceso directo y aplican compare-and-swap tenant-scoped', async () => {
  const migration = await readFile(new URL('../supabase/migrations/20261206000000_order_print_progress_coordination.sql', import.meta.url), 'utf8');
  const endpoint = await readFile(new URL('../api/_utils/orderPrintProgressEndpoint.ts', import.meta.url), 'utf8');
  const offlineSync = await readFile(new URL('../api/offline/sync.ts', import.meta.url), 'utf8');
  const vercelConfig = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));

  assert.match(migration, /primary key \(tenant_id, order_key, station, printer_id\)/i);
  assert.match(migration, /enable row level security/i);
  assert.match(migration, /revoke all on table public\.pos_order_print_progress from public, anon, authenticated/i);
  assert.match(migration, /grant all on table public\.pos_order_print_progress to service_role/i);
  assert.match(endpoint, /requireAuth\(req, res\)/);
  assert.match(endpoint, /requireRole\(auth, res, ROLE_PERMISSIONS\.orderPrintProgress\)/);
  assert.match(endpoint, /requestedTenantId !== tenantId/);
  assert.match(endpoint, /\.eq\('tenant_id', key\.tenantId\)/);
  assert.match(endpoint, /\.eq\('state_version', expectedVersion\)/);
  assert.match(offlineSync, /req\.query\.action === 'order-print-progress'/);
  assert.equal(vercelConfig.rewrites.some(rule => rule.source === '/api/order-print-progress' && rule.destination === '/api/offline/sync?action=order-print-progress'), true);
});
