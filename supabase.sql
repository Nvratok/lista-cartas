-- Lista de cartas: tabelas, regras e funções.
-- Cole tudo no SQL Editor do Supabase e clique em Run. Pode rodar mais de uma vez.
--
-- O cadastro é por usuário e senha, sem e-mail: as contas ficam na tabela mtg_users
-- (senha guardada com bcrypt), e quem está logado recebe um token de sessão.
-- Todas as escritas passam pelas funções abaixo, que conferem o token.
-- Projeto Supabase próprio da lista de cartas (separado do organizador de torneios).

create extension if not exists pgcrypto with schema extensions;
create schema if not exists mtg_private;
revoke all on schema mtg_private from public, anon, authenticated;

-- Contas. A primeira conta criada vira organizadora.
create table if not exists public.mtg_users (
  id uuid primary key default gen_random_uuid(),
  username text not null unique check (username ~ '^[a-z0-9_.]{3,20}$'),
  nick text not null check (char_length(nick) between 1 and 40),
  pass_hash text not null,
  is_admin boolean not null default false,
  failed int not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now()
);

-- Sessões: só o hash do token fica no banco, numa parte que a API não expõe.
do $$ begin
  if to_regclass('public.mtg_sessions') is not null and to_regclass('mtg_private.mtg_sessions') is null then
    alter table public.mtg_sessions set schema mtg_private;
  end if;
end $$;
create table if not exists mtg_private.mtg_sessions (
  token_hash text primary key,
  user_id uuid not null references public.mtg_users(id) on delete cascade,
  expires_at timestamptz not null default now() + interval '90 days'
);
create index if not exists mtg_sessions_user_idx on mtg_private.mtg_sessions(user_id);

-- Cartas procuradas: cada linha é uma impressão (id do Scryfall), exata ou só ilustrativa.
create table if not exists public.mtg_cards (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.mtg_users(id) on delete cascade,
  scryfall_id text not null check (scryfall_id ~ '^[0-9a-f-]{36}$'),
  name text not null check (char_length(name) <= 200),
  printed_name text check (char_length(printed_name) <= 200),
  set_code text not null check (char_length(set_code) <= 10),
  set_name text check (char_length(set_name) <= 120),
  number text not null check (char_length(number) <= 20),
  lang text not null default 'en' check (char_length(lang) <= 5),
  rarity text check (char_length(rarity) <= 20),
  img text check (img ~ '^https://cards\.scryfall\.io/'),
  img_back text check (img_back ~ '^https://cards\.scryfall\.io/'),
  uri text check (uri ~ '^https://scryfall\.com/'),
  finish text not null default 'nonfoil' check (finish in ('nonfoil', 'foil', 'etched')),
  qty int not null default 1 check (qty between 1 and 99),
  note text check (char_length(note) <= 200),
  status text not null default 'procurando' check (status in ('procurando', 'achada', 'ok')),
  found_by uuid references public.mtg_users(id) on delete set null,
  found_note text check (char_length(found_note) <= 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- any_print: qualquer impressão serve; a impressão guardada só ilustra a carta.
alter table public.mtg_cards add column if not exists any_print boolean not null default false;
create index if not exists mtg_cards_user_idx on public.mtg_cards(user_id);
create index if not exists mtg_cards_found_idx on public.mtg_cards(found_by);

-- Leitura aberta (a lista aparece para quem abrir o link); escrita só pelas funções.
alter table public.mtg_users enable row level security;
alter table mtg_private.mtg_sessions enable row level security;
alter table public.mtg_cards enable row level security;

revoke all on public.mtg_users, public.mtg_cards from anon, authenticated;
revoke all on mtg_private.mtg_sessions from public, anon, authenticated;
grant select (id, username, nick, is_admin, created_at) on public.mtg_users to anon, authenticated;
grant select on public.mtg_cards to anon, authenticated;

drop policy if exists "ler contas" on public.mtg_users;
create policy "ler contas" on public.mtg_users for select to anon, authenticated using (true);
drop policy if exists "ler cartas" on public.mtg_cards;
create policy "ler cartas" on public.mtg_cards for select to anon, authenticated using (true);
-- mtg_sessions fica em mtg_private, fora da API.

/* ---------- apoio (schema mtg_private, fora da API) ---------- */

create or replace function mtg_private.mtg_hash(t text) returns text
language sql immutable set search_path = public, extensions as $$
  select encode(extensions.digest(t, 'sha256'), 'hex')
$$;

-- Quem é o dono deste token? Erro se a sessão não vale.
create or replace function mtg_private.mtg_uid(p_token text) returns uuid
language plpgsql stable security definer set search_path = public, extensions as $$
declare u uuid;
begin
  select user_id into u from mtg_private.mtg_sessions
   where token_hash = mtg_private.mtg_hash(coalesce(p_token, '')) and expires_at > now();
  if u is null then raise exception 'sessao_invalida'; end if;
  return u;
end $$;

create or replace function mtg_private.mtg_new_session(p_user uuid) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare t text := encode(extensions.gen_random_bytes(32), 'hex');
begin
  delete from mtg_private.mtg_sessions where expires_at < now();
  insert into mtg_private.mtg_sessions(token_hash, user_id) values (mtg_private.mtg_hash(t), p_user);
  return t;
end $$;

create or replace function mtg_private.mtg_user_json(p_user uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', id, 'username', username, 'nick', nick, 'is_admin', is_admin)
  from public.mtg_users where id = p_user
$$;

create or replace function mtg_private.mtg_is_admin(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select is_admin from public.mtg_users where id = p_user), false)
$$;

revoke all on all functions in schema mtg_private from public, anon, authenticated;

/* ---------- funções do site: o miolo fica em mtg_private (fora da API); em public só ficam as portas (mais abaixo) ---------- */

-- Cadastro: usuário (3 a 20 letras minúsculas, números, _ ou .), apelido e senha (6+).
create or replace function mtg_private.mtg_signup(p_user text, p_nick text, p_pass text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare u text := lower(trim(coalesce(p_user, ''))); n text := trim(coalesce(p_nick, '')); new_id uuid;
begin
  if u !~ '^[a-z0-9_.]{3,20}$' then raise exception 'usuario_formato'; end if;
  if char_length(coalesce(p_pass, '')) < 6 or char_length(p_pass) > 72 then raise exception 'senha_curta'; end if;
  if n = '' then n := u; end if;
  if exists (select 1 from public.mtg_users where username = u) then raise exception 'usuario_existe'; end if;
  insert into public.mtg_users(username, nick, pass_hash, is_admin)
  values (u, left(n, 40), extensions.crypt(p_pass, extensions.gen_salt('bf', 10)),
          not exists (select 1 from public.mtg_users where is_admin))
  returning id into new_id;
  return jsonb_build_object('token', mtg_private.mtg_new_session(new_id), 'user', mtg_private.mtg_user_json(new_id));
end $$;

-- Login. Devolve {error} em vez de erro para não desfazer a contagem de tentativas.
-- 8 senhas erradas seguidas travam a conta por 10 minutos.
create or replace function mtg_private.mtg_login(p_user text, p_pass text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r public.mtg_users;
begin
  select * into r from public.mtg_users where username = lower(trim(coalesce(p_user, '')));
  if r.id is null then
    perform extensions.crypt('x', extensions.gen_salt('bf', 10));
    return jsonb_build_object('error', 'login_invalido');
  end if;
  if r.locked_until is not null and r.locked_until > now() then
    return jsonb_build_object('error', 'bloqueado');
  end if;
  if extensions.crypt(coalesce(p_pass, ''), r.pass_hash) <> r.pass_hash then
    update public.mtg_users set failed = failed + 1,
      locked_until = case when failed + 1 >= 8 then now() + interval '10 minutes' else null end
    where id = r.id;
    update public.mtg_users set failed = 0 where id = r.id and failed >= 8;
    return jsonb_build_object('error', 'login_invalido');
  end if;
  update public.mtg_users set failed = 0, locked_until = null where id = r.id;
  return jsonb_build_object('token', mtg_private.mtg_new_session(r.id), 'user', mtg_private.mtg_user_json(r.id));
end $$;

create or replace function mtg_private.mtg_logout(p_token text) returns void
language sql security definer set search_path = public, extensions as $$
  delete from mtg_private.mtg_sessions where token_hash = mtg_private.mtg_hash(coalesce(p_token, ''))
$$;

-- Quem sou eu? null se a sessão expirou.
create or replace function mtg_private.mtg_me(p_token text) returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare u uuid;
begin
  select user_id into u from mtg_private.mtg_sessions
   where token_hash = mtg_private.mtg_hash(coalesce(p_token, '')) and expires_at > now();
  if u is null then return null; end if;
  return mtg_private.mtg_user_json(u);
end $$;

create or replace function mtg_private.mtg_set_nick(p_token text, p_nick text) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare n text := trim(coalesce(p_nick, ''));
begin
  if n = '' or char_length(n) > 40 then raise exception 'apelido_invalido'; end if;
  update public.mtg_users set nick = n where id = mtg_private.mtg_uid(p_token);
end $$;

create or replace function mtg_private.mtg_change_password(p_token text, p_old text, p_new text) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare u uuid := mtg_private.mtg_uid(p_token); h text;
begin
  select pass_hash into h from public.mtg_users where id = u;
  if extensions.crypt(coalesce(p_old, ''), h) <> h then raise exception 'senha_atual_errada'; end if;
  if char_length(coalesce(p_new, '')) < 6 or char_length(p_new) > 72 then raise exception 'senha_curta'; end if;
  update public.mtg_users set pass_hash = extensions.crypt(p_new, extensions.gen_salt('bf', 10)) where id = u;
  delete from mtg_private.mtg_sessions where user_id = u and token_hash <> mtg_private.mtg_hash(p_token);
end $$;

-- Organizador troca a senha de alguém que esqueceu.
create or replace function mtg_private.mtg_admin_reset(p_token text, p_user text, p_new text) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare me uuid := mtg_private.mtg_uid(p_token); target uuid;
begin
  if not mtg_private.mtg_is_admin(me) then raise exception 'so_organizador'; end if;
  if char_length(coalesce(p_new, '')) < 6 or char_length(p_new) > 72 then raise exception 'senha_curta'; end if;
  select id into target from public.mtg_users where username = lower(trim(coalesce(p_user, '')));
  if target is null then raise exception 'usuario_nao_existe'; end if;
  update public.mtg_users set pass_hash = extensions.crypt(p_new, extensions.gen_salt('bf', 10)), failed = 0, locked_until = null where id = target;
  delete from mtg_private.mtg_sessions where user_id = target;
end $$;

-- Adicionar carta à minha lista (até 300 por pessoa). Repetida ainda procurada: soma a quantidade.
create or replace function mtg_private.mtg_add_card(p_token text, p jsonb) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare u uuid := mtg_private.mtg_uid(p_token); new_id uuid; anyp boolean := coalesce((p->>'any_print')::boolean, false);
begin
  -- A mesma carta ainda procurada (mesma impressão, ou mesmo nome se qualquer uma serve) só soma a quantidade.
  select id into new_id from public.mtg_cards
   where user_id = u and status = 'procurando' and any_print = anyp
     and finish = coalesce(nullif(p->>'finish', ''), 'nonfoil')
     and (case when anyp then name = p->>'name' else scryfall_id = p->>'scryfall_id' end)
   limit 1;
  if new_id is not null then
    update public.mtg_cards set qty = least(99, qty + coalesce((p->>'qty')::int, 1)), updated_at = now(),
      note = coalesce(note, nullif(trim(coalesce(p->>'note', '')), '')) where id = new_id;
    return new_id;
  end if;
  if (select count(*) from public.mtg_cards where user_id = u) >= 300 then raise exception 'limite_cartas'; end if;
  insert into public.mtg_cards(user_id, scryfall_id, name, printed_name, set_code, set_name, number, lang, rarity,
                               img, img_back, uri, finish, qty, note, any_print)
  values (u, p->>'scryfall_id', p->>'name', nullif(p->>'printed_name', ''), p->>'set_code', p->>'set_name', p->>'number',
          coalesce(nullif(p->>'lang', ''), 'en'), p->>'rarity', nullif(p->>'img', ''), nullif(p->>'img_back', ''), nullif(p->>'uri', ''),
          coalesce(nullif(p->>'finish', ''), 'nonfoil'), coalesce((p->>'qty')::int, 1), nullif(trim(coalesce(p->>'note', '')), ''),
          coalesce((p->>'any_print')::boolean, false))
  returning id into new_id;
  return new_id;
end $$;

-- Adicionar várias de uma vez (lista colada). Tudo ou nada: se uma falhar, nenhuma entra.
create or replace function mtg_private.mtg_add_cards(p_token text, p jsonb) returns int
language plpgsql security definer set search_path = public, extensions as $$
declare u uuid := mtg_private.mtg_uid(p_token); c jsonb; n int := 0;
begin
  if jsonb_typeof(p) <> 'array' or jsonb_array_length(p) = 0 then return 0; end if;
  if jsonb_array_length(p) > 200 then raise exception 'lista_grande'; end if;
  if (select count(*) from public.mtg_cards where user_id = u) + jsonb_array_length(p) > 300 then raise exception 'limite_cartas'; end if;
  for c in select * from jsonb_array_elements(p) loop
    perform mtg_private.mtg_add_card(p_token, c);
    n := n + 1;
  end loop;
  return n;
end $$;

-- Dono (ou organizador) muda quantidade, acabamento, observação e "qualquer impressão".
create or replace function mtg_private.mtg_edit_card(p_token text, p_id uuid, p jsonb) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare u uuid := mtg_private.mtg_uid(p_token); owner uuid;
begin
  select user_id into owner from public.mtg_cards where id = p_id;
  if owner is null then raise exception 'carta_nao_existe'; end if;
  if owner <> u and not mtg_private.mtg_is_admin(u) then raise exception 'sem_permissao'; end if;
  update public.mtg_cards set
    qty = coalesce((p->>'qty')::int, qty),
    finish = coalesce(nullif(p->>'finish', ''), finish),
    note = case when p ? 'note' then nullif(trim(coalesce(p->>'note', '')), '') else note end,
    any_print = coalesce((p->>'any_print')::boolean, any_print),
    updated_at = now()
  where id = p_id;
end $$;

-- Status:
--   achada     qualquer pessoa logada avisa que encontrou (com onde/quanto)
--   procurando volta ao início: dono, organizador ou quem marcou como achada
--   ok         dono ou organizador confirma que conseguiu a carta
create or replace function mtg_private.mtg_set_status(p_token text, p_id uuid, p_status text, p_note text default null) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare u uuid := mtg_private.mtg_uid(p_token); c public.mtg_cards; adm boolean := mtg_private.mtg_is_admin(u);
begin
  select * into c from public.mtg_cards where id = p_id;
  if c.id is null then raise exception 'carta_nao_existe'; end if;
  if p_status = 'achada' then
    if c.status = 'ok' then raise exception 'ja_resolvida'; end if;
    update public.mtg_cards set status = 'achada', found_by = u,
      found_note = left(nullif(trim(coalesce(p_note, '')), ''), 200), updated_at = now() where id = p_id;
  elsif p_status = 'procurando' then
    if c.user_id <> u and not adm and c.found_by is distinct from u then raise exception 'sem_permissao'; end if;
    update public.mtg_cards set status = 'procurando', found_by = null, found_note = null, updated_at = now() where id = p_id;
  elsif p_status = 'ok' then
    if c.user_id <> u and not adm then raise exception 'sem_permissao'; end if;
    update public.mtg_cards set status = 'ok', updated_at = now() where id = p_id;
  else
    raise exception 'status_invalido';
  end if;
end $$;

create or replace function mtg_private.mtg_delete_card(p_token text, p_id uuid) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare u uuid := mtg_private.mtg_uid(p_token); owner uuid;
begin
  select user_id into owner from public.mtg_cards where id = p_id;
  if owner is null then return; end if;
  if owner <> u and not mtg_private.mtg_is_admin(u) then raise exception 'sem_permissao'; end if;
  delete from public.mtg_cards where id = p_id;
end $$;

-- Edição em massa das próprias cartas: ok, procurando, edit (finish, any_print, note) ou delete.
create or replace function mtg_private.mtg_bulk(p_token text, p_ids uuid[], p_action text, p jsonb default '{}'::jsonb) returns int
language plpgsql security definer set search_path = public, extensions as $$
declare u uuid := mtg_private.mtg_uid(p_token); n int;
begin
  if coalesce(array_length(p_ids, 1), 0) = 0 then return 0; end if;
  if array_length(p_ids, 1) > 300 then raise exception 'lista_grande'; end if;
  p := coalesce(p, '{}'::jsonb);
  if p_action = 'ok' then
    update public.mtg_cards set status = 'ok', updated_at = now() where id = any(p_ids) and user_id = u;
  elsif p_action = 'procurando' then
    update public.mtg_cards set status = 'procurando', found_by = null, found_note = null, updated_at = now() where id = any(p_ids) and user_id = u;
  elsif p_action = 'edit' then
    update public.mtg_cards set
      finish = coalesce(nullif(p->>'finish', ''), finish),
      any_print = coalesce((p->>'any_print')::boolean, any_print),
      note = case when p ? 'note' then left(nullif(trim(coalesce(p->>'note', '')), ''), 200) else note end,
      updated_at = now()
    where id = any(p_ids) and user_id = u;
  elsif p_action = 'delete' then
    delete from public.mtg_cards where id = any(p_ids) and user_id = u;
  else
    raise exception 'acao_invalida';
  end if;
  get diagnostics n = row_count;
  return n;
end $$;

-- Organizador apaga todas as cartas já resolvidas.
create or replace function mtg_private.mtg_clear_done(p_token text) returns int
language plpgsql security definer set search_path = public, extensions as $$
declare u uuid := mtg_private.mtg_uid(p_token); n int;
begin
  if not mtg_private.mtg_is_admin(u) then raise exception 'so_organizador'; end if;
  delete from public.mtg_cards where status = 'ok';
  get diagnostics n = row_count;
  return n;
end $$;

/* ---------- portas da API: funções simples (sem permissão especial) que só repassam ao miolo ---------- */

create or replace function public.mtg_signup(p_user text, p_nick text, p_pass text) returns jsonb
language sql security invoker set search_path = '' as $$ select mtg_private.mtg_signup(p_user, p_nick, p_pass) $$;

create or replace function public.mtg_login(p_user text, p_pass text) returns jsonb
language sql security invoker set search_path = '' as $$ select mtg_private.mtg_login(p_user, p_pass) $$;

create or replace function public.mtg_logout(p_token text) returns void
language sql security invoker set search_path = '' as $$ select mtg_private.mtg_logout(p_token) $$;

create or replace function public.mtg_me(p_token text) returns jsonb
language sql stable security invoker set search_path = '' as $$ select mtg_private.mtg_me(p_token) $$;

create or replace function public.mtg_set_nick(p_token text, p_nick text) returns void
language sql security invoker set search_path = '' as $$ select mtg_private.mtg_set_nick(p_token, p_nick) $$;

create or replace function public.mtg_change_password(p_token text, p_old text, p_new text) returns void
language sql security invoker set search_path = '' as $$ select mtg_private.mtg_change_password(p_token, p_old, p_new) $$;

create or replace function public.mtg_admin_reset(p_token text, p_user text, p_new text) returns void
language sql security invoker set search_path = '' as $$ select mtg_private.mtg_admin_reset(p_token, p_user, p_new) $$;

create or replace function public.mtg_add_card(p_token text, p jsonb) returns uuid
language sql security invoker set search_path = '' as $$ select mtg_private.mtg_add_card(p_token, p) $$;

create or replace function public.mtg_add_cards(p_token text, p jsonb) returns int
language sql security invoker set search_path = '' as $$ select mtg_private.mtg_add_cards(p_token, p) $$;

create or replace function public.mtg_edit_card(p_token text, p_id uuid, p jsonb) returns void
language sql security invoker set search_path = '' as $$ select mtg_private.mtg_edit_card(p_token, p_id, p) $$;

create or replace function public.mtg_set_status(p_token text, p_id uuid, p_status text, p_note text default null) returns void
language sql security invoker set search_path = '' as $$ select mtg_private.mtg_set_status(p_token, p_id, p_status, p_note) $$;

create or replace function public.mtg_delete_card(p_token text, p_id uuid) returns void
language sql security invoker set search_path = '' as $$ select mtg_private.mtg_delete_card(p_token, p_id) $$;

create or replace function public.mtg_bulk(p_token text, p_ids uuid[], p_action text, p jsonb default '{}'::jsonb) returns int
language sql security invoker set search_path = '' as $$ select mtg_private.mtg_bulk(p_token, p_ids, p_action, p) $$;

create or replace function public.mtg_clear_done(p_token text) returns int
language sql security invoker set search_path = '' as $$ select mtg_private.mtg_clear_done(p_token) $$;


-- Quem usa o site só pode chamar as portas e o miolo delas; as funções de apoio e a tabela de sessões continuam fechadas.
revoke all on all functions in schema mtg_private from public, anon, authenticated;
grant usage on schema mtg_private to anon, authenticated;
grant execute on function mtg_private.mtg_signup(text, text, text), mtg_private.mtg_login(text, text), mtg_private.mtg_logout(text), mtg_private.mtg_me(text), mtg_private.mtg_set_nick(text, text), mtg_private.mtg_change_password(text, text, text), mtg_private.mtg_admin_reset(text, text, text), mtg_private.mtg_add_card(text, jsonb), mtg_private.mtg_add_cards(text, jsonb), mtg_private.mtg_edit_card(text, uuid, jsonb), mtg_private.mtg_set_status(text, uuid, text, text), mtg_private.mtg_delete_card(text, uuid), mtg_private.mtg_bulk(text, uuid[], text, jsonb), mtg_private.mtg_clear_done(text) to anon, authenticated;
revoke execute on function public.mtg_signup(text, text, text), public.mtg_login(text, text), public.mtg_logout(text), public.mtg_me(text), public.mtg_set_nick(text, text), public.mtg_change_password(text, text, text), public.mtg_admin_reset(text, text, text), public.mtg_add_card(text, jsonb), public.mtg_add_cards(text, jsonb), public.mtg_edit_card(text, uuid, jsonb), public.mtg_set_status(text, uuid, text, text), public.mtg_delete_card(text, uuid), public.mtg_bulk(text, uuid[], text, jsonb), public.mtg_clear_done(text) from public;
grant execute on function public.mtg_signup(text, text, text), public.mtg_login(text, text), public.mtg_logout(text), public.mtg_me(text), public.mtg_set_nick(text, text), public.mtg_change_password(text, text, text), public.mtg_admin_reset(text, text, text), public.mtg_add_card(text, jsonb), public.mtg_add_cards(text, jsonb), public.mtg_edit_card(text, uuid, jsonb), public.mtg_set_status(text, uuid, text, text), public.mtg_delete_card(text, uuid), public.mtg_bulk(text, uuid[], text, jsonb), public.mtg_clear_done(text) to anon, authenticated;

-- Atualização ao vivo da lista
do $$ begin
  begin alter publication supabase_realtime add table public.mtg_cards; exception when others then null; end;
end $$;

-- Avisa a API para enxergar as tabelas e funções novas na hora
notify pgrst, 'reload schema';
