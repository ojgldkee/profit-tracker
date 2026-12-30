create or replace function public.import_disputely_alerts(p_store uuid,p_alerts jsonb)
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare
 a record; existing_id uuid; candidates uuid[]; candidate uuid; order_candidates uuid[];
 evidence text; st text; actual_refunds numeric; linked_count int; duplicate_count int; nrows int:=0;
begin
 perform pg_advisory_xact_lock(hashtextextended('disputely:'||p_store::text,0));
 for a in select * from jsonb_to_recordset(p_alerts) as x(
   external_alert_id text,network text,provider_status text,alert_date date,alert_amount numeric,alert_currency text,
   reference_transaction_at timestamptz,reference_transaction_amount numeric,reference_transaction_currency text,
   arn_hash text,transaction_hash text,api_refunded_amount numeric,merchant_matches boolean,reference_precise boolean)
 loop
  if a.external_alert_id is null or a.external_alert_id='' then raise exception 'Missing alert identifier';end if;
  existing_id:=null; candidate:=null; evidence:=null; st:='needs_review'; actual_refunds:=0;
  select id into existing_id from dispute_alerts where store_id=p_store and external_alert_id=a.external_alert_id;
  if existing_id is null and a.merchant_matches and a.provider_status='RESOLVED' then
   -- Reconcile previously user-confirmed alerts, keyed by network, amount, currency and original payment date.
   select array_agg(d.id) into candidates from dispute_alerts d join orders o on o.id=d.order_id and o.store_id=d.store_id
   where d.store_id=p_store and d.external_alert_id is null and d.status='confirmed_refund'
   and upper(d.network)=a.network and d.refund_amount=a.alert_amount and o.currency=a.alert_currency
   and o.currency=a.reference_transaction_currency
   and (o.created_at at time zone 'UTC')::date=(a.reference_transaction_at at time zone 'UTC')::date
   and (not a.reference_precise or abs(extract(epoch from o.created_at-a.reference_transaction_at))<=300);
   if cardinality(candidates)=1 then
     existing_id:=candidates[1]; evidence:='Matched existing owner-confirmed alert by network, amount and original transaction date';
   end if;
  end if;
  if (existing_id is null or exists(select 1 from dispute_alerts d where d.id=existing_id and d.store_id=p_store and d.status='needs_review' and d.order_id is null)) and a.merchant_matches and a.reference_transaction_at is not null
    and a.reference_transaction_amount>0 and a.reference_transaction_currency is not null then
   -- A unique order candidate is useful, but a day-only match is not proof of payment identity.
   select array_agg(o.id) into order_candidates from orders o
    where o.store_id=p_store and not coalesce(o.is_test,false) and o.currency=a.reference_transaction_currency
    and upper(coalesce(o.financial_status,'')) not in ('VOIDED','PENDING','AUTHORIZED')
    and greatest(coalesce(o.net_revenue,0)+coalesce(o.refunds,0),coalesce(o.gross_sales,0)+coalesce(o.shipping_revenue,0)-coalesce(o.discounts,0)+coalesce(o.taxes,0),coalesce(o.refunds,0))=a.reference_transaction_amount
    and ((a.reference_precise and abs(extract(epoch from o.created_at-a.reference_transaction_at))<=300)
      or (not a.reference_precise and (o.created_at at time zone 'UTC')::date=(a.reference_transaction_at at time zone 'UTC')::date));
   if cardinality(order_candidates)=1 then
    candidate:=order_candidates[1];
    evidence:=case when a.reference_precise then 'Unique amount/currency and original payment time match (within 5 minutes)' else 'Possible order: unique amount/currency and original payment date; review required' end;
    select refunds into actual_refunds from orders where id=candidate and store_id=p_store;
    -- Mark confirmed only with an independently recorded Shopify refund and a precise matching payment.
    -- Confirmation occurs only after duplicate grouping below.
   end if;
  end if;
  if existing_id is not null then
    update dispute_alerts set external_alert_id=a.external_alert_id,alert_date=a.alert_date,alert_amount=a.alert_amount,
      alert_currency=a.alert_currency,provider_status=a.provider_status,reference_transaction_at=a.reference_transaction_at,
      reference_transaction_amount=a.reference_transaction_amount,reference_transaction_currency=a.reference_transaction_currency,
      arn_hash=a.arn_hash,transaction_hash=a.transaction_hash,api_refunded_amount=a.api_refunded_amount,last_seen_at=now(),
      match_evidence=coalesce(evidence,match_evidence),order_id=coalesce(order_id,candidate)
    where id=existing_id and store_id=p_store;
  else
    insert into dispute_alerts(store_id,source_key,external_alert_id,order_id,network,status,refund_amount,fee_amount,
      alert_date,alert_amount,alert_currency,provider_status,reference_transaction_at,reference_transaction_amount,reference_transaction_currency,arn_hash,transaction_hash,api_refunded_amount,last_seen_at,match_evidence)
    values(p_store,'disputely:'||a.external_alert_id,a.external_alert_id,candidate,a.network,st,
      case when st='confirmed_refund' then a.alert_amount else 0 end,0,
      a.alert_date,a.alert_amount,a.alert_currency,a.provider_status,a.reference_transaction_at,a.reference_transaction_amount,a.reference_transaction_currency,a.arn_hash,a.transaction_hash,a.api_refunded_amount,now(),evidence);
  end if;
  nrows:=nrows+1;
 end loop;
 -- Retain both alert records. A shared ARN/transaction reference identifies the same payment,
 -- not proof of a second fee or second refund. An already-canonical manual ledger row is never changed.
 with rank_matches as (
 select d.id, c.id as canonical_id,c.order_id,c.customer_name,
 row_number() over(partition by d.id order by (c.status='confirmed_refund') desc,(c.provider_status='RESOLVED') desc,c.alert_date nulls last,c.id) rn
 from dispute_alerts d join dispute_alerts c on c.store_id=d.store_id and c.id<>d.id
 and ((d.arn_hash is not null and d.arn_hash=c.arn_hash) or (d.transaction_hash is not null and d.transaction_hash=c.transaction_hash))
 where d.store_id=p_store and d.external_alert_id is not null and d.status<>'confirmed_refund' and d.expense_id is null
 and c.external_alert_id is not null
 and (c.status='confirmed_refund' or ((c.provider_status='RESOLVED' and d.provider_status<>'RESOLVED') or (c.provider_status=d.provider_status and (c.alert_date,c.id)<(d.alert_date,d.id))))
 )
 update dispute_alerts d set status='duplicate',duplicate_of=m.canonical_id,order_id=coalesce(m.order_id,d.order_id),
 customer_name=coalesce(m.customer_name,d.customer_name),match_evidence='Same payment reference as another imported alert; separate fee unverified'
 from rank_matches m where d.id=m.id and m.rn=1;
 -- A subsequent Shopify sync may establish a refund on a previously precise matched alert.
 update dispute_alerts d set status='confirmed_refund',refund_amount=d.alert_amount,match_evidence='Unique precise payment match; refund independently recorded by Shopify'
 from orders o where d.store_id=p_store and d.status='needs_review' and d.duplicate_of is null and d.provider_status='RESOLVED'
 and d.order_id=o.id and o.store_id=p_store and d.match_evidence like 'Unique amount/currency%' and d.alert_currency=o.currency and d.alert_amount>0 and o.refunds>=d.alert_amount;
 -- A Reign charge and refund can independently establish the refund before Shopify catches up.
 -- Require one successful original payment on the precise time/amount/currency and its same order_id.
 with candidates as (
  select d.id,t.order_id
  from dispute_alerts d join reign_transactions t on t.store_id=d.store_id
    and t.currency=d.reference_transaction_currency and t.amount_cents=round(d.reference_transaction_amount*100)
    and t.outcome='succeeded' and t.type in ('capture','direct_sale','direct_sale_no_vault')
    and abs(extract(epoch from t.created_at-d.reference_transaction_at))<=300 and t.order_id is not null
  where d.store_id=p_store and d.status='needs_review' and d.duplicate_of is null and d.provider_status='RESOLVED'
    and d.order_id is not null and d.match_evidence like 'Unique amount/currency%' and d.alert_amount>0 and d.alert_currency=d.reference_transaction_currency
 ), unique_charge as (
  select id,min(order_id) as order_id from candidates group by id having count(distinct order_id)=1
 ), refunded as (
  select u.id,sum(abs(r.amount_cents))/100.0 amount,max((r.created_at at time zone 'America/Los_Angeles')::date) refund_date
  from unique_charge u join dispute_alerts d on d.id=u.id
  join reign_transactions r on r.store_id=d.store_id and r.order_id=u.order_id and r.currency=d.alert_currency
     and r.type='refund' and r.outcome='succeeded' and r.created_at>=d.reference_transaction_at
  group by u.id
 )
 update dispute_alerts d set status='confirmed_refund',refund_amount=d.alert_amount,refund_date=r.refund_date,
   match_evidence='Unique precise Shopify payment match; successful refund independently matched to original Reign charge'
 from refunded r where d.id=r.id and d.store_id=p_store and r.amount>=d.alert_amount;
 select count(*) filter(where order_id is not null),count(*) filter(where status='duplicate') into linked_count,duplicate_count from dispute_alerts where store_id=p_store and external_alert_id is not null;
 insert into disputely_sync_state(store_id,last_attempt_at,last_success_at,last_error,alerts_count)
 values(p_store,now(),now(),null,nrows)
 on conflict(store_id) do update set last_attempt_at=excluded.last_attempt_at,last_success_at=excluded.last_success_at,last_error=null,alerts_count=excluded.alerts_count;
 return jsonb_build_object('imported',nrows,'linked',linked_count,'duplicates',duplicate_count);
end;$$;
revoke all on function public.import_disputely_alerts(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.import_disputely_alerts(uuid,jsonb) to service_role;