import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { isWholeOrderPayment } from '../src/services/paymentOrder.ts';
import { filterPendingItemsForTenant } from '../src/services/db.ts';

const source = relativePath => readFile(new URL(relativePath, import.meta.url), 'utf8');

test('un pago de la cuenta completa se marca para cerrar la orden', () => {
  const orderItems = [
    { id: 'line-a', quantity: 2 },
    { id: 'line-b', quantity: 1 }
  ];

  assert.equal(isWholeOrderPayment('ALL', orderItems, orderItems), true);
  assert.equal(isWholeOrderPayment(1, orderItems, orderItems), true);
});

test('el pago parcial de una subcuenta no cierra la orden que aún tiene productos', () => {
  const orderItems = [
    { id: 'line-a', quantity: 2 },
    { id: 'line-b', quantity: 1 }
  ];
  const paidItems = [{ id: 'line-a', quantity: 2 }];

  assert.equal(isWholeOrderPayment(1, orderItems, paidItems), false);
  assert.equal(isWholeOrderPayment(1, orderItems, []), false);
});

test('QuickPaymentModal exige validación online y propaga el estado de cierre del servidor', async () => {
  const quickPayment = await source('../src/components/QuickPaymentModal.tsx');

  assert.match(quickPayment, /isWholeOrderPayment\(subAccountId, rawItems, items\)/);
  assert.match(quickPayment, /closeOrder:\s*closesWholeOrder/);
  assert.match(quickPayment, /Pago requiere validación en línea/);
  assert.match(quickPayment, /paymentServerClosedOrder/);
  assert.match(quickPayment, /onPaymentComplete\(methodSummary, total, serverClosedOrder\)/);
});

test('BillingHacienda confirma el pago en servidor antes de cambiar la mesa local', async () => {
  const billing = await source('../src/components/BillingHacienda.tsx');
  const paymentIndex = billing.indexOf('await onRegisterPayment({');
  const tableSaveIndex = billing.indexOf('await onSaveTable(updatedTable)');

  assert.notEqual(paymentIndex, -1);
  assert.notEqual(tableSaveIndex, -1);
  assert.ok(paymentIndex < tableSaveIndex);
  assert.match(billing, /serverResult\.orderClosed/);
});

test('OrderTaking mantiene la mesa abierta si la respuesta server-side dice que queda saldo', async () => {
  const orderTaking = await source('../src/components/OrderTaking.tsx');
  assert.match(orderTaking, /serverOrderClosed: boolean/);
  assert.match(orderTaking, /if \(serverOrderClosed\)/);
});

test('App espera la sincronización del pago o su almacenamiento en cola', async () => {
  const app = await source('../src/App.tsx');

  assert.match(app, /const handleRegisterPayment = async \(sale: SaleCloudPayload\)/);
  assert.match(app, /await localDB\.syncAllPending\(tenant\.id\)/);
  assert.match(app, /await localDB\.enqueueOfflineAction\('PAYMENT', paymentPayload/);
});

test('la cola procesa primero la mesa, después el pago y al final sus efectos con timestamps iguales', () => {
  const sameTimestamp = '2026-12-08T04:00:00.000Z';
  const actions = ['EMIT_INVOICE', 'DEDUCT_INVENTORY', 'PAYMENT', 'UPDATE_TABLE'].map((action, index) => ({
    id: `sale-${index}`,
    action,
    payload: {},
    timestamp: sameTimestamp,
    tenantId: 'tenant-test',
    synced: false,
    status: 'PENDING',
    description: action
  }));

  assert.deepEqual(
    filterPendingItemsForTenant(actions, 'tenant-test').map(item => item.action),
    ['UPDATE_TABLE', 'PAYMENT', 'DEDUCT_INVENTORY', 'EMIT_INVOICE']
  );
});

test('la dependencia enlazada adelanta UPDATE_TABLE aunque PAYMENT tenga timestamp anterior', () => {
  const items = [
    {
      id: 'payment-op', action: 'PAYMENT', payload: { orderNumber: 'ORD-1001' },
      timestamp: '2026-12-08T04:00:00.000Z', tenantId: 'tenant-test', synced: false,
      status: 'PENDING', dependsOnOperationId: 'order-op', description: 'Pago'
    },
    {
      id: 'order-op', action: 'UPDATE_TABLE', payload: { activeOrder: { orderNumber: 'ORD-1001' } },
      timestamp: '2026-12-08T04:00:01.000Z', tenantId: 'tenant-test', synced: false,
      status: 'PENDING', description: 'Comanda'
    }
  ];

  assert.deepEqual(
    filterPendingItemsForTenant(items, 'tenant-test').map(item => item.id),
    ['order-op', 'payment-op']
  );
});

test('la lista de cuenta usa filas compactas, conserva scroll y deja disponibles sus controles', async () => {
  const orderTaking = await source('../src/components/OrderTaking.tsx');

  assert.match(orderTaking, /flex-1 min-h-0 divide-y divide-stone-100 overflow-y-auto pr-1 mt-1\.5/);
  assert.doesNotMatch(orderTaking, /max-h-\[380px\]/);
  assert.match(orderTaking, /selectedOrderItems\.map\(\(item\) =>/);
  assert.match(orderTaking, /aria-expanded=\{isExpanded\}/);
  assert.match(orderTaking, /isExpanded && itemDetails/);
  assert.match(orderTaking, /whitespace-pre-wrap break-words/);
  assert.match(orderTaking, /handleUpdateQuantity\(item\.id, -1\)/);
  assert.match(orderTaking, /handleUpdateQuantity\(item\.id, 1\)/);
  assert.match(orderTaking, /handleOpenNotes\(item\)/);
  assert.match(orderTaking, /setTransferringItem\(item\)/);
  assert.match(orderTaking, /handleToggleQuickModifier\(item\.id, mod\)/);
  assert.match(orderTaking, /item\.price \* item\.quantity/);
  assert.match(orderTaking, /Math\.round\(iva13\)/);
  assert.match(orderTaking, /Math\.round\(servicio10\)/);
  assert.match(orderTaking, /Math\.round\(totalWithTaxes\)/);
  assert.match(orderTaking, /Total de esta Cuenta/);
  assert.match(orderTaking, /Enviar Comanda/);
  assert.match(orderTaking, /Cobrar Mesa/);
  assert.match(orderTaking, /Cobrar Cuenta/);
  assert.match(orderTaking, /Factura Electrónica/);
});
