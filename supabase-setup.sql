-- QUIT-A v1.9 — Ejecutar una vez en Supabase > SQL Editor.
-- La tabla está aislada por RLS; cada usuario solo accede a su fila.
create table if not exists public.quita_vaults (
  user_id uuid primary key references auth.users(id) on delete cascade,
  revision bigint not null default 1 check (revision >= 1),
  payload jsonb not null,
  updated_at timestamptz not null default now(),
  constraint quita_payload_object check (jsonb_typeof(payload) = 'object'),
  constraint quita_payload_limit check (pg_column_size(payload) < 1048576)
);
alter table public.quita_vaults enable row level security;
revoke all on public.quita_vaults from public, anon, authenticated;
grant select, insert, update, delete on public.quita_vaults to authenticated;
create policy "quita_select_own" on public.quita_vaults for select to authenticated using ((select auth.uid()) = user_id);
create policy "quita_insert_own" on public.quita_vaults for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "quita_update_own" on public.quita_vaults for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "quita_delete_own" on public.quita_vaults for delete to authenticated using ((select auth.uid()) = user_id);

-- Escritura atómica con versión esperada. Si otro dispositivo escribió entretanto,
-- devuelve false para descargar, fusionar y reintentar sin pisar cambios.
create or replace function public.quita_save_vault(p_expected_revision bigint, p_payload jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare v_uid uuid := (select auth.uid()); v_revision bigint;
begin
  if v_uid is null then raise exception 'Autenticación requerida'; end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' or pg_column_size(p_payload) >= 1048576 then
    raise exception 'Contenido inválido o demasiado grande';
  end if;
  if p_expected_revision is null or p_expected_revision < 0 then raise exception 'Revisión inválida'; end if;
  if p_expected_revision = 0 then
    insert into public.quita_vaults(user_id, revision, payload)
    values(v_uid,1,p_payload)
    on conflict do nothing
    returning revision into v_revision;
  else
    update public.quita_vaults set revision = revision + 1, payload = p_payload, updated_at = now()
    where user_id = v_uid and revision = p_expected_revision
    returning revision into v_revision;
  end if;
  if v_revision is null then return jsonb_build_object('ok',false,'conflict',true); end if;
  return jsonb_build_object('ok',true,'revision',v_revision);
end;
$$;
revoke all on function public.quita_save_vault(bigint,jsonb) from public, anon;
grant execute on function public.quita_save_vault(bigint,jsonb) to authenticated;

-- Borrado definitivo de la cuenta propia (y de la fila por CASCADE).
-- Sin service_role en el navegador; requiere sesión válida.
create or replace function public.quita_delete_my_account()
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := (select auth.uid());
begin
  if v_uid is null then raise exception 'Autenticación requerida'; end if;
  delete from public.quita_vaults where user_id=v_uid;
  delete from auth.users where id=v_uid;
  return found;
end;
$$;
revoke all on function public.quita_delete_my_account() from public, anon;
grant execute on function public.quita_delete_my_account() to authenticated;
