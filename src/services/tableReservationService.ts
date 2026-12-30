import type { TableReservation, TableReservationInput, TableReservationStatus } from '../types/tableReservation.ts';
import { getTenantItem, setTenantItem } from './tenantStorage.ts';

const CACHE_KEY = 'table_reservations';
const OUTBOX_KEY = 'table_reservations_outbox';
const ACTIVE_STATUSES: TableReservationStatus[] = ['CONFIRMED', 'ARRIVED', 'SEATED'];
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type OutboxOperation = { id: string; kind: 'create'; record: TableReservation; deleteAfterCreate?: boolean } | { id: string; kind: 'update'; record: TableReservation } | { id: string; kind: 'delete' };
type ApiResult = { ok: boolean; status: number; body: any };
export type ReservationSyncFailure = 'offline' | 'unauthorized' | 'forbidden' | 'collision' | 'client-error' | 'server-error';

const tenantLocks = new Map<string, Promise<unknown>>();

export function isUuid(value: string | null | undefined): value is string { return Boolean(value && UUID_PATTERN.test(value)); }
function makeUuid(): string { if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID(); return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.floor(Math.random() * 16); return (c === 'x' ? r : (r & 3) | 8).toString(16); }); }
function nowIso(): string { return new Date().toISOString(); }
function readCache(tenantId: string): TableReservation[] { const value = getTenantItem<TableReservation[]>(CACHE_KEY, tenantId); return Array.isArray(value) ? value : []; }
function readOutbox(tenantId: string): OutboxOperation[] { const value = getTenantItem<OutboxOperation[]>(OUTBOX_KEY, tenantId); return Array.isArray(value) ? value : []; }
function writeCache(tenantId: string, value: TableReservation[]): void { setTenantItem(CACHE_KEY, value, tenantId); }
function writeOutbox(tenantId: string, value: OutboxOperation[]): void { setTenantItem(OUTBOX_KEY, value, tenantId); }
function rowToReservation(row: any): TableReservation { return { id: String(row.id), tenantId: String(row.tenant_id), tableId: String(row.table_id), tableName: String(row.table_name || ''), zone: String(row.zone || ''), customerName: String(row.customer_name || ''), customerPhone: String(row.customer_phone || ''), customerEmail: row.customer_email || undefined, reservedAt: String(row.reserved_at), durationMinutes: Number(row.duration_minutes), partySize: Number(row.party_size), status: row.status as TableReservationStatus, notes: String(row.notes || ''), arrivedAt: row.arrived_at || null, seatedAt: row.seated_at || null, createdAt: String(row.created_at), updatedAt: String(row.updated_at) }; }
function reservationToBody(record: TableReservation): Record<string, unknown> { return { id: record.id, tableId: record.tableId, tableName: record.tableName, zone: record.zone, customerName: record.customerName, customerPhone: record.customerPhone, customerEmail: record.customerEmail || null, reservedAt: record.reservedAt, durationMinutes: record.durationMinutes, partySize: record.partySize, status: record.status, notes: record.notes, arrivedAt: record.arrivedAt || null, seatedAt: record.seatedAt || null }; }
function overlayPending(canonical: TableReservation[], operations: OutboxOperation[]): TableReservation[] { const byId = new Map(canonical.map(item => [item.id, item])); operations.forEach(operation => operation.kind === 'delete' || (operation.kind === 'create' && operation.deleteAfterCreate) ? byId.delete(operation.id) : byId.set(operation.id, operation.record)); return [...byId.values()].sort((a, b) => a.reservedAt.localeCompare(b.reservedAt)); }

/** Compose with the existing operation instead of replacing a create with an invalid PUT. */
function enqueue(tenantId: string, operation: OutboxOperation): OutboxOperation | null {
  const pending = readOutbox(tenantId);
  const previous = pending.find(item => item.id === operation.id);
  const rest = pending.filter(item => item.id !== operation.id);
  let composed: OutboxOperation | null = operation;
  if (previous?.kind === 'create' && operation.kind === 'update') composed = { kind: 'create', id: operation.id, record: operation.record };
  if (previous?.kind === 'create' && operation.kind === 'delete') composed = { ...previous, deleteAfterCreate: true };
  if (previous?.kind === 'update' && operation.kind === 'update') composed = operation;
  if (previous?.kind === 'update' && operation.kind === 'delete') composed = operation;
  writeOutbox(tenantId, composed ? [...rest, composed] : rest);
  return composed;
}
function dequeue(tenantId: string, id: string, expected?: OutboxOperation): void {
  writeOutbox(tenantId, readOutbox(tenantId).filter(item => item.id !== id || (expected && !sameOperation(item, expected))));
}
function sameOperation(a: OutboxOperation, b: OutboxOperation): boolean { return a.kind === b.kind && a.id === b.id && (a.kind === 'delete' || b.kind === 'delete' || (a.record.updatedAt === b.record.updatedAt && (a.kind !== 'create' || b.kind !== 'create' || a.deleteAfterCreate === b.deleteAfterCreate))); }
function token(): string | null { return typeof localStorage === 'undefined' ? null : localStorage.getItem('saborai_token'); }

class ReservationApiError extends Error { public status: number; constructor(status: number, message: string) { super(message); this.status = status; } }
export function classifyReservationSyncFailure(status: number): ReservationSyncFailure {
  if (status === 0) return 'offline';
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 409) return 'collision';
  if (status >= 400 && status < 500) return 'client-error';
  return 'server-error';
}
async function request(method: string, tenantId: string, body?: Record<string, unknown>, id?: string): Promise<ApiResult> {
  const authToken = token();
  if (!authToken) return { ok: false, status: 0, body: null };
  try {
    const response = await fetch(`/api/table-reservations${id ? `?id=${encodeURIComponent(id)}` : ''}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken}` }, body: method === 'GET' || method === 'DELETE' ? undefined : JSON.stringify({ ...body, tenantId }) });
    const parsed = await response.json().catch(() => null);
    return { ok: response.ok, status: response.status, body: parsed };
  } catch { return { ok: false, status: 0, body: null }; }
}
function throwIfClientError(result: ApiResult): void { if (result.status >= 400 && result.status < 500) throw new ReservationApiError(result.status, result.body?.error || 'La operación de reserva fue rechazada.'); }

async function pushOperation(tenantId: string, operation: OutboxOperation): Promise<TableReservation | null> {
  const body = operation.kind === 'delete' ? undefined : reservationToBody(operation.record);
  let result = operation.kind === 'delete'
    ? await request('DELETE', tenantId, undefined, operation.id)
    : await request(operation.kind === 'create' ? 'POST' : 'PUT', tenantId, body, operation.kind === 'create' ? undefined : operation.id);
  if (operation.kind === 'create' && result.status === 409 && result.body?.code === 'IDEMPOTENCY_CONFLICT') {
    result = await request('PUT', tenantId, body, operation.id);
  }
  throwIfClientError(result);
  if (!result.ok) return null;
  if (operation.kind === 'create' && operation.deleteAfterCreate) {
    const deleteOperation: OutboxOperation = { id: operation.id, kind: 'delete' };
    writeOutbox(tenantId, readOutbox(tenantId).map(item => item.id === operation.id ? deleteOperation : item));
    const deleteResult = await request('DELETE', tenantId, undefined, operation.id);
    throwIfClientError(deleteResult);
    if (!deleteResult.ok) return null;
    dequeue(tenantId, operation.id, deleteOperation);
    return null;
  }
  dequeue(tenantId, operation.id, operation);
  return operation.kind === 'delete' ? null : rowToReservation(result.body.reservation);
}
async function syncPendingUnlocked(tenantId: string): Promise<void> {
  for (const operation of readOutbox(tenantId)) {
    try { await pushOperation(tenantId, operation); } catch { break; }
    if (readOutbox(tenantId).some(item => item.id === operation.id)) break;
  }
}
function withTenantLock<T>(tenantId: string, task: () => Promise<T>): Promise<T> {
  const prior = tenantLocks.get(tenantId) || Promise.resolve();
  const current = prior.catch(() => undefined).then(task);
  tenantLocks.set(tenantId, current);
  return current.finally(() => { if (tenantLocks.get(tenantId) === current) tenantLocks.delete(tenantId); });
}

export function loadTableReservations(tenantId: string): Promise<TableReservation[]> { return withTenantLock(tenantId, async () => { await syncPendingUnlocked(tenantId); const result = await request('GET', tenantId); if (result.ok && Array.isArray(result.body?.reservations)) { const canonical = result.body.reservations.map(rowToReservation); const merged = overlayPending(canonical, readOutbox(tenantId)); writeCache(tenantId, merged); return merged; } return overlayPending(readCache(tenantId), readOutbox(tenantId)); }); }
export function createTableReservation(tenantId: string, input: TableReservationInput): Promise<TableReservation> { return withTenantLock(tenantId, async () => { const timestamp = nowIso(); const reservation: TableReservation = { ...input, id: makeUuid(), tenantId, customerEmail: input.customerEmail?.trim() || undefined, status: input.status || 'CONFIRMED', notes: input.notes || '', arrivedAt: input.arrivedAt || null, seatedAt: input.seatedAt || null, createdAt: timestamp, updatedAt: timestamp }; const operation: OutboxOperation = { id: reservation.id, kind: 'create', record: reservation }; applyMutationToCache(tenantId, reservation); enqueue(tenantId, operation); const synced = await pushOperation(tenantId, operation); if (synced) { applyMutationToCache(tenantId, synced); return synced; } return reservation; }); }
export function updateTableReservation(tenantId: string, reservation: TableReservation): Promise<TableReservation> { return withTenantLock(tenantId, async () => { const updated = { ...reservation, tenantId, updatedAt: nowIso() }; const operation: OutboxOperation = { id: updated.id, kind: 'update', record: updated }; applyMutationToCache(tenantId, updated); const queued = enqueue(tenantId, operation); const synced = queued ? await pushOperation(tenantId, queued) : null; if (synced) { applyMutationToCache(tenantId, synced); return synced; } return updated; }); }
export function deleteTableReservation(tenantId: string, reservationId: string): Promise<void> { return withTenantLock(tenantId, async () => { const previous = readCache(tenantId); writeCache(tenantId, previous.filter(item => item.id !== reservationId)); const operation: OutboxOperation = { id: reservationId, kind: 'delete' }; const queued = enqueue(tenantId, operation); if (!queued) return; await pushOperation(tenantId, queued); }); }
export function syncPendingTableReservations(tenantId: string): Promise<void> { return withTenantLock(tenantId, () => syncPendingUnlocked(tenantId)); }
export function hasPendingTableReservationSync(tenantId: string): boolean { return readOutbox(tenantId).length > 0; }
export function subscribeToTableReservations(_tenantId: string, onChange: () => void): () => void { if (!token()) return () => undefined; const timer = window.setInterval(onChange, 30000); return () => window.clearInterval(timer); }
function applyMutationToCache(tenantId: string, reservation: TableReservation): void { writeCache(tenantId, [...readCache(tenantId).filter(item => item.id !== reservation.id), reservation]); }
export const tableReservationService = { load: loadTableReservations, create: createTableReservation, update: updateTableReservation, delete: deleteTableReservation, syncPending: syncPendingTableReservations, hasPendingSync: hasPendingTableReservationSync, subscribe: subscribeToTableReservations, isUuid };
export { ACTIVE_STATUSES };
