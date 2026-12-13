import assert from 'node:assert/strict';
import test from 'node:test';
import { readPagedRows } from '../api/_utils/paginatedRows.ts';

// The endpoint module constructs its unused default client at import time.
// These loopback/test-only values prevent any real project credentials or network use.
process.env.SUPABASE_URL = 'http://127.0.0.1:54321';
process.env.SUPABASE_SERVICE_KEY = 'unit-test-only-placeholder';
const { readAuthoritativeTableState } = await import('../api/offline/sync.ts');

const uuid = value => `00000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
const tenantId = uuid(100);
const foreignTenantId = uuid(200);
const branchId = uuid(101);
const otherBranchId = uuid(102);
const foreignBranchId = uuid(201);

class FakeQuery {
  constructor(table, rows, calls) {
    this.table = table;
    this.rows = rows;
    this.calls = calls;
    this.filters = [];
    this.orders = [];
    this.rowLimit = Infinity;
  }

  select() { return this; }
  eq(column, value) { this.filters.push(row => row[column] === value); return this; }
  in(column, values) { const set = new Set(values); this.filters.push(row => set.has(row[column])); return this; }
  not(column, operator, value) {
    this.filters.push(row => operator !== 'is' || value !== null || row[column] !== null);
    return this;
  }
  gt(column, value) { this.filters.push(row => row[column] > value); return this; }
  order(column, options = {}) { this.orders.push({ column, ascending: options.ascending !== false }); return this; }
  limit(value) { this.rowLimit = value; return this; }

  resolveRows() {
    let result = this.rows.filter(row => this.filters.every(filter => filter(row)));
    for (const order of [...this.orders].reverse()) {
      result = result.sort((a, b) => {
        const left = a[order.column];
        const right = b[order.column];
        const comparison = left < right ? -1 : left > right ? 1 : 0;
        return order.ascending ? comparison : -comparison;
      });
    }
    return result.slice(0, this.rowLimit);
  }

  async maybeSingle() {
    this.calls.push({ table: this.table, query: this });
    return { data: this.resolveRows()[0] ?? null, error: null };
  }

  then(resolve, reject) {
    this.calls.push({ table: this.table, query: this });
    return Promise.resolve({ data: this.resolveRows(), error: null }).then(resolve, reject);
  }
}

function makeDatabase() {
  const activeTables = Array.from({ length: 501 }, (_, index) => ({
    id: uuid(1_000 + index), tenant_id: tenantId, branch_id: branchId,
    name: `Mesa ${index + 1}`, table_number: index + 1, zone: 'Salón', seats: 4,
    status: 'OCCUPIED', position: { x: index, y: 0, rotation: 0, shape: 'square' }
  }));
  const otherBranchTable = {
    id: uuid(3_000), tenant_id: tenantId, branch_id: otherBranchId,
    name: 'Mesa otra sucursal', table_number: 1, zone: 'Patio', seats: 4, status: 'AVAILABLE', position: {}
  };
  const crossTenantTable = {
    id: uuid(3_001), tenant_id: foreignTenantId, branch_id: branchId,
    name: 'Mesa otro tenant', table_number: 2, zone: 'Patio', seats: 4, status: 'AVAILABLE', position: {}
  };

  const activeOrders = activeTables.map((table, index) => ({
    id: uuid(5_000 + index), tenant_id: tenantId, branch_id: branchId,
    table_id: table.id, order_number: `ORD-${index + 1}`, status: 'OPEN',
    server_name: 'Salonero', opened_at: '2026-12-13T10:00:00Z'
  }));
  const otherBranchOrder = {
    id: uuid(6_000), tenant_id: tenantId, branch_id: otherBranchId,
    table_id: otherBranchTable.id, order_number: 'ORD-OTHER-BRANCH', status: 'OPEN',
    server_name: 'Otro salón', opened_at: '2026-12-13T10:00:00Z'
  };
  const crossTenantOrder = {
    id: uuid(6_001), tenant_id: foreignTenantId, branch_id: branchId,
    table_id: activeTables[0].id, order_number: 'ORD-OTHER-TENANT', status: 'OPEN',
    server_name: 'Otro tenant', opened_at: '2026-12-13T10:00:00Z'
  };
  const activeItems = activeOrders.flatMap((order, orderIndex) => Array.from({ length: 6 }, (_, itemIndex) => ({
    id: uuid(10_000 + orderIndex * 6 + itemIndex), tenant_id: tenantId,
    order_id: order.id, menu_item_id: uuid(30_000 + itemIndex),
    name_snapshot: `Producto ${itemIndex + 1}`, quantity: 1, unit_price: 1_000,
    tax_rate: 0.13, modifiers: [], notes: null, station: 'Cocina', kds_status: 'PENDING',
    created_at: `2026-12-13T10:${String(itemIndex).padStart(2, '0')}:00Z`
  })));

  const rows = {
    pos_branches: [
      { id: branchId, tenant_id: tenantId, code: '001', is_active: true, created_at: '2026-01-01T00:00:00Z' },
      { id: otherBranchId, tenant_id: tenantId, code: '002', is_active: true, created_at: '2026-01-02T00:00:00Z' },
      { id: foreignBranchId, tenant_id: foreignTenantId, code: '001', is_active: true, created_at: '2026-01-03T00:00:00Z' }
    ],
    pos_tables: [...activeTables, otherBranchTable, crossTenantTable],
    pos_orders: [...activeOrders, otherBranchOrder, crossTenantOrder],
    pos_order_items: [
      ...activeItems,
      { ...activeItems[0], id: uuid(40_000), order_id: otherBranchOrder.id, name_snapshot: 'Partida de otra sucursal' },
      { ...activeItems[1], id: uuid(40_001), tenant_id: foreignTenantId, name_snapshot: 'Partida de otro tenant' }
    ]
  };
  const calls = [];
  return {
    calls,
    db: { from: table => new FakeQuery(table, rows[table] || [], calls) }
  };
}

test('lee todas las páginas y devuelve solo el tenant y la sucursal activa', async () => {
  const { db, calls } = makeDatabase();
  const state = await readAuthoritativeTableState(tenantId, branchId, db);

  assert.equal(state.branchId, branchId);
  assert.equal(state.tables.length, 501);
  assert.ok(state.tables.every(table => table.branchId === branchId));
  assert.ok(state.tables.every(table => table.activeOrder?.items.length === 6));
  assert.equal(state.tables[0].activeOrder.orderNumber, 'ORD-1');
  assert.equal(state.tables.some(table => table.name.includes('otra sucursal') || table.name.includes('otro tenant')), false);
  assert.equal(state.tables.some(table => table.activeOrder?.orderNumber.includes('OTHER')), false);

  const tableReads = calls.filter(call => call.table === 'pos_tables');
  const orderReads = calls.filter(call => call.table === 'pos_orders');
  const itemReads = calls.filter(call => call.table === 'pos_order_items');
  assert.equal(tableReads.length, 2, 'mesas recorren más de una página');
  assert.equal(orderReads.length, 2, 'órdenes recorren más de una página');
  assert.ok(itemReads.length > 6, 'partidas recorren páginas dentro de cada grupo de órdenes');
  for (const call of [...tableReads, ...orderReads]) {
    assert.ok(call.query.filters.length >= 3, `${call.table} incluye tenant y sucursal, además de filtros operativos`);
  }
  for (const call of itemReads) {
    assert.ok(call.query.filters.length >= 2, 'partidas incluyen tenant y order_id limitado a órdenes de la sucursal');
  }
});

test('rechaza una sucursal de otro tenant o un UUID inválido antes de leer mesas', async () => {
  const { db, calls } = makeDatabase();
  await assert.rejects(readAuthoritativeTableState(tenantId, foreignBranchId, db), /no está activa o no pertenece/i);
  await assert.rejects(readAuthoritativeTableState(tenantId, 'branch-incorrecta', db), /UUID de la sucursal/i);
  assert.equal(calls.filter(call => call.table === 'pos_tables').length, 0);
});

test('el paginador rechaza exceder el máximo, en vez de devolver un snapshot parcial', async () => {
  const rows = ['a', 'b', 'c', 'd'].map(id => ({ id }));
  await assert.rejects(
    readPagedRows('fixture', 3, async (cursor, limit) => ({
      data: rows.filter(row => cursor === null || row.id > cursor).slice(0, limit), error: null
    }), 2),
    /supera el máximo seguro de 3 filas/i
  );
});
