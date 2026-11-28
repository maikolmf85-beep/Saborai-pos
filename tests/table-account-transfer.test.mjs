import test from 'node:test';
import assert from 'node:assert/strict';
import { getTransferableZonesForBranch, transferTableAccount } from '../src/services/tableAccountTransfer.ts';

const items = [
  { id: 'item-2', name: 'Café', price: 1200, quantity: 1, category: 'Bar' },
  { id: 'item-1', name: 'Casado', price: 4500, quantity: 2, category: 'Cocina', notes: 'Sin ensalada' }
];
const source = {
  id: 'local-source', number: 1, name: 'Mesa 1', seats: 4, shape: 'square',
  status: 'OCCUPIED', zone: 'Salón principal', x: 20, y: 30,
  activeOrder: {
    orderNumber: 'ORD-1001', server: 'Luis', openedAt: '10:00',
    subAccounts: [{ id: 1, name: 'Cuenta 1' }, { id: 2, name: 'Ana' }], items
  }
};
const destination = {
  id: 'local-destination', number: 2, name: 'Mesa 2', seats: 2, shape: 'round',
  status: 'AVAILABLE', zone: 'Salón principal', x: 60, y: 30
};
const zones = ['Salón principal', 'Terraza'];

function table(result, id) {
  return result.tables.find(item => item.id === id);
}

test('solo habilita salones de turnos abiertos en cajas de la sucursal activa', () => {
  const result = getTransferableZonesForBranch([
    { id: 'register-a', branchCode: '001', linkedZones: ['Salón principal'] },
    { id: 'register-b', branchCode: '001', linkedZones: ['Terraza'] },
    { id: 'register-c', branchCode: '002', linkedZones: ['Patio'] }
  ], [
    { cashRegisterId: 'register-a', status: 'OPEN' },
    { cashRegisterId: 'register-b', status: 'OPEN' },
    { cashRegisterId: 'register-c', status: 'OPEN' },
    { cashRegisterId: 'register-a', status: 'CLOSED', linkedZones: ['Cocina'] }
  ], '001');
  assert.deepEqual(result.sort(), ['Salón principal', 'Terraza']);
});

test('traslada una cuenta completa y conserva orden, subcuentas y metadatos de productos', () => {
  const result = transferTableAccount([source, destination], [], source.id, destination.id, zones);
  assert.ok(result);
  assert.equal(table(result, source.id).status, 'AVAILABLE');
  assert.equal(table(result, source.id).activeOrder, undefined);
  assert.equal(table(result, destination.id).status, 'OCCUPIED');
  assert.equal(table(result, destination.id).activeOrder.orderNumber, 'ORD-1001');
  assert.deepEqual(table(result, destination.id).activeOrder.subAccounts, source.activeOrder.subAccounts);
  assert.deepEqual(table(result, destination.id).activeOrder.items, items);
  assert.deepEqual(table(result, destination.id).activeOrder.items.map(item => item.id), ['item-2', 'item-1']);
});

test('mantiene PRE_CHECK y actualiza solo tickets KDS relacionados con los productos movidos', () => {
  const sourcePrecheck = { ...source, status: 'PRE_CHECK' };
  const related = {
    id: 'kds-1', tableNumber: 1, tableName: 'Mesa 1', server: 'Luis',
    timestamp: new Date('2026-11-11T10:00:00Z'), status: 'IN_PREPARATION', station: 'Cocina',
    items: [{ id: 'item-1', name: 'Casado', quantity: 2 }]
  };
  const unrelated = { ...related, id: 'kds-old', items: [{ id: 'old-item', name: 'Sopa', quantity: 1 }] };
  const result = transferTableAccount([sourcePrecheck, destination], [related, unrelated], source.id, destination.id, zones);
  assert.ok(result);
  assert.equal(table(result, destination.id).status, 'PRE_CHECK');
  assert.equal(result.kdsOrders[0].tableNumber, destination.number);
  assert.equal(result.kdsOrders[0].tableName, destination.name);
  assert.equal(result.kdsOrders[0].status, 'IN_PREPARATION');
  assert.deepEqual(result.kdsOrders[1], unrelated);
});

test('rechaza la misma mesa, una cuenta inexistente y destinos ocupados, reservados o no autorizados', () => {
  const occupied = { ...destination, status: 'OCCUPIED', activeOrder: { orderNumber: 'ORD-2', items: [] } };
  const reserved = { ...destination, status: 'RESERVED' };
  const otherZone = { ...destination, zone: 'Patio' };
  assert.equal(transferTableAccount([source, destination], [], source.id, source.id, zones), null);
  assert.equal(transferTableAccount([source, occupied], [], source.id, destination.id, zones), null);
  assert.equal(transferTableAccount([source, reserved], [], source.id, destination.id, zones), null);
  assert.equal(transferTableAccount([source, otherZone], [], source.id, destination.id, zones), null);
  assert.equal(transferTableAccount([{ ...source, status: 'AVAILABLE', activeOrder: undefined }, destination], [], source.id, destination.id, zones), null);
});

test('permite mover la cuenta entre salones autorizados de la misma sucursal', () => {
  const terrace = { ...destination, id: 'terrace', number: 3, name: 'Mesa 3', zone: 'Terraza' };
  const result = transferTableAccount([source, terrace], [], source.id, terrace.id, zones);
  assert.ok(result);
  assert.equal(table(result, terrace.id).zone, 'Terraza');
  assert.equal(table(result, terrace.id).activeOrder.orderNumber, 'ORD-1001');
});
