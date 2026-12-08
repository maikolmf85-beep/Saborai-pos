-- Revisión pendiente: NO aplicar hasta aprobación expresa.
-- Dependencias: 20261017000000_pos_core.sql,
-- 20261026000000_phase8_central_cash_registers.sql y
-- 20261028210000_pos_employee_sessions.sql (actor_employee_id en auditoría;
-- pgcrypto viene de pos_core/phase8).
-- Precondición adicional: public.tenants debe existir con user_id; ninguna de
-- las migraciones versionadas de este repositorio crea esa tabla.
-- Añade configuración fiscal del tenant, catálogo de tasas verificables,
-- snapshots de orden, subcuentas e idempotencia/atomicidad de pagos. También
-- replica idempotentemente el alcance operativo de Phase 9 para órdenes, pagos,
-- facturas e inventario, sin depender de que su función ya exista.
-- Si se aplican ambas migraciones, respetar el orden cronológico: Phase 9 primero
-- y esta candidata después, para que queden activas estas comprobaciones de enlace.

-- Production tiene algunas columnas de alcance operativo ausentes pese a que
-- las usa el backend/RPC. Las añadimos sin modificar filas existentes; NULL es
-- el estado histórico compatible con phase9 y evita atribuir un origen falso.
alter table public.pos_orders
  add column if not exists cash_register_id uuid references public.pos_cash_registers(id) on delete set null,
  add column if not exists terminal_id uuid references public.pos_terminals(id) on delete set null;

alter table public.pos_payments
  add column if not exists branch_id uuid references public.pos_branches(id) on delete set null,
  add column if not exists cash_register_id uuid references public.pos_cash_registers(id) on delete set null,
  add column if not exists terminal_id uuid references public.pos_terminals(id) on delete set null;

alter table public.pos_invoices
  add column if not exists cash_shift_id uuid references public.pos_cash_shifts(id) on delete set null,
  add column if not exists cash_register_id uuid references public.pos_cash_registers(id) on delete set null,
  add column if not exists terminal_id uuid references public.pos_terminals(id) on delete set null;

alter table public.pos_inventory_movements
  add column if not exists cash_shift_id uuid references public.pos_cash_shifts(id) on delete set null,
  add column if not exists cash_register_id uuid references public.pos_cash_registers(id) on delete set null,
  add column if not exists terminal_id uuid references public.pos_terminals(id) on delete set null;

create index if not exists pos_orders_operational_scope_idx
  on public.pos_orders(tenant_id, branch_id, cash_register_id, cash_shift_id, created_at desc);
create index if not exists pos_payments_operational_scope_idx
  on public.pos_payments(tenant_id, branch_id, cash_register_id, cash_shift_id, created_at desc);
create index if not exists pos_invoices_operational_scope_idx
  on public.pos_invoices(tenant_id, branch_id, cash_register_id, cash_shift_id, created_at desc);
create index if not exists pos_inventory_operational_scope_idx
  on public.pos_inventory_movements(tenant_id, branch_id, cash_register_id, cash_shift_id, created_at desc);

create or replace function public.validate_pos_operational_scope()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  branch_tenant uuid;
  register_tenant uuid;
  register_branch uuid;
  shift_tenant uuid;
  shift_branch uuid;
  shift_register uuid;
  terminal_tenant uuid;
  terminal_branch uuid;
  terminal_register uuid;
  order_tenant uuid;
  order_branch uuid;
begin
  if tg_table_name = 'pos_inventory_movements' then
    if new.order_id is not null then
      select o.tenant_id, o.branch_id, o.cash_register_id, o.cash_shift_id, o.terminal_id
        into order_tenant, new.branch_id, new.cash_register_id, new.cash_shift_id, new.terminal_id
      from public.pos_orders o
      where o.id = new.order_id
        and o.tenant_id = new.tenant_id;
      if not found then
        raise exception 'La orden del movimiento de inventario no existe o no pertenece al tenant';
      end if;
    end if;
  elsif tg_table_name in ('pos_payments', 'pos_invoices') then
    if new.order_id is not null then
      select o.tenant_id, o.branch_id
        into order_tenant, order_branch
      from public.pos_orders o
      where o.id = new.order_id;
      if not found or order_tenant is distinct from new.tenant_id then
        raise exception 'La orden vinculada no pertenece al tenant de la operación';
      end if;
      if new.branch_id is distinct from order_branch then
        raise exception 'La sucursal de la operación no coincide con la orden';
      end if;
    end if;
  end if;

  if new.branch_id is not null then
    select b.tenant_id into branch_tenant
    from public.pos_branches b
    where b.id = new.branch_id;
    if branch_tenant is null or branch_tenant <> new.tenant_id then
      raise exception 'La sucursal no pertenece al tenant de la operación';
    end if;
  end if;

  if new.cash_register_id is not null then
    select r.tenant_id, r.branch_id into register_tenant, register_branch
    from public.pos_cash_registers r
    where r.id = new.cash_register_id;
    if register_tenant is null
       or register_tenant <> new.tenant_id
       or (new.branch_id is not null and register_branch is distinct from new.branch_id) then
      raise exception 'La caja no pertenece al tenant o sucursal de la operación';
    end if;
  end if;

  if new.cash_shift_id is not null then
    select s.tenant_id, s.branch_id, s.cash_register_id
      into shift_tenant, shift_branch, shift_register
    from public.pos_cash_shifts s
    where s.id = new.cash_shift_id;
    if shift_tenant is null
       or shift_tenant <> new.tenant_id
       or (new.branch_id is not null and shift_branch is distinct from new.branch_id)
       or (new.cash_register_id is not null and shift_register is distinct from new.cash_register_id) then
      raise exception 'El turno no pertenece al tenant, sucursal o caja de la operación';
    end if;
  end if;

  if new.terminal_id is not null then
    select t.tenant_id, t.branch_id, t.cash_register_id
      into terminal_tenant, terminal_branch, terminal_register
    from public.pos_terminals t
    where t.id = new.terminal_id;
    if terminal_tenant is null
       or terminal_tenant <> new.tenant_id
       or (new.branch_id is not null and terminal_branch is distinct from new.branch_id)
       or (new.cash_register_id is not null and terminal_register is distinct from new.cash_register_id) then
      raise exception 'La terminal no pertenece al tenant, sucursal o caja de la operación';
    end if;
  end if;

  return new;
end;
$$;
revoke all on function public.validate_pos_operational_scope() from public;

drop trigger if exists pos_orders_validate_operational_scope on public.pos_orders;
create trigger pos_orders_validate_operational_scope
before insert or update of tenant_id, branch_id, cash_register_id, cash_shift_id, terminal_id
on public.pos_orders
for each row execute function public.validate_pos_operational_scope();

drop trigger if exists pos_payments_validate_operational_scope on public.pos_payments;
create trigger pos_payments_validate_operational_scope
before insert or update of tenant_id, order_id, branch_id, cash_register_id, cash_shift_id, terminal_id
on public.pos_payments
for each row execute function public.validate_pos_operational_scope();

drop trigger if exists pos_invoices_validate_operational_scope on public.pos_invoices;
create trigger pos_invoices_validate_operational_scope
before insert or update of tenant_id, order_id, branch_id, cash_register_id, cash_shift_id, terminal_id
on public.pos_invoices
for each row execute function public.validate_pos_operational_scope();

drop trigger if exists pos_inventory_validate_operational_scope on public.pos_inventory_movements;
create trigger pos_inventory_validate_operational_scope
before insert or update of tenant_id, order_id, branch_id, cash_register_id, cash_shift_id, terminal_id
on public.pos_inventory_movements
for each row execute function public.validate_pos_operational_scope();

alter table public.tenants
  add column if not exists tax_regime text not null default 'TRADITIONAL'
    check (tax_regime in ('TRADITIONAL', 'SIMPLIFIED')),
  add column if not exists include_service10_by_default boolean not null default true,
  add column if not exists round_to_integer boolean not null default true;

alter table public.pos_menu_items
  add column if not exists external_id text;
create unique index if not exists pos_menu_items_tenant_external_id_idx
  on public.pos_menu_items(tenant_id, external_id);

alter table public.pos_orders
  add column if not exists tax_regime_snapshot text
    check (tax_regime_snapshot in ('TRADITIONAL', 'SIMPLIFIED')),
  add column if not exists include_service10_snapshot boolean,
  add column if not exists round_to_integer_snapshot boolean;

alter table public.pos_order_items
  add column if not exists sub_account_id integer not null default 1
  check (sub_account_id > 0);

alter table public.pos_payments
  add column if not exists account_id text,
  add column if not exists request_fingerprint text;

create index if not exists pos_payments_order_account_status_idx
  on public.pos_payments(tenant_id, order_id, account_id, status);
create index if not exists pos_order_items_order_account_idx
  on public.pos_order_items(tenant_id, order_id, sub_account_id);

create or replace function public.lock_pos_order_item_parent()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order_id uuid;
  v_tenant_id uuid;
  v_order_status text;
begin
  if tg_op = 'UPDATE' then
    if new.order_id is distinct from old.order_id
      or new.tenant_id is distinct from old.tenant_id then
      raise exception 'No se puede mover una partida a otra orden o restaurante';
    end if;
  end if;
  if tg_op = 'DELETE' then
    v_order_id := old.order_id;
    v_tenant_id := old.tenant_id;
  else
    v_order_id := new.order_id;
    v_tenant_id := new.tenant_id;
  end if;
  select o.status into v_order_status
  from public.pos_orders o
  where o.id = v_order_id and o.tenant_id = v_tenant_id
  for update;
  if not found then
    if tg_op = 'DELETE' then return old; end if;
    raise exception 'La orden no existe o no pertenece al tenant de la partida';
  end if;
  if v_order_status in ('CLOSED', 'CANCELLED') then
    raise exception 'No se pueden cambiar partidas de una orden cerrada o cancelada';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
revoke all on function public.lock_pos_order_item_parent() from public, anon, authenticated;
grant execute on function public.lock_pos_order_item_parent() to service_role;
drop trigger if exists pos_order_items_lock_order_before_write on public.pos_order_items;
create trigger pos_order_items_lock_order_before_write
  before insert or update or delete on public.pos_order_items
  for each row execute function public.lock_pos_order_item_parent();

create or replace function public.apply_pos_order_payment(
  p_tenant_id uuid,
  p_order_number text,
  p_operation_id text,
  p_account_id text,
  p_payments jsonb,
  p_branch_id uuid default null,
  p_cash_register_id uuid default null,
  p_cash_shift_id uuid default null,
  p_terminal_id uuid default null,
  p_actor_user_id uuid default null,
  p_actor_employee_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_order record;
  v_tax_regime text;
  v_include_service10 boolean;
  v_round_to_integer boolean;
  v_payment jsonb;
  v_index integer := 0;
  v_expected_count integer;
  v_existing_count integer;
  v_payment_ids uuid[];
  v_fingerprint text;
  v_amount numeric;
  v_method text;
  v_total numeric := 0;
  v_subtotal numeric := 0;
  v_tax_total numeric := 0;
  v_service10 numeric := 0;
  v_due numeric := 0;
  v_remaining_due numeric := 0;
  v_inserted_id uuid;
  v_closed boolean := false;
  v_legacy_count integer := 0;
  v_scale integer := 2;
begin
  if p_tenant_id is null
    or nullif(trim(p_order_number), '') is null
    or nullif(trim(p_operation_id), '') is null
    or length(p_operation_id) > 160
    or p_account_id is null
    or not (p_account_id = 'ALL' or p_account_id ~ '^[1-9][0-9]{0,8}$') then
    raise exception 'La solicitud de pago no es válida';
  end if;
  if p_payments is null or jsonb_typeof(p_payments) is distinct from 'array' then
    raise exception 'El desglose de pagos debe ser una lista';
  end if;
  if jsonb_array_length(p_payments) not between 1 and 20 then
    raise exception 'El desglose de pagos no tiene una cantidad válida de líneas';
  end if;

  select o.id, o.status, o.branch_id, o.service_type, o.cash_shift_id, o.cash_register_id,
         o.terminal_id, o.tax_regime_snapshot, o.include_service10_snapshot,
         o.round_to_integer_snapshot
    into v_order
  from public.pos_orders o
  where o.tenant_id = p_tenant_id
    and o.idempotency_key = concat('order:', p_tenant_id::text, ':', trim(p_order_number))
  limit 1
  for update;

  if not found then
    raise exception 'La orden aún no existe en la nube; se reintentará después de sincronizar la comanda';
  end if;
  if p_branch_id is not null and p_branch_id <> v_order.branch_id then
    raise exception 'La sucursal del cobro no coincide con la orden';
  end if;
  if v_order.tax_regime_snapshot is null
    or v_order.include_service10_snapshot is null
    or v_order.round_to_integer_snapshot is null then
    raise exception 'La orden no tiene una configuración fiscal de servidor confirmada; sincronice y vuelva a intentar';
  end if;
  v_tax_regime := v_order.tax_regime_snapshot;
  v_include_service10 := v_order.include_service10_snapshot;
  v_round_to_integer := v_order.round_to_integer_snapshot;
  if v_round_to_integer then v_scale := 0; end if;

  if exists (
    select 1
    from public.pos_order_items i
    left join public.pos_menu_items m
      on m.id = i.menu_item_id
      and m.tenant_id = p_tenant_id
      and (m.branch_id is null or m.branch_id = v_order.branch_id)
    where i.tenant_id = p_tenant_id
      and i.order_id = v_order.id
      and (
        m.id is null
        or m.tax_rate not in (0, 0.01, 0.02, 0.04, 0.08, 0.13)
        or i.tax_rate is distinct from case when v_tax_regime = 'SIMPLIFIED' then 0 else m.tax_rate end
      )
  ) then
    raise exception 'Una o más tasas IVA de la orden no coinciden con el catálogo fiscal autorizado';
  end if;

  v_expected_count := jsonb_array_length(p_payments);
  v_fingerprint := encode(
    digest(
      convert_to(
        concat_ws('|', p_account_id, v_tax_regime, v_include_service10::text, v_round_to_integer::text, p_payments::text),
        'UTF8'
      ),
      'sha256'
    ),
    'hex'
  );

  select count(*), array_agg(p.id order by p.id)
    into v_existing_count, v_payment_ids
  from public.pos_payments p
  where p.tenant_id = p_tenant_id
    and p.order_id = v_order.id
    and left(p.idempotency_key, length(p_operation_id) + 1) = p_operation_id || ':';

  if v_existing_count > 0 then
    if v_existing_count <> v_expected_count or exists (
      select 1
      from public.pos_payments p
      where p.tenant_id = p_tenant_id
        and p.order_id = v_order.id
        and left(p.idempotency_key, length(p_operation_id) + 1) = p_operation_id || ':'
        and (p.request_fingerprint is distinct from v_fingerprint
          or p.account_id is distinct from p_account_id)
    ) then
      raise exception 'La clave idempotente ya se usó con un pago diferente';
    end if;

    return jsonb_build_object(
      'orderId', v_order.id,
      'paymentIds', to_jsonb(v_payment_ids),
      'alreadyApplied', true,
      'orderClosed', v_order.status = 'CLOSED'
    );
  end if;

  if v_order.status in ('CLOSED', 'CANCELLED') then
    raise exception 'La orden ya está cerrada o cancelada; no se puede volver a cobrar';
  end if;

  -- Los pagos históricos previos a esta migración no contienen subcuenta; no se
  -- atribuyen automáticamente para evitar cobrar de nuevo un saldo ambiguo.
  select count(*) into v_legacy_count
  from public.pos_payments p
  where p.tenant_id = p_tenant_id
    and p.order_id = v_order.id
    and p.account_id is null
    and p.status not in ('FAILED', 'REFUNDED');
  if v_legacy_count > 0 then
    raise exception 'Hay pagos anteriores sin subcuenta; se requiere revisar el saldo antes de cobrar';
  end if;

  for v_payment in select value from jsonb_array_elements(p_payments)
  loop
    begin
      v_amount := (v_payment->>'amount')::numeric;
    exception when others then
      raise exception 'El importe de pago no es válido';
    end;
    v_method := v_payment->>'method';
    if v_amount is null or v_amount <= 0 or v_amount <> round(v_amount, 2) or v_amount > 999999999999.99 then
      raise exception 'Cada importe debe ser positivo y tener como máximo dos decimales';
    end if;
    if v_method is null or v_method not in ('CASH', 'CARD', 'SINPE', 'MIXED', 'CREDIT') then
      raise exception 'El medio de pago no es válido';
    end if;
    v_total := v_total + v_amount;
  end loop;
  v_total := round(v_total, 2);

  if p_account_id = 'ALL' then
    if exists (
      select 1 from public.pos_payments p
      where p.tenant_id = p_tenant_id and p.order_id = v_order.id
        and p.account_id = 'ALL' and p.status not in ('FAILED', 'REFUNDED')
    ) then
      raise exception 'La cuenta completa ya tiene un pago registrado';
    end if;

    -- Al cobrar toda la cuenta se excluyen las subcuentas ya liquidadas.
    select
      coalesce(round(sum(round(i.unit_price * i.quantity, 5)), 5), 0),
      coalesce(round(sum(case when v_tax_regime = 'SIMPLIFIED' then 0 else round(round(i.unit_price * i.quantity, 5) * i.tax_rate, 5) end), 5), 0)
    into v_subtotal, v_tax_total
    from public.pos_order_items i
    where i.tenant_id = p_tenant_id
      and i.order_id = v_order.id
      and not exists (
        select 1 from public.pos_payments settled
        where settled.tenant_id = p_tenant_id
          and settled.order_id = v_order.id
          and settled.account_id = i.sub_account_id::text
          and settled.status not in ('FAILED', 'REFUNDED')
      );
  else
    if exists (
      select 1 from public.pos_payments p
      where p.tenant_id = p_tenant_id and p.order_id = v_order.id
        and p.account_id = p_account_id and p.status not in ('FAILED', 'REFUNDED')
    ) then
      raise exception 'Esta subcuenta ya tiene un pago registrado';
    end if;

    select
      coalesce(round(sum(round(i.unit_price * i.quantity, 5)), 5), 0),
      coalesce(round(sum(case when v_tax_regime = 'SIMPLIFIED' then 0 else round(round(i.unit_price * i.quantity, 5) * i.tax_rate, 5) end), 5), 0)
    into v_subtotal, v_tax_total
    from public.pos_order_items i
    where i.tenant_id = p_tenant_id
      and i.order_id = v_order.id
      and i.sub_account_id = p_account_id::integer;
  end if;

  if v_subtotal <= 0 then
    raise exception 'No hay saldo pendiente para la cuenta seleccionada';
  end if;

  v_service10 := case when v_include_service10 then round(v_subtotal * 0.10, 0) else 0 end;
  v_due := round(v_subtotal + v_tax_total + v_service10, v_scale);
  if v_total <> v_due then
    raise exception 'El pago debe cubrir exactamente el saldo pendiente (saldo: %, pago: %)', v_due, v_total;
  end if;

  v_index := 0;
  for v_payment in select value from jsonb_array_elements(p_payments)
  loop
    v_amount := (v_payment->>'amount')::numeric;
    v_method := v_payment->>'method';
    insert into public.pos_payments (
      tenant_id, order_id, branch_id, cash_shift_id, cash_register_id, terminal_id,
      amount, method, provider, provider_transaction_id, status, idempotency_key,
      account_id, request_fingerprint
    ) values (
      p_tenant_id, v_order.id, coalesce(p_branch_id, v_order.branch_id),
      coalesce(p_cash_shift_id, v_order.cash_shift_id),
      coalesce(p_cash_register_id, v_order.cash_register_id),
      coalesce(p_terminal_id, v_order.terminal_id),
      v_amount, v_method,
      left(coalesce(nullif(v_payment->>'provider', ''), 'POS_SERVER_VALIDATED'), 80),
      left(nullif(v_payment->>'reference', ''), 160),
      'PENDING', p_operation_id || ':' || v_index,
      p_account_id, v_fingerprint
    )
    returning id into v_inserted_id;
    v_payment_ids := coalesce(v_payment_ids, array[]::uuid[]) || v_inserted_id;
    v_index := v_index + 1;
  end loop;

    -- El cierre se decide en servidor a partir del saldo restante, nunca de la
    -- bandera closeOrder enviada por el cliente.
  if p_account_id = 'ALL' then
    v_remaining_due := 0;
  else
    select
      coalesce(round(sum(round(i.unit_price * i.quantity, 5)), 5), 0),
      coalesce(round(sum(case when v_tax_regime = 'SIMPLIFIED' then 0 else round(round(i.unit_price * i.quantity, 5) * i.tax_rate, 5) end), 5), 0)
    into v_subtotal, v_tax_total
    from public.pos_order_items i
    where i.tenant_id = p_tenant_id
      and i.order_id = v_order.id
      and not exists (
        select 1 from public.pos_payments settled
        where settled.tenant_id = p_tenant_id
          and settled.order_id = v_order.id
          and settled.account_id = i.sub_account_id::text
          and settled.status not in ('FAILED', 'REFUNDED')
      );

    v_service10 := case when v_include_service10 then round(v_subtotal * 0.10, 0) else 0 end;
    v_remaining_due := round(v_subtotal + v_tax_total + v_service10, v_scale);
  end if;
  if v_remaining_due = 0 then
    update public.pos_orders
    set status = 'CLOSED', closed_at = now()
    where id = v_order.id and tenant_id = p_tenant_id and status <> 'CLOSED';
    v_closed := true;
  end if;

  insert into public.pos_audit_events (
    tenant_id, actor_user_id, actor_employee_id, action, entity_type, entity_id, request_id, metadata
  ) values (
    p_tenant_id, p_actor_user_id, p_actor_employee_id, 'OFFLINE_SYNC', 'PAYMENT',
    v_order.id::text, p_operation_id,
    jsonb_build_object(
      'paymentIds', to_jsonb(v_payment_ids),
      'orderNumber', trim(p_order_number),
      'accountId', p_account_id,
      'dueAmount', v_due,
      'remainingAmount', v_remaining_due,
      'orderClosed', v_closed,
      'source', 'pwa'
    )
  );

  return jsonb_build_object(
    'orderId', v_order.id,
    'paymentIds', to_jsonb(v_payment_ids),
    'alreadyApplied', false,
    'dueAmount', v_due,
    'remainingAmount', v_remaining_due,
    'orderClosed', v_closed
  );
end;
$$;

revoke all on function public.apply_pos_order_payment(uuid, text, text, text, jsonb, uuid, uuid, uuid, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.apply_pos_order_payment(uuid, text, text, text, jsonb, uuid, uuid, uuid, uuid, uuid, uuid) to service_role;
