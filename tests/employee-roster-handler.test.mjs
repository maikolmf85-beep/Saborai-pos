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
  upserted: [],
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
        upsert(rows) {
          state.upserted.push(...rows);
          return Promise.resolve({ data: null, error: state.upsertError });
        }
      };
    }
    throw new Error(`Unexpected table: ${table}`);
  }
};

const { supabaseAdmin } = await import('../api/_utils/supabase.ts');
supabaseAdmin.from = fakeSupabase.from;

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
  state.upserted = [];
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
