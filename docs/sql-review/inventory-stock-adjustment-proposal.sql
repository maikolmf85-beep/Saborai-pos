-- BORRADOR DE REVISIÓN: NO APLICAR NI EJECUTAR.
-- No es una migración aprobada ni una declaración de que el esquema remoto esté listo.
-- Requiere verificar el esquema desplegado y revisar el contrato de cualquier endpoint
-- que la invoque antes de proponer su aplicación.
--
-- Alcance de la propuesta: ajuste atómico e idempotente de un ingrediente identificado
-- por UUID remoto. No sincroniza el catálogo local, recetas ni crea un mapeo durable de
-- IDs. La resolución por nombre es una compatibilidad transitoria del endpoint de esta
-- rama; los homónimos deben rechazarse.
--
-- Dependencias versionadas inspeccionadas en el repositorio:
--   20261017000000_pos_core.sql:
--     pos_branches(id, tenant_id), pos_ingredients(id, tenant_id, branch_id NULLABLE,
--       current_stock) y pos_inventory_movements(branch_id NULLABLE, ingredient_id,
--       movement_type, quantity, reason, idempotency_key, created_by), con UNIQUE
--       (tenant_id, idempotency_key); habilita RLS.
--   20261026020000_phase9_operational_scope.sql:
--     trigger que valida que un branch_id no nulo de movimiento pertenezca al tenant.
--     Como estos ajustes no tienen order_id, el trigger conserva p_branch_id y valida
--     su tenant; no deriva sucursal de una orden.
--
-- Criterio explícito de alcance: el ingrediente pedido se acepta si pertenece al tenant
-- y su branch_id es NULL (stock compartido) o es igual a p_branch_id (stock de sucursal).
-- p_branch_id es obligatorio y representa la sucursal operativa desde la que se registra
-- el ajuste. El movimiento guarda esa sucursal operativa aunque el ingrediente sea
-- compartido; no significa que el stock compartido pase a ser propiedad de esa sucursal.
-- Esta interpretación concuerda con que los movimientos de venta se atribuyen a la
-- sucursal de la orden, pero debe confirmarse con los reportes operativos antes de uso.
-- Nunca se busca un ingrediente por nombre dentro de la RPC ni se permite otro tenant.
--
-- Según la lectura autorizada compartida por el usuario, Production ya tiene aplicada
-- la migración 20261105001603 inventory_stock_adjustment y ambas columnas existen allí.
-- Esa migración no aparece en este checkout local; no se volvió a consultar Production.
-- Se conservan los ADD COLUMN IF NOT EXISTS como guardas no-op cuando ya existen, no como
-- prueba de esquema: tampoco verifican el tipo de columnas existentes.
-- La RPC conserva la clave desplegada: idempotency_key = trim(p_operation_id). Cambiarla
-- a un namespace/hex haría que un reintento no encontrara su movimiento anterior y podría
-- aplicar el ajuste otra vez. No aplicar sin aprobación explícita.
-- La RPC SECURITY DEFINER se concede solo a service_role; no autentica ni autoriza al
-- empleado final. El endpoint debe validar sesión, rol, tenant, sucursal operativa y
-- actor. En el código revisado no se encontró un caller de esta RPC; el SQL no integra
-- por sí solo el ajuste en el flujo de la aplicación.

alter table public.pos_inventory_movements
  add column if not exists requested_adjustment numeric(14,4),
  add column if not exists resulting_stock numeric(14,4);

comment on column public.pos_inventory_movements.requested_adjustment is
  'Cantidad firmada solicitada a apply_inventory_adjustment; valida que un reintento use los mismos parámetros.';
comment on column public.pos_inventory_movements.resulting_stock is
  'Saldo de pos_ingredients al completar el ajuste; conserva el resultado original para reintentos.';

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

revoke all on function public.apply_inventory_adjustment(uuid, text, uuid, uuid, uuid, numeric, text)
  from public, anon, authenticated;
grant execute on function public.apply_inventory_adjustment(uuid, text, uuid, uuid, uuid, numeric, text)
  to service_role;
