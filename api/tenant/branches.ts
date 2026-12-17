import type { VercelRequest, VercelResponse } from '@vercel/node';
import { supabaseAdmin } from '../_utils/supabase.js';
import { ensureTenantBranch } from '../_utils/tenantBranches.js';
import { handleOptions, requireAuth, requireRole, setCorsHeaders } from '../_utils/security.js';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  setCorsHeaders(req, res);
  if (handleOptions(req, res)) return;
  if (req.method !== 'POST') return res.status(405).json({ error: 'Método no permitido.' });

  const auth = await requireAuth(req, res);
  if (!auth) return;
  if (!requireRole(auth, res, ['ADMIN'])) return;
  if (!auth.tenantId) return res.status(404).json({ error: 'Restaurante no encontrado.' });

  try {
    const body = req.body && typeof req.body === 'object' ? req.body as { branchCode?: unknown } : {};
    const branch = await ensureTenantBranch(supabaseAdmin, auth.tenantId, body.branchCode);
    return res.status(200).json({ success: true, branch });
  } catch (error) {
    console.error('[Tenant Branches] No se pudo resolver la sucursal principal:', error);
    return res.status(500).json({ error: 'No se pudo crear la sucursal principal.' });
  }
}
