import type { CashShift } from '../types/cashShift';

export type ActiveCashShiftsMap = Record<string, CashShift>;
export type ProtectedOpenShiftIds = Record<string, string>;

/**
 * Realtime broadcasts are not authoritative snapshots: another terminal can
 * still be broadcasting an older map. Keep a locally opened shift until the
 * cloud snapshot itself confirms its closure or a competing open shift.
 */
export function preserveProtectedRealtimeShifts(
  incomingMap: ActiveCashShiftsMap,
  currentMap: ActiveCashShiftsMap,
  protectedOpenShiftIds: ProtectedOpenShiftIds
): ActiveCashShiftsMap {
  const mergedMap = { ...incomingMap };

  Object.entries(protectedOpenShiftIds).forEach(([registerId, protectedShiftId]) => {
    const localShift = currentMap[registerId];
    if (!localShift || localShift.id !== protectedShiftId || localShift.status !== 'OPEN') return;

    const incomingShift = mergedMap[registerId];
    if (!incomingShift || incomingShift.id !== protectedShiftId || incomingShift.status !== 'OPEN') {
      mergedMap[registerId] = localShift;
    }
  });

  return mergedMap;
}

export function reconcileCloudShiftsWithProtectedOpens(input: {
  cloudActiveShiftsMap: ActiveCashShiftsMap;
  localActiveShiftsMap: ActiveCashShiftsMap;
  cloudShiftsHistory: readonly CashShift[];
  cloudRegisterIds: ReadonlySet<string>;
  protectedOpenShiftIds: ProtectedOpenShiftIds;
}): { activeShiftsMap: ActiveCashShiftsMap; protectedOpenShiftIds: ProtectedOpenShiftIds } {
  const activeShiftsMap = { ...input.cloudActiveShiftsMap };
  const protectedOpenShiftIds = { ...input.protectedOpenShiftIds };

  Object.entries(input.protectedOpenShiftIds).forEach(([registerId, protectedShiftId]) => {
    const localShift = input.localActiveShiftsMap[registerId];
    if (!localShift || localShift.id !== protectedShiftId || localShift.status !== 'OPEN') {
      delete protectedOpenShiftIds[registerId];
      return;
    }

    if (!input.cloudRegisterIds.has(registerId)) {
      delete protectedOpenShiftIds[registerId];
      return;
    }

    const cloudShift = input.cloudActiveShiftsMap[registerId];
    if (cloudShift) {
      if (cloudShift.id === protectedShiftId && cloudShift.status === 'OPEN') {
        // The opened shift is confirmed. Keep its ID protected against stale Realtime broadcasts.
        return;
      }
      // A cloud-confirmed competing open shift is authoritative for this register.
      delete protectedOpenShiftIds[registerId];
      return;
    }

    const confirmedClosedShift = input.cloudShiftsHistory.some(shift =>
      shift.id === protectedShiftId && shift.status !== 'OPEN'
    );
    if (confirmedClosedShift) {
      delete protectedOpenShiftIds[registerId];
      return;
    }

    // The snapshot does not yet contain this open, but gives no evidence of a close or conflict.
    activeShiftsMap[registerId] = localShift;
  });

  return { activeShiftsMap, protectedOpenShiftIds };
}
