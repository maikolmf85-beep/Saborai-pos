import type { VercelRequest, VercelResponse } from '@vercel/node';
import { supabaseAdmin as supabase } from '../_utils/supabase.js';
import { handleOptions, requireAuth, requireRole, setCorsHeaders } from '../_utils/security.js';
import { cleanTenantZones, updateTenantZonesInSupabase } from '../_utils/tenantZones.js';
import { normalizeMenuModifiers, parseTaxRate, parseTaxRegime } from '../_utils/fiscalConfig.js';

function normalizeMenuCatalog(input: unknown, tenantId: string) {
  if (!Array.isArray(input) || input.length > 1000) return null;
  const rows: Record<string, unknown>[] = [];
  const seenIds = new Set<string>();
  for (const raw of input) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const item = raw as Record<string, unknown>;
    const externalId = typeof item.id === 'string' ? item.id.trim() : '';
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    const taxRate = parseTaxRate(item.taxRate);
    const price = typeof item.price === 'number' ? item.price : Number(item.price);
    const modifiers = normalizeMenuModifiers(item.modifiers);
    const hasControlCharacter = externalId.split('').some(character => character.charCodeAt(0) < 32);
    if (!externalId || externalId.length > 160 || hasControlCharacter
      || seenIds.has(externalId) || !name || name.length > 200 || taxRate === null
      || !Number.isFinite(price) || price < 0 || price > 999999999999.99 || modifiers === null) return null;
    seenIds.add(externalId);
    const station = item.station === 'Bar' || item.station === 'Postres' ? item.station : 'Cocina';
    rows.push({
      tenant_id: tenantId,
      branch_id: null,
      external_id: externalId,
      name,
      description: typeof item.description === 'string' ? item.description.slice(0, 1000) : '',
      price,
      tax_rate: taxRate,
      cabys_code: typeof item.cabysCode === 'string' && item.cabysCode.trim() ? item.cabysCode.trim().slice(0, 20) : null,
      station,
      is_available: item.available !== false,
      modifiers
    });
  }
  return rows;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  setCorsHeaders(req, res);
  if (handleOptions(req, res)) return;
  if (!['GET', 'PATCH', 'POST'].includes(req.method || '')) {
    return res.status(405).json({ error: 'Método no permitido.' });
  }

  const auth = await requireAuth(req, res);
  if (!auth) return;
  if (req.method !== 'GET' && !requireRole(auth, res, ['ADMIN'])) return;
  if (!auth.tenantId) return res.status(404).json({ error: 'Restaurante no encontrado.' });

  try {
    const { data: tenant, error: tenantError } = await supabase
      .from('tenants')
      .select('id, zones, tax_regime, include_service10_by_default, round_to_integer')
      .eq('id', auth.tenantId)
      .eq('user_id', auth.userId)
      .single();

    if (tenantError || !tenant) {
      return res.status(404).json({ error: 'Restaurante no encontrado.' });
    }

    if (req.method === 'GET') {
      const { data: menuItems, error: menuError } = await supabase
        .from('pos_menu_items')
        .select('external_id, tax_rate')
        .eq('tenant_id', tenant.id)
        .is('branch_id', null);
      if (menuError) throw new Error('No se pudo leer el catálogo fiscal del restaurante.');
      return res.status(200).json({
        success: true,
        zones: cleanTenantZones(tenant.zones) || [],
        fiscalSettings: {
          taxRegime: tenant.tax_regime,
          includeService10ByDefault: tenant.include_service10_by_default,
          roundToInteger: tenant.round_to_integer
        },
        menuTaxRates: (menuItems || []).map(item => ({ id: item.external_id, taxRate: Number(item.tax_rate) }))
      });
    }

    const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body))
      ? req.body as Record<string, unknown>
      : {};
    const updates: Record<string, unknown> = {};
    if (Object.prototype.hasOwnProperty.call(body, 'taxRegime')) {
      const regime = parseTaxRegime(body.taxRegime);
      if (!regime) return res.status(400).json({ error: 'El régimen tributario no es válido.' });
      updates.tax_regime = regime;
    }
    if (Object.prototype.hasOwnProperty.call(body, 'includeService10ByDefault')) {
      if (typeof body.includeService10ByDefault !== 'boolean') {
        return res.status(400).json({ error: 'La configuración de servicio 10% no es válida.' });
      }
      updates.include_service10_by_default = body.includeService10ByDefault;
    }
    if (Object.prototype.hasOwnProperty.call(body, 'roundToInteger')) {
      if (typeof body.roundToInteger !== 'boolean') {
        return res.status(400).json({ error: 'La configuración de redondeo no es válida.' });
      }
      updates.round_to_integer = body.roundToInteger;
    }
    if (Object.keys(updates).length > 0) {
      const { error } = await supabase
        .from('tenants')
        .update(updates)
        .eq('id', tenant.id)
        .eq('user_id', auth.userId);
      if (error) throw new Error('No se pudo guardar la configuración fiscal del restaurante.');
    }

    if (Object.prototype.hasOwnProperty.call(body, 'zones')) {
      const zones = cleanTenantZones(body.zones);
      if (!zones) return res.status(400).json({ error: 'La lista de salones es inválida.' });
      const { error } = await updateTenantZonesInSupabase(supabase, tenant.id, auth.userId, zones);
      if (error) throw new Error('No se pudieron guardar los salones.');
    }

    if (Object.prototype.hasOwnProperty.call(body, 'menuItems')) {
      const rows = normalizeMenuCatalog(body.menuItems, tenant.id);
      if (!rows) return res.status(400).json({ error: 'El catálogo de artículos o sus tasas IVA no son válidos.' });
      const catalogMode = body.catalogMode === 'initialize' ? 'initialize' : body.catalogMode === 'update' ? 'update' : null;
      if (!catalogMode) return res.status(400).json({ error: 'Falta indicar cómo sincronizar el catálogo.' });
      if (rows.length > 0) {
        const { error } = await supabase.from('pos_menu_items').upsert(rows, {
          onConflict: 'tenant_id,external_id',
          ignoreDuplicates: catalogMode === 'initialize'
        });
        if (error) throw new Error('No se pudo guardar el catálogo fiscal en el servidor.');
      }
    }

    const { data: savedTenant, error: savedTenantError } = await supabase
      .from('tenants')
      .select('id, zones, tax_regime, include_service10_by_default, round_to_integer')
      .eq('id', tenant.id)
      .eq('user_id', auth.userId)
      .single();
    if (savedTenantError || !savedTenant) throw new Error('No se pudo confirmar la configuración fiscal guardada.');
    const { data: savedMenuItems, error: savedMenuError } = await supabase
      .from('pos_menu_items')
      .select('external_id, tax_rate')
      .eq('tenant_id', tenant.id)
      .is('branch_id', null);
    if (savedMenuError) throw new Error('No se pudo confirmar el catálogo fiscal guardado.');
    return res.status(200).json({
      success: true,
      zones: cleanTenantZones(savedTenant.zones) || [],
      fiscalSettings: {
        taxRegime: savedTenant.tax_regime,
        includeService10ByDefault: savedTenant.include_service10_by_default,
        roundToInteger: savedTenant.round_to_integer
      },
      menuTaxRates: (savedMenuItems || []).map(item => ({ id: item.external_id, taxRate: Number(item.tax_rate) }))
    });
  } catch (error) {
    console.error('[Tenant Profile] Error manejando perfil fiscal:', error);
    return res.status(500).json({ error: error instanceof Error ? error.message : 'No se pudo guardar el perfil.' });
  }
}
