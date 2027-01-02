-- 线上体检后的清理。不删除任何表、函数或用户数据。
-- 1. 固定自己函数的 search_path
alter function public.tg_fp_promote() set search_path = public, pg_temp;
alter function public.purge_feedback() set search_path = public, pg_temp;

-- 2. public 下的函数（含旧账户系统遗留的 SECURITY DEFINER 函数）不再允许经 REST 调用。
--    触发器执行和 pg_cron 不受影响。
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig from pg_proc p
     where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;

-- 3. 定时任务：启用保留期清理；停用指向已删除表、每天报错的旧任务（可用 cron.alter_job 重新启用）
do $$
declare j record;
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then return; end if;
  perform cron.schedule('purge-feedback', '30 3 * * *', 'select public.purge_feedback();');
  for j in
    select jobid from cron.job
     where (command ~ 'public\.reports\M' and to_regclass('public.reports') is null)
        or (command ~ 'referral_rewards' and to_regclass('public.referral_rewards') is null)
        or (command ~ 'ai_candidates' and to_regclass('public.ai_candidates') is null)
        or (command ~ 'daily_check_expirations' and to_regclass('public.profiles') is null)
  loop
    perform cron.alter_job(j.jobid, active := false);
  end loop;
end $$;
