// IndexedDB Native Service for Offline-First POS Operation in Costa Rica

const DB_NAME = 'saborai_pos_local_db';
const DB_VERSION = 3;

export interface TenantOfflineSnapshot {
  tenantId: string;
  version: 1;
  updatedAt: string;
  tenant: any;
  menuItems: any[];
  tables: any[];
  tableLayoutBase?: any[];
  staff: any[];
  kdsOrders: any[];
}

export interface OfflineSyncQueueItem {
  id: string;
  action: 'CREATE_ORDER' | 'UPDATE_TABLE' | 'EMIT_INVOICE' | 'DEDUCT_INVENTORY' | 'PAYMENT';
  payload: any;
  timestamp: string;
  tenantId?: string;
  actorUserId?: string;
  actorEmployeeId?: string | null;
  synced: boolean;
  status?: 'PENDING' | 'PROCESSING' | 'SYNCED' | 'FAILED';
  attemptCount?: number;
  nextAttemptAt?: string;
  lastError?: string;
  serverResult?: unknown;
  dependsOnOperationId?: string;
  description: string;
}

const SYNC_ACTION_PRIORITY: Record<OfflineSyncQueueItem['action'], number> = {
  CREATE_ORDER: 0,
  UPDATE_TABLE: 1,
  PAYMENT: 2,
  DEDUCT_INVENTORY: 3,
  EMIT_INVOICE: 4
};

export function filterPendingItemsForTenant(items: OfflineSyncQueueItem[], tenantId: string): OfflineSyncQueueItem[] {
  if (!tenantId) return [];
  const tenantItems = items.filter(item => item.tenantId === tenantId);
  const latestUpdateByOrder = new Map<string, OfflineSyncQueueItem>();
  tenantItems.forEach(candidate => {
    if (candidate.action !== 'UPDATE_TABLE') return;
    const orderNumber = typeof candidate.payload?.activeOrder?.orderNumber === 'string'
      ? candidate.payload.activeOrder.orderNumber.trim()
      : '';
    if (!orderNumber) return;
    const existing = latestUpdateByOrder.get(orderNumber);
    if (!existing || candidate.timestamp.localeCompare(existing.timestamp) > 0
      || (candidate.timestamp === existing.timestamp && candidate.id.localeCompare(existing.id) > 0)) {
      latestUpdateByOrder.set(orderNumber, candidate);
    }
  });

  const pendingItems = tenantItems.filter(item => item.status !== 'SYNCED' && !item.synced);
  const latestPendingUpdateByOrder = new Map<string, OfflineSyncQueueItem>();
  pendingItems.forEach(candidate => {
    if (candidate.action !== 'UPDATE_TABLE') return;
    const orderNumber = typeof candidate.payload?.activeOrder?.orderNumber === 'string'
      ? candidate.payload.activeOrder.orderNumber.trim()
      : '';
    if (!orderNumber) return;
    const existing = latestPendingUpdateByOrder.get(orderNumber);
    if (!existing || candidate.timestamp.localeCompare(existing.timestamp) > 0
      || (candidate.timestamp === existing.timestamp && candidate.id.localeCompare(existing.id) > 0)) {
      latestPendingUpdateByOrder.set(orderNumber, candidate);
    }
  });

  const orderedItems = pendingItems.map(item => {
    if (item.action !== 'PAYMENT') return item;
    const orderNumber = typeof item.payload?.orderNumber === 'string' ? item.payload.orderNumber.trim() : '';
    if (!orderNumber) return item;
    const matchingUpdate = latestPendingUpdateByOrder.get(orderNumber) || latestUpdateByOrder.get(orderNumber);
    return matchingUpdate ? { ...item, dependsOnOperationId: matchingUpdate.id } : item;
  });

  orderedItems.sort((a, b) => a.timestamp.localeCompare(b.timestamp) || SYNC_ACTION_PRIORITY[a.action] - SYNC_ACTION_PRIORITY[b.action]);
  for (let index = 0; index < orderedItems.length; index += 1) {
    const item = orderedItems[index];
    if (item.action !== 'PAYMENT') continue;
    const orderNumber = typeof item.payload?.orderNumber === 'string' ? item.payload.orderNumber.trim() : '';
    if (!orderNumber) continue;
    const updatesAfterPayment = orderedItems.filter(candidate => {
      if (candidate.action !== 'UPDATE_TABLE') return false;
      const candidateOrderNumber = typeof candidate.payload?.activeOrder?.orderNumber === 'string'
        ? candidate.payload.activeOrder.orderNumber.trim()
        : '';
      return candidateOrderNumber === orderNumber && orderedItems.indexOf(candidate) > index;
    });
    if (updatesAfterPayment.length === 0) continue;

    const updateIds = new Set(updatesAfterPayment.map(update => update.id));
    const updatesToMove = orderedItems.filter(candidate => updateIds.has(candidate.id));
    for (let candidateIndex = orderedItems.length - 1; candidateIndex >= 0; candidateIndex -= 1) {
      if (updateIds.has(orderedItems[candidateIndex].id)) orderedItems.splice(candidateIndex, 1);
    }
    const paymentIndex = orderedItems.findIndex(candidate => candidate.id === item.id);
    orderedItems.splice(paymentIndex, 0, ...updatesToMove);
    index = orderedItems.findIndex(candidate => candidate.id === item.id);
  }
  return orderedItems;
}

export class SaboraiLocalDB {
  private db: IDBDatabase | null = null;
  private isSimulatedOffline: boolean = false;
  private activeTenantId: string | null = null;
  private networkListenersReady: boolean = false;
  private syncInFlight: boolean = false;
  private listeners: ((isOnline: boolean, pendingCount: number) => void)[] = [];

  async init(): Promise<void> {
    if (typeof window === 'undefined' || !window.indexedDB) return;

    return new Promise((resolve) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = (event) => {
        const db = (event.target as IDBOpenDBRequest).result;

        if (!db.objectStoreNames.contains('tables')) {
          db.createObjectStore('tables', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('menu_items')) {
          db.createObjectStore('menu_items', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('invoices')) {
          db.createObjectStore('invoices', { keyPath: 'clave50Digitos' });
        }
        if (!db.objectStoreNames.contains('sync_queue')) {
          db.createObjectStore('sync_queue', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('tenant_snapshots')) {
          db.createObjectStore('tenant_snapshots', { keyPath: 'tenantId' });
        }
      };

      request.onsuccess = (event) => {
        this.db = (event.target as IDBOpenDBRequest).result;
        this.setupNetworkListeners();
        resolve();
      };

      request.onerror = (event) => {
        console.warn('Could not open IndexedDB, falling back to local memory storage:', (event.target as IDBOpenDBRequest).error);
        resolve();
      };
    });
  }

  private setupNetworkListeners() {
    if (this.networkListenersReady) return;
    this.networkListenersReady = true;
    window.addEventListener('online', () => this.handleNetworkChange());
    window.addEventListener('offline', () => this.handleNetworkChange());
  }

  setActiveTenantId(tenantId: string): void {
    this.activeTenantId = tenantId;
    void this.notifyActiveTenantCount();
  }

  private async handleNetworkChange() {
    await this.notifyActiveTenantCount();
  }

  isOnline(): boolean {
    if (this.isSimulatedOffline) return false;
    return typeof navigator !== 'undefined' ? navigator.onLine : true;
  }

  async toggleSimulatedOffline(): Promise<boolean> {
    this.isSimulatedOffline = !this.isSimulatedOffline;
    const online = this.isOnline();
    await this.notifyActiveTenantCount();
    return online;
  }

  subscribe(listener: (isOnline: boolean, pendingCount: number) => void): () => void {
    this.listeners.push(listener);
    const tenantId = this.activeTenantId ?? '';
    this.getPendingCount(tenantId).then(count => {
      if (this.activeTenantId === tenantId) listener(this.isOnline(), count);
    });
    return () => {
      this.listeners = this.listeners.filter(l => l !== listener);
    };
  }

  private notify(isOnline: boolean, pendingCount: number) {
    this.listeners.forEach(fn => fn(isOnline, pendingCount));
  }

  private async notifyActiveTenantCount(): Promise<void> {
    const tenantId = this.activeTenantId ?? '';
    const count = await this.getPendingCount(tenantId);
    if (this.activeTenantId === tenantId) this.notify(this.isOnline(), count);
  }

  async saveItem(storeName: string, item: any): Promise<void> {
    const itemKey = item.id || item.clave50Digitos || item.tenantId;
    if (!this.db) await this.init();
    if (!this.db) {
      try {
        if (!itemKey) throw new Error(`No se encontró una clave para ${storeName}.`);
        localStorage.setItem(`saborai_${storeName}_${itemKey}`, JSON.stringify(item));
      } catch {}
      return;
    }

    return new Promise((resolve) => {
      try {
        const tx = this.db!.transaction(storeName, 'readwrite');
        const store = tx.objectStore(storeName);
        store.put(item);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  /** Persist a group of rows in one IndexedDB transaction; reject on any failure. */
  async saveItemsAtomically(storeName: string, items: any[]): Promise<void> {
    if (!Array.isArray(items) || items.length === 0) return;
    if (!this.db) await this.init();
    if (!this.db) {
      const entries = items.map(item => {
        const itemKey = item?.id || item?.clave50Digitos || item?.tenantId;
        if (!itemKey) throw new Error(`No se encontró una clave para ${storeName}.`);
        return [`saborai_${storeName}_${itemKey}`, JSON.stringify(item)] as const;
      });
      const previous = new Map<string, string | null>();
      try {
        for (const [key] of entries) previous.set(key, localStorage.getItem(key));
        for (const [key, value] of entries) localStorage.setItem(key, value);
      } catch (error) {
        for (const [key, value] of previous) {
          try {
            if (value === null) localStorage.removeItem(key);
            else localStorage.setItem(key, value);
          } catch {}
        }
        throw error;
      }
      return;
    }

    return new Promise((resolve, reject) => {
      let tx: IDBTransaction;
      try {
        tx = this.db!.transaction(storeName, 'readwrite');
        const store = tx.objectStore(storeName);
        items.forEach(item => store.put(item));
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error(`No se pudieron guardar juntas las filas de ${storeName}.`));
        tx.onabort = () => reject(tx.error || new Error(`Se canceló el guardado atómico de ${storeName}.`));
      } catch (error) {
        reject(error);
      }
    });
  }

  async getAllItems<T>(storeName: string): Promise<T[]> {
    if (!this.db) await this.init();
    if (!this.db) {
      const prefix = `saborai_${storeName}_`;
      const items: T[] = [];
      try {
        for (let index = 0; index < localStorage.length; index += 1) {
          const key = localStorage.key(index);
          if (!key?.startsWith(prefix)) continue;
          const raw = localStorage.getItem(key);
          if (raw) items.push(JSON.parse(raw) as T);
        }
      } catch {}
      return items;
    }

    return new Promise((resolve) => {
      try {
        const tx = this.db!.transaction(storeName, 'readonly');
        const store = tx.objectStore(storeName);
        const req = store.getAll();
        req.onsuccess = () => resolve(req.result as T[]);
        req.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });
  }

  async enqueueOfflineAction(action: OfflineSyncQueueItem['action'], payload: any, description?: string, tenantId?: string, stableOperationId?: string, dependsOnOperationId?: string): Promise<void> {
    const operationId = stableOperationId || `sync_${Date.now()}_${globalThis.crypto?.randomUUID?.() || Math.random().toString(36).substring(2, 10)}`;
    const actorUserId = typeof localStorage !== 'undefined' ? localStorage.getItem('saborai_account_user_id') || undefined : undefined;
    const actorEmployeeId = typeof localStorage !== 'undefined' ? localStorage.getItem('saborai_employee_id') : null;
    const item: OfflineSyncQueueItem = {
      id: operationId,
      action,
      payload,
      timestamp: new Date().toISOString(),
      tenantId: tenantId || (typeof localStorage !== 'undefined' ? localStorage.getItem('saborai_active_tenant_id') || undefined : undefined),
      actorUserId,
      actorEmployeeId,
      synced: false,
      status: 'PENDING',
      attemptCount: 0,
      ...(action === 'PAYMENT' && dependsOnOperationId ? { dependsOnOperationId } : {}),
      description: description || `Operación ${action} almacenada en memoria local`
    };

    await this.saveItem('sync_queue', item);
    await this.notifyActiveTenantCount();
  }

  async saveTenantSnapshot(snapshot: TenantOfflineSnapshot): Promise<void> {
    if (!snapshot.tenantId) return;
    const safeTenant = snapshot.tenant
      ? {
          ...snapshot.tenant,
          haciendaConfig: snapshot.tenant.haciendaConfig
            ? {
                ...snapshot.tenant.haciendaConfig,
                atvPassword: undefined,
                pinP12: undefined,
                p12Base64: undefined
              }
            : undefined
        }
      : null;
    const safeSnapshot: TenantOfflineSnapshot = {
      ...snapshot,
      tenant: safeTenant
    };

    await this.saveItem('tenant_snapshots', safeSnapshot);
  }

  async getTenantSnapshot(tenantId: string): Promise<TenantOfflineSnapshot | null> {
    if (!tenantId) return null;
    if (!this.db) await this.init();
    if (!this.db) {
      try {
        const raw = localStorage.getItem(`saborai_tenant_snapshots_${tenantId}`);
        return raw ? JSON.parse(raw) as TenantOfflineSnapshot : null;
      } catch {
        return null;
      }
    }

    return new Promise((resolve) => {
      try {
        const tx = this.db!.transaction('tenant_snapshots', 'readonly');
        const request = tx.objectStore('tenant_snapshots').get(tenantId);
        request.onsuccess = () => resolve((request.result as TenantOfflineSnapshot | undefined) || null);
        request.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async getPendingCount(tenantId = this.activeTenantId ?? ''): Promise<number> {
    if (!tenantId) return 0;
    const all = await this.getAllItems<OfflineSyncQueueItem>('sync_queue');
    return filterPendingItemsForTenant(all, tenantId).length;
  }

  async getPendingItems(tenantId = this.activeTenantId ?? ''): Promise<OfflineSyncQueueItem[]> {
    if (!tenantId) return [];
    const all = await this.getAllItems<OfflineSyncQueueItem>('sync_queue');
    return filterPendingItemsForTenant(all, tenantId);
  }

  private async updateQueueItem(item: OfflineSyncQueueItem): Promise<void> {
    await this.saveItem('sync_queue', item);
  }

  private async markFailed(item: OfflineSyncQueueItem, message: string): Promise<OfflineSyncQueueItem> {
    const attemptCount = (item.attemptCount || 0) + 1;
    const delayMs = Math.min(15 * 60 * 1000, 2 ** Math.min(attemptCount, 8) * 1000);
    const failedItem: OfflineSyncQueueItem = {
      ...item,
      status: 'FAILED',
      synced: false,
      attemptCount,
      nextAttemptAt: new Date(Date.now() + delayMs).toISOString(),
      lastError: message
    };
    await this.updateQueueItem(failedItem);
    return failedItem;
  }

  async syncAllPending(tenantId = this.activeTenantId ?? ''): Promise<{ syncedCount: number; failedCount: number; remainingCount: number }> {
    if (!tenantId) return { syncedCount: 0, failedCount: 0, remainingCount: 0 };
    if (this.syncInFlight) {
      return { syncedCount: 0, failedCount: 0, remainingCount: await this.getPendingCount(tenantId) };
    }
    this.syncInFlight = true;
    const queueItems = await this.getAllItems<OfflineSyncQueueItem>('sync_queue');
    const pending = filterPendingItemsForTenant(queueItems, tenantId);
    const queueById = new Map(
      queueItems.filter(item => item.tenantId === tenantId).map(item => [item.id, item] as const)
    );
    pending.forEach(item => queueById.set(item.id, item));
    if (!this.isOnline() || pending.length === 0) {
      this.syncInFlight = false;
      return { syncedCount: 0, failedCount: 0, remainingCount: pending.length };
    }

    const token = typeof localStorage !== 'undefined' ? localStorage.getItem('saborai_token') : null;
    const accountUserId = typeof localStorage !== 'undefined' ? localStorage.getItem('saborai_account_user_id') : null;
    const employeeId = typeof localStorage !== 'undefined' ? localStorage.getItem('saborai_employee_id') : null;
    const activeTenantId = typeof localStorage !== 'undefined' ? localStorage.getItem('saborai_active_tenant_id') : null;
    if (!token || !accountUserId) {
      for (const item of pending) await this.markFailed(item, 'No hay una sesión autenticada que permita verificar la identidad original.');
      const remainingCount = await this.getPendingCount(tenantId);
      await this.notifyActiveTenantCount();
      this.syncInFlight = false;
      return { syncedCount: 0, failedCount: pending.length, remainingCount };
    }

    let syncedCount = 0;
    let failedCount = 0;
    for (const originalItem of pending) {
      if (!originalItem.actorUserId || !originalItem.tenantId) {
        const failedItem: OfflineSyncQueueItem = {
          ...originalItem,
          status: 'FAILED',
          synced: false,
          lastError: 'No se puede verificar el tenant o la identidad original de esta operación. Se conserva localmente y no se enviará automáticamente.'
        };
        await this.updateQueueItem(failedItem);
        queueById.set(failedItem.id, failedItem);
        failedCount += 1;
        continue;
      }
      if (originalItem.actorUserId !== accountUserId
        || (originalItem.actorEmployeeId || null) !== (employeeId || null)
        || originalItem.tenantId !== activeTenantId) continue;

      if (originalItem.action === 'PAYMENT') {
        const dependency = originalItem.dependsOnOperationId
          ? queueById.get(originalItem.dependsOnOperationId)
          : undefined;
        const dependencyResult = dependency?.serverResult as { orderId?: unknown } | undefined;
        const paymentOrderNumber = typeof originalItem.payload?.orderNumber === 'string'
          ? originalItem.payload.orderNumber.trim()
          : '';
        const latestQueueSnapshot = await this.getAllItems<OfflineSyncQueueItem>('sync_queue');
        const hasUnresolvedOrderUpdate = latestQueueSnapshot.some(candidate => {
          if (candidate.action !== 'UPDATE_TABLE' || candidate.tenantId !== tenantId
            || candidate.status === 'SYNCED' || candidate.synced) return false;
          const candidateOrderNumber = typeof candidate.payload?.activeOrder?.orderNumber === 'string'
            ? candidate.payload.activeOrder.orderNumber.trim()
            : '';
          return paymentOrderNumber.length > 0 && candidateOrderNumber === paymentOrderNumber;
        });
        if (hasUnresolvedOrderUpdate) {
          const blockedItem: OfflineSyncQueueItem = {
            ...originalItem,
            status: 'PENDING',
            synced: false,
            nextAttemptAt: undefined,
            lastError: 'Cobro retenido: hay una actualización de la comanda pendiente; no se envió el pago.'
          };
          await this.updateQueueItem(blockedItem);
          queueById.set(blockedItem.id, blockedItem);
          continue;
        }
        const dependencyOrderNumber = typeof dependency?.payload?.activeOrder?.orderNumber === 'string'
          ? dependency.payload.activeOrder.orderNumber.trim()
          : '';
        const orderConfirmed = dependency?.action === 'UPDATE_TABLE'
          && dependency.tenantId === tenantId
          && dependency.status === 'SYNCED'
          && paymentOrderNumber.length > 0
          && dependencyOrderNumber === paymentOrderNumber
          && typeof dependencyResult?.orderId === 'string'
          && dependencyResult.orderId.length > 0;

        if (!orderConfirmed) {
          const reason = !originalItem.dependsOnOperationId
            ? 'Cobro retenido: no se encontró una operación de comanda asociada; no se envió el pago.'
            : !dependency
              ? 'Cobro retenido: no se encontró la operación de comanda requerida; no se envió el pago.'
              : 'Cobro retenido: la comanda aún no está confirmada en la nube. No se envió el pago.';
          const blockedItem: OfflineSyncQueueItem = {
            ...originalItem,
            status: 'PENDING',
            synced: false,
            nextAttemptAt: undefined,
            lastError: reason
          };
          await this.updateQueueItem(blockedItem);
          queueById.set(blockedItem.id, blockedItem);
          continue;
        }
      }

      if (originalItem.nextAttemptAt && new Date(originalItem.nextAttemptAt).getTime() > Date.now()) continue;

      const processingItem: OfflineSyncQueueItem = {
        ...originalItem,
        status: 'PROCESSING',
        nextAttemptAt: undefined,
        lastError: undefined
      };
      await this.updateQueueItem(processingItem);
      queueById.set(processingItem.id, processingItem);
      try {
        const response = await fetch('/api/offline/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            operationId: processingItem.id,
            tenantId: processingItem.tenantId,
            action: processingItem.action,
            actorUserId: processingItem.actorUserId,
            actorEmployeeId: processingItem.actorEmployeeId || null,
            payload: processingItem.payload,
            occurredAt: processingItem.timestamp
          })
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || `Error HTTP ${response.status}`);

        const syncedItem: OfflineSyncQueueItem = {
          ...processingItem,
          status: 'SYNCED',
          synced: true,
          serverResult: data.result,
          lastError: undefined,
          nextAttemptAt: undefined
        };
        await this.updateQueueItem(syncedItem);
        queueById.set(syncedItem.id, syncedItem);
        syncedCount += 1;
      } catch (error: any) {
        const failedItem = await this.markFailed(processingItem, error?.message || 'No se pudo sincronizar la operación.');
        queueById.set(failedItem.id, failedItem);
        failedCount += 1;
      }
    }

    const remainingCount = await this.getPendingCount(tenantId);
    await this.notifyActiveTenantCount();
    this.syncInFlight = false;
    return { syncedCount, failedCount, remainingCount };
  }
}

export const localDB = new SaboraiLocalDB();
