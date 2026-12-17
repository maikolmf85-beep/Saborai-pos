import type { CashShift } from '../types/cashShift';

export type PendingCashShifts = Record<string, CashShift>;

export interface CashShiftSyncState {
  activeShiftsMap: Record<string, CashShift>;
  shiftsHistory: CashShift[];
}

export interface CashShiftSyncResult {
  confirmedShiftIds: string[];
}

export function mergePendingCashShiftState<T extends CashShiftSyncState>(
  cloudState: T,
  pending: PendingCashShifts,
  confirmedShiftIds: string[] = []
): { state: T; pending: PendingCashShifts } {
  const confirmed = new Set(confirmedShiftIds);
  const nextPending = { ...pending };
  const activeShiftsMap = { ...cloudState.activeShiftsMap };
  const shiftsHistory = [...cloudState.shiftsHistory];

  for (const [id, shift] of Object.entries(pending)) {
    if (confirmed.has(id)) {
      delete nextPending[id];
      continue;
    }

    const registerId = shift.cashRegisterId;
    if (!registerId) {
      if (shift.status !== 'OPEN' && !shiftsHistory.some(item => item.id === shift.id)) {
        shiftsHistory.unshift(shift);
      }
      continue;
    }

    if (shift.status === 'OPEN') {
      activeShiftsMap[registerId] = shift;
      continue;
    }

    if (activeShiftsMap[registerId]?.id === shift.id) {
      delete activeShiftsMap[registerId];
    }
    if (!shiftsHistory.some(item => item.id === shift.id)) {
      shiftsHistory.unshift(shift);
    }
  }

  return {
    state: { ...cloudState, activeShiftsMap, shiftsHistory },
    pending: nextPending
  };
}

export function updatePendingCashShiftSnapshots(
  pending: PendingCashShifts,
  activeShiftsMap: Record<string, CashShift>,
  shiftsHistory: CashShift[]
): PendingCashShifts {
  const currentById = new Map<string, CashShift>();
  Object.values(activeShiftsMap).forEach(shift => currentById.set(shift.id, shift));
  shiftsHistory.forEach(shift => currentById.set(shift.id, shift));

  const nextPending = { ...pending };
  for (const id of Object.keys(nextPending)) {
    const current = currentById.get(id);
    if (current) nextPending[id] = current;
  }
  return nextPending;
}

export async function syncPendingCashShiftBatch<TResult extends CashShiftSyncResult>(
  pending: PendingCashShifts,
  sync: () => Promise<TResult>
): Promise<{ pending: PendingCashShifts; confirmedShiftIds: string[]; result: TResult }> {
  const attemptedIds = new Set(Object.keys(pending));
  const result = await sync();
  const confirmedShiftIds = result.confirmedShiftIds.filter(id => attemptedIds.has(id));
  const nextPending = { ...pending };
  confirmedShiftIds.forEach(id => delete nextPending[id]);
  return { pending: nextPending, confirmedShiftIds, result };
}
