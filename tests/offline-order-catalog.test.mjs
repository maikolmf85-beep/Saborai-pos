import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTrustedOfflineOrderItems } from '../api/_utils/offlineOrderCatalog.ts';
import { SaboraiLocalDB } from '../src/services/db.ts';

const tenantId = '00000000-0000-4000-8000-000000000010';
const branchId = '00000000-0000-4000-8000-000000000020';
const otherBranchId = '00000000-0000-4000-8000-000000000030';
const otherTenantId = '00000000-0000-4000-8000-000000000040';
const externalId = 'menu-item-empanada';
const catalogId = '00000000-0000-4000-8000-000000000050';

function catalogRow(overrides = {}) {
  return {
    id: catalogId,
    tenant_id: tenantId,
    branch_id: null,
    external_id: externalId,
    name: 'Empanada',
    price: 1200,
    tax_rate: 0.13,
    modifiers: [],
    station: 'Cocina',
    ...overrides
  };
}

function fakeCatalogDb(rows, error = null) {
  const calls = [];
  const query = {
    filters: [],
    select(columns) { calls.push(['select', columns]); return this; },
    eq(column, value) {
      calls.push(['eq', column, value]);
      this.filters.push(row => row[column] === value);
      return this;
    },
    or(expression) {
      calls.push(['or', expression]);
      const match = /^branch_id\.is\.null,branch_id\.eq\.([0-9a-f-]+)$/i.exec(expression);
      if (!match) throw new Error(`Unexpected branch scope filter: ${expression}`);
      this.filters.push(row => row.branch_id == null || row.branch_id === match[1]);
      return this;
    },
    in(column, values) {
      calls.push(['in', column, [...values]]);
      const set = new Set(values);
      this.filters.push(row => set.has(row[column]));
      return this;
    },
    then(resolve, reject) {
      const data = rows.filter(row => this.filters.every(filter => filter(row)));
      return Promise.resolve({ data, error }).then(resolve, reject);
    }
  };
  return {
    calls,
    db: { from(table) { calls.push(['from', table]); return query; } }
  };
}

test('acepta partidas del catálogo global sin abrir el alcance de tenant', async () => {
  const fixture = fakeCatalogDb([catalogRow()]);
  const result = await loadTrustedOfflineOrderItems(
    fixture.db, tenantId, branchId, [{ id: externalId, price: 99999 }], 'TRADITIONAL'
  );

  assert.equal(result.length, 1);
  assert.equal(result[0].catalogItem.id, catalogId);
  assert.equal(result[0].unitPrice, 1200);
  assert.equal(result[0].taxRate, 0.13);
  assert.deepEqual(fixture.calls.find(call => call[0] === 'eq'), ['eq', 'tenant_id', tenantId]);
  assert.deepEqual(fixture.calls.find(call => call[0] === 'or'), ['or', `branch_id.is.null,branch_id.eq.${branchId}`]);
});

test('acepta artículos de la sucursal de la orden y prioriza su override sobre el global', async () => {
  const globalItem = catalogRow({ id: catalogId, price: 1200 });
  const branchItem = catalogRow({
    id: '00000000-0000-4000-8000-000000000051',
    branch_id: branchId,
    price: 1450,
    name: 'Empanada de sucursal'
  });
  const fixture = fakeCatalogDb([globalItem, branchItem]);
  const result = await loadTrustedOfflineOrderItems(
    fixture.db, tenantId, branchId, [{ id: externalId, price: 1450 }], 'TRADITIONAL'
  );

  assert.equal(result[0].catalogItem.id, branchItem.id);
  assert.equal(result[0].catalogItem.name, 'Empanada de sucursal');
  assert.equal(result[0].unitPrice, 1450);
});

test('rechaza artículos de otra sucursal y deja visibles ambos límites de consulta', async () => {
  const otherBranchItem = catalogRow({ branch_id: otherBranchId });
  const otherTenantItem = catalogRow({ tenant_id: otherTenantId, branch_id: branchId });
  const fixture = fakeCatalogDb([otherBranchItem, otherTenantItem]);

  await assert.rejects(
    loadTrustedOfflineOrderItems(fixture.db, tenantId, branchId, [{ id: externalId }], 'TRADITIONAL'),
    /no está en el catálogo fiscal/
  );
  assert.deepEqual(fixture.calls.find(call => call[0] === 'eq'), ['eq', 'tenant_id', tenantId]);
  assert.deepEqual(fixture.calls.find(call => call[0] === 'or'), ['or', `branch_id.is.null,branch_id.eq.${branchId}`]);
});

test('rechaza artículos ausentes del catálogo global o de la sucursal', async () => {
  const fixture = fakeCatalogDb([]);
  await assert.rejects(
    loadTrustedOfflineOrderItems(fixture.db, tenantId, branchId, [{ id: externalId }], 'TRADITIONAL'),
    /no está en el catálogo fiscal/
  );
});

test('conserva la validación de precio autorizado, IVA permitido y modificadores', async () => {
  const modifier = {
    name: 'Acompañamiento',
    isRequired: true,
    multiple: false,
    choices: [{ name: 'Papas', extraPrice: 250 }]
  };
  const item = catalogRow({ price: 1200, modifiers: [modifier] });
  const acceptedFixture = fakeCatalogDb([item]);
  const accepted = await loadTrustedOfflineOrderItems(acceptedFixture.db, tenantId, branchId, [{
    id: externalId,
    price: 1,
    selectedModifiers: [{ modifierName: 'Acompañamiento', choiceName: 'Papas', extraPrice: 99999 }]
  }], 'TRADITIONAL');
  assert.equal(accepted[0].unitPrice, 1450);
  assert.deepEqual(accepted[0].selectedModifiers, [{
    modifierName: 'Acompañamiento', choiceName: 'Papas', extraPrice: 250
  }]);
  assert.equal(accepted[0].taxRate, 0.13);

  await assert.rejects(
    loadTrustedOfflineOrderItems(fakeCatalogDb([catalogRow({ tax_rate: 0.07 })]).db, tenantId, branchId,
      [{ id: externalId }], 'TRADITIONAL'),
    /tasa IVA no permitida/
  );
  await assert.rejects(
    loadTrustedOfflineOrderItems(fakeCatalogDb([item]).db, tenantId, branchId,
      [{ id: externalId, selectedModifiers: [] }], 'TRADITIONAL'),
    /precio o los modificadores/
  );
  await assert.rejects(
    loadTrustedOfflineOrderItems(fakeCatalogDb([catalogRow({ price: -1 })]).db, tenantId, branchId,
      [{ id: externalId }], 'TRADITIONAL'),
    /precio o los modificadores/
  );
});

test('si falla UPDATE_TABLE conserva la cola y no envía PAYMENT ni cierra la orden', async () => {
  const tenant = 'tenant-offline-test';
  const accountUser = 'owner-offline-test';
  const update = {
    id: 'op-update-1', action: 'UPDATE_TABLE', tenantId: tenant, actorUserId: accountUser,
    actorEmployeeId: null, timestamp: '2026-12-17T10:00:00.000Z', synced: false,
    status: 'PENDING', attemptCount: 0, description: 'Actualizar comanda',
    payload: { name: 'Mesa 1', activeOrder: { orderNumber: 'ORD-FAIL-1', items: [{ id: externalId }] } }
  };
  const payment = {
    id: 'op-payment-1', action: 'PAYMENT', tenantId: tenant, actorUserId: accountUser,
    actorEmployeeId: null, timestamp: '2026-12-17T10:00:00.000Z', synced: false,
    status: 'PENDING', attemptCount: 0, description: 'Cobrar comanda',
    payload: { orderNumber: 'ORD-FAIL-1', payments: [{ amount: 1450, method: 'CASH' }], closeOrder: true }
  };
  let queue = [update, payment];
  const db = new SaboraiLocalDB();
  db.isOnline = () => true;
  db.getAllItems = async () => queue.map(item => ({ ...item }));
  db.saveItem = async (_storeName, item) => {
    queue = queue.map(existing => existing.id === item.id ? { ...item } : existing);
  };
  db.notifyActiveTenantCount = async () => {};

  const oldLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const oldFetch = globalThis.fetch;
  const values = new Map([
    ['saborai_token', 'unit-test-token'],
    ['saborai_account_user_id', accountUser],
    ['saborai_employee_id', null],
    ['saborai_active_tenant_id', tenant]
  ]);
  let paymentRequests = 0;
  let orderClosed = false;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: key => values.get(key) ?? null }
  });
  globalThis.fetch = async (_url, options) => {
    const request = JSON.parse(options.body);
    if (request.action === 'PAYMENT') {
      paymentRequests += 1;
      orderClosed = true;
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    }
    return { ok: false, status: 409, json: async () => ({ error: 'Artículo no autorizado' }) };
  };

  try {
    const result = await db.syncAllPending(tenant);
    const savedUpdate = queue.find(item => item.id === update.id);
    const savedPayment = queue.find(item => item.id === payment.id);
    assert.equal(result.failedCount, 1);
    assert.equal(result.remainingCount, 2);
    assert.equal(savedUpdate.status, 'FAILED');
    assert.equal(savedUpdate.synced, false);
    assert.equal(savedUpdate.lastError, 'Artículo no autorizado');
    assert.equal(savedPayment.status, 'PENDING');
    assert.equal(savedPayment.synced, false);
    assert.equal(paymentRequests, 0);
    assert.equal(orderClosed, false);
  } finally {
    globalThis.fetch = oldFetch;
    if (oldLocalStorage) Object.defineProperty(globalThis, 'localStorage', oldLocalStorage);
    else delete globalThis.localStorage;
  }
});
