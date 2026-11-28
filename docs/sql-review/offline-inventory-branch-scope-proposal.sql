-- BORRADOR DE REVISIÓN: NO APLICAR NI EJECUTAR.
-- No es una migración aprobada ni una declaración de que el esquema remoto esté listo.
-- Requiere revisar el esquema realmente desplegado, el drenaje de la cola offline y
-- la compatibilidad de los movimientos históricos antes de cualquier propuesta de aplicación.
--
-- Alcance: sustituye apply_offline_inventory para limitar el menú, recetas e insumos
-- a la sucursal de la orden, permitiendo ingredientes compartidos (branch_id IS NULL).
-- El endpoint de esta rama resuelve menuItemId a un UUID remoto dentro del tenant y la
-- sucursal antes de invocar la RPC.
--
-- Dependencias versionadas inspeccionadas en el repositorio:
--   20261017000000_pos_core.sql:
--     pos_branches(id, tenant_id), pos_orders(id, tenant_id, branch_id),
--     pos_menu_items(id, tenant_id, branch_id), pos_ingredients
--       (id, tenant_id, branch_id NULLABLE, current_stock),
--     pos_recipes(tenant_id, menu_item_id, ingredient_id, quantity),
--     pos_inventory_movements(tenant_id, branch_id, ingredient_id, order_id,
--       movement_type, quantity, reason, idempotency_key, created_by) y UNIQUE
--       (tenant_id, idempotency_key); habilita RLS en las tablas.
--   20261024010000_phase2_offline_inventory.sql:
--     firma existente apply_offline_inventory(uuid,text,uuid,uuid,jsonb).
--   20261026020000_phase9_operational_scope.sql:
--     trigger de movimientos; si order_id no es NULL, branch_id del movimiento se
--     deriva de la orden y se valida contra el tenant. Esta RPC escribe la sucursal
--     de la orden, por lo que el trigger conserva ese alcance.
--
-- Esta propuesta añade una tabla interna de idempotencia; las migraciones versionadas
-- no la crean. El ledger guarda p_items completo, orden, actor y resultado dentro de
-- la misma transacción. Una repetición idéntica devuelve el resultado original; una
-- repetición que cambie cualquier parte de esos datos se rechaza. El orden del arreglo
-- sí forma parte del payload; el orden de claves dentro de cada objeto JSONB no.
-- Las claves de movimiento v2 usan un namespace codificado distinto al esquema legado.
-- Si se encuentran movimientos con claves del esquema legado para la misma operación,
-- el RPC aborta: las filas históricas no contienen una huella completa y no permiten
-- probar que el payload nuevo sea el original. Operaciones históricas sin movimiento
-- tampoco pueden reconstruirse. Antes de desplegar haría falta drenar/reconciliar la
-- cola offline y definir un plan para esos casos. Esto no se puede resolver solo con
-- los archivos versionados del repositorio.
--
-- No crea columnas en las tablas base, no modifica datos existentes y no sincroniza
-- catálogo/recetas. No afirma estar listo para Production ni debe aplicarse sin una
-- revisión y aprobación independiente.
-- La RPC SECURITY DEFINER se concede solo a service_role; no autentica ni autoriza al
-- empleado final. El endpoint debe derivar tenant/actor de una sesión validada y no
-- confiar en campos del cliente. No se comprobó en este trabajo el esquema desplegado.

create table if not exists public.pos_offline_inventory_operations (
  tenant_id uuid not null,
  operation_id text not null,
  order_id uuid not null,
  created_by uuid,
  request_payload jsonb not null,
  result jsonb,
  created_at timestamptz not null default now(),
  constraint pos_offline_inventory_operations_pk
    primary key (tenant_id, operation_id),
  constraint pos_offline_inventory_operations_operation_id_check
    check (length(btrim(operation_id)) between 1 and 160),
  constraint pos_offline_inventory_operations_payload_check
    check (jsonb_typeof(request_payload) = 'array'),
  constraint pos_offline_inventory_operations_result_check
    check (result is null or jsonb_typeof(result) = 'object')
);

comment on table public.pos_offline_inventory_operations is
  'Ledger interno de idempotencia para apply_offline_inventory; guarda la solicitud y resultado originales.';

alter table public.pos_offline_inventory_operations enable row level security;
revoke all on table public.pos_offline_inventory_operations
  from public, anon, authenticated, service_role;

create or replace function public.apply_offline_inventory(
  p_tenant_id uuid,
  p_operation_id text,
  p_created_by uuid,
  p_order_id uuid,
  p_items jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  item jsonb;
  item_index integer;
  menu_item_id uuid;
  order_branch_id uuid;
  requested_quantity numeric;
  deduction numeric;
  movement_key text;
  encoded_operation_id text;
  inserted_movement_id uuid;
  existing_movement record;
  ingredient_row record;
  recipe_count integer;
  eligible_recipe_count integer;
  applied_count integer := 0;
  skipped_count integer := 0;
  operation_result jsonb;
  existing_payload jsonb;
  existing_order_id uuid;
  existing_created_by uuid;
  existing_result jsonb;
begin
  if p_tenant_id is null
    or nullif(btrim(p_operation_id), '') is null
    or p_operation_id is distinct from btrim(p_operation_id)
    or length(p_operation_id) > 160
    or p_order_id is null then
    raise exception 'Parámetros de inventario offline inválidos';
  end if;

  if p_items is null or jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'Los artículos de inventario deben ser una lista';
  end if;
  if jsonb_array_length(p_items) = 0 then
    raise exception 'La operación de inventario debe contener al menos un artículo';
  end if;
  if jsonb_array_length(p_items) > 500 then
    raise exception 'La operación supera el máximo de 500 artículos';
  end if;

  -- El tenant y la sucursal se derivan de la orden persistida, nunca del payload.
  select o.branch_id
    into order_branch_id
  from public.pos_orders o
  where o.id = p_order_id
    and o.tenant_id = p_tenant_id;

  if not found or order_branch_id is null then
    raise exception 'La orden no existe en el tenant indicado o no tiene sucursal';
  end if;

  -- Serializa por tenant/operación. La PK del ledger es la autoridad de unicidad;
  -- colisiones de hash solo pueden agregar serialización, no fusionar operaciones.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext(p_tenant_id::text),
    pg_catalog.hashtext(p_operation_id)
  );

  select op.request_payload, op.order_id, op.created_by, op.result
    into existing_payload, existing_order_id, existing_created_by, existing_result
  from public.pos_offline_inventory_operations op
  where op.tenant_id = p_tenant_id
    and op.operation_id = p_operation_id;

  if found then
    if existing_payload is distinct from p_items
      or existing_order_id is distinct from p_order_id
      or existing_created_by is distinct from p_created_by then
      raise exception 'La clave de operación ya fue usada con otro payload';
    end if;
    if existing_result is null then
      raise exception 'La operación idempotente existente no conserva un resultado válido';
    end if;
    return existing_result;
  end if;

  -- La implementación versionada usaba operation_id:item_index:ingredient_uuid y
  -- no registraba el payload completo. Rechazar esa clave histórica es más seguro
  -- que aceptar como completa una repetición que pudo haber omitido artículos.
  if exists (
    select 1
    from public.pos_inventory_movements m
    where m.tenant_id = p_tenant_id
      and left(m.idempotency_key, char_length(p_operation_id) + 1) = p_operation_id || ':'
      and substring(m.idempotency_key from char_length(p_operation_id) + 2)
        ~* '^[0-9]+:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ) then
    raise exception 'La operación tiene movimientos históricos sin huella del payload; requiere conciliación';
  end if;

  insert into public.pos_offline_inventory_operations (
    tenant_id, operation_id, order_id, created_by, request_payload
  ) values (
    p_tenant_id, p_operation_id, p_order_id, p_created_by, p_items
  );

  encoded_operation_id := pg_catalog.encode(
    pg_catalog.convert_to(p_operation_id, 'UTF8'),
    'hex'
  );

  for item, item_index in
    select entry.value, entry.ordinality::integer
    from jsonb_array_elements(p_items) with ordinality as entry(value, ordinality)
  loop
    if jsonb_typeof(item) is distinct from 'object' then
      raise exception 'Un artículo de inventario tiene formato inválido';
    end if;

    begin
      requested_quantity := (item->>'quantity')::numeric;
    exception when invalid_text_representation or numeric_value_out_of_range then
      raise exception 'La cantidad de un artículo de inventario no es válida';
    end;

    if requested_quantity is null
      or requested_quantity <= 0
      or requested_quantity > 1000000
      or requested_quantity <> round(requested_quantity, 3) then
      raise exception 'La cantidad de un artículo de inventario está fuera de rango';
    end if;

    if coalesce(item->>'menuItemId', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
      raise exception 'El artículo no contiene un UUID remoto de menú válido';
    end if;
    menu_item_id := (item->>'menuItemId')::uuid;

    -- Defensa adicional: el ID debe pertenecer al tenant y ser global o de la
    -- sucursal de la orden. No se confía en nombre ni sucursal enviados por el POS.
    perform 1
    from public.pos_menu_items mi
    where mi.id = menu_item_id
      and mi.tenant_id = p_tenant_id
      and (mi.branch_id is null or mi.branch_id = order_branch_id);

    if not found then
      raise exception 'El producto no pertenece al tenant y sucursal de la orden';
    end if;

    select count(*)::integer
      into recipe_count
    from public.pos_recipes r
    where r.menu_item_id = menu_item_id
      and r.tenant_id = p_tenant_id;

    if recipe_count = 0 then
      skipped_count := skipped_count + 1;
      continue;
    end if;

    eligible_recipe_count := 0;
    for ingredient_row in
      select r.ingredient_id, r.quantity
      from public.pos_recipes r
      join public.pos_ingredients i
        on i.id = r.ingredient_id
       and i.tenant_id = p_tenant_id
       and (i.branch_id is null or i.branch_id = order_branch_id)
      where r.menu_item_id = menu_item_id
        and r.tenant_id = p_tenant_id
      order by r.ingredient_id
      for update of i
    loop
      eligible_recipe_count := eligible_recipe_count + 1;
      deduction := round(ingredient_row.quantity * requested_quantity, 4);
      if deduction is null or deduction <= 0 or deduction > 100000000 then
        raise exception 'La receta genera un descuento de inventario inválido';
      end if;

      movement_key := pg_catalog.format(
        'offline-inventory-v2:%s:%s:%s',
        encoded_operation_id,
        item_index,
        ingredient_row.ingredient_id
      );
      inserted_movement_id := null;

      insert into public.pos_inventory_movements (
        tenant_id,
        branch_id,
        ingredient_id,
        order_id,
        movement_type,
        quantity,
        reason,
        idempotency_key,
        created_by
      ) values (
        p_tenant_id,
        order_branch_id,
        ingredient_row.ingredient_id,
        p_order_id,
        'SALE',
        deduction,
        'Venta sincronizada desde POS offline',
        movement_key,
        p_created_by
      )
      on conflict (tenant_id, idempotency_key) do nothing
      returning id into inserted_movement_id;

      if inserted_movement_id is null then
        -- No vuelve a descontar; además valida que la clave v2 no se haya reutilizado
        -- para otro movimiento por una escritura externa o una anomalía histórica.
        select m.order_id, m.branch_id, m.ingredient_id, m.movement_type,
               m.quantity, m.reason, m.created_by
          into existing_movement
        from public.pos_inventory_movements m
        where m.tenant_id = p_tenant_id
          and m.idempotency_key = movement_key;

        if not found
          or existing_movement.order_id is distinct from p_order_id
          or existing_movement.branch_id is distinct from order_branch_id
          or existing_movement.ingredient_id is distinct from ingredient_row.ingredient_id
          or existing_movement.movement_type is distinct from 'SALE'
          or existing_movement.quantity is distinct from deduction
          or existing_movement.reason is distinct from 'Venta sincronizada desde POS offline'
          or existing_movement.created_by is distinct from p_created_by then
          raise exception 'La clave de movimiento ya fue usada con otros valores';
        end if;
        skipped_count := skipped_count + 1;
      else
        update public.pos_ingredients i
        set current_stock = greatest(0, i.current_stock - deduction)
        where i.id = ingredient_row.ingredient_id
          and i.tenant_id = p_tenant_id
          and (i.branch_id is null or i.branch_id = order_branch_id);

        if not found then
          raise exception 'No se pudo actualizar el insumo de la sucursal indicada';
        end if;
        applied_count := applied_count + 1;
      end if;
    end loop;

    if eligible_recipe_count <> recipe_count then
      -- Si una receta mezcla insumos de otra sucursal, abortar todo el RPC para no
      -- aceptar una venta con descuento de inventario incompleto.
      raise exception 'La receta contiene insumos ajenos a la sucursal y no compartidos';
    end if;
  end loop;

  operation_result := jsonb_build_object(
    'appliedCount', applied_count,
    'skippedCount', skipped_count
  );

  update public.pos_offline_inventory_operations op
  set result = operation_result
  where op.tenant_id = p_tenant_id
    and op.operation_id = p_operation_id;

  if not found then
    raise exception 'No se pudo guardar el resultado idempotente de inventario';
  end if;

  return operation_result;
end;
$$;

revoke all on function public.apply_offline_inventory(uuid, text, uuid, uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.apply_offline_inventory(uuid, text, uuid, uuid, jsonb)
  to service_role;
