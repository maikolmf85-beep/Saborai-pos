import test from 'node:test';
import assert from 'node:assert/strict';
import {
  executeTableAccountTransfer,
  clearTableTransferOperationId,
  getOrCreateTableTransferOperationId,
  getTransferableZonesForBranch,
  transferTableAccount
} from '../src/services/tableAccountTransfer.ts';

const account = {
  orderNumber: 'ORD-1001', server: 'Luis', openedAt: '10:00',
  subAccounts: [{ id: 1, name: 'Cuenta 1' }, { id: 2, name: 'Ana' }],
  executiveEmployeeId: 'employee-7', executiveEmployeeName: 'Marta',
  items: [
    {
      id: 'item-1', name: 'Casado', price: 4500, quantity: 2, subAccountId: 2,
      dinerName: 'Ana', notes: 'Sin ensalada', cabysCode: '50111500', taxRate: 0.13,
      category: 'Cocina', subcategory: 'Platos fuertes',
      recipeIngredients: [{ ingredient: 'Arroz', qty: 1, unit: 'porción' }],
      selectedModifiers: [{ modifierName: 'Término', choiceName: 'Bien cocido', extraPrice: 0 }],
      kdsStatus: 'IN_PREPARATION', kdsOrderId: 'kds-kitchen-1', printTrackingStarted: true
    },
    {
      id: 'item-2', name: 'Café', price: 1200, quantity: 1, subAccountId: 1,
      cabysCode: '50201700', taxRate: 0.13, category: 'Bar',
      kdsStatus: 'SERVED', kdsOrderId: 'kds-bar-1', printTrackingStarted: true
    }
  ]
};
const source = {
  id: '00000000-0000-4000-8000-000000000001', number: 1, name: 'Mesa 1', seats: 4, shape: 'square',
  status: 'OCCUPIED', zone: 'Salón', x: 10, y: 20, rotation: 0, activeOrder: account
};
const destination = {
  id: '00000000-0000-4000-8000-000000000003', number: 3, name: 'Mesa 3', seats: 4, shape: 'round',
  status: 'AVAILABLE', zone: 'Salón', x: 60, y: 20, rotation: 0
};
const allowedZones = ['Salón'];
const branchId = '00000000-0000-4000-8000-000000000099';
const kdsOrders = [
  { id: 'kds-kitchen-1', tableNumber: 1, tableName: 'Mesa 1', server: 'Luis', timestamp: new Date('2026-12-12T10:00:00Z'), status: 'IN_PREPARATION', station: 'Cocina', items: [{ id: 'item-1', name: 'Casado', quantity: 2, completed: false }] },
  { id: 'unrelated-ticket', tableNumber: 5, tableName: 'Mesa 5', server: 'Ana', timestamp: new Date('2026-12-12T10:01:00Z'), status: 'PENDING', station: 'Bar', items: [{ id: 'other-item', name: 'Té', quantity: 1 }] }
];

function clone(value) { return structuredClone(value); }
function makeStorage() {
  const values = new Map();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key)
  };
}

function serverConfirmation(payload, destinationStatus = 'OCCUPIED') {
  return {
    orderNumber: payload.orderNumber,
    sourceClientTableId: payload.sourceTable.id,
    destinationClientTableId: payload.destinationTable.id,
    payloadFingerprint: payload.fingerprint,
    authoritativeState: {
      branchId: '00000000-0000-4000-8000-000000000099',
      tables: [
        { ...payload.sourceTable, status: 'AVAILABLE' },
        { ...payload.destinationTable, status: destinationStatus }
      ],
      order: { id: 'cloud-order', orderNumber: payload.orderNumber, tableId: payload.destinationTable.id, status: 'OPEN' }
    }
  };
}

test('mueve la cuenta completa, libera origen y conserva identidad, subcuentas y metadatos', () => {
  const result = transferTableAccount([source, destination], kdsOrders, source.id, destination.id, allowedZones);
  assert.ok(result);
  assert.equal(result.sourceTable.status, 'AVAILABLE');
  assert.equal(result.sourceTable.activeOrder, undefined);
  assert.equal(result.destinationTable.status, 'OCCUPIED');
  assert.equal(result.destinationTable.activeOrder.orderNumber, account.orderNumber);
  assert.equal(result.destinationTable.activeOrder.printTrackingKey, `${source.id}:${account.orderNumber}`);
  assert.deepEqual(result.destinationTable.activeOrder.subAccounts, account.subAccounts);
  assert.deepEqual(result.destinationTable.activeOrder.items, account.items);
  assert.equal(result.destinationTable.activeOrder.executiveEmployeeId, account.executiveEmployeeId);
  assert.equal(result.destinationTable.activeOrder.items[0].selectedModifiers[0].choiceName, 'Bien cocido');
  assert.equal(result.destinationTable.activeOrder.items[0].kdsOrderId, 'kds-kitchen-1');
  assert.equal(result.destinationTable.activeOrder.items[0].printTrackingStarted, true);
  assert.notEqual(result.destinationTable.activeOrder.items, account.items);
});

test('permite mover una cuenta en pre-cuenta y actualiza etiquetas de tickets existentes sin duplicarlos', () => {
  const precheckSource = { ...source, status: 'PRE_CHECK' };
  const result = transferTableAccount([precheckSource, destination], kdsOrders, source.id, destination.id, allowedZones);
  assert.equal(result.destinationTable.status, 'PRE_CHECK');
  assert.equal(result.kdsOrders.length, kdsOrders.length);
  assert.equal(result.kdsOrders[0].id, 'kds-kitchen-1');
  assert.equal(result.kdsOrders[0].status, 'IN_PREPARATION');
  assert.equal(result.kdsOrders[0].tableNumber, destination.number);
  assert.equal(result.kdsOrders[0].tableName, destination.name);
  assert.equal(result.kdsOrders[1], kdsOrders[1]);
});

test('rechaza destino ocupado, reservado, con orden, fuera de zonas autorizadas o igual al origen', () => {
  assert.equal(transferTableAccount([source, { ...destination, status: 'OCCUPIED' }], kdsOrders, source.id, destination.id, allowedZones), null);
  assert.equal(transferTableAccount([source, { ...destination, status: 'AVAILABLE', activeOrder: { ...account, orderNumber: 'ORD-2' } }], kdsOrders, source.id, destination.id, allowedZones), null);
  assert.equal(transferTableAccount([source, { ...destination, status: 'RESERVED' }], kdsOrders, source.id, destination.id, allowedZones), null);
  assert.equal(transferTableAccount([source, { ...destination, zone: 'Terraza' }], kdsOrders, source.id, destination.id, allowedZones), null);
  assert.equal(transferTableAccount([source, destination], kdsOrders, source.id, source.id, allowedZones), null);
});

test('mantiene la misma clave de operación y no cambia mesas locales ante fallo/reintento de red', async () => {
  const storage = makeStorage();
  const args = {
    tenantId: 'tenant-test', branchId, branchCode: '001',
    tables: clone([source, destination]), kdsOrders: clone(kdsOrders),
    sourceTableId: source.id, destinationTableId: destination.id,
    transferableZones: allowedZones, storage
  };
  const serverApplied = new Map();
  const operationIds = [];
  let persisted = 0;
  const sync = async (payload, operationId) => {
    operationIds.push(operationId);
    const fingerprint = JSON.stringify(payload);
    if (serverApplied.has(operationId)) {
      assert.equal(serverApplied.get(operationId), fingerprint);
      return serverConfirmation(payload);
    }
    serverApplied.set(operationId, fingerprint);
    // Simulate commit succeeded but the response was lost.
    throw new Error('network response lost');
  };
  const persist = async () => { persisted += 1; };

  await assert.rejects(executeTableAccountTransfer({ ...args, sync, persist }), /network response lost/);
  assert.equal(persisted, 0);
  assert.equal(args.tables[0].status, 'OCCUPIED');
  assert.equal(args.tables[1].status, 'AVAILABLE');

  const result = await executeTableAccountTransfer({
    ...args,
    sync: async (payload, operationId) => {
      operationIds.push(operationId);
      assert.equal(serverApplied.get(operationId), JSON.stringify(payload));
      return serverConfirmation(payload);
    },
    persist
  });
  assert.equal(persisted, 1);
  assert.equal(operationIds.length, 2);
  assert.equal(operationIds[0], operationIds[1]);
  assert.equal(result.destinationTable.activeOrder.orderNumber, account.orderNumber);
  assert.equal(result.kdsOrders.length, kdsOrders.length);
});

test('la clave idempotente cambia al completar una transferencia y se conserva mientras se reintenta', () => {
  const storage = makeStorage();
  const first = getOrCreateTableTransferOperationId('tenant', account.orderNumber, source.id, destination.id, storage);
  const retry = getOrCreateTableTransferOperationId('tenant', account.orderNumber, source.id, destination.id, storage);
  assert.equal(first, retry);
  clearTableTransferOperationId('tenant', account.orderNumber, source.id, destination.id, storage);
  const later = getOrCreateTableTransferOperationId('tenant', account.orderNumber, source.id, destination.id, storage);
  assert.notEqual(first, later);
});

test('solo habilita salones con turno abierto en caja activa de la sucursal seleccionada', () => {
  const registers = [
    { id: 'reg-a', branchCode: '001', isActive: true, linkedZones: ['Salón', 'Patio'] },
    { id: 'reg-b', branchCode: '002', isActive: true, linkedZone: 'Terraza' },
    { id: 'reg-c', branchCode: '001', isActive: false, linkedZone: 'Jardín' }
  ];
  const shifts = [
    { cashRegisterId: 'reg-a', status: 'OPEN' },
    { cashRegisterId: 'reg-b', status: 'OPEN' },
    { cashRegisterId: 'reg-c', status: 'OPEN' },
    { cashRegisterId: 'reg-a', status: 'CLOSED', linkedZone: 'Cerrado' }
  ];
  assert.deepEqual(getTransferableZonesForBranch(registers, shifts, '001'), ['Salón', 'Patio']);
  assert.deepEqual(getTransferableZonesForBranch(registers, shifts, ''), []);
});

test('devuelve el movimiento confirmado y reporta si falla la copia local', async () => {
  const result = await executeTableAccountTransfer({
    tenantId: 'tenant-test', branchId, branchCode: '001', tables: clone([source, destination]),
    kdsOrders: clone(kdsOrders), sourceTableId: source.id, destinationTableId: destination.id,
    transferableZones: allowedZones, storage: makeStorage(),
    sync: async payload => serverConfirmation(payload),
    persist: async () => { throw new Error('IndexedDB quota'); }
  });
  assert.equal(result.destinationTable.activeOrder.orderNumber, account.orderNumber);
  assert.match(String(result.localPersistenceError), /IndexedDB quota/);
});
