import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { InventoryService } from '../src/services/inventoryService.ts';

function installMemoryStorage() {
  const data = new Map([['saborai_active_tenant_id', 'tenant-inventory-test']]);
  globalThis.localStorage = {
    getItem: key => data.has(key) ? data.get(key) : null,
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: key => data.delete(key)
  };
  globalThis.CustomEvent ||= class CustomEvent {
    constructor(type, init = {}) { this.type = type; this.detail = init.detail; }
  };
  globalThis.window = { dispatchEvent: () => true };
}

function menuItem(id, name, stock) {
  return {
    id,
    name,
    description: '',
    price: 1000,
    category: 'Platos',
    station: 'Cocina',
    cabysCode: '',
    taxRate: 0.13,
    available: true,
    imageIcon: '',
    ingredients: [{ name: 'Maíz', requiredQty: 5, unit: 'g', currentStock: stock }]
  };
}

test('el ID de menú descuenta solo el producto seleccionado cuando hay nombres homónimos', () => {
  installMemoryStorage();
  const service = new InventoryService();
  service.saveMenu([
    menuItem('menu-a', 'Sopa del día', 100),
    menuItem('menu-b', 'Sopa del día', 200)
  ]);

  service.deductItemsStock([{ menuItemId: 'menu-a', name: 'Sopa del día', quantity: 2 }]);

  const stockById = new Map(service.getMenu().map(item => [item.id, item.ingredients[0].currentStock]));
  assert.equal(stockById.get('menu-a'), 90);
  assert.equal(stockById.get('menu-b'), 200);
});

test('las órdenes antiguas sin ID de menú conservan el descuento local por nombre', () => {
  installMemoryStorage();
  const service = new InventoryService();
  service.saveMenu([menuItem('menu-a', 'Arroz con pollo', 100)]);

  service.deductItemsStock([{ name: 'Arroz con pollo', quantity: 2 }]);

  assert.equal(service.getMenu()[0].ingredients[0].currentStock, 90);
});

test('el SQL de ajuste queda como propuesta aditiva, idempotente y restringida a service_role', () => {
  const sql = readFileSync(new URL('../docs/sql-review/inventory-stock-adjustment-proposal.sql', import.meta.url), 'utf8');
  assert.match(sql, /BORRADOR DE REVISIÓN/i);
  assert.match(sql, /add column if not exists requested_adjustment numeric\(14,4\)/i);
  assert.match(sql, /add column if not exists resulting_stock numeric\(14,4\)/i);
  assert.match(sql, /create or replace function public\.apply_inventory_adjustment/i);
  assert.match(sql, /for update/i);
  assert.match(sql, /i\.branch_id is null or i\.branch_id = p_branch_id/i);
  assert.match(sql, /from public\.pos_branches b[\s\S]*?b\.tenant_id = p_tenant_id/i);
  assert.match(sql, /20261105001603 inventory_stock_adjustment/i);
  assert.match(sql, /normalized_operation_id := trim\(p_operation_id\)/i);
  assert.match(sql, /movement_key := normalized_operation_id/i);
  assert.match(sql, /m\.idempotency_key = movement_key/i);
  assert.match(sql, /drenar llamadas en vuelo/i);
  assert.doesNotMatch(sql, /inventory-adjustment-v1|encoded_operation_id/i);
  assert.doesNotMatch(sql, /length\(trim\(p_operation_id\)\)\s*>\s*160/i);
  assert.match(sql, /pg_catalog\.pg_advisory_xact_lock/i);
  assert.match(sql, /revoke all on function public\.apply_inventory_adjustment[\s\S]*from public, anon, authenticated/i);
  assert.match(sql, /grant execute on function public\.apply_inventory_adjustment[\s\S]*to service_role/i);
  assert.doesNotMatch(sql, /drop table|truncate table/i);
});

test('la propuesta de sincronización acepta insumos compartidos o de la sucursal y conserva la transacción idempotente', () => {
  const sql = readFileSync(new URL('../docs/sql-review/offline-inventory-branch-scope-proposal.sql', import.meta.url), 'utf8');
  assert.match(sql, /NO APLICAR NI EJECUTAR/i);
  assert.match(sql, /create or replace function public\.apply_offline_inventory/i);
  assert.match(sql, /create table if not exists public\.pos_offline_inventory_operations/i);
  assert.match(sql, /existing_payload is distinct from p_items/i);
  assert.match(sql, /jsonb_array_length\(p_items\) = 0/i);
  assert.match(sql, /i\.branch_id is null or i\.branch_id = order_branch_id/i);
  assert.match(sql, /for update of i/i);
  assert.match(sql, /eligible_recipe_count <> recipe_count/i);
  assert.match(sql, /on conflict \(tenant_id, idempotency_key\) do nothing/i);
  assert.match(sql, /update public\.pos_ingredients/i);
  assert.match(sql, /revoke all on function public\.apply_offline_inventory[\s\S]*from public, anon, authenticated/i);
  assert.match(sql, /grant execute on function public\.apply_offline_inventory[\s\S]*to service_role/i);
});

test('el borrador consolidado alinea Production, conserva claves y no repite permisos offline aplicados', () => {
  const sql = readFileSync(new URL('../docs/sql-review/inventory-offline-adjustment-consolidated-review.sql', import.meta.url), 'utf8');
  assert.match(sql, /BORRADOR CONSOLIDADO PARA REVISIÓN: NO APLICAR/i);
  assert.match(sql, /20261105001603 inventory_stock_adjustment está aplicada/i);
  assert.match(sql, /pos_inventory_movements\.requested_adjustment y resulting_stock existen/i);
  assert.match(sql, /La tabla pos_offline_inventory_operations no existía/i);
  assert.match(sql, /create table if not exists public\.pos_offline_inventory_operations/i);
  assert.match(sql, /create or replace function public\.apply_offline_inventory/i);
  assert.match(sql, /create or replace function public\.apply_inventory_adjustment/i);
  assert.match(sql, /movement_key := normalized_operation_id/i);
  assert.match(sql, /i\.branch_id is null or i\.branch_id = order_branch_id/i);
  assert.match(sql, /i\.branch_id is null or i\.branch_id = p_branch_id/i);
  assert.match(sql, /requires? conciliación|requiere conciliación/i);
  assert.match(sql, /service_role no autentica ni autoriza al empleado/i);
  assert.match(sql, /grant execute on function public\.apply_inventory_adjustment[\s\S]*to service_role/i);
  assert.doesNotMatch(sql, /revoke all on function public\.apply_offline_inventory/i);
  assert.doesNotMatch(sql, /grant execute on function public\.apply_offline_inventory/i);
  assert.doesNotMatch(sql, /add column if not exists (requested_adjustment|resulting_stock)/i);
});
