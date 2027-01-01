/* Money math for Profit Tracker. Pure functions only: no page, no network, no saving.
   Every number on the Today screen and the newer pages comes from here, so it can be tested.

   The rules, in plain words:
   - A sale counts once, on the store-time day the order was placed, at the amount charged.
   - A refund counts once, on the day the money went back (matched to the Reign refund or void).
   - Test orders and voided orders never count.
   - VIP money is only what was really paid. Expected VIP is kept apart and always marked a guess.
   - A fee is the real fee when we have it. If not, it is a guess: about 8.7% + $0.30.
   - A missing product cost is never mixed into real cost. It is guessed apart (costGuess) for the estimated profit, and labeled. */
(function(root, factory){
  const api=factory();
  if(typeof module==="object" && module.exports) module.exports=api;
  root.PTLedger=api;
})(typeof globalThis!=="undefined"?globalThis:this, function(){
  const FEE_GUESS={rate:0.087, flat:0.30};
  const VIP={trialDays:10, cycleDays:28, price:39.99, oldPrice:29.99};
  const RULES={stopLossSpend:35, decisionDays:7, closeToBreakeven:0.25};

  function n(v){const x=Number(v);return Number.isFinite(x)?x:0}
  function cents(v){return Math.round(n(v)*100)}
  function round2(v){return Math.round(n(v)*100)/100}
  function truthy(v){return v===true||v==="true"||v==="t"||v===1||v==="1"}

  /* ---------- days in the store's time zone ---------- */
  const fmtCache=new Map();
  function dayOf(iso, tz){
    if(!iso) return "";
    const d=iso instanceof Date?iso:new Date(iso);
    if(Number.isNaN(d.getTime())) return "";
    const zone=tz||"America/Los_Angeles";
    let fmt=fmtCache.get(zone);
    if(!fmt){fmt=new Intl.DateTimeFormat("en-CA",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit"});fmtCache.set(zone,fmt)}
    return fmt.format(d);
  }
  function addDays(day, count){
    const [y,m,d]=String(day).split("-").map(Number);
    return new Date(Date.UTC(y,m-1,d+count)).toISOString().slice(0,10);
  }
  function daysBetween(a, b){
    const t=day=>{const [y,m,d]=String(day).split("-").map(Number);return Date.UTC(y,m-1,d)};
    return Math.round((t(b)-t(a))/86400000);
  }
  function eachDay(start, end){
    const out=[];
    for(let day=start; day<=end && out.length<4000; day=addDays(day,1)) out.push(day);
    return out;
  }

  /* ---------- what kind of line or order is this ---------- */
  function isVipTitle(title){return /\bvip\b|vip_|membership/i.test(String(title==null?"":title))}
  function isZeroCostTitle(title){
    return /shipping protection|mystery gift|free gift|free shipping|care guide|\bguide\b.*\bfree\b|\bfree\b.*\bguide\b|\btip\b|\bdonation\b/i.test(String(title||""));
  }
  function isTestTitle(title){return /\bmid test\b|\btest product\b|\bpixel test\b|internal only|^\s*test\s*$/i.test(String(title||""))}
  function isVoided(order){return String(order&&order.financial_status||"").toUpperCase()==="VOIDED"}
  function isTestOrder(order, items){
    if(!order) return false;
    if(truthy(order.is_test)) return true;
    const real=(items||[]).filter(li=>String(li.product_title||"").trim());
    return real.length>0 && real.every(li=>isTestTitle(li.product_title));
  }
  function orderKind(order, items){
    const list=items||[];
    const paying=list.filter(li=>!isZeroCostTitle(li.product_title));
    if(paying.length && paying.every(li=>isVipTitle(li.product_title))) return "vip";
    if(!list.length && isVipTitle(order&&order.order_name)) return "vip";
    return "product";
  }

  /* ---------- product cost: saved tiers only; guesses are kept apart below ---------- */
  function packMultiplier(item){
    const text=String(item&&item.variant_title||"");
    const m=text.match(/(?:^|[^\d])(\d{1,2})\s*-?\s*(?:pack|pk|pcs|pieces|clippers?|units?|count|ct)\b/i)
      ||text.match(/\bbuy\s*(\d{1,2})\b/i)
      ||text.match(/\bpack of\s*(\d{1,2})\b/i);
    const k=m?Number(m[1]):1;
    return k>=1&&k<=24?k:1;
  }
  function unitsOf(item){return Math.max(0,Math.round(n(item&&item.quantity)))*packMultiplier(item)}
  /* costTable: {"Product title": {1: 8.00, 2: 11.50, 3: 17.50}} */
  function tierCost(costTable, title, units){
    const tiers=costTable&&costTable[title];
    if(!tiers || units<1) return null;
    const hit=tiers[units]!=null?tiers[units]:tiers[String(units)];
    return hit==null?null:n(hit);
  }
  function orderCost(order, items, costTable){
    const groups=new Map();
    for(const li of items||[]){
      const title=String(li.product_title||"").trim();
      if(!title || isZeroCostTitle(title) || isVipTitle(title) || isTestTitle(title)) continue;
      const g=groups.get(title)||{title, units:0, booked:0, lines:0, bookedLines:0};
      g.units+=unitsOf(li); g.lines++;
      if(n(li.cogs)>0.004){g.booked+=n(li.cogs); g.bookedLines++}
      groups.set(title,g);
    }
    const charged=n(order&&order.net_revenue)+n(order&&order.refunds);
    const fullyRefunded=charged>0 && n(order&&order.refunds)>=charged-0.009;
    let cost=0; const missing=[]; const parts=[];
    for(const g of groups.values()){
      if(g.units<1) continue;
      if(g.bookedLines===g.lines && g.booked>0){cost+=g.booked; parts.push({title:g.title, units:g.units, cost:round2(g.booked), source:"supplier"}); continue}
      if(fullyRefunded){parts.push({title:g.title, units:g.units, cost:0, source:"refunded"}); continue}
      const tier=tierCost(costTable, g.title, g.units);
      if(tier==null){missing.push(g.title); parts.push({title:g.title, units:g.units, cost:null, source:"missing"}); continue}
      cost+=tier; parts.push({title:g.title, units:g.units, cost:round2(tier), source:"saved"});
    }
    if(!groups.size && n(order&&order.cogs)>0.004) cost=n(order.cogs);
    return {cost:round2(cost), missing, parts};
  }

  /* A likely cost when none is saved, used only for the estimated profit and always labeled a guess.
     1. The product has a cost for another number of units: scale it per unit from the closest smaller one.
     2. No cost at all: use what products usually cost you as a share of the sale (costShare). */
  function guessUnits(costTable, title, units){
    const tiers=Object.entries(costTable&&costTable[title]||{}).map(([u,c])=>[Number(u),n(c)]).filter(([u,c])=>u>0&&c>0).sort((a,b)=>a[0]-b[0]);
    if(!tiers.length || units<1) return null;
    const near=tiers.filter(([u])=>u<=units).pop()||tiers[0];
    return round2(near[1]/near[0]*units);
  }
  function costShare(rows){
    let cost=0, sales=0;
    for(const r of rows||[]) if(r.kind==="product" && !r.costMissing.length && r.cost>0 && r.charged>0 && r.refund<r.charged-0.009){cost+=r.cost; sales+=r.charged}
    return sales>0?cost/sales:null;
  }
  function guessRow(row, costTable, share){
    let guess=0, unknown=0;
    for(const p of row.costParts){
      if(p.source!=="missing") continue;
      const g=guessUnits(costTable, p.title, p.units);
      if(g==null) unknown++; else guess+=g;
    }
    if(unknown && share!=null) guess+=Math.max(0, row.charged*share-row.cost-guess);
    return round2(guess);
  }

  /* ---------- fees ---------- */
  function feeFor(order, charged){
    const real=order && order.payment_fee_estimated===false && n(order.payment_fees)>0
      && /actual/i.test(String(order.payment_fee_source||""));
    if(real) return {fee:round2(order.payment_fees), guess:false};
    if(charged<=0.004) return {fee:0, guess:false};
    return {fee:round2(charged*FEE_GUESS.rate+FEE_GUESS.flat), guess:true};
  }

  /* ---------- Reign payments ---------- */
  function txPaidType(t){return ["direct_sale","direct_sale_no_vault","capture"].includes(String(t.type))}
  function txPaid(t){return String(t.outcome)==="succeeded" && txPaidType(t) && n(t.amount_cents)>0}
  function txIsSub(t){const s=String(t.subscription_type||"");return s==="initial"||s==="rebill"||n(t.billing_cycle)>=1}
  function txBack(t){return String(t.outcome)==="succeeded" && (t.type==="refund"||t.type==="void") && n(t.amount_cents)>0}
  function time(v){const t=new Date(v).getTime();return Number.isFinite(t)?t:0}

  /* Pair each Shopify order with the Reign payment that paid for it (same amount, placed within a few minutes).
     Each payment is used once. What is left over on either side is a red flag for the trust check. */
  function matchPayments(orders, reignTx, windowMs){
    const win=windowMs||10*60000;
    const pool=(reignTx||[]).filter(txPaid).map(t=>({t, at:time(t.created_at), used:false}));
    const byCents=new Map();
    for(const p of pool){const k=n(p.t.amount_cents);(byCents.get(k)||byCents.set(k,[]).get(k)).push(p)}
    const links=new Map();
    const sorted=(orders||[]).slice().sort((a,b)=>time(a.created_at)-time(b.created_at));
    for(const o of sorted){
      const amount=cents(n(o.net_revenue)+n(o.refunds)+n(o.taxes));
      if(amount<=0) continue;
      const at=time(o.created_at); let best=null;
      for(const p of byCents.get(amount)||[]){
        if(p.used) continue;
        const gap=Math.abs(p.at-at);
        if(gap<=win && (!best || gap<best.gap)) best={p, gap};
      }
      if(best){best.p.used=true; links.set(o.id, best.p.t)}
    }
    return {links, unmatchedPayments:pool.filter(p=>!p.used).map(p=>p.t)};
  }
  /* Give each refunded order the day its money went back. */
  function matchRefunds(orders, reignTx){
    const pool=(reignTx||[]).filter(txBack).map(t=>({t, at:time(t.created_at), used:false})).sort((a,b)=>a.at-b.at);
    const out=new Map();
    const sorted=(orders||[]).filter(o=>n(o.refunds)>0.004).sort((a,b)=>time(a.created_at)-time(b.created_at));
    for(const o of sorted){
      const amount=cents(o.refunds), at=time(o.created_at);
      // A void only happens before the charge settles, so it must be within a day of the order. A refund can come any time later.
      const hit=pool.find(p=>!p.used && n(p.t.amount_cents)===amount && p.at>=at-120000 && (p.t.type!=="void" || p.at-at<=86400000));
      if(hit){hit.used=true; out.set(o.id,{at:hit.t.created_at, kind:hit.t.type})}
    }
    return out;
  }

  /* ---------- the ledger ---------- */
  function blankDay(day){
    return {day, orders:0, vipCharges:0, vipVoided:0, shopifyOrders:0, sales:0, productSales:0, vipSales:0, refunds:0, vipRefunds:0,
      shipping:0, cost:0, costGuess:0, fees:0, feesGuess:0, adSpend:0, adSales:0, adPurchases:0, bills:0, chargebackFees:0,
      costMissingOrders:0, costMissingTitles:[], refundDateUnknown:0, itemless:0};
  }
  /* input: {orders, items, reignTx, ads, expenses, costTable, tz}
     orders: rows of order_profitability (tests and voided are already left out there; we check again).
     items:  rows of order_items with order_id.
     ads:    rows of ad_daily (spend, purchases, purchase_value, day). */
  function buildLedger(input){
    const tz=input.tz||"America/Los_Angeles";
    const itemsByOrder=new Map();
    for(const li of input.items||[]){
      const id=li.order_id||(li.orders&&li.orders.id);
      if(!id) continue;
      (itemsByOrder.get(id)||itemsByOrder.set(id,[]).get(id)).push(li);
    }
    const seen=new Set(); const clean=[], tests=[];
    let skippedTest=0, skippedVoided=0, duplicates=0;
    for(const o of input.orders||[]){
      const key=o.shopify_order_id||o.id||o.order_name;
      if(seen.has(key)){duplicates++; continue}
      seen.add(key);
      const items=itemsByOrder.get(o.id)||[];
      if(isVoided(o)){skippedVoided++; continue}
      if(isTestOrder(o, items)){skippedTest++; tests.push(o); continue}
      clean.push(o);
    }
    const refundDays=matchRefunds(clean, input.reignTx);
    const pay=matchPayments(clean, input.reignTx);
    const days=new Map();
    const get=day=>days.get(day)||days.set(day,blankDay(day)).get(day);
    const rows=[];
    for(const o of clean){
      const items=itemsByOrder.get(o.id)||[];
      const kind=orderKind(o, items);
      const day=dayOf(o.created_at, tz);
      const charged=round2(n(o.net_revenue)+n(o.refunds));
      const refund=round2(o.refunds);
      const back=refundDays.get(o.id);
      const voidedPayment=!!back && back.kind==="void" && refund>=charged-0.009;
      const fee=voidedPayment?{fee:0, guess:false}:feeFor(o, charged+n(o.taxes));
      const cost=kind==="vip"||voidedPayment?{cost:0, missing:[], parts:[]}:orderCost(o, items, input.costTable||{});
      const paidBy=pay.links.get(o.id)||null;
      const row={id:o.id, name:o.order_name, day, kind, upsell:!!(paidBy&&truthy(paidBy.is_upsell)), charged, refund,
        refundDay:refund>0?(back?dayOf(back.at, tz):day):"", refundDateKnown:refund>0?!!back:true,
        fee:fee.fee, feeGuess:fee.guess, cost:cost.cost, costMissing:cost.missing, costParts:cost.parts,
        hasItems:items.length>0, matchedPayment:!!paidBy,
        titles:items.filter(li=>!isZeroCostTitle(li.product_title)&&!isVipTitle(li.product_title)).map(li=>li.product_title)};
      rows.push(row);
      const d=get(day);
      d.shopifyOrders++;
      if(kind==="vip"){if(voidedPayment) d.vipVoided++; else d.vipCharges++; d.vipSales+=charged} else {d.orders++; d.productSales+=charged}
      d.sales+=charged; d.shipping+=n(o.shipping_revenue);
      d.fees+=row.fee; if(row.feeGuess) d.feesGuess+=row.fee;
      d.cost+=row.cost;
      if(row.costMissing.length){d.costMissingOrders++; for(const t of row.costMissing) if(!d.costMissingTitles.includes(t)) d.costMissingTitles.push(t)}
      if(!row.hasItems && kind!=="vip") d.itemless++;
      if(refund>0){
        const rd=get(row.refundDay);
        rd.refunds+=refund; if(kind==="vip") rd.vipRefunds+=refund;
        if(!row.refundDateKnown) rd.refundDateUnknown++;
      }
    }
    const share=costShare(rows);
    for(const row of rows){
      row.costGuess=row.costMissing.length?guessRow(row, input.costTable||{}, share):0;
      if(row.costGuess) get(row.day).costGuess+=row.costGuess;
    }
    for(const a of input.ads||[]){
      const day=String(a.day||"").slice(0,10); if(!day) continue;
      const d=get(day);
      d.adSpend+=n(a.spend); d.adSales+=n(a.purchase_value); d.adPurchases+=n(a.purchases);
    }
    for(const e of input.expenses||[]){
      const day=String(e.day||"").slice(0,10); if(!day) continue;
      const d=get(day);
      d.bills+=n(e.amount);
      if(String(e.category||"")==="dispute_alert") d.chargebackFees+=n(e.amount);
    }
    return {tz, days, rows, costShare:share, skippedTest, skippedVoided, duplicates, /* A payment for a test order is explained, so it is not a red flag. */
      unmatchedPayments:matchPayments(tests, pay.unmatchedPayments).unmatchedPayments};
  }

  function totals(ledger, start, end){
    const t=blankDay(start===end?start:start+"/"+end);
    for(const day of eachDay(start,end)){
      const d=ledger.days.get(day); if(!d) continue;
      for(const k of Object.keys(t)){
        if(k==="day"||k==="costMissingTitles") continue;
        t[k]+=d[k];
      }
      for(const title of d.costMissingTitles) if(!t.costMissingTitles.includes(title)) t.costMissingTitles.push(title);
    }
    for(const k of Object.keys(t)) if(typeof t[k]==="number") t[k]=round2(t[k]);
    t.netSales=round2(t.sales-t.refunds);
    t.frontSales=round2(t.productSales-(t.refunds-t.vipRefunds));
    t.vipPaid=round2(t.vipSales-t.vipRefunds);
    t.costMissing=t.costMissingOrders>0;
    t.profitBeforeMissing=round2(t.netSales-t.cost-t.fees-t.adSpend-t.bills);
    t.profit=t.costMissing?null:t.profitBeforeMissing;
    t.profitEstimate=round2(t.profitBeforeMissing-t.costGuess); /* same as profit when no cost is missing */
    t.roas=t.adSpend>0?t.frontSales/t.adSpend:null;
    t.roasWithVip=t.adSpend>0?t.netSales/t.adSpend:null;
    t.cpa=t.orders>0&&t.adSpend>0?t.adSpend/t.orders:null;
    t.feesAreGuess=t.feesGuess>0.004;
    return t;
  }

  /* The older pages read one row per day in the old shape. Feed them the corrected numbers so every page agrees. */
  function legacyDailyRows(ledger, start, end, storeId){
    const out=[];
    for(const day of [...ledger.days.keys()].sort()){
      if(day<start || day>end) continue;
      const d=ledger.days.get(day);
      const net=round2(d.sales-d.refunds);
      const cogs=round2(d.cost+d.costGuess), preAd=round2(net-cogs-d.fees);
      out.push({store_id:storeId||null, day, orders:d.orders, shopify_orders:d.shopifyOrders, vip_charges:d.vipCharges,
        gross_sales:round2(d.sales-d.shipping), discounts:0, refunds:round2(d.refunds), shipping_revenue:round2(d.shipping), taxes:0,
        net_revenue:net, cogs, cost_guess:round2(d.costGuess), fulfillment_cost:0, payment_fees:round2(d.fees), variable_costs:0,
        ad_spend:round2(d.adSpend), platform_purchase_value:round2(d.adSales), expenses:round2(d.bills),
        pre_ad_contribution:preAd, contribution_profit:round2(preAd-d.adSpend-d.bills),
        cost_missing_orders:d.costMissingOrders, fees_guess:round2(d.feesGuess)});
    }
    return out;
  }

  /* ---------- VIP ---------- */
  /* Real VIP money from Reign: captured charges, less the ones voided or refunded. Counted by its own day. */
  function vipMoney(reignTx, tz, start, end){
    let paid=0, back=0, charges=0, failed=0;
    const prices=new Map();
    for(const t of reignTx||[]){
      if(!txIsSub(t)) continue;
      const day=dayOf(t.created_at, tz);
      if(start && day<start) continue;
      if(end && day>end) continue;
      if(txPaid(t)){paid+=n(t.amount_cents); charges++; prices.set(n(t.amount_cents),(prices.get(n(t.amount_cents))||0)+1)}
      else if(txBack(t)) back+=n(t.amount_cents);
      else if(String(t.outcome)==="failed" && (t.type==="pre_auth"||txPaidType(t))) failed++;
    }
    return {paid:paid/100, back:back/100, net:(paid-back)/100, charges, failedAttempts:failed,
      prices:[...prices.entries()].sort((a,b)=>b[1]-a[1]).map(([c,count])=>({price:c/100,count}))};
  }
  function subProduct(sub, knownTitles){
    const blob=String(Array.isArray(sub.product_names)?sub.product_names.join(", "):sub.product_names||"");
    const parts=blob.split(/,\s+(?=[^\s])/).map(x=>x.trim()).filter(x=>x && !isZeroCostTitle(x) && !isVipTitle(x));
    if(knownTitles && knownTitles.length){
      const hit=knownTitles.filter(t=>blob.toLowerCase().includes(String(t).toLowerCase())).sort((a,b)=>b.length-a.length)[0];
      if(hit) return hit;
    }
    return parts[0]||"";
  }
  /* One row per product: how its VIP trials are doing. Money is real money only. */
  function vipByProduct(subs, reignTx, now, knownTitles){
    const at=now instanceof Date?now.getTime():time(now)||Date.now();
    const txByCustomer=new Map();
    for(const t of reignTx||[]){
      if(!txIsSub(t) || !t.customer_id) continue;
      (txByCustomer.get(String(t.customer_id))||txByCustomer.set(String(t.customer_id),[]).get(String(t.customer_id))).push(t);
    }
    const map=new Map();
    for(const s of subs||[]){
      const title=subProduct(s, knownTitles);
      if(!title || isTestTitle(title)) continue;
      const r=map.get(title)||{product:title, trials:0, running:0, ended:0, paid:0, failed:0, salvage:0, cancels:0, refunds:0, money:0};
      const status=String(s.status||"").toLowerCase();
      const tx=txByCustomer.get(String(s.customer_id||""))||[];
      const paid=tx.filter(txPaid).reduce((sum,t)=>sum+n(t.amount_cents),0);
      const back=tx.filter(txBack).reduce((sum,t)=>sum+n(t.amount_cents),0);
      const failed=tx.some(t=>String(t.outcome)==="failed");
      const next=time(s.next_billing_at);
      const stillTrial=status==="active" && n(s.billing_cycle)<1 && paid===0 && next>at;
      r.trials++;
      if(stillTrial) r.running++; else r.ended++;
      if(paid-back>0) r.paid++;
      else if(!stillTrial && (failed||status==="salvage")) r.failed++;
      if(status==="salvage") r.salvage++;
      if(status==="canceled"||status==="cancelled") r.cancels++;
      if(tx.some(t=>txBack(t)&&t.type==="refund")) r.refunds++;
      r.money+=(paid-back)/100;
      map.set(title,r);
    }
    return [...map.values()].map(r=>{
      r.money=round2(r.money);
      r.payRate=r.ended>0?r.paid/r.ended:null;
      r.moneyPerBuyer=r.trials>0?round2(r.money/r.trials):null;
      return r;
    }).sort((a,b)=>b.trials-a.trials||a.product.localeCompare(b.product));
  }
  /* A guess, always shown apart from real money: trials still running x how often ended trials paid x the price. */
  function expectedVip(running, payRate, price){
    if(!(running>0) || payRate==null) return {amount:0, guess:true, known:false};
    return {amount:round2(running*payRate*(price||VIP.price)*(1-FEE_GUESS.rate)), guess:true, known:true};
  }

  /* ---------- campaigns ---------- */
  function linkClicks(a){
    const acts=a&&a.raw&&a.raw.actions;
    if(Array.isArray(acts)){const hit=acts.find(x=>x.action_type==="link_click"); if(hit) return n(hit.value)}
    return n(a&&a.clicks);
  }
  function groupAds(ads, keyFn){
    const map=new Map();
    for(const a of ads||[]){
      const key=keyFn(a); if(!key) continue;
      const g=map.get(key)||{key, name:"", campaign_id:a.campaign_id||"", campaign_name:a.campaign_name||"", ad_id:"", spend:0, sales:0, purchases:0, impressions:0, clicks:0, first:"", last:"", days:new Set()};
      g.spend+=n(a.spend); g.sales+=n(a.purchase_value); g.purchases+=n(a.purchases);
      g.impressions+=n(a.impressions); g.clicks+=linkClicks(a);
      const day=String(a.day||"").slice(0,10);
      if(day){if(n(a.spend)>0.004) g.days.add(day); if(!g.first||day<g.first) g.first=day; if(!g.last||day>g.last) g.last=day}
      map.set(key,g);
    }
    return [...map.values()].map(g=>{
      g.daysWithSpend=g.days.size; delete g.days;
      g.spend=round2(g.spend); g.sales=round2(g.sales);
      g.cpa=g.purchases>0?g.spend/g.purchases:null;
      g.roas=g.spend>0?g.sales/g.spend:null;
      g.ctr=g.impressions>0?g.clicks/g.impressions:null;
      return g;
    });
  }
  /* One label per campaign, from its whole life so far. The app only suggests. It never changes an ad.
     c: {spend, purchases, ageDays, profit, profitWithVip, cpa, breakevenCpa, costMissing, usesGuess} */
  function campaignLabel(c){
    const spend=n(c.spend), purchases=n(c.purchases), age=n(c.ageDays);
    if(purchases<=0 && spend>=RULES.stopLossSpend) return {label:"Turn off", tone:"bad", reason:"$"+Math.round(spend)+" spent with no sale."};
    if(purchases<=0) return {label:"Watch", tone:"warn", reason:"No sale yet. Turn off at $"+RULES.stopLossSpend+" spent."};
    if(c.costMissing || c.profitWithVip==null) return {label:"Watch", tone:"warn", reason:"Cost missing, so profit can't be judged."};
    const withVip=n(c.profitWithVip), guess=c.usesGuess&&c.costGuess?" (expected VIP and product cost are guesses)":c.usesGuess?" (uses expected VIP, a guess)":c.costGuess?" (product cost is a guess)":"";
    const dayWord=age===1?"day":"days";
    if(age<RULES.decisionDays){
      if(withVip>=0) return {label:"Keep", tone:"good", reason:"Making money"+(n(c.profit)<0?" once VIP counts":"")+", "+age+" "+dayWord+" in"+guess+"."};
      const close=c.breakevenCpa>0 && c.cpa!=null ? c.cpa<=c.breakevenCpa*(1+RULES.closeToBreakeven) : withVip>=-RULES.closeToBreakeven*spend;
      const left=RULES.decisionDays-age;
      if(close) return {label:"Watch", tone:"warn", reason:"Close to breakeven. Decide in "+left+" day"+(left===1?"":"s")+guess+"."};
      return {label:"Watch", tone:"warn", reason:"Far from breakeven, down $"+Math.round(-withVip)+". Decide in "+left+" day"+(left===1?"":"s")+guess+"."};
    }
    if(withVip<0) return {label:"Turn off", tone:"bad", reason:"Over 7 days and losing $"+Math.round(-withVip)+" even with VIP"+guess+"."};
    return {label:"Keep", tone:"good", reason:(n(c.profit)>=0?"Making money on the first sale.":"Making money once VIP counts.")+guess};
  }

  /* The "What to do" cell on All ads. c is a campaignTable row (or null when it never spent). status is Facebook's.
     A campaign that is already off gets its final result, never "Turn off". */
  function adVerdict(c, status, today){
    const live=status==="ACTIVE" || ((!status||status==="UNKNOWN") && !!(c&&c.on));
    if(!c) return {label:live?"New":"Never ran", tone:"none", rank:4, when:live?"No spend yet":"", profit:null, guess:false, costMissing:false, reason:""};
    const missing=!!c.costMissing, profit=c.life.profitWithVip, guess=profit!=null&&(missing||c.life.expectedVip>0.004);
    const base={profit, guess, costMissing:missing, reason:c.reason};
    if(!live){
      const lost=profit!=null?profit<0:c.life.purchases<=0;
      const known=profit!=null||c.life.purchases<=0;
      return Object.assign(base,{label:!known?"Can't tell":lost?"Lost money":"Made money", tone:!known?"warn":lost?"bad":"good", rank:!known?6:lost?7:5, when:"Last spent", day:c.last, reason:""});
    }
    const decide=addDays(c.first,RULES.decisionDays-1), rank={"Turn off":1,"Watch":2,"Keep":3}[c.label];
    if(c.label==="Turn off") return Object.assign(base,{label:c.label, tone:c.tone, rank, when:"Now, day "+c.ageDays});
    if(today<decide) return Object.assign(base,{label:c.label, tone:c.tone, rank, when:"Day "+c.ageDays+", decide", day:decide});
    return Object.assign(base,{label:c.label, tone:c.tone, rank, when:"Day "+c.ageDays});
  }

  /* ---------- campaigns joined to real orders ---------- */
  /* Real money by product for a span of days: what each order kept before ads. */
  function productMargins(ledger, start, end){
    const map=new Map();
    for(const r of ledger.rows||[]){
      if(r.kind!=="product" || r.day<start || r.day>end) continue;
      const title=r.titles[0]||"(no product)";
      const g=map.get(title)||{product:title, orders:0, sales:0, refunds:0, cost:0, fees:0, margin:0, costMissing:false};
      g.orders++; g.sales+=r.charged; g.refunds+=r.refund; g.cost+=r.cost+n(r.costGuess); g.fees+=r.fee;
      if(r.costMissing.length) g.costMissing=true;
      map.set(title,g);
    }
    for(const g of map.values()){
      g.margin=round2(g.sales-g.refunds-g.cost-g.fees);
      g.perOrder=g.orders>0?round2(g.margin/g.orders):null;
      for(const k of ["sales","refunds","cost","fees"]) g[k]=round2(g[k]);
    }
    return map;
  }
  /* Real VIP money by product for a span of days (by the day the charge went through). */
  function vipPaidByProduct(subs, reignTx, tz, start, end, knownTitles){
    const productOfCustomer=new Map();
    for(const s of subs||[]){const t=subProduct(s, knownTitles); if(t && s.customer_id) productOfCustomer.set(String(s.customer_id), t)}
    const out=new Map();
    for(const t of reignTx||[]){
      if(!txIsSub(t)) continue;
      const product=productOfCustomer.get(String(t.customer_id||"")); if(!product) continue;
      const day=dayOf(t.created_at, tz);
      if((start && day<start) || (end && day>end)) continue;
      const delta=txPaid(t)?n(t.amount_cents):txBack(t)?-n(t.amount_cents):0;
      if(delta) out.set(product,(out.get(product)||0)+delta/100);
    }
    for(const [k,v] of out) out.set(k, round2(v));
    return out;
  }
  /* input: {ads, ledger, subs, reignTx, start, end, today, productOf(name), knownTitles}
     ads must cover each campaign's whole life, not just the dates on screen. */
  function campaignTable(input){
    const today=input.today, tz=input.ledger.tz;
    const keyOf=a=>String(a.campaign_id||a.campaign_name||"");
    const life=groupAds(input.ads, keyOf);
    const inRange=new Map(groupAds((input.ads||[]).filter(a=>{const d=String(a.day||"").slice(0,10);return d>=input.start&&d<=input.end}), keyOf).map(g=>[g.key,g]));
    const vipRows=new Map(vipByProduct(input.subs, input.reignTx, input.now||new Date(), input.knownTitles).map(r=>[r.product,r]));
    const allEnded=[...vipRows.values()].reduce((s,r)=>s+r.ended,0), allPaid=[...vipRows.values()].reduce((s,r)=>s+r.paid,0);
    const overallRate=allEnded>0?allPaid/allEnded:null;
    const prepared=life.map(c=>{
      const product=input.productOf?input.productOf(c.campaign_name)||"":"";
      return Object.assign(c,{product, ageDays:c.first?Math.max(1,daysBetween(c.first,today)+1):0, range:inRange.get(c.key)||null});
    });
    const share=(list, pick, c)=>{
      const sum=list.reduce((s,x)=>s+pick(x),0);
      if(sum>0) return pick(c)/sum;
      const spend=list.reduce((s,x)=>s+x.spend,0);
      return spend>0?c.spend/spend:1/list.length;
    };
    const out=[];
    for(const c of prepared){
      const siblings=prepared.filter(x=>x.product && x.product===c.product);
      const row={key:c.key, name:c.campaign_name, campaign_id:c.campaign_id, product:c.product, ageDays:c.ageDays, first:c.first, last:c.last,
        on:c.last>=addDays(today,-1), life:{spend:c.spend, sales:c.sales, purchases:c.purchases, cpa:c.cpa, roas:c.roas}};
      const r=c.range||{spend:0,sales:0,purchases:0,cpa:null,roas:null,impressions:0,clicks:0,ctr:null};
      Object.assign(row,{spend:r.spend, sales:r.sales, purchases:r.purchases, cpa:r.cpa, roas:r.roas, ctr:r.ctr});
      let lifeProfit=null, lifeVip=0, lifeExpected=0, usesGuess=false, costMissing=false, breakevenCpa=null;
      row.vipPaid=0; row.roasWithVip=row.roas; row.profit=null; row.expectedVip=0;
      if(c.product){
        const firstDay=siblings.reduce((m,x)=>x.first&&x.first<m?x.first:m, c.first||today);
        const lifeM=productMargins(input.ledger, firstDay, today).get(c.product);
        const lifeShare=share(siblings, x=>x.purchases, c);
        if(lifeM){
          costMissing=lifeM.costMissing; breakevenCpa=lifeM.perOrder;
          lifeProfit=round2(lifeM.margin*lifeShare-c.spend);
        }else if(c.purchases<=0) lifeProfit=round2(-c.spend);
        const v=vipRows.get(c.product);
        if(v){
          lifeVip=round2(v.money*lifeShare);
          const exp=expectedVip(v.running, v.payRate!=null?v.payRate:overallRate, VIP.price);
          lifeExpected=round2(exp.amount*lifeShare); usesGuess=lifeExpected>0.004;
        }
        const rangeSiblings=siblings.map(x=>x.range?Object.assign({},x.range,{spend:x.range.spend}):{spend:0,purchases:0});
        const rangeShare=share(rangeSiblings, x=>n(x.purchases), r);
        const rangeM=productMargins(input.ledger, input.start, input.end).get(c.product);
        if(rangeM) row.profit=round2(rangeM.margin*rangeShare-r.spend);
        else row.profit=round2(-r.spend);
        const vipRange=vipPaidByProduct(input.subs, input.reignTx, tz, input.start, input.end, input.knownTitles).get(c.product)||0;
        row.vipPaid=round2(vipRange*rangeShare);
        row.roasWithVip=r.spend>0?(r.sales+row.vipPaid)/r.spend:null;
        row.expectedVip=lifeExpected;
      }
      row.breakevenCpa=breakevenCpa; row.costMissing=costMissing;
      row.life.profit=lifeProfit; row.life.vipPaid=lifeVip; row.life.expectedVip=lifeExpected;
      row.life.profitWithVip=lifeProfit==null?null:round2(lifeProfit+lifeVip+lifeExpected);
      const verdict=campaignLabel({spend:c.spend, purchases:c.purchases, ageDays:c.ageDays, profit:lifeProfit,
        profitWithVip:c.product?row.life.profitWithVip:null, cpa:c.cpa, breakevenCpa, costMissing:!c.product&&c.purchases>0, costGuess:costMissing, usesGuess});
      if(!c.product && c.purchases>0) verdict.reason="No product matched to this campaign name, so profit can't be judged.";
      Object.assign(row, verdict);
      out.push(row);
    }
    return out.sort((a,b)=>(b.on-a.on)||b.spend-a.spend||b.life.spend-a.life.spend);
  }

  /* ---------- product numbers ---------- */
  /* offer: {price, shipping, extras} for one order of 1, 2 or 3 units. cost may be null (missing). */
  function orderEconomics(offer, cost, opts){
    const o=opts||{};
    const rate=o.feeRate!=null?n(o.feeRate):FEE_GUESS.rate, flat=o.feeFlat!=null?n(o.feeFlat):FEE_GUESS.flat;
    const revenue=round2(n(offer.price)+n(offer.shipping)+n(offer.extras));
    const fee=round2(revenue*rate+(revenue>0?flat:0));
    if(cost==null) return {revenue, fee, cost:null, profit:null, breakevenCpa:null, breakevenRoas:null, costMissing:true, at:{}};
    const profit=round2(revenue-fee-n(cost));
    const at={};
    for(const cpa of o.cpas||[10,15,20,25]) at[cpa]=round2(profit-cpa);
    return {revenue, fee, cost:round2(cost), profit, breakevenCpa:profit>0?profit:0,
      breakevenRoas:profit>0?round2(revenue/profit):null, costMissing:false, at};
  }
  /* What-if: nothing is saved. vipRate 0..1 is the share of buyers who end up paying VIP. */
  function whatIf(x){
    const base=orderEconomics({price:x.price, shipping:x.shipping, extras:x.extras}, x.cost==null||x.cost===""?null:n(x.cost), {feeRate:x.feeRate, feeFlat:x.feeFlat, cpas:[]});
    if(base.costMissing) return Object.assign(base,{profitAfterAds:null, vip:0, profitWithVip:null});
    const cpa=n(x.cpa);
    const vipPrice=x.vipPrice!=null?n(x.vipPrice):VIP.price;
    const rate=x.feeRate!=null?n(x.feeRate):FEE_GUESS.rate, flat=x.feeFlat!=null?n(x.feeFlat):FEE_GUESS.flat;
    const vip=round2(Math.max(0,n(x.vipRate))*(vipPrice-(vipPrice*rate+flat)));
    const profitAfterAds=round2(base.profit-cpa);
    return Object.assign(base,{cpa, profitAfterAds, vip, profitWithVip:round2(profitAfterAds+vip),
      roasNeeded:base.breakevenRoas, roasAtCpa:cpa>0?round2(base.revenue/cpa):null});
  }

  /* ---------- goal ---------- */
  function goalPace(profitSoFar, target, today, monthStart, monthEnd){
    const total=daysBetween(monthStart,monthEnd)+1;
    const started=today>=monthStart;
    const elapsed=!started?0:Math.min(total, daysBetween(monthStart,today)+1);
    const left=Math.max(0,total-elapsed);
    const remaining=round2(n(target)-n(profitSoFar));
    const daysToGo=started?left+1:total; // today still counts while it is running
    return {target:n(target), soFar:round2(profitSoFar), remaining, totalDays:total, daysElapsed:elapsed, daysLeft:left,
      needPerDay:remaining<=0?0:round2(remaining/Math.max(1,daysToGo)),
      evenPace:round2(n(target)/total), onPace:elapsed>0?n(profitSoFar)>=n(target)/total*elapsed:null, started};
  }

  /* ---------- trust check for one day ---------- */
  /* facts: {day, today, shopifyLastSync, shopifyLastOk, adsLastUpdate, reignLastSync, now, source:{shopifySales, shopifyOrders, facebookSpend}} */
  function trustCheck(dayRow, ledger, facts){
    const f=facts||{}, now=time(f.now)||Date.now(), issues=[], notes=[];
    const d=dayRow||blankDay(f.day);
    const rows=(ledger&&ledger.rows||[]).filter(r=>r.day===d.day);
    const dayEnd=time(addDays(d.day,1)+"T08:00:00Z"); // store midnight is never later than this for US zones
    const isToday=f.today && d.day===f.today;
    const hoursOld=v=>v?(now-time(v))/3600000:null;
    const shopAge=hoursOld(f.shopifyLastOk||f.shopifyLastSync), adsAge=hoursOld(f.adsLastUpdate);
    if(d.itemless>0) issues.push(d.itemless+" order"+(d.itemless===1?"":"s")+" came in without products");
    if(d.costMissingOrders>0) issues.push(d.costMissingOrders+" order"+(d.costMissingOrders===1?" has":"s have")+" no product cost");
    if(d.refundDateUnknown>0) issues.push(d.refundDateUnknown+" refund"+(d.refundDateUnknown===1?"":"s")+" with no known refund day");
    const unpaid=rows.filter(r=>!r.matchedPayment && r.charged>0).length;
    if(f.haveReign && unpaid>0) issues.push(unpaid+" order"+(unpaid===1?"":"s")+" with no matching Reign payment");
    const extra=(ledger&&ledger.unmatchedPayments||[]).filter(t=>dayOf(t.created_at, ledger.tz)===d.day).length;
    if(f.haveReign && extra>0) issues.push(extra+" Reign payment"+(extra===1?"":"s")+" with no Shopify order");
    if(f.allNumbers && rows.length){
      const nums=rows.map(r=>Number(String(r.name||"").replace(/\D/g,""))).filter(x=>x>0);
      const lo=Math.min(...nums), hi=Math.max(...nums), gone=[];
      for(let x=lo+1; x<hi && gone.length<20; x++) if(!f.allNumbers.has(x)) gone.push("#"+x);
      if(gone.length) issues.push("Order"+(gone.length===1?" ":"s ")+gone.slice(0,5).join(", ")+(gone.length>5?" and more":"")+" missing from the app");
    }
    if(isToday){
      if(shopAge!=null && shopAge>1) issues.push("Shopify last finished updating "+Math.round(shopAge)+"h ago");
      if(adsAge!=null && adsAge>1.5) issues.push("Facebook last updated "+Math.round(adsAge*10)/10+"h ago");
    }else{
      if(f.shopifyLastOk && time(f.shopifyLastOk)<dayEnd) issues.push("Shopify has not finished an update since this day ended");
      if(f.adsLastUpdate && time(f.adsLastUpdate)<dayEnd) issues.push("Facebook was last updated before this day ended");
    }
    let shopifyDiff=null, facebookDiff=null;
    if(f.source){
      if(f.source.shopifySales!=null){
        shopifyDiff=round2(round2(d.sales-d.refunds)-n(f.source.shopifySales));
        if(Math.abs(shopifyDiff)>0.5) issues.push("Sales are "+(shopifyDiff>0?"$"+Math.abs(shopifyDiff).toFixed(2)+" over":"$"+Math.abs(shopifyDiff).toFixed(2)+" under")+" Shopify");
      }
      if(f.source.facebookSpend!=null){
        facebookDiff=round2(d.adSpend-n(f.source.facebookSpend));
        if(Math.abs(facebookDiff)>0.5) issues.push("Ad spend is "+(facebookDiff>0?"$"+Math.abs(facebookDiff).toFixed(2)+" over":"$"+Math.abs(facebookDiff).toFixed(2)+" under")+" Facebook");
      }
    }else notes.push("Exact gap to Shopify and Facebook needs the live check (not turned on yet).");
    return {day:d.day, ok:issues.length===0, issues, notes, shopifyDiff, facebookDiff, exact:!!f.source};
  }

  /* ---------- bills page ---------- */
  /* One-time bills of $100 or more are "big". Everything smaller goes in the small-charges list. Both still count in profit. */
  const BIG_BILL=100;
  function splitBills(once, limit){
    const line=limit==null?BIG_BILL:n(limit), big=[], small=[];
    for(const x of once||[]) (n(x.amount)>=line?big:small).push(x);
    const newest=(a,b)=>String(b.day).localeCompare(String(a.day))||n(b.amount)-n(a.amount);
    const sum=list=>round2(list.reduce((t,x)=>t+n(x.amount),0));
    return {big:big.sort(newest), small:small.sort(newest), bigTotal:sum(big), smallTotal:sum(small)};
  }
  function billsCsv(list, nameOf){
    // A leading = + - @ would be run as a formula by a spreadsheet, so it is made plain text.
    const cell=v=>{let t=String(v==null?"":v); if(/^[=+\-@\t\r]/.test(t)) t="'"+t; return /[",\r\n]/.test(t)?'"'+t.replace(/"/g,'""')+'"':t};
    const rows=(list||[]).map(x=>[cell(x.day),cell(x.label),cell(nameOf?nameOf(x.category):x.category),n(x.amount).toFixed(2)].join(","));
    return ["Date,Name,Type,Amount",...rows].join("\r\n");
  }

  /* Compare saved costs with a list you trust. Nothing is changed. */
  function compareCosts(saved, reference, tolerance){
    const tol=tolerance==null?0.05:tolerance, out=[];
    for(const title of Object.keys(reference||{})){
      for(const units of Object.keys(reference[title])){
        const want=n(reference[title][units]);
        const have=tierCost(saved, title, Number(units));
        if(have==null) out.push({title, units:Number(units), want, have:null, status:"missing"});
        else if(Math.abs(have-want)>tol) out.push({title, units:Number(units), want, have, status:"wrong", diff:round2(have-want)});
      }
    }
    return out;
  }

  return {FEE_GUESS, VIP, RULES, n, round2, dayOf, addDays, daysBetween, eachDay,
    isVipTitle, isZeroCostTitle, isTestTitle, isTestOrder, isVoided, orderKind,
    packMultiplier, unitsOf, tierCost, orderCost, feeFor, BIG_BILL, splitBills, billsCsv,
    txPaid, txIsSub, txBack, matchPayments, matchRefunds,
    buildLedger, totals, legacyDailyRows, guessUnits, costShare, vipMoney, subProduct, vipByProduct, expectedVip,
    linkClicks, groupAds, campaignLabel, adVerdict, productMargins, vipPaidByProduct, campaignTable, orderEconomics, whatIf, goalPace, trustCheck, compareCosts};
});
