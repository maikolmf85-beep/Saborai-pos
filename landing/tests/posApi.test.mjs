import assert from 'node:assert/strict';
import test from 'node:test';
import { POS_API_ORIGIN, registerAccount, registerDemo } from '../src/services/posApi.ts';

function mockFetch(responseBody, status = 200) {
  const calls = [];
  const fetcher = async (input, init = {}) => {
    calls.push({ url: String(input), init });
    return new Response(JSON.stringify(responseBody), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  return { fetcher, calls };
}

test('el formulario de registro envía el payload esperado al endpoint absoluto POS usando solo un mock', async () => {
  const payload = {
    email: 'prueba@example.test',
    password: 'mock-password-only',
    name: 'Persona de prueba',
    phone: '+50600000000',
    restaurantName: 'Restaurante de prueba',
    plan: 'pro',
  };
  const mock = mockFetch({ success: true, userId: 'mock-user' }, 201);

  const result = await registerAccount(payload, mock.fetcher);

  assert.deepEqual(result, { success: true, userId: 'mock-user' });
  assert.equal(mock.calls.length, 1);
  assert.equal(mock.calls[0].url, `${POS_API_ORIGIN}/api/auth/register`);
  assert.equal(mock.calls[0].init.method, 'POST');
  assert.equal(mock.calls[0].init.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(mock.calls[0].init.body), payload);
});

test('el formulario demo envía solo el correo al endpoint absoluto POS usando solo un mock', async () => {
  const mock = mockFetch({ success: true, message: 'mock accepted' });

  const result = await registerDemo('demo@example.test', mock.fetcher);

  assert.deepEqual(result, { success: true, message: 'mock accepted' });
  assert.equal(mock.calls.length, 1);
  assert.equal(mock.calls[0].url, `${POS_API_ORIGIN}/api/demo/register`);
  assert.equal(mock.calls[0].init.method, 'POST');
  assert.deepEqual(JSON.parse(mock.calls[0].init.body), { email: 'demo@example.test' });
});

test('el Preview no envía datos al POS productivo aunque haya un fetch disponible', async () => {
  const originalWindow = globalThis.window;
  globalThis.window = { location: { hostname: 'saborai-landing-isolated-preview.vercel.app' } };
  const mock = mockFetch({ success: true });

  try {
    await assert.rejects(
      registerDemo('demo@example.test', mock.fetcher),
      /deshabilitados en Preview/,
    );
    assert.equal(mock.calls.length, 0);
  } finally {
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  }
});

test('un rechazo simulado del POS produce error y la capa de formulario no oculta el rechazo', async () => {
  const mock = mockFetch({ error: 'Registro rechazado por mock' }, 409);

  await assert.rejects(
    registerDemo('demo@example.test', mock.fetcher),
    /Registro rechazado por mock/,
  );
  assert.equal(mock.calls.length, 1);
});
