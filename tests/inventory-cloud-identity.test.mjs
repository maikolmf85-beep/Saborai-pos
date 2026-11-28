import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  InventoryIdentityError,
  normalizeInventoryIdentityName,
  resolveCloudMenuItemId,
  resolveInventoryMenuCandidate
} from '../api/_utils/inventoryIdentity.ts';

const branchA = '11111111-1111-4111-8111-111111111111';
const branchB = '22222222-2222-4222-8222-222222222222';
const tenantId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const menuA = '33333333-3333-4333-8333-333333333333';
const menuB = '44444444-4444-4444-8444-444444444444';

function makeClient(rows) {
  return {
    from(table) {
      assert.equal(table, 'pos_menu_items');
      const filters = {};
      const query = {
        select() { return this; },
        eq(key, value) { filters[key] = value; return this; },
        is(key, value) { filters[key] = value; return this; },
        ilike(key, value) { filters[`${key}_pattern`] = value; return this; },
        limit(value) { filters.limit = value; return this; },
        matchingRows() {
          return rows.filter(row => Object.entries(filters).every(([key, value]) => {
            if (key === 'limit') return true;
            if (key.endsWith('_pattern')) return normalizeInventoryIdentityName(row[key.slice(0, -8)]) === normalizeInventoryIdentityName(value.replaceAll('\\', ''));
            return row[key] === value;
          })).slice(0, filters.limit || 100);
        },
        async maybeSingle() { return { data: this.matchingRows()[0] || null, error: null }; },
        then(resolve, reject) { return Promise.resolve({ data: this.matchingRows(), error: null }).then(resolve, reject); }
      };
      return query;
    }
  };
}

test('normaliza nombres de catálogo sin alterar su identidad visible', () => {
  assert.equal(normalizeInventoryIdentityName('  Café  '), 'café');
  assert.equal(normalizeInventoryIdentityName('Cafe\u0301'), 'café');
});

test('prioriza un producto específico de sucursal sobre uno compartido del tenant', () => {
  const result = resolveInventoryMenuCandidate([
    { id: menuA, name: 'Sopa del día', branch_id: null },
    { id: menuB, name: 'Sopa del día', branch_id: branchA }
  ], branchA, 'sopa del día');
  assert.deepEqual(result, { status: 'resolved', id: menuB });
});

test('no elige por nombre cuando hay homónimos dentro de la misma sucursal', () => {
  const result = resolveInventoryMenuCandidate([
    { id: menuA, name: 'Sopa del día', branch_id: branchA },
    { id: menuB, name: 'Sopa Del Día', branch_id: branchA }
  ], branchA, 'Sopa del día');
  assert.deepEqual(result, { status: 'ambiguous' });
});

test('resuelve el UUID remoto solo dentro del tenant y de la sucursal indicada', async () => {
  const client = makeClient([
    { id: menuA, name: 'Sopa', branch_id: branchB, tenant_id: tenantId },
    { id: menuB, name: 'Sopa', branch_id: branchA, tenant_id: tenantId }
  ]);
  assert.equal(await resolveCloudMenuItemId(client, tenantId, branchA, menuA, 'Sopa'), menuB);
});

test('mapea un ID local no UUID solo si encuentra un nombre único en esa sucursal', async () => {
  const client = makeClient([
    { id: menuA, name: 'Arroz con pollo', branch_id: branchA, tenant_id: tenantId },
    { id: menuB, name: 'Arroz con pollo', branch_id: branchB, tenant_id: tenantId }
  ]);
  assert.equal(await resolveCloudMenuItemId(client, tenantId, branchA, 'local-menu-17', 'Arroz con pollo'), menuA);
});

test('falla cerrado ante homónimos remotos y no escoge el más recientemente actualizado', async () => {
  const client = makeClient([
    { id: menuA, name: 'Sopa', branch_id: branchA, tenant_id: tenantId },
    { id: menuB, name: 'Sopa', branch_id: branchA, tenant_id: tenantId }
  ]);
  await assert.rejects(
    resolveCloudMenuItemId(client, tenantId, branchA, 'menu-local', 'Sopa'),
    error => error instanceof InventoryIdentityError && error.code === 'INVENTORY_IDENTITY_AMBIGUOUS'
  );
});

test('la ruta de inventario y el guardado de órdenes consumen el menuItemId, no el ID efímero de línea', () => {
  const api = readFileSync(new URL('../api/offline/sync.ts', import.meta.url), 'utf8');
  assert.match(api, /resolveCloudMenuItemId\([\s\S]*item\.menuItemId[\s\S]*item\.name/);
  assert.match(api, /menu_item_id: menuItemId/);
  assert.doesNotMatch(api, /menu_item_id: isUuid\(item\.id\)/);
  assert.match(api, /p_items: mappedItems/);
});

test('la migración base versionada sí declara tenant_id en las recetas', () => {
  const coreSchema = readFileSync(new URL('../supabase/migrations/20261017000000_pos_core.sql', import.meta.url), 'utf8');
  const inventoryRpc = readFileSync(new URL('../supabase/migrations/20261024010000_phase2_offline_inventory.sql', import.meta.url), 'utf8');
  assert.match(coreSchema, /create table if not exists public\.pos_recipes\s*\([\s\S]*?tenant_id uuid not null/i);
  assert.match(inventoryRpc, /from pos_recipes r[\s\S]*?r\.tenant_id = p_tenant_id/i);
});
