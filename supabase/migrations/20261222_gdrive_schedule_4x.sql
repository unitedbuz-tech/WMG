-- Applied: extra runs at 12:00, 16:00, 19:00 IST (06:30, 10:30, 13:30 UTC). The 23:30 IST run is job 'gdrive-nightly'.
select cron.schedule('gdrive-day','30 6,10,13 * * *', $$
  select net.http_post(
    url:='https://quberusitkneavljsbok.supabase.co/functions/v1/gdrive',
    headers:=jsonb_build_object('Content-Type','application/json',
      'x-sync-token',(select sync_token from public.gdrive_cfg where id=1)),
    body:='{"action":"sync"}'::jsonb) $$);
