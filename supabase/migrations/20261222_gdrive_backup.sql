-- Google Drive backup (per company). NOT applied until the owner approves.
create extension if not exists pg_net;
create extension if not exists pg_cron;

create table if not exists public.gdrive_links(
  company_id text primary key,
  google_email text,
  refresh_token text not null,
  root_folder_id text,
  connected_by uuid,
  connected_at timestamptz default now(),
  last_sync timestamptz,
  last_status text);
alter table public.gdrive_links enable row level security;
revoke all on public.gdrive_links from anon, authenticated;   -- tokens: service role only

create table if not exists public.gdrive_cfg(
  id int primary key default 1,
  sync_token text not null default (replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-','')));
insert into public.gdrive_cfg(id) values(1) on conflict do nothing;
alter table public.gdrive_cfg enable row level security;
revoke all on public.gdrive_cfg from anon, authenticated;

create or replace function public.gdrive_status()
returns table(company_id text, google_email text, last_sync timestamptz, last_status text)
language sql stable security definer set search_path='' as $$
  select l.company_id, l.google_email, l.last_sync, l.last_status
  from public.gdrive_links l where public.is_owner() $$;
revoke all on function public.gdrive_status() from public, anon;
grant execute on function public.gdrive_status() to authenticated;

-- nightly 23:30 IST = 18:00 UTC
select cron.schedule('gdrive-nightly','0 18 * * *', $$
  select net.http_post(
    url:='https://quberusitkneavljsbok.supabase.co/functions/v1/gdrive',
    headers:=jsonb_build_object('Content-Type','application/json',
      'x-sync-token',(select sync_token from public.gdrive_cfg where id=1)),
    body:='{"action":"sync"}'::jsonb) $$);
