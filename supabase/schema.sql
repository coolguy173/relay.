-- Relay database schema for Supabase PostgreSQL.
-- Run this in the Supabase SQL Editor on a fresh project, or on a project that
-- does not already have a `relay` schema.
--
-- Security model:
--   * Every table has RLS enabled.
--   * anon and authenticated have no table privileges and no policies.
--   * Only the server (Vercel Functions) uses the service role key.
--   * The browser never receives a Supabase key.

create schema if not exists relay;
revoke all on schema relay from public;
revoke all on schema relay from anon, authenticated;
grant usage on schema relay to service_role;

-- Expose the relay schema to PostgREST. If your project already exposes extra
-- schemas, append `, relay` to that existing list instead of replacing it.
alter role authenticator set pgrst.db_schemas = 'public, graphql_public, relay';

create table if not exists relay.users (
  id bigint generated always as identity primary key,
  username text not null,
  username_normalized text not null unique,
  password_hash text not null,
  created_at timestamptz not null default now(),
  constraint users_username_format check (username ~ '^[A-Za-z0-9_]{3,20}$'),
  constraint users_username_normalized_check check (username_normalized = lower(username))
);

create table if not exists relay.conversations (
  id bigint generated always as identity primary key,
  user_1_id bigint not null references relay.users(id) on delete cascade,
  user_2_id bigint not null references relay.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint conversations_user_order check (user_1_id < user_2_id),
  constraint conversations_unique_pair unique (user_1_id, user_2_id)
);
create index if not exists conversations_user_2_idx on relay.conversations (user_2_id);

create table if not exists relay.messages (
  id bigint generated always as identity primary key,
  conversation_id bigint not null references relay.conversations(id) on delete cascade,
  sender_id bigint not null references relay.users(id) on delete cascade,
  message_body text not null,
  created_at timestamptz not null default now(),
  read_at timestamptz,
  constraint messages_body_length check (char_length(message_body) between 1 and 2000)
);
create index if not exists messages_conversation_id_idx on relay.messages (conversation_id, id);
create index if not exists messages_conversation_created_idx on relay.messages (conversation_id, created_at);
create index if not exists messages_unread_idx on relay.messages (conversation_id, sender_id) where read_at is null;

create table if not exists relay.sessions (
  id bigint generated always as identity primary key,
  user_id bigint not null references relay.users(id) on delete cascade,
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  last_seen_at timestamptz not null default now()
);
create index if not exists sessions_user_idx on relay.sessions (user_id);
create index if not exists sessions_expires_idx on relay.sessions (expires_at);

create table if not exists relay.blocks (
  blocker_id bigint not null references relay.users(id) on delete cascade,
  blocked_id bigint not null references relay.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  constraint blocks_not_self check (blocker_id <> blocked_id)
);
create index if not exists blocks_blocked_idx on relay.blocks (blocked_id);

create table if not exists relay.reports (
  id bigint generated always as identity primary key,
  reporter_id bigint not null references relay.users(id) on delete cascade,
  reported_id bigint not null references relay.users(id) on delete cascade,
  reason text not null,
  details text,
  created_at timestamptz not null default now(),
  constraint reports_not_self check (reporter_id <> reported_id),
  constraint reports_reason_check check (reason in ('spam', 'harassment', 'impersonation', 'other')),
  constraint reports_details_length check (details is null or char_length(details) <= 500)
);
create index if not exists reports_reported_idx on relay.reports (reported_id, created_at);

create table if not exists relay.login_failures (
  id bigint generated always as identity primary key,
  username_normalized text not null,
  ip_hash text not null,
  attempted_at timestamptz not null default now()
);
create index if not exists login_failures_pair_idx on relay.login_failures (username_normalized, ip_hash, attempted_at);
create index if not exists login_failures_ip_idx on relay.login_failures (ip_hash, attempted_at);

create table if not exists relay.rate_limits (
  key text not null,
  window_start timestamptz not null,
  hit_count integer not null default 0,
  primary key (key, window_start)
);
create index if not exists rate_limits_window_idx on relay.rate_limits (window_start);

-- Atomic fixed-window rate limiter, called only by the server.
create or replace function relay.relay_rate_hit(p_key text, p_limit integer, p_window_seconds integer)
returns table(allowed boolean, retry_after integer)
language plpgsql
security definer
set search_path = relay, pg_temp
as $$
declare
  v_window_start timestamptz;
  v_count integer;
  v_retry integer;
begin
  if p_limit is null or p_limit < 1 or p_window_seconds is null or p_window_seconds < 1 then
    raise exception 'invalid rate limit parameters';
  end if;

  v_window_start := to_timestamp(floor(extract(epoch from clock_timestamp()) / p_window_seconds) * p_window_seconds);

  insert into relay.rate_limits as rl (key, window_start, hit_count)
  values (p_key, v_window_start, 1)
  on conflict (key, window_start) do update set hit_count = rl.hit_count + 1
  returning rl.hit_count into v_count;

  if v_count = 1 then
    delete from relay.rate_limits where window_start < now() - interval '1 day';
  end if;

  v_retry := greatest(1, ceil(p_window_seconds - extract(epoch from (clock_timestamp() - v_window_start)))::integer);
  return query select (v_count <= p_limit), v_retry;
end;
$$;

-- Conversation list with the last message, unread count, and block state.
-- The caller passes the authenticated user id; the API is the only caller.
create or replace function relay.relay_list_conversations(p_user_id bigint)
returns table(
  id bigint,
  other_username text,
  last_message text,
  last_message_at timestamptz,
  last_from_me boolean,
  unread_count integer,
  blocked_by_me boolean,
  blocked_by_other boolean
)
language sql
stable
security definer
set search_path = relay, pg_temp
as $$
  select
    c.id,
    u.username,
    lm.message_body,
    lm.created_at,
    coalesce(lm.sender_id = p_user_id, false),
    coalesce((
      select count(*)::int
      from relay.messages m
      where m.conversation_id = c.id
        and m.sender_id <> p_user_id
        and m.read_at is null
    ), 0),
    exists(select 1 from relay.blocks b where b.blocker_id = p_user_id and b.blocked_id = u.id),
    exists(select 1 from relay.blocks b where b.blocker_id = u.id and b.blocked_id = p_user_id)
  from relay.conversations c
  join relay.users u
    on u.id = case when c.user_1_id = p_user_id then c.user_2_id else c.user_1_id end
  left join lateral (
    select m.message_body, m.created_at, m.sender_id
    from relay.messages m
    where m.conversation_id = c.id
    order by m.id desc
    limit 1
  ) lm on true
  where c.user_1_id = p_user_id or c.user_2_id = p_user_id
  order by coalesce(lm.created_at, c.created_at) desc, c.id desc;
$$;

-- Session lookup: returns the user and password hash for a live session token.
-- Expired or unknown tokens return no rows.
create or replace function relay.relay_auth_user(p_token_hash text)
returns table(
  session_id bigint,
  user_id bigint,
  username text,
  password_hash text,
  expires_at timestamptz
)
language sql
stable
security definer
set search_path = relay, pg_temp
as $$
  select s.id, u.id, u.username, u.password_hash, s.expires_at
  from relay.sessions s
  join relay.users u on u.id = s.user_id
  where s.token_hash = p_token_hash
    and s.expires_at > now();
$$;

-- One-round-trip message page: membership, page, has_more, and block state.
-- p_after returns the oldest unseen messages (ascending); otherwise the newest
-- page is selected (p_before adds a cursor) and returned in ascending order.
create or replace function relay.relay_get_messages(
  p_user_id bigint,
  p_conversation_id bigint,
  p_after bigint,
  p_before bigint,
  p_limit integer
)
returns table(
  messages json,
  has_more boolean,
  blocked_by_me boolean,
  blocked_by_other boolean
)
language plpgsql
stable
security definer
set search_path = relay, pg_temp
as $$
declare
  v_other_id bigint;
begin
  if p_limit is null or p_limit < 1 or p_limit > 100 then
    raise exception 'invalid limit';
  end if;

  select case when c.user_1_id = p_user_id then c.user_2_id else c.user_1_id end
    into v_other_id
  from relay.conversations c
  where c.id = p_conversation_id
    and (c.user_1_id = p_user_id or c.user_2_id = p_user_id);

  if not found then
    return;
  end if;

  return query
  with page as (
    select m.id, m.sender_id, m.message_body, m.created_at
    from relay.messages m
    where m.conversation_id = p_conversation_id
      and (p_after is null or m.id > p_after)
      and (p_before is null or m.id < p_before)
    order by
      case when p_after is not null then m.id end asc,
      case when p_after is null then m.id end desc
    limit p_limit + 1
  ),
  trimmed as (
    select * from page
    order by
      case when p_after is not null then id end asc,
      case when p_after is null then id end desc
    limit p_limit
  )
  select
    coalesce((select json_agg(row_to_json(t) order by t.id) from trimmed t), '[]'::json),
    (select count(*) > p_limit from page),
    exists(select 1 from relay.blocks b where b.blocker_id = p_user_id and b.blocked_id = v_other_id),
    exists(select 1 from relay.blocks b where b.blocker_id = v_other_id and b.blocked_id = p_user_id);
end;
$$;

-- One-round-trip send: membership, both block directions, and insert.
create or replace function relay.relay_send_message(
  p_user_id bigint,
  p_conversation_id bigint,
  p_body text
)
returns table(status text, message_id bigint, message_body text, created_at timestamptz)
language plpgsql
security definer
set search_path = relay, pg_temp
as $$
declare
  v_other_id bigint;
  v_message_id bigint;
  v_created_at timestamptz;
begin
  select case when c.user_1_id = p_user_id then c.user_2_id else c.user_1_id end
    into v_other_id
  from relay.conversations c
  where c.id = p_conversation_id
    and (c.user_1_id = p_user_id or c.user_2_id = p_user_id);

  if not found then
    return query select 'not_found'::text, null::bigint, null::text, null::timestamptz;
    return;
  end if;

  if exists(select 1 from relay.blocks b where b.blocker_id = p_user_id and b.blocked_id = v_other_id) then
    return query select 'blocked_by_you'::text, null::bigint, null::text, null::timestamptz;
    return;
  end if;

  if exists(select 1 from relay.blocks b where b.blocker_id = v_other_id and b.blocked_id = p_user_id) then
    return query select 'blocked_by_other'::text, null::bigint, null::text, null::timestamptz;
    return;
  end if;

  insert into relay.messages (conversation_id, sender_id, message_body)
  values (p_conversation_id, p_user_id, p_body)
  returning id, messages.created_at into v_message_id, v_created_at;

  return query select 'sent'::text, v_message_id, p_body, v_created_at;
end;
$$;

-- One-round-trip open: find the user, check blocks, and create/reuse the pair.
create or replace function relay.relay_open_conversation(
  p_user_id bigint,
  p_username_normalized text
)
returns table(status text, conversation_id bigint, other_username text)
language plpgsql
security definer
set search_path = relay, pg_temp
as $$
declare
  v_other_id bigint;
  v_username text;
  v_conversation_id bigint;
begin
  select u.id, u.username into v_other_id, v_username
  from relay.users u
  where u.username_normalized = lower(p_username_normalized);

  if not found then
    return query select 'not_found'::text, null::bigint, null::text;
    return;
  end if;

  if v_other_id = p_user_id then
    return query select 'self'::text, null::bigint, null::text;
    return;
  end if;

  if exists(select 1 from relay.blocks b where b.blocker_id = p_user_id and b.blocked_id = v_other_id) then
    return query select 'blocked_by_you'::text, null::bigint, null::text;
    return;
  end if;

  if exists(select 1 from relay.blocks b where b.blocker_id = v_other_id and b.blocked_id = p_user_id) then
    return query select 'blocked_by_other'::text, null::bigint, null::text;
    return;
  end if;

  insert into relay.conversations as c (user_1_id, user_2_id)
  values (least(p_user_id, v_other_id), greatest(p_user_id, v_other_id))
  on conflict (user_1_id, user_2_id) do update set user_1_id = excluded.user_1_id
  returning c.id into v_conversation_id;

  return query select 'ok'::text, v_conversation_id, v_username;
end;
$$;

-- One-round-trip read receipt: membership plus update of the other user's messages.
create or replace function relay.relay_mark_read(
  p_user_id bigint,
  p_conversation_id bigint,
  p_up_to_id bigint
)
returns boolean
language plpgsql
security definer
set search_path = relay, pg_temp
as $$
begin
  if not exists(
    select 1 from relay.conversations c
    where c.id = p_conversation_id
      and (c.user_1_id = p_user_id or c.user_2_id = p_user_id)
  ) then
    return false;
  end if;

  update relay.messages
  set read_at = now()
  where conversation_id = p_conversation_id
    and sender_id <> p_user_id
    and read_at is null
    and (p_up_to_id is null or id <= p_up_to_id);

  return true;
end;
$$;

-- Row Level Security: enabled everywhere. Only service_role has policies.
alter table relay.users enable row level security;
alter table relay.conversations enable row level security;
alter table relay.messages enable row level security;
alter table relay.sessions enable row level security;
alter table relay.blocks enable row level security;
alter table relay.reports enable row level security;
alter table relay.login_failures enable row level security;
alter table relay.rate_limits enable row level security;

drop policy if exists service_role_all on relay.users;
create policy service_role_all on relay.users for all to service_role using (true) with check (true);
drop policy if exists service_role_all on relay.conversations;
create policy service_role_all on relay.conversations for all to service_role using (true) with check (true);
drop policy if exists service_role_all on relay.messages;
create policy service_role_all on relay.messages for all to service_role using (true) with check (true);
drop policy if exists service_role_all on relay.sessions;
create policy service_role_all on relay.sessions for all to service_role using (true) with check (true);
drop policy if exists service_role_all on relay.blocks;
create policy service_role_all on relay.blocks for all to service_role using (true) with check (true);
drop policy if exists service_role_all on relay.reports;
create policy service_role_all on relay.reports for all to service_role using (true) with check (true);
drop policy if exists service_role_all on relay.login_failures;
create policy service_role_all on relay.login_failures for all to service_role using (true) with check (true);
drop policy if exists service_role_all on relay.rate_limits;
create policy service_role_all on relay.rate_limits for all to service_role using (true) with check (true);

revoke all on all tables in schema relay from public, anon, authenticated;
revoke all on all sequences in schema relay from public, anon, authenticated;
grant all on all tables in schema relay to service_role;
grant usage, select on all sequences in schema relay to service_role;

alter default privileges in schema relay revoke all on tables from public, anon, authenticated;
alter default privileges in schema relay revoke all on sequences from public, anon, authenticated;

revoke all on function relay.relay_rate_hit(text, integer, integer) from public, anon, authenticated;
grant execute on function relay.relay_rate_hit(text, integer, integer) to service_role;
revoke all on function relay.relay_list_conversations(bigint) from public, anon, authenticated;
grant execute on function relay.relay_list_conversations(bigint) to service_role;
revoke all on function relay.relay_auth_user(text) from public, anon, authenticated;
grant execute on function relay.relay_auth_user(text) to service_role;
revoke all on function relay.relay_get_messages(bigint, bigint, bigint, bigint, integer) from public, anon, authenticated;
grant execute on function relay.relay_get_messages(bigint, bigint, bigint, bigint, integer) to service_role;
revoke all on function relay.relay_send_message(bigint, bigint, text) from public, anon, authenticated;
grant execute on function relay.relay_send_message(bigint, bigint, text) to service_role;
revoke all on function relay.relay_open_conversation(bigint, text) from public, anon, authenticated;
grant execute on function relay.relay_open_conversation(bigint, text) to service_role;
revoke all on function relay.relay_mark_read(bigint, bigint, bigint) from public, anon, authenticated;
grant execute on function relay.relay_mark_read(bigint, bigint, bigint) to service_role;

notify pgrst, 'reload config';
