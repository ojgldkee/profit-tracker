/* Read-only planning and recovery: accounting, supplier exposures and cash scenarios remain distinct. */
(function(){
  const date=iso=>iso?new Intl.DateTimeFormat("en-CA",{timeZone:storeZone(),year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(iso)):"";
  const sumBy=(xs,f)=>xs.reduce((s,x)=>s+f(x),0);
  const amt=t=>Math.abs(n(t.amount_cents))/100;
  const num=v=>Number.isFinite(Number(v))?Number(v):0;
  const get=(id)=>$(id);
  const empty=(c,msg)=>'<tr><td colspan="'+c+'" class="empty">'+esc(msg)+'</td></tr>';
  const row=xs=>'<tr>'+xs.map(x=>'<td>'+esc(x)+'</td>').join("")+'</tr>';
  const tile=(label,value,sub)=>'<div class="metric"><span>'+esc(label)+'</span><b>'+esc(value)+'</b><small>'+esc(sub)+'</small></div>';
  const eligible=o=>!o.is_test&&["PAID","PARTIALLY_REFUNDED","REFUNDED","CHARGEBACK","DISPUTED"].includes(String(o.financial_status||"").toUpperCase());
  const margin=o=>n(o.net_revenue)-n(o.cogs)-n(o.payment_fees)-n(o.fulfillment_cost)-n(o.variable_costs);
  const norm=v=>String(v||"").trim().toLowerCase();
  const link=p=>norm(p.order_name)+"|"+norm(p.product_title);
  const prior=loadData;
  async function pages(table,columns,key,storeId){
    const r=await readAllRows(sb.from(table).select(columns).eq("store_id",storeId).order(key,{ascending:true}));
    requireRead(r,table);
    return {rows:r.data,error:null};
  }
  loadData=async function(){
    await prior();
    const id=state.store?.id;if(!id)return;
    const [orders,suppliers,bills,subs,alerts,disputelySync]=await Promise.all([
      pages("analytics_orders","id,order_name,created_at,currency,customer_id,is_new_customer,is_test,financial_status,net_revenue,cogs,payment_fees,fulfillment_cost,variable_costs","id",id),
      pages("supplier_purchases","id,order_name,product_title,units,amount,status,purchased_on","id",id),
      pages("expenses","id,day,label,category,amount,notes","id",id),
      pages("reign_subscriptions","id,reign_id,status,price_cents,currency,next_billing_at","id",id),
      pages("dispute_alerts","id,order_id,expense_id,network,customer_name,refund_date,refund_amount,fee_amount,status,external_alert_id,alert_date,alert_amount,alert_currency,provider_status,duplicate_of,match_evidence,last_seen_at","id",id),
      pages("disputely_sync_state","store_id,last_attempt_at,last_success_at,last_error,alerts_count","store_id",id)
    ]);
    if(state.store?.id!==id)return;
    state.planning={orders:orders.rows,suppliers:suppliers.rows,bills:bills.rows,subs:subs.rows,alerts:alerts.rows,disputelySync:disputelySync.rows[0]||null,errors:[orders.error,suppliers.error,bills.error,subs.error,alerts.error,disputelySync.error].filter(Boolean)};
  };
  function planSupplier(orders,suppliers){
    const active=new Map(orders.filter(o=>eligible(o)&&n(o.net_revenue)>0).map(o=>[norm(o.order_name),o]));
    const byKey=new Map();const linked=new Set();
    for(const p of suppliers){
      if(!p.order_name)continue;
      linked.add(norm(p.order_name));
      const k=link(p),g=byKey.get(k)||{order:p.order_name,product:p.product_title,est:0,paid:0,refunded:0};
      if(p.status==="estimate")g.est+=n(p.amount);
      if(p.status==="paid")g.paid+=n(p.amount);
      if(p.status==="refunded")g.refunded+=n(p.amount);
      byKey.set(k,g);
    }
    const outstanding=[...byKey.values()].filter(g=>active.has(norm(g.order))&&g.est>g.paid).map(g=>({...g,due:Math.max(0,g.est-g.paid)}));
    const unlinked=[...active.values()].filter(o=>!linked.has(norm(o.order_name)));
    const unmatchedEst=[...byKey.values()].filter(g=>g.est>g.paid&&!active.has(norm(g.order)));
    return {outstanding,unlinked,unmatchedEst,total:sumBy(outstanding,g=>g.due),unlinkedCogs:sumBy(unlinked,o=>Math.max(0,n(o.cogs)))};
  }
  function buildCohorts(orders,days,start,end,linked){
    const eligibleOrders=orders.filter(o=>eligible(o)&&date(o.created_at)<=end).sort((a,b)=>String(a.created_at).localeCompare(String(b.created_at)));
    const first=new Map(),groups=new Map();
    for(const o of eligibleOrders){if(o.customer_id&&!first.has(o.customer_id)&&o.is_new_customer===true)first.set(o.customer_id,o)}
    for(const [id,o] of first){
      const d=date(o.created_at);if(d<start||d>end)continue;
      const g=groups.get(d)||{day:d,count:0,first:0,later:0,missing:0};
      g.count++;g.first+=margin(o);
      if(n(o.net_revenue)>0&&n(o.cogs)<=0&&!linked.has(norm(o.order_name)))g.missing++;
      groups.set(d,g);
    }
    for(const o of eligibleOrders){
      const f=first.get(o.customer_id);if(!f||o.id===f.id||o.created_at<f.created_at)continue;
      const g=groups.get(date(f.created_at));if(g)g.later+=margin(o);
    }
    return [...groups.values()].map(g=>({...g,ads:n(days.get(g.day)?.ad_spend)})).sort((a,b)=>b.day.localeCompare(a.day));
  }
  function rate(v, fallback){return v==null||v===""?fallback:Math.max(0,num(v))}
  function renderPlanning(){
    if(!get("planning-status")||!state.planning||!state.store)return;
    const {orders,suppliers,bills,subs,errors}=state.planning;
    const c=String(state.store.currency||"USD").toUpperCase(),m=v=>money(v,c);
    const today=storeToday(),start=isoStart(state.range),end=rangeEnd();
    const dayRows=(state.daily||[]).filter(d=>d.day>=start&&d.day<=end);
    const days=new Map(dayRows.map(d=>[d.day,d]));
    const tx=(state.reignTx||[]).filter(t=>String(t.currency||"USD").toUpperCase()===c);
    const hist=new Map();
    const bucket=d=>{if(!hist.has(d))hist.set(d,{initial:0,initialN:0,renew:0,renewN:0,bad:0,paid:0});return hist.get(d)};
    const isRenew=t=>t.subscription_type==="rebill"||n(t.billing_cycle)>0;
    for(const t of tx){
      const d=date(t.created_at);if(d<start||d>end)continue;
      const g=bucket(d);
      if(reignPaid(t)&&isRenew(t)){g.renew+=amt(t);g.renewN++}
      else if(reignPaid(t)&&t.subscription_type==="initial"){g.initial+=amt(t);g.initialN++}
      else if(t.outcome==="failed"&&reignSubscriptionAttempt(t))g.bad++;
    }
    for(const p of suppliers){if(p.status==="paid"&&p.purchased_on>=start&&p.purchased_on<=end)bucket(p.purchased_on).paid+=n(p.amount)}
    const keys=[...new Set([...days.keys(),...hist.keys()])].sort().reverse();
    const complete=errors.length===0&&!state.reignTxIncomplete;
    get("planning-status").textContent=(complete?"Read-only planning data loaded. ":"Incomplete data: "+[...errors,...(state.reignTxIncomplete?["Reign ledger incomplete"]:[])].join("; ")+". ")+ "Dates use "+storeZone()+". Shopify remains the accounting source; forecasts and supplier obligations are estimates. Long ranges may be limited by the existing daily ledger.";
    const totals=summary(dayRows);
    get("planning-history-summary").innerHTML=[tile("Recorded net profit",m(totals.profit),"Shopify ledger · includes recorded expenses"),tile("First sub charges",m(sumBy([...hist.values()],x=>x.initial)),sumBy([...hist.values()],x=>x.initialN)+" captures"),tile("True renewals",m(sumBy([...hist.values()],x=>x.renew)),sumBy([...hist.values()],x=>x.renewN)+" captures"),tile("Supplier paid",m(sumBy([...hist.values()],x=>x.paid)),"Cash on recorded purchase date")].join("");
    get("planning-history").innerHTML=keys.map(d=>{
      const x=days.get(d),g=bucket(d),cost=x?n(x.payment_fees)+n(x.fulfillment_cost)+n(x.variable_costs)+n(x.expenses):0;
      return row([d,x?m(x.net_revenue):"—",g.initialN+" · "+m(g.initial),g.renewN+" · "+m(g.renew),g.bad,x?m(x.ad_spend):"—",x?m(x.cogs):"—",m(g.paid),x?m(cost):"—",x?m(summary([x]).profit):"—"])
    }).join("")||empty(10,"No synced activity in range");
    const linked=new Set(suppliers.filter(p=>p.status==="paid"||p.status==="estimate").map(p=>norm(p.order_name)));
    const cohorts=buildCohorts(orders,days,start,end,linked),count=sumBy(cohorts,g=>g.count),first=sumBy(cohorts,g=>g.first),later=sumBy(cohorts,g=>g.later),missing=sumBy(cohorts,g=>g.missing);
    get("planning-cpa").innerHTML=[tile("First-order CPA ceiling",count?m(first/count):"—","Blended contribution per new customer; before overhead"),tile("Realized lifetime CPA ceiling",count?m((first+later)/count):"—","Includes only recorded later Shopify orders"),tile("Blended acquisition cost",count?m(totals.adSpend/count):"—","All selected ad spend ÷ known new customers"),tile("After recorded overhead",count?m((first-totals.expenses)/count):"—","First-order contribution less selected expenses per new customer")].join("");
    get("planning-cpa-note").textContent=(missing?missing+" acquisition orders with zero COGS and no matching supplier record; CPA ceiling is provisional. ":"")+"Not a paid-channel CPA: organic customers are in the denominator, and paid attribution may be incomplete. Do not scale based on forecasted rebills. Later revenue counts only when matched to the same Shopify customer.";
    get("planning-cohorts").innerHTML=cohorts.map(g=>row([g.day,g.count,m(g.first),m(g.later),m(g.ads),m(g.first+g.later-g.ads),m(g.first/g.count)])).join("")||empty(7,"No eligible new-customer cohorts");
    const s=planSupplier(orders,suppliers);
    get("planning-supplier-metrics").innerHTML=[tile("Linked unpaid estimates",m(s.total),new Set(s.outstanding.map(g=>g.order)).size+" orders · recorded estimates"),tile("Orders without supplier record",String(s.unlinked.length),"Review: not confirmed unfulfilled"),tile("Unlinked booked COGS",m(s.unlinkedCogs),"May already be paid; not automatically owed")].join("");
    get("planning-supplier-note").textContent="Estimates are matched by order and product; recorded paid amount offsets the matching estimate. "+s.unmatchedEst.length+" unmatched/inactive estimates excluded. Shopify fulfillment state is not synced, so these are not confirmed unpaid invoices. Add a buffer for known remaining orders below.";
    get("planning-supplier").innerHTML=s.outstanding.map(g=>row([g.order,g.product,m(g.due),"Estimate, not confirmed invoice"])).join("")||empty(4,"No linked outstanding estimates");
    const next=shiftDate(today,1),last=shiftDate(today,30),ratePct=Math.min(100,rate(get("planning-rate").value,75))/100;
    const recent=(state.dailyAll||[]).filter(d=>d.day>=shiftDate(today,-7)&&d.day<today);
    const adDefault=sumBy(recent,d=>n(d.ad_spend))/7;
    get("planning-ads").placeholder=adDefault.toFixed(2)+" recent avg";
    const ads=rate(get("planning-ads").value,adDefault),buffer=rate(get("planning-buffer").value,0),opening=get("planning-opening").value.trim()===""?null:num(get("planning-opening").value);
    const k=(state.paymentRules||[]).find(x=>norm(x.metadata?.processor)==="kurv"&&x.metadata?.reserve_percent!=null)?.metadata;
    const configured=k&&k.percent!=null&&k.flat_applied!=null&&k.reserve_percent!=null&&c==="USD";
    const pr=configured?n(k.percent)/100:0,flat=configured?n(k.flat_applied):0,rr=configured?n(k.reserve_percent)/100:0;
    let forecast=[],cume=0;
    for(let i=1;i<=30;i++){
      const d=shiftDate(today,i),active=subs.filter(x=>x.status==="active"&&date(x.next_billing_at)===d&&String(x.currency||"USD").toUpperCase()===c);
      const g=sumBy(active,amtPrice)*ratePct,fee=g*pr+active.length*ratePct*flat,res=g*rr,expenses=sumBy(bills.filter(x=>x.day===d),x=>n(x.amount)),supplier=i===1?s.total+buffer:0,change=g-fee-res-expenses-supplier-ads;
      cume+=change;forecast.push({d,count:active.length,g,fee,res,expenses,supplier,ads,change,cume});
    }
    function amtPrice(x){return Math.max(0,n(x.price_cents))/100}
    const overdue=subs.filter(x=>x.status==="active"&&date(x.next_billing_at)&&date(x.next_billing_at)<=today&&String(x.currency||"USD").toUpperCase()===c),salvage=subs.filter(x=>x.status==="salvage"&&date(x.next_billing_at)>=next&&date(x.next_billing_at)<=last&&String(x.currency||"USD").toUpperCase()===c);
    const expected=sumBy(forecast,x=>x.g),billed=sumBy(forecast,x=>x.expenses);
    get("planning-forecast-metrics").innerHTML=[tile("Scheduled active",String(sumBy(forecast,x=>x.count)),"Next bill tomorrow through "+last),tile("Expected collections",m(expected),Math.round(ratePct*100)+"% scenario"),tile("Upcoming bills",m(billed),"Recorded upcoming expenses"),tile("Estimated reserve",configured?m(sumBy(forecast,x=>x.res)):"Unknown","Assumed KURV processor"),tile("30-day cash change",configured?m(cume):"Incomplete","After projected ads, fees, reserve, bills and suppliers"),tile("Projected ending cash",opening===null||!configured?"—":m(opening+cume),"Only if starting available cash supplied")].join("");
    get("planning-forecast-note").textContent=next+" – "+last+". "+overdue.length+" active bills dated today or earlier ("+m(sumBy(overdue,amtPrice))+") and "+salvage.length+" salvage schedules ("+m(sumBy(salvage,amtPrice))+") excluded from base case. "+(configured?"KURV scenario: "+(pr*100).toFixed(2)+"% + "+m(flat)+" per success, "+(rr*100)+"% held. ":"No complete fee/reserve configuration; cash result is incomplete. ")+"Only the next scheduled bill is counted once per active subscription; no later projected cycles. No new sales assumed.";
    get("planning-forecast").innerHTML=forecast.map(x=>row([x.d,x.count,m(x.g),configured?m(x.fee):"—",configured?m(x.res):"—",m(x.expenses),m(x.supplier),m(x.ads),configured?m(x.change):"—",configured?m(x.cume):"—"])).join("");
    const allTime=get("planning-dispute-range")?.value!=="range";
    const alertDay=a=>a.alert_date||a.refund_date||"";
    const known=(state.planning.alerts||[]).filter(x=>allTime||(alertDay(x)>=start&&alertDay(x)<=end)).sort((a,b)=>alertDay(b).localeCompare(alertDay(a)));
    const alertBills=bills.filter(x=>x.category==="dispute_alert"&&(allTime||(x.day>=start&&x.day<=end)));
    const feeById=new Map(bills.map(b=>[b.id,b])),orderNames=new Map(orders.map(o=>[o.id,o.order_name]));
    const confirmed=known.filter(x=>x.status==="confirmed_refund"),duplicates=known.filter(x=>x.status==="duplicate"),review=known.filter(x=>x.status==="needs_review");
    const refundsByOrder=new Map();
    for(const a of confirmed)if(a.order_id)refundsByOrder.set(a.order_id,Math.max(refundsByOrder.get(a.order_id)||0,n(a.refund_amount)));
    get("planning-dispute-metrics").innerHTML=[tile("Alerts",String(known.length),confirmed.length+" confirmed refunds · "+duplicates.length+" same-payment alerts"),tile("Alert fees booked",m(sumBy(alertBills,x=>n(x.amount))),"Already included in expenses"),tile("Linked refunds",m(sumBy([...refundsByOrder.values()],x=>x)),"Already reflected in net revenue"),tile("Needs review",String(review.length+duplicates.length),duplicates.length+" same-payment alerts · verify any separate fees")].join("");
    const entries=known.map(a=>{
      const status=a.status==="confirmed_refund"?"Refund confirmed":a.status==="duplicate"?"Same payment · fee unverified":"Needs review";
      const alertAmount=a.alert_amount==null?"—":money(n(a.alert_amount),a.alert_currency||c);
      return row([alertDay(a)||"—",orderNames.get(a.order_id)||"Unmatched",a.customer_name||"—",a.network||"—",alertAmount,a.status==="confirmed_refund"?m(n(a.refund_amount)):"—",feeById.has(a.expense_id)?m(n(feeById.get(a.expense_id).amount)):"Not booked",(a.provider_status?a.provider_status.replaceAll("_"," ")+" · ":"")+status,a.match_evidence||"Manually recorded"]);
    });
    const linkedIds=new Set((state.planning.alerts||[]).map(a=>a.expense_id));
    for(const b of alertBills.filter(b=>!linkedIds.has(b.id)))entries.push(row([b.day,"Unmatched",b.label,"—","—","—",m(n(b.amount)),"Fee recorded","No linked alert"]));
    get("planning-disputes").innerHTML=entries.join("")||empty(9,"No alerts in this date range.");
    const sync=state.planning.disputelySync,lastSync=sync?.last_success_at;
    get("planning-dispute-status").textContent=sync?.last_error?"Sync error · "+sync.last_error+(lastSync?" · last successful "+new Date(lastSync).toLocaleString():""):lastSync?"Connected · last successful sync "+new Date(lastSync).toLocaleString()+" · "+sync.alerts_count+" alerts returned"+(Date.now()-Date.parse(lastSync)>15*60000?" · data may be stale":""):"No successful sync recorded";
    get("planning-dispute-sync").disabled=state.store.name!=="Presela"||disputeBusy;
  }
  let disputeBusy=false;
  get("planning-dispute-range")?.addEventListener("change",renderPlanning);
  get("planning-dispute-sync")?.addEventListener("click",async()=>{
    if(disputeBusy||!state.session?.access_token||!state.store)return;
    disputeBusy=true;get("planning-dispute-sync").disabled=true;
    try{const response=await fetch(SUPABASE_URL+"/functions/v1/profit-disputely",{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+state.session.access_token,apikey:SUPABASE_KEY},body:JSON.stringify({action:"sync",store_id:state.store.id})});const data=await response.json();if(!response.ok)throw new Error(data.error||"Sync failed");toast("Disputely synced · "+data.imported+" alerts");await loadData();render();}catch(e){toast(e.message||"Disputely sync failed","bad");}finally{disputeBusy=false;renderPlanning();}
  });
  ["planning-rate","planning-ads","planning-buffer","planning-opening"].forEach(id=>get(id)?.addEventListener("input",renderPlanning));
  const oldOrders=renderOrders;
  renderOrders=function(c){
    oldOrders(c);
    const byOrder=new Map();
    for(const a of state.planning?.alerts||[])if(a.order_id){const group=byOrder.get(a.order_id)||[];group.push(a);byOrder.set(a.order_id,group);}
    for(const tr of get("orders-body")?.querySelectorAll("tr")||[]){
      const label=tr.querySelector("td b")?.textContent;
      const o=(state.orders||[]).find(x=>x.order_name===label);
      const group=o&&byOrder.get(o.id);
      if(group?.length){const badge=document.createElement("small");badge.style.color="#e7bd77";badge.textContent="Disputely · "+group.length+" alert"+(group.length===1?"":"s")+" · "+money(sumBy(group,a=>a.expense_id?n(a.fee_amount):0),c)+" recorded fee";tr.firstElementChild.append(badge);}
    }
  };
  const oldRender=render;render=function(){oldRender();renderPlanning()};
  document.getElementById("plan-tabs")?.addEventListener("click",event=>{
    const button=event.target.closest("button");
    if(!button)return;
    document.querySelectorAll("#plan-tabs button").forEach(item=>item.classList.toggle("active",item===button));
    document.querySelectorAll("#page-planning .plan-panel").forEach(panel=>panel.classList.toggle("active",panel.dataset.plan===button.dataset.plan));
    document.getElementById("page-planning")?.scrollIntoView({block:"start"});
  });
})();
