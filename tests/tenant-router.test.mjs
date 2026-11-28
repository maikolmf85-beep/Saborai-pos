import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');

test('tenant router conserva URLs públicas y enruta floorplan sin entrypoint adicional', () => {
  const config = JSON.parse(readFileSync(resolve(root, 'vercel.json'), 'utf8'));
  const rewrites = new Map(config.rewrites.map(rule => [rule.source, rule.destination]));
  assert.equal(rewrites.get('/api/tenant/onboarding'), '/api/tenant?action=onboarding');
  assert.equal(rewrites.get('/api/tenant/profile'), '/api/tenant?action=profile');
  assert.equal(rewrites.get('/api/tenant/floorplan'), '/api/tenant?action=floorplan');

  const router = readFileSync(resolve(root, 'api/tenant.ts'), 'utf8');
  for (const action of ['onboarding', 'profile', 'floorplan']) {
    assert.match(router, new RegExp(`value === '${action}'`));
    assert.match(router, new RegExp(`action === '${action}'`));
  }
  assert.equal(existsSync(resolve(root, 'api/tenant/onboarding.ts')), false);
  assert.equal(existsSync(resolve(root, 'api/tenant/profile.ts')), false);
});

test('los entrypoints de primer nivel de api no exceden el límite de 12 funciones', () => {
  const entrypoints = readdirSync(resolve(root, 'api')).filter(name => name.endsWith('.ts'));
  assert.ok(entrypoints.length <= 12, `Hay ${entrypoints.length} entrypoints: ${entrypoints.join(', ')}`);
});
