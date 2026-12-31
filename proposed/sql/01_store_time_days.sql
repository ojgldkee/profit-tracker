-- NOT RUN. Review first. Replaces two views so their days follow the store's time zone, like daily_profit already does.
-- No table, row, cost, expense or setting is changed. To undo, re-create the two views from their old definitions
-- (copy them first with:  select definition from pg_views where viewname in ('order_profitability','product_profitability');).
begin;

-- 1) Each order's share of the day's ad spend was joined on the UTC day. An order at 5 pm Pacific got tomorrow's ad spend.
create or replace view public.order_profitability as
with d as (
  select store_id, day, ad_spend, orders from public.daily_profit
)
select o.id, o.store_id, o.shopify_order_id, o.order_name, o.created_at, o.currency, o.financial_status, o.source_name,
       o.landing_site, o.referring_site, o.payment_gateways, o.gross_sales, o.discounts, o.refunds, o.shipping_revenue, o.taxes,
       o.net_revenue, o.cogs, o.fulfillment_cost, o.payment_fees, o.variable_costs, o.pre_ad_contribution, o.raw, o.updated_at,
       case when d.orders > 0 then d.ad_spend / d.orders::numeric else 0::numeric end as blended_ad_cost,
       o.pre_ad_contribution - case when d.orders > 0 then d.ad_spend / d.orders::numeric else 0::numeric end as blended_contribution_profit,
       o.payment_fee_estimated, o.payment_fee_source
from public.analytics_orders o
join public.stores st on st.id = o.store_id
left join d on d.store_id = o.store_id
           and d.day = (o.created_at at time zone coalesce(st.timezone, 'UTC'))::date;

-- 2) Product totals were grouped by the UTC day.
create or replace view public.product_profitability as
select o.store_id,
       (o.created_at at time zone coalesce(st.timezone, 'UTC'))::date as day,
       oi.product_title,
       count(distinct o.id) as orders,
       sum(oi.quantity) as units_sold,
       sum(oi.gross_sales - oi.discounts - oi.refunds) as net_revenue,
       case when sum(oi.quantity) > 0 then sum(oi.gross_sales - oi.discounts - oi.refunds) / sum(oi.quantity)::numeric else 0::numeric end as avg_unit_price,
       sum(oi.cogs) as cogs,
       sum(oi.gross_sales - oi.discounts - oi.refunds - oi.cogs) as contribution_profit,
       sum(oi.gross_sales - oi.discounts - oi.refunds - oi.cogs) as gross_contribution,
       case when sum(oi.gross_sales - oi.discounts - oi.refunds) > 0 then sum(oi.gross_sales - oi.discounts - oi.refunds - oi.cogs) / sum(oi.gross_sales - oi.discounts - oi.refunds) else 0::numeric end as margin,
       case when count(distinct o.id) > 0 then sum(oi.gross_sales - oi.discounts - oi.refunds - oi.cogs) / count(distinct o.id)::numeric else 0::numeric end as break_even_cpa,
       case when count(distinct o.id) > 0 then sum(oi.gross_sales - oi.discounts - oi.refunds - oi.cogs) / count(distinct o.id)::numeric else 0::numeric end as break_even_cpa_before_fulfillment,
       case when sum(oi.gross_sales - oi.discounts - oi.refunds - oi.cogs) > 0 then sum(oi.gross_sales - oi.discounts - oi.refunds) / sum(oi.gross_sales - oi.discounts - oi.refunds - oi.cogs) else 0::numeric end as break_even_roas,
       case when sum(oi.gross_sales - oi.discounts - oi.refunds - oi.cogs) > 0 then sum(oi.gross_sales - oi.discounts - oi.refunds) / sum(oi.gross_sales - oi.discounts - oi.refunds - oi.cogs) else 0::numeric end as break_even_roas_before_fulfillment
from public.order_items oi
join public.analytics_orders o on o.id = oi.order_id
join public.stores st on st.id = o.store_id
group by o.store_id, (o.created_at at time zone coalesce(st.timezone, 'UTC'))::date, oi.product_title;

-- Check before you commit: both should return rows and no error.
--   select count(*) from public.order_profitability;
--   select count(*) from public.product_profitability;
commit;
