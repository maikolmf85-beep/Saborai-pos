-- PENDIENTE: borrador para revisión y aprobación explícita de Maikol.
-- NO ejecutar ni aplicar automáticamente.
-- Dependencias comprobadas en 20261017000000_pos_core.sql:
--   public.pos_invoices(tenant_id uuid, consecutivo varchar(20), document_type text)
--   UNIQUE (tenant_id, consecutivo)
-- El backend api/hacienda.ts espera la RPC reserve_hacienda_consecutive; la emisión
-- falla cerrada si esta migración aún no se ha aprobado/aplicado.

create table if not exists public.pos_hacienda_sequences (
  tenant_id uuid not null,
  branch_code varchar(3) not null,
  terminal_code varchar(5) not null,
  document_type text not null check (document_type in ('FE', 'TE', 'NC', 'ND')),
  last_number bigint not null check (last_number >= 0),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, branch_code, terminal_code, document_type)
);

alter table public.pos_hacienda_sequences enable row level security;
revoke all on table public.pos_hacienda_sequences from public, anon, authenticated;
grant all on table public.pos_hacienda_sequences to service_role;

create or replace function public.reserve_hacienda_consecutive(
  p_tenant_id uuid,
  p_branch_code text,
  p_terminal_code text,
  p_document_type text
)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_type_code text;
  v_next bigint;
begin
  if p_tenant_id is null
     or p_branch_code !~ '^[0-9]{3}$'
     or p_terminal_code !~ '^[0-9]{5}$'
     or p_document_type not in ('FE', 'TE', 'NC', 'ND') then
    raise exception 'Invalid tenant or Hacienda consecutive scope';
  end if;

  v_type_code := case p_document_type
    when 'FE' then '01'
    when 'ND' then '02'
    when 'NC' then '03'
    when 'TE' then '04'
  end;

  insert into public.pos_hacienda_sequences (
    tenant_id, branch_code, terminal_code, document_type, last_number, updated_at
  )
  values (
    p_tenant_id,
    p_branch_code,
    p_terminal_code,
    p_document_type,
    greatest(1, coalesce((
      select max(
        case
          when substring(i.consecutivo from 11 for 10) ~ '^[0-9]{10}$'
            then substring(i.consecutivo from 11 for 10)::bigint
          else null
        end
      ) + 1
      from public.pos_invoices i
      where i.tenant_id = p_tenant_id
        and substring(i.consecutivo from 1 for 3) = p_branch_code
        and substring(i.consecutivo from 4 for 5) = p_terminal_code
        and substring(i.consecutivo from 9 for 2) = v_type_code
        and substring(i.consecutivo from 11 for 10) ~ '^[0-9]{10}$'
    ), 1)),
    now()
  )
  on conflict (tenant_id, branch_code, terminal_code, document_type)
  do update set
    last_number = greatest(
      public.pos_hacienda_sequences.last_number,
      excluded.last_number - 1
    ) + 1,
    updated_at = now()
  returning last_number into v_next;

  return v_next;
end;
$$;

revoke all on function public.reserve_hacienda_consecutive(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.reserve_hacienda_consecutive(uuid, text, text, text) to service_role;
