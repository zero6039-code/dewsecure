-- 审计 v2：修复 C1（误报闸门回滚）与 C3（ai_* 列缺失）
alter table public.feedback_reports
  add column if not exists ai_verdict    text,
  add column if not exists ai_reasoning  text,
  add column if not exists ai_evidence   text,
  add column if not exists ai_fix        jsonb,
  add column if not exists reviewed_at   timestamptz;

create index if not exists idx_fp_domain
  on public.feedback_reports (domain, type, created_at);

-- 防并发重复入队（AFTER INSERT 触发器内使用 on conflict do nothing 兜底）
create unique index if not exists uq_rule_queue_fp_host
  on public.rule_queue (kind, (payload->>'host'))
  where kind = 'fp_review' and status = 'queued';

-- 拆掉 before insert 回滚闸门（前两次上报不再被 rollback）
drop trigger if exists trg_feedback_false_block_guard on public.feedback_reports;
drop function if exists public.tg_feedback_false_block_guard();

-- 先落库再晋级：AFTER INSERT 汇总 30 天内独立 reporter，>=3 入队
create or replace function public.tg_fp_promote() returns trigger
language plpgsql as $$
declare v_n int;
begin
  if new.type <> 'false_block' then return new; end if;
  select count(distinct anonymous_id) into v_n
    from public.feedback_reports
   where domain = new.domain
     and type = 'false_block'
     and created_at > now() - interval '30 days';
  if v_n >= 3 then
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

create trigger trg_fp_promote
  after insert on public.feedback_reports
  for each row execute function public.tg_fp_promote();
