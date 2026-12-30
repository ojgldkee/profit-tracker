create or replace view public.analytics_orders with (security_invoker=true) as  SELECT id,
    store_id,
    shopify_order_id,
    order_name,
    created_at,
    currency,
    financial_status,
    source_name,
    landing_site,
    referring_site,
    payment_gateways,
    gross_sales,
    discounts,
    refunds,
    shipping_revenue,
    taxes,
    net_revenue,
    cogs,
    fulfillment_cost,
    payment_fees,
    variable_costs,
    pre_ad_contribution,
    raw,
    updated_at,
    customer_id,
    customer_created_at,
    customer_order_index,
    is_new_customer,
    cart_token,
    checkout_token,
    is_subscription,
    is_rebill,
    subscription_contract_id,
    subscription_status,
    selling_plan_name,
    subscription_status_confirmed,
    subscription_next_billing_at,
    subscription_cancelled_at,
    subscription_status_source,
    is_test,
    payment_fee_estimated,
    payment_fee_source
   FROM orders
  WHERE (NOT COALESCE(is_test, false));
create or replace view public.product_profitability with (security_invoker=true) as  SELECT o.store_id,
    (o.created_at)::date AS day,
    oi.product_title,
    count(DISTINCT o.id) AS orders,
    sum(oi.quantity) AS units_sold,
    sum(((oi.gross_sales - oi.discounts) - oi.refunds)) AS net_revenue,
        CASE
            WHEN (sum(oi.quantity) > 0) THEN (sum(((oi.gross_sales - oi.discounts) - oi.refunds)) / (sum(oi.quantity))::numeric)
            ELSE (0)::numeric
        END AS avg_unit_price,
    sum(oi.cogs) AS cogs,
    sum((((oi.gross_sales - oi.discounts) - oi.refunds) - oi.cogs)) AS contribution_profit,
    sum((((oi.gross_sales - oi.discounts) - oi.refunds) - oi.cogs)) AS gross_contribution,
        CASE
            WHEN (sum(((oi.gross_sales - oi.discounts) - oi.refunds)) > (0)::numeric) THEN (sum((((oi.gross_sales - oi.discounts) - oi.refunds) - oi.cogs)) / sum(((oi.gross_sales - oi.discounts) - oi.refunds)))
            ELSE (0)::numeric
        END AS margin,
        CASE
            WHEN (count(DISTINCT o.id) > 0) THEN (sum((((oi.gross_sales - oi.discounts) - oi.refunds) - oi.cogs)) / (count(DISTINCT o.id))::numeric)
            ELSE (0)::numeric
        END AS break_even_cpa,
        CASE
            WHEN (count(DISTINCT o.id) > 0) THEN (sum((((oi.gross_sales - oi.discounts) - oi.refunds) - oi.cogs)) / (count(DISTINCT o.id))::numeric)
            ELSE (0)::numeric
        END AS break_even_cpa_before_fulfillment,
        CASE
            WHEN (sum((((oi.gross_sales - oi.discounts) - oi.refunds) - oi.cogs)) > (0)::numeric) THEN (sum(((oi.gross_sales - oi.discounts) - oi.refunds)) / sum((((oi.gross_sales - oi.discounts) - oi.refunds) - oi.cogs)))
            ELSE (0)::numeric
        END AS break_even_roas,
        CASE
            WHEN (sum((((oi.gross_sales - oi.discounts) - oi.refunds) - oi.cogs)) > (0)::numeric) THEN (sum(((oi.gross_sales - oi.discounts) - oi.refunds)) / sum((((oi.gross_sales - oi.discounts) - oi.refunds) - oi.cogs)))
            ELSE (0)::numeric
        END AS break_even_roas_before_fulfillment
   FROM (order_items oi
     JOIN public.analytics_orders o ON ((o.id = oi.order_id)))
  GROUP BY o.store_id, ((o.created_at)::date), oi.product_title;
create function public.preserve_presela_test_orders() returns trigger language plpgsql security invoker set search_path='' as $$ begin if new.store_id='a2a4e8b2-c341-477c-a6a7-95cdb3cc8ad9'::uuid and new.order_name in ('#1001','#1002','#1044') then new.is_test=true; end if; return new; end; $$;
revoke execute on function public.preserve_presela_test_orders() from public,anon,authenticated;
create trigger pt_preserve_test_orders before insert or update on public.orders for each row execute function public.preserve_presela_test_orders();