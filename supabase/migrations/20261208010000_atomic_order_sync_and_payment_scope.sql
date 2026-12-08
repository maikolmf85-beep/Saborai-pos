-- NUEVA MIGRACIÓN: requiere aprobación expresa de Maikol antes de aplicarse.
-- Dependencias:
--   20261017000000_pos_core.sql (pos_orders, pos_order_items, pos_menu_items).
--   20261208000000_atomic_order_payment_validation.sql (sub_account_id,
--     cash_register_id/terminal_id en órdenes y la RPC original de pagos de 11 argumentos).
-- Integración runtime: api/offline/sync.ts suministra operation_id desde UPDATE_TABLE;
--   20261021010000_offline_sync.sql agrega idempotencia de request_id para auditoría,
--   pero no es una dependencia DDL para crear los objetos de este archivo.
-- Aplicar después de las dependencias SQL indicadas arriba.
-- No modifica ni vuelve a aplicar la migración anterior ni altera su historial.
-- El coordinador debe revisar y aprobar exactamente este archivo antes de
-- cualquier aplicación en Supabase.

create table if not exists public.pos_order_item_sync_operations (
  tenant_id uuid not null,
  operation_id text not null check (length(operation_id) between 1 and 160),
  order_id uuid not null references public.pos_orders(id) on delete cascade,
  payload_fingerprint text not null check (payload_fingerprint ~ '^[0-9a-f]{64}$'),
  item_count integer not null check (item_count >= 0),
  created_at timestamptz not null default now(),
  primary key (tenant_id, operation_id)
);

alter table public.pos_order_item_sync_operations enable row level security;
revoke all on table public.pos_order_item_sync_operations from public, anon, authenticated, service_role;

create or replace function public.replace_pos_order_items_atomic(
  p_tenant_id uuid,
  p_order_id uuid,
  p_operation_id text,
  p_items jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_order record;
  v_existing public.pos_order_item_sync_operations%rowtype;
  v_fingerprint text;
  v_item_count integer;
begin
  if p_tenant_id is null
    or p_order_id is null
    or nullif(trim(p_operation_id), '') is null
    or length(p_operation_id) > 160 then
    raise exception 'La solicitud de sincronización de partidas no es válida';
  end if;
  if p_items is null or jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'Las partidas de la orden deben ser una lista';
  end if;
  v_item_count := jsonb_array_length(p_items);

  -- Serializa reemplazos y pagos para la misma orden. El lock se conserva
  -- durante el DELETE, el INSERT y el registro idempotente de esta llamada.
  select o.id, o.branch_id, o.status
    into v_order
  from public.pos_orders o
  where o.id = p_order_id
    and o.tenant_id = p_tenant_id
  for update;
  if not found then
    raise exception 'La orden no existe o no pertenece al restaurante';
  end if;

  v_fingerprint := encode(digest(convert_to(p_items::text, 'UTF8'), 'sha256'), 'hex');
  select * into v_existing
  from public.pos_order_item_sync_operations op
  where op.tenant_id = p_tenant_id
    and op.operation_id = p_operation_id;
  if found then
    if v_existing.order_id is distinct from p_order_id
      or v_existing.payload_fingerprint is distinct from v_fingerprint then
      raise exception 'La clave de sincronización ya se usó con otra orden o partidas'
        using errcode = '23505';
    end if;
    return jsonb_build_object(
      'orderId', p_order_id,
      'operationId', p_operation_id,
      'itemCount', v_existing.item_count,
      'alreadyApplied', true
    );
  end if;

  if v_order.status in ('CLOSED', 'CANCELLED') then
    raise exception 'La orden ya está cerrada o cancelada; no se pueden cambiar sus partidas';
  end if;

  if exists (
    select 1
    from jsonb_to_recordset(p_items) as item(
      menu_item_id uuid,
      name_snapshot text,
      quantity numeric,
      sub_account_id integer,
      unit_price numeric,
      tax_rate numeric,
      modifiers jsonb,
      notes text,
      station text,
      kds_status text
    )
    where item.menu_item_id is null
      or nullif(btrim(item.name_snapshot), '') is null
      or item.quantity is null or item.quantity <= 0
      or item.quantity <> round(item.quantity, 3)
      or item.sub_account_id is null or item.sub_account_id <= 0
      or item.unit_price is null or item.unit_price < 0
      or item.unit_price <> round(item.unit_price, 2)
      or item.tax_rate is null or item.tax_rate not in (0, 0.01, 0.02, 0.04, 0.08, 0.13)
      or item.modifiers is null or jsonb_typeof(item.modifiers) is distinct from 'array'
      or item.kds_status is null or item.kds_status not in ('PENDING', 'IN_PREPARATION', 'READY', 'SERVED')
      or (item.station is not null and item.station not in ('Cocina', 'Bar', 'Postres'))
  ) then
    raise exception 'Una o más partidas no tienen datos válidos';
  end if;

  if exists (
    select 1
    from jsonb_to_recordset(p_items) as item(menu_item_id uuid)
    left join public.pos_menu_items menu
      on menu.id = item.menu_item_id
      and menu.tenant_id = p_tenant_id
      and (menu.branch_id is null or menu.branch_id = v_order.branch_id)
    where menu.id is null
  ) then
    raise exception 'Una o más partidas no pertenecen al catálogo autorizado de la orden';
  end if;

  -- Esta función se invoca como un único RPC/statement: PostgreSQL revierte el
  -- DELETE, el INSERT y el ledger juntos ante cualquier error.
  delete from public.pos_order_items i
  where i.tenant_id = p_tenant_id
    and i.order_id = p_order_id;

  insert into public.pos_order_items (
    tenant_id, order_id, menu_item_id, name_snapshot, quantity, sub_account_id,
    unit_price, tax_rate, modifiers, notes, station, kds_status
  )
  select
    p_tenant_id,
    p_order_id,
    item.menu_item_id,
    item.name_snapshot,
    item.quantity,
    item.sub_account_id,
    item.unit_price,
    item.tax_rate,
    item.modifiers,
    item.notes,
    item.station,
    item.kds_status
  from jsonb_to_recordset(p_items) as item(
    menu_item_id uuid,
    name_snapshot text,
    quantity numeric,
    sub_account_id integer,
    unit_price numeric,
    tax_rate numeric,
    modifiers jsonb,
    notes text,
    station text,
    kds_status text
  );

  insert into public.pos_order_item_sync_operations (
    tenant_id, operation_id, order_id, payload_fingerprint, item_count
  ) values (
    p_tenant_id, p_operation_id, p_order_id, v_fingerprint, v_item_count
  );

  return jsonb_build_object(
    'orderId', p_order_id,
    'operationId', p_operation_id,
    'itemCount', v_item_count,
    'alreadyApplied', false
  );
end;
$$;

revoke all on function public.replace_pos_order_items_atomic(uuid, uuid, text, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.replace_pos_order_items_atomic(uuid, uuid, text, jsonb)
  to service_role;

-- El RPC existente conserva toda su validación, lock, cálculo e idempotencia.
-- Se renombra como implementación interna y se publica una envoltura con una
-- comparación atómica del scope efectivo contra la fila bloqueada de la orden.
do $$
begin
  if to_regprocedure('public.apply_pos_order_payment_legacy_scope_validation(uuid,text,text,text,jsonb,uuid,uuid,uuid,uuid,uuid,uuid)') is null then
    if to_regprocedure('public.apply_pos_order_payment(uuid,text,text,text,jsonb,uuid,uuid,uuid,uuid,uuid,uuid)') is null then
      raise exception 'No existe la RPC de pagos requerida por esta migración';
    end if;
    execute 'alter function public.apply_pos_order_payment(uuid, text, text, text, jsonb, uuid, uuid, uuid, uuid, uuid, uuid) rename to apply_pos_order_payment_legacy_scope_validation';
  end if;
end;
$$;

revoke all on function public.apply_pos_order_payment_legacy_scope_validation(uuid, text, text, text, jsonb, uuid, uuid, uuid, uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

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
begin
  if p_tenant_id is null or nullif(trim(p_order_number), '') is null then
    raise exception 'La solicitud de pago no es válida';
  end if;

  -- Bloquea la orden antes de comparar y mantiene el lock mientras delega en
  -- la función original. Así los valores efectivos insertados no pueden
  -- divergir de branch/register/shift/terminal de esa misma orden.
  select o.id, o.branch_id, o.cash_register_id, o.cash_shift_id, o.terminal_id
    into v_order
  from public.pos_orders o
  where o.tenant_id = p_tenant_id
    and o.idempotency_key = concat('order:', p_tenant_id::text, ':', trim(p_order_number))
  limit 1
  for update;
  if not found then
    raise exception 'La orden aún no existe en la nube; se reintentará después de sincronizar la comanda';
  end if;

  if coalesce(p_branch_id, v_order.branch_id) is distinct from v_order.branch_id then
    raise exception 'La sucursal del cobro no coincide con la orden';
  end if;
  if coalesce(p_cash_register_id, v_order.cash_register_id) is distinct from v_order.cash_register_id then
    raise exception 'La caja del cobro no coincide con la orden';
  end if;
  if coalesce(p_cash_shift_id, v_order.cash_shift_id) is distinct from v_order.cash_shift_id then
    raise exception 'El turno del cobro no coincide con la orden';
  end if;
  if coalesce(p_terminal_id, v_order.terminal_id) is distinct from v_order.terminal_id then
    raise exception 'La terminal del cobro no coincide con la orden';
  end if;

  return public.apply_pos_order_payment_legacy_scope_validation(
    p_tenant_id,
    p_order_number,
    p_operation_id,
    p_account_id,
    p_payments,
    p_branch_id,
    p_cash_register_id,
    p_cash_shift_id,
    p_terminal_id,
    p_actor_user_id,
    p_actor_employee_id
  );
end;
$$;

-- Mantener el cuarto argumento p_account_id (text) en ambas firmas ACL.
revoke all on function public.apply_pos_order_payment(uuid, text, text, text, jsonb, uuid, uuid, uuid, uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.apply_pos_order_payment(uuid, text, text, text, jsonb, uuid, uuid, uuid, uuid, uuid, uuid)
  to service_role;
