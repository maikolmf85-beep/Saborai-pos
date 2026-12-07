import type { VercelRequest, VercelResponse } from '@vercel/node';
import { randomUUID } from 'node:crypto';
import { supabaseAdmin } from './supabase.js';
import { handleOptions, requireAuth, requireRole, setCorsHeaders } from './security.js';
import { ROLE_PERMISSIONS } from './rolePermissions.js';
import { recordEmployeeCreditTransaction } from './employeeCredit.js';
import { mergeCreditEmployees, normalizeIndependentEmployeeName } from './employeeCreditEmployees.js';

const READ_ROLES = ['ADMIN', 'CAJERO', 'SALONERO_CAJA'] as const;
const TRANSACTION_PAGE_SIZE = 500;

function safeAmount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 999999999999.99) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function transactionType(value: unknown): 'CHARGE' | 'PAYMENT' | 'ADJUSTMENT' | 'VOID' {
  return value === 'PAYMENT' || value === 'ADJUSTMENT' || value === 'VOID' ? value : 'CHARGE';
}

export async function handleEmployeeCreditRequest(req: VercelRequest, res: VercelResponse) {
  setCorsHeaders(req, res);
  if (handleOptions(req, res)) return;
  if (!['GET', 'POST'].includes(req.method || '')) return res.status(405).json({ error: 'Método no permitido.' });

  const auth = await requireAuth(req, res);
  if (!auth) return;
  if (!auth.tenantId) return res.status(403).json({ error: 'La sesión no tiene un tenant asociado.' });

  if (req.method === 'GET') {
    if (!requireRole(auth, res, READ_ROLES)) return;
    const queryTenant = typeof req.query.tenantId === 'string' ? req.query.tenantId : undefined;
    const startAt = typeof req.query.startAt === 'string' ? req.query.startAt : undefined;
    const endAt = typeof req.query.endAt === 'string' ? req.query.endAt : undefined;
    const offsetText = typeof req.query.offset === 'string' ? req.query.offset : undefined;
    const offset = offsetText === undefined ? 0 : Number(offsetText);
    if (queryTenant && queryTenant !== auth.tenantId) {
      return res.status(403).json({ error: 'El tenant solicitado no coincide con la sesión.' });
    }
    const hasDateRange = startAt !== undefined || endAt !== undefined || offsetText !== undefined;
    if (hasDateRange) {
      const startTime = Date.parse(startAt || '');
      const endTime = Date.parse(endAt || '');
      if (!startAt || !endAt || !Number.isFinite(startTime) || !Number.isFinite(endTime) || startTime >= endTime
        || (offsetText !== undefined && (!/^\d+$/.test(offsetText) || !Number.isSafeInteger(offset) || offset > 500000))) {
        return res.status(400).json({ error: 'El rango o la página del historial no son válidos.' });
      }
    }

    const [employeesResult, accountsResult, transactionsResult] = await Promise.all([
      supabaseAdmin
        .from('pos_employees')
        .select('external_id, name, is_active')
        .eq('tenant_id', auth.tenantId)
        .order('name', { ascending: true })
        .limit(250),
      supabaseAdmin
        .from('pos_employee_credit_accounts')
        .select('employee_id, employee_name, status, balance, updated_at')
        .eq('tenant_id', auth.tenantId)
        .order('employee_name', { ascending: true })
        .limit(250),
      (() => {
        let query = supabaseAdmin
          .from('pos_employee_credit_transactions')
          .select('id, account_id, employee_id, transaction_type, amount, balance_after, order_id, reference, notes, idempotency_key, created_by, created_at')
          .eq('tenant_id', auth.tenantId);
        if (hasDateRange) query = query.gte('created_at', startAt!).lt('created_at', endAt!);
        query = query.order('created_at', { ascending: false });
        return hasDateRange
          ? query.range(offset, offset + TRANSACTION_PAGE_SIZE - 1)
          : query.limit(TRANSACTION_PAGE_SIZE);
      })()
    ]);

    if (employeesResult.error || accountsResult.error || transactionsResult.error) {
      console.error('[Employee Credit] No se pudo cargar el registro del tenant.');
      return res.status(503).json({ error: 'No se pudo cargar el registro de consumo. Verifica que la migración de crédito esté aplicada.' });
    }

    const employees = mergeCreditEmployees(employeesResult.data || [], accountsResult.data || []);
    const employeeNames = new Map(employees.map(employee => [employee.id, employee.name]));
    const accounts = (accountsResult.data || []).map((row: any) => ({
      employeeId: String(row.employee_id),
      employeeName: employeeNames.get(String(row.employee_id)) || String(row.employee_name || 'Colaborador'),
      status: String(row.status || 'ACTIVE'),
      balance: Number(row.balance || 0),
      updatedAt: String(row.updated_at || '')
    }));
    const accountNames = new Map(accounts.map((account: { employeeId: string; employeeName: string }) => [account.employeeId, account.employeeName]));
    const transactions = (transactionsResult.data || []).map((row: any) => ({
      id: String(row.id),
      accountId: String(row.account_id),
      employeeId: String(row.employee_id),
      employeeName: employeeNames.get(String(row.employee_id)) || accountNames.get(String(row.employee_id)) || 'Colaborador',
      type: transactionType(row.transaction_type),
      amount: Number(row.amount || 0),
      balanceAfter: Number(row.balance_after || 0),
      orderId: typeof row.order_id === 'string' ? row.order_id : undefined,
      orderNumber: typeof row.reference === 'string' && row.transaction_type === 'CHARGE' ? row.reference : undefined,
      reference: typeof row.reference === 'string' ? row.reference : undefined,
      notes: typeof row.notes === 'string' ? row.notes : undefined,
      idempotencyKey: String(row.idempotency_key || ''),
      createdBy: typeof row.created_by === 'string' ? row.created_by : undefined,
      createdAt: String(row.created_at || '')
    }));

    return res.status(200).json({ success: true, tenantId: auth.tenantId, accounts, employees, transactions, hasMoreTransactions: transactions.length === TRANSACTION_PAGE_SIZE });
  }

  const body = (req.body || {}) as Record<string, unknown>;
  if (body.action === 'add-employee') {
    if (!requireRole(auth, res, ['ADMIN'])) return;
    let employeeName: string;
    try {
      employeeName = normalizeIndependentEmployeeName(body.name);
    } catch (error: any) {
      return res.status(400).json({ error: error instanceof Error ? error.message : 'El nombre del funcionario es inválido.' });
    }
    const employeeId = `exec_${randomUUID()}`;
    const { data, error } = await supabaseAdmin
      .from('pos_employee_credit_accounts')
      .insert({
        tenant_id: auth.tenantId,
        employee_id: employeeId,
        employee_name: employeeName,
        status: 'ACTIVE',
        balance: 0
      })
      .select('employee_id, employee_name, status, balance, updated_at')
      .single();
    if (error || !data) {
      console.error('[Employee Credit] No se pudo crear el funcionario independiente.');
      return res.status(503).json({ error: 'No se pudo crear el funcionario de crédito.' });
    }
    return res.status(201).json({
      success: true,
      tenantId: auth.tenantId,
      employee: {
        id: String(data.employee_id),
        name: String(data.employee_name),
        active: String(data.status) === 'ACTIVE'
      },
      account: {
        employeeId: String(data.employee_id),
        employeeName: String(data.employee_name),
        status: String(data.status),
        balance: Number(data.balance || 0),
        updatedAt: String(data.updated_at || '')
      }
    });
  }

  if (!requireRole(auth, res, ROLE_PERMISSIONS.offlineSync.PAYMENT)) return;
  if (typeof body.tenantId === 'string' && body.tenantId !== auth.tenantId) {
    return res.status(403).json({ error: 'El tenant de la operación no coincide con la sesión.' });
  }
  const employeeId = typeof body.employeeId === 'string' ? body.employeeId.trim() : '';
  if (!employeeId || employeeId.length > 120) return res.status(400).json({ error: 'El colaborador no es válido.' });
  const amount = safeAmount(body.amount);
  if (!amount) return res.status(400).json({ error: 'El monto del abono debe ser mayor que cero.' });
  const clientKey = typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '';
  const containsControlCharacter = Array.from(clientKey).some(character => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127;
  });
  if (!clientKey || clientKey.length > 160 || containsControlCharacter) {
    return res.status(400).json({ error: 'La operación de abono no tiene una clave válida.' });
  }

  try {
    const operation = await recordEmployeeCreditTransaction(supabaseAdmin, {
      tenantId: auth.tenantId,
      employeeId,
      type: 'PAYMENT',
      amount,
      idempotencyKey: `employee-credit-payment:${clientKey}`,
      reference: typeof body.reference === 'string' ? body.reference.slice(0, 200) : null,
      createdBy: auth.userId
    });
    return res.status(200).json({
      success: true,
      tenantId: auth.tenantId,
      transaction: {
        accountId: operation.accountId,
        id: operation.transactionId,
        employeeId: operation.employeeId,
        employeeName: operation.employeeName,
        type: operation.type,
        amount: operation.amount,
        balanceAfter: operation.balanceAfter,
        reference: operation.reference,
        idempotencyKey: operation.idempotencyKey,
        createdAt: operation.createdAt,
        alreadyApplied: operation.alreadyApplied
      }
    });
  } catch (error: any) {
    const message = error instanceof Error ? error.message : 'No se pudo registrar el abono.';
    if (/saldo pendiente|abono supera/i.test(message)) return res.status(409).json({ error: message });
    if (/colaborador no existe|inactivo/i.test(message)) return res.status(404).json({ error: message });
    if (/inválid|válid/i.test(message)) return res.status(400).json({ error: message });
    console.error('[Employee Credit] No se pudo registrar el abono.');
    return res.status(503).json({ error: message });
  }
}
