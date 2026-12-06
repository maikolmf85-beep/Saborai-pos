import type { OrderPrintDestinationProgress, OrderPrintStation, PendingOrderPrintBatch } from './orderPrintProgress';

export interface SharedOrderPrintProgress {
  state: OrderPrintDestinationProgress;
  version: number;
}

export type ClaimOrderPrintBatchResult = SharedOrderPrintProgress & {
  status: 'claimed' | 'conflict' | 'busy' | 'no_work';
  leaseToken?: string;
};

export type AcknowledgeOrderPrintBatchResult = SharedOrderPrintProgress & {
  status: 'acknowledged' | 'conflict';
};

export type ReleaseOrderPrintBatchResult = SharedOrderPrintProgress & {
  status: 'released' | 'conflict';
};

export interface OrderPrintProgressCoordinator {
  read(input: {
    tenantId: string;
    orderKey: string;
    station: OrderPrintStation;
    printerId: string;
    seedState: OrderPrintDestinationProgress;
  }): Promise<SharedOrderPrintProgress>;
  claim(input: {
    tenantId: string;
    orderKey: string;
    station: OrderPrintStation;
    printerId: string;
    expectedVersion: number;
    leaseToken: string;
    pendingBatch?: PendingOrderPrintBatch;
  }): Promise<ClaimOrderPrintBatchResult>;
  acknowledge(input: {
    tenantId: string;
    orderKey: string;
    station: OrderPrintStation;
    printerId: string;
    expectedVersion: number;
    leaseToken: string;
    printJobId: string;
  }): Promise<AcknowledgeOrderPrintBatchResult>;
  release(input: {
    tenantId: string;
    orderKey: string;
    station: OrderPrintStation;
    printerId: string;
    expectedVersion: number;
    leaseToken: string;
  }): Promise<ReleaseOrderPrintBatchResult>;
}

export class HttpOrderPrintProgressCoordinator implements OrderPrintProgressCoordinator {
  private readonly fetcher: typeof fetch;
  private readonly tokenReader: () => string | null;

  constructor(
    fetcher: typeof fetch = (...args) => fetch(...args),
    tokenReader: () => string | null = () =>
      typeof localStorage === 'undefined' ? null : localStorage.getItem('saborai_token')
  ) {
    this.fetcher = fetcher;
    this.tokenReader = tokenReader;
  }

  public read(input: Parameters<OrderPrintProgressCoordinator['read']>[0]): Promise<SharedOrderPrintProgress> {
    return this.send<SharedOrderPrintProgress>({ action: 'read', ...input });
  }

  public claim(input: Parameters<OrderPrintProgressCoordinator['claim']>[0]): Promise<ClaimOrderPrintBatchResult> {
    return this.send<ClaimOrderPrintBatchResult>({ action: 'claim', ...input });
  }

  public acknowledge(input: Parameters<OrderPrintProgressCoordinator['acknowledge']>[0]): Promise<AcknowledgeOrderPrintBatchResult> {
    return this.send<AcknowledgeOrderPrintBatchResult>({ action: 'acknowledge', ...input });
  }

  public release(input: Parameters<OrderPrintProgressCoordinator['release']>[0]): Promise<ReleaseOrderPrintBatchResult> {
    return this.send<ReleaseOrderPrintBatchResult>({ action: 'release', ...input });
  }

  private async send<T>(body: Record<string, unknown>): Promise<T> {
    const token = this.tokenReader();
    if (!token) throw new Error('No hay una sesión autenticada para coordinar impresiones entre terminales.');

    const response = await this.fetcher('/api/order-print-progress', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify(body)
    });
    const data = await response.json().catch(() => ({})) as Record<string, unknown>;
    if (!response.ok) {
      const message = typeof data.error === 'string' ? data.error : `No se pudo coordinar la comanda (HTTP ${response.status}).`;
      throw new Error(message);
    }
    return data as T;
  }
}
