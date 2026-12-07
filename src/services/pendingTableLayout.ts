import { tenantStorageKey } from './tenantStorage';
import { tableLayoutSignature, validateTableLayout } from './tableLayoutValidation';
import type { TableLayoutItem } from './tableLayoutValidation';

export interface PendingTableLayout {
  baseLayout: TableLayoutItem[];
  layout: TableLayoutItem[];
  savedAt: string;
}

type LayoutStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function resolveStorage(storage?: LayoutStorage | null): LayoutStorage | null {
  if (storage) return storage;
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function storageKey(tenantId: string): string | null {
  return tenantStorageKey('pending_table_layout', tenantId);
}

export function readPendingTableLayout(
  tenantId: string,
  storage?: LayoutStorage | null
): PendingTableLayout | null {
  const target = resolveStorage(storage);
  const key = storageKey(tenantId);
  if (!target || !key) return null;

  try {
    const raw = target.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const baseLayout = validateTableLayout(parsed.baseLayout);
    const layout = validateTableLayout(parsed.layout);
    if (parsed.version !== 1 || !baseLayout || !layout || typeof parsed.savedAt !== 'string') return null;
    return { baseLayout, layout, savedAt: parsed.savedAt };
  } catch {
    return null;
  }
}

/** Persist synchronously before the debounced cloud write; preserve the first base until acknowledged. */
export function persistPendingTableLayout(
  tenantId: string,
  baseLayout: unknown,
  layout: unknown,
  storage?: LayoutStorage | null,
  savedAt = new Date().toISOString()
): boolean {
  const target = resolveStorage(storage);
  const key = storageKey(tenantId);
  const validatedBase = validateTableLayout(baseLayout);
  const validatedLayout = validateTableLayout(layout);
  if (!target || !key || !validatedBase || !validatedLayout) return false;

  try {
    const previous = readPendingTableLayout(tenantId, target);
    target.setItem(key, JSON.stringify({
      version: 1,
      baseLayout: previous?.baseLayout || validatedBase,
      layout: validatedLayout,
      savedAt
    }));
    return true;
  } catch {
    return false;
  }
}

/** Clear only the exact local edit that the server has acknowledged. */
export function clearPendingTableLayout(
  tenantId: string,
  acknowledgedLayout: unknown,
  storage?: LayoutStorage | null
): boolean {
  const target = resolveStorage(storage);
  const key = storageKey(tenantId);
  const expected = validateTableLayout(acknowledgedLayout);
  if (!target || !key || !expected) return false;

  const pending = readPendingTableLayout(tenantId, target);
  if (!pending || tableLayoutSignature(pending.layout) !== tableLayoutSignature(expected)) return false;
  try {
    target.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

/** Overlay only changes made in the pending local edit onto a newer remote/snapshot layout. */
export function applyPendingTableLayout(
  baseLayout: readonly TableLayoutItem[],
  pendingLayout: readonly TableLayoutItem[],
  currentLayout: readonly TableLayoutItem[]
): TableLayoutItem[] {
  const base = new Map(baseLayout.map(item => [item.id, item]));
  const pending = new Map(pendingLayout.map(item => [item.id, item]));
  const current = new Map(currentLayout.map(item => [item.id, item]));
  const ids = [...new Set([...currentLayout, ...pendingLayout, ...baseLayout].map(item => item.id))];
  const result: TableLayoutItem[] = [];

  for (const id of ids) {
    const baseItem = base.get(id);
    const pendingItem = pending.get(id);
    const changedLocally = JSON.stringify(baseItem) !== JSON.stringify(pendingItem);
    const chosen = changedLocally ? pendingItem : current.get(id);
    if (chosen) result.push(chosen);
  }
  return result;
}

export function isPendingTableLayoutApplied(
  pending: PendingTableLayout,
  remoteLayout: readonly TableLayoutItem[]
): boolean {
  const base = new Map(pending.baseLayout.map(item => [item.id, item]));
  const desired = new Map(pending.layout.map(item => [item.id, item]));
  const remote = new Map(remoteLayout.map(item => [item.id, item]));
  const changedIds = new Set([...pending.baseLayout, ...pending.layout].map(item => item.id));

  for (const id of changedIds) {
    if (JSON.stringify(base.get(id)) === JSON.stringify(desired.get(id))) continue;
    if (JSON.stringify(desired.get(id)) !== JSON.stringify(remote.get(id))) return false;
  }
  return true;
}
