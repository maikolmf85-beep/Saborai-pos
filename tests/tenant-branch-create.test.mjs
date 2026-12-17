import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { ensureTenantBranch, normalizeTenantBranchCode } from '../api/_utils/tenantBranches.ts';
import { createTenantBranch } from '../src/services/tenantBranches.ts';

const tenantId = '11111111-1111-4111-8111-111111111111';
const branchId = '22222222-2222-4222-8222-222222222222';

function createBranchAdmin({ rows = [], onInsert } = {}) {
  const state = { rows: structuredClone(rows), calls: [], insertValues: [] };
  const admin = {
    from(table) {
      assert.equal(table, 'pos_branches');
      const query = { action: 'select', filters: [], values: null, selection: null };
      const builder = {
        select(columns) { query.selection = columns; return this; },
        eq(column, value) { query.filters.push([column, value]); return this; },
        insert(values) { query.action = 'insert'; query.values = values; return this; },
        async maybeSingle() {
          state.calls.push({ ...query, filters: [...query.filters] });
          const match = state.rows.find(row => query.filters.every(([column, value]) => row[column] === value));
          return { data: match ? structuredClone(match) : null, error: null };
        },
        async single() {
          state.calls.push({ ...query, filters: [...query.filters] });
          state.insertValues.push(structuredClone(query.values));
          if (onInsert) return await onInsert(state, query);
          const duplicate = state.rows.find(row => row.tenant_id === query.values.tenant_id && row.code === query.values.code);
          if (duplicate) return { data: null, error: { code: '23505' } };
          const row = { id: branchId, ...query.values };
          state.rows.push(row);
          return { data: structuredClone(row), error: null };
        }
      };
      return builder;
    }
  };
  return { admin, state };
}

test('normaliza el código y crea la sucursal con valores fijos y tenant del servidor', async () => {
  const { admin, state } = createBranchAdmin();
  const branch = await ensureTenantBranch(admin, tenantId, '7');
  assert.equal(normalizeTenantBranchCode('7'), '007');
  assert.deepEqual(branch, {
    id: branchId,
    tenant_id: tenantId,
    code: '007',
    name: 'Sucursal Principal',
    timezone: 'America/Costa_Rica',
    currency: 'CRC',
    is_active: true
  });
  assert.deepEqual(state.insertValues[0], {
    tenant_id: tenantId,
    name: 'Sucursal Principal',
    code: '007',
    timezone: 'America/Costa_Rica',
    currency: 'CRC',
    is_active: true
  });
  assert.ok(state.calls.filter(call => call.action === 'select').every(call =>
    call.filters.some(([column, value]) => column === 'tenant_id' && value === tenantId)
  ));
});

test('reutiliza la sucursal existente del mismo tenant sin hacer otro INSERT', async () => {
  const existing = { id: branchId, tenant_id: tenantId, code: '001', name: 'Sucursal Principal' };
  const { admin, state } = createBranchAdmin({ rows: [existing] });
  assert.deepEqual(await ensureTenantBranch(admin, tenantId, '001'), existing);
  assert.equal(state.insertValues.length, 0);
  assert.deepEqual(state.calls[0].filters, [['tenant_id', tenantId], ['code', '001']]);
});

test('recupera una creación concurrente protegida por UNIQUE (tenant_id, code)', async () => {
  const winner = { id: branchId, tenant_id: tenantId, code: '001', name: 'Sucursal Principal' };
  const { admin, state } = createBranchAdmin({
    onInsert(current) {
      current.rows.push(winner);
      return { data: null, error: { code: '23505' } };
    }
  });
  assert.deepEqual(await ensureTenantBranch(admin, tenantId, '001'), winner);
  assert.equal(state.insertValues.length, 1);
  assert.equal(state.calls.filter(call => call.action === 'select').length, 2);
});

test('el cliente usa POST con Bearer y no envía un tenant_id manipulable', async () => {
  const calls = [];
  const branch = { id: branchId, tenant_id: tenantId, code: '007', name: 'Sucursal Principal' };
  const result = await createTenantBranch(tenantId, '7', 'jwt-test', async (url, init) => {
    calls.push({ url, init });
    return Response.json({ success: true, branch });
  });
  assert.deepEqual(result, branch);
  assert.equal(calls[0].url, '/api/tenant/profile');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer jwt-test');
  assert.deepEqual(JSON.parse(calls[0].init.body), { action: 'ensureBranch', branchCode: '007' });
});

test('el cliente rechaza 404 y respuestas de otra sucursal/tenant', async () => {
  await assert.rejects(createTenantBranch(tenantId, '001', 'jwt-test', async () =>
    Response.json({ error: 'Not Found' }, { status: 404 })
  ), /Not Found/);
  await assert.rejects(createTenantBranch(tenantId, '001', 'jwt-test', async () =>
    Response.json({ success: true, branch: { id: branchId, tenant_id: 'otro-tenant', code: '001', name: 'Otra' } })
  ), /no coincide con este restaurante/);
  await assert.rejects(createTenantBranch(tenantId, '001', ' ', async () => {
    throw new Error('No debe llamar fetch sin token');
  }), /sesión autenticada/);
});

test('Vite enruta localmente profile y ya no depende de una ruta serverless separada de sucursal', async () => {
  const config = await readFile(new URL('../vite.config.ts', import.meta.url), 'utf8');
  assert.match(config, /cleanPath === '\/api\/tenant\/profile'\)\s*\{\s*targetModule = '\/api\/tenant\/profile\.ts';/);
  assert.doesNotMatch(config, /cleanPath === '\/api\/tenant\/branches'/);
});

test('el proyecto mantiene 12 o menos funciones serverless de API', async () => {
  const apiFiles = await readdir(new URL('../api/', import.meta.url), { recursive: true });
  const routeFiles = apiFiles.filter(file =>
    /\.(?:[cm]?[jt]s)$/.test(file)
      && !file.split(/[\\/]/).some(segment => segment.startsWith('_'))
  );
  assert.equal(routeFiles.length, 12, `Rutas encontradas: ${routeFiles.join(', ')}`);
});
