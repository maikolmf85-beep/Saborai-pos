export type OrderPrintStation = 'cocina' | 'bar';

export interface OrderPrintLine {
  id?: string;
  name: string;
  quantity: number;
  notes?: string;
  modifiers?: string[];
  category?: string;
  station?: string;
  kdsStatus?: string;
  legacyBaseline?: boolean;
}

export interface OrderPrintReceipt {
  title?: string;
  subtitle?: string;
  orderNumber?: string | number;
  tableName?: string;
  waiterName?: string;
  date?: string;
  items: OrderPrintLine[];
}

export interface OrderPrintLineSnapshot {
  lineKey: string;
  fingerprint: string;
  quantity: number;
}

export interface PendingOrderPrintBatch {
  printJobId: string;
  receipt: OrderPrintReceipt;
  snapshots: OrderPrintLineSnapshot[];
}

export interface OrderPrintDestinationProgress {
  baselineEstablished: boolean;
  acknowledged: Record<string, OrderPrintLineSnapshot>;
  /** KDS-marked lines from orders that predate relay tracking; not relay-confirmed. */
  assumedLegacy: Record<string, OrderPrintLineSnapshot>;
  pendingBatch?: PendingOrderPrintBatch;
}

export interface OrderPrintProgress {
  version: 1;
  destinations: Record<string, OrderPrintDestinationProgress>;
}

export interface PlannedOrderPrintBatch {
  printJobId: string;
  items: OrderPrintLine[];
  snapshots: OrderPrintLineSnapshot[];
}

export function createEmptyOrderPrintProgress(): OrderPrintProgress {
  return { version: 1, destinations: {} };
}

export function orderPrintDestinationKey(orderKey: string, station: OrderPrintStation, printerId: string): string {
  return JSON.stringify([orderKey, station, printerId]);
}

export function orderPrintLineKey(line: OrderPrintLine): string {
  return line.id || `legacy_${hashText(lineFingerprint(line))}`;
}

export function lineFingerprint(line: OrderPrintLine): string {
  return JSON.stringify([
    line.name,
    line.notes || '',
    line.modifiers || [],
    line.category || '',
    line.station || ''
  ]);
}

export function initializeDestinationProgress(
  progress: OrderPrintProgress,
  destinationKey: string,
  existingLines: OrderPrintLine[]
): OrderPrintProgress {
  const current = progress.destinations[destinationKey];
  if (current?.baselineEstablished) return progress;

  const assumedLegacy: Record<string, OrderPrintLineSnapshot> = { ...(current?.assumedLegacy || {}) };
  for (const line of existingLines) {
    if (!line.legacyBaseline) continue;
    const lineKey = orderPrintLineKey(line);
    assumedLegacy[lineKey] = {
      lineKey,
      fingerprint: lineFingerprint(line),
      quantity: Math.max(0, Number(line.quantity) || 0)
    };
  }

  return {
    version: 1,
    destinations: {
      ...progress.destinations,
      [destinationKey]: {
        baselineEstablished: true,
        acknowledged: { ...(current?.acknowledged || {}) },
        assumedLegacy,
        pendingBatch: current?.pendingBatch
      }
    }
  };
}

export function planIncrementalOrderPrintBatch(
  orderKey: string,
  station: OrderPrintStation,
  printerId: string,
  lines: OrderPrintLine[],
  destination: OrderPrintDestinationProgress
): PlannedOrderPrintBatch | null {
  const items: OrderPrintLine[] = [];
  const snapshots: OrderPrintLineSnapshot[] = [];

  for (const line of lines) {
    const quantity = Math.max(0, Number(line.quantity) || 0);
    if (!quantity) continue;

    const lineKey = orderPrintLineKey(line);
    const fingerprint = lineFingerprint(line);
    const acknowledged = destination.acknowledged[lineKey];
    const assumed = destination.assumedLegacy[lineKey];
    const baselineQuantity = Math.max(
      acknowledged?.quantity || 0,
      assumed?.quantity || 0
    );
    const delta = Math.max(0, quantity - baselineQuantity);
    if (!delta) continue;

    items.push({ ...line, quantity: delta });
    snapshots.push({ lineKey, fingerprint, quantity });
  }

  if (items.length === 0) return null;

  const contentKey = snapshots
    .map(snapshot => `${snapshot.lineKey}:${snapshot.fingerprint}:${snapshot.quantity}`)
    .join('|');
  const printJobId = `order_${hashText(orderKey)}_${station}_${hashText(printerId)}_${hashText(contentKey)}`;
  return { printJobId, items, snapshots };
}

export function withPendingOrderPrintBatch(
  progress: OrderPrintProgress,
  destinationKey: string,
  batch: PendingOrderPrintBatch
): OrderPrintProgress {
  const destination = progress.destinations[destinationKey];
  if (!destination) return progress;
  return {
    version: 1,
    destinations: {
      ...progress.destinations,
      [destinationKey]: { ...destination, pendingBatch: batch }
    }
  };
}

export function acknowledgePendingOrderPrintBatch(
  progress: OrderPrintProgress,
  destinationKey: string,
  batch: PendingOrderPrintBatch
): OrderPrintProgress {
  const destination = progress.destinations[destinationKey];
  if (!destination) return progress;
  const acknowledged = { ...destination.acknowledged };
  for (const snapshot of batch.snapshots) {
    const previous = acknowledged[snapshot.lineKey];
    if (!previous || previous.fingerprint !== snapshot.fingerprint || previous.quantity < snapshot.quantity) {
      acknowledged[snapshot.lineKey] = snapshot;
    }
  }
  const { pendingBatch: _pendingBatch, ...withoutPending } = destination;
  return {
    version: 1,
    destinations: {
      ...progress.destinations,
      [destinationKey]: { ...withoutPending, acknowledged }
    }
  };
}

export async function runBeforeOrderExit<T>(options: {
  save: () => void | Promise<void>;
  dispatch: () => Promise<T>;
  navigate: () => void;
  onDispatchError?: (error: unknown) => void;
}): Promise<{ dispatched?: T; dispatchError?: unknown }> {
  await options.save();
  try {
    const dispatched = await options.dispatch();
    options.navigate();
    return { dispatched };
  } catch (dispatchError) {
    options.onDispatchError?.(dispatchError);
    options.navigate();
    return { dispatchError };
  }
}

export class InFlightPrintDeduplicator<T> {
  private readonly inFlight = new Map<string, Promise<T>>();

  public run(key: string, action: () => Promise<T>): Promise<T> {
    const existing = this.inFlight.get(key);
    if (existing) return existing;

    const request = Promise.resolve().then(action);
    this.inFlight.set(key, request);
    void request.finally(() => {
      if (this.inFlight.get(key) === request) this.inFlight.delete(key);
    }).catch(() => {});
    return request;
  }
}

function hashText(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}
