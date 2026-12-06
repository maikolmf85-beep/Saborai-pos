import test from 'node:test';
import assert from 'node:assert/strict';
import {
  acknowledgePendingOrderPrintBatch,
  createEmptyOrderPrintProgress,
  initializeDestinationProgress,
  InFlightPrintDeduplicator,
  migrateLegacyOrderPrintDestination,
  orderPrintDestinationKey,
  orderPrintPrinterIdentity,
  planIncrementalOrderPrintBatch,
  runBeforeOrderExit,
  withPendingOrderPrintBatch
} from '../src/services/orderPrintProgress.ts';

const orderKey = 'table-7:ORD-1042';
const destinationKey = orderPrintDestinationKey(orderKey, 'cocina', 'printer-kitchen-1');
const firstLine = { id: 'line-1', name: 'Hamburguesa', quantity: 2, category: 'Cocina' };
const printerLine = { id: 'line-2', name: 'Café', quantity: 1, category: 'Bar' };

function initializedProgress(lines = []) {
  return initializeDestinationProgress(createEmptyOrderPrintProgress(), destinationKey, lines);
}

test('el primer envío propone todas las líneas nuevas de la estación', () => {
  const progress = initializedProgress();
  const batch = planIncrementalOrderPrintBatch(orderKey, 'cocina', 'printer-kitchen-1', [firstLine], progress.destinations[destinationKey]);

  assert.deepEqual(batch.items.map(item => [item.id, item.quantity]), [['line-1', 2]]);
  assert.match(batch.printJobId, /^order_/);
});

test('impresoras de terminales distintos comparten identidad y printJobId cuando apuntan al mismo endpoint', () => {
  const firstPrinter = { id: 'prn_terminal_a', connectionType: 'network', ipAddress: 'PRINTER.local.', port: 9100 };
  const secondPrinter = { id: 'prn_terminal_b', connectionType: 'network', ipAddress: 'printer.local', port: 9100 };
  const firstIdentity = orderPrintPrinterIdentity(firstPrinter);
  const secondIdentity = orderPrintPrinterIdentity(secondPrinter);
  const firstState = initializeDestinationProgress(createEmptyOrderPrintProgress(), orderPrintDestinationKey(orderKey, 'cocina', firstIdentity), []);
  const secondState = initializeDestinationProgress(createEmptyOrderPrintProgress(), orderPrintDestinationKey(orderKey, 'cocina', secondIdentity), []);
  const firstBatch = planIncrementalOrderPrintBatch(orderKey, 'cocina', firstIdentity, [firstLine], firstState.destinations[orderPrintDestinationKey(orderKey, 'cocina', firstIdentity)]);
  const secondBatch = planIncrementalOrderPrintBatch(orderKey, 'cocina', secondIdentity, [firstLine], secondState.destinations[orderPrintDestinationKey(orderKey, 'cocina', secondIdentity)]);

  assert.equal(firstIdentity, 'network:printer.local:9100');
  assert.equal(secondIdentity, firstIdentity);
  assert.equal(firstBatch.printJobId, secondBatch.printJobId);
  assert.notEqual(orderPrintPrinterIdentity({ ...secondPrinter, port: 9101 }), firstIdentity);
});

test('la migración del checkpoint local conserva el lote pendiente y su clave relay antigua', () => {
  const oldKey = orderPrintDestinationKey(orderKey, 'cocina', 'prn_terminal_a');
  const newKey = orderPrintDestinationKey(orderKey, 'cocina', 'network:127.0.0.1:9100');
  const pendingBatch = {
    printJobId: 'legacy-job-1',
    snapshots: [{ lineKey: 'line-1', fingerprint: 'burger', quantity: 2 }],
    receipt: { items: [{ id: 'line-1', name: 'Hamburguesa', quantity: 2 }] }
  };
  const progress = {
    version: 1,
    destinations: {
      [oldKey]: {
        baselineEstablished: true,
        acknowledged: {},
        assumedLegacy: {},
        pendingBatch
      }
    }
  };

  const migrated = migrateLegacyOrderPrintDestination(progress, newKey, oldKey, 'prn_terminal_a');
  assert.equal(migrated.destinations[newKey].pendingBatch.printJobId, 'legacy-job-1');
  assert.equal(migrated.destinations[newKey].pendingBatch.idempotencyKey, 'legacy-job-1:prn_terminal_a');
  assert.equal(migrated.destinations[oldKey].pendingBatch.printJobId, 'legacy-job-1');
});

test('al agregar productos o aumentar cantidades solo imprime el delta no confirmado', () => {
  const base = initializedProgress();
  const firstBatch = planIncrementalOrderPrintBatch(orderKey, 'cocina', 'printer-kitchen-1', [firstLine], base.destinations[destinationKey]);
  const pending = { ...firstBatch, receipt: { title: 'Cocina', items: firstBatch.items } };
  const afterFirstSuccess = acknowledgePendingOrderPrintBatch(
    withPendingOrderPrintBatch(base, destinationKey, pending),
    destinationKey,
    pending
  );
  const updatedLines = [
    { ...firstLine, quantity: 3 },
    { id: 'line-3', name: 'Papas', quantity: 2, category: 'Cocina' }
  ];
  const nextBatch = planIncrementalOrderPrintBatch(orderKey, 'cocina', 'printer-kitchen-1', updatedLines, afterFirstSuccess.destinations[destinationKey]);

  assert.deepEqual(nextBatch.items.map(item => [item.id, item.quantity]), [['line-1', 1], ['line-3', 2]]);
  assert.notEqual(nextBatch.printJobId, firstBatch.printJobId);
});

test('cambiar notas de una línea existente no reimprime su cantidad ya aceptada', () => {
  const base = initializedProgress();
  const firstBatch = planIncrementalOrderPrintBatch(orderKey, 'cocina', 'printer-kitchen-1', [firstLine], base.destinations[destinationKey]);
  const pending = { ...firstBatch, receipt: { title: 'Cocina', items: firstBatch.items } };
  const afterFirstSuccess = acknowledgePendingOrderPrintBatch(
    withPendingOrderPrintBatch(base, destinationKey, pending),
    destinationKey,
    pending
  );

  const edited = planIncrementalOrderPrintBatch(orderKey, 'cocina', 'printer-kitchen-1', [
    { ...firstLine, notes: 'sin cebolla' }
  ], afterFirstSuccess.destinations[destinationKey]);
  const increased = planIncrementalOrderPrintBatch(orderKey, 'cocina', 'printer-kitchen-1', [
    { ...firstLine, quantity: 3, notes: 'sin cebolla' }
  ], afterFirstSuccess.destinations[destinationKey]);

  assert.equal(edited, null);
  assert.deepEqual(increased.items.map(item => [item.id, item.quantity]), [['line-1', 1]]);
});

test('no produce otro trabajo cuando las cantidades ya fueron aceptadas', () => {
  const progress = initializedProgress();
  const batch = planIncrementalOrderPrintBatch(orderKey, 'cocina', 'printer-kitchen-1', [firstLine], progress.destinations[destinationKey]);
  const pending = { ...batch, receipt: { title: 'Cocina', items: batch.items } };
  const acknowledged = acknowledgePendingOrderPrintBatch(
    withPendingOrderPrintBatch(progress, destinationKey, pending),
    destinationKey,
    pending
  );

  assert.equal(planIncrementalOrderPrintBatch(orderKey, 'cocina', 'printer-kitchen-1', [firstLine], acknowledged.destinations[destinationKey]), null);
});

test('una línea con KDS previo no se reenvía al inicializar seguimiento, pero una línea nueva sí', () => {
  const progress = initializedProgress([{ ...firstLine, kdsStatus: 'PENDING', printTrackingStarted: true, legacyBaseline: true }]);
  const next = [
    { ...firstLine, notes: 'sin cebolla', kdsStatus: 'PENDING' },
    { id: 'new-line', name: 'Sopa', quantity: 1, category: 'Cocina' }
  ];
  const batch = planIncrementalOrderPrintBatch(orderKey, 'cocina', 'printer-kitchen-1', next, progress.destinations[destinationKey]);

  assert.deepEqual(batch.items.map(item => item.id), ['new-line']);
});

test('un fallo conserva el lote y la clave; un reintento exitoso lo confirma sin crear otro trabajo', () => {
  const base = initializedProgress();
  const batch = planIncrementalOrderPrintBatch(orderKey, 'cocina', 'printer-kitchen-1', [firstLine], base.destinations[destinationKey]);
  const pending = { ...batch, receipt: { title: 'Cocina', date: '10:15', items: batch.items } };
  const afterFailure = withPendingOrderPrintBatch(base, destinationKey, pending);
  const retry = afterFailure.destinations[destinationKey].pendingBatch;

  assert.equal(retry.printJobId, batch.printJobId);
  assert.deepEqual(retry.receipt, pending.receipt);
  assert.deepEqual(afterFailure.destinations[destinationKey].acknowledged, {});

  const afterSuccess = acknowledgePendingOrderPrintBatch(afterFailure, destinationKey, retry);
  assert.equal(afterSuccess.destinations[destinationKey].pendingBatch, undefined);
  assert.equal(afterSuccess.destinations[destinationKey].acknowledged['line-1'].quantity, 2);
  assert.equal(planIncrementalOrderPrintBatch(orderKey, 'cocina', 'printer-kitchen-1', [firstLine], afterSuccess.destinations[destinationKey]), null);
});

test('doble toque del mismo trabajo comparte una única operación en vuelo', async () => {
  const executor = new InFlightPrintDeduplicator();
  let sends = 0;
  let release;
  const action = () => {
    sends += 1;
    return new Promise(resolve => { release = resolve; });
  };

  const first = executor.run('printer-1:stable-job', action);
  const second = executor.run('printer-1:stable-job', action);
  await Promise.resolve();
  assert.equal(sends, 1);
  release({ accepted: true });
  assert.deepEqual(await first, { accepted: true });
  assert.deepEqual(await second, { accepted: true });
});

test('volver a mesas espera guardado, intento de relay y navega aunque falle el relay', async () => {
  const events = [];
  const outcome = await runBeforeOrderExit({
    save: async () => { events.push('saved'); },
    dispatch: async () => { events.push('dispatch'); throw new Error('relay offline'); },
    onDispatchError: () => { events.push('pending-warning'); },
    navigate: () => { events.push('navigate'); }
  });

  assert.deepEqual(events, ['saved', 'dispatch', 'pending-warning', 'navigate']);
  assert.match(outcome.dispatchError.message, /relay offline/);
});

test('si falla el guardado local no intenta imprimir ni abandona la comanda', async () => {
  const events = [];
  await assert.rejects(() => runBeforeOrderExit({
    save: async () => { events.push('save'); throw new Error('storage error'); },
    dispatch: async () => { events.push('dispatch'); return []; },
    navigate: () => { events.push('navigate'); }
  }), /storage error/);

  assert.deepEqual(events, ['save']);
});

test('el progreso de cocina y bar se mantiene separado por destino físico', () => {
  const progress = initializedProgress();
  const barDestination = orderPrintDestinationKey(orderKey, 'bar', 'printer-bar-1');
  const barProgress = initializeDestinationProgress(progress, barDestination, []);
  const kitchenBatch = planIncrementalOrderPrintBatch(orderKey, 'cocina', 'printer-kitchen-1', [firstLine], barProgress.destinations[destinationKey]);
  const barBatch = planIncrementalOrderPrintBatch(orderKey, 'bar', 'printer-bar-1', [printerLine], barProgress.destinations[barDestination]);

  assert.deepEqual(kitchenBatch.items.map(item => item.id), ['line-1']);
  assert.deepEqual(barBatch.items.map(item => item.id), ['line-2']);
});
