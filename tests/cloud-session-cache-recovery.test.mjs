import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { clearCachedAuthIdentity } from '../src/services/authSessionCache.ts';

class MemoryStorage {
  values = new Map();
  getItem(key) { return this.values.has(key) ? this.values.get(key) : null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
}

test('limpia identidad cacheada sin borrar tenant ni datos operativos locales', () => {
  const storage = new MemoryStorage();
  for (const [key, value] of Object.entries({
    saborai_user: '{"id":"cached-user"}',
    saborai_token: 'stale-token',
    saborai_account_user_id: 'account-1',
    saborai_employee_id: 'employee-1',
    saborai_tenant: '{"id":"tenant-1"}',
    'saborai:tenant:tenant-1:tables': '[{"id":"table-1"}]'
  })) storage.setItem(key, value);

  clearCachedAuthIdentity(storage);

  for (const key of ['saborai_user', 'saborai_token', 'saborai_account_user_id', 'saborai_employee_id']) {
    assert.equal(storage.getItem(key), null, `${key} debe limpiarse`);
  }
  assert.equal(storage.getItem('saborai_tenant'), '{"id":"tenant-1"}');
  assert.equal(storage.getItem('saborai:tenant:tenant-1:tables'), '[{"id":"table-1"}]');
});

test('el arranque elimina el usuario cacheado si falta un JWT cloud y si /auth/me lo rechaza', async () => {
  const app = await readFile(new URL('../src/App.tsx', import.meta.url), 'utf8');

  assert.match(
    app,
    /if \(!token\) \{\s*if \(isCloudTenantUuid\(tenant\.id\)\) \{\s*clearCachedAuthIdentity\(localStorage\);\s*setCurrentUser\(null\);/
  );
  assert.match(
    app,
    /\/\/ Token invalid or expired\s*if \(isCloudTenantUuid\(tenant\.id\)\) \{\s*clearCachedAuthIdentity\(localStorage\);\s*setCurrentUser\(null\);/
  );
  assert.match(
    app,
    /if \(isCloudTenantUuid\(tenant\.id\)\) \{\s*clearCachedAuthIdentity\(localStorage\);\s*setCurrentUser\(null\);\s*\} else \{\s*localStorage\.removeItem\('saborai_token'\);/
  );
});
