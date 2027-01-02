import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import jwt from 'jsonwebtoken';

const jwtSecret = 'local-test-secret-with-at-least-32-characters';
process.env.JWT_SECRET = jwtSecret;
process.env.SUPABASE_URL = 'https://example.invalid';
process.env.SUPABASE_SERVICE_KEY = 'TEST_fake_service_key';
globalThis.fetch = async () => { throw new Error('TEST: la red está bloqueada'); };

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const TENANT_ID = '22222222-2222-4222-8222-222222222222';
const ADMIN_EMPLOYEE_UUID = '33333333-3333-4333-8333-333333333333';
const NON_ADMIN_EMPLOYEE_UUID = '44444444-4444-4444-8444-444444444444';

const state = {
  user: { id: OWNER_ID, email: 'owner@example.test', role: 'ADMIN', active: true },
  tenant: { id: TENANT_ID, user_id: OWNER_ID },
  employeeSessions: new Map(),
  rpcCalls: [],
  rpcHandler: async () => ({
    data: {
      success: true,
      deactivated: true,
      alreadyDeactivated: false,
      employeeId: 'staff-1',
      scope: 'TENANT_ALL_BRANCHES',
      affectedBranchIds: []
    },
    error: null
  })
};

function makeQuery(resolveResult) {
  const filters = {};
  return {
    select() { return this; },
    eq(column, value) { filters[column] = value; return this; },
    maybeSingle() { return Promise.resolve(resolveResult(filters)); },
    then(resolve, reject) { return Promise.resolve(resolveResult(filters)).then(resolve, reject); }
  };
}

const fakeSupabase = {
  from(table) {
    if (table === 'users') {
      return {
        select: () => makeQuery(filters => {
          if (!state.user || (filters.id && filters.id !== state.user.id)) {
            return { data: null, error: null };
          }
          return { data: state.user, error: null };
        })
      };
    }
    if (table === 'tenants') {
      return {
        select: () => makeQuery(filters => {
          if (!state.tenant) return { data: null, error: null };
          if (filters.id && filters.id !== state.tenant.id) return { data: null, error: null };
          if (filters.user_id && filters.user_id !== state.tenant.user_id) return { data: null, error: null };
          return { data: state.tenant, error: null };
        })
      };
    }
    if (table === 'pos_employees') {
      return {
        select: () => makeQuery(filters => {
          const record = state.employeeSessions.get(filters.id);
          if (!record || (filters.tenant_id && record.tenant_id !== filters.tenant_id)) {
            return { data: null, error: null };
          }
          return { data: record, error: null };
        })
      };
    }
    throw new Error(`Unexpected table: ${table}`);
  },
  async rpc(name, args) {
    state.rpcCalls.push({ name, args });
    return state.rpcHandler(name, args);
  }
};

const { supabaseAdmin } = await import('../api/_utils/supabase.ts');
supabaseAdmin.from = fakeSupabase.from;
supabaseAdmin.rpc = fakeSupabase.rpc;

const { default: handler } = await import('../api/auth.ts?employee-lifecycle-handler-test');

function reset(rpcHandler) {
  state.user = { id: OWNER_ID, email: 'owner@example.test', role: 'ADMIN', active: true };
  state.tenant = { id: TENANT_ID, user_id: OWNER_ID };
  state.employeeSessions = new Map([
    [ADMIN_EMPLOYEE_UUID, {
      id: ADMIN_EMPLOYEE_UUID,
      tenant_id: TENANT_ID,
      external_id: 'emp-admin-ext',
      name: 'Admin Sucursal',
      email: 'admin.emp@example.test',
      role: 'ADMIN',
      is_active: true
    }],
    [NON_ADMIN_EMPLOYEE_UUID, {
      id: NON_ADMIN_EMPLOYEE_UUID,
      tenant_id: TENANT_ID,
      external_id: 'emp-cajero-ext',
      name: 'Cajero Prueba',
      email: 'cajero@example.test',
      role: 'CAJERO',
      is_active: true
    }]
  ]);
  state.rpcCalls = [];
  state.rpcHandler = rpcHandler || (async (_name, args) => ({
    data: {
      success: true,
      deactivated: true,
      alreadyDeactivated: false,
      employeeId: args.p_employee_external_id,
      scope: 'TENANT_ALL_BRANCHES',
      affectedBranchIds: []
    },
    error: null
  }));
}

function makeRequest({
  method = 'POST',
  body = { employeeId: 'staff-1' },
  token,
  url = '/api/auth/employee-deactivate',
  query = { action: 'employee-deactivate' }
} = {}) {
  const headers = {};
  if (token !== undefined && token !== null) {
    headers.authorization = `Bearer ${token}`;
  }
  return {
    method,
    url,
    query,
    body,
    headers,
    socket: { remoteAddress: '127.0.0.1' }
  };
}

function ownerToken(overrides = {}) {
  return jwt.sign({ userId: OWNER_ID, email: 'owner@example.test', ...overrides }, jwtSecret);
}

function employeeToken(employeeId = ADMIN_EMPLOYEE_UUID, overrides = {}) {
  return jwt.sign({
    userId: OWNER_ID,
    email: 'owner@example.test',
    identityType: 'employee',
    employeeId,
    tenantId: TENANT_ID,
    ...overrides
  }, jwtSecret);
}

function makeResponse() {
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

test('rechaza POST /api/auth/employee-deactivate con 401 cuando falta la sesión o el JWT es inválido', async () => {
  reset();

  const missingRes = makeResponse();
  await handler(makeRequest({ token: null }), missingRes);
  assert.equal(missingRes.statusCode, 401);
  assert.equal(state.rpcCalls.length, 0);

  const invalidRes = makeResponse();
  await handler(makeRequest({ token: 'jwt-invalido-sin-firma' }), invalidRes);
  assert.equal(invalidRes.statusCode, 401);
  assert.equal(state.rpcCalls.length, 0);
});

test('rechaza métodos distintos de POST con 405 sin invocar RPC', async () => {
  reset();
  const res = makeResponse();
  await handler(makeRequest({ method: 'GET', token: ownerToken() }), res);
  assert.equal(res.statusCode, 405);
  assert.equal(state.rpcCalls.length, 0);
});

test('rechaza con 403 a usuarios y colaboradores sin rol ADMIN sin invocar RPC', async () => {
  reset();
  state.user = { id: OWNER_ID, email: 'owner@example.test', role: 'CAJERO', active: true };
  const ownerNonAdminRes = makeResponse();
  await handler(makeRequest({ token: ownerToken() }), ownerNonAdminRes);
  assert.equal(ownerNonAdminRes.statusCode, 403);
  assert.equal(state.rpcCalls.length, 0);

  reset();
  const employeeNonAdminRes = makeResponse();
  await handler(makeRequest({ token: employeeToken(NON_ADMIN_EMPLOYEE_UUID) }), employeeNonAdminRes);
  assert.equal(employeeNonAdminRes.statusCode, 403);
  assert.equal(state.rpcCalls.length, 0);
});

test('rechaza con 403 cuando la sesión ADMIN no tiene tenant asociado', async () => {
  reset();
  state.tenant = null;
  const res = makeResponse();
  await handler(makeRequest({ token: ownerToken() }), res);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.code, 'TENANT_SCOPE_REQUIRED');
  assert.equal(state.rpcCalls.length, 0);
});

test('ignora tenant y actor manipulados en body (sesión de dueño) y deriva todo de la sesión verificada', async () => {
  reset();
  const res = makeResponse();
  await handler(
    makeRequest({
      token: ownerToken(),
      body: {
        employeeId: '  staff-42  ',
        reason: 'Fin de contrato',
        requestId: 'req-owner-1',
        tenantId: '99999999-9999-4999-8999-999999999999',
        tenant_id: '99999999-9999-4999-8999-999999999999',
        p_tenant_id: '99999999-9999-4999-8999-999999999999',
        actorUserId: '88888888-8888-4888-8888-888888888888',
        actor_user_id: '88888888-8888-4888-8888-888888888888',
        p_actor_user_id: '88888888-8888-4888-8888-888888888888',
        actorEmployeeId: '77777777-7777-4777-8777-777777777777',
        actor_employee_id: '77777777-7777-4777-8777-777777777777',
        p_actor_employee_id: '77777777-7777-4777-8777-777777777777'
      }
    }),
    res
  );

  assert.equal(res.statusCode, 200);
  assert.equal(state.rpcCalls.length, 1);
  assert.equal(state.rpcCalls[0].name, 'pos_deactivate_employee');
  assert.deepEqual(state.rpcCalls[0].args, {
    p_tenant_id: TENANT_ID,
    p_employee_external_id: 'staff-42',
    p_actor_user_id: OWNER_ID,
    p_actor_employee_id: null,
    p_reason: 'Fin de contrato',
    p_request_id: 'req-owner-1'
  });
});

test('ignora tenant y actor manipulados en body (sesión de empleado ADMIN) y conserva actor_employee_id verificado', async () => {
  reset();
  const res = makeResponse();
  await handler(
    makeRequest({
      token: employeeToken(ADMIN_EMPLOYEE_UUID),
      body: {
        employeeId: 'staff-99',
        tenant_id: '99999999-9999-4999-8999-999999999999',
        actor_user_id: '88888888-8888-4888-8888-888888888888',
        actor_employee_id: null
      }
    }),
    res
  );

  assert.equal(res.statusCode, 200);
  assert.equal(state.rpcCalls.length, 1);
  assert.equal(state.rpcCalls[0].name, 'pos_deactivate_employee');
  assert.equal(state.rpcCalls[0].args.p_tenant_id, TENANT_ID);
  assert.equal(state.rpcCalls[0].args.p_actor_user_id, OWNER_ID);
  assert.equal(state.rpcCalls[0].args.p_actor_employee_id, ADMIN_EMPLOYEE_UUID);
  assert.equal(state.rpcCalls[0].args.p_reason, 'EMPLOYEE_LEFT_RESTAURANT');
  assert.match(state.rpcCalls[0].args.p_request_id, /^employee-deactivate:/);
});

test('valida parámetros en el handler y responde 400 sin invocar RPC cuando son inválidos', async () => {
  reset();

  for (const invalidBody of [
    null,
    [],
    { employeeId: '' },
    { employeeId: 'x'.repeat(121) },
    { employeeId: 'staff-1', reason: 'r'.repeat(501) },
    { employeeId: 'staff-1', requestId: 'req\u0000bad' }
  ]) {
    const res = makeResponse();
    await handler(makeRequest({ token: ownerToken(), body: invalidBody }), res);
    assert.equal(res.statusCode, 400);
  }
  assert.equal(state.rpcCalls.length, 0);
});

test('mapea SQLSTATE P0002 a HTTP 404 con error sanitizado', async () => {
  reset(async () => ({
    data: null,
    error: { code: 'P0002', message: 'EMPLOYEE_NOT_FOUND_IN_TENANT', details: 'internal-row-detail' }
  }));
  const res = makeResponse();
  await handler(makeRequest({ token: ownerToken(), body: { employeeId: 'missing-emp' } }), res);

  assert.equal(res.statusCode, 404);
  assert.equal(res.body.code, 'EMPLOYEE_NOT_FOUND_IN_TENANT');
  assert.doesNotMatch(JSON.stringify(res.body), /internal-row-detail|pin_hash/i);
});

test('mapea SQLSTATE 22023 a HTTP 400 para solicitud y motivo inválidos', async () => {
  for (const message of ['INVALID_EMPLOYEE_REMOVAL_REQUEST', 'INVALID_EMPLOYEE_REMOVAL_REASON']) {
    reset(async () => ({
      data: null,
      error: { code: '22023', message, details: 'raw-pg-detail' }
    }));
    const res = makeResponse();
    await handler(makeRequest({ token: ownerToken(), body: { employeeId: 'staff-1' } }), res);

    assert.equal(res.statusCode, 400);
    assert.equal(res.body.code, message);
    assert.doesNotMatch(JSON.stringify(res.body), /raw-pg-detail/i);
  }
});

test('mapea SQLSTATE 42501 a HTTP 403 para dueño, auto-baja y errores de permisos/tenant', async () => {
  const cases = [
    'OWNER_EMPLOYEE_REMOVAL_NOT_ALLOWED',
    'SELF_EMPLOYEE_REMOVAL_NOT_ALLOWED',
    'ACTIVE_ADMIN_REQUIRED',
    'ACTOR_TENANT_MISMATCH'
  ];
  for (const message of cases) {
    reset(async () => ({
      data: null,
      error: { code: '42501', message, details: 'sensitive-stack' }
    }));
    const res = makeResponse();
    await handler(makeRequest({ token: ownerToken(), body: { employeeId: 'staff-1' } }), res);

    assert.equal(res.statusCode, 403);
    assert.equal(res.body.code, message);
    assert.doesNotMatch(JSON.stringify(res.body), /sensitive-stack/i);
  }
});

test('mapea SQLSTATE 55000 a HTTP 409 para LAST_ACTIVE_ADMIN y EMPLOYEE_HAS_OPEN_V2_ORDER', async () => {
  for (const message of ['LAST_ACTIVE_ADMIN', 'EMPLOYEE_HAS_OPEN_V2_ORDER']) {
    reset(async () => ({
      data: null,
      error: { code: '55000', message, details: 'internal-order-id' }
    }));
    const res = makeResponse();
    await handler(makeRequest({ token: ownerToken(), body: { employeeId: 'staff-admin' } }), res);

    assert.equal(res.statusCode, 409);
    assert.equal(res.body.code, message);
    assert.doesNotMatch(JSON.stringify(res.body), /internal-order-id/i);
  }
});

test('mapea errores inesperados de BD a 503 sin filtrar datos sensibles en respuesta ni logs', async () => {
  const sensitive = 'SECRET_SQL_MESSAGE token=abc details=private';
  reset(async () => ({
    data: null,
    error: { code: 'PGRST500', message: sensitive, details: sensitive }
  }));

  const originalError = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args.join(' '));
  try {
    const res = makeResponse();
    await handler(makeRequest({ token: ownerToken(), body: { employeeId: 'staff-1' } }), res);
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.code, 'EMPLOYEE_DEACTIVATION_UNAVAILABLE');
    assert.doesNotMatch(JSON.stringify(res.body), /SECRET_SQL_MESSAGE|token=abc|details=private/);
  } finally {
    console.error = originalError;
  }

  const output = logs.join('\n');
  assert.match(output, /PGRST500/);
  assert.doesNotMatch(output, /SECRET_SQL_MESSAGE|token=abc|details=private/);
});

test('devuelve 200 en baja exitosa, sanitiza la respuesta y nunca incluye pin_hash', async () => {
  reset(async () => ({
    data: {
      success: true,
      deactivated: true,
      alreadyDeactivated: false,
      employeeId: 'staff-1',
      scope: 'TENANT_ALL_BRANCHES',
      affectedBranchIds: ['branch-a'],
      pin_hash: '$2b$12$shouldNeverLeak',
      internalSecret: 'never-expose'
    },
    error: null
  }));
  const res = makeResponse();
  await handler(makeRequest({ token: ownerToken(), body: { employeeId: 'staff-1', reason: 'Renuncia voluntaria' } }), res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    success: true,
    deactivated: true,
    alreadyDeactivated: false,
    employeeId: 'staff-1',
    scope: 'TENANT_ALL_BRANCHES',
    affectedBranchIds: ['branch-a']
  });
  assert.equal('pin_hash' in res.body, false);
  assert.equal('internalSecret' in res.body, false);
});

test('soporta idempotencia cuando el colaborador ya estaba desactivado', async () => {
  let callCount = 0;
  reset(async (_name, args) => {
    callCount += 1;
    if (callCount === 1) {
      return {
        data: {
          success: true,
          deactivated: true,
          alreadyDeactivated: false,
          employeeId: args.p_employee_external_id,
          scope: 'TENANT_ALL_BRANCHES',
          affectedBranchIds: []
        },
        error: null
      };
    }
    return {
      data: {
        success: true,
        deactivated: false,
        alreadyDeactivated: true,
        employeeId: args.p_employee_external_id
      },
      error: null
    };
  });

  const firstRes = makeResponse();
  await handler(makeRequest({ token: ownerToken(), body: { employeeId: 'staff-idem', requestId: 'idem-req-1' } }), firstRes);
  assert.equal(firstRes.statusCode, 200);
  assert.equal(firstRes.body.deactivated, true);
  assert.equal(firstRes.body.alreadyDeactivated, false);

  const secondRes = makeResponse();
  await handler(makeRequest({ token: ownerToken(), body: { employeeId: 'staff-idem', requestId: 'idem-req-1' } }), secondRes);
  assert.equal(secondRes.statusCode, 200);
  assert.deepEqual(secondRes.body, {
    success: true,
    deactivated: false,
    alreadyDeactivated: true,
    employeeId: 'staff-idem',
    scope: 'TENANT_ALL_BRANCHES',
    affectedBranchIds: []
  });
  assert.equal('pin_hash' in secondRes.body, false);
});

test('vercel.json enruta /api/auth/employee-deactivate a /api/auth sin agregar función Vercel', async () => {
  const vercelConfig = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
  const authRewrite = vercelConfig.rewrites.find(route => route.source === '/api/auth/:action');
  assert.equal(authRewrite?.destination, '/api/auth?action=:action');
});

test('la propuesta SQL de pos_reactivate_employee conserva seguridad simétrica y marca explícitamente las dos decisiones pendientes', async () => {
  const sql = await readFile(new URL('../supabase/proposals/pos_reactivate_employee_proposal.sql', import.meta.url), 'utf8');

  assert.match(sql, /PROPUESTA PARA REVISIÓN — NO APLICADA/i);
  assert.match(sql, /POS_EMPLOYEE_REACTIVATE_PROPOSAL_PENDING_CONFIRMATION/);
  assert.match(sql, /DECISIÓN PENDIENTE #1/);
  assert.match(sql, /DECISIÓN PENDIENTE #2/);
  assert.match(sql, /PENDING_CONFIRMATION_OWNER_REACTIVATION_RULE/);
  assert.match(sql, /PENDING_CONFIRMATION_AUDIT_ACTION/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.pos_reactivate_employee\(/);
  assert.match(sql, /SECURITY DEFINER/);
  assert.match(sql, /SET search_path = pg_catalog, public/);
  assert.match(sql, /pg_catalog\.set_config\('saborai\.pos_employee_lifecycle', '1', true\)/);
  assert.match(sql, /pg_catalog\.set_config\('saborai\.pos_employee_lifecycle', '', true\)/);
  assert.match(sql, /ERRCODE = 'P0002', MESSAGE = 'EMPLOYEE_NOT_FOUND_IN_TENANT'/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.pos_reactivate_employee[\s\S]*TO service_role/);
  assert.doesNotMatch(sql, /CREATE TRIGGER pos_employee_lifecycle_write_guard/i);
  assert.doesNotMatch(sql, /CREATE OR REPLACE FUNCTION public\.pos_employee_lifecycle_write_guard/i);
  const executableSql = sql.replace(/--.*$/gm, '');
  assert.doesNotMatch(executableSql, /pin_hash/i);
});
