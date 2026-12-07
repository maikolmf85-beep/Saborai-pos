export type HaciendaPersistedStatus = 'PENDING' | 'PROCESSING' | 'ACCEPTED' | 'REJECTED' | 'VOIDED';

const terminalStatuses = new Set<HaciendaPersistedStatus>(['ACCEPTED', 'REJECTED', 'VOIDED']);

export function normalizeHaciendaStatus(value: unknown): HaciendaPersistedStatus | null {
  const normalized = String(value ?? '').trim().toLowerCase();
  if (normalized === 'pending') return 'PENDING';
  if (normalized === 'aceptado' || normalized === 'accepted') return 'ACCEPTED';
  if (normalized === 'rechazado' || normalized === 'rejected') return 'REJECTED';
  if (normalized === 'anulado' || normalized === 'voided') return 'VOIDED';
  if (normalized === 'procesando' || normalized === 'processing') return 'PROCESSING';
  return null;
}

export function canTransitionHaciendaStatus(
  current: HaciendaPersistedStatus | string | null | undefined,
  next: HaciendaPersistedStatus
): boolean {
  const currentStatus = String(current ?? '').toUpperCase() as HaciendaPersistedStatus;
  if (currentStatus === next) return true;
  if (currentStatus === 'ACCEPTED' && next === 'VOIDED') return true;
  if (terminalStatuses.has(currentStatus)) return false;
  return currentStatus === 'PENDING' || currentStatus === 'PROCESSING' || !currentStatus;
}
