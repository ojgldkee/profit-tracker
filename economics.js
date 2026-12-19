/* Split ad orders from subscription orders, and add the next rebill that has not been charged yet. */
(function(){
  const originalLoad=loadData;
  loadData=async function(){
    await originalLoad();
    if(!state.store?.id) return;
    const start=zonedMidnight(isoStart(state.range));
    const res=await sb.from("orders").select("order_name,is_subscription,is_rebill,source_name,selling_plan_name,customer_order_index,gross_sales,shipping_revenue,customer_id,net_revenue,payment_fees,cogs,fulfillment_cost,variable_costs").eq("store_id",state.store.id).gte("created_at",start);
    if(res.error||!res.data) return;
    const byName=Object.fromEntries(res.data.map(r=>[r.order_name,r]));
    for(const o of state.orders||[]){
      const extra=byName[o.order_name];
      if(extra) Object.assign(o,extra);
    }
  };

  function truthy(v){return v===true||v==="true"||v==="t"||v===1||v==="1"}
  function orderDay(o){
    if(!o?.created_at) return "";
    return new Intl.DateTimeFormat("en-CA",{timeZone:storeZone(),year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(o.created_at));
  }
  function isRenewal(o){
    if(truthy(o.is_rebill)) return true;
    const src=String(o.source_name||"").toLowerCase();
    if(src.includes("subscription")) return true;
    if(n(o.customer_order_index)>1 && (truthy(o.is_subscription)||o.selling_plan_name)) return true;
    return false;
  }
  function isSubProduct(o){
    return isRenewal(o)||truthy(o.is_subscription)||!!o.selling_plan_name;
  }
  function modeCents(list){
    const counts=new Map();
    for(const v of list){
      if(!(v>0)) continue;
      const k=Math.round(Number(v));
      counts.set(k,(counts.get(k)||0)+1);
    }
    let best=null,bestN=0;
    for(const [k,c] of counts) if(c>bestN){best=k;bestN=c}
    return best;
  }
  function rebillUnitDollars(){
    const prices=(state.reignSubs||[]).map(s=>n(s.price_cents)).filter(v=>v>0);
    const txs=(state.reignTx||[]).filter(t=>t.outcome==="succeeded" && (t.subscription_type==="rebill"||n(t.billing_cycle)>=1)).map(t=>n(t.amount_cents)).filter(v=>v>0);
    const mode=modeCents(prices.length?prices:txs);
    return mode==null?null:mode/100;
  }
  function cyclePhrase(){
    const raw=(state.reignSubs||[]).map(s=>s.billing_cycle).find(v=>v!=null && v!=="");
    if(raw==null||raw==="") return "on the next bill";
    if(typeof raw==="number"||/^\d+$/.test(String(raw))){
      const d=Number(raw);
      return d>1?"in "+d+" days":"on the next bill";
    }
    if(typeof raw==="object"){
      const d=Number(raw.intervalCount||raw.interval||raw.days||raw.frequency||0);
      if(d>1) return "in "+d+" days";
    }
    const m=String(raw).match(/\d+/);
    return m?"in "+m[0]+" days":"on the next bill";
  }
  function orderSplit(s){
    const orders=state.orders||[];
    const renewals=orders.filter(isRenewal);
    const renewalSet=new Set(renewals);
    const adOrders=orders.filter(o=>!renewalSet.has(o));
    let planOrders=orders.filter(isSubProduct);
    const unit=rebillUnitDollars();
    if(!planOrders.length && unit){
      planOrders=orders.filter(o=>{
        const gross=n(o.gross_sales), net=n(o.net_revenue);
        return (gross>0 && Math.abs(gross-unit)<=12) || Math.abs(net-unit)<=8;
      });
    }
    const adRev=adOrders.reduce((s0,o)=>s0+n(o.net_revenue),0);
    const adFees=adOrders.reduce((s0,o)=>s0+n(o.payment_fees),0);
    const adCogs=adOrders.reduce((s0,o)=>s0+n(o.cogs),0);
    const adFul=adOrders.reduce((s0,o)=>s0+n(o.fulfillment_cost),0);
    const adVar=adOrders.reduce((s0,o)=>s0+n(o.variable_costs),0);
    const subRev=renewals.reduce((s0,o)=>s0+n(o.net_revenue),0);
    const adLeft=adRev-adFees-adCogs-adFul-adVar-n(s?.adSpend)-n(s?.expenses);
    const planCount=planOrders.length;
    const each=unit||0;
    const projected=planCount*each;
    return {orders,renewals,adOrders,planOrders,adRev,subRev,adLeft,unit:each,projected,planCount,adCount:adOrders.length,subCount:renewals.length,cycle:cyclePhrase(),knownPrice:unit!=null};
  }
  function adCostFor(o){
    if(isRenewal(o)) return 0;
    const day=orderDay(o);
    const daySpend=n((state.daily||[]).find(d=>d.day===day)?.ad_spend);
    const dayAds=(state.orders||[]).filter(x=>!isRenewal(x) && orderDay(x)===day);
    return dayAds.length?daySpend/dayAds.length:0;
  }
  function orderProfit(o){
    return n(o.net_revenue)-n(o.cogs)-n(o.fulfillment_cost)-n(o.payment_fees)-n(o.variable_costs)-adCostFor(o);
  }

  const originalRender=render;
  render=function(){
    originalRender();
    const s=summary();
    const c=state.store?.currency||"USD";
    const split=orderSplit(s);
    const expected=split.adLeft+split.projected;
    const ready=shopifyLedgerReady();
    if($("hero-profit")) $("hero-profit").textContent=ready?money(expected,c):"—";
    if($("hero-margin")) $("hero-margin").textContent=ready?"Expected after next rebills":"Shopify sales required";
    if($("hero-profit-order")){
      $("hero-profit-order").textContent=ready
        ?(split.adCount+" from ads · "+split.subCount+" subscription · next rebills "+money(split.projected,c))
        :"Profit not calculated";
    }
    const tiles=$("overview-metrics")?.querySelectorAll(".metric")||[];
    if(tiles[0]) tiles[0].querySelector("small").textContent=split.adCount+" from ads · "+split.subCount+" subscription · subscription cash is not an ad order";
    if(tiles[1] && split.adCount) tiles[1].querySelector("small").textContent=money(s.adSpend/split.adCount,c)+" CPA on ad orders only";
    if($("profit-health") && ready){
      $("profit-health").textContent=expected>=0?"Expected":"Losing";
      $("profit-health").className=expected<0?"negative":"";
    }
  };

  renderProfit=function(s,c){
    const ready=shopifyLedgerReady();
    const included=spendByAccount(state.ads);
    const excluded=spendByAccount(state.excludedAds);
    const names=accountLabel(included);
    const missingSupplier=missingSupplierTitles().length;
    const profitLabel=missingSupplier?"Before supplier":"After known costs";
    const split=orderSplit(s);
    const expected=split.adLeft+split.projected;
    const priceNote=split.knownPrice
      ?(split.planCount+" × "+money(split.unit,c)+" "+split.cycle)
      :"No Reign rebill price yet, so the next bills are not added";
    if($("profit-board")){
      $("profit-board").innerHTML=ready?[
        '<article class="profit-tile main"><p class="kicker">EXPECTED</p><h2>Profit with next rebills</h2><b class="'+(expected>=0?"positive":"negative")+'">'+money(expected,c)+'</b><small>'+split.adCount+' ad order'+(split.adCount===1?"":"s")+' left '+money(split.adLeft,c)+' after ad spend. Next rebills add '+money(split.projected,c)+'.</small></article>',
        '<article class="profit-tile"><p class="kicker">FROM ADS</p><h2>Left on ad orders</h2><b>'+money(split.adLeft,c)+'</b><small>'+money(split.adRev,c)+' revenue − '+money(s.adSpend,c)+' ads. '+(missingSupplier?"Supplier cost still not in this.":"After supplier cost.")+'</small></article>',
        '<article class="profit-tile"><p class="kicker">NOT FROM ADS</p><h2>Subscription cash today</h2><b>'+money(split.subRev,c)+'</b><small>'+split.subCount+' subscription order'+(split.subCount===1?"":"s")+' already in Shopify. Not divided into the ad CPA.</small></article>',
        '<article class="profit-tile"><p class="kicker">NOT CHARGED YET</p><h2>Next rebills</h2><b>'+money(split.projected,c)+'</b><small>'+priceNote+'. This is not cash in the bank yet.</small></article>'
      ].join(""):'<article class="profit-tile main"><p class="kicker">EXPECTED</p><h2>Profit with next rebills</h2><b>—</b><small>Connect Shopify to calculate this.</small></article>';
    }
    $("profit-metrics").innerHTML=[
      metric("Order revenue",ready?money(s.collected,c):"—",(split.adCount+" from ads · "+split.subCount+" subscription")),
      metric("Pre-ad contribution",ready?money(s.preAd,c):"—",missingSupplier?"Supplier cost still missing":"After product and fee costs"),
      metric("Ad spend",money(s.adSpend,c),split.adCount?money(s.adSpend/split.adCount,c)+" on each ad order":names),
      metric("Profit",ready?money(expected,c):"—",ready?"Ad orders after ads, plus next rebills":"Requires Shopify orders",ready?(expected>=0?"good":"bad"):""),
      metric("Margin",ready?pct(s.collected?expected/s.collected:0):"—","Expected profit ÷ today's Shopify revenue"),
      metric("Ad accounts",String(included.length),included.length?"Included in this margin":"No spend in this range")
    ].join("");
    const accountRows=included.map(a=>'<div class="account-profit-row"><div><b>'+esc(a.provider.toUpperCase())+'</b><span>'+esc(a.name)+'</span><small>'+esc(a.account_id)+'</small></div><strong>'+money(a.spend,c)+'</strong></div>').join("");
    const excludedNote=excluded.length?'<p class="muted">Not in this margin: '+excluded.map(a=>esc(a.name)+" ("+money(a.spend,c)+")").join(", ")+'. Those accounts are not connected to this store.</p>':'';
    if($("profit-accounts")){
      $("profit-accounts").innerHTML=included.length?('<div class="account-profit"><div><p class="kicker">AD ACCOUNTS IN THIS MARGIN</p><h2>'+esc(names)+'</h2>'+excludedNote+'</div><div class="account-profit-list">'+accountRows+'</div></div>'):'';
    }
    const rows=[
      ["Gross sales",s.gross,"plus"],
      ["Shipping",s.shipping,"plus"],
      ["Discounts",-s.discounts,"minus"],
      ["Refunds",-s.refunds,"minus"],
      [missingSupplier?"Supplier cost not entered":"Supplier cost",-s.cogs,"minus"],
      ["Fulfillment",-s.fulfillment,"minus"],
      ["Payment fees",-s.fees,"minus"],
      ["Variable costs",-s.variable,"minus"],
      ["Ad spend",-s.adSpend,"minus"],
      ["Operating expenses",-s.expenses,"minus"],
      [missingSupplier?"Shopify profit before supplier":"Shopify cash profit",s.profit,"total"],
      ["Subscription cash today, not from ads",split.subRev,"memo"],
      ["Left on ad orders",split.adLeft,"total"],
      ["Expected next rebills",split.projected,"plus"],
      ["Expected profit",expected,"final"]
    ];
    if($("profit-window")) $("profit-window").textContent="Ad orders carry the ad spend. Subscription orders are counted on their own. Next rebills use the Reign price and are not collected yet. "+($("range-note")?.textContent||"");
    const max=Math.max(1,s.collected,s.gross,Math.abs(expected));
    $("waterfall").innerHTML=!ready?'<div class="empty">Advertising spend has imported. Connect and sync Shopify before viewing a profit waterfall.</div>':rows.map(r=>'<div class="water-row '+r[2]+'"><span>'+esc(r[0])+'</span><div class="water-track"><i style="width:'+Math.min(100,Math.abs(r[1])/max*100)+'%"></i></div><b>'+(r[1]<0?"−":"")+money(Math.abs(r[1]),c)+'</b></div>').join("");
  };

  renderOrders=function(c){
    const arr=state.orders||[];
    const split=orderSplit(summary());
    const profits=arr.map(orderProfit);
    const profit=profits.reduce((s0,v)=>s0+v,0);
    const rev=arr.reduce((s0,o)=>s0+n(o.net_revenue),0);
    const fees=arr.reduce((s0,o)=>s0+n(o.payment_fees),0);
    const cogs=arr.reduce((s0,o)=>s0+n(o.cogs),0);
    $("orders-metrics").innerHTML=[
      metric("Ad orders",String(split.adCount),money(split.adRev,c)+" revenue"),
      metric("Subscription orders",String(split.subCount),money(split.subRev,c)+" not from ads"),
      metric("Revenue",money(rev,c)),
      metric("Next rebills",money(split.projected,c),split.planCount+" × "+(split.unit?money(split.unit,c):"—")),
      metric("Payment fees",money(fees,c)),
      metric("COGS",money(cogs,c))
    ].join("");
    $("orders-body").innerHTML=arr.map(o=>{
      const renewal=isRenewal(o);
      const cost=adCostFor(o);
      const p=orderProfit(o);
      const kind=renewal?'<span class="status-badge">Subscription</span>':'<span class="status-badge good">Ad order</span>';
      return '<tr><td><b>'+esc(o.order_name)+'</b><small>'+kind+'</small></td><td>'+new Date(o.created_at).toLocaleString()+'</td><td>'+money(o.net_revenue,c)+'</td><td>'+money(o.cogs,c)+'</td><td>'+money(o.fulfillment_cost,c)+'</td><td>'+money(o.payment_fees,c)+'</td><td>'+money(cost,c)+'<small>'+(renewal?"Not from ads":"This order's share of ad spend")+'</small></td><td class="'+(p>=0?"positive":"negative")+'"><b>'+money(p,c)+'</b></td></tr>';
    }).join("")||'<tr><td colspan="8" class="empty">No Shopify orders synced.</td></tr>';
  };
})();
