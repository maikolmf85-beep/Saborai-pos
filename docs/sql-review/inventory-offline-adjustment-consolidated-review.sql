-- BORRADOR CONSOLIDADO PARA REVISIÓN: NO APLICAR NI EJECUTAR EN SUPABASE.
-- Este archivo combina las propuestas revisadas para apply_offline_inventory y
-- apply_inventory_adjustment. No es una migración aprobada ni se afirma que esté listo
-- para Production. El SQL de este archivo no se ha ejecutado ni aplicado en la base.
--
-- Información de Production proporcionada por el usuario a partir de lectura autorizada:
--   * 20261105001603 inventory_stock_adjustment está aplicada; las columnas
--     pos_inventory_movements.requested_adjustment y resulting_stock existen.
--   * La RPC de ajuste desplegada usa idempotency_key = trim(p_operation_id) y compara
--     los campos persistidos al reintentar. Este borrador conserva esa clave exacta.
--   * Antes de la revocación aprobada, apply_offline_inventory permitía anon/authenticated
--     y no restringía recetas/ingredientes por sucursal. Tras la aprobación del usuario,
--     se aplicaron las dos sentencias de permisos y una consulta posterior verificó
--     anon/authenticated = false y service_role = true. Este archivo NO repite esas sentencias.
--   * La tabla pos_offline_inventory_operations no existía; este borrador la propone.
--
-- Dependencias que deben verificarse en una futura revisión independiente:
--   20261017000000_pos_core.sql: pos_branches, pos_orders, pos_menu_items,
--     pos_ingredients, pos_recipes, pos_inventory_movements y UNIQUE
--     (tenant_id, idempotency_key).
--   20261024010000_phase2_offline_inventory.sql: firma existente de
--     apply_offline_inventory(uuid,text,uuid,uuid,jsonb).
--   20261026020000_phase9_operational_scope.sql: trigger que deriva branch_id del
--     movimiento desde la orden y valida el tenant cuando order_id no es NULL.
--   20261105001603 inventory_stock_adjustment (informada como aplicada en Production):
--     columnas requested_adjustment/resulting_stock y RPC de ajuste actual.
--   El archivo de migración 20261105001603 no está en este checkout local; sus hechos
--     desplegados se conservan aquí como información aportada por el usuario, no como
--     algo que este borrador haya verificado en la base.
--
-- Dependencias de esquema: pos_ingredients.branch_id debe permitir NULL para inventario
-- compartido. Las columnas del ajuste se usan pero no se vuelven a añadir: la migración
-- desplegada ya las creó. La nueva tabla ledger se crea sin FK a la orden para que las
-- referencias idempotentes sobrevivan a cambios/retención de órdenes; esta decisión y
-- las retenciones requieren revisión. CREATE TABLE IF NOT EXISTS no corrige una tabla
-- preexistente con forma distinta.
--
-- Permisos: CREATE OR REPLACE conserva la ACL de la función offline existente. Por eso
-- se omiten intencionalmente los REVOKE/GRANT offline ya aplicados y verificados por el
-- usuario; no volver a ejecutarlos. La tabla ledger no concede acceso directo a roles
-- clientes ni a service_role: la RPC SECURITY DEFINER accede como su owner, que debe
-- tener permisos sobre la tabla y debe verificarse antes de una futura aplicación.
-- Para apply_inventory_adjustment se incluye el grant propuesto a service_role y el
-- revoke para roles cliente; su efecto sobre la ACL existente debe revisarse antes de uso.
-- service_role no autentica ni autoriza al empleado: el backend debe validar sesión,
-- tenant, sucursal, rol y actor, y nunca exponer su credencial al cliente.
--
-- Transición offline: la operación registra desde aquí el payload completo, pero las
-- filas históricas no guardan esa huella. Si hay movimientos legacy de una operación,
-- la RPC aborta y exige conciliación; operaciones antiguas sin movimientos no se pueden
-- identificar retrospectivamente. Antes de cualquier futuro despliegue hay que drenar
-- la cola offline, detener llamadas en vuelo y definir cómo conciliar casos ambiguos.
-- La clave de movimiento v2 es distinta de la legacy: no ejecutar versiones viejas y
-- nuevas concurrentemente; UNIQUE en movimientos no hace que dos formatos distintos
-- de clave se coordinen.
--
-- Transición de ajuste: la clave sigue siendo trim(p_operation_id), compatible con la
-- fila live ya existente. El advisory lock solo serializa versiones que tomen el mismo
-- lock; confirmar el protocolo live o drenar operaciones en vuelo durante el reemplazo.
-- No se han aplicado ni ejecutado las sentencias de este borrador.

-- -----------------------------------------------------------------------------
-- 1) Ledger interno de operaciones offline (tabla ausente según la lectura autorizada)
-- -----------------------------------------------------------------------------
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

-- -----------------------------------------------------------------------------
-- 2) RPC de ajuste de existencias: compatibilidad con la clave live trim(p_operation_id)
-- -----------------------------------------------------------------------------
create or replace function public.apply_inventory_adjustment(
  p_tenant_id uuid,
  p_operation_id text,
  p_created_by uuid,
  p_branch_id uuid,
  p_ingredient_id uuid,
  p_adjustment numeric,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  normalized_operation_id text;
  normalized_reason text;
  movement_key text;
  expected_movement_type text;
  inserted_movement_id uuid;
  existing_movement_id uuid;
  existing_ingredient_id uuid;
  existing_branch_id uuid;
  existing_movement_type text;
  existing_quantity numeric(14,4);
  existing_adjustment_request numeric(14,4);
  existing_reason text;
  existing_created_by uuid;
  existing_resulting_stock numeric(14,4);
  locked_stock numeric(14,4);
  available_stock numeric(14,4);
  applied_adjustment numeric(14,4);
  new_stock numeric(14,4);
begin
  if p_tenant_id is null
    or nullif(trim(p_operation_id), '') is null
    or p_branch_id is null
    or p_ingredient_id is null
    or p_adjustment is null
    or p_adjustment = 0
    or abs(p_adjustment) > 100000000
    or p_adjustment <> round(p_adjustment, 4)
    or (p_reason is not null and length(btrim(p_reason)) > 300) then
    raise exception 'Parámetros de ajuste de inventario inválidos';
  end if;

  normalized_operation_id := trim(p_operation_id);
  normalized_reason := coalesce(nullif(btrim(p_reason), ''), 'Ajuste de inventario');
  expected_movement_type := case when p_adjustment > 0 then 'RESTOCK' else 'ADJUSTMENT' end;
  movement_key := normalized_operation_id;

  -- Mantiene exactamente la clave legacy usada por Production: trim(p_operation_id).
  -- No versionar ni codificarla sin un plan de migración/backfill/dual-read.
  -- El advisory lock serializa llamadas que usan este mismo protocolo; la restricción
  -- UNIQUE (tenant_id, idempotency_key) protege la clave aun ante otros escritores.
  -- Durante una transición con versiones viejas y nuevas simultáneas, confirmar que
  -- ambas adquieren el mismo advisory lock o drenar llamadas en vuelo; la unicidad no
  -- garantiza por sí sola que implementaciones distintas resuelvan el conflicto igual.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext(p_tenant_id::text),
    pg_catalog.hashtext(normalized_operation_id)
  );

  -- Un reintento devuelve el resultado guardado, no el saldo actual posterior.
  select m.id, m.ingredient_id, m.branch_id, m.movement_type, m.quantity,
         m.requested_adjustment, m.reason, m.created_by, m.resulting_stock
    into existing_movement_id, existing_ingredient_id, existing_branch_id,
         existing_movement_type, existing_quantity, existing_adjustment_request,
         existing_reason, existing_created_by, existing_resulting_stock
  from public.pos_inventory_movements m
  where m.tenant_id = p_tenant_id
    and m.idempotency_key = movement_key;

  if found then
    if existing_ingredient_id is distinct from p_ingredient_id
      or existing_branch_id is distinct from p_branch_id
      or existing_movement_type is distinct from expected_movement_type
      or existing_adjustment_request is distinct from p_adjustment
      or existing_reason is distinct from normalized_reason
      or existing_created_by is distinct from p_created_by then
      raise exception 'La clave de operación ya fue usada con otros valores';
    end if;
    if existing_quantity is null or existing_quantity <= 0
      or (existing_movement_type = 'RESTOCK' and existing_quantity <> existing_adjustment_request)
      or (existing_movement_type = 'ADJUSTMENT' and existing_quantity > abs(existing_adjustment_request))
      or existing_resulting_stock is null or existing_resulting_stock < 0 then
      raise exception 'La operación idempotente existente no tiene un resultado válido';
    end if;

    return jsonb_build_object(
      'alreadyApplied', true,
      'movementId', existing_movement_id,
      'requestedAdjustment', existing_adjustment_request,
      'appliedAdjustment', case
        when existing_adjustment_request > 0 then existing_quantity
        else -existing_quantity
      end,
      'stockAfterOperation', existing_resulting_stock
    );
  end if;

  -- El contexto de operación debe ser una sucursal del mismo tenant.
  perform 1
  from public.pos_branches b
  where b.id = p_branch_id
    and b.tenant_id = p_tenant_id;
  if not found then
    raise exception 'La sucursal indicada no pertenece al tenant';
  end if;

  -- Se permite stock compartido (NULL) o propio de la sucursal elegida, pero
  -- nunca otro tenant ni un ingrediente perteneciente exclusivamente a otra sucursal.
  select i.current_stock
    into locked_stock
  from public.pos_ingredients i
  where i.id = p_ingredient_id
    and i.tenant_id = p_tenant_id
    and (i.branch_id is null or i.branch_id = p_branch_id)
  for update;

  if not found then
    raise exception 'El insumo no es compartido ni pertenece al tenant y sucursal indicados';
  end if;

  available_stock := greatest(0, locked_stock);
  applied_adjustment := case
    when p_adjustment < 0 then greatest(-available_stock, p_adjustment)
    else p_adjustment
  end;

  if applied_adjustment = 0 then
    raise exception 'No hay existencias disponibles para aplicar este ajuste negativo';
  end if;
  if abs(applied_adjustment) > 100000000
    or available_stock + applied_adjustment > 9999999999.9999 then
    raise exception 'El ajuste excede los límites permitidos del inventario';
  end if;

  new_stock := available_stock + applied_adjustment;

  -- branch_id conserva la sucursal operativa que originó el cambio, también para
  -- el inventario compartido. El tipo de movimiento y la cantidad son atómicos
  -- con la actualización de stock porque todo ocurre en esta misma transacción.
  insert into public.pos_inventory_movements (
    tenant_id,
    branch_id,
    ingredient_id,
    movement_type,
    quantity,
    reason,
    idempotency_key,
    created_by,
    requested_adjustment,
    resulting_stock
  ) values (
    p_tenant_id,
    p_branch_id,
    p_ingredient_id,
    expected_movement_type,
    abs(applied_adjustment),
    normalized_reason,
    movement_key,
    p_created_by,
    p_adjustment,
    new_stock
  )
  on conflict (tenant_id, idempotency_key) do nothing
  returning id into inserted_movement_id;

  if inserted_movement_id is null then
    -- Cubre la clave legacy escrita por otro proceso después de la primera lectura;
    -- solo aceptar si el movimiento conserva exactamente esta solicitud.
    select m.id, m.ingredient_id, m.branch_id, m.movement_type, m.quantity,
           m.requested_adjustment, m.reason, m.created_by, m.resulting_stock
      into existing_movement_id, existing_ingredient_id, existing_branch_id,
           existing_movement_type, existing_quantity, existing_adjustment_request,
           existing_reason, existing_created_by, existing_resulting_stock
    from public.pos_inventory_movements m
    where m.tenant_id = p_tenant_id
      and m.idempotency_key = movement_key;

    if not found then
      raise exception 'No se pudo resolver la clave de idempotencia concurrente';
    end if;
    if existing_ingredient_id is distinct from p_ingredient_id
      or existing_branch_id is distinct from p_branch_id
      or existing_movement_type is distinct from expected_movement_type
      or existing_adjustment_request is distinct from p_adjustment
      or existing_reason is distinct from normalized_reason
      or existing_created_by is distinct from p_created_by then
      raise exception 'La clave de operación ya fue usada con otros valores';
    end if;
    if existing_quantity is null or existing_quantity <= 0
      or (existing_movement_type = 'RESTOCK' and existing_quantity <> existing_adjustment_request)
      or (existing_movement_type = 'ADJUSTMENT' and existing_quantity > abs(existing_adjustment_request))
      or existing_resulting_stock is null or existing_resulting_stock < 0 then
      raise exception 'La operación idempotente existente no tiene un resultado válido';
    end if;

    return jsonb_build_object(
      'alreadyApplied', true,
      'movementId', existing_movement_id,
      'requestedAdjustment', existing_adjustment_request,
      'appliedAdjustment', case
        when existing_adjustment_request > 0 then existing_quantity
        else -existing_quantity
      end,
      'stockAfterOperation', existing_resulting_stock
    );
  end if;

  update public.pos_ingredients i
  set current_stock = new_stock
  where i.id = p_ingredient_id
    and i.tenant_id = p_tenant_id
    and (i.branch_id is null or i.branch_id = p_branch_id)
  returning i.current_stock into new_stock;

  if not found then
    raise exception 'No se pudo actualizar el insumo compartido o de la sucursal indicada';
  end if;

  return jsonb_build_object(
    'alreadyApplied', false,
    'movementId', inserted_movement_id,
    'requestedAdjustment', p_adjustment,
    'appliedAdjustment', applied_adjustment,
    'stockAfterOperation', new_stock
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 3) Permisos propuestos para la RPC de ajuste
-- -----------------------------------------------------------------------------
revoke all on function public.apply_inventory_adjustment(uuid, text, uuid, uuid, uuid, numeric, text)
  from public, anon, authenticated;
grant execute on function public.apply_inventory_adjustment(uuid, text, uuid, uuid, uuid, numeric, text)
  to service_role;

-- ACL de apply_offline_inventory: no hay REVOKE/GRANT aquí intencionalmente.
-- La ACL actual fue modificada y verificada por el usuario; CREATE OR REPLACE debe conservarla.
