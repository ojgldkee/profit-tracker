create or replace function public.sync_order_cogs_from_items() returns trigger language plpgsql security definer set search_path=public as $$
declare
  v_order uuid := coalesce(new.order_id, old.order_id);
  v_cogs numeric;
begin
  -- apply_supplier_cogs_body updates every affected order from its final item totals.
  -- Skip intermediate writes during that same transactional recomputation.
  if current_setting('pt.applying_supplier', true)='1' then return null; end if;
  select coalesce(sum(cogs), 0) into v_cogs from public.order_items where order_id=v_order;
  update public.orders
    set cogs=v_cogs,
        pre_ad_contribution=round(coalesce(net_revenue,0)-v_cogs-coalesce(fulfillment_cost,0)-coalesce(payment_fees,0)-coalesce(variable_costs,0),2),
        updated_at=now()
    where id=v_order;
  return null;
end;$$;
revoke execute on function public.sync_order_cogs_from_items() from public,anon,authenticated;
grant execute on function public.sync_order_cogs_from_items() to service_role;