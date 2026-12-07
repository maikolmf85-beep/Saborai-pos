-- Depends on 20261030000000_employee_credit_atomic_rpc.sql.
-- Allows active independent executive-credit accounts to receive charges without
-- creating POS employee profiles; inactive accounts remain payment-only.

create or replace function public.apply_employee_credit_transaction(
  p_tenant_id uuid,
  p_employee_id text,
  p_transaction_type text,
  p_amount numeric,
  p_idempotency_key text,
  p_order_id uuid,
  p_reference text,
  p_notes text,
  p_created_by text
)
returns table (
  account_id uuid,
  transaction_id uuid,
  employee_id text,
  employee_name text,
  transaction_type text,
  amount numeric,
  balance_after numeric,
  reference text,
  idempotency_key text,
  created_at timestamptz,
  already_applied boolean
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_employee_name text;
  v_account_id uuid;
  v_balance numeric(14,2);
  v_new_balance numeric(14,2);
  v_credit_limit numeric(14,2);
  v_account_status text;
  v_transaction_id uuid;
  v_existing public.pos_employee_credit_transactions%rowtype;
  v_existing_name text;
begin
  if p_tenant_id is null
     or p_employee_id is null or length(btrim(p_employee_id)) not between 1 and 120
     or p_transaction_type is null or p_transaction_type not in ('CHARGE', 'PAYMENT')
     or p_amount is null or p_amount <= 0 or p_amount > 999999999999.99
     or p_idempotency_key is null or length(btrim(p_idempotency_key)) not between 1 and 200 then
    raise exception 'La operación de crédito contiene datos inválidos.' using errcode = '22023';
  end if;

  -- Reintento idempotente: acepta solo la misma persona, tipo y monto.
  select t.* into v_existing
  from public.pos_employee_credit_transactions t
  where t.tenant_id = p_tenant_id and t.idempotency_key = btrim(p_idempotency_key);
  if found then
    if v_existing.employee_id <> btrim(p_employee_id)
       or v_existing.transaction_type <> p_transaction_type
       or v_existing.amount <> round(p_amount, 2) then
      raise exception 'La clave de idempotencia ya se usó para otro movimiento.' using errcode = '23505';
    end if;
    select a.employee_name into v_existing_name
    from public.pos_employee_credit_accounts a
    where a.id = v_existing.account_id and a.tenant_id = p_tenant_id;
    return query select v_existing.account_id, v_existing.id, v_existing.employee_id,
      coalesce(v_existing_name, 'Colaborador'), v_existing.transaction_type,
      v_existing.amount, v_existing.balance_after, v_existing.reference,
      v_existing.idempotency_key, v_existing.created_at, true;
    return;
  end if;

  -- El cliente solo entrega el ID; el nombre, estado y tenant se resuelven aquí.
  -- Las cuentas ejecutivas independientes pueden recibir cargos cuando están activas;
  -- cuentas inactivas siguen permitidas únicamente para registrar pagos.
  select e.name into v_employee_name
  from public.pos_employees e
  where e.tenant_id = p_tenant_id
    and e.external_id = btrim(p_employee_id)
    and (e.is_active = true or p_transaction_type = 'PAYMENT');
  if not found then
    select a.employee_name into v_employee_name
    from public.pos_employee_credit_accounts a
    where a.tenant_id = p_tenant_id
      and a.employee_id = btrim(p_employee_id)
      and (a.status = 'ACTIVE' or p_transaction_type = 'PAYMENT');
  end if;
  if not found then
    raise exception 'El colaborador no existe en este tenant.' using errcode = 'P0002';
  end if;

  if p_order_id is not null and not exists (
    select 1 from public.pos_orders o
    where o.id = p_order_id and o.tenant_id = p_tenant_id
  ) then
    raise exception 'La orden no pertenece al tenant activo.' using errcode = '23503';
  end if;

  insert into public.pos_employee_credit_accounts (tenant_id, employee_id, employee_name)
  values (p_tenant_id, btrim(p_employee_id), v_employee_name)
  on conflict (tenant_id, employee_id) do nothing;

  select a.id, a.balance, a.credit_limit, a.status
  into v_account_id, v_balance, v_credit_limit, v_account_status
  from public.pos_employee_credit_accounts a
  where a.tenant_id = p_tenant_id and a.employee_id = btrim(p_employee_id)
  for update;
  if v_account_id is null then
    raise exception 'No se pudo abrir la cuenta de crédito del colaborador.';
  end if;
  if p_transaction_type = 'CHARGE' and v_account_status <> 'ACTIVE' then
    raise exception 'La cuenta de crédito del colaborador no está activa.' using errcode = '22023';
  end if;

  -- Segunda comprobación tras el bloqueo de cuenta para cubrir reintentos concurrentes.
  select t.* into v_existing
  from public.pos_employee_credit_transactions t
  where t.tenant_id = p_tenant_id and t.idempotency_key = btrim(p_idempotency_key);
  if found then
    if v_existing.employee_id <> btrim(p_employee_id)
       or v_existing.transaction_type <> p_transaction_type
       or v_existing.amount <> round(p_amount, 2) then
      raise exception 'La clave de idempotencia ya se usó para otro movimiento.' using errcode = '23505';
    end if;
    select a.employee_name into v_existing_name
    from public.pos_employee_credit_accounts a
    where a.id = v_existing.account_id and a.tenant_id = p_tenant_id;
    return query select v_existing.account_id, v_existing.id, v_existing.employee_id,
      coalesce(v_existing_name, v_employee_name), v_existing.transaction_type,
      v_existing.amount, v_existing.balance_after, v_existing.reference,
      v_existing.idempotency_key, v_existing.created_at, true;
    return;
  end if;

  if p_transaction_type = 'PAYMENT' and round(p_amount, 2) > v_balance then
    raise exception 'El abono supera el saldo pendiente.' using errcode = '22023';
  end if;

  v_new_balance := case
    when p_transaction_type = 'CHARGE' then v_balance + round(p_amount, 2)
    else v_balance - round(p_amount, 2)
  end;
  if v_credit_limit is not null and v_new_balance > v_credit_limit then
    raise exception 'El consumo supera el límite de crédito del colaborador.' using errcode = '22023';
  end if;

  insert into public.pos_employee_credit_transactions (
    tenant_id, account_id, employee_id, transaction_type, amount, balance_after,
    order_id, reference, notes, idempotency_key, created_by
  ) values (
    p_tenant_id, v_account_id, btrim(p_employee_id), p_transaction_type,
    round(p_amount, 2), v_new_balance, p_order_id,
    nullif(left(btrim(coalesce(p_reference, '')), 200), ''),
    nullif(left(btrim(coalesce(p_notes, '')), 500), ''),
    btrim(p_idempotency_key), nullif(left(btrim(coalesce(p_created_by, '')), 120), '')
  ) on conflict (tenant_id, idempotency_key) do nothing
  returning id into v_transaction_id;

  if v_transaction_id is null then
    select t.* into v_existing
    from public.pos_employee_credit_transactions t
    where t.tenant_id = p_tenant_id and t.idempotency_key = btrim(p_idempotency_key);
    if not found or v_existing.employee_id <> btrim(p_employee_id)
       or v_existing.transaction_type <> p_transaction_type
       or v_existing.amount <> round(p_amount, 2) then
      raise exception 'La clave de idempotencia ya se usó para otro movimiento.' using errcode = '23505';
    end if;
    select a.employee_name into v_existing_name
    from public.pos_employee_credit_accounts a
    where a.id = v_existing.account_id and a.tenant_id = p_tenant_id;
    return query select v_existing.account_id, v_existing.id, v_existing.employee_id,
      coalesce(v_existing_name, v_employee_name), v_existing.transaction_type,
      v_existing.amount, v_existing.balance_after, v_existing.reference,
      v_existing.idempotency_key, v_existing.created_at, true;
    return;
  end if;

  update public.pos_employee_credit_accounts a
  set balance = v_new_balance,
      employee_name = v_employee_name,
      updated_at = now()
  where a.id = v_account_id and a.tenant_id = p_tenant_id;

  return query select v_account_id, v_transaction_id, btrim(p_employee_id),
    v_employee_name, p_transaction_type, round(p_amount, 2), v_new_balance,
    nullif(left(btrim(coalesce(p_reference, '')), 200), ''), btrim(p_idempotency_key), now(), false;
end;
$$;


revoke all on function public.apply_employee_credit_transaction(uuid, text, text, numeric, text, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.apply_employee_credit_transaction(uuid, text, text, numeric, text, uuid, text, text, text) to service_role;
