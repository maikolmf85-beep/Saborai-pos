import type { KDSOrder, Table, TableItem } from '../types';
import type { CashRegister, CashShift } from '../types/cashShift';
import { createTableAccountTransferFingerprint } from './tableAccountTransferFingerprint';

type TransferRegister = Pick<CashRegister, 'id' | 'branchCode' | 'isActive' | 'linkedZone' | 'linkedZones'>;
type TransferShift = Pick<CashShift, 'cashRegisterId' | 'linkedZone' | 'linkedZones' | 'status'>;
type TransferStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export interface TableAccountSnapshot {
  id: string;
  number: number;
  name: string;
  zone: string;
  seats: number;
  shape: Table['shape'];
  x: number;
  y: number;
  rotation: number;
}

export interface TableAccountTransferPayload {
  branchCode: string;
  orderNumber: string;
  sourceTable: TableAccountSnapshot;
  destinationTable: TableAccountSnapshot;
  fingerprint: string;
}

export interface TransferTableAccountResult {
  tables: Table[];
  sourceTable: Table;
  destinationTable: Table;
  kdsOrders: KDSOrder[];
}

export interface AuthoritativeActiveOrder {
  id: string;
  orderNumber: string;
  tableId: string;
  status: string;
  server: string;
  openedAt: string;
  items: TableItem[];
}

export interface AuthoritativeOperationalTable {
  id: string;
  branchId: string;
  number: number;
  name: string;
  zone: string;
  seats: number;
  status: Table['status'];
  activeOrder?: AuthoritativeActiveOrder;
}

export interface AuthoritativeTableState {
  branchId: string;
  tables: AuthoritativeOperationalTable[];
}

export interface TableAccountTransferIntent {
  tenantId: string;
  /** Optional only for legacy intents written before branch scoping was introduced. */
  branchId?: string;
  operationId: string;
  fingerprint: string;
  payload: TableAccountTransferPayload;
  status: 'PENDING_SERVER' | 'SERVER_CONFIRMED';
  dirty: boolean;
  sourceTableAfter: Table;
  destinationTableAfter: Table;
  createdAt: string;
  confirmedAt?: string;
}

const INTENT_LOG_PREFIX = 'saborai_table_account_transfer_intents:';

function isUuid(value: unknown): value is string {
  return typeof value === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export function getTransferableZonesForBranch(
  registers: TransferRegister[],
  shifts: TransferShift[],
  branchCode: string
): string[] {
  if (!branchCode) return [];
  const zones = new Set<string>();
  for (const shift of shifts) {
    if (shift.status !== 'OPEN' || !shift.cashRegisterId) continue;
    const register = registers.find(item => item.id === shift.cashRegisterId && item.isActive && item.branchCode === branchCode);
    if (!register) continue;
    const shiftZones = shift.linkedZones?.length
      ? shift.linkedZones
      : shift.linkedZone
        ? [shift.linkedZone]
        : register.linkedZones?.length
          ? register.linkedZones
          : register.linkedZone
            ? [register.linkedZone]
            : [];
    shiftZones.map(zone => zone.trim()).filter(Boolean).forEach(zone => zones.add(zone));
  }
  return [...zones];
}

function cloneTableItem(item: TableItem): TableItem {
  return {
    ...item,
    ...(item.recipeIngredients ? { recipeIngredients: item.recipeIngredients.map(ingredient => ({ ...ingredient })) } : {}),
    ...(item.selectedModifiers ? { selectedModifiers: item.selectedModifiers.map(modifier => ({ ...modifier })) } : {})
  };
}

export function transferTableAccount(
  tables: Table[],
  kdsOrders: KDSOrder[],
  sourceTableId: string,
  destinationTableId: string,
  transferableZones: readonly string[]
): TransferTableAccountResult | null {
  const source = tables.find(table => table.id === sourceTableId);
  const destination = tables.find(table => table.id === destinationTableId);
  const activeOrder = source?.activeOrder;
  if (
    !source || !destination || source.id === destination.id || !activeOrder
    || !activeOrder.orderNumber.trim() || !Array.isArray(activeOrder.items)
    || !['OCCUPIED', 'PRE_CHECK'].includes(source.status)
    || destination.status !== 'AVAILABLE' || destination.activeOrder
    || !transferableZones.includes(source.zone) || !transferableZones.includes(destination.zone)
  ) return null;

  const movedOrder = {
    ...activeOrder,
    // Printer progress is keyed by the original table/order pair. Keep it stable
    // so a move cannot make previously accepted kitchen/bar lines look new.
    printTrackingKey: activeOrder.printTrackingKey || `${source.id}:${activeOrder.orderNumber}`,
    subAccounts: (activeOrder.subAccounts || []).map(account => ({ ...account })),
    items: activeOrder.items.map(item => cloneTableItem(item))
  };
  const updatedSourceTable: Table = { ...source, status: 'AVAILABLE', activeOrder: undefined };
  const updatedDestinationTable: Table = { ...destination, status: source.status, activeOrder: movedOrder };
  const updatedTables = tables.map(table => table.id === source.id
    ? updatedSourceTable
    : table.id === destination.id ? updatedDestinationTable : table);

  const movedItemIds = new Set(movedOrder.items.map(item => item.id));
  // Update only the display location of already-created KDS tickets. Never
  // create a ticket here; handleSaveOrder remains the only dispatch path.
  const updatedKdsOrders = movedItemIds.size === 0 ? kdsOrders : kdsOrders.map(order =>
    order.items.some(item => item.id && movedItemIds.has(item.id))
      ? { ...order, tableNumber: destination.number, tableName: destination.name, server: movedOrder.server || order.server }
      : order
  );

  return {
    tables: updatedTables,
    sourceTable: updatedSourceTable,
    destinationTable: updatedDestinationTable,
    kdsOrders: updatedKdsOrders
  };
}

export function toTableAccountSnapshot(table: Table): TableAccountSnapshot {
  return {
    id: table.id,
    number: table.number,
    name: table.name,
    zone: table.zone,
    seats: table.seats,
    shape: table.shape,
    x: table.x,
    y: table.y,
    rotation: table.rotation || 0
  };
}

function transferAttemptKey(tenantId: string, orderNumber: string, sourceTableId: string, destinationTableId: string): string {
  return `saborai_pending_table_transfer:${encodeURIComponent(JSON.stringify([tenantId, orderNumber, sourceTableId, destinationTableId]))}`;
}

function intentLogKey(tenantId: string): string {
  return `${INTENT_LOG_PREFIX}${encodeURIComponent(tenantId)}`;
}

const memoryOperationIds = new Map<string, string>();
function resolveStorage(storage?: TransferStorage): TransferStorage | undefined {
  if (storage) return storage;
  try {
    return typeof globalThis.localStorage === 'undefined' ? undefined : globalThis.localStorage;
  } catch {
    return undefined;
  }
}

function requireStorage(storage?: TransferStorage): TransferStorage {
  const target = resolveStorage(storage);
  if (!target) throw new Error('No hay almacenamiento persistente para proteger el traslado antes de enviarlo.');
  return target;
}

export function getOrCreateTableTransferOperationId(
  tenantId: string,
  orderNumber: string,
  sourceTableId: string,
  destinationTableId: string,
  storage?: TransferStorage
): string {
  const key = transferAttemptKey(tenantId, orderNumber, sourceTableId, destinationTableId);
  const targetStorage = resolveStorage(storage);
  try {
    const existing = targetStorage?.getItem(key) || memoryOperationIds.get(key);
    if (existing) return existing;
  } catch {}
  const randomId = globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2);
  const operationId = `table_transfer_${Date.now()}_${randomId}`;
  memoryOperationIds.set(key, operationId);
  try {
    targetStorage?.setItem(key, operationId);
  } catch {}
  return operationId;
}

export function clearTableTransferOperationId(
  tenantId: string,
  orderNumber: string,
  sourceTableId: string,
  destinationTableId: string,
  storage?: TransferStorage
): void {
  const key = transferAttemptKey(tenantId, orderNumber, sourceTableId, destinationTableId);
  memoryOperationIds.delete(key);
  try {
    resolveStorage(storage)?.removeItem(key);
  } catch {}
}

export function readTableAccountTransferIntents(tenantId: string, storage?: TransferStorage): TableAccountTransferIntent[] {
  const target = resolveStorage(storage);
  if (!target) return [];
  const raw = target.getItem(intentLogKey(tenantId));
  if (!raw) return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error('El registro durable de traslados está dañado; no se puede habilitar el salón.');
  return parsed.filter((value): value is TableAccountTransferIntent => Boolean(
    value && typeof value === 'object'
    && (value.status === 'PENDING_SERVER' || value.status === 'SERVER_CONFIRMED')
    && typeof value.operationId === 'string'
    && typeof value.fingerprint === 'string'
    && value.payload && typeof value.payload === 'object'
    && value.sourceTableAfter && typeof value.sourceTableAfter === 'object'
    && value.destinationTableAfter && typeof value.destinationTableAfter === 'object'
  ));
}

function writeTableAccountTransferIntent(intent: TableAccountTransferIntent, storage?: TransferStorage): void {
  const target = requireStorage(storage);
  const intents = readTableAccountTransferIntents(intent.tenantId, target)
    .filter(existing => existing.operationId !== intent.operationId);
  intents.push(intent);
  target.setItem(intentLogKey(intent.tenantId), JSON.stringify(intents.slice(-50)));
}

function removeTableAccountTransferIntents(tenantId: string, operationIds: Set<string>, storage?: TransferStorage): void {
  if (operationIds.size === 0) return;
  const target = requireStorage(storage);
  const remaining = readTableAccountTransferIntents(tenantId, target)
    .filter(intent => !operationIds.has(intent.operationId));
  if (remaining.length > 0) target.setItem(intentLogKey(tenantId), JSON.stringify(remaining));
  else target.removeItem(intentLogKey(tenantId));
}

export interface ExecuteTableAccountTransferInput {
  tenantId: string;
  branchId: string;
  branchCode: string;
  tables: Table[];
  kdsOrders: KDSOrder[];
  sourceTableId: string;
  destinationTableId: string;
  transferableZones: readonly string[];
  storage?: TransferStorage;
  sync: (payload: TableAccountTransferPayload, operationId: string) => Promise<unknown>;
  persist: (result: TransferTableAccountResult) => Promise<void>;
}

function validateServerTransferConfirmation(
  value: unknown,
  payload: TableAccountTransferPayload,
  expectedBranchId: string
): { sourceStatus: Table['status']; destinationStatus: Table['status']; destinationName: string; destinationNumber: number } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('El servidor no devolvió una confirmación válida del traslado.');
  }
  const response = value as Record<string, any>;
  const state = response.authoritativeState;
  const rows = Array.isArray(state?.tables) ? state.tables : [];
  const source = rows.find((table: any) => table?.id === payload.sourceTable.id);
  const destination = rows.find((table: any) => table?.id === payload.destinationTable.id);
  const order = state?.order;
  if (response.orderNumber !== payload.orderNumber
    || state?.branchId !== expectedBranchId
    || response.sourceClientTableId !== payload.sourceTable.id
    || response.destinationClientTableId !== payload.destinationTable.id
    || response.payloadFingerprint !== payload.fingerprint
    || !source || source.number !== payload.sourceTable.number || source.status !== 'AVAILABLE'
    || !destination || destination.number !== payload.destinationTable.number
    || !['OCCUPIED', 'PRE_CHECK'].includes(destination.status)
    || typeof destination.name !== 'string'
    || !order || order.orderNumber !== payload.orderNumber || order.tableId !== payload.destinationTable.id) {
    throw new Error('La confirmación autoritativa del traslado no coincide con la operación solicitada.');
  }
  return {
    sourceStatus: source.status,
    destinationStatus: destination.status,
    destinationName: destination.name,
    destinationNumber: destination.number
  };
}

/** Sync first; persist a durable intent before the server call, then reconcile any local failure on startup. */
export async function executeTableAccountTransfer(input: ExecuteTableAccountTransferInput) {
  if (!isUuid(input.branchId)) throw new Error('No se pudo confirmar el UUID de la sucursal activa del turno.');
  const result = transferTableAccount(
    input.tables,
    input.kdsOrders,
    input.sourceTableId,
    input.destinationTableId,
    input.transferableZones
  );
  if (!result) throw new Error('La mesa origen o el destino cambiaron; actualiza el mapa antes de trasladar la cuenta.');
  if (!/^\d{3}$/.test(input.branchCode)) throw new Error('No se pudo confirmar la sucursal activa del turno.');
  const orderNumber = result.destinationTable.activeOrder!.orderNumber.trim();
  const operationId = getOrCreateTableTransferOperationId(
    input.tenantId, orderNumber, result.sourceTable.id, result.destinationTable.id, input.storage
  );
  const payloadWithoutFingerprint = {
    branchCode: input.branchCode.trim(),
    orderNumber,
    sourceTable: toTableAccountSnapshot(result.sourceTable),
    destinationTable: toTableAccountSnapshot(result.destinationTable)
  };
  const fingerprint = await createTableAccountTransferFingerprint({
    tenantId: input.tenantId,
    operationId,
    ...payloadWithoutFingerprint
  });
  const payload: TableAccountTransferPayload = { ...payloadWithoutFingerprint, fingerprint };
  const intent: TableAccountTransferIntent = {
    tenantId: input.tenantId,
    branchId: input.branchId,
    operationId,
    fingerprint,
    payload,
    status: 'PENDING_SERVER',
    dirty: true,
    sourceTableAfter: result.sourceTable,
    destinationTableAfter: result.destinationTable,
    createdAt: new Date().toISOString()
  };
  // If this write fails, fail closed: the server must not commit without a recoverable local intent.
  writeTableAccountTransferIntent(intent, input.storage);

  const serverConfirmation = await input.sync(payload, operationId);
  const confirmation = validateServerTransferConfirmation(serverConfirmation, payload, input.branchId);
  const confirmedSource: Table = { ...result.sourceTable, status: confirmation.sourceStatus };
  const confirmedDestination: Table = {
    ...result.destinationTable,
    name: confirmation.destinationName,
    number: confirmation.destinationNumber,
    status: confirmation.destinationStatus
  };
  const confirmedTables = result.tables.map(table => table.id === confirmedSource.id
    ? confirmedSource
    : table.id === confirmedDestination.id ? confirmedDestination : table);
  const movedItemIds = new Set((confirmedDestination.activeOrder?.items || []).map(item => item.id));
  const confirmedKdsOrders = movedItemIds.size === 0 ? result.kdsOrders : result.kdsOrders.map(order =>
    order.items.some(item => item.id && movedItemIds.has(item.id))
      ? { ...order, tableNumber: confirmedDestination.number, tableName: confirmedDestination.name }
      : order
  );
  const confirmedResult: TransferTableAccountResult = {
    tables: confirmedTables,
    sourceTable: confirmedSource,
    destinationTable: confirmedDestination,
    kdsOrders: confirmedKdsOrders
  };

  let intentWriteError: unknown;
  try {
    writeTableAccountTransferIntent({
      ...intent,
      status: 'SERVER_CONFIRMED',
      dirty: true,
      sourceTableAfter: confirmedSource,
      destinationTableAfter: confirmedDestination,
      confirmedAt: new Date().toISOString()
    }, input.storage);
  } catch (error) {
    // The durable PENDING_SERVER record remains and startup will inspect cloud state.
    intentWriteError = error;
  }

  let localPersistenceError: unknown;
  try {
    await input.persist(confirmedResult);
  } catch (error) {
    localPersistenceError = error;
  }

  let intentCleanupError: unknown;
  if (!localPersistenceError) {
    try {
      removeTableAccountTransferIntents(input.tenantId, new Set([operationId]), input.storage);
    } catch (error) {
      intentCleanupError = error;
    }
  }

  return {
    ...confirmedResult,
    operationId,
    localPersistenceError,
    reconciliationPending: Boolean(localPersistenceError || intentWriteError || intentCleanupError)
  };
}

function cloudOrderToActiveOrder(remote: AuthoritativeActiveOrder, existing?: Table['activeOrder']): NonNullable<Table['activeOrder']> {
  const remoteItems = Array.isArray(remote.items) ? remote.items : [];
  return {
    ...(existing || {}),
    orderNumber: remote.orderNumber,
    server: remote.server || existing?.server || 'Salonero',
    openedAt: remote.openedAt || existing?.openedAt || new Date().toISOString(),
    subAccounts: existing?.subAccounts || [],
    items: remoteItems.length > 0 ? remoteItems.map(cloneTableItem) : (existing?.items || []).map(cloneTableItem),
    ...(existing?.printTrackingKey ? { printTrackingKey: existing.printTrackingKey } : {})
  };
}

export function reconcileTableAccountTransferState(
  localTables: Table[],
  localKdsOrders: KDSOrder[],
  remoteState: AuthoritativeTableState,
  intents: TableAccountTransferIntent[] = []
): { tables: Table[]; kdsOrders: KDSOrder[]; resolvedOperationIds: string[] } {
  if (!remoteState || !Array.isArray(remoteState.tables)) {
    throw new Error('El servidor no devolvió un snapshot válido de mesas y órdenes activas.');
  }
  if (!isUuid(remoteState.branchId)
    || remoteState.tables.some(table => table.branchId !== remoteState.branchId)
    || intents.some(intent => intent.branchId !== remoteState.branchId)) {
    throw new Error('El snapshot o los intents no pertenecen a una única sucursal activa.');
  }
  const remoteById = new Map(remoteState.tables.map(table => [table.id, table]));
  const remoteTableIds = new Set(remoteById.keys());
  const fullOrderByNumber = new Map<string, NonNullable<Table['activeOrder']>>();
  localTables.forEach(table => {
    if (remoteTableIds.has(table.id) && table.activeOrder?.orderNumber) {
      fullOrderByNumber.set(table.activeOrder.orderNumber, table.activeOrder);
    }
  });
  intents.forEach(intent => {
    const plannedOrder = intent.destinationTableAfter.activeOrder;
    if (plannedOrder?.orderNumber) fullOrderByNumber.set(plannedOrder.orderNumber, plannedOrder);
  });

  const reconciledTables = localTables.map(table => {
    const remote = remoteById.get(table.id);
    if (!remote) return table;
    const order = remote.activeOrder
      ? cloudOrderToActiveOrder(remote.activeOrder, fullOrderByNumber.get(remote.activeOrder.orderNumber))
      : undefined;
    return {
      ...table,
      number: remote.number,
      name: remote.name,
      zone: remote.zone,
      seats: remote.seats,
      status: remote.status,
      activeOrder: order
    };
  });

  const nextById = new Map(reconciledTables.map(table => [table.id, table]));
  const itemToTable = new Map<string, Table>();
  reconciledTables.forEach(table => table.activeOrder?.items.forEach(item => itemToTable.set(item.id, table)));
  const reconciledKdsOrders = localKdsOrders.map(order => {
    const movedTable = order.items.map(item => item.id ? itemToTable.get(item.id) : undefined).find(Boolean);
    return movedTable
      ? { ...order, tableNumber: movedTable.number, tableName: movedTable.name, server: movedTable.activeOrder?.server || order.server }
      : order;
  });
  const resolvedOperationIds = intents
    .filter(intent => {
      const source = remoteById.get(intent.payload.sourceTable.id);
      const destination = remoteById.get(intent.payload.destinationTable.id);
      const expectedStatus = intent.destinationTableAfter.status;
      return Boolean(
        source && destination
        && source.status === 'AVAILABLE'
        && !source.activeOrder
        && destination.status === expectedStatus
        && destination.activeOrder?.orderNumber === intent.payload.orderNumber
        && destination.activeOrder?.tableId === intent.payload.destinationTable.id
      );
    })
    .map(intent => intent.operationId);
  // Keep this map construction explicit: it also guards against accidental duplicate IDs in the reconciled cache.
  if (nextById.size !== reconciledTables.length) throw new Error('El snapshot local contiene IDs de mesa duplicados.');
  return { tables: reconciledTables, kdsOrders: reconciledKdsOrders, resolvedOperationIds };
}

export interface ReconcileTableAccountTransfersInput {
  tenantId: string;
  branchId: string;
  tables: Table[];
  kdsOrders: KDSOrder[];
  storage?: TransferStorage;
  fetchAuthoritativeState: (tenantId: string, branchId: string) => Promise<AuthoritativeTableState>;
  retryTransfer?: (payload: TableAccountTransferPayload, operationId: string) => Promise<unknown>;
  persist: (tables: Table[], kdsOrders: KDSOrder[]) => Promise<void>;
}

export async function reconcileTableAccountTransfers(input: ReconcileTableAccountTransfersInput) {
  if (!isUuid(input.branchId)) throw new Error('No se pudo confirmar el UUID de la sucursal activa para reconciliar el salón.');
  const storedIntents = readTableAccountTransferIntents(input.tenantId, input.storage);
  if (storedIntents.some(intent => !isUuid(intent.branchId))) {
    throw new Error('Hay un traslado pendiente sin sucursal identificable; se conserva sin reintentar contra otra sucursal.');
  }
  const intents = storedIntents.filter(intent => intent.branchId === input.branchId);
  let remoteState = await input.fetchAuthoritativeState(input.tenantId, input.branchId);
  if (remoteState.branchId !== input.branchId) {
    throw new Error('El servidor devolvió un snapshot de otra sucursal; no se aplicaron cambios locales.');
  }
  if (input.retryTransfer && intents.length > 0) {
    const initial = reconcileTableAccountTransferState([], [], remoteState, intents);
    const resolved = new Set(initial.resolvedOperationIds);
    for (const intent of intents) {
      if (resolved.has(intent.operationId)) continue;
      try {
        // Reuse the original operation ID and full fingerprint. The RPC serializes
        // against an in-flight request and returns its prior result if already committed.
        await input.retryTransfer(intent.payload, intent.operationId);
      } catch {
        // A subsequent authoritative read decides whether it committed; ambiguity
        // must retain the intent and keep the floor gated.
      }
    }
    remoteState = await input.fetchAuthoritativeState(input.tenantId, input.branchId);
    if (remoteState.branchId !== input.branchId) {
      throw new Error('El servidor devolvió un snapshot de otra sucursal; no se aplicaron cambios locales.');
    }
  }
  const reconciled = reconcileTableAccountTransferState(input.tables, input.kdsOrders, remoteState, intents);
  const tablesChanged = JSON.stringify(reconciled.tables) !== JSON.stringify(input.tables);
  const kdsChanged = JSON.stringify(reconciled.kdsOrders) !== JSON.stringify(input.kdsOrders);
  if (tablesChanged || kdsChanged) await input.persist(reconciled.tables, reconciled.kdsOrders);

  const resolved = new Set(reconciled.resolvedOperationIds);
  if (resolved.size > 0) {
    removeTableAccountTransferIntents(input.tenantId, resolved, input.storage);
    intents.filter(intent => resolved.has(intent.operationId)).forEach(intent => {
      clearTableTransferOperationId(
        input.tenantId,
        intent.payload.orderNumber,
        intent.payload.sourceTable.id,
        intent.payload.destinationTable.id,
        input.storage
      );
    });
  }
  return { ...reconciled, pendingIntentCount: intents.length - resolved.size };
}
