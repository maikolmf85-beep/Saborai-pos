import test from 'node:test';
import assert from 'node:assert/strict';
import { createCashShiftService } from '../src/services/cashShiftService.ts';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const snapshot = () => ({
  branches: [],
  registers: [],
  shifts: [],
  currentDeviceTerminal: null,
  fetchedAt: new Date().toISOString()
});

function fakeCloud({ importLocalConfiguration } = {}) {
  const calls = [];
  return {
    calls,
    isAvailable: () => true,
    subscribe: () => () => undefined,
    getCloudSnapshot: async () => snapshot(),
    toLocalState: () => ({ registers: [], activeShiftsMap: {}, shiftsHistory: [] }),
    importLocalConfiguration: async tenantId => {
      calls.push(tenantId);
      return importLocalConfiguration ? importLocalConfiguration(tenantId) : { conflicts: [] };
    },
    deactivateCashRegister: async () => undefined
  };
}

function installLocalStorage() {
  const values = new Map();
  globalThis.window = globalThis;
  globalThis.localStorage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key)
  };
  return values;
}

const audit = { record: () => undefined };
const user = { id: 'cashier-1', name: 'Cajero QA', role: 'CAJERO', active: true };

test('una sincronización A en vuelo no deja la mutación de B atrapada en cloudSyncInFlight', async () => {
  let releaseA;
  let signalAStarted;
  const aStarted = new Promise(resolve => { signalAStarted = resolve; });
  const aReleased = new Promise(resolve => { releaseA = resolve; });
  const cloud = fakeCloud({
    importLocalConfiguration: async tenantId => {
      if (tenantId === 'tenant-a') {
        signalAStarted();
        await aReleased;
      }
      return { conflicts: [] };
    }
  });
  const service = createCashShiftService({ cloud, audit });

  service.setTenantContext('tenant-a');
  service.createCashRegister({ name: 'Caja A', terminalCode: '00002' });
  await sleep(850);
  await aStarted;
  service.setTenantContext('tenant-b');
  service.createCashRegister({ name: 'Caja B', terminalCode: '00003' });
  await sleep(850);

  assert.deepEqual(cloud.calls, ['tenant-a']);
  releaseA();
  await sleep(900);
  assert.deepEqual(cloud.calls, ['tenant-a', 'tenant-b']);
});

test('un fallo 401/403 conserva el estado local y la intención de sincronización', async () => {
  for (const status of [401, 403]) {
    const cloud = fakeCloud({
      importLocalConfiguration: async () => { throw new Error(`${status} ${status === 401 ? 'Unauthorized' : 'Forbidden'}`); }
    });
    const service = createCashShiftService({ cloud, audit });
    service.setTenantContext(`tenant-failure-${status}`);
    const created = service.createCashRegister({ name: `Caja pendiente ${status}`, terminalCode: status === 401 ? '00004' : '00008' });
    await sleep(850);
    assert.equal(service.getCashRegisters().some(register => register.id === created.id), true);
    assert.equal(service.cloudSyncPending, true);
    assert.equal(cloud.calls.length, 1);
  }
});

test('una caja pendiente por 403 se restaura desde storage al recrear el servicio', async () => {
  const values = installLocalStorage();
  const tenant = 'tenant-persist-pending';
  const cloud = fakeCloud({ importLocalConfiguration: async () => { throw new Error('403 Forbidden'); } });
  const service = createCashShiftService({ cloud, audit });
  service.setTenantContext(tenant);
  const created = service.createCashRegister({ name: 'Caja por reconciliar', terminalCode: '00009' });
  await sleep(850);
  assert.equal(values.get(`saborai:tenant:${tenant}:cash_sync_pending`), 'true');

  const restored = createCashShiftService({ cloud: fakeCloud(), audit });
  restored.setTenantContext(tenant);
  assert.equal(restored.getCashRegisters().some(register => register.id === created.id), true);
  assert.equal(restored.cloudSyncPending, true);
});

test('un conflicto cloud refresca el estado confirmado sin perder la instancia real', async () => {
  const cloudRegister = {
    id: 'cloud-register', name: 'Caja confirmada', terminalCode: '00005', branchCode: '001',
    isDefault: true, allowsBilling: true, allowsOrdering: true, isActive: true
  };
  const cloud = fakeCloud({
    importLocalConfiguration: async () => ({ conflicts: ['open shift conflict'] })
  });
  cloud.toLocalState = () => ({ registers: [cloudRegister], activeShiftsMap: {}, shiftsHistory: [] });
  const service = createCashShiftService({ cloud, audit });
  service.setTenantContext('tenant-conflict');
  service.createCashRegister({ name: 'Caja local', terminalCode: '00006' });
  await sleep(850);
  assert.equal(service.getCashRegisters()[0].id, cloudRegister.id);
});

test('un conflicto de apertura adopta el turno y terminal canónicos sin perder un movimiento pendiente en otra caja', async () => {
  installLocalStorage();
  const canonicalRegister = {
    id: 'cloud-register-canonical', name: 'TEST_Caja_Canonica', terminalCode: '00011', branchCode: '001',
    isDefault: true, allowsBilling: true, allowsOrdering: true, isActive: true
  };
  const canonicalShift = {
    id: 'cloud-shift-canonical', cashRegisterId: canonicalRegister.id, status: 'OPEN',
    movements: [], systemSummary: { totalInflows: 0, expectedCashInDrawer: 500 }
  };
  let conflictedLocalRegisterId = '';
  let canonicalState = { registers: [], activeShiftsMap: {}, shiftsHistory: [], currentTerminalId: '' };
  const cloud = fakeCloud({
    importLocalConfiguration: async () => {
      canonicalState = {
        registers: [canonicalRegister],
        activeShiftsMap: { [canonicalRegister.id]: canonicalShift },
        shiftsHistory: [],
        currentTerminalId: canonicalRegister.id
      };
      return {
        conflicts: ['open shift conflict'],
        conflictedOpenShiftRegisterIds: [conflictedLocalRegisterId]
      };
    }
  });
  cloud.getCloudSnapshot = async () => ({ localState: canonicalState });
  cloud.toLocalState = cloudSnapshot => cloudSnapshot.localState;
  const service = createCashShiftService({ cloud, audit });
  service.setTenantContext('tenant-open-conflict-with-other-pending-work');

  const losingRegister = service.createCashRegister({ name: 'TEST_Caja_Conflicto', terminalCode: '00011' });
  conflictedLocalRegisterId = losingRegister.id;
  const otherRegister = service.createCashRegister({ name: 'TEST_Caja_Pendiente', terminalCode: '00012' });
  const losingShift = service.openShift({ id: 'tenant-open-conflict-with-other-pending-work' }, user, 500, undefined, losingRegister.id);
  const pendingShift = service.openShift({ id: 'tenant-open-conflict-with-other-pending-work' }, user, 700, undefined, otherRegister.id);
  const pendingMovement = service.recordCashMovement('INFLOW', 1250, 'TEST_mutación pendiente', user.name, user.name, otherRegister.id);

  await sleep(900);

  const activeShifts = service.getAllActiveShiftsMap();
  assert.equal(activeShifts[canonicalRegister.id]?.id, canonicalShift.id);
  assert.equal(Object.values(activeShifts).some(shift => shift.id === losingShift.id), false);
  assert.equal(activeShifts[otherRegister.id]?.id, pendingShift.id);
  assert.equal(activeShifts[otherRegister.id]?.movements.some(movement => movement.id === pendingMovement.id), true);
  assert.equal(activeShifts[otherRegister.id]?.systemSummary.totalInflows, 1250);
  assert.equal(service.getCurrentRegisterId(), canonicalRegister.id);
  assert.equal(service.cloudSyncPending, true);
});

test('dos aperturas simultáneas en la misma instancia solo permiten un turno por caja', () => {
  const cloud = fakeCloud();
  const service = createCashShiftService({ cloud, audit });
  service.setTenantContext('tenant-open');
  service.createCashRegister({ name: 'Caja única', terminalCode: '00007' });
  const registerId = service.getCashRegisters()[0].id;
  const first = service.openShift({ id: 'tenant-open' }, user, 1000, undefined, registerId);
  assert.equal(first.status, 'OPEN');
  assert.throws(() => service.openShift({ id: 'tenant-open' }, user, 1000, undefined, registerId), /ya tiene un turno/);
});
