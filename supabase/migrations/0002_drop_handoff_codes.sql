-- 审计：handoff 函数已删，表随之清理
drop table if exists public.handoff_codes cascade;
