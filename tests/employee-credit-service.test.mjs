import test from 'node:test';
import assert from 'node:assert/strict';
import { employeeCreditService, getSelectableEmployees, mergeExecutiveOrderEmployees } from '../src/services/employeeCreditService.ts';

const memory = new Map();
globalThis.window = {};
globalThis.localStorage = {
  getItem(key) { return memory.has(key) ? memory.get(key) : null; },
  setItem(key, value) { memory.set(key, String(value)); },
  removeItem(key) { memory.delete(key); }
};

function resetStorage() {
  memory.clear();
  localStorage.setItem('saborai_token', 'test-token');
}

function response(body, ok = true) {
  return { ok, async json() { return body; } };
}

test('el selector devuelve colaboradores activos solo con id y nombre, sin puesto ni propietario', () => {
  const employees = getSelectableEmployees([
    { id: 'owner', name: 'Dueño', role: 'ADMIN', active: true },
    { id: 'ana', name: 'Ana Rojas', role: 'CAJERO', active: true },
    { id: 'cook', name: 'Cocinero', role: 'COCINERO', active: true },
    { id: 'misc', name: 'Misceláneo', role: 'MISCELANEO', active: true },
    { id: 'inactive', name: 'Colaborador inactivo', role: 'SALONERO', active: false },
    { id: 'ana', name: 'Ana duplicada', role: 'SALONERO', active: true }
  ], 'owner');

  assert.deepEqual(employees, [
    { id: 'ana', name: 'Ana Rojas', active: true },
    { id: 'cook', name: 'Cocinero', active: true },
    { id: 'misc', name: 'Misceláneo', active: true }
  ]);
  employees.forEach(employee => assert.equal('role' in employee, false));
});

test('la lista ejecutiva une personal POS y funcionarios independientes, con datos cloud prioritarios', () => {
  const employees = mergeExecutiveOrderEmployees(
    [
      { id: 'cook', name: 'Cocinero local', active: true },
      { id: 'waiter', name: 'Salonero', active: true }
    ],
    [
      { id: 'cook', name: 'Cocinero actualizado', active: false },
      { id: 'exec-1', name: 'Funcionario ejecutivo', active: true }
    ]
  );

  assert.deepEqual(employees, [
    { id: 'exec-1', name: 'Funcionario ejecutivo', active: true },
    { id: 'waiter', name: 'Salonero', active: true }
  ]);
});

test('el alta ejecutiva se guarda en el padrón de consumo y valida tenant y respuesta', async () => {
  resetStorage();
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url, options, body: JSON.parse(options.body) };
    return response({
      success: true,
      tenantId: 'tenant-a',
      employee: { id: 'exec_1', name: 'Cocinero de noche', active: true }
    });
  };

  const employee = await employeeCreditService.addEmployee('tenant-a', '  Cocinero de noche  ');
  assert.equal(request.url, '/api/employee-credit');
  assert.equal(request.options.method, 'POST');
  assert.equal(request.options.headers.Authorization, 'Bearer test-token');
  assert.deepEqual(request.body, { action: 'add-employee', tenantId: 'tenant-a', name: 'Cocinero de noche' });
  assert.deepEqual(employee, { id: 'exec_1', name: 'Cocinero de noche', active: true });
  assert.deepEqual(employeeCreditService.getLedger('tenant-a').employees, [employee]);
  assert.deepEqual(mergeExecutiveOrderEmployees([], employeeCreditService.getLedger('tenant-a').employees), [employee]);
});

test('los cargos locales se guardan por tenant, son pendientes y se deduplican por clave', () => {
  resetStorage();
  const params = {
    tenantId: 'tenant-a', employeeId: 'ana', employeeName: 'Ana Rojas', amount: 2500,
    orderNumber: 'EMP-1001', createdBy: 'owner', idempotencyKey: 'credit:sale:tenant-a:EMP-1001:payment'
  };
  const first = employeeCreditService.recordCharge(params);
  const retry = employeeCreditService.recordCharge(params);

  assert.equal(first.id, retry.id);
  assert.equal(first.pending, true);
  assert.equal(employeeCreditService.getBalance('tenant-a', 'ana'), 2500);
  assert.equal(employeeCreditService.getBalance('tenant-b', 'ana'), 0);
  assert.ok(memory.has('saborai:tenant:tenant-a:employee_credit_ledger'));
});

test('el refresco cloud respeta el saldo central y no duplica un cargo ya sincronizado', async () => {
  resetStorage();
  employeeCreditService.recordCharge({
    tenantId: 'tenant-a', employeeId: 'ana', employeeName: 'Ana Rojas', amount: 100,
    orderNumber: 'EMP-1001', idempotencyKey: 'credit:sale:tenant-a:EMP-1001:payment'
  });
  let requestedUrl = '';
  let requestedAuth = '';
  globalThis.fetch = async (url, options) => {
    requestedUrl = String(url);
    requestedAuth = options.headers.Authorization;
    return response({
      success: true,
      tenantId: 'tenant-a',
      employees: [{ id: 'ana', name: 'Ana Rojas', active: true }],
      accounts: [{ employeeId: 'ana', employeeName: 'Ana Rojas', status: 'ACTIVE', balance: 1000 }],
      transactions: [{
        id: 'cloud-tx-1', employeeId: 'ana', employeeName: 'Ana Rojas', type: 'CHARGE', amount: 100,
        balanceAfter: 1000, orderNumber: 'EMP-1001', reference: 'EMP-1001', idempotencyKey: 'credit:sale:tenant-a:EMP-1001:payment',
        createdAt: '2026-10-30T20:00:00.000Z'
      }]
    });
  };

  const ledger = await employeeCreditService.refreshLedger('tenant-a');
  assert.match(requestedUrl, /tenantId=tenant-a/);
  assert.equal(requestedAuth, 'Bearer test-token');
  assert.equal(ledger.accounts.find(account => account.employeeId === 'ana').balance, 1000);
  assert.equal(ledger.transactions.length, 1);
  assert.equal(ledger.transactions[0].pending, false);
  assert.equal(employeeCreditService.getBalance('tenant-a', 'ana'), 1000);
});

test('el refresco conserva cargos locales pendientes además del saldo cloud', async () => {
  resetStorage();
  employeeCreditService.recordCharge({
    tenantId: 'tenant-a', employeeId: 'ana', employeeName: 'Ana Rojas', amount: 50,
    orderNumber: 'EMP-1002', idempotencyKey: 'credit:sale:tenant-a:EMP-1002:payment'
  });
  globalThis.fetch = async () => response({
    success: true,
    tenantId: 'tenant-a',
    employees: [{ id: 'ana', name: 'Ana Rojas', active: true }],
    accounts: [{ employeeId: 'ana', employeeName: 'Ana Rojas', status: 'ACTIVE', balance: 1000 }],
    transactions: [{
      id: 'cloud-tx-1', employeeId: 'ana', employeeName: 'Ana Rojas', type: 'CHARGE', amount: 1000,
      balanceAfter: 1000, orderNumber: 'EMP-1001', reference: 'EMP-1001', idempotencyKey: 'cloud-key',
      createdAt: '2026-10-30T19:00:00.000Z'
    }]
  });

  const ledger = await employeeCreditService.refreshLedger('tenant-a');
  assert.equal(ledger.accounts.find(account => account.employeeId === 'ana').balance, 1050);
  assert.equal(ledger.transactions.filter(transaction => transaction.pending).length, 1);
});

test('los abonos se envían al servidor y actualizan la caché con el saldo confirmado', async () => {
  resetStorage();
  employeeCreditService.recordCharge({
    tenantId: 'tenant-a', employeeId: 'ana', employeeName: 'Ana Rojas', amount: 100,
    orderNumber: 'EMP-1001', idempotencyKey: 'credit:sale:tenant-a:EMP-1001:payment'
  });
  let payload;
  globalThis.fetch = async (_url, options) => {
    if (options.method === 'GET') return response({
      success: true,
      tenantId: 'tenant-a',
      employees: [{ id: 'ana', name: 'Ana Rojas', active: true }],
      accounts: [{ employeeId: 'ana', employeeName: 'Ana Rojas', status: 'ACTIVE', balance: 75 }],
      transactions: [
        { id: 'payment-1', employeeId: 'ana', employeeName: 'Ana Rojas', type: 'PAYMENT', amount: 25, balanceAfter: 75, reference: 'RECIBO-1', idempotencyKey: 'employee-credit-payment:payment:key-1', createdAt: '2026-10-30T20:30:00.000Z' },
        { id: 'charge-1', employeeId: 'ana', employeeName: 'Ana Rojas', type: 'CHARGE', amount: 100, balanceAfter: 100, orderNumber: 'EMP-1001', reference: 'EMP-1001', idempotencyKey: 'credit:sale:tenant-a:EMP-1001:payment', createdAt: '2026-10-30T20:00:00.000Z' }
      ]
    });
    payload = JSON.parse(options.body);
    return response({
      success: true,
      tenantId: 'tenant-a',
      transaction: {
        id: 'payment-1', employeeId: 'ana', employeeName: 'Ana Rojas', type: 'PAYMENT', amount: 25,
        balanceAfter: 75, reference: 'RECIBO-1', idempotencyKey: 'employee-credit-payment:payment:key-1',
        createdAt: '2026-10-30T20:30:00.000Z'
      }
    });
  };

  const transaction = await employeeCreditService.recordPayment({
    tenantId: 'tenant-a', employeeId: 'ana', amount: 25, reference: 'RECIBO-1', idempotencyKey: 'payment:key-1'
  });
  assert.equal(payload.tenantId, 'tenant-a');
  assert.equal(payload.employeeId, 'ana');
  assert.equal(payload.amount, 25);
  assert.equal(transaction.type, 'PAYMENT');
  assert.equal(employeeCreditService.getBalance('tenant-a', 'ana'), 75);
});

test('la consulta de consumo por período pagina el historial completo y conserva tenant, rango y autorización', async () => {
  resetStorage();
  const requested = [];
  const firstPage = Array.from({ length: 500 }, (_, index) => ({
    id: `tx-${index}`,
    employeeId: 'ana',
    employeeName: 'Ana Rojas',
    type: 'CHARGE',
    amount: 10,
    balanceAfter: 10,
    createdAt: '2026-10-30T20:00:00.000Z'
  }));
  const lastPage = [{
    id: 'tx-final',
    employeeId: 'ana',
    employeeName: 'Ana Rojas',
    type: 'VOID',
    amount: 10,
    balanceAfter: 4990,
    createdAt: '2026-10-30T21:00:00.000Z'
  }];
  globalThis.fetch = async (url, options) => {
    requested.push({ url: new URL(String(url), 'http://localhost'), options });
    const offset = Number(requested.at(-1).url.searchParams.get('offset'));
    const transactions = offset === 0 ? firstPage : lastPage;
    return response({
      success: true,
      tenantId: 'tenant-a',
      transactions,
      hasMoreTransactions: transactions.length === 500
    });
  };

  const transactions = await employeeCreditService.getTransactionsForRange(
    'tenant-a', '2026-10-30T06:00:00.000Z', '2026-10-31T06:00:00.000Z'
  );

  assert.equal(transactions.length, 501);
  assert.equal(transactions[0].id, 'tx-final');
  assert.deepEqual(requested.map(item => item.url.searchParams.get('offset')), ['0', '500']);
  for (const { url, options } of requested) {
    assert.equal(url.searchParams.get('tenantId'), 'tenant-a');
    assert.equal(url.searchParams.get('startAt'), '2026-10-30T06:00:00.000Z');
    assert.equal(url.searchParams.get('endAt'), '2026-10-31T06:00:00.000Z');
    assert.equal(options.headers.Authorization, 'Bearer test-token');
  }
});
