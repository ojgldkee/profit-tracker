/* Read-only Reign ledger: separate gross charges, refunds, voids and reserve estimates. */
(function(){
  let visible=100;
  const prior=loadData;
  loadData=async function(){
    await prior();
    state.paymentRules=[];
    state.paymentRulesError=false;
    if(!state.store?.id)return;
    const r=await sb.from("cost_rules").select("label,value,metadata,active").eq("store_id",state.store.id);
    if(r.error){state.paymentRulesError=true;return}
    state.paymentRules=(r.data||[]).filter(x=>x.active&&x.metadata?.role==="processor_mid");
  };
  function dateKey(t){return t.created_at?new Intl.DateTimeFormat("en-CA",{timeZone:storeZone(),year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(t.created_at)):""}
  function proc(t){return t.processor||"Unassigned"}
  function curr(t){return String(t.currency||"USD").toUpperCase()}
  function amount(t){return Math.abs(n(t.amount_cents))/100}
  function group(rows){
    const m=new Map();
    rows.forEach(t=>{
      const k=proc(t)+"|"+curr(t);
      if(!m.has(k))m.set(k,{name:proc(t),currency:curr(t),gross:0,paid:0,refund:0,void:0,failed:0,pending:0});
      const g=m.get(k);
      if(reignPaid(t)){g.gross+=amount(t);g.paid++}
      else if(t.outcome==="succeeded"&&t.type==="refund")g.refund+=amount(t);
      else if(t.outcome==="succeeded"&&t.type==="void")g.void+=amount(t);
      else if(t.outcome==="failed"&&(reignSaleType(t)||t.type==="pre_auth"))g.failed++;
      else if(t.outcome==="pending"&&(reignSaleType(t)||t.type==="pre_auth"))g.pending++;
    });
    return [...m.values()];
  }
  function estimate(g){
    const m=(state.paymentRules||[]).find(x=>x.metadata?.reserve_processor_alias===g.name)?.metadata;
    if(!m||g.currency!=="USD")return {fee:null,reserve:null,proceeds:null};
    const valid=v=>v!=null&&v!==""&&Number.isFinite(Number(v))&&Number(v)>=0;
    const fee=valid(m.percent)&&valid(m.flat_applied)?g.gross*Number(m.percent)/100+g.paid*Number(m.flat_applied):null;
    // Gross estimate only. The cap applies to cumulative held balance, not selected period.
    const reserve=valid(m.reserve_percent)?g.gross*Number(m.reserve_percent)/100:null;
    return {fee,reserve,proceeds:fee!=null&&reserve!=null?g.gross-g.refund-fee-reserve:null};
  }
  function renderPayments(){
    if(!$("payment-metrics")||!state.store?.id)return;
    const all=state.reignTx||[], start=isoStart(state.range), end=storeToday();
    const rows=all.filter(t=>{const d=dateKey(t);return d>=start&&d<=end});
    const groups=group(rows), preferred=String(state.store.currency||"USD").toUpperCase();
    const gs=groups.filter(g=>g.currency===preferred), total=k=>gs.reduce((s,g)=>s+g[k],0), estimates=gs.map(estimate), reserves=estimates.filter(e=>e.reserve!=null);
    const reserve=reserves.reduce((s,e)=>s+e.reserve,0);
    $("payment-metrics").innerHTML=[
      metric("Successful payments",money(total("gross"),preferred),total("paid")+" successful sales/captures"),
      metric("Refunded",money(total("refund"),preferred),"Confirmed Reign refunds"),
      metric("Voids",money(total("void"),preferred),"Separate from refunds"),
      metric("Estimated reserve",reserves.length?money(reserve,preferred):"Unknown","Configured processors only · not balance"),
      metric("Declined attempts",String(groups.reduce((s,g)=>s+g.failed,0)),"Not unique customers or lost revenue"),
      metric("Pending attempts",String(groups.reduce((s,g)=>s+g.pending,0)),"Not collected money")
    ].join("");
    const connected=(state.integrations||[]).find(x=>x.provider==="reign"&&x.status==="connected");
    $("payment-note").textContent=(connected?"Reign connected":"Reign not connected")+" · "+start+" to "+end+". "+(state.reignTxIncomplete?"Ledger incomplete: retrieval failed or 10,000-row limit reached. ":"")+(state.paymentRulesError?"Fee policy unavailable. ":"")+"Estimates use configured rates on gross sales/captures before settlement adjustments. Unknown rates remain unknown. The reserve cap and actual release activity require processor statements."+(groups.some(g=>g.currency!==preferred)?" Summary cards show "+preferred+" only; other currencies remain separate below.":"");
    const cell=(v,c)=>v==null?"—":money(v,c);
    $("payment-processors").innerHTML=groups.length?groups.map(g=>{const e=estimate(g);return "<tr><td><b>"+esc(g.name)+"</b><small>"+esc(g.currency)+"</small></td><td>"+g.paid+"</td><td>"+cell(g.gross,g.currency)+"</td><td>"+cell(g.refund,g.currency)+"</td><td>"+cell(g.void,g.currency)+"</td><td>"+g.failed+"</td><td>"+cell(e.fee,g.currency)+"</td><td>"+cell(e.reserve,g.currency)+"</td><td>"+cell(e.proceeds,g.currency)+"</td></tr>"}).join(""):'<tr><td colspan="9" class="empty">No Reign transactions in this range.</td></tr>';
    const filter=$("payment-filter-processor"), old=filter.value;
    filter.innerHTML='<option value="">All</option>'+[...new Set(rows.map(proc))].sort().map(s=>'<option value="'+esc(s)+'">'+esc(s)+'</option>').join("");
    if([...filter.options].some(o=>o.value===old))filter.value=old;
    const status=$("payment-filter-status").value, q=$("payment-search").value.toLowerCase().trim();
    const filtered=rows.filter(t=>(!filter.value||proc(t)===filter.value)&&(!status||(status==="paid"?reignPaid(t):["failed","pending"].includes(status)?t.outcome===status:t.type===status))&&(!q||[t.reign_id,t.order_id].some(v=>String(v||"").toLowerCase().includes(q))));
    $("payment-count").textContent="Showing "+Math.min(visible,filtered.length)+" of "+filtered.length+" records";
    $("payment-transactions").innerHTML=filtered.slice(0,visible).map(t=>"<tr><td>"+esc(dateKey(t))+"</td><td>"+esc(proc(t))+"</td><td>"+esc(t.type||"—")+"</td><td>"+esc(t.outcome||"—")+"</td><td>"+money(amount(t),curr(t))+"</td><td>"+esc(t.subscription_type||"—")+"</td><td>"+esc(t.reign_id||"—")+"</td><td>"+esc(t.order_id||"—")+"</td></tr>").join("")||'<tr><td colspan="8" class="empty">No matching transactions.</td></tr>';
    $("payment-more").hidden=filtered.length<=visible;
  }
  ["payment-filter-processor","payment-filter-status","payment-search"].forEach(id=>$(id)?.addEventListener(id==="payment-search"?"input":"change",()=>{visible=100;renderPayments()}));
  $("payment-more")?.addEventListener("click",()=>{visible+=100;renderPayments()});
  const priorRender=render;
  render=function(){priorRender();renderPayments()};
})();
