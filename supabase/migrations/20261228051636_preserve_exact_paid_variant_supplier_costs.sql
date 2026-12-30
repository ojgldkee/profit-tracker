CREATE OR REPLACE FUNCTION public.apply_supplier_cogs(p_store_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_variant_orders uuid[];
begin
  perform set_config('pt.applying_supplier', '1', true);
  perform public.apply_supplier_cogs_body(p_store_id);
  -- Exact supplier variant charges take precedence over equal pro-rata splitting
  -- only if all paid variants match exactly one order item with matching quantity.
  with paid as (
    select order_name,product_title,lower(trim(variant)) variant_key,sum(units) units,sum(amount) amount
    from public.supplier_purchases
    where store_id=p_store_id and status='paid'
    group by order_name,product_title,lower(trim(variant))
  ), valid as (
    select o.id order_id,p.product_title
    from paid p
    join public.orders o on o.store_id=p_store_id and o.order_name=p.order_name
    group by o.id,p.product_title
    having count(*)>1 and count(*) filter(where p.variant_key is null or p.variant_key='')=0
      and bool_and((select count(*) from public.order_items i where i.order_id=o.id and i.product_title=p.product_title and lower(trim(i.variant_title))=p.variant_key and i.quantity=p.units)=1)
      and count(*)=(select count(*) from public.order_items i where i.order_id=o.id and i.product_title=p.product_title)
  ), changed as (
    update public.order_items i set cogs=p.amount
    from valid v join public.orders o on o.id=v.order_id
    join paid p on p.order_name=o.order_name and p.product_title=v.product_title
    where i.order_id=v.order_id and i.product_title=v.product_title and lower(trim(i.variant_title))=p.variant_key
      and i.cogs is distinct from p.amount
    returning i.order_id
  ) select array_agg(distinct order_id) into v_variant_orders from changed;
  update public.orders o set cogs=s.item_cogs,
    pre_ad_contribution=round(coalesce(o.net_revenue,0)-s.item_cogs-coalesce(o.fulfillment_cost,0)-coalesce(o.payment_fees,0)-coalesce(o.variable_costs,0),2),
    updated_at=now()
  from (select order_id,sum(cogs) item_cogs from public.order_items where order_id=any(v_variant_orders) group by order_id) s
  where o.id=s.order_id and o.store_id=p_store_id;

  update public.orders o
  set cogs = p.amount,
      pre_ad_contribution = round(coalesce(o.net_revenue, 0) - p.amount - coalesce(o.fulfillment_cost, 0) - coalesce(o.payment_fees, 0) - coalesce(o.variable_costs, 0), 2),
      updated_at = now()
  from (
    select order_name, round(sum(amount), 2) as amount
    from public.supplier_purchases
    where store_id = p_store_id and status in ('paid', 'estimate')
    group by order_name
  ) p
  where o.store_id = p_store_id
    and o.order_name = p.order_name
    and not exists (select 1 from public.order_items oi where oi.order_id = o.id);
  perform set_config('pt.applying_supplier', '0', true);
end;
$function$;
revoke execute on function public.apply_supplier_cogs(uuid) from public,anon,authenticated;
grant execute on function public.apply_supplier_cogs(uuid) to service_role;