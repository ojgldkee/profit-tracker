create table public.dispute_alerts (
 id uuid primary key default gen_random_uuid(),
 store_id uuid not null references public.stores(id),
 order_id uuid references public.orders(id),
 expense_id uuid unique references public.expenses(id) on delete set null,
 source_key text not null, external_alert_id text,
 network text, customer_name text, refund_date date,
 refund_amount numeric(14,2) not null default 0 check(refund_amount>=0),
 fee_amount numeric(14,2) not null default 0 check(fee_amount>=0),
 status text not null check(status in ('confirmed_refund','needs_review','duplicate','resolved')),
 created_at timestamptz not null default now(),
 unique(store_id,source_key),
 unique(store_id,external_alert_id)
);
alter table public.dispute_alerts enable row level security;
revoke all on public.dispute_alerts from anon,authenticated;
grant select on public.dispute_alerts to authenticated;
grant select,insert,update,delete on public.dispute_alerts to service_role;
create policy dispute_alerts_read on public.dispute_alerts for select to authenticated using (exists (select 1 from public.stores s where s.id=dispute_alerts.store_id and s.owner_user_id=(select auth.uid())));
create index dispute_alerts_order_idx on public.dispute_alerts(store_id,order_id);
create or replace view public.analytics_orders with (security_invoker=true) as
select o.id,
o.store_id,
o.shopify_order_id,
o.order_name,
o.created_at,
o.currency,
case when greatest(0::numeric,coalesce(a.refund_amount,0)-coalesce(o.refunds,0))>0 and greatest(0::numeric,coalesce(a.refund_amount,0)-coalesce(o.refunds,0))>=o.net_revenue then 'REFUNDED' when greatest(0::numeric,coalesce(a.refund_amount,0)-coalesce(o.refunds,0))>0 then 'PARTIALLY_REFUNDED' else o.financial_status end as financial_status,
o.source_name,
o.landing_site,
o.referring_site,
o.payment_gateways,
o.gross_sales,
o.discounts,
(coalesce(o.refunds,0)+greatest(0::numeric,coalesce(a.refund_amount,0)-coalesce(o.refunds,0)))::numeric(14,2) as refunds,
o.shipping_revenue,
o.taxes,
(o.net_revenue-greatest(0::numeric,coalesce(a.refund_amount,0)-coalesce(o.refunds,0)))::numeric(14,2) as net_revenue,
o.cogs,
o.fulfillment_cost,
o.payment_fees,
o.variable_costs,
(o.pre_ad_contribution-greatest(0::numeric,coalesce(a.refund_amount,0)-coalesce(o.refunds,0)))::numeric(14,2) as pre_ad_contribution,
o.raw,
o.updated_at,
o.customer_id,
o.customer_created_at,
o.customer_order_index,
o.is_new_customer,
o.cart_token,
o.checkout_token,
o.is_subscription,
o.is_rebill,
o.subscription_contract_id,
o.subscription_status,
o.selling_plan_name,
o.subscription_status_confirmed,
o.subscription_next_billing_at,
o.subscription_cancelled_at,
o.subscription_status_source,
o.is_test,
o.payment_fee_estimated,
o.payment_fee_source
from public.orders o
left join (select store_id,order_id,max(refund_amount) as refund_amount from public.dispute_alerts where status='confirmed_refund' group by store_id,order_id) a on a.store_id=o.store_id and a.order_id=o.id
where not coalesce(o.is_test,false) and upper(coalesce(o.financial_status,'')) <> 'VOIDED';