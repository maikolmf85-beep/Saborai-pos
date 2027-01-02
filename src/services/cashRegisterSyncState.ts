import type { CashRegister, CashShift } from '../types/cashShift';

/** Keep locally-created registers visible until their debounced cloud import completes. */
export function mergePendingLocalRegisters(
  cloudRegisters: CashRegister[],
  localRegisters: CashRegister[],
  hasPendingSync: boolean
): CashRegister[] {
  if (!hasPendingSync) return cloudRegisters;
  const merged = [...cloudRegisters];
  const cloudIds = new Set(cloudRegisters.map(register => register.id));
  localRegisters.forEach(register => {
    if (!cloudIds.has(register.id)) merged.push(register);
  });
  return merged;
}

/**
 * A cloud refresh must not erase a local shift while its import is queued/in flight.
 * Cloud rows already carrying the same legacy/local id are authoritative.
 */
export function mergePendingLocalShifts(
  cloudActive: Record<string, CashShift>,
  cloudHistory: CashShift[],
  localActive: Record<string, CashShift>,
  localHistory: CashShift[],
  hasPendingSync: boolean,
  conflictedLocalRegisterIds: readonly string[] = []
): { active: Record<string, CashShift>; history: CashShift[] } {
  if (!hasPendingSync) return { active: cloudActive, history: cloudHistory };

  const conflictedRegisters = new Set(conflictedLocalRegisterIds);
  const cloudIds = new Set([
    ...Object.values(cloudActive).map(shift => shift.id),
    ...cloudHistory.map(shift => shift.id)
  ]);
  const active = { ...cloudActive };
  Object.entries(localActive).forEach(([registerId, shift]) => {
    if (conflictedRegisters.has(registerId) || conflictedRegisters.has(shift.cashRegisterId)) return;
    if (!cloudIds.has(shift.id) && !active[registerId]) active[registerId] = shift;
  });
  const history = [...cloudHistory];
  localHistory.forEach(shift => {
    if (!cloudIds.has(shift.id)) history.push(shift);
  });
  return { active, history };
}

/**
 * Reconcile only after the awaited snapshot has completed. The getters are deliberate:
 * callers can observe a register created while the network request was suspended.
 */
export async function reconcileAfterCloudSnapshot<T>(args: {
  load: () => Promise<T>;
  readLocal: () => {
    registers: CashRegister[];
    activeShiftsMap: Record<string, CashShift>;
    shiftsHistory: CashShift[];
  };
  hasPendingSync: () => boolean;
  apply: (snapshot: T, local: ReturnType<typeof args.readLocal>, hasPendingSync: boolean) => void;
}): Promise<void> {
  const snapshot = await args.load();
  const local = args.readLocal();
  args.apply(snapshot, local, args.hasPendingSync());
}
