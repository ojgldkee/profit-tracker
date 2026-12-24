create or replace function profit_safety.record_change() returns trigger language plpgsql security definer set search_path='' as $$
declare b jsonb; a jsonb;
begin
-- The supplier calculator deliberately resets and reapplies derived values repeatedly.
-- Preserve the underlying paid/estimated supplier entries and other direct changes;
-- the daily snapshots preserve the resulting derived balances.
if TG_TABLE_NAME in ('orders','order_items','cost_rules','products') and current_setting('pt.applying_supplier',true)='1' then
  if TG_OP='DELETE' then return OLD; else return NEW; end if;
end if;
if TG_OP <> 'INSERT' then b := to_jsonb(OLD); end if;
if TG_OP <> 'DELETE' then a := to_jsonb(NEW); end if;
if TG_TABLE_NAME='stores' then b:=b-'tracking_key'; a:=a-'tracking_key'; end if;
if TG_OP='UPDATE' and (b-'updated_at') is not distinct from (a-'updated_at') then return NEW; end if;
insert into profit_safety.financial_changes(table_name,operation,actor,old_row,new_row) values(TG_TABLE_NAME,TG_OP,auth.uid(),b,a);
if TG_OP='DELETE' then return OLD; else return NEW; end if;
end;$$;