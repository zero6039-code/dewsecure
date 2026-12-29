-- 误报闸门只数 anonymous_id（客户端可随意生成），一个人即可凑够 3 个。
-- 增加按月轮换的网络段哈希，要求至少来自 3 个不同网络。
-- 部署顺序：先执行本迁移，再部署 submit-report 函数。
alter table public.feedback_reports
  add column if not exists network_hash text;

create or replace function public.tg_fp_promote() returns trigger
language plpgsql as $$
declare v_n int; v_net int;
begin
  if new.type <> 'false_block' then return new; end if;
  select count(distinct anonymous_id), count(distinct network_hash) into v_n, v_net
    from public.feedback_reports
   where domain = new.domain
     and type = 'false_block'
     and created_at > now() - interval '30 days';
  if v_n >= 3 and v_net >= 3 then
    insert into public.rule_queue (kind, payload, not_before)
    values ('fp_review',
            jsonb_build_object(
              'host', new.domain,
              'symptom', new.report_shape->'symptoms',
              'reporters', v_n),
            now() + interval '3 days')
    on conflict do nothing;
  end if;
  return new;
end $$;
