import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mergePendingLocalRegisters,
  mergePendingLocalShifts,
  reconcileAfterCloudSnapshot
} from '../src/services/cashRegisterSyncState.ts';

const register = (id, terminalCode = '00002') => ({
  id,
  name: `Caja ${id}`,
  terminalCode,
  branchCode: '001',
  allowsBilling: true,
  allowsOrdering: true,
  isActive: true
});

const shift = (id, registerId, status = 'OPEN') => ({
  id,
  shiftNumber: 1,
  tenantId: 'tenant-1',
  terminalId: '00002',
  cashRegisterId: registerId,
  cashRegisterName: 'Caja local',
  openedBy: { userId: 'u1', userName: 'Cajero', userRole: 'CAJERO' },
  openedAt: new Date().toISOString(),
  initialCashFloat: 0,
  status,
  movements: [],
  systemSummary: {
    cashSales: 0, cardSales: 0, sinpeSales: 0, totalSales: 0, subtotal: 0,
    totalTax: 0, serviceTax10: 0, totalInflows: 0, totalOutflows: 0,
    expectedCashInDrawer: 0, invoicesCount: 0
  }
});

test('lee la caja y la cola después del await: conserva una caja creada durante la espera', async () => {
  let release;
  const snapshotReady = new Promise(resolve => { release = resolve; });
  const localRegisters = [register('cloud-register')];
  let pending = false;
  let applied;

  const refresh = reconcileAfterCloudSnapshot({
    load: async () => {
      await snapshotReady;
      return { registers: [register('cloud-register')] };
    },
    readLocal: () => ({ registers: localRegisters, activeShiftsMap: {}, shiftsHistory: [] }),
    hasPendingSync: () => pending,
    apply: (snapshot, local, hasPendingSync) => {
      applied = mergePendingLocalRegisters(snapshot.registers, local.registers, hasPendingSync);
    }
  });

  localRegisters.push(register('created-while-awaiting', '00003'));
  pending = true;
  release();
  await refresh;

  assert.deepEqual(applied.map(item => item.id), ['cloud-register', 'created-while-awaiting']);
});

test('un 403/fallo de red no aplica snapshot parcial ni borra la caché local', async () => {
  const localRegisters = [register('local-pending')];
  let applyCalled = false;
  await assert.rejects(
    reconcileAfterCloudSnapshot({
      load: async () => { throw new Error('403 Forbidden'); },
      readLocal: () => ({ registers: localRegisters, activeShiftsMap: {}, shiftsHistory: [] }),
      hasPendingSync: () => true,
      apply: () => { applyCalled = true; }
    }),
    /403 Forbidden/
  );
  assert.equal(applyCalled, false);
  assert.deepEqual(localRegisters.map(item => item.id), ['local-pending']);
});

test('conserva turnos locales pendientes y evita duplicar el turno que ya reconcilió su ID remoto', () => {
  const localOpen = shift('legacy-open', 'local-register');
  const localClosed = shift('legacy-closed', 'local-register', 'CLOSED');
  const remoteOpen = { ...localOpen, cashRegisterId: 'remote-register' };
  const result = mergePendingLocalShifts(
    { 'local-register': remoteOpen },
    [],
    { 'local-register': localOpen },
    [localClosed],
    true
  );

  assert.equal(result.active['local-register'].id, 'legacy-open');
  assert.deepEqual(result.history.map(item => item.id), ['legacy-closed']);
});

test('sin sincronización pendiente la nube reemplaza cajas y turnos locales', () => {
  const result = mergePendingLocalShifts(
    {},
    [shift('remote-closed', 'remote-register', 'CLOSED')],
    { 'local-register': shift('local-open', 'local-register') },
    [shift('local-closed', 'local-register', 'CLOSED')],
    false
  );
  assert.deepEqual(result, { active: {}, history: [result.history[0]] });
  assert.equal(result.history[0].id, 'remote-closed');
});
