import test from 'node:test';
import assert from 'node:assert/strict';
import {
  preserveProtectedRealtimeShifts,
  reconcileCloudShiftsWithProtectedOpens
} from '../src/services/cashShiftStateReconciliation.ts';

const registerId = 'register-1';

function openShift(id = 'shift-just-opened') {
  return {
    id,
    shiftNumber: 1,
    tenantId: 'tenant-test',
    terminalId: '00001',
    cashRegisterId: registerId,
    openedBy: { userId: 'user-test', userName: 'Cajero de prueba', userRole: 'CAJERO' },
    openedAt: '2026-12-08T18:00:00.000Z',
    initialCashFloat: 50000,
    status: 'OPEN',
    movements: [],
    systemSummary: { expectedCashInDrawer: 50000 }
  };
}

test('abrir, hidratar con snapshot atrasado, recibir Realtime viejo, navegar y recargar conserva el turno local', () => {
  const opened = openShift();
  const initialLocalMap = { [registerId]: opened };
  const persistedProtection = { [registerId]: opened.id };

  // Primera hidratación: Supabase aún no devuelve la apertura recién hecha.
  const firstHydration = reconcileCloudShiftsWithProtectedOpens({
    cloudActiveShiftsMap: {},
    localActiveShiftsMap: initialLocalMap,
    cloudShiftsHistory: [],
    cloudRegisterIds: new Set([registerId]),
    protectedOpenShiftIds: persistedProtection
  });
  assert.equal(firstHydration.activeShiftsMap[registerId].id, opened.id);
  assert.equal(firstHydration.protectedOpenShiftIds[registerId], opened.id);

  // Broadcast antiguo de otra terminal: tampoco puede sustituir la apertura.
  const afterRealtimeRefresh = preserveProtectedRealtimeShifts(
    {},
    firstHydration.activeShiftsMap,
    firstHydration.protectedOpenShiftIds
  );
  assert.equal(afterRealtimeRefresh[registerId].id, opened.id);

  // Navegar a otra sección y volver no modifica el mapa de turnos.
  const afterNavigation = afterRealtimeRefresh;
  assert.equal(afterNavigation[registerId].status, 'OPEN');

  // Simula F5: se restauran desde el almacenamiento el turno y su marca por tenant.
  const reloadedLocalMap = JSON.parse(JSON.stringify(afterNavigation));
  const reloadedProtection = JSON.parse(JSON.stringify(firstHydration.protectedOpenShiftIds));
  const afterReloadHydration = reconcileCloudShiftsWithProtectedOpens({
    cloudActiveShiftsMap: {},
    localActiveShiftsMap: reloadedLocalMap,
    cloudShiftsHistory: [],
    cloudRegisterIds: new Set([registerId]),
    protectedOpenShiftIds: reloadedProtection
  });

  assert.equal(afterReloadHydration.activeShiftsMap[registerId].id, opened.id);
  assert.equal(afterReloadHydration.activeShiftsMap[registerId].status, 'OPEN');
  assert.equal(afterReloadHydration.protectedOpenShiftIds[registerId], opened.id);
});

test('una apertura remota confirmada conserva el turno y su protección ante un broadcast atrasado', () => {
  const opened = openShift();
  const confirmed = reconcileCloudShiftsWithProtectedOpens({
    cloudActiveShiftsMap: { [registerId]: { ...opened, notes: 'confirmado en cloud' } },
    localActiveShiftsMap: { [registerId]: opened },
    cloudShiftsHistory: [],
    cloudRegisterIds: new Set([registerId]),
    protectedOpenShiftIds: { [registerId]: opened.id }
  });

  assert.equal(confirmed.activeShiftsMap[registerId].notes, 'confirmado en cloud');
  assert.equal(confirmed.protectedOpenShiftIds[registerId], opened.id);

  const afterOldBroadcast = preserveProtectedRealtimeShifts(
    { [registerId]: openShift('stale-shift') },
    confirmed.activeShiftsMap,
    confirmed.protectedOpenShiftIds
  );
  assert.equal(afterOldBroadcast[registerId].id, opened.id);
});

test('un turno concurrente o un cierre confirmados por cloud limpian la protección y prevalece cloud', () => {
  const opened = openShift();
  const competing = openShift('shift-confirmed-on-another-device');
  const conflict = reconcileCloudShiftsWithProtectedOpens({
    cloudActiveShiftsMap: { [registerId]: competing },
    localActiveShiftsMap: { [registerId]: opened },
    cloudShiftsHistory: [],
    cloudRegisterIds: new Set([registerId]),
    protectedOpenShiftIds: { [registerId]: opened.id }
  });
  assert.equal(conflict.activeShiftsMap[registerId].id, competing.id);
  assert.equal(conflict.protectedOpenShiftIds[registerId], undefined);

  const closed = reconcileCloudShiftsWithProtectedOpens({
    cloudActiveShiftsMap: {},
    localActiveShiftsMap: { [registerId]: opened },
    cloudShiftsHistory: [{ ...opened, status: 'CLOSED' }],
    cloudRegisterIds: new Set([registerId]),
    protectedOpenShiftIds: { [registerId]: opened.id }
  });
  assert.equal(closed.activeShiftsMap[registerId], undefined);
  assert.equal(closed.protectedOpenShiftIds[registerId], undefined);
});
