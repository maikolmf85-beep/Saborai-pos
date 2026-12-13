-- NUEVA VARIANTE COMPATIBLE: requiere revisión y aprobación explícitas; no aplicar automáticamente.
-- No hereda la aprobación previa de table-account-transfer-atomic.sql.
-- Mantiene la firma desplegada de 8 parámetros y agrega la de 9 con fingerprint.
-- Dependencias:
--   * 20261017000000_pos_core.sql: pgcrypto, pos_branches, pos_tables, pos_orders y pos_audit_events.
--   * 20261021010000_offline_sync.sql: índice único tenant/request_id para reintentos.
--   * 20261026000000_phase8_central_cash_registers.sql: linked_zones en pos_cash_registers.
--   * 20261028210000_pos_employee_sessions.sql: actor_employee_id en pos_audit_events.
--   * Debe existir public.pos_employees, referenciada por actor_employee_id.
-- Esta propuesta no crea migración ejecutable ni se aplica en este alcance.
-- La huella SHA-256 comparte con cliente/API el formato length-prefixed UTF-8:
-- tenantId, operationId, orderNumber, branchCode y todos los campos de ambas mesas.
-- Coordenadas/rotación se redondean a seis decimales antes del hash.

begin;

-- RPC principal: la nueva firma recibe y valida la huella completa.
create or replace function public.transfer_pos_table_account(
  p_tenant_id uuid,
  p_operation_id text,
  p_actor_user_id uuid,
  p_actor_employee_id uuid,
  p_order_number text,
  p_branch_code text,
  p_source_table jsonb,
  p_destination_table jsonb,
  p_fingerprint text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_branch_id uuid;
  v_order_id uuid;
  v_order_branch_id uuid;
  v_order_table_id uuid;
  v_requested_source_table_id uuid;
  v_requested_destination_table_id uuid;
  v_source_table_id uuid;
  v_destination_table_id uuid;
  v_source_status text;
  v_order_status text;
  v_destination_status text;
  v_source_table_number integer;
  v_destination_table_number integer;
  v_source_seats integer;
  v_destination_seats integer;
  v_source_name text;
  v_source_zone text;
  v_destination_name text;
  v_destination_zone text;
  v_source_position jsonb;
  v_destination_position jsonb;
  v_target_count integer;
  v_open_order_count integer;
  v_existing_action text;
  v_existing_metadata jsonb;
  v_fingerprint_input text;
  v_expected_fingerprint text;
  v_legacy_fingerprint text;
  v_result jsonb;
  v_first_lock_number integer;
  v_second_lock_number integer;
begin
  if p_tenant_id is null
     or p_actor_user_id is null
     or nullif(btrim(p_operation_id), '') is null
     or length(p_operation_id) > 160
     or nullif(btrim(p_order_number), '') is null
     or length(p_order_number) > 80
     or nullif(btrim(p_branch_code), '') is null
     or btrim(p_branch_code) !~ '^[0-9]{3}$'
     or p_fingerprint is null
     or p_fingerprint !~ '^[0-9a-f]{64}$'
     or p_source_table is null
     or p_destination_table is null
     or jsonb_typeof(p_source_table) is distinct from 'object'
     or jsonb_typeof(p_destination_table) is distinct from 'object'
     or jsonb_object_length(p_source_table) <> 9
     or jsonb_object_length(p_destination_table) <> 9 then
    raise exception 'La solicitud completa o su fingerprint no son válidos.' using errcode = '22023';
  end if;

  if p_actor_employee_id is not null and not exists (
    select 1
      from public.pos_employees e
     where e.id = p_actor_employee_id
       and e.tenant_id = p_tenant_id
       and e.is_active = true
  ) then
    raise exception 'El empleado actor no pertenece al restaurante o está inactivo.' using errcode = '22023';
  end if;

  if not (p_source_table ?& array['id', 'number', 'name', 'zone', 'seats', 'shape', 'x', 'y', 'rotation'])
     or not (p_destination_table ?& array['id', 'number', 'name', 'zone', 'seats', 'shape', 'x', 'y', 'rotation'])
     or coalesce(p_source_table->>'id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     or coalesce(p_destination_table->>'id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     or jsonb_typeof(p_source_table->'number') is distinct from 'number'
     or jsonb_typeof(p_destination_table->'number') is distinct from 'number'
     or coalesce(p_source_table->>'number', '') !~ '^[1-9][0-9]{0,5}$'
     or coalesce(p_destination_table->>'number', '') !~ '^[1-9][0-9]{0,5}$'
     or jsonb_typeof(p_source_table->'seats') is distinct from 'number'
     or jsonb_typeof(p_destination_table->'seats') is distinct from 'number'
     or coalesce(p_source_table->>'seats', '') !~ '^[1-9][0-9]?$'
     or coalesce(p_destination_table->>'seats', '') !~ '^[1-9][0-9]?$'
     or jsonb_typeof(p_source_table->'x') is distinct from 'number'
     or jsonb_typeof(p_source_table->'y') is distinct from 'number'
     or jsonb_typeof(p_source_table->'rotation') is distinct from 'number'
     or jsonb_typeof(p_destination_table->'x') is distinct from 'number'
     or jsonb_typeof(p_destination_table->'y') is distinct from 'number'
     or jsonb_typeof(p_destination_table->'rotation') is distinct from 'number'
     or jsonb_typeof(p_source_table->'name') is distinct from 'string'
     or jsonb_typeof(p_source_table->'zone') is distinct from 'string'
     or jsonb_typeof(p_destination_table->'name') is distinct from 'string'
     or jsonb_typeof(p_destination_table->'zone') is distinct from 'string'
     or jsonb_typeof(p_source_table->'shape') is distinct from 'string'
     or jsonb_typeof(p_destination_table->'shape') is distinct from 'string'
     or p_source_table->>'shape' not in ('square', 'round', 'bar')
     or p_destination_table->>'shape' not in ('square', 'round', 'bar')
     or (p_source_table->>'x')::numeric not between 0 and 100
     or (p_source_table->>'y')::numeric not between 0 and 100
     or abs((p_source_table->>'rotation')::numeric) > 3600
     or (p_destination_table->>'x')::numeric not between 0 and 100
     or (p_destination_table->>'y')::numeric not between 0 and 100
     or abs((p_destination_table->>'rotation')::numeric) > 3600
     or (p_source_table->>'seats')::integer > 50
     or (p_destination_table->>'seats')::integer > 50
     or nullif(btrim(p_source_table->>'name'), '') is null
     or nullif(btrim(p_source_table->>'zone'), '') is null
     or nullif(btrim(p_destination_table->>'name'), '') is null
     or nullif(btrim(p_destination_table->>'zone'), '') is null
     or length(btrim(p_source_table->>'name')) > 120
     or length(btrim(p_source_table->>'zone')) > 120
     or length(btrim(p_destination_table->>'name')) > 120
     or length(btrim(p_destination_table->>'zone')) > 120 then
    raise exception 'La estructura completa de las mesas no es válida.' using errcode = '22023';
  end if;

  v_requested_source_table_id := (p_source_table->>'id')::uuid;
  v_requested_destination_table_id := (p_destination_table->>'id')::uuid;
  if v_requested_source_table_id = v_requested_destination_table_id
     or (p_source_table->>'number')::integer = (p_destination_table->>'number')::integer then
    raise exception 'El ID y número de origen deben ser distintos del ID y número destino.' using errcode = '22023';
  end if;

  -- Must match src/services/tableAccountTransferFingerprint.ts exactly.
  select string_agg(
           octet_length(convert_to(part, 'UTF8'))::text || ':' || part,
           '|' order by ord
         )
    into v_fingerprint_input
    from unnest(array[
      lower(p_tenant_id::text),
      btrim(p_operation_id),
      btrim(p_order_number),
      btrim(p_branch_code),
      lower(v_requested_source_table_id::text),
      (p_source_table->>'number')::integer::text,
      btrim(p_source_table->>'name'),
      btrim(p_source_table->>'zone'),
      (p_source_table->>'seats')::integer::text,
      p_source_table->>'shape',
      to_char(round((p_source_table->>'x')::numeric, 6), 'FM999999999999990.000000'),
      to_char(round((p_source_table->>'y')::numeric, 6), 'FM999999999999990.000000'),
      to_char(round((p_source_table->>'rotation')::numeric, 6), 'FM999999999999990.000000'),
      lower(v_requested_destination_table_id::text),
      (p_destination_table->>'number')::integer::text,
      btrim(p_destination_table->>'name'),
      btrim(p_destination_table->>'zone'),
      (p_destination_table->>'seats')::integer::text,
      p_destination_table->>'shape',
      to_char(round((p_destination_table->>'x')::numeric, 6), 'FM999999999999990.000000'),
      to_char(round((p_destination_table->>'y')::numeric, 6), 'FM999999999999990.000000'),
      to_char(round((p_destination_table->>'rotation')::numeric, 6), 'FM999999999999990.000000')
    ]) with ordinality as parts(part, ord);
  v_expected_fingerprint := encode(digest(convert_to(v_fingerprint_input, 'UTF8'), 'sha256'), 'hex');
  if v_expected_fingerprint is distinct from p_fingerprint then
    raise exception 'El fingerprint completo no coincide con la solicitud del traslado.' using errcode = '22023';
  end if;
  -- Accept the former eight-parameter hash only to recognize an already-audited
  -- operation created before this compatible migration; never use it for a new write.
  v_legacy_fingerprint := encode(digest(convert_to(jsonb_build_object(
    'orderNumber', btrim(p_order_number),
    'branchCode', btrim(p_branch_code),
    'sourceTable', p_source_table,
    'destinationTable', p_destination_table
  )::text, 'UTF8'), 'sha256'), 'hex');

  -- Serialize exact retries; the audit row is written in this same transaction.
  perform pg_advisory_xact_lock(hashtextextended(
    p_tenant_id::text || ':table-account-transfer:' || p_operation_id, 0
  ));
  select action, metadata
    into v_existing_action, v_existing_metadata
    from public.pos_audit_events
   where tenant_id = p_tenant_id and request_id = p_operation_id
   limit 1
   for update;
  if found then
    if v_existing_action <> 'TABLE_ACCOUNT_TRANSFER'
       or (
         v_existing_metadata->>'payloadFingerprint' is distinct from v_expected_fingerprint
         and v_existing_metadata->>'payloadFingerprint' is distinct from v_legacy_fingerprint
       ) then
      raise exception 'El identificador de operación ya se usó con otra solicitud.' using errcode = '22023';
    end if;
    return v_existing_metadata || jsonb_build_object('alreadyApplied', true);
  end if;

  select id into v_branch_id
    from public.pos_branches
   where tenant_id = p_tenant_id
     and code = btrim(p_branch_code)
     and is_active = true
   limit 1;
  if v_branch_id is null then
    raise exception 'La sucursal activa del turno no existe.' using errcode = '22023';
  end if;

  select id, branch_id, table_id, status
    into v_order_id, v_order_branch_id, v_order_table_id, v_order_status
    from public.pos_orders
   where tenant_id = p_tenant_id
     and order_number = btrim(p_order_number)
     and idempotency_key = 'order:' || p_tenant_id::text || ':' || btrim(p_order_number)
   for update;
  if v_order_id is null then
    raise exception 'La cuenta origen ya no existe en la nube.' using errcode = '22023';
  end if;
  if v_order_branch_id <> v_branch_id then
    raise exception 'No se puede trasladar una cuenta entre sucursales.' using errcode = '22023';
  end if;
  if v_order_table_id is null then
    raise exception 'La cuenta no tiene una mesa origen registrada en la nube.' using errcode = '22023';
  end if;
  if v_order_status not in ('OPEN', 'SENT', 'IN_PREPARATION', 'READY', 'SERVED') then
    raise exception 'La cuenta ya está cerrada o cancelada; no se puede trasladar.' using errcode = '22023';
  end if;

  -- Lock both table identities in deterministic table-number order before reading them.
  v_first_lock_number := least((p_source_table->>'number')::integer, (p_destination_table->>'number')::integer);
  v_second_lock_number := greatest((p_source_table->>'number')::integer, (p_destination_table->>'number')::integer);
  perform pg_advisory_xact_lock(hashtextextended(
    p_tenant_id::text || ':' || v_branch_id::text || ':table:' || v_first_lock_number::text, 0
  ));
  perform pg_advisory_xact_lock(hashtextextended(
    p_tenant_id::text || ':' || v_branch_id::text || ':table:' || v_second_lock_number::text, 0
  ));

  select id, table_number, name, zone, seats, status, position
    into v_source_table_id, v_source_table_number, v_source_name, v_source_zone, v_source_seats, v_source_status, v_source_position
    from public.pos_tables
   where id = v_requested_source_table_id
     and table_number = (p_source_table->>'number')::integer
     and tenant_id = p_tenant_id
     and branch_id = v_branch_id
   for update;
  if v_source_table_id is null then
    raise exception 'El ID y número de mesa origen no coinciden con una fila del mismo tenant y sucursal en la nube.' using errcode = '22023';
  end if;
  if v_order_table_id is distinct from v_requested_source_table_id then
    raise exception 'El ID de mesa origen no corresponde a la mesa vinculada a la cuenta en la nube.' using errcode = '40001';
  end if;
  if v_source_status not in ('OCCUPIED', 'PRE_CHECK') then
    raise exception 'La mesa origen ya no tiene una cuenta abierta.' using errcode = '22023';
  end if;
  if v_source_table_number is distinct from (p_source_table->>'number')::integer
     or v_source_name is distinct from btrim(p_source_table->>'name')
     or v_source_zone is distinct from btrim(p_source_table->>'zone')
     or v_source_seats is distinct from (p_source_table->>'seats')::integer
     or coalesce(case when v_source_position->>'shape' in ('square', 'round', 'bar') then v_source_position->>'shape' else 'square' end, 'square') is distinct from p_source_table->>'shape'
     or round(coalesce(nullif(v_source_position->>'x', '')::numeric, 0), 6) is distinct from round((p_source_table->>'x')::numeric, 6)
     or round(coalesce(nullif(v_source_position->>'y', '')::numeric, 0), 6) is distinct from round((p_source_table->>'y')::numeric, 6)
     or round(coalesce(nullif(v_source_position->>'rotation', '')::numeric, 0), 6) is distinct from round((p_source_table->>'rotation')::numeric, 6) then
    raise exception 'La identidad de la mesa origen cambió; actualiza el mapa antes de trasladar.' using errcode = '40001';
  end if;

  select count(*) into v_target_count
    from public.pos_tables
   where tenant_id = p_tenant_id
     and branch_id = v_branch_id
     and table_number = (p_destination_table->>'number')::integer;
  if v_target_count <> 1 then
    raise exception 'La mesa destino no tiene una identidad única por número dentro de esta sucursal.' using errcode = '22023';
  end if;

  select id, table_number, name, zone, seats, status, position
    into v_destination_table_id, v_destination_table_number, v_destination_name, v_destination_zone, v_destination_seats, v_destination_status, v_destination_position
    from public.pos_tables
   where id = v_requested_destination_table_id
     and table_number = (p_destination_table->>'number')::integer
     and tenant_id = p_tenant_id
     and branch_id = v_branch_id
   for update;
  if v_destination_table_id is null then
    raise exception 'El ID y número de mesa destino no coinciden con una fila del mismo tenant y sucursal en la nube.' using errcode = '22023';
  end if;
  if v_destination_table_number is distinct from (p_destination_table->>'number')::integer
     or v_destination_name is distinct from btrim(p_destination_table->>'name')
     or v_destination_zone is distinct from btrim(p_destination_table->>'zone')
     or v_destination_seats is distinct from (p_destination_table->>'seats')::integer
     or coalesce(case when v_destination_position->>'shape' in ('square', 'round', 'bar') then v_destination_position->>'shape' else 'square' end, 'square') is distinct from p_destination_table->>'shape'
     or round(coalesce(nullif(v_destination_position->>'x', '')::numeric, 0), 6) is distinct from round((p_destination_table->>'x')::numeric, 6)
     or round(coalesce(nullif(v_destination_position->>'y', '')::numeric, 0), 6) is distinct from round((p_destination_table->>'y')::numeric, 6)
     or round(coalesce(nullif(v_destination_position->>'rotation', '')::numeric, 0), 6) is distinct from round((p_destination_table->>'rotation')::numeric, 6) then
    raise exception 'La identidad de la mesa destino cambió; actualiza el mapa antes de trasladar.' using errcode = '40001';
  end if;

  if not exists (
    select 1
      from public.pos_cash_registers r
      join public.pos_cash_shifts s
        on s.tenant_id = r.tenant_id
       and s.branch_id = r.branch_id
       and s.cash_register_id = r.id
       and s.status = 'OPEN'
     where r.tenant_id = p_tenant_id
       and r.branch_id = v_branch_id
       and r.is_active = true
       and r.linked_zones @> jsonb_build_array(v_source_zone)
  ) then
    raise exception 'El salón origen no tiene un turno abierto en esta sucursal.' using errcode = '22023';
  end if;
  if not exists (
    select 1
      from public.pos_cash_registers r
      join public.pos_cash_shifts s
        on s.tenant_id = r.tenant_id
       and s.branch_id = r.branch_id
       and s.cash_register_id = r.id
       and s.status = 'OPEN'
     where r.tenant_id = p_tenant_id
       and r.branch_id = v_branch_id
       and r.is_active = true
       and r.linked_zones @> jsonb_build_array(v_destination_zone)
  ) then
    raise exception 'El salón destino no tiene un turno abierto en esta sucursal.' using errcode = '22023';
  end if;

  select count(*) into v_open_order_count
    from public.pos_orders
   where tenant_id = p_tenant_id
     and branch_id = v_branch_id
     and table_id = v_source_table_id
     and status in ('OPEN', 'SENT', 'IN_PREPARATION', 'READY', 'SERVED');
  if v_open_order_count <> 1 then
    raise exception 'La mesa origen tiene más de una cuenta activa o cambió durante el traslado.' using errcode = '40001';
  end if;
  if v_destination_status <> 'AVAILABLE' then
    raise exception 'La mesa destino ya no está disponible.' using errcode = '40001';
  end if;

  perform 1
    from public.pos_orders
   where tenant_id = p_tenant_id
     and branch_id = v_branch_id
     and table_id = v_destination_table_id
     and status in ('OPEN', 'SENT', 'IN_PREPARATION', 'READY', 'SERVED')
   for update;
  if found then
    raise exception 'La mesa destino ya tiene una cuenta activa.' using errcode = '40001';
  end if;

  update public.pos_orders
     set table_id = v_destination_table_id
   where id = v_order_id
     and tenant_id = p_tenant_id
     and branch_id = v_branch_id
     and table_id = v_source_table_id
     and status in ('OPEN', 'SENT', 'IN_PREPARATION', 'READY', 'SERVED');
  if not found then
    raise exception 'La cuenta cambió durante el traslado.' using errcode = '40001';
  end if;
  update public.pos_tables
     set status = 'AVAILABLE', updated_at = now()
   where id = v_source_table_id and tenant_id = p_tenant_id and branch_id = v_branch_id
     and status in ('OCCUPIED', 'PRE_CHECK');
  if not found then
    raise exception 'La mesa origen cambió durante el traslado.' using errcode = '40001';
  end if;
  update public.pos_tables
     set status = v_source_status, updated_at = now()
   where id = v_destination_table_id and tenant_id = p_tenant_id and branch_id = v_branch_id
     and status = 'AVAILABLE';
  if not found then
    raise exception 'La mesa destino cambió durante el traslado.' using errcode = '40001';
  end if;

  v_result := jsonb_build_object(
    'orderNumber', btrim(p_order_number),
    'sourceClientTableId', v_source_table_id::text,
    'destinationClientTableId', v_destination_table_id::text,
    'sourceTableNumber', v_source_table_number,
    'destinationTableNumber', v_destination_table_number,
    'sourceZone', v_source_zone,
    'destinationZone', v_destination_zone,
    'sourceStatus', 'AVAILABLE',
    'destinationStatus', v_source_status,
    'branchId', v_branch_id,
    'payloadFingerprint', v_expected_fingerprint,
    'authoritativeState', jsonb_build_object(
      'branchId', v_branch_id,
      'tables', jsonb_build_array(
        jsonb_build_object(
          'id', v_source_table_id,
          'number', v_source_table_number,
          'name', v_source_name,
          'zone', v_source_zone,
          'seats', v_source_seats,
          'position', v_source_position,
          'status', 'AVAILABLE'
        ),
        jsonb_build_object(
          'id', v_destination_table_id,
          'number', v_destination_table_number,
          'name', v_destination_name,
          'zone', v_destination_zone,
          'seats', v_destination_seats,
          'position', v_destination_position,
          'status', v_source_status
        )
      ),
      'order', jsonb_build_object(
        'id', v_order_id,
        'orderNumber', btrim(p_order_number),
        'tableId', v_destination_table_id,
        'status', v_order_status
      )
    ),
    'alreadyApplied', false
  );
  insert into public.pos_audit_events (
    tenant_id, branch_id, actor_user_id, actor_employee_id,
    action, entity_type, entity_id, request_id, metadata
  ) values (
    p_tenant_id, v_branch_id, p_actor_user_id, p_actor_employee_id,
    'TABLE_ACCOUNT_TRANSFER', 'TABLE_ACCOUNT', v_order_id::text,
    p_operation_id, v_result
  );
  return v_result;
end;
$$;

-- Wrapper temporal para el endpoint Production desplegado con ocho parámetros.
-- Calcula la misma huella canónica y delega todas las validaciones y escrituras
-- a la RPC principal; nunca altera tenant, sucursal, identidad, estado o auditoría.
create or replace function public.transfer_pos_table_account(
  p_tenant_id uuid,
  p_operation_id text,
  p_actor_user_id uuid,
  p_actor_employee_id uuid,
  p_order_number text,
  p_branch_code text,
  p_source_table jsonb,
  p_destination_table jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_fingerprint_input text;
  v_fingerprint text;
begin
  if p_tenant_id is null
     or p_actor_user_id is null
     or nullif(btrim(p_operation_id), '') is null
     or length(p_operation_id) > 160
     or nullif(btrim(p_order_number), '') is null
     or length(p_order_number) > 80
     or nullif(btrim(p_branch_code), '') is null
     or btrim(p_branch_code) !~ '^[0-9]{3}$'
     or p_source_table is null
     or p_destination_table is null
     or jsonb_typeof(p_source_table) is distinct from 'object'
     or jsonb_typeof(p_destination_table) is distinct from 'object' then
    raise exception 'La solicitud completa o su fingerprint no son válidos.' using errcode = '22023';
  end if;
  if jsonb_object_length(p_source_table) <> 9
     or jsonb_object_length(p_destination_table) <> 9
     or not (p_source_table ?& array['id', 'number', 'name', 'zone', 'seats', 'shape', 'x', 'y', 'rotation'])
     or not (p_destination_table ?& array['id', 'number', 'name', 'zone', 'seats', 'shape', 'x', 'y', 'rotation']) then
    raise exception 'La estructura completa de las mesas no es válida.' using errcode = '22023';
  end if;

  select string_agg(
           octet_length(convert_to(part, 'UTF8'))::text || ':' || part,
           '|' order by ord
         )
    into v_fingerprint_input
    from unnest(array[
      lower(p_tenant_id::text),
      btrim(p_operation_id),
      btrim(p_order_number),
      btrim(p_branch_code),
      lower((p_source_table->>'id')::uuid::text),
      (p_source_table->>'number')::integer::text,
      btrim(p_source_table->>'name'),
      btrim(p_source_table->>'zone'),
      (p_source_table->>'seats')::integer::text,
      p_source_table->>'shape',
      to_char(round((p_source_table->>'x')::numeric, 6), 'FM999999999999990.000000'),
      to_char(round((p_source_table->>'y')::numeric, 6), 'FM999999999999990.000000'),
      to_char(round((p_source_table->>'rotation')::numeric, 6), 'FM999999999999990.000000'),
      lower((p_destination_table->>'id')::uuid::text),
      (p_destination_table->>'number')::integer::text,
      btrim(p_destination_table->>'name'),
      btrim(p_destination_table->>'zone'),
      (p_destination_table->>'seats')::integer::text,
      p_destination_table->>'shape',
      to_char(round((p_destination_table->>'x')::numeric, 6), 'FM999999999999990.000000'),
      to_char(round((p_destination_table->>'y')::numeric, 6), 'FM999999999999990.000000'),
      to_char(round((p_destination_table->>'rotation')::numeric, 6), 'FM999999999999990.000000')
    ]) with ordinality as parts(part, ord);
  v_fingerprint := encode(digest(convert_to(v_fingerprint_input, 'UTF8'), 'sha256'), 'hex');

  return public.transfer_pos_table_account(
    p_tenant_id,
    p_operation_id,
    p_actor_user_id,
    p_actor_employee_id,
    p_order_number,
    p_branch_code,
    p_source_table,
    p_destination_table,
    v_fingerprint
  );
end;
$$;

revoke all on function public.transfer_pos_table_account(uuid, text, uuid, uuid, text, text, jsonb, jsonb, text)
  from public, anon, authenticated;
grant execute on function public.transfer_pos_table_account(uuid, text, uuid, uuid, text, text, jsonb, jsonb, text)
  to service_role;

revoke all on function public.transfer_pos_table_account(uuid, text, uuid, uuid, text, text, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.transfer_pos_table_account(uuid, text, uuid, uuid, text, text, jsonb, jsonb)
  to service_role;

comment on function public.transfer_pos_table_account(uuid, text, uuid, uuid, text, text, jsonb, jsonb, text)
  is 'Moves an open POS table account atomically after validating a full request fingerprint and exact tenant/branch table identities.';
comment on function public.transfer_pos_table_account(uuid, text, uuid, uuid, text, text, jsonb, jsonb)
  is 'Compatibility wrapper for deployed eight-parameter callers; computes the complete fingerprint and delegates all checks and writes to the nine-parameter RPC.';

commit;
