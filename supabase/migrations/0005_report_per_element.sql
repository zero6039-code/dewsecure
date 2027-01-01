-- 漏拦上报改为按元素提交：同一网站当天可以上报多个不同广告，完全相同的仍算重复。
drop index if exists public.unique_daily_report;
create unique index if not exists unique_daily_report on public.feedback_reports using btree (
  anonymous_id, domain, type, (md5(coalesce(report_shape ->> 'rules', ''))), (((created_at at time zone 'UTC'))::date)
);
