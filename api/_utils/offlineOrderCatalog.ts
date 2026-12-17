import { effectiveTaxRate, parseTaxRate, resolveTrustedMenuLine, type TaxRegime } from './fiscalConfig.js';

export interface TrustedOfflineOrderItem {
  item: any;
  catalogItem: any;
  unitPrice: number;
  taxRate: number;
  selectedModifiers: unknown[];
}

/**
 * Load the authoritative catalog rows for an offline order and validate every
 * line against either the global catalog or the order's own branch catalog.
 */
export async function loadTrustedOfflineOrderItems(
  db: any,
  tenantId: string,
  branchId: string,
  items: any[],
  taxRegime: TaxRegime
): Promise<TrustedOfflineOrderItem[]> {
  const externalIds: string[] = items.map((item: any) => typeof item?.id === 'string' ? item.id.trim() : '');
  if (externalIds.some((id: string) => !id || id.length > 160)) {
    throw new Error('Una partida de la orden no tiene un identificador de menú válido.');
  }
  const uniqueIds = Array.from(new Set<string>(externalIds));
  const catalogResult = await db
    .from('pos_menu_items')
    .select('id, tenant_id, branch_id, external_id, name, price, tax_rate, modifiers, station')
    .eq('tenant_id', tenantId)
    .or(`branch_id.is.null,branch_id.eq.${branchId}`)
    .in('external_id', uniqueIds);
  if (catalogResult.error) throw new Error('No se pudo verificar el catálogo fiscal del restaurante.');

  const catalogByExternalId = new Map<string, any>();
  for (const row of catalogResult.data || []) {
    const rowTenantId = row?.tenant_id;
    const rowBranchId = row?.branch_id ?? null;
    if (rowTenantId !== tenantId || (rowBranchId !== null && rowBranchId !== branchId)) continue;
    const externalId = String(row.external_id ?? '');
    if (!externalId) continue;
    const existing = catalogByExternalId.get(externalId);
    // A branch-specific menu item is an authorized override of a global item.
    if (!existing || rowBranchId === branchId) catalogByExternalId.set(externalId, row);
  }

  if (uniqueIds.some(id => !catalogByExternalId.has(id))) {
    throw new Error('El artículo no está en el catálogo fiscal del servidor. Inicie sesión como administrador para sincronizar el menú y vuelva a intentar.');
  }

  return items.map((item: any) => {
    const catalogItem = catalogByExternalId.get(String(item.id).trim()) as any;
    const catalogRate = parseTaxRate(catalogItem.tax_rate);
    if (catalogRate === null) throw new Error('El catálogo del servidor contiene una tasa IVA no permitida.');
    const trustedLine = resolveTrustedMenuLine(catalogItem.price, catalogItem.modifiers, item.selectedModifiers);
    if (!trustedLine) throw new Error(`El precio o los modificadores de «${catalogItem.name}» no coinciden con el catálogo autorizado.`);
    return {
      item,
      catalogItem,
      unitPrice: trustedLine.unitPrice,
      taxRate: effectiveTaxRate(catalogRate, taxRegime),
      selectedModifiers: trustedLine.selectedModifiers
    };
  });
}
