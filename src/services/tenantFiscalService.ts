import type { MenuItem, TaxRegime } from '../types';

export interface TenantFiscalSettings {
  taxRegime: TaxRegime;
  includeService10ByDefault: boolean;
  roundToInteger: boolean;
}

export interface ServerMenuTaxRate {
  id: string;
  taxRate: number;
}

export interface TenantFiscalProfile {
  fiscalSettings: TenantFiscalSettings;
  menuTaxRates: ServerMenuTaxRate[];
}

function getToken(): string {
  if (typeof localStorage === 'undefined') throw new Error('No hay una sesión autenticada.');
  const token = localStorage.getItem('saborai_token');
  if (!token) throw new Error('No hay una sesión autenticada.');
  return token;
}

async function requestProfile(method: 'GET' | 'PATCH', body?: Record<string, unknown>) {
  const response = await fetch('/api/tenant/profile', {
    method,
    headers: {
      Authorization: `Bearer ${getToken()}`,
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data?.success) {
    throw new Error(typeof data?.error === 'string' ? data.error : 'No se pudo guardar la configuración fiscal.');
  }
  return data;
}

export async function fetchTenantFiscalProfile(): Promise<TenantFiscalProfile> {
  const data = await requestProfile('GET');
  if (!data.fiscalSettings || !Array.isArray(data.menuTaxRates)) {
    throw new Error('El servidor devolvió una configuración fiscal incompleta.');
  }
  return {
    fiscalSettings: data.fiscalSettings as TenantFiscalSettings,
    menuTaxRates: data.menuTaxRates as ServerMenuTaxRate[]
  };
}

export async function saveTenantFiscalSettings(settings: Partial<TenantFiscalSettings>): Promise<TenantFiscalSettings> {
  const data = await requestProfile('PATCH', settings as Record<string, unknown>);
  if (!data.fiscalSettings) throw new Error('El servidor no confirmó la configuración fiscal.');
  return data.fiscalSettings as TenantFiscalSettings;
}

export async function syncTenantMenuCatalog(
  menuItems: MenuItem[],
  catalogMode: 'initialize' | 'update'
): Promise<ServerMenuTaxRate[]> {
  const data = await requestProfile('PATCH', {
    catalogMode,
    menuItems: menuItems.map(item => ({
      id: item.id,
      name: item.name,
      description: item.description,
      price: item.price,
      taxRate: item.taxRate,
      cabysCode: item.cabysCode,
      station: item.station,
      available: item.available,
      modifiers: (item as MenuItem & { modifiers?: unknown[] }).modifiers
    }))
  });
  return Array.isArray(data.menuTaxRates) ? data.menuTaxRates as ServerMenuTaxRate[] : [];
}
