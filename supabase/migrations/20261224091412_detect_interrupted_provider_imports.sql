create function profit_safety.expire_interrupted_syncs() returns integer language plpgsql security definer set search_path='' as $$
declare n integer;
begin
update public.sync_runs set status='error',finished_at=clock_timestamp(),message='Import interrupted or timed out; scheduled sync will retry. Last successful sync remains authoritative.' where status='running' and finished_at is null and started_at < now()-interval '30 minutes';
get diagnostics n=row_count;
return n;
end;$$;
revoke all on function profit_safety.expire_interrupted_syncs() from public,anon,authenticated;
select profit_safety.expire_interrupted_syncs();
select cron.schedule('pt_interrupted_sync_watchdog','*/5 * * * *',$$select profit_safety.expire_interrupted_syncs();$$);