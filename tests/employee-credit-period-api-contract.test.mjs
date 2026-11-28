import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const endpoint = await readFile(new URL('../api/_utils/employeeCreditEndpoint.ts', import.meta.url), 'utf8');

test('el reporte usa el tenant autenticado y valida los límites antes de consultar', () => {
  assert.match(endpoint, /const auth = await requireAuth\(req, res\);/);
  assert.match(endpoint, /if \(!requireRole\(auth, res, READ_ROLES\)\) return;/);
  assert.match(endpoint, /queryTenant !== auth\.tenantId/);
  assert.match(endpoint, /\.eq\('tenant_id', auth\.tenantId\)[\s\S]*?\.gte\('created_at', periodRange\.from\)[\s\S]*?\.lt\('created_at', periodRange\.to\)/);
  assert.match(endpoint, /\.order\('created_at', \{ ascending: false \}\)[\s\S]*?\.order\('id', \{ ascending: true \}\)[\s\S]*?\.range\(offset, offset \+ PERIOD_REPORT_PAGE_SIZE - 1\)/);
});

test('el reporte exige ambas fechas, limita el rango y pagina con un máximo explícito', () => {
  assert.match(endpoint, /if \(!from \|\| !to\) throw new Error/);
  assert.match(endpoint, /rangeLength <= 0 \|\| rangeLength > 367 \* 24 \* 60 \* 60 \* 1000/);
  assert.match(endpoint, /const PERIOD_REPORT_PAGE_SIZE = 1000/);
  assert.match(endpoint, /const MAX_PERIOD_REPORT_TRANSACTIONS = 50000/);
  assert.match(endpoint, /currentReport\.transactionCount > MAX_PERIOD_REPORT_TRANSACTIONS/);
  assert.match(endpoint, /status\(413\)/);
});
