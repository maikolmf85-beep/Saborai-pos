import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { normalizeOrderPaymentRequest } from '../api/_utils/orderPayment.ts';
import { effectiveTaxRate, parseTaxRate, parseTaxRegime, resolveTrustedMenuLine } from '../api/_utils/fiscalConfig.ts';
import { buildOrderPaymentOperationId } from '../src/services/paymentOrder.ts';

const source = relativePath => readFile(new URL(relativePath, import.meta.url), 'utf8');

function makeSerializedLedger(accountBalances) {
  const paidAccounts = new Set();
  const appliedOperations = new Map();
  const attemptedTerminals = new Set();
  let orderClosed = false;
  let lock = Promise.resolve();
  const outstanding = () => Object.entries(accountBalances)
    .filter(([accountId]) => !paidAccounts.has(accountId))
    .reduce((sum, [, amount]) => sum + amount, 0);

  return {
    async pay({ accountId, amount, operationId, terminal }) {
      attemptedTerminals.add(terminal);
      const run = lock.then(() => {
        const prior = appliedOperations.get(operationId);
        const fingerprint = `${accountId}:${amount}`;
        if (prior !== undefined) {
          if (prior !== fingerprint) throw new Error('idempotency payload mismatch');
          return { alreadyApplied: true, orderClosed };
        }
        if (orderClosed) throw new Error('order closed');
        const due = accountId === 'ALL'
          ? outstanding()
          : (paidAccounts.has(accountId) ? 0 : Number(accountBalances[accountId] || 0));
        if (due <= 0 || amount !== due) throw new Error('amount must equal outstanding balance');
        appliedOperations.set(operationId, fingerprint);
        if (accountId === 'ALL') {
          Object.keys(accountBalances).forEach(id => paidAccounts.add(id));
        } else {
          paidAccounts.add(accountId);
        }
        orderClosed = outstanding() === 0;
        return { alreadyApplied: false, orderClosed };
      });
      lock = run.catch(() => undefined);
      return run;
    },
    get paymentCount() { return appliedOperations.size; },
    get terminalCount() { return attemptedTerminals.size; },
    get orderClosed() { return orderClosed; }
  };
}

test('normaliza la cuenta y verifica que la suma de medios sea exactamente el total declarado', () => {
  const valid = normalizeOrderPaymentRequest({
    orderNumber: 'ORD-1001', accountId: 2, total: 1250,
    payments: [
      { amount: 500, method: 'CASH' },
      { amount: 750, method: 'CARD', provider: 'POS' }
    ],
    simplified: true, includeService10: true, roundToInteger: true
  });
  assert.equal(valid.accountId, '2');
  assert.equal(valid.total, 1250);
  assert.equal(valid.payments.length, 2);
  assert.equal(Object.hasOwn(valid, 'simplified'), false);
  assert.equal(Object.hasOwn(valid, 'includeService10'), false);
  assert.equal(Object.hasOwn(valid, 'roundToInteger'), false);
});

test('configuración fiscal y catálogo aceptan solo tasas permitidas y precios/modificadores del servidor', () => {
  assert.equal(parseTaxRegime('TRADITIONAL'), 'TRADITIONAL');
  assert.equal(parseTaxRegime('SIMPLIFIED'), 'SIMPLIFIED');
  assert.equal(parseTaxRegime('IVA_CLIENTE'), null);
  assert.equal(parseTaxRate(0.13), 0.13);
  assert.equal(parseTaxRate(0.08), 0.08);
  assert.equal(parseTaxRate(0.07), null);
  assert.equal(effectiveTaxRate(0.13, 'SIMPLIFIED'), 0);

  const catalogModifiers = [{
    name: 'Acompañamiento', isRequired: true, multiple: false,
    choices: [{ name: 'Papas', extraPrice: 250 }, { name: 'Ensalada', extraPrice: 0 }]
  }];
  const trusted = resolveTrustedMenuLine(1200, catalogModifiers, [
    { modifierName: 'Acompañamiento', choiceName: 'Papas', extraPrice: 99999 }
  ]);
  assert.deepEqual(trusted, {
    unitPrice: 1450,
    selectedModifiers: [{ modifierName: 'Acompañamiento', choiceName: 'Papas', extraPrice: 250 }]
  });
  assert.equal(resolveTrustedMenuLine(1200, catalogModifiers, []), null);
  assert.equal(resolveTrustedMenuLine(1200, catalogModifiers, [
    { modifierName: 'Acompañamiento', choiceName: 'Puré' }
  ]), null);
  assert.equal(resolveTrustedMenuLine(-1, catalogModifiers, []), null);
});

test('rechaza desglose por debajo/encima, métodos desconocidos y precisión superior a centavos', () => {
  const base = { orderNumber: 'ORD-1001', accountId: 'ALL', total: 1000, payments: [{ amount: 1000, method: 'CASH' }] };
  assert.throws(() => normalizeOrderPaymentRequest({ ...base, total: 999 }), /suma del desglose/);
  assert.throws(() => normalizeOrderPaymentRequest({ ...base, payments: [{ amount: 1001, method: 'CASH' }] }), /suma del desglose/);
  assert.throws(() => normalizeOrderPaymentRequest({ ...base, payments: [{ amount: 1000, method: 'CHEQUE' }] }), /no está permitido/);
  assert.throws(() => normalizeOrderPaymentRequest({ ...base, payments: [{ amount: 1000.001, method: 'CASH' }] }), /dos decimales/);
});

test('la clave de pago permanece igual en reintentos de la misma orden/subcuenta', () => {
  const first = buildOrderPaymentOperationId('tenant-1', 'ORD-1001', 2);
  const retry = buildOrderPaymentOperationId('tenant-1', 'ORD-1001', '2');
  assert.equal(first, retry);
  assert.notEqual(first, buildOrderPaymentOperationId('tenant-1', 'ORD-1001', 3));
});

test('dos terminales concurrentes no pueden cobrar dos veces la misma subcuenta', async () => {
  const ledger = makeSerializedLedger({ '1': 5500 });
  const results = await Promise.allSettled([
    ledger.pay({ accountId: '1', amount: 5500, operationId: 'op-terminal-a', terminal: 'A' }),
    ledger.pay({ accountId: '1', amount: 5500, operationId: 'op-terminal-b', terminal: 'B' })
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.filter(result => result.status === 'rejected').length, 1);
  assert.equal(ledger.terminalCount, 2);
  assert.equal(ledger.paymentCount, 1);
  assert.equal(ledger.orderClosed, true);
});

test('un reintento con la misma clave devuelve el resultado anterior y no agrega otro pago', async () => {
  const ledger = makeSerializedLedger({ '1': 5500 });
  const first = await ledger.pay({ accountId: '1', amount: 5500, operationId: 'stable-op', terminal: 'A' });
  const retry = await ledger.pay({ accountId: '1', amount: 5500, operationId: 'stable-op', terminal: 'B' });
  assert.equal(first.alreadyApplied, false);
  assert.equal(retry.alreadyApplied, true);
  assert.equal(ledger.paymentCount, 1);
  assert.equal(ledger.orderClosed, true);
});

test('dos terminales pueden liquidar subcuentas distintas y cerrar solo tras cubrir el saldo restante', async () => {
  const ledger = makeSerializedLedger({ '1': 3200, '2': 4800 });
  const results = await Promise.allSettled([
    ledger.pay({ accountId: '1', amount: 3200, operationId: 'op-terminal-a', terminal: 'A' }),
    ledger.pay({ accountId: '2', amount: 4800, operationId: 'op-terminal-b', terminal: 'B' })
  ]);
  assert.equal(results.every(result => result.status === 'fulfilled'), true);
  assert.equal(ledger.paymentCount, 2);
  assert.equal(ledger.orderClosed, true);
});

test('el servidor usa configuración fiscal y catálogo de servidor, y RPC transaccional sin flags del cliente', async () => {
  const api = await source('../api/offline/sync.ts');
  const profile = await source('../api/tenant/profile.ts');
  const fiscal = await source('../api/_utils/fiscalConfig.ts');
  const orderCatalog = await source('../api/_utils/offlineOrderCatalog.ts');
  const migration = await source('../supabase/migrations/20261208000000_atomic_order_payment_validation.sql');
  const orderSyncMigration = await source('../supabase/migrations/20261208010000_atomic_order_sync_and_payment_scope.sql');
  const paymentNormalizer = await source('../api/_utils/orderPayment.ts');
  const syncPayment = api.slice(api.indexOf('async function syncPayment('), api.indexOf('async function findOrder('));
  const syncTable = api.slice(api.indexOf('async function syncTable('), api.indexOf('async function syncEmployeeCredit('));
  assert.match(syncPayment, /rpc\('apply_pos_order_payment'/);
  assert.doesNotMatch(syncPayment, /p_(?:simplified|include_service10|round_to_integer)|request\.(?:simplified|includeService10|roundToInteger)/);
  assert.doesNotMatch(syncPayment, /\.from\('pos_payments'\)\s*\.insert/);
  assert.match(syncTable, /readTenantFiscalSettings\(tenantId\)/);
  assert.match(syncTable, /loadTrustedOfflineOrderItems\(\s*supabaseAdmin,\s*tenantId,\s*branch\.id,/);
  assert.match(orderCatalog, /from\('pos_menu_items'\)/);
  assert.match(orderCatalog, /\.eq\('tenant_id', tenantId\)/);
  assert.match(orderCatalog, /\.or\(`branch_id\.is\.null,branch_id\.eq\.\$\{branchId\}`\)/);
  assert.match(orderCatalog, /resolveTrustedMenuLine\(catalogItem\.price, catalogItem\.modifiers, item\.selectedModifiers\)/);
  assert.match(orderCatalog, /effectiveTaxRate\(catalogRate, taxRegime\)/);
  assert.match(orderCatalog, /rowTenantId !== tenantId \|\| \(rowBranchId !== null && rowBranchId !== branchId\)/);
  assert.match(orderSyncMigration, /menu\.branch_id is null or menu\.branch_id = v_order\.branch_id/i);
  assert.match(profile, /tax_regime, include_service10_by_default, round_to_integer/);
  assert.match(profile, /updates\.tax_regime = regime/);
  assert.match(fiscal, /return \{ unitPrice: Math\.round\(total \* 100\) \/ 100, selectedModifiers: selected \}/);
  assert.doesNotMatch(paymentNormalizer, /payload\.(?:simplified|includeService10|roundToInteger)/);
  assert.match(migration, /for update/i);
  assert.match(migration, /before insert or update or delete on public\.pos_order_items/i);
  assert.match(migration, /request_fingerprint/);
  assert.match(migration, /v_total <> v_due/);
  assert.doesNotMatch(migration, /p_(?:simplified|include_service10|round_to_integer)\s+boolean/i);
  assert.match(migration, /v_tax_regime = 'SIMPLIFIED'/i);
  assert.match(migration, /i\.tax_rate is distinct from case when v_tax_regime = 'SIMPLIFIED' then 0 else m\.tax_rate end/i);
  assert.match(migration, /tax_regime_snapshot,\s*o\.include_service10_snapshot,\s*o\.round_to_integer_snapshot/i);
  assert.match(migration, /add column if not exists cash_register_id uuid references public\.pos_cash_registers\(id\) on delete set null/i);
  assert.match(migration, /add column if not exists terminal_id uuid references public\.pos_terminals\(id\) on delete set null/i);
  assert.match(migration, /add column if not exists branch_id uuid references public\.pos_branches\(id\) on delete set null/i);
  assert.match(migration, /alter table public\.pos_invoices\s+add column if not exists cash_shift_id uuid references public\.pos_cash_shifts\(id\) on delete set null,[\s\S]*?cash_register_id uuid references public\.pos_cash_registers\(id\) on delete set null,[\s\S]*?terminal_id uuid references public\.pos_terminals\(id\) on delete set null;/i);
  assert.match(migration, /alter table public\.pos_inventory_movements\s+add column if not exists cash_shift_id uuid references public\.pos_cash_shifts\(id\) on delete set null,[\s\S]*?cash_register_id uuid references public\.pos_cash_registers\(id\) on delete set null,[\s\S]*?terminal_id uuid references public\.pos_terminals\(id\) on delete set null;/i);
  assert.match(migration, /create index if not exists pos_orders_operational_scope_idx/i);
  assert.match(migration, /create index if not exists pos_payments_operational_scope_idx/i);
  assert.match(migration, /create index if not exists pos_invoices_operational_scope_idx/i);
  assert.match(migration, /create index if not exists pos_inventory_operational_scope_idx/i);
  assert.match(migration, /create or replace function public\.validate_pos_operational_scope\(\)[\s\S]*?security definer[\s\S]*?set search_path = public/i);
  assert.match(migration, /if tg_table_name = 'pos_inventory_movements' then[\s\S]*?if new\.order_id is not null then[\s\S]*?where o\.id = new\.order_id[\s\S]*?and o\.tenant_id = new\.tenant_id[\s\S]*?if not found then/i);
  assert.match(migration, /elsif tg_table_name in \('pos_payments', 'pos_invoices'\) then[\s\S]*?if new\.order_id is not null then[\s\S]*?order_tenant is distinct from new\.tenant_id[\s\S]*?new\.branch_id is distinct from order_branch/i);
  for (const trigger of [
    'pos_orders_validate_operational_scope',
    'pos_payments_validate_operational_scope',
    'pos_invoices_validate_operational_scope',
    'pos_inventory_validate_operational_scope'
  ]) assert.match(migration, new RegExp(`create trigger ${trigger}[\\s\\S]*?execute function public\\.validate_pos_operational_scope\\(\\)`));
  assert.doesNotMatch(migration, /drop function if exists public\.apply_pos_order_payment/i);
  assert.doesNotMatch(migration, /drop function if exists public\.validate_(?:cash|terminal)_scope/i);
  assert.match(migration, /20261026000000_phase8_central_cash_registers\.sql/);
  assert.match(migration, /if v_remaining_due = 0 then[\s\S]*?status = 'CLOSED'/i);
  assert.match(migration, /sub_account_id integer not null default 1/i);
  assert.match(migration, /set search_path = public, extensions/i);
});

test('la cola conserva el resultado de sync y QuickPaymentModal exige orderClosed del servidor', async () => {
  const db = await source('../src/services/db.ts');
  const quick = await source('../src/components/QuickPaymentModal.tsx');
  assert.match(db, /serverResult:\s*data\.result/);
  assert.match(quick, /typeof serverResult\?\.orderClosed !== 'boolean'/);
  assert.match(quick, /onPaymentComplete\(methodSummary, total, serverClosedOrder\)/);
  assert.match(quick, /La orden seguirá abierta hasta que el servidor confirme/);
});

test('login y ajustes usan los valores fiscales confirmados; los clientes de pago no envían flags al backend', async () => {
  const welcome = await source('../src/components/WelcomeGate.tsx');
  const app = await source('../src/App.tsx');
  const settings = await source('../src/components/SettingsModal.tsx');
  const quick = await source('../src/components/QuickPaymentModal.tsx');
  const billing = await source('../src/components/BillingHacienda.tsx');
  const cloudService = await source('../src/services/posCloudService.ts');
  assert.match(welcome, /taxRegime: data\.tenant\.tax_regime/);
  assert.match(welcome, /roundToInteger: typeof data\.tenant\.round_to_integer/);
  assert.match(app, /roundToInteger: typeof data\.tenant\.round_to_integer/);
  assert.match(settings, /includeService10ByDefault: includeService10,\s*roundToInteger,/);
  assert.match(settings, /Redondear total a colones enteros/);
  assert.match(quick, /includeService10: tenant\.includeService10ByDefault/);
  assert.match(quick, /tenant\.roundToInteger === false \? calculatedTaxes\.total : Math\.round/);
  const billingProps = billing.slice(billing.indexOf('interface BillingHaciendaProps'), billing.indexOf('export const BillingHacienda'));
  assert.match(billingProps, /onRegisterPayment:/);
  assert.doesNotMatch(billingProps, /onRegisterPayment\?:/);
  assert.doesNotMatch(billingProps, /simplified: boolean|includeService10: boolean|roundToInteger: boolean/);
  assert.doesNotMatch(cloudService, /simplified: sale\.|includeService10: sale\.|roundToInteger: sale\./);
});

test('UPDATE_TABLE reemplaza partidas con una RPC atómica e idempotente, no con delete/insert separados', async () => {
  const api = await source('../api/offline/sync.ts');
  const migration = await source('../supabase/migrations/20261208010000_atomic_order_sync_and_payment_scope.sql');
  const syncTable = api.slice(api.indexOf('async function syncTable('), api.indexOf('async function syncEmployeeCredit('));
  const replaceFunction = migration.slice(
    migration.indexOf('create or replace function public.replace_pos_order_items_atomic('),
    migration.indexOf('revoke all on function public.replace_pos_order_items_atomic(')
  );

  assert.match(syncTable, /rpc\('replace_pos_order_items_atomic'/);
  assert.match(syncTable, /p_operation_id: operationId/);
  assert.doesNotMatch(syncTable, /\.from\('pos_order_items'\)\s*\.(?:delete|insert)/);
  assert.match(replaceFunction, /where o\.id = p_order_id\s+and o\.tenant_id = p_tenant_id\s+for update/i);
  assert.match(replaceFunction, /delete from public\.pos_order_items[\s\S]*?insert into public\.pos_order_items/i);
  assert.match(replaceFunction, /pos_order_item_sync_operations/);
  assert.match(replaceFunction, /payload_fingerprint/);
  assert.match(migration, /grant execute on function public\.replace_pos_order_items_atomic\(uuid, uuid, text, jsonb\)\s+to service_role/i);
});

test('la RPC de pagos rechaza cualquier scope efectivo distinto del guardado en la orden', async () => {
  const migration = await source('../supabase/migrations/20261208010000_atomic_order_sync_and_payment_scope.sql');
  const paymentRpc = migration.slice(migration.indexOf('create or replace function public.apply_pos_order_payment('));
  for (const field of ['branch_id', 'cash_register_id', 'cash_shift_id', 'terminal_id']) {
    assert.match(
      paymentRpc,
      new RegExp(`coalesce\\(p_${field}, v_order\\.${field}\\) is distinct from v_order\\.${field}`, 'i')
    );
  }
  assert.match(paymentRpc, /from public\.pos_orders[\s\S]*?for update/i);
  assert.match(paymentRpc, /return public\.apply_pos_order_payment_legacy_scope_validation\(/i);
});

test('caja rápida comparte el mismo orderNumber entre la llamada server-side y el estado local', async () => {
  const billing = await source('../src/components/BillingHacienda.tsx');
  const emit = billing.slice(billing.indexOf('const handleEmitToHacienda'), billing.indexOf('const handleRetryEmission'));
  assert.match(emit, /const orderNumber = selectedTable\?\.activeOrder\?\.orderNumber \|\| `ORD-\$\{Date\.now\(\)\}`/);
  assert.equal((emit.match(/orderNumber,/g) || []).length, 2);
  assert.doesNotMatch(billing, /ORD-8921/);
});
