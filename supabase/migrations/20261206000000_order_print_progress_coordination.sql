-- Checkpoints compartidos de comandas aceptadas por el relay.
-- Requiere public.tenants y el rol service_role existentes.
-- La aplicación accede solo por /api/order-print-progress, que valida JWT, rol y tenant.
-- Esta migración se deja para revisión; no se aplica como parte de este cambio.

create table if not exists public.pos_order_print_progress (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  order_key text not null,
  station text not null,
  printer_id text not null,
  state jsonb not null default '{"baselineEstablished":false,"acknowledged":{},"assumedLegacy":{}}'::jsonb,
  state_version bigint not null default 0,
  lease_token uuid,
  lease_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint pos_order_print_progress_pk
    primary key (tenant_id, order_key, station, printer_id),
  constraint pos_order_print_progress_order_key_check
    check (length(btrim(order_key)) between 1 and 200),
  constraint pos_order_print_progress_station_check
    check (station in ('cocina', 'bar')),
  constraint pos_order_print_progress_printer_id_check
    check (length(btrim(printer_id)) between 1 and 320),
  constraint pos_order_print_progress_version_check
    check (state_version >= 0),
  constraint pos_order_print_progress_lease_pair_check
    check ((lease_token is null) = (lease_until is null)),
  constraint pos_order_print_progress_state_check
    check (
      jsonb_typeof(state) = 'object'
      and jsonb_typeof(state->'baselineEstablished') = 'boolean'
      and jsonb_typeof(state->'acknowledged') = 'object'
      and jsonb_typeof(state->'assumedLegacy') = 'object'
      and (not (state ? 'pendingBatch') or jsonb_typeof(state->'pendingBatch') = 'object')
    )
);

alter table public.pos_order_print_progress enable row level security;

-- Ni anon ni authenticated pueden consultar o escribir el checkpoint directamente.
-- La API usa service_role solo después de autenticar y comprobar tenant/rol.
revoke all on table public.pos_order_print_progress from public, anon, authenticated;
grant all on table public.pos_order_print_progress to service_role;

comment on table public.pos_order_print_progress is
  'Checkpoint por tenant/orden/estación/destino físico; impresoras de red usan host y puerto canónicos.';
comment on column public.pos_order_print_progress.printer_id is
  'Identidad estable del endpoint compartido de red o ID local del dispositivo para otros transportes.';
comment on column public.pos_order_print_progress.state is
  'Progreso aceptado por relay, baseline legado y lote pendiente con clave idempotente estable.';
comment on column public.pos_order_print_progress.state_version is
  'Versión monotónica para compare-and-swap atómico entre terminales.';
comment on column public.pos_order_print_progress.lease_token is
  'Token efímero de la terminal que tiene reservado el lote pendiente.';
