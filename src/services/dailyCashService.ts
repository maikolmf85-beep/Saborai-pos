import { posCloudService } from './posCloudService';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type DailyCashSessionState = 'OPEN' | 'CLOSED';

export interface DailyCashSession {
  openingId: string;
  cashRegisterId: string;
  branchId: string;
  businessDate: string;
  timezone: string;
  openedAt: string;
  status: DailyCashSessionState;
  canClose: boolean;
  closedAt?: string;
  summary?: Record<string, unknown>;
}

export interface DailyCashStatus {
  session: DailyCashSession | null;
  currentBusinessDate: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function validateStatus(value: unknown): DailyCashStatus {
  if (!isRecord(value) || typeof value.currentBusinessDate !== 'string') {
    throw new Error('La respuesta del servidor para la caja diaria está incompleta.');
  }
  if (value.session === null) return { session: null, currentBusinessDate: value.currentBusinessDate };
  if (!isRecord(value.session)
    || typeof value.session.openingId !== 'string'
    || typeof value.session.cashRegisterId !== 'string'
    || typeof value.session.branchId !== 'string'
    || typeof value.session.businessDate !== 'string'
    || typeof value.session.timezone !== 'string'
    || typeof value.session.openedAt !== 'string'
    || (value.session.status !== 'OPEN' && value.session.status !== 'CLOSED')
    || typeof value.session.canClose !== 'boolean') {
    throw new Error('La sesión diaria recibida del servidor no es válida.');
  }
  return {
    currentBusinessDate: value.currentBusinessDate,
    session: value.session as unknown as DailyCashSession
  };
}

class DailyCashService {
  supportsRemoteTenant(tenantId: string): boolean {
    return UUID_PATTERN.test(tenantId);
  }

  private async call(
    action: 'DAILY_CASH_STATUS' | 'OPEN_DAILY_CASH' | 'CLOSE_DAILY_CASH',
    tenantId: string,
    registerId: string,
    branchId?: string,
    businessDate?: string
  ): Promise<DailyCashStatus> {
    if (!this.supportsRemoteTenant(tenantId)) {
      throw new Error('La caja diaria sincronizada requiere un restaurante conectado a la nube.');
    }
    if (!registerId.trim()) throw new Error('Selecciona una caja para continuar.');
    const payload: Record<string, unknown> = { registerId, branchId };
    if (businessDate) payload.businessDate = businessDate;
    const result = await posCloudService.syncOperation<unknown>(action, payload, tenantId);
    return validateStatus(result);
  }

  getStatus(tenantId: string, registerId: string, branchId?: string): Promise<DailyCashStatus> {
    return this.call('DAILY_CASH_STATUS', tenantId, registerId, branchId);
  }

  open(tenantId: string, registerId: string, branchId?: string): Promise<DailyCashStatus> {
    return this.call('OPEN_DAILY_CASH', tenantId, registerId, branchId);
  }

  close(tenantId: string, registerId: string, branchId: string, businessDate: string): Promise<DailyCashStatus> {
    return this.call('CLOSE_DAILY_CASH', tenantId, registerId, branchId, businessDate);
  }
}

export const dailyCashService = new DailyCashService();
