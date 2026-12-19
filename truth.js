/* Dashboard profit corrections: real order revenue, pack costs, VIP counted once, expected VIP in break-even. */
(function(){
  const prevLoad=loadData;
  loadData=async function(){
    await prevLoad();
    await loadTruthData();
  };

  function truthy(v){return v===true||v==="true"||v==="t"||v===1||v==="1"}
  function vipText(v){return /vip/i.test(String(v==null?"":v))}
  function inRange(iso){
    if(!iso) return false;
    const day=new Intl.DateTimeFormat("en-CA",{timeZone:storeZone(),year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(iso));
    return day>=isoStart(state.range)&&day<=storeToday();
  }
  function qtyStorageKey(){return "pt_qty_cost_"+(state.store?.id||"none")}
  function readLocalQty(){
    try{return JSON.parse(localStorage.getItem(qtyStorageKey())||"{}")}catch(e){return {}}
  }
  function writeLocalQty(map){localStorage.setItem(qtyStorageKey(),JSON.stringify(map))}

  async function loadTruthData(){
    state.lineItems=[];
    state.qtyCosts=readLocalQty();
    state.costRules=[];
    if(!state.store?.id) return;
    const start=zonedMidnight(isoStart(state.range));
    const narrow="product_title,variant_title,sku,quantity,gross_sales,discounts,refunds,orders!inner(id,store_id,order_name,created_at,net_revenue,gross_sales,refunds,financial_status,payment_fees,cogs)";
    let res=await sb.from("order_items").select(narrow).eq("orders.store_id",state.store.id).gte("orders.created_at",start).limit(2000);
    if(res.error){
      console.warn(res.error);
      res=await sb.from("order_items").select("product_title,variant_title,quantity,gross_sales,discounts,refunds,orders!inner(id,store_id,order_name,created_at,net_revenue,refunds,financial_status)").eq("orders.store_id",state.store.id).gte("orders.created_at",start).limit(2000);
    }
    if(!res.error) state.lineItems=res.data||[];
    const rules=await sb.from("cost_rules").select("id,kind,label,value,priority,active").eq("store_id",state.store.id).eq("active",true);
    if(!rules.error && rules.data){
      state.costRules=rules.data;
      for(const rule of rules.data){
        if(rule.kind!=="qty_cost") continue;
        const qty=Number(rule.priority)||1;
        state.qtyCosts[rule.label]=state.qtyCosts[rule.label]||{};
        state.qtyCosts[rule.label][qty]=n(rule.value);
      }
    }
  }

  function linesForOrder(o){
    return (state.lineItems||[]).filter(li=>{
      const ord=li.orders||{};
      if(o.id && ord.id && String(ord.id)===String(o.id)) return true;
      return ord.order_name && o.order_name && String(ord.order_name)===String(o.order_name);
    });
  }
  function isVipOrder(o){
    if(!o) return false;
    if(vipText(o.order_name)||vipText(o.source_name)||vipText(o.selling_plan_name)||vipText(o.financial_status)) return true;
    return linesForOrder(o).some(li=>vipText(li.product_title)||vipText(li.variant_title)||vipText(li.sku));
  }
  function isRenewal(o){
    if(truthy(o.is_rebill)) return true;
    const src=String(o.source_name||"").toLowerCase();
    if(src.includes("subscription")) return true;
    if(n(o.customer_order_index)>1 && (truthy(o.is_subscription)||o.selling_plan_name)) return true;
    return false;
  }
  function vipCustomers(){
    const ids=new Set();
    for(const s of state.reignSubs||[]){
      const names=Array.isArray(s.product_names)?s.product_names.join(" "):s.product_names;
      if(vipText(names)||vipText(s.product_name)) ids.add(String(s.customer_id||""));
    }
    ids.delete("");
    return ids;
  }
  function reignCharges(){
    return (state.reignTx||[]).filter(t=>inRange(t.created_at)&&n(t.amount_cents)>0);
  }
  function vipReignCharges(){
    const customers=vipCustomers();
    const vipOrders=(state.orders||[]).filter(isVipOrder);
    const vipAmounts=new Set(vipOrders.map(o=>Math.round(n(o.net_revenue)*100)).filter(v=>v>0));
    return reignCharges().filter(t=>{
      if(customers.size && customers.has(String(t.customer_id||""))) return true;
      if(!customers.size && vipAmounts.has(Math.round(n(t.amount_cents)))) return true;
      return false;
    });
  }
  function packQty(item){
    const blob=(item.product_title||"")+" "+(item.variant_title||"")+" "+(item.sku||"");
    const m=blob.match(/(\d+)\s*-?\s*pack/i)||blob.match(/pack of\s*(\d+)/i);
    if(m) return Number(m[1]);
    return Math.max(1,Math.round(n(item.quantity)||1));
  }
  function supplierUnit(title){
    const row=(state.catalog||[]).find(p=>p.title===title && p.supplier_cost!=null);
    return row?n(row.supplier_cost):null;
  }
  function lineCost(item){
    const title=item.product_title||"Product";
    const qty=packQty(item);
    const units=Math.max(1,Math.round(n(item.quantity)||1));
    const tiers=(state.qtyCosts||{})[title]||{};
    let cost=null;
    if(tiers[qty]!=null) cost=n(tiers[qty]);
    else if(tiers[1]!=null) cost=n(tiers[1])*units;
    else {
      const unit=supplierUnit(title);
      if(unit!=null) cost=unit*units;
    }
    if(cost==null) return null;
    const gross=n(item.gross_sales);
    const refunds=n(item.refunds);
    if(gross>0 && refunds>=gross-0.009) return 0;
    if(gross>0 && refunds>0) return cost*Math.max(0,1-refunds/gross);
    return cost;
  }
  function productGroups(){
    const map=new Map();
    for(const row of state.products||[]){
      const key=row.product_title||"Product";
      const cur=map.get(key)||{title:key,orders:0,units:0,revenue:0,refunds:0};
      cur.orders+=n(row.orders); cur.units+=n(row.units_sold); cur.revenue+=n(row.net_revenue); cur.refunds+=n(row.refunds);
      map.set(key,cur);
    }
    for(const item of state.catalog||[]){
      if(!map.has(item.title)) map.set(item.title,{title:item.title,orders:0,units:0,revenue:0,refunds:0});
    }
    const lines=state.lineItems||[];
    if(lines.length){
      const seen=new Map();
      for(const li of lines){
        if(vipText(li.product_title)) continue;
        const key=li.product_title||"Product";
        const g=seen.get(key)||{revenue:0,units:0,orders:new Set(),refunds:0,cost:0,costKnown:true};
        const gross=n(li.gross_sales), disc=n(li.discounts), refunds=n(li.refunds);
        g.revenue+=gross-disc-refunds;
        g.units+=Math.max(0,Math.round(n(li.quantity)||0));
        g.refunds+=refunds;
        if(li.orders?.order_name) g.orders.add(li.orders.order_name);
        const cost=lineCost(li);
        if(cost==null) g.costKnown=false;
        else g.cost+=cost;
        seen.set(key,g);
      }
      for(const [key,g] of seen){
        const cur=map.get(key)||{title:key,orders:0,units:0,revenue:0,refunds:0};
        cur.revenue=g.revenue;
        cur.units=g.units;
        cur.orders=g.orders.size||cur.orders;
        cur.refunds=g.refunds;
        cur.cost=g.costKnown?g.cost:null;
        cur.fromOrders=true;
        map.set(key,cur);
      }
    }
    return [...map.values()].sort((a,b)=>b.revenue-a.revenue||a.title.localeCompare(b.title));
  }
  function spendForTitle(title){
    const stop=new Set(["pack","with","your","this","from","that","tool","tools"]);
    const words=String(title||"").toLowerCase().split(/[^a-z0-9]+/).filter(w=>w.length>3 && !stop.has(w));
    let spend=0, matched=false;
    for(const a of (state.ads||[]).filter(onlySelectedAccount)){
      const blob=((a.campaign_name||"")+" "+(a.adset_name||"")+" "+(a.ad_name||"")).toLowerCase();
      if(words.length && words.some(w=>blob.includes(w))){spend+=n(a.spend); matched=true}
    }
    return {spend,matched};
  }
  function supplierGap(){
    const sold=productGroups().filter(p=>!vipText(p.title) && (p.units>0 || p.orders>0 || p.revenue>0));
    return sold.filter(p=>{
      if(p.cost!=null) return false;
      return supplierUnit(p.title)==null && !((state.qtyCosts||{})[p.title] && Object.keys(state.qtyCosts[p.title]).length);
    }).map(p=>p.title);
  }

  function vipPicture(){
    const orders=(state.orders||[]).filter(isVipOrder);
    const shopify=orders.reduce((s,o)=>s+n(o.net_revenue),0);
    const shopifyFees=orders.reduce((s,o)=>s+n(o.payment_fees),0);
    const shopifyKeep=orders.reduce((s,o)=>s+n(o.net_revenue)-n(o.payment_fees)-n(o.cogs)-n(o.fulfillment_cost)-n(o.variable_costs),0);
    const charges=vipReignCharges();
    const paidCharges=charges.filter(t=>t.outcome==="succeeded");
    const dueCharges=charges.filter(t=>t.subscription_type==="rebill"||n(t.billing_cycle)>=1);
    const duePaid=dueCharges.filter(t=>t.outcome==="succeeded");
    const reignCash=paidCharges.reduce((s,t)=>s+n(t.amount_cents),0)/100;
    const trials=orders.filter(o=>!isRenewal(o)).length || paidCharges.filter(t=>!(t.subscription_type==="rebill"||n(t.billing_cycle)>=1)).length;
    const due=dueCharges.length;
    const paid=duePaid.length;
    const payerRate=due?paid/due:null;
    const amounts=paidCharges.map(t=>n(t.amount_cents)).filter(v=>v>0);
    const counts=new Map();
    for(const v of amounts) counts.set(v,(counts.get(v)||0)+1);
    let priceCents=0,best=0;
    for(const [v,c] of counts) if(c>best){priceCents=v;best=c}
    const price=priceCents?priceCents/100:(orders.length?shopify/orders.length:0);
    const expectedEach=payerRate==null?0:payerRate*price;
    const expected=trials*expectedEach;
    const useReign=paidCharges.length>0;
    return {orders,shopify,shopifyKeep,shopifyFees,reignCash,useReign,cash:useReign?reignCash:shopifyKeep,trials,due,paid,payerRate,price,expectedEach,expected};
  }

  function books(s){
    const vip=vipPicture();
    const productOrders=(state.orders||[]).filter(o=>!isVipOrder(o));
    const renewals=productOrders.filter(isRenewal);
    const adOrders=productOrders.filter(o=>!isRenewal(o));
    const adRev=adOrders.reduce((s0,o)=>s0+n(o.net_revenue),0);
    const adFees=adOrders.reduce((s0,o)=>s0+n(o.payment_fees),0);
    const adCogs=adOrders.reduce((s0,o)=>s0+n(o.cogs),0);
    const adFul=adOrders.reduce((s0,o)=>s0+n(o.fulfillment_cost),0);
    const adVar=adOrders.reduce((s0,o)=>s0+n(o.variable_costs),0);
    const adLeft=adRev-adFees-adCogs-adFul-adVar-n(s.adSpend)-n(s.expenses);
    const productProfit=n(s.profit)-vip.shopifyKeep;
    let supplier=0, supplierKnown=true, refundCut=0;
    const lines=(state.lineItems||[]).filter(li=>!vipText(li.product_title)&&!isVipOrder(li.orders||{}));
    if(lines.length){
      for(const li of lines){
        const before=(()=>{const tiers=(state.qtyCosts||{})[li.product_title||""]||{}; const qty=packQty(li); if(tiers[qty]!=null) return n(tiers[qty]); const unit=supplierUnit(li.product_title); return unit==null?null:unit*Math.max(1,Math.round(n(li.quantity)||1));})();
        const cost=lineCost(li);
        if(cost==null) supplierKnown=false;
        else {
          supplier+=cost;
          if(before!=null && before>cost) refundCut+=before-cost;
        }
      }
    }else supplierKnown=false;
    const shopifyCogs=productOrders.reduce((s0,o)=>s0+n(o.cogs),0);
    const extraSupplier=supplierKnown?Math.max(0,supplier-shopifyCogs):0;
    const afterSupplier=productProfit-extraSupplier;
    const chargebacks=(state.orders||[]).filter(o=>/chargeback|dispute/i.test(String(o.financial_status||"")+" "+String(o.order_name||"")));
    const chargebackCash=chargebacks.reduce((s0,o)=>s0+n(o.refunds||o.net_revenue),0);
    return {vip,productOrders,renewals,adOrders,adRev,adLeft,productProfit,supplier,supplierKnown,extraSupplier,afterSupplier,refundCut,chargebacks,chargebackCash};
  }

  function expectedVipPerAdOrder(s){
    const b=books(s||summary());
    const denom=b.adOrders.length||0;
    return denom?b.vip.expected/denom:0;
  }

  const baseCreative=creativeRangeAgg;
  creativeRangeAgg=function(){
    const extra=expectedVipPerAdOrder();
    return baseCreative().map(x=>{
      const be=n(x.break_even_cpa)+extra;
      const row={...x,break_even_cpa:be,vip_per_order:extra};
      if(!shopifyLedgerReady()) return row;
      if(row.orders>=5&&be>0&&row.cpa<=be*0.8&&n(row.profit)>0&&n(row.attribution_confidence)>=0.6) row.recommendation="scale";
      else if(row.orders>=3&&be>0&&row.cpa<=be*1.05&&n(row.profit)>=0) row.recommendation="hold";
      else if(row.orders===0&&be>0&&row.spend>=be*2) row.recommendation="kill";
      else if(row.orders>=3&&be>0&&row.cpa>be*1.25&&row.spend>=be*2) row.recommendation="kill";
      else row.recommendation="watch";
      if(extra>0) row.decision_reason=(row.decision_reason||"")+" Break-even CPA includes "+money(extra)+" expected VIP.";
      return row;
    });
  };

  renderProfit=function(s,c){
    const ready=shopifyLedgerReady();
    const b=books(s);
    const vip=b.vip;
    const included=spendByAccount(state.ads);
    const names=accountLabel(included);
    const missing=supplierGap();
    const profit=b.supplierKnown?b.afterSupplier:b.productProfit;
    const withVip=profit+vip.cash;
    const chargebackHit=b.chargebacks.length?b.chargebackCash:0;
    const expected=withVip+vip.expected-chargebackHit;
    const productContribution=b.adOrders.reduce((s0,o)=>s0+n(o.net_revenue)-n(o.payment_fees)-n(o.cogs)-n(o.fulfillment_cost)-n(o.variable_costs),0);
    const breakEven=b.adOrders.length?(productContribution-b.extraSupplier+vip.expected)/b.adOrders.length:0;
    if($("profit-board")){
      $("profit-board").innerHTML=ready?[
        '<article class="profit-tile main"><p class="kicker">THE NUMBER</p><h2>Profit</h2><b class="'+(expected>=0?"positive":"negative")+'">'+money(expected,c)+'</b><small>Product profit '+money(profit,c)+' + VIP cash '+money(vip.cash,c)+(vip.expected?' + expected VIP '+money(vip.expected,c):"")+'. VIP is not inside the product orders.</small></article>',
        '<article class="profit-tile"><p class="kicker">PRODUCTS</p><h2>Product profit</h2><b>'+money(profit,c)+'</b><small>'+b.adOrders.length+' ad order'+(b.adOrders.length===1?"":"s")+' · '+money(b.adRev,c)+' real order revenue, not list price. '+(missing.length?missing.length+" product"+(missing.length===1?"":"s")+" still have no supplier cost.":(b.supplierKnown?"Supplier "+money(b.supplier,c)+" from pack costs.":"Supplier cost not entered."))+'</small></article>',
        '<article class="profit-tile"><p class="kicker">VIP, ONCE</p><h2>VIP cash</h2><b>'+money(vip.cash,c)+'</b><small>'+(vip.useReign?"From Reign only. The matching Shopify VIP order is not added again.":(vip.orders.length?"No Reign VIP charge in this range, so the Shopify VIP order is shown here and kept out of product revenue.":"No VIP orders in this range."))+'</small></article>',
        '<article class="profit-tile"><p class="kicker">NOT COLLECTED YET</p><h2>Expected VIP</h2><b>'+money(vip.expected,c)+'</b><small>'+vip.trials+' started · '+vip.due+' due · '+vip.paid+' paid · '+(vip.payerRate==null?"no payer rate yet":pct(vip.payerRate)+" payer rate")+(vip.price?' · '+money(vip.price,c)+' bill':"")+'. Break-even CPA '+money(breakEven,c)+'.</small></article>'
      ].join(""):'<article class="profit-tile main"><p class="kicker">THE NUMBER</p><h2>Profit</h2><b>—</b><small>Connect Shopify to calculate this.</small></article>';
    }
    $("profit-metrics").innerHTML=[
      metric("Product revenue",ready?money(b.adRev,c):"—",b.adOrders.length+" from ads · VIP excluded"),
      metric("VIP cash",ready?money(vip.cash,c):"—",vip.useReign?"Reign, not added on top of Shopify":"Separate from product orders"),
      metric("Ad spend",money(s.adSpend,c),b.adOrders.length?money(s.adSpend/b.adOrders.length,c)+" CPA on product orders":names),
      metric("Break-even CPA",ready?money(breakEven,c):"—","Product margin plus expected VIP"),
      metric("Profit",ready?money(expected,c):"—",ready?(b.supplierKnown?"After supplier, ads and VIP":"Supplier still missing"):"",ready?(expected>=0?"good":"bad"):""),
      metric("Payer rate",vip.payerRate==null?"—":pct(vip.payerRate),vip.paid+" paid / "+vip.due+" due")
    ].join("");
    const accountRows=included.map(a=>'<div class="account-profit-row"><div><b>'+esc(a.provider.toUpperCase())+'</b><span>'+esc(a.name)+'</span><small>'+esc(a.account_id)+'</small></div><strong>'+money(a.spend,c)+'</strong></div>').join("");
    if($("profit-accounts")){
      $("profit-accounts").innerHTML=included.length?('<div class="account-profit"><div><p class="kicker">AD ACCOUNTS IN THIS MARGIN</p><h2>'+esc(names)+'</h2></div><div class="account-profit-list">'+accountRows+'</div></div>'):"";
    }
    const rows=[
      ["Product revenue",b.adRev,"plus"],
      ["VIP kept out of that",vip.shopify,"memo"],
      ["Refunds",-s.refunds,"minus"],
      [b.supplierKnown?"Supplier cost":"Supplier cost not entered",-(b.supplierKnown?b.supplier:0),"minus"],
      ["Refunded supplier cost removed",b.refundCut,"memo"],
      ["Payment fees",-s.fees,"minus"],
      ["Ad spend",-s.adSpend,"minus"],
      ["Operating expenses",-s.expenses,"minus"],
      ["Product profit",profit,"total"],
      ["VIP cash ("+(vip.useReign?"Reign":"Shopify")+")",vip.cash,"plus"],
      ["Profit with VIP once",withVip,"total"],
      ["Expected VIP, not charged yet",vip.expected,"plus"],
      ["Chargebacks",b.chargebacks.length?-b.chargebackCash:0,"minus"],
      ["Expected profit",expected,"final"]
    ];
    if($("profit-window")) $("profit-window").textContent="Product revenue is what Shopify collected on non-VIP orders. VIP money is counted from Reign when Reign has the charge, and those Shopify orders are left out so they are not counted twice. Expected VIP is payer rate times the VIP bill, and it is not cash yet.";
    const max=Math.max(1,b.adRev,Math.abs(expected));
    $("waterfall").innerHTML=!ready?'<div class="empty">Connect and sync Shopify before viewing profit.</div>':rows.map(r=>'<div class="water-row '+r[2]+'"><span>'+esc(r[0])+'</span><div class="water-track"><i style="width:'+Math.min(100,Math.abs(r[1])/max*100)+'%"></i></div><b>'+(r[1]<0?"−":"")+money(Math.abs(r[1]),c)+'</b></div>').join("");
    window.__truthBooks={b,s,c,breakEven,expected,profit};
  };

  renderOrders=function(c){
    const arr=state.orders||[];
    const vip=arr.filter(isVipOrder);
    const rest=arr.filter(o=>!isVipOrder(o));
    const ad=rest.filter(o=>!isRenewal(o));
    const sub=rest.filter(isRenewal);
    $("orders-metrics").innerHTML=[
      metric("Ad orders",String(ad.length),money(ad.reduce((s,o)=>s+n(o.net_revenue),0),c)),
      metric("Subscription orders",String(sub.length),"Not from ad spend"),
      metric("VIP orders",String(vip.length),"Excluded from product AOV"),
      metric("Product AOV",money(ad.length?ad.reduce((s,o)=>s+n(o.net_revenue),0)/ad.length:0,c),"VIP not included")
    ].join("");
    const dayAds={};
    for(const o of ad){
      const day=new Intl.DateTimeFormat("en-CA",{timeZone:storeZone(),year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(o.created_at));
      dayAds[day]=(dayAds[day]||0)+1;
    }
    $("orders-body").innerHTML=arr.map(o=>{
      const vipOrder=isVipOrder(o);
      const renewal=!vipOrder && isRenewal(o);
      const day=new Intl.DateTimeFormat("en-CA",{timeZone:storeZone(),year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(o.created_at));
      const spend=n((state.daily||[]).find(d=>d.day===day)?.ad_spend);
      const cost=vipOrder||renewal?0:(dayAds[day]?spend/dayAds[day]:0);
      const p=n(o.net_revenue)-n(o.cogs)-n(o.fulfillment_cost)-n(o.payment_fees)-n(o.variable_costs)-cost;
      const kind=vipOrder?'<span class="status-badge">VIP</span>':(renewal?'<span class="status-badge">Subscription</span>':'<span class="status-badge good">Ad order</span>');
      return '<tr><td><b>'+esc(o.order_name)+'</b><small>'+kind+'</small></td><td>'+new Date(o.created_at).toLocaleString()+'</td><td>'+money(o.net_revenue,c)+'</td><td>'+money(o.cogs,c)+'</td><td>'+money(o.fulfillment_cost,c)+'</td><td>'+money(o.payment_fees,c)+'</td><td>'+money(cost,c)+'<small>'+(vipOrder?"VIP, not an ad order":(renewal?"Not from ads":"Share of that day's ad spend"))+'</small></td><td class="'+(p>=0?"positive":"negative")+'"><b>'+money(p,c)+'</b></td></tr>';
    }).join("")||'<tr><td colspan="8" class="empty">No Shopify orders synced.</td></tr>';
  };

  renderProducts=function(c){
    const cards=productGroups().filter(p=>!vipText(p.title));
    const missing=supplierGap();
    const known=cards.filter(p=>p.cost!=null || supplierUnit(p.title)!=null);
    const profitTotal=cards.reduce((s,p)=>{
      const cost=p.cost!=null?p.cost:(supplierUnit(p.title)==null?null:supplierUnit(p.title)*p.units);
      if(cost==null) return s;
      return s+(p.revenue-cost);
    },0);
    if($("product-summary")){
      $("product-summary").innerHTML=[
        metric("Products",String(cards.length),"VIP products are not in this list"),
        metric("With a cost",String(known.length),missing.length?missing.length+" still missing":"Every sold product has a cost"),
        metric("Order revenue",money(cards.reduce((s,p)=>s+n(p.revenue),0),c),"What customers paid, after discounts and refunds"),
        metric("Profit after supplier",money(profitTotal,c),"Order revenue minus supplier cost. Not list price.")
      ].join("");
    }
    const vip=vipPicture();
    const adOrders=Math.max(1,(state.orders||[]).filter(o=>!isVipOrder(o)&&!isRenewal(o)).length);
    let matchedSpend=0;
    const rows=cards.filter(p=>p.revenue||p.orders||p.units).map(p=>{
      const cost=p.cost!=null?p.cost:(supplierUnit(p.title)==null?null:supplierUnit(p.title)*p.units);
      const ad=spendForTitle(p.title);
      if(ad.matched) matchedSpend+=ad.spend;
      const before=cost==null?null:p.revenue-cost-ad.spend;
      const vipShare=vip.expected*(p.orders?p.orders/adOrders:0);
      const after=before==null?null:before+vipShare;
      return {p,cost,ad,before,vipShare,after};
    });
    const totalSpend=(state.ads||[]).filter(onlySelectedAccount).reduce((s,a)=>s+n(a.spend),0);
    const unassigned=Math.max(0,totalSpend-matchedSpend);
    let table=$("product-truth");
    if(!table){
      table=document.createElement("article");
      table.id="product-truth";
      table.className="card";
      const grid=$("product-grid");
      if(grid) grid.parentNode.insertBefore(table,grid);
    }
    table.innerHTML='<div class="card-head"><div><p class="kicker">AFTER ADS</p><h2>Profit by product</h2></div></div>'
      +'<p class="muted">Revenue is the money on the orders. Supplier cost uses the pack cost when you set one, otherwise the single supplier price times units. A refunded line does not keep its supplier cost. Ad spend is the spend whose campaign or ad name matches the product. Expected VIP is split across these orders and is not cash yet.</p>'
      +'<div class="table-wrap"><table class="truth-table"><thead><tr><th>Product</th><th>Revenue</th><th>Supplier</th><th>Ad spend</th><th>Before VIP</th><th>Expected VIP</th><th>After VIP</th></tr></thead><tbody>'
      +(rows.length?rows.map(r=>'<tr><td><b>'+esc(r.p.title)+'</b><small>'+r.p.orders+' orders · '+r.p.units+' units</small></td><td>'+money(r.p.revenue,c)+'</td><td>'+(r.cost==null?"Not set":money(r.cost,c))+'</td><td>'+(r.ad.matched?money(r.ad.spend,c):"—")+'</td><td>'+(r.before==null?"—":money(r.before,c))+'</td><td>'+money(r.vipShare,c)+'</td><td>'+(r.after==null?"—":money(r.after,c))+'</td></tr>').join(""):'<tr><td colspan="7" class="empty">No product sales in this range.</td></tr>')
      +(unassigned>0?'<tr><td><b>Ad spend with no product name</b></td><td></td><td></td><td>'+money(unassigned,c)+'</td><td></td><td></td><td></td></tr>':"")
      +'</tbody></table></div>';

    $("product-grid").innerHTML=cards.length?cards.map(p=>{
      const rowsCat=(state.catalog||[]).filter(r=>r.title===p.title);
      const siteVals=rowsCat.map(r=>r.website_price).filter(v=>v!=null).map(n);
      const site=siteVals.find(v=>v>0)??(siteVals.length?siteVals[0]:null);
      const unit=supplierUnit(p.title);
      const cost=p.cost!=null?p.cost:(unit==null?null:unit*p.units);
      const profit=cost==null?null:p.revenue-cost;
      const id=rowsCat[0]?.id||"";
      const tiers=(state.qtyCosts||{})[p.title]||{};
      const tierRows=Object.keys(tiers).sort((a,b)=>Number(a)-Number(b)).map(q=>'<div class="qty-line"><span>'+esc(q)+'-pack</span><b>'+money(tiers[q],c)+'</b><button type="button" class="secondary qty-remove" data-qty="'+esc(q)+'">Remove</button></div>').join("");
      return '<article class="product-card" data-title="'+esc(p.title)+'" data-product="'+esc(id)+'" data-revenue="'+p.revenue+'" data-units="'+p.units+'">'
        +'<p class="kicker">PRODUCT</p><h2>'+esc(p.title)+'</h2>'
        +'<div class="site-price"><span>What customers paid</span><b>'+money(p.revenue,c)+'</b><small>Order revenue in this range. Website price is '+(site==null?"not set":money(site,c))+' and is not used for profit.</small></div>'
        +'<div class="supplier-box"><div class="supplier-top"><span>Supplier price for 1</span><b class="supplier-readout">'+(unit==null?"Not set":money(unit,c))+'</b></div>'
        +'<input class="supplier-input" type="text" inputmode="decimal" autocomplete="off" spellcheck="false" placeholder="0.00" value="'+(unit==null?"":unit.toFixed(2))+'" '+(id?"":"disabled")+' aria-label="Supplier price for one">'
        +'<button class="primary supplier-save" type="button" '+(id?"":"disabled")+'>Save single price</button></div>'
        +'<div class="qty-box"><span>Cost by quantity</span><p>A 3-pack can cost $17.50 even if one costs $8. This is the cost of the whole pack, not a per-unit price.</p>'+tierRows
        +'<div class="qty-add-row"><input class="qty-n" inputmode="numeric" placeholder="Qty" aria-label="Pack quantity"><input class="qty-cost" inputmode="decimal" placeholder="Cost" aria-label="Pack cost"><button type="button" class="secondary qty-add">Save pack</button></div></div>'
        +'<div class="profit-pair"><div><span>Profit after supplier</span><b class="'+(profit!=null&&profit<0?"negative":"")+'">'+(profit==null?"—":money(profit,c))+'</b></div><div><span>Supplier on these orders</span><b>'+(cost==null?"Not set":money(cost,c))+'</b></div></div></article>';
    }).join(""):'<div class="empty">Sync Shopify to load products.</div>';

    $("product-grid").querySelectorAll(".product-card").forEach(card=>{
      const save=card.querySelector(".supplier-save");
      if(save) save.onclick=()=>saveSupplierCost(save);
      const add=card.querySelector(".qty-add");
      if(add) add.onclick=()=>savePack(card);
      card.querySelectorAll(".qty-remove").forEach(btn=>btn.onclick=()=>removePack(card,btn.dataset.qty));
    });
  };

  async function savePack(card){
    const title=card.dataset.title||card.querySelector("h2").textContent;
    const qty=Math.round(Number(card.querySelector(".qty-n").value));
    const cost=moneyInput(card.querySelector(".qty-cost").value);
    if(!qty || qty<1) return toast("Enter the pack quantity","bad");
    if(cost==null) return toast("Enter the pack cost","bad");
    const map=readLocalQty();
    map[title]=map[title]||{};
    map[title][qty]=cost;
    writeLocalQty(map);
    state.qtyCosts=map;
    let savedRemote=false;
    if(state.store?.id){
      const existing=(state.costRules||[]).find(r=>r.kind==="qty_cost"&&r.label===title&&Number(r.priority)===qty);
      const write=existing
        ? await sb.from("cost_rules").update({value:cost,active:true}).eq("id",existing.id)
        : await sb.from("cost_rules").insert({store_id:state.store.id,kind:"qty_cost",label:title,value:cost,priority:qty,active:true});
      savedRemote=!write.error;
      if(write.error) console.warn(write.error);
    }
    toast(savedRemote?"Pack cost saved.":"Pack cost saved on this browser.");
    renderProducts(state.store?.currency||"USD");
  }
  function removePack(card,qty){
    const title=card.dataset.title||card.querySelector("h2").textContent;
    const map=readLocalQty();
    if(map[title]) delete map[title][qty];
    writeLocalQty(map);
    state.qtyCosts=map;
    renderProducts(state.store?.currency||"USD");
  }

  function missingSpendNotes(){
    const notes=[];
    const connected=(state.integrations||[]).filter(x=>x.status==="connected" && ["meta","tiktok","google"].includes(x.provider));
    const providers=connected.length?connected.map(x=>x.provider):["meta"];
    const start=isoStart(state.range), end=storeToday();
    const days=[];
    for(let i=0;i<state.range;i++){
      const [y,m,d]=start.split("-").map(Number);
      const day=new Date(Date.UTC(y,m-1,d+i)).toISOString().slice(0,10);
      if(day<=end) days.push(day);
    }
    const orderDays=new Set((state.orders||[]).map(o=>new Intl.DateTimeFormat("en-CA",{timeZone:storeZone(),year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(o.created_at))));
    for(const provider of providers){
      const rows=(state.ads||[]).filter(a=>(a.provider||"meta")===provider);
      const silent=days.filter(day=>orderDays.has(day) && !rows.some(a=>a.day===day && n(a.spend)>0));
      if(silent.length) notes.push([provider,silent]);
    }
    return notes;
  }

  function paintChrome(){
    const c=state.store?.currency||"USD";
    const s=summary();
    const b=books(s);
    const vip=b.vip;
    const missing=supplierGap();
    const profit=b.supplierKnown?b.afterSupplier:b.productProfit;
    const chargebackHit=b.chargebacks.length?b.chargebackCash:0;
    const expected=profit+vip.cash+vip.expected-chargebackHit;
    const label=document.querySelector(".hero .label");
    if(label) label.textContent="PROFIT";
    if($("hero-profit") && shopifyLedgerReady()) $("hero-profit").textContent=money(expected,c);
    if($("hero-margin")) $("hero-margin").textContent=b.supplierKnown?"After supplier and VIP":"Supplier cost still missing";
    if($("hero-profit-order")) $("hero-profit-order").textContent=b.adOrders.length+" product orders · "+vip.orders.length+" VIP · payer "+(vip.payerRate==null?"—":pct(vip.payerRate));
    const aov=document.querySelector('#overview-metrics [data-metric="AOV"]');
    if(aov && b.adOrders.length){
      aov.querySelector("b").textContent=money(b.adRev/b.adOrders.length,c);
      aov.querySelector("small").textContent="Product orders only. VIP is not in this.";
    }
    const net=document.querySelector('#overview-metrics [data-metric="Net revenue"]');
    if(net) net.querySelector("small").textContent=b.adOrders.length+" product orders · "+vip.orders.length+" VIP kept separate";

    let banner=$("cost-banner");
    if(!banner && $("setup-banner")){
      banner=document.createElement("div");
      banner.id="cost-banner";
      banner.className="truth-banner";
      $("setup-banner").insertAdjacentElement("afterend",banner);
    }
    if(banner){
      if(!shopifyLedgerReady() || !missing.length) banner.classList.add("hidden");
      else {
        banner.classList.remove("hidden");
        banner.innerHTML='<div><b>Supplier cost is missing</b><span>'+esc(missing.slice(0,6).join(", "))+(missing.length>6?" and "+(missing.length-6)+" more":"")+' sold with no cost. Profit on the home page is before those costs. Open Products and enter the single price or the pack cost.</span></div><button class="primary small" type="button" id="cost-banner-go">Add costs</button>';
        const go=$("cost-banner-go");
        if(go) go.onclick=()=>openPage("products");
      }
    }

    const spendNotes=missingSpendNotes();
    const box=$("alerts");
    if(box && spendNotes.length){
      const extra=spendNotes.map(function(note){
        const provider=note[0], days=note[1];
        return '<div class="alert warn"><i></i><div><b>'+esc(provider)+' did not sync</b><p>Orders came in on '+esc(days.slice(0,4).join(", "))+' but that platform has no spend those days.</p></div></div>';
      }).join("");
      box.insertAdjacentHTML("afterbegin",extra);
    }
    let vipPanel=$("vip-panel");
    const subPage=$("page-subscriptions");
    if(subPage){
      if(!vipPanel){
        vipPanel=document.createElement("article");
        vipPanel.id="vip-panel";
        vipPanel.className="card";
        subPage.insertBefore(vipPanel,subPage.firstChild);
      }
      vipPanel.innerHTML='<div class="card-head"><div><p class="kicker">VIP</p><h2>Trials, bills, payer rate</h2></div></div>'
        +'<div class="metric-grid">'
        +metric("Started",String(vip.trials),"New VIP orders in this range")
        +metric("Due",String(vip.due),"Reign rebill attempts")
        +metric("Paid",String(vip.paid),"Succeeded")
        +metric("Payer rate",vip.payerRate==null?"—":pct(vip.payerRate),vip.price?money(vip.price,c)+" typical bill":"")
        +metric("Expected",money(vip.expected,c),"Not cash yet")
        +metric("VIP cash",money(vip.cash,c),vip.useReign?"Reign only":"Shopify, because Reign has no VIP charge")
        +'</div>';
    }
  }

  saveSupplierCost=async function(btn){
    const card=btn.closest(".product-card");
    const input=card.querySelector(".supplier-input");
    const cost=moneyInput(input.value);
    const title=card.dataset.title||card.querySelector("h2").textContent;
    if(!card.dataset.product) return toast("This product is not in the catalog yet","bad");
    if(cost==null) return toast("Type the supplier price","bad");
    btn.disabled=true;
    const {error}=await sb.rpc("set_supplier_cost",{p_store_id:state.store.id,p_title:title,p_cost:cost});
    btn.disabled=false;
    if(error) return toast(error.message,"bad");
    for(const row of state.catalog||[]) if(row.title===title) row.supplier_cost=cost;
    toast("Supplier price saved. Profit now uses order revenue minus this cost.");
    await loadData();
    render();
  };

  const prevRender=render;
  render=function(){
    prevRender();
    paintChrome();
  };
})();
