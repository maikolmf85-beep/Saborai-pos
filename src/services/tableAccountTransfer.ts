import type { KDSOrder, Table, TableItem } from '../types';
import type { CashRegister, CashShift } from '../types/cashShift';

type TransferRegister = Pick<CashRegister, 'id' | 'branchCode' | 'isActive' | 'linkedZone' | 'linkedZones'>;
type TransferShift = Pick<CashShift, 'cashRegisterId' | 'linkedZone' | 'linkedZones' | 'status'>;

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
}

export interface TransferTableAccountResult {
  tables: Table[];
  sourceTable: Table;
  destinationTable: Table;
  kdsOrders: KDSOrder[];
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

const memoryOperationIds = new Map<string, string>();
function resolveStorage(storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>) {
  if (storage) return storage;
  try {
    return typeof globalThis.localStorage === 'undefined' ? undefined : globalThis.localStorage;
  } catch {
    return undefined;
  }
}

export function getOrCreateTableTransferOperationId(
  tenantId: string,
  orderNumber: string,
  sourceTableId: string,
  destinationTableId: string,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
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
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
): void {
  const key = transferAttemptKey(tenantId, orderNumber, sourceTableId, destinationTableId);
  memoryOperationIds.delete(key);
  try {
    resolveStorage(storage)?.removeItem(key);
  } catch {}
}

export interface ExecuteTableAccountTransferInput {
  tenantId: string;
  branchCode: string;
  tables: Table[];
  kdsOrders: KDSOrder[];
  sourceTableId: string;
  destinationTableId: string;
  transferableZones: readonly string[];
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  sync: (payload: TableAccountTransferPayload, operationId: string) => Promise<unknown>;
  persist: (result: TransferTableAccountResult) => Promise<void>;
}

/** Sync first; leave local state untouched on network/validation failure. */
export async function executeTableAccountTransfer(input: ExecuteTableAccountTransferInput) {
  const result = transferTableAccount(
    input.tables,
    input.kdsOrders,
    input.sourceTableId,
    input.destinationTableId,
    input.transferableZones
  );
  if (!result) throw new Error('La mesa origen o el destino cambiaron; actualiza el mapa antes de trasladar la cuenta.');
  if (!/^\d{3}$/.test(input.branchCode)) throw new Error('No se pudo confirmar la sucursal activa del turno.');
  const orderNumber = result.destinationTable.activeOrder!.orderNumber;
  const operationId = getOrCreateTableTransferOperationId(
    input.tenantId, orderNumber, result.sourceTable.id, result.destinationTable.id, input.storage
  );
  const payload: TableAccountTransferPayload = {
    branchCode: input.branchCode,
    orderNumber,
    sourceTable: toTableAccountSnapshot(result.sourceTable),
    destinationTable: toTableAccountSnapshot(result.destinationTable)
  };
  await input.sync(payload, operationId);
  let localPersistenceError: unknown;
  try {
    await input.persist(result);
  } catch (error) {
    // The server has committed the move. Return that authoritative result so
    // callers can update memory/UI and report the local-copy failure accurately.
    localPersistenceError = error;
  }
  return { ...result, operationId, localPersistenceError };
}
