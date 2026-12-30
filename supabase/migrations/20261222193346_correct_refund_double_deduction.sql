-- net_revenue is already net of refunds, so never subtract a full refund again.
CREATE OR REPLACE FUNCTION public.apply_custom_processor_fees()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_pct numeric;
  v_flat numeric;
  v_use boolean;
  fee numeric;
begin
  select custom_processor_percent, custom_processor_flat, use_custom_processor_fees
    into v_pct, v_flat, v_use
  from public.stores
  where id = new.store_id;

  if coalesce(v_use, false) then
    fee := round((coalesce(new.net_revenue, 0) * coalesce(v_pct, 0) / 100.0) + coalesce(v_flat, 0), 2);
    new.payment_fees := fee;
    new.payment_fee_source := 'custom';
    new.payment_fee_estimated := true;
  else
    fee := coalesce(new.payment_fees, 0);
  end if;

  new.pre_ad_contribution := round(
    coalesce(new.net_revenue, 0)
    - coalesce(new.cogs, 0)
    - coalesce(new.fulfillment_cost, 0)
    - fee
    - coalesce(new.variable_costs, 0),
    2
  );
  return new;
end;
$function$
