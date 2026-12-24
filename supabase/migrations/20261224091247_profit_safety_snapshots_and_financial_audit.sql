create schema if not exists profit_safety;
revoke all on schema profit_safety from public,anon,authenticated;
create table profit_safety.snapshots(id bigint generated always as identity primary key, captured_at timestamptz not null default now(), reason text not null, data jsonb not null);
create table profit_safety.financial_changes(id bigint generated always as identity primary key, changed_at timestamptz not null default clock_timestamp(), table_name text not null, operation text not null, actor uuid, old_row jsonb, new_row jsonb);
alter table profit_safety.snapshots enable row level security;
alter table profit_safety.financial_changes enable row level security;
revoke all on all tables in schema profit_safety from public,anon,authenticated;
create function profit_safety.capture_snapshot(p_reason text default 'scheduled') returns bigint language sql security definer set search_path='' as $$
insert into profit_safety.snapshots(reason,data) values (p_reason,jsonb_build_object('orders',(select coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb) from public.orders t),
'order_items',(select coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb) from public.order_items t),
'supplier_purchases',(select coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb) from public.supplier_purchases t),
'expenses',(select coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb) from public.expenses t),
'cost_rules',(select coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb) from public.cost_rules t),
'products',(select coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb) from public.products t),
'variants',(select coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb) from public.variants t),
'reign_transactions',(select coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb) from public.reign_transactions t),
'reign_subscriptions',(select coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb) from public.reign_subscriptions t),
'ad_daily',(select coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb) from public.ad_daily t),
'order_attributions',(select coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb) from public.order_attributions t),
'subscription_contract_status',(select coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb) from public.subscription_contract_status t),
'stores',(select coalesce(jsonb_agg(to_jsonb(t)-'tracking_key'),'[]'::jsonb) from public.stores t))) returning id
$$;
revoke all on function profit_safety.capture_snapshot(text) from public,anon,authenticated;
create function profit_safety.record_change() returns trigger language plpgsql security definer set search_path='' as $$
declare b jsonb; a jsonb;
begin
if TG_OP <> 'INSERT' then b := to_jsonb(OLD); end if;
if TG_OP <> 'DELETE' then a := to_jsonb(NEW); end if;
if TG_TABLE_NAME='stores' then b:=b-'tracking_key'; a:=a-'tracking_key'; end if;
if TG_OP='UPDATE' and (b-'updated_at') is not distinct from (a-'updated_at') then return NEW; end if;
insert into profit_safety.financial_changes(table_name,operation,actor,old_row,new_row) values(TG_TABLE_NAME,TG_OP,auth.uid(),b,a);
if TG_OP='DELETE' then return OLD; else return NEW; end if;
end;$$;
revoke all on function profit_safety.record_change() from public,anon,authenticated;
create trigger pt_financial_audit after insert or update or delete on public.orders for each row execute function profit_safety.record_change();
create trigger pt_financial_audit after insert or update or delete on public.order_items for each row execute function profit_safety.record_change();
create trigger pt_financial_audit after insert or update or delete on public.supplier_purchases for each row execute function profit_safety.record_change();
create trigger pt_financial_audit after insert or update or delete on public.expenses for each row execute function profit_safety.record_change();
create trigger pt_financial_audit after insert or update or delete on public.cost_rules for each row execute function profit_safety.record_change();
create trigger pt_financial_audit after insert or update or delete on public.products for each row execute function profit_safety.record_change();
create trigger pt_financial_audit after insert or update or delete on public.variants for each row execute function profit_safety.record_change();
create trigger pt_financial_audit after insert or update or delete on public.reign_transactions for each row execute function profit_safety.record_change();
create trigger pt_financial_audit after insert or update or delete on public.reign_subscriptions for each row execute function profit_safety.record_change();
create trigger pt_financial_audit after insert or update or delete on public.ad_daily for each row execute function profit_safety.record_change();
create trigger pt_financial_audit after insert or update or delete on public.order_attributions for each row execute function profit_safety.record_change();
create trigger pt_financial_audit after insert or update or delete on public.subscription_contract_status for each row execute function profit_safety.record_change();
create trigger pt_financial_audit after insert or update or delete on public.stores for each row execute function profit_safety.record_change();
select profit_safety.capture_snapshot('before security hardening');
select cron.schedule('pt_financial_snapshot_daily','15 10 * * *',$$select profit_safety.capture_snapshot('scheduled daily');$$);