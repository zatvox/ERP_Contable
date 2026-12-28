-- ============================================================================
-- 221 · Módulo de Soporte de Genko — incidencias reportadas por los usuarios
-- ============================================================================
-- Fecha: 2026-12-23
--
-- POR QUÉ: hoy los bugs llegan por WhatsApp y se pierden. Cristian lo dijo
-- literal: "pongamos un cierre, sino se va a dejar en pendiente". Esto les da
-- un lugar con estado y con un cierre que confirma QUIEN reportó, no el que
-- arregla.
--
-- MODELO: una incidencia es un defecto DEL PRODUCTO, no un dato de la empresa.
-- Por eso la tabla NO se aísla por tenant como el resto del ERP: el
-- desarrollador tiene que ver los reportes de todos los tenants para arreglar
-- una sola vez. Se guarda tenant_id/empresa_id del que reporta sólo como
-- CONTEXTO (para reproducir el bug), nunca como frontera de seguridad.
--
-- QUIÉN VE QUÉ:
--   · cualquier usuario autenticado  → crea incidencias y ve LAS SUYAS
--   · el desarrollador               → ve y edita TODAS
-- "Desarrollador" es una bandera aparte (users.es_desarrollador), NO un valor
-- de users.role: el front tiene `role === 'admin'` cableado en main.js,
-- multiempresa-config.js, perfil.js y rrhh.js, así que cambiarle el rol a Luis
-- le quitaría accesos en todo el ERP. Misma forma que es_superadmin.
--
-- Idempotente. No toca datos existentes.
-- ============================================================================

begin;

-- 1) Bandera de desarrollador ───────────────────────────────────────────────
alter table public.users add column if not exists es_desarrollador boolean not null default false;

comment on column public.users.es_desarrollador is
  'Privilegio de PRODUCTO (ve el módulo de Soporte de todos los tenants). Es independiente de role y de es_superadmin.';

create or replace function public.mx_es_desarrollador() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select es_desarrollador from public.users where auth_id = auth.uid() and active limit 1), false)
$$;

grant execute on function public.mx_es_desarrollador() to authenticated;

-- 2) Incidencias ────────────────────────────────────────────────────────────
create table if not exists public.soporte_incidencias (
  id              bigserial primary key,
  codigo          text unique,                    -- INC-0001, lo pone el trigger
  titulo          text not null,
  descripcion     text,

  modulo          text,                           -- importaciones, ventas, compras...
  tipo            text not null default 'bug'     check (tipo in ('bug','mejora','consulta')),
  severidad       text not null default 'media'   check (severidad in ('bloqueante','alta','media','baja')),
  estado          text not null default 'nueva'   check (estado in ('nueva','analisis','desarrollo','resuelta','verificada','descartada')),

  -- Quién reporta. El nombre se desnormaliza a propósito: si el usuario se da
  -- de baja, la incidencia tiene que seguir diciendo quién la levantó.
  reportado_por        bigint references public.users(id) on delete set null,
  reportado_por_nombre text,
  reportado_en         timestamptz not null default now(),

  -- Contexto del reportante: para REPRODUCIR, no para aislar.
  tenant_id       int,
  empresa_id      int,
  contexto        jsonb,                          -- { url, navegador, consola:[], empresa_nombre }

  -- Resolución
  asignado_a      bigint references public.users(id) on delete set null,
  solucion        text,
  resuelta_en     timestamptz,
  verificada_en   timestamptz,
  verificada_por  bigint references public.users(id) on delete set null,

  -- Trazabilidad al código, para saber en qué versión entró el fix
  origen          text default 'erp'              check (origen in ('erp','whatsapp','manual','otro')),
  referencia      text,                           -- carpeta 6, EG07-1057, N° de documento...

  creado_en       timestamptz not null default now(),
  actualizado_en  timestamptz not null default now()
);

create index if not exists ix_soporte_inc_estado    on public.soporte_incidencias(estado);
create index if not exists ix_soporte_inc_modulo    on public.soporte_incidencias(modulo);
create index if not exists ix_soporte_inc_reportado on public.soporte_incidencias(reportado_por);
create index if not exists ix_soporte_inc_fecha     on public.soporte_incidencias(reportado_en desc);

-- 3) Comentarios (el hilo entre quien reporta y quien arregla) ──────────────
create table if not exists public.soporte_comentarios (
  id             bigserial primary key,
  incidencia_id  bigint not null references public.soporte_incidencias(id) on delete cascade,
  texto          text not null,
  autor_id       bigint references public.users(id) on delete set null,
  autor_nombre   text,
  es_interno     boolean not null default false,  -- notas del desarrollador que el reportante no ve
  creado_en      timestamptz not null default now()
);

create index if not exists ix_soporte_com_inc on public.soporte_comentarios(incidencia_id, creado_en);

-- 4) Correlativo INC-0001 ───────────────────────────────────────────────────
create or replace function public.fn_soporte_codigo() returns trigger
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if new.codigo is null then
    -- max()+1 sobre el número, no count(): borrar una incidencia no debe
    -- reciclar un código que ya se nombró en un chat o en un commit.
    select coalesce(max(nullif(regexp_replace(codigo, '\D', '', 'g'), '')::int), 0) + 1
      into n from public.soporte_incidencias;
    new.codigo := 'INC-' || lpad(n::text, 4, '0');
  end if;
  return new;
end $$;

drop trigger if exists trg_soporte_codigo on public.soporte_incidencias;
create trigger trg_soporte_codigo before insert on public.soporte_incidencias
  for each row execute function public.fn_soporte_codigo();

-- 5) actualizado_en + sellos de estado ──────────────────────────────────────
create or replace function public.fn_soporte_touch() returns trigger
language plpgsql set search_path = public as $$
begin
  new.actualizado_en := now();
  if new.estado = 'resuelta'   and old.estado is distinct from 'resuelta'   then new.resuelta_en   := coalesce(new.resuelta_en, now()); end if;
  if new.estado = 'verificada' and old.estado is distinct from 'verificada' then new.verificada_en := coalesce(new.verificada_en, now()); end if;
  return new;
end $$;

drop trigger if exists trg_soporte_touch on public.soporte_incidencias;
create trigger trg_soporte_touch before update on public.soporte_incidencias
  for each row execute function public.fn_soporte_touch();

-- 6) RLS ────────────────────────────────────────────────────────────────────
-- A diferencia del resto del ERP acá NO hay política RESTRICTIVE por tenant:
-- el desarrollador tiene que ver los reportes de todos los tenants.
alter table public.soporte_incidencias enable row level security;
alter table public.soporte_comentarios enable row level security;

drop policy if exists sop_inc_select on public.soporte_incidencias;
create policy sop_inc_select on public.soporte_incidencias for select to authenticated
  using (public.mx_es_desarrollador()
         or reportado_por = (select id from public.users where auth_id = auth.uid() and active limit 1));

drop policy if exists sop_inc_insert on public.soporte_incidencias;
create policy sop_inc_insert on public.soporte_incidencias for insert to authenticated
  with check (true);                               -- cualquiera puede reportar

drop policy if exists sop_inc_update on public.soporte_incidencias;
create policy sop_inc_update on public.soporte_incidencias for update to authenticated
  using (public.mx_es_desarrollador()
         -- el que reportó sólo puede cerrar: 'resuelta' → 'verificada'
         or (reportado_por = (select id from public.users where auth_id = auth.uid() and active limit 1)
             and estado in ('resuelta','verificada')));

drop policy if exists sop_inc_delete on public.soporte_incidencias;
create policy sop_inc_delete on public.soporte_incidencias for delete to authenticated
  using (public.mx_es_desarrollador());

drop policy if exists sop_com_select on public.soporte_comentarios;
create policy sop_com_select on public.soporte_comentarios for select to authenticated
  using (public.mx_es_desarrollador()
         or (not es_interno and incidencia_id in (
               select id from public.soporte_incidencias
                where reportado_por = (select id from public.users where auth_id = auth.uid() and active limit 1))));

drop policy if exists sop_com_insert on public.soporte_comentarios;
create policy sop_com_insert on public.soporte_comentarios for insert to authenticated
  with check (true);

drop policy if exists sop_com_delete on public.soporte_comentarios;
create policy sop_com_delete on public.soporte_comentarios for delete to authenticated
  using (public.mx_es_desarrollador());

-- 7) Permitir adjuntar capturas a una incidencia ───────────────────────────
-- Misma técnica que el SQL 123: se extraen los valores actuales del CHECK y se
-- reconstruye, para no pisar lo que agregaron los SQL anteriores.
DO $$
DECLARE v_def text; v_vals text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_def
    FROM pg_constraint WHERE conname = 'adjuntos_entidad_check';

  IF v_def IS NULL THEN
    RAISE NOTICE '⚠ No existe adjuntos_entidad_check. ¿Falta correr el SQL 60/86? Se omite.';
  ELSIF v_def LIKE '%''incidencia''%' THEN
    RAISE NOTICE '✔ adjuntos ya acepta entidad ''incidencia''.';
  ELSE
    v_vals := (regexp_match(v_def, 'ARRAY\[(.*?)\]'))[1];
    v_vals := replace(v_vals, '::character varying', '');
    EXECUTE 'ALTER TABLE public.adjuntos DROP CONSTRAINT adjuntos_entidad_check';
    EXECUTE 'ALTER TABLE public.adjuntos ADD CONSTRAINT adjuntos_entidad_check '
         || 'CHECK (entidad IN (' || v_vals || ', ''incidencia''))';
    RAISE NOTICE '✔ entidad ''incidencia'' agregada a adjuntos.';
  END IF;
END $$;

DO $$
DECLARE v_def text; v_vals text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_def
    FROM pg_constraint WHERE conname = 'adjuntos_concepto_check';

  IF v_def IS NULL THEN
    RAISE NOTICE 'ℹ Sin CHECK de concepto en adjuntos: nada que extender.';
  ELSIF v_def LIKE '%''captura''%' THEN
    RAISE NOTICE '✔ adjuntos ya acepta concepto ''captura''.';
  ELSE
    v_vals := (regexp_match(v_def, 'ARRAY\[(.*?)\]'))[1];
    v_vals := replace(v_vals, '::character varying', '');
    EXECUTE 'ALTER TABLE public.adjuntos DROP CONSTRAINT adjuntos_concepto_check';
    EXECUTE 'ALTER TABLE public.adjuntos ADD CONSTRAINT adjuntos_concepto_check '
         || 'CHECK (concepto IN (' || v_vals || ', ''captura''))';
    RAISE NOTICE '✔ concepto ''captura'' agregado a adjuntos.';
  END IF;
END $$;

commit;

-- ============================================================================
-- PASO MANUAL: marcarte como desarrollador (cambia el email por el tuyo)
-- ============================================================================
-- update public.users set es_desarrollador = true where email = 'TU_EMAIL_AQUI';

-- Verificación
select 'incidencias' t, count(*) from public.soporte_incidencias
union all select 'comentarios', count(*) from public.soporte_comentarios
union all select 'desarrolladores', count(*) from public.users where es_desarrollador;
