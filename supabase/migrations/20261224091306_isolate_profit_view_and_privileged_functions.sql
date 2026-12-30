create function profit_safety.has_connected_ad_account(p_store uuid,p_provider text,p_account text) returns boolean language sql stable security definer set search_path='' as $$
select (current_setting('role',true) in ('service_role','postgres','supabase_admin','none') or exists(select 1 from public.stores where id=p_store and owner_user_id=auth.uid())) and exists(select 1 from public.integration_credentials credential where credential.store_id=p_store and credential.provider=p_provider and credential.status='connected' and credential.access_token is not null and (credential.provider<>'meta' or credential.external_account_id=p_account or credential.external_account_id='act_'||p_account or 'act_'||credential.external_account_id=p_account))
$$;
revoke all on function profit_safety.has_connected_ad_account(uuid,text,text) from public,anon;
grant usage on schema profit_safety to authenticated,service_role;
grant execute on function profit_safety.has_connected_ad_account(uuid,text,text) to authenticated,service_role;
create or replace view public.daily_profit with (security_invoker=true) as  WITH o AS (
         SELECT ao.store_id,
            (ao.created_at AT TIME ZONE COALESCE(st.timezone, 'UTC'::text))::date AS day,
            count(*) AS orders,
            sum(ao.gross_sales) AS gross_sales,
            sum(ao.discounts) AS discounts,
            sum(ao.refunds) AS refunds,
            sum(ao.shipping_revenue) AS shipping_revenue,
            sum(ao.taxes) AS taxes,
            sum(ao.net_revenue) AS net_revenue,
            sum(ao.cogs) AS cogs,
            sum(ao.fulfillment_cost) AS fulfillment_cost,
            sum(ao.payment_fees) AS payment_fees,
            sum(ao.variable_costs) AS variable_costs,
            sum(ao.pre_ad_contribution) AS pre_ad_contribution
           FROM analytics_orders ao
             JOIN stores st ON st.id = ao.store_id
          GROUP BY ao.store_id, ((ao.created_at AT TIME ZONE COALESCE(st.timezone, 'UTC'::text))::date)
        ), a AS (
         SELECT ad_daily.store_id,
            ad_daily.day,
            sum(ad_daily.spend) AS ad_spend,
            sum(ad_daily.purchase_value) AS platform_purchase_value
           FROM ad_daily
          WHERE ad_daily.source = 'saved'::text AND NOT (profit_safety.has_connected_ad_account(ad_daily.store_id, ad_daily.provider, ad_daily.account_id)) OR ad_daily.source IS DISTINCT FROM 'saved'::text AND (profit_safety.has_connected_ad_account(ad_daily.store_id, ad_daily.provider, ad_daily.account_id))
          GROUP BY ad_daily.store_id, ad_daily.day
        ), e AS (
         SELECT expenses.store_id,
            expenses.day,
            sum(expenses.amount) AS expenses
           FROM expenses
          GROUP BY expenses.store_id, expenses.day
        )
 SELECT COALESCE(o.store_id, a.store_id, e.store_id) AS store_id,
    COALESCE(o.day, a.day, e.day) AS day,
    COALESCE(o.orders, 0::bigint) AS orders,
    COALESCE(o.gross_sales, 0::numeric) AS gross_sales,
    COALESCE(o.discounts, 0::numeric) AS discounts,
    COALESCE(o.refunds, 0::numeric) AS refunds,
    COALESCE(o.shipping_revenue, 0::numeric) AS shipping_revenue,
    COALESCE(o.taxes, 0::numeric) AS taxes,
    COALESCE(o.net_revenue, 0::numeric) AS net_revenue,
    COALESCE(o.cogs, 0::numeric) AS cogs,
    COALESCE(o.fulfillment_cost, 0::numeric) AS fulfillment_cost,
    COALESCE(o.payment_fees, 0::numeric) AS payment_fees,
    COALESCE(o.variable_costs, 0::numeric) AS variable_costs,
    COALESCE(a.ad_spend, 0::numeric) AS ad_spend,
    COALESCE(a.platform_purchase_value, 0::numeric) AS platform_purchase_value,
    COALESCE(e.expenses, 0::numeric) AS expenses,
    COALESCE(o.pre_ad_contribution, 0::numeric) AS pre_ad_contribution,
    COALESCE(o.pre_ad_contribution, 0::numeric) - COALESCE(a.ad_spend, 0::numeric) - COALESCE(e.expenses, 0::numeric) AS contribution_profit
   FROM o
     FULL JOIN a ON a.store_id = o.store_id AND a.day = o.day
     FULL JOIN e ON e.store_id = COALESCE(o.store_id, a.store_id) AND e.day = COALESCE(o.day, a.day);
revoke all on public.daily_profit from anon,public;
revoke execute on function public.apply_custom_processor_fees() from public,anon,authenticated; grant execute on function public.apply_custom_processor_fees() to service_role;
revoke execute on function public.apply_supplier_cogs(uuid) from public,anon,authenticated; grant execute on function public.apply_supplier_cogs(uuid) to service_role;
revoke execute on function public.apply_supplier_cogs_body(uuid) from public,anon,authenticated; grant execute on function public.apply_supplier_cogs_body(uuid) to service_role;
revoke execute on function public.apply_supplier_cost_to_item() from public,anon,authenticated; grant execute on function public.apply_supplier_cost_to_item() to service_role;
revoke execute on function public.sync_order_cogs_from_items() from public,anon,authenticated; grant execute on function public.sync_order_cogs_from_items() to service_role;
revoke execute on function public.tg_apply_supplier_cogs() from public,anon,authenticated; grant execute on function public.tg_apply_supplier_cogs() to service_role;
revoke all on public.integration_credentials,public.oauth_sessions,public.sync_automation from anon,authenticated,public;