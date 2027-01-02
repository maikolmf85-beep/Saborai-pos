import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';

const jwtSecret = 'local-test-secret-with-at-least-32-characters';
process.env.JWT_SECRET = jwtSecret;
process.env.SUPABASE_URL = 'https://example.invalid';
process.env.SUPABASE_SERVICE_KEY = 'TEST_fake_service_key';
globalThis.fetch = async () => { throw new Error('TEST: la red está bloqueada'); };

const state = {
  user: { id: 'owner-1', email: 'owner@example.test', role: 'ADMIN', active: true },
  tenant: { id: 'tenant-1' },
  existing: [],
  tableRows: new Map(),
  upserted: [],
  upsertOptions: null,
  upsertError: null
};

function query(result) {
  return {
    select() { return this; },
    eq() { return this; },
    in() { return this; },
    order() { return this; },
    maybeSingle() { return Promise.resolve(result); },
    then(resolve, reject) { return Promise.resolve(result).then(resolve, reject); }
  };
}

const fakeSupabase = {
  from(table) {
    if (table === 'users') return { select: () => query({ data: state.user, error: null }) };
    if (table === 'tenants') return { select: () => query({ data: state.tenant, error: null }) };
    if (table === 'pos_employees') {
      return {
        select: () => query({ data: state.existing, error: null }),
        upsert(rows, options) {
          state.upserted.push(...rows);
          state.upsertOptions = options;
          if (state.upsertError) {
            return Promise.resolve({ data: null, error: state.upsertError });
          }
          for (const row of rows) {
            const key = `${row.tenant_id}:${row.external_id}`;
            const previous = state.tableRows.get(key);
            if (!previous) {
              if (Object.prototype.hasOwnProperty.call(row, 'is_active') && row.is_active !== true) {
                return Promise.resolve({
                  data: null,
                  error: { code: '42501', message: 'EMPLOYEE_STATUS_CHANGE_REQUIRES_LIFECYCLE_RPC' }
                });
              }
              state.tableRows.set(key, {
                ...row,
                is_active: Object.prototype.hasOwnProperty.call(row, 'is_active') ? row.is_active : true
              });
            } else {
              if (Object.prototype.hasOwnProperty.call(row, 'is_active') && row.is_active !== previous.is_active) {
                return Promise.resolve({
                  data: null,
                  error: { code: '42501', message: 'EMPLOYEE_STATUS_CHANGE_REQUIRES_LIFECYCLE_RPC' }
                });
              }
              state.tableRows.set(key, {
                ...previous,
                ...row,
                is_active: Object.prototype.hasOwnProperty.call(row, 'is_active') ? row.is_active : previous.is_active
              });
            }
          }
          return Promise.resolve({ data: null, error: state.upsertError });
        }
      };
    }
    throw new Error(`Unexpected table: ${table}`);
  },
  rpc(fn) {
    throw new Error(`Unexpected rpc: ${fn}`);
  }
};

const { supabaseAdmin } = await import('../api/_utils/supabase.ts');
supabaseAdmin.from = fakeSupabase.from;
supabaseAdmin.rpc = fakeSupabase.rpc;

const { default: handler } = await import('../api/auth.ts?employee-roster-handler-test');

function request(body, role = 'ADMIN') {
  state.user = { id: 'owner-1', email: 'owner@example.test', role, active: true };
  const token = jwt.sign({ userId: 'owner-1', email: 'owner@example.test' }, jwtSecret);
  return {
    method: 'POST',
    url: '/api/auth?action=employee-roster',
    query: { action: 'employee-roster' },
    body,
    headers: { authorization: `Bearer ${token}` },
    socket: { remoteAddress: '127.0.0.1' }
  };
}

function response() {
  return {
    statusCode: 200,
    body: undefined,
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
    end() { return this; }
  };
}

function reset(existing = [], upsertError = null) {
  state.existing = existing;
  state.tableRows = new Map(
    existing.map(row => [
      `${row.tenant_id || state.tenant.id}:${row.external_id}`,
      {
        tenant_id: row.tenant_id || state.tenant.id,
        external_id: row.external_id,
        pin_hash: row.pin_hash,
        is_active: row.is_active ?? true
      }
    ])
  );
  state.upserted = [];
  state.upsertOptions = null;
  state.upsertError = upsertError;
}

const employee = { id: 'staff-1', name: 'Ana', role: 'CAJERO', active: true };

test('exige PIN cuando el registro existente tiene pin_hash nulo y no hace upsert', async () => {
  reset([{ external_id: 'staff-1', pin_hash: null }]);
  const res = response();
  await handler(request({ employees: [employee] }), res);

  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /PIN/i);
  assert.deepEqual(state.upserted, []);
});

test('rechaza POST de roster para un usuario sin permiso ADMIN', async () => {
  reset();
  const res = response();
  await handler(request({ employees: [{ ...employee, pin: '1234' }] }, 'CAJERO'), res);

  assert.equal(res.statusCode, 403);
  assert.deepEqual(state.upserted, []);
});

test('conserva un hash existente al guardar sin reenviar PIN', async () => {
  const existingHash = '$2b$04$012345678901234567890uJ5wZ5wZ5wZ5wZ5wZ5wZ5wZ5wZ5wZ5wZ5';
  reset([{ external_id: 'staff-1', pin_hash: existingHash }]);
  const res = response();
  await handler(request({ employees: [employee] }), res);

  assert.equal(res.statusCode, 200);
  assert.equal(state.upserted.length, 1);
  assert.equal(state.upserted[0].pin_hash, existingHash);
});

test('el catch de upsert solo registra un código permitido y no filtra datos del error', async () => {
  const sensitive = 'SECRET_MESSAGE rows=private token=jwt-secret details=private';
  reset([], { code: 'PGRST123', message: sensitive, details: sensitive, rows: sensitive });
  const originalError = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args.join(' '));
  try {
    const res = response();
    await handler(request({ employees: [{ ...employee, pin: '1234' }] }), res);
    assert.equal(res.statusCode, 503);
  } finally {
    console.error = originalError;
  }

  const output = logs.join('\n');
  assert.match(output, /PGRST123/);
  assert.doesNotMatch(output, /SECRET_MESSAGE|rows=private|token=jwt-secret|details=private/);
});

test('alta de colaborador nuevo omite is_active del upsert y deja el default true a PostgreSQL', async () => {
  reset([]);
  const res = response();
  await handler(
    request({
      employees: [{
        id: 'staff-new',
        name: 'Carlos Mora',
        email: 'carlos@example.cr',
        phone: '+506 8888-1111',
        role: 'SALONERO',
        pin: '4821',
        active: false
      }]
    }),
    res
  );

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { success: true, synced: 1 });
  assert.deepEqual(state.upsertOptions, { onConflict: 'tenant_id,external_id' });
  assert.equal(state.upserted.length, 1);
  assert.equal('is_active' in state.upserted[0], false);
  assert.equal(state.upserted[0].external_id, 'staff-new');
  assert.equal(state.upserted[0].name, 'Carlos Mora');
  assert.equal(state.upserted[0].role, 'SALONERO');
  assert.equal(typeof state.upserted[0].pin_hash, 'string');
  assert.equal(state.tableRows.get('tenant-1:staff-new')?.is_active, true);
});

test('actualización de perfil y PIN de colaborador activo omite is_active y no desactiva la fila', async () => {
  const existingHash = '$2b$04$012345678901234567890uJ5wZ5wZ5wZ5wZ5wZ5wZ5wZ5wZ5wZ5wZ5';
  reset([{ external_id: 'staff-active', pin_hash: existingHash, is_active: true }]);
  const res = response();
  await handler(
    request({
      employees: [{
        id: 'staff-active',
        name: 'Ana Actualizada',
        email: 'ana.nueva@example.cr',
        phone: '+506 7000-2222',
        role: 'SALONERO_CAJA',
        pin: '9042',
        active: false
      }]
    }),
    res
  );

  assert.equal(res.statusCode, 200);
  assert.equal(state.upserted.length, 1);
  assert.equal('is_active' in state.upserted[0], false);
  assert.equal(state.upserted[0].name, 'Ana Actualizada');
  assert.equal(state.upserted[0].role, 'SALONERO_CAJA');
  assert.notEqual(state.upserted[0].pin_hash, existingHash);
  assert.equal(state.tableRows.get('tenant-1:staff-active')?.is_active, true);
});

test('actualización de perfil de colaborador inactivo omite is_active y preserva el estado inactivo', async () => {
  const existingHash = '$2b$04$012345678901234567890uJ5wZ5wZ5wZ5wZ5wZ5wZ5wZ5wZ5wZ5wZ5';
  reset([{ external_id: 'staff-inactive', pin_hash: existingHash, is_active: false }]);
  const res = response();
  await handler(
    request({
      employees: [{
        id: 'staff-inactive',
        name: 'Luis Inactivo',
        email: 'luis@example.cr',
        phone: '+506 6000-3333',
        role: 'CAJERO',
        active: true
      }]
    }),
    res
  );

  assert.equal(res.statusCode, 200);
  assert.equal(state.upserted.length, 1);
  assert.equal('is_active' in state.upserted[0], false);
  assert.equal(state.upserted[0].pin_hash, existingHash);
  assert.equal(state.upserted[0].name, 'Luis Inactivo');
  assert.equal(state.tableRows.get('tenant-1:staff-inactive')?.is_active, false);
});
