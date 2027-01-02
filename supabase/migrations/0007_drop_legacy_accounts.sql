-- 清理旧账户系统。不删除任何用户数据。
-- 1. auth.users 上的旧触发器（其中邮箱检查指向已删除的表）
drop trigger if exists enforce_no_disposable_email on auth.users;
drop trigger if exists on_auth_user_created on auth.users;
drop trigger if exists on_auth_user_created_check_email on auth.users;

-- 2. 扩展不再使用账户：明确拒绝新注册（恢复：drop trigger block_signups on auth.users;）
create or replace function public.tg_block_signups() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'signups_disabled';
end $$;
revoke execute on function public.tg_block_signups() from public, anon, authenticated;
drop trigger if exists block_signups on auth.users;
create trigger block_signups before insert on auth.users
  for each row execute function public.tg_block_signups();

-- 3. 旧账户系统函数（不用 cascade：若仍有依赖则整个迁移失败）
drop function if exists public.accept_family_invite(text);
drop function if exists public.activate_invitation(text);
drop function if exists public.apply_referral(text);
drop function if exists public.check_device_limit_before_insert();
drop function if exists public.check_disposable_email();
drop function if exists public.check_disposable_email_before_insert();
drop function if exists public.claim_free_trial(text);
drop function if exists public.daily_check_expirations();
drop function if exists public.decrement_invite_count(uuid);
drop function if exists public.generate_invitation_code();
drop function if exists public.get_family_invite_info(text);
drop function if exists public.get_family_shared_status();
drop function if exists public.get_my_family_owner();
drop function if exists public.get_profile_email(uuid);
drop function if exists public.handle_device_bound_notification();
drop function if exists public.handle_device_unbound_notification();
drop function if exists public.handle_family_join_notification();
drop function if exists public.handle_family_leave_notification();
drop function if exists public.handle_new_profile_notification();
drop function if exists public.handle_new_user();
drop function if exists public.increment_invite_count(uuid);
drop function if exists public.remove_family_member(text);
drop function if exists public.remove_family_member(uuid);
drop function if exists public.sync_profile_tier_from_subscription(uuid, text, text);

-- 4. 0006 停用的旧定时任务
do $$
declare j record;
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then return; end if;
  for j in
    select jobid from cron.job
     where not active
       and command ~ '(public\.reports\M|referral_rewards|ai_candidates|daily_check_expirations)'
  loop
    perform cron.unschedule(j.jobid);
  end loop;
end $$;
