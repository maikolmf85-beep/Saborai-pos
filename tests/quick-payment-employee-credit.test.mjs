import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const quickPaymentModal = await readFile(new URL('../src/components/QuickPaymentModal.tsx', import.meta.url), 'utf8');
const syncEndpoint = await readFile(new URL('../api/offline/sync.ts', import.meta.url), 'utf8');

test('el pago rápido registra crédito por colaborador con la clave idempotente existente', () => {
  assert.match(quickPaymentModal, /employeeCreditService\.recordCharge\(/);
  assert.match(quickPaymentModal, /const paymentOperationId = `sale:\$\{tenant\.id\}:\$\{generatedClave\}:payment`;/);
  assert.match(quickPaymentModal, /idempotencyKey: `credit:\$\{paymentOperationId\}`/);
  assert.match(quickPaymentModal, /amount: total,[\s\S]*?orderNumber: table\.activeOrder\?\.orderNumber,[\s\S]*?invoiceClave: generatedClave,[\s\S]*?idempotencyKey: employeeCredit\.idempotencyKey/);
  assert.match(quickPaymentModal, /payments: paymentRows,[\s\S]*?employeeCredit,/);
  assert.match(quickPaymentModal, /if \(!isCreditoFuncionario\) \{[\s\S]*?cashShiftService\.recordSalePayment/);
});

test('el sincronizador existente convierte pagos CREDIT con metadata employeeCredit en cargos', () => {
  assert.match(syncEndpoint, /const employeeCredit = payload\?\.employeeCredit;/);
  assert.match(syncEndpoint, /const creditAmount = payments[\s\S]*?payment\?\.method === 'CREDIT'/);
  assert.match(syncEndpoint, /if \(creditAmount > 0\) await syncEmployeeCredit\(tenantId, userId, operationId, orderResult\.data\.id, orderNumber, payload, creditAmount\);/);
  assert.match(syncEndpoint, /type: 'CHARGE'/);
});
