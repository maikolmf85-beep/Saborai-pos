import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import {
  buildCorsHeaders,
  configuredOrigins,
  ISOLATED_LANDING_ORIGIN,
} from '../api/_utils/corsPolicy.ts';

const DEFAULT_ORIGINS = configuredOrigins({});

test('el origen exacto del preview está en la allowlist por defecto', () => {
  assert.ok(DEFAULT_ORIGINS.includes(ISOLATED_LANDING_ORIGIN));
  assert.ok(!DEFAULT_ORIGINS.includes('*'));
});

test('ALLOWED_ORIGINS definido reemplaza la lista default completa', () => {
  const configured = configuredOrigins({ ALLOWED_ORIGINS: 'https://pos.saborai.site,https://custom.example' });
  assert.deepEqual(configured, ['https://pos.saborai.site', 'https://custom.example']);
  assert.ok(!configured.includes(ISOLATED_LANDING_ORIGIN));
});

test('OPTIONS preflight local responde al Preview exacto y no refleja un origen ajeno', async (t) => {
  const server = createServer((request, response) => {
    for (const [name, value] of Object.entries(buildCorsHeaders(request.headers.origin, DEFAULT_ORIGINS))) {
      response.setHeader(name, value);
    }
    if (request.method === 'OPTIONS') {
      response.statusCode = 204;
      response.end();
      return;
    }
    response.statusCode = 405;
    response.end();
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const endpoint = `http://127.0.0.1:${address.port}/api/auth/register`;

  const allowed = await fetch(endpoint, {
    method: 'OPTIONS',
    headers: {
      Origin: ISOLATED_LANDING_ORIGIN,
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type',
    },
  });
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get('access-control-allow-origin'), ISOLATED_LANDING_ORIGIN);
  assert.match(allowed.headers.get('access-control-allow-methods') || '', /POST/);
  assert.match(allowed.headers.get('access-control-allow-headers') || '', /Content-Type/i);
  assert.equal(allowed.headers.get('vary'), 'Origin');

  const rejected = await fetch(endpoint, {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://not-the-landing.example',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type',
    },
  });
  assert.equal(rejected.status, 204);
  assert.notEqual(rejected.headers.get('access-control-allow-origin'), 'https://not-the-landing.example');
  assert.notEqual(rejected.headers.get('access-control-allow-origin'), '*');
});
