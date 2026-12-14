-- 1. 幂等创建枚举
do $$ begin
  create type public.report_type as enum ('missed', 'false_block');
exception when duplicate_object then null; end $$;
do $$ begin
  create type public.report_status as enum ('new', 'verified', 'plausible', 'rejected', 'unverifiable', 'unsafe', 'needs_review', 'approved');
exception when duplicate_object then null; end $$;
do $$ begin
  create type public.queue_kind as enum ('hide', 'block_domain', 'fp_review');
exception when duplicate_object then null; end $$;
do $$ begin
  create type public.queue_status as enum ('queued', 'in_pr', 'merged', 'dropped');
exception when duplicate_object then null; end $$;

-- 2. 建表 (移除 TABLESPACE 以防本地报错)
create table if not exists public.feedback_reports (
  id uuid not null default gen_random_uuid (),
  anonymous_id text not null,
  domain text not null,
  type public.report_type not null,
  status public.report_status not null default 'new'::report_status,
  report_shape jsonb not null,
  created_at timestamp with time zone not null default now(),
  client_ip_hash text null,
  constraint feedback_reports_pkey primary key (id)
);

create index if not exists idx_ip_rate_limit on public.feedback_reports using btree (client_ip_hash, type, created_at);
create index if not exists idx_id_rate_limit on public.feedback_reports using btree (anonymous_id, type, created_at);
create unique index if not exists unique_daily_report on public.feedback_reports using btree (
  anonymous_id, domain, type, (((created_at AT TIME ZONE 'UTC'::text))::date)
);

create table if not exists public.rule_queue (
  id uuid not null default gen_random_uuid (),
  kind public.queue_kind not null,
  payload jsonb not null,
  status public.queue_status not null default 'queued'::queue_status,
  not_before timestamp with time zone not null default now(),
  created_at timestamp with time zone not null default now(),
  constraint rule_queue_pkey primary key (id)
);

create table if not exists public.handoff_codes (
  code text primary key,
  user_id uuid references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

-- 3. 开启 RLS (封闭外部访问)
alter table public.feedback_reports enable row level security;
alter table public.rule_queue enable row level security;
alter table public.handoff_codes enable row level security;

-- 4. 误报 3 人独立 ID 闸门触发器
create or replace function public.tg_feedback_false_block_guard()
returns trigger language plpgsql as $$
declare
  v_reporters int;
  v_override  text := coalesce(current_setting('dew.override_fp', true), '');
begin
  if new.type <> 'false_block' then
    return new;
  end if;

  select count(*) into v_reporters from (
    select fr.anonymous_id from public.feedback_reports fr
     where fr.domain = new.domain and fr.type = new.type
       and fr.created_at > now() - interval '30 days'
    union
    select new.anonymous_id
  ) t;

  if v_reporters < 3 and v_override <> 'on' then
    raise exception 'fp_needs_3_reporters: host % has % independent reporters', new.domain, v_reporters;
  end if;

  insert into public.rule_queue (kind, payload, not_before)
  values (
    'fp_review',
    jsonb_build_object(
      'host',       new.domain,
      'matched',    new.report_shape->'matched',
      'symptom',    new.report_shape->'symptoms',
      'report_ids', jsonb_build_array(new.id),
      'reporters',  v_reporters
    ),
    now() + interval '3 days'
  );
  return new;
end $$;

drop trigger if exists trg_feedback_false_block_guard on public.feedback_reports;
create trigger trg_feedback_false_block_guard
  before insert on public.feedback_reports
  for each row execute function public.tg_feedback_false_block_guard();

-- 5. 清理函数 (已修正枚举为 dropped)
create or replace function public.purge_feedback() returns void
language sql as $$
  delete from public.feedback_reports where status = 'new' and created_at < now() - interval '30 days';
  delete from public.feedback_reports where created_at < now() - interval '90 days';
  delete from public.rule_queue where status = 'dropped' and created_at < now() - interval '180 days';
$$;
