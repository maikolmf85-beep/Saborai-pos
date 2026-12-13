-- PROPUESTA PARA REVISIÓN — NO APLICADA.
-- Alcance: dos dependencias que faltan en saborai-pos-test para la propuesta
-- table-account-transfer-atomic.sql. No modificar Production ni otros proyectos.
--
-- Definiciones cotejadas con las migraciones de la rama:
--   * 20261017000000_pos_core.sql crea public.pos_audit_events con tenant_id,
--     actor_user_id y request_id.
--   * 20261021010000_offline_sync.sql define el índice único parcial
--     pos_audit_events_tenant_request_uidx sobre (tenant_id, request_id),
--     únicamente para request_id no nulo.
--   * 20261028210000_pos_employee_sessions.sql añade actor_employee_id como
--     UUID con FK a public.pos_employees(id) ON DELETE SET NULL.
--
-- Prerrequisitos para una futura aplicación, previa aprobación:
--   1. Deben existir public.pos_audit_events y public.pos_employees (la tabla
--      public.pos_employees la crea 20261028210000_pos_employee_sessions.sql).
--   2. Antes de crear el índice único, revisar y resolver duplicados existentes
--      de (tenant_id, request_id) donde request_id no sea nulo.
--
-- Esta propuesta incluye solo las dos dependencias solicitadas. No crea la tabla
-- pos_employees, no añade otros índices y no ejecuta ni cambia datos.

alter table public.pos_audit_events
  add column if not exists actor_employee_id uuid
  references public.pos_employees(id) on delete set null;

create unique index if not exists pos_audit_events_tenant_request_uidx
  on public.pos_audit_events(tenant_id, request_id)
  where request_id is not null;
