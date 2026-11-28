import test from 'node:test';
import assert from 'node:assert/strict';
import { employeeCreditService } from '../src/services/employeeCreditService.ts';
import { getCostaRicaDateInputValue, getEmployeeCreditPeriodRange } from '../src/services/employeeCreditPeriod.ts';

const memory = new Map();
globalThis.window = {};
globalThis.localStorage = {
  getItem(key) { return memory.has(key) ? memory.get(key) : null; },
  setItem(key, value) { memory.set(key, String(value)); },
  removeItem(key) { memory.delete(key); }
};

function response(data, ok = true) {
  return { ok, json: async () => data };
}

test('consulta el reporte por tenant, empleado y fechas; incluye el cargo local pendiente y lo deduplica al confirmarse', async t => {
  memory.clear();
  localStorage.setItem('saborai_token', 'synthetic-test-token');
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; memory.clear(); });
  const charge = employeeCreditService.recordCharge({
    tenantId: 'tenant-test',
    employeeId: 'employee-test',
    employeeName: 'Persona de prueba',
    amount: 50,
    orderNumber: 'TEST-ORDER-1',
    idempotencyKey: 'credit:test:one'
  });
  const range = getEmployeeCreditPeriodRange('year', getCostaRicaDateInputValue());
  let confirmed = false;
  globalThis.fetch = async (url, init) => {
    const parsed = new URL(String(url), 'https://local.test');
    assert.equal(parsed.pathname, '/api/employee-credit');
    assert.equal(parsed.searchParams.get('tenantId'), 'tenant-test');
    assert.equal(parsed.searchParams.get('employeeId'), 'employee-test');
    assert.equal(parsed.searchParams.get('from'), range.from);
    assert.equal(parsed.searchParams.get('to'), range.to);
    assert.equal(init.method, 'GET');
    assert.equal(init.headers.Authorization, 'Bearer synthetic-test-token');
    return response({
      tenantId: 'tenant-test',
      periodReport: {
        from: range.from,
        to: range.to,
        chargeTotal: confirmed ? 50 : 0,
        paymentTotal: 0,
        netTotal: confirmed ? 50 : 0,
        transactionCount: confirmed ? 1 : 0,
        employeeSummaries: confirmed ? [{ employeeId: 'employee-test', employeeName: 'Persona de prueba', chargeTotal: 50, paymentTotal: 0, netTotal: 50, transactionCount: 1 }] : [],
        transactions: confirmed ? [{
          id: 'cloud-1', employeeId: 'employee-test', employeeName: 'Persona de prueba', type: 'CHARGE', amount: 50,
          balanceAfter: 50, orderNumber: 'TEST-ORDER-1', reference: 'TEST-ORDER-1',
          idempotencyKey: charge.idempotencyKey, createdAt: charge.createdAt
        }] : [],
        hasMoreTransactions: false
      }
    });
  };

  const pendingReport = await employeeCreditService.getPeriodReport('tenant-test', range, 'employee-test');
  assert.equal(pendingReport.chargeTotal, 50);
  assert.equal(pendingReport.transactionCount, 1);
  assert.equal(pendingReport.transactions[0].pending, true);

  confirmed = true;
  const confirmedReport = await employeeCreditService.getPeriodReport('tenant-test', range, 'employee-test');
  assert.equal(confirmedReport.chargeTotal, 50);
  assert.equal(confirmedReport.transactionCount, 1);
  assert.equal(confirmedReport.transactions.length, 1);
  assert.equal(confirmedReport.transactions[0].pending, false);
});

test('rechaza respuestas de otro tenant aunque devuelvan un periodo válido', async t => {
  memory.clear();
  localStorage.setItem('saborai_token', 'synthetic-test-token');
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => response({
    tenantId: 'tenant-other',
    periodReport: { from: '2026-01-01T06:00:00.000Z', to: '2027-01-01T06:00:00.000Z', employeeSummaries: [], transactions: [] }
  });
  t.after(() => { globalThis.fetch = originalFetch; memory.clear(); });
  await assert.rejects(
    employeeCreditService.getPeriodReport('tenant-test', getEmployeeCreditPeriodRange('year', '2026-11-28')),
    /otro tenant/i
  );
});
