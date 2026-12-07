import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import {
  normalizeCreditAmount,
  normalizeEmployeeCreditRecordInput,
  recordEmployeeCreditTransaction
} from '../api/_utils/employeeCredit.ts';
import {
  mergeCreditEmployees,
  normalizeIndependentEmployeeName
} from '../api/_utils/employeeCreditEmployees.ts';

const validInput = {
  tenantId: 'tenant-1',
  employeeId: 'employee-1',
  type: 'CHARGE',
  amount: 1200.129,
  idempotencyKey: 'sale:tenant-1:EMP-1001:payment',
  orderId: 'order-uuid',
  reference: 'EMP-1001',
  createdBy: 'owner-1'
};

const vercelConfig = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
const syncHandler = await readFile(new URL('../api/offline/sync.ts', import.meta.url), 'utf8');
const creditEndpoint = await readFile(new URL('../api/_utils/employeeCreditEndpoint.ts', import.meta.url), 'utf8');

test('la ruta de crédito se consolida en sync y no agrega una función Vercel', () => {
  const rewrite = vercelConfig.rewrites.find(route => route.source === '/api/employee-credit');
  assert.equal(rewrite?.destination, '/api/offline/sync?action=employee-credit');
  assert.match(syncHandler, /req\.query\.action\s*===\s*'employee-credit'/);
  assert.equal(existsSync(new URL('../api/employee-credit.ts', import.meta.url)), false);
});

test('la consulta de historial valida período y página sin salir del tenant autenticado', () => {
  assert.match(creditEndpoint, /requireRole\(auth, res, READ_ROLES\)/);
  assert.match(creditEndpoint, /\.eq\('tenant_id', auth\.tenantId\)/);
  assert.match(creditEndpoint, /startTime >= endTime/);
  assert.match(creditEndpoint, /query\.gte\('created_at', startAt!\)\.lt\('created_at', endAt!\)/);
  assert.match(creditEndpoint, /query\.range\(offset, offset \+ TRANSACTION_PAGE_SIZE - 1\)/);
});

test('normaliza montos a céntimos y rechaza valores inválidos', () => {
  assert.equal(normalizeCreditAmount(1200.129), 1200.13);
  for (const amount of [0, -1, NaN, Infinity, '100']) {
    assert.throws(() => normalizeCreditAmount(amount), /monto/i);
  }
});

test('normaliza la operación a campos permitidos y límites conocidos', () => {
  assert.deepEqual(normalizeEmployeeCreditRecordInput(validInput), {
    ...validInput,
    amount: 1200.13,
    notes: null
  });
  assert.throws(() => normalizeEmployeeCreditRecordInput({ ...validInput, type: 'VOID' }), /tipo/i);
  assert.throws(() => normalizeEmployeeCreditRecordInput({ ...validInput, employeeId: 'x'.repeat(121) }), /colaborador/i);
  assert.throws(() => normalizeEmployeeCreditRecordInput({ ...validInput, idempotencyKey: '' }), /idempotencia/i);
});

test('llama la RPC transaccional con tenant, identidad y clave de idempotencia exactos', async () => {
  let rpcCall;
  const client = {
    async rpc(name, args) {
      rpcCall = { name, args };
      return {
        error: null,
        data: [{
          account_id: 'account-1',
          transaction_id: 'transaction-1',
          employee_id: 'employee-1',
          employee_name: 'Ana Rojas',
          transaction_type: 'CHARGE',
          amount: 1200.13,
          balance_after: 1200.13,
          reference: 'EMP-1001',
          idempotency_key: 'sale:tenant-1:EMP-1001:payment',
          created_at: '2026-10-30T20:00:00.000Z',
          already_applied: false
        }]
      };
    }
  };

  const result = await recordEmployeeCreditTransaction(client, validInput);
  assert.equal(rpcCall.name, 'apply_employee_credit_transaction');
  assert.equal(rpcCall.args.p_tenant_id, 'tenant-1');
  assert.equal(rpcCall.args.p_employee_id, 'employee-1');
  assert.equal(rpcCall.args.p_transaction_type, 'CHARGE');
  assert.equal(rpcCall.args.p_amount, 1200.13);
  assert.equal(rpcCall.args.p_idempotency_key, validInput.idempotencyKey);
  assert.equal(rpcCall.args.p_created_by, 'owner-1');
  assert.deepEqual(result, {
    accountId: 'account-1',
    transactionId: 'transaction-1',
    employeeId: 'employee-1',
    employeeName: 'Ana Rojas',
    type: 'CHARGE',
    amount: 1200.13,
    balanceAfter: 1200.13,
    reference: 'EMP-1001',
    idempotencyKey: validInput.idempotencyKey,
    createdAt: '2026-10-30T20:00:00.000Z',
    alreadyApplied: false
  });
});

test('convierte respuestas de la RPC con saldo y clave ya aplicada a resultado seguro', async () => {
  const result = await recordEmployeeCreditTransaction({
    async rpc() {
      return { error: null, data: [{
        account_id: 'account-1', transaction_id: 'transaction-1', employee_id: 'employee-1',
        employee_name: 'Ana Rojas', transaction_type: 'PAYMENT', amount: 10, balance_after: 5,
        reference: null, idempotency_key: 'idem-1', created_at: '2026-10-30T20:00:00Z', already_applied: true
      }] };
    }
  }, { ...validInput, type: 'PAYMENT', amount: 10, idempotencyKey: 'idem-1', orderId: null });
  assert.equal(result.type, 'PAYMENT');
  assert.equal(result.balanceAfter, 5);
  assert.equal(result.alreadyApplied, true);
});


test('normaliza nombres de funcionarios independientes y fusiona cuentas sin duplicar POS', () => {
  assert.equal(normalizeIndependentEmployeeName('  María Ejecutiva  '), 'María Ejecutiva');
  assert.throws(() => normalizeIndependentEmployeeName(' '.repeat(2)), /nombre/i);
  assert.throws(() => normalizeIndependentEmployeeName('x'.repeat(121)), /nombre/i);
  assert.deepEqual(mergeCreditEmployees(
    [{ external_id: 'pos-1', name: 'POS Ana', is_active: false }],
    [
      { employee_id: 'pos-1', employee_name: 'Cuenta Ana', status: 'ACTIVE' },
      { employee_id: 'exec-1', employee_name: 'Ejecutiva', status: 'SUSPENDED' }
    ]
  ), [
    { id: 'pos-1', name: 'POS Ana', active: false },
    { id: 'exec-1', name: 'Ejecutiva', active: false }
  ]);
});

test('el alta independiente exige ADMIN, usa tenant autenticado y no altera el flujo de pagos', () => {
  assert.match(creditEndpoint, /body\.action === 'add-employee'/);
  assert.match(creditEndpoint, /requireRole\(auth, res, \['ADMIN'\]\)/);
  assert.match(creditEndpoint, /employee_id: employeeId/);
  assert.match(creditEndpoint, /tenant_id: auth\.tenantId/);
  assert.match(creditEndpoint, /status: 'ACTIVE'/);
  assert.match(creditEndpoint, /balance: 0/);
  assert.match(creditEndpoint, /randomUUID\(\)/);
  assert.match(creditEndpoint, /if \(!requireRole\(auth, res, ROLE_PERMISSIONS\.offlineSync\.PAYMENT\)\) return;/);
  assert.doesNotMatch(creditEndpoint, /role\s*:/);
  assert.doesNotMatch(creditEndpoint, /pin\s*:/i);
});
