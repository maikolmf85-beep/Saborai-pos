import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const route = await readFile(new URL('../api/table-reservations.ts', import.meta.url), 'utf8');
const serviceSource = await readFile(new URL('../src/services/tableReservationService.ts', import.meta.url), 'utf8');

function installBrowser(fetchImpl) {
  const values = new Map([['saborai_token', 'test-token']]);
  globalThis.localStorage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key)
  };
  globalThis.window = globalThis;
  globalThis.fetch = fetchImpl;
  return values;
}
function response(body, ok = true, status = ok ? 200 : 503) {
  return { ok, status, json: async () => body };
}
function toApiRow(body, tenantId) {
  return {
    id: body.id, tenant_id: tenantId, table_id: body.tableId, table_name: body.tableName, zone: body.zone,
    customer_name: body.customerName, customer_phone: body.customerPhone, customer_email: body.customerEmail || null,
    reserved_at: body.reservedAt, duration_minutes: body.durationMinutes, party_size: body.partySize,
    status: body.status, notes: body.notes, arrived_at: body.arrivedAt || null, seated_at: body.seatedAt || null,
    created_at: new Date().toISOString(), updated_at: new Date().toISOString()
  };
}
const input = {
  tableId: 'table-1', tableName: 'Mesa 1', zone: 'Salón', customerName: 'Cliente',
  customerPhone: '8888-8888', reservedAt: '2026-12-30T18:00:00.000Z', durationMinutes: 60, partySize: 2
};

// Load after browser globals are available; the service itself has no network side effects on import.
const service = await import('../src/services/tableReservationService.ts');
const tenantKey = tenant => `saborai:tenant:${tenant}:`;
const outboxKey = tenant => `${tenantKey(tenant)}table_reservations_outbox`;
const cacheKey = tenant => `${tenantKey(tenant)}table_reservations`;

 test('la ruta exige bridge JWT, tenant resuelto en servidor y rechaza tenant ajeno', () => {
  assert.match(route, /requireAuth\(req, res\)/);
  assert.match(route, /auth\.tenantId/);
  assert.match(route, /tenantMismatch\(body, tenantId\)/);
  assert.match(route, /req\.query\.tenantId.*tenantId/);
  assert.match(route, /\.eq\('tenant_id', tenantId\)/);
  assert.match(route, /tenant_id: tenantId/);
  assert.doesNotMatch(route, /body\.tenantId\s*\}/);
});

test('POST conserva el ID del cliente y devuelve la fila existente en un reintento idempotente', () => {
  assert.match(route, /const requestedId = typeof body\.id === 'string'/);
  assert.match(route, /\.eq\('tenant_id', tenantId\)\.eq\('id', requestedId\)/);
  assert.match(route, /\.insert\(\{ \.\.\.fields, tenant_id: tenantId, \.\.\.\(requestedId/);
  assert.match(route, /return res\.status\(200\)\.json\(\{ success: true, tenantId, reservation: existing\.data \}\)/);
});

test('la ruta cubre lista, alta, actualización y eliminación con tenant y colisión', () => {
  for (const method of ['GET', 'POST', 'PUT', 'DELETE']) assert.match(route, new RegExp(`['"]${method}['"]`));
  assert.match(route, /assertNoCollision\(deps.supabase, tenantId, fields/);
  assert.match(route, /\.in\('status', \[\.\.\.ACTIVE_STATUSES\]\)/);
  assert.match(route, /status\(source\.status/);
  assert.match(route, /\.delete\(\)\.eq\('tenant_id', tenantId\)\.eq\('id', id\)/);
});

test('create offline seguido de update conserva un único POST con la última versión', async () => {
  const tenant = 'tenant-compose';
  const calls = [];
  const values = installBrowser(async (url, options) => { calls.push({ url, options }); throw new Error('offline'); });
  const created = await service.createTableReservation(tenant, input);
  const updated = await service.updateTableReservation(tenant, { ...created, customerName: 'Actualizado' });
  const pending = JSON.parse(values.get(outboxKey(tenant)));
  assert.equal(pending.length, 1);
  assert.equal(pending[0].kind, 'create');
  assert.equal(pending[0].record.customerName, 'Actualizado');
  assert.equal(calls.length, 2);
  assert.equal(JSON.parse(calls[1].options.body).id, created.id);
  assert.equal(JSON.parse(calls[1].options.body).customerName, 'Actualizado');
  assert.equal(JSON.parse(values.get(cacheKey(tenant)))[0].customerName, 'Actualizado');
  assert.equal(updated.customerName, 'Actualizado');
});

test('create con respuesta perdida y update usa PUT al recuperar un POST con versión previa', async () => {
  const tenant = 'tenant-create-update-lost-response';
  const methods = [];
  let remoteRow = null;
  const values = installBrowser(async (_url, options) => {
    methods.push(options.method);
    const body = JSON.parse(options.body);
    if (options.method === 'POST' && methods.length === 1) {
      remoteRow = toApiRow(body, tenant);
      return response(null, false, 503);
    }
    if (options.method === 'POST') return response({ code: 'IDEMPOTENCY_CONFLICT' }, false, 409);
    remoteRow = toApiRow(body, tenant);
    return response({ reservation: remoteRow });
  });
  const created = await service.createTableReservation(tenant, input);
  const updated = await service.updateTableReservation(tenant, { ...created, customerName: 'Actualizado' });
  assert.deepEqual(methods, ['POST', 'POST', 'PUT']);
  assert.equal(remoteRow.customer_name, 'Actualizado');
  assert.equal(updated.customerName, 'Actualizado');
  assert.deepEqual(JSON.parse(values.get(outboxKey(tenant))), []);
});

test('create con respuesta perdida seguido de delete confirma POST y borra remoto sin dejar huérfanos', async () => {
  const tenant = 'tenant-create-delete';
  const methods = [];
  let remoteRow = null;
  const values = installBrowser(async (_url, options) => {
    methods.push(options.method);
    if (options.method === 'POST') {
      const body = JSON.parse(options.body);
      remoteRow = {
        id: body.id, tenant_id: tenant, table_id: body.tableId, table_name: body.tableName, zone: body.zone,
        customer_name: body.customerName, customer_phone: body.customerPhone, customer_email: null,
        reserved_at: body.reservedAt, duration_minutes: body.durationMinutes, party_size: body.partySize,
        status: body.status, notes: body.notes, arrived_at: null, seated_at: null,
        created_at: new Date().toISOString(), updated_at: new Date().toISOString()
      };
      return methods.length === 1 ? response(null, false, 503) : response({ reservation: remoteRow });
    }
    remoteRow = null;
    return response({ success: true });
  });
  const created = await service.createTableReservation(tenant, input);
  await service.deleteTableReservation(tenant, created.id);
  assert.deepEqual(methods, ['POST', 'POST', 'DELETE']);
  assert.equal(remoteRow, null);
  assert.deepEqual(JSON.parse(values.get(outboxKey(tenant))), []);
  assert.deepEqual(JSON.parse(values.get(cacheKey(tenant))), []);
});

test('dos sincronizaciones concurrentes del mismo tenant no duplican el POST', async () => {
  const tenant = 'tenant-concurrent';
  let calls = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const values = installBrowser(async (url, options) => {
    calls += 1;
    await gate;
    const body = JSON.parse(options.body);
    return response({ reservation: {
      id: body.id, tenant_id: tenant, table_id: body.tableId, table_name: body.tableName, zone: body.zone,
      customer_name: body.customerName, customer_phone: body.customerPhone, customer_email: null,
      reserved_at: body.reservedAt, duration_minutes: body.durationMinutes, party_size: body.partySize,
      status: body.status, notes: body.notes, arrived_at: null, seated_at: null,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString()
    }});
  });
  // Seed the existing production-compatible outbox format without invoking a remote request.
  const reservation = { ...input, id: '11111111-1111-4111-8111-111111111111', tenantId: tenant, status: 'CONFIRMED', notes: '', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), arrivedAt: null, seatedAt: null };
  values.set(outboxKey(tenant), JSON.stringify([{ id: reservation.id, kind: 'create', record: reservation }]));
  const first = service.syncPendingTableReservations(tenant);
  const second = service.syncPendingTableReservations(tenant);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
  release();
  await Promise.all([first, second]);
  assert.deepEqual(JSON.parse(values.get(outboxKey(tenant))), []);
});

test('polling notifica cada 30 s y el consumidor realiza una sola carga; permite cancelar', async () => {
  let gets = 0;
  installBrowser(async (_url, options) => {
    assert.equal(options.method, 'GET');
    gets += 1;
    return response({ reservations: [] });
  });
  const originalSet = window.setInterval;
  const originalClear = window.clearInterval;
  let tick; let delay; let cleared;
  window.setInterval = (callback, ms) => { tick = callback; delay = ms; return 42; };
  window.clearInterval = id => { cleared = id; };
  try {
    let completed;
    const unsubscribe = service.subscribeToTableReservations('TEST_tenant', () => {
      completed = service.loadTableReservations('TEST_tenant');
    });
    assert.equal(delay, 30000);
    tick();
    await completed;
    assert.equal(gets, 1);
    unsubscribe();
    assert.equal(cleared, 42);
  } finally {
    window.setInterval = originalSet;
    window.clearInterval = originalClear;
  }
});

test('el cliente usa el bridge, aislamiento por tenant y conserva outbox ante una respuesta no confirmada', async () => {
  const tenant = 'tenant-offline';
  const values = installBrowser(async () => response(null, false, 503));
  const created = await service.createTableReservation(tenant, input);
  assert.equal(created.tenantId, tenant);
  assert.equal(JSON.parse(values.get(outboxKey(tenant)))[0].kind, 'create');
  assert.match(serviceSource, /localStorage\.getItem\('saborai_token'\)/);
  assert.match(serviceSource, /Authorization: `Bearer \$\{authToken\}`/);
  assert.doesNotMatch(serviceSource, /supabaseClient|@supabase\/supabase-js/);
});

process.env.SUPABASE_URL = 'https://example.invalid';
process.env.SUPABASE_SERVICE_KEY = 'test-only-not-a-credential';
const { createTableReservationsHandler } = await import('../api/table-reservations.ts');

function httpRequest(method, body = {}, query = {}) { return { method, body, query, headers: {} }; }
function httpResponse() {
  return { statusCode: 200, payload: undefined, setHeader() {}, status(code) { this.statusCode = code; return this; }, json(value) { this.payload = value; return this; }, end() {} };
}
function handlerWith({ auth = { userId: 'u1', email: 'test@example.invalid', tenantId: 'tenant-a', role: 'ADMIN' }, role = true, result = { data: [], error: null }, fromImpl } = {}) {
  const supabase = { from: fromImpl || (() => chain(result)) };
  return createTableReservationsHandler({
    supabase,
    setCorsHeaders() {},
    handleOptions() { return false; },
    async requireAuth(_req, res) { if (!auth) { res.status(401).json({ error: 'No autorizado.' }); return null; } return auth; },
    requireRole(_auth, res) { if (!role) { res.status(403).json({ error: 'No tienes permisos.' }); return false; } return true; }
  });
}
function chain(finalResult) {
  const builder = { select() { return builder; }, eq() { return builder; }, in() { return builder; }, order() { return builder; }, limit() { return Promise.resolve(finalResult); }, maybeSingle() { return Promise.resolve(finalResult); }, insert() { return builder; }, update() { return builder; }, delete() { return builder; }, single() { return Promise.resolve(finalResult); } };
  return builder;
}

// Estas pruebas importan e invocan createTableReservationsHandler; no hacen red ni SQL.
test('handler real responde 401 sin autenticación y 403 por rol o tenant cruzado', async () => {
  let res = httpResponse();
  await handlerWith({ auth: null })(httpRequest('GET'), res);
  assert.equal(res.statusCode, 401);
  res = httpResponse();
  await handlerWith({ role: false })(httpRequest('GET'), res);
  assert.equal(res.statusCode, 403);
  res = httpResponse();
  await handlerWith()(httpRequest('POST', { ...input, tenantId: 'tenant-b' }), res);
  assert.equal(res.statusCode, 403);
});

test('handler real responde 400, 404 y 503 con Supabase falso', async () => {
  let res = httpResponse();
  await handlerWith()(httpRequest('POST', { ...input, durationMinutes: 1 }), res);
  assert.equal(res.statusCode, 400);
  res = httpResponse();
  await handlerWith({ result: { data: null, error: null } })(httpRequest('PUT', { id: '11111111-1111-4111-8111-111111111111' }), res);
  assert.equal(res.statusCode, 404);
  res = httpResponse();
  await handlerWith({ result: { data: null, error: null } })(httpRequest('DELETE', {}, { id: '11111111-1111-4111-8111-111111111111' }), res);
  assert.equal(res.statusCode, 200, 'un DELETE repetido o de un registro ya ausente no debe atascar el outbox');
  res = httpResponse();
  await handlerWith({ result: { data: null, error: new Error('db') } })(httpRequest('GET'), res);
  assert.equal(res.statusCode, 503);
});

test('handler real rechaza IDs que no son UUID en PUT/DELETE sin consultar Supabase', async () => {
  let queries = 0;
  const handler = handlerWith({ fromImpl() { queries += 1; return chain({ data: null, error: null }); } });
  for (const method of ['PUT', 'DELETE']) {
    const res = httpResponse();
    await handler(httpRequest(method, { id: 'not-a-uuid' }), res);
    assert.equal(res.statusCode, 400);
  }
  assert.equal(queries, 0);
});

test('handler real marca el ID ya existente con otra versión para reconciliarlo mediante PUT', async () => {
  const id = '77777777-7777-4777-8777-777777777777';
  const existing = toApiRow({ ...input, id, customerName: 'Versión existente' }, 'tenant-a');
  const fromImpl = () => {
    const b = chain({ data: existing, error: null });
    b.maybeSingle = () => Promise.resolve({ data: existing, error: null });
    return b;
  };
  const res = httpResponse();
  await handlerWith({ fromImpl })(httpRequest('POST', { ...input, id }), res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.payload.code, 'IDEMPOTENCY_CONFLICT');
});

test('handler real convierte colisión SQLSTATE 23P01 en 409', async () => {
  const existing = { id: '11111111-1111-4111-8111-111111111111', tenant_id: 'tenant-a', table_id: 'table-1', table_name: 'Mesa 1', zone: 'Salón', customer_name: 'A', customer_phone: '1', customer_email: null, reserved_at: input.reservedAt, duration_minutes: 60, party_size: 2, status: 'CONFIRMED', notes: '', arrived_at: null, seated_at: null, created_at: input.reservedAt, updated_at: input.reservedAt };
  let insertCalls = 0;
  const fromImpl = () => {
    const b = chain({ data: [], error: null });
    b.maybeSingle = () => Promise.resolve({ data: null, error: null });
    b.insert = () => { insertCalls += 1; const inserted = chain({ data: null, error: { code: '23P01' } }); return inserted; };
    return b;
  };
  const res = httpResponse();
  await handlerWith({ fromImpl })(httpRequest('POST', { ...input, id: existing.id }), res);
  assert.equal(res.statusCode, 409);
  assert.equal(insertCalls, 1);
});

test('dos POST simultáneos con el mismo ID recuperan la fila tras el conflicto de clave primaria', async () => {
  const id = '22222222-2222-4222-8222-222222222222';
  let reads = 0; let inserts = 0; let stored;
  let releaseReads;
  const readsReady = new Promise(resolve => { releaseReads = resolve; });
  const fromImpl = () => {
    const b = chain({ data: [], error: null });
    b.maybeSingle = () => {
      if (stored) return Promise.resolve({ data: stored, error: null });
      reads += 1;
      if (reads === 2) releaseReads();
      return readsReady.then(() => ({ data: null, error: null }));
    };
    b.insert = payload => {
      inserts += 1;
      if (stored) return chain({ data: null, error: { code: '23505' } });
      stored = { ...payload, id, created_at: input.reservedAt, updated_at: input.reservedAt };
      return chain({ data: stored, error: null });
    };
    return b;
  };
  const handler = handlerWith({ fromImpl });
  const a = httpResponse(); const b = httpResponse();
  await Promise.all([handler(httpRequest('POST', { ...input, id }), a), handler(httpRequest('POST', { ...input, id }), b)]);
  assert.equal(inserts, 2, 'ambas peticiones alcanzan insert tras leer que el ID no existe');
  assert.deepEqual([a.statusCode, b.statusCode].sort(), [200, 201]);
});

test('dos POST simultáneos para la misma mesa traducen exclusión atómica a 409', async () => {
  let inserts = 0;
  const fromImpl = () => {
    const b = chain({ data: [], error: null });
    b.maybeSingle = () => Promise.resolve({ data: null, error: null });
    b.insert = payload => {
      inserts += 1;
      if (inserts > 1) return chain({ data: null, error: { code: '23P01' } });
      const row = { ...payload, created_at: input.reservedAt, updated_at: input.reservedAt };
      return chain({ data: row, error: null });
    };
    return b;
  };
  const handler = handlerWith({ fromImpl });
  const a = httpResponse(); const b = httpResponse();
  await Promise.all([
    handler(httpRequest('POST', { ...input, id: '33333333-3333-4333-8333-333333333333' }), a),
    handler(httpRequest('POST', { ...input, id: '44444444-4444-4444-8444-444444444444' }), b)
  ]);
  assert.equal(inserts, 2);
  assert.deepEqual([a.statusCode, b.statusCode].sort(), [201, 409]);
});

test('el servicio conserva overlay y outbox ante 401, 403 y 409 sin revertir payload', async () => {
  for (const [status, tenant] of [[401, 'tenant-401'], [403, 'tenant-403'], [409, 'tenant-409']]) {
    const values = installBrowser(async () => response({ error: `status-${status}` }, false, status));
    let created;
    await assert.rejects(() => service.createTableReservation(tenant, { ...input, customerName: `Cliente ${status}` }), error => { assert.equal(error.status, status); return true; });
    created = JSON.parse(values.get(cacheKey(tenant)))[0];
    const pending = JSON.parse(values.get(outboxKey(tenant)));
    const cached = JSON.parse(values.get(cacheKey(tenant)));
    assert.equal(pending.length, 1);
    assert.equal(pending[0].record.id, created.id);
    assert.equal(cached.length, 1);
    assert.equal(cached[0].id, created.id);
    assert.equal(cached[0].customerName, `Cliente ${status}`);
    assert.equal(service.classifyReservationSyncFailure(status), status === 409 ? 'collision' : status === 401 ? 'unauthorized' : 'forbidden');
  }
});

test('update 403 conserva el nuevo valor y delete 409 conserva la intención en outbox', async () => {
  const base = {
    ...input, id: '55555555-5555-4555-8555-555555555555', tenantId: 'tenant-update-403',
    status: 'CONFIRMED', notes: '', arrivedAt: null, seatedAt: null,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
  };
  let values = installBrowser(async () => response({ error: 'prohibido' }, false, 403));
  values.set(cacheKey(base.tenantId), JSON.stringify([base]));
  await assert.rejects(() => service.updateTableReservation(base.tenantId, { ...base, customerName: 'Edición retenida' }));
  assert.equal(JSON.parse(values.get(outboxKey(base.tenantId)))[0].kind, 'update');
  assert.equal(JSON.parse(values.get(cacheKey(base.tenantId)))[0].customerName, 'Edición retenida');

  const deleteTenant = 'tenant-delete-409';
  const deleteRecord = { ...base, tenantId: deleteTenant, id: '66666666-6666-4666-8666-666666666666' };
  values = installBrowser(async () => response({ error: 'conflicto' }, false, 409));
  values.set(cacheKey(deleteTenant), JSON.stringify([deleteRecord]));
  await assert.rejects(() => service.deleteTableReservation(deleteTenant, deleteRecord.id));
  assert.deepEqual(JSON.parse(values.get(cacheKey(deleteTenant))), []);
  assert.deepEqual(JSON.parse(values.get(outboxKey(deleteTenant))), [{ id: deleteRecord.id, kind: 'delete' }]);
});
