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
    return day>=isoStart(state.range)&&day<=rangeEnd();
  }
  function qtyStorageKey(){return "pt_qty_cost_"+(state.store?.id||"none")}
  function readLocalQty(){
    try{return JSON.parse(localStorage.getItem(qtyStorageKey())||"{}")}catch(e){return {}}
  }
  function writeLocalQty(map){localStorage.setItem(qtyStorageKey(),JSON.stringify(map))}

  async function loadTruthData(){
    state.lineItems=[];
    state.lineItemsLoaded=false;
    state.qtyCosts=readLocalQty();
    state.costRules=[];
    if(!state.store?.id) return;
    const start=zonedMidnight(isoStart(state.range));
    const narrow="product_title,variant_title,sku,quantity,gross_sales,discounts,refunds,cogs,orders!inner(id,store_id,order_name,created_at,net_revenue,gross_sales,refunds,financial_status,payment_fees,fulfillment_cost,variable_costs,cogs,is_test)";
    let res=await readAllRows(sb.from("order_items").select(narrow).eq("orders.store_id",state.store.id).gte("orders.created_at",start).order("id"));
    if(res.error){
      console.warn(res.error);
      res=await readAllRows(sb.from("order_items").select("product_title,variant_title,quantity,gross_sales,discounts,refunds,orders!inner(id,store_id,order_name,created_at,net_revenue,refunds,financial_status,is_test)").eq("orders.store_id",state.store.id).gte("orders.created_at",start).order("id"));
    }
    requireRead(res,"order line items");
    if(!res.error){state.lineItemsLoaded=true;state.lineItems=(res.data||[]).filter(li=>!truthy(li.orders?.is_test)&&inRange(li.orders?.created_at));}
    const rules=await readAllRows(sb.from("cost_rules").select("id,kind,label,value,priority,active").eq("store_id",state.store.id).eq("active",true).order("id"));
    requireRead(rules,"cost rules");
    if(!rules.error && rules.data){
      state.costRules=rules.data;
      for(const rule of rules.data){
        if(rule.kind!=="qty_cost") continue;
        const qty=Number(rule.priority)||1;
        state.qtyCosts[rule.label]=state.qtyCosts[rule.label]||{};
        state.qtyCosts[rule.label][qty]=n(rule.value);
      }
    }
    const buys=await readAllRows(sb.from("supplier_purchases").select("product_title,units,amount,status,order_name,source").eq("store_id",state.store.id).order("id"));
    requireRead(buys,"supplier costs");
    state.supplierPurchases=buys.data||[];
    await loadVipLedger();
  }

  async function loadVipLedger(){
    state.vipReady=false;
    state.vipError=null;
    state.vipItems=[];
    state.vipAds=[];
    state.vipSubs=[];
    state.vipTx=[];
    state.vipNow=new Date();
    if(!state.store?.id){ state.vipReady=true; return; }
    const id=state.store.id;
    const [items, ads, subs, tx]=await Promise.all([
      sb.from("order_items").select("product_title,gross_sales,discounts,refunds,cogs,orders!inner(order_name,customer_id,net_revenue,payment_fees,shopify_order_id,store_id)").eq("orders.store_id", id).limit(5000),
      sb.from("ad_daily").select("provider,account_id,campaign_name,day,spend,raw").eq("store_id", id).limit(5000),
      sb.from("reign_subscriptions").select("customer_id,status,product_names,billing_cycle,next_billing_at").eq("store_id", id).limit(2000),
      sb.from("reign_transactions").select("customer_id,amount_cents,outcome").eq("store_id", id).eq("amount_cents", 3999).limit(2000)
    ]);
    const err=items.error||ads.error||subs.error||tx.error;
    if(err){ console.warn(err); state.vipError=err.message||"Could not load trials"; }
    const raw=items.error?[]:(items.data||[]);
    const gidNames=new Set();
    for(const li of raw){
      const ord=li.orders||{};
      if(String(ord.shopify_order_id||"").indexOf("gid://")===0 && ord.order_name) gidNames.add(String(ord.order_name));
    }
    state.vipItems=raw.filter(li=>{
      const ord=li.orders||{};
      const gid=String(ord.shopify_order_id||"").indexOf("gid://")===0;
      if(!gid && ord.order_name && gidNames.has(String(ord.order_name))) return false;
      return true;
    }).map(li=>{
      const ord=li.orders||{};
      return {product_title:li.product_title, customer_id:ord.customer_id||"", gross_sales:li.gross_sales, discounts:li.discounts, refunds:li.refunds, cogs:li.cogs, order_net:ord.net_revenue, payment_fees:ord.payment_fees};
    });
    state.vipAds=ads.error?[]:(ads.data||[]);
    state.vipSubs=subs.error?[]:(subs.data||[]);
    state.vipTx=tx.error?[]:(tx.data||[]);
    state.vipReady=true;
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
      if(!reignSaleType(t)) return false;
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
  function ignoredCost(title){
    return /shipping protection|mystery gift|free gift|\btip\b/i.test(String(title||""));
  }
  const PRICE_LIST="PRICE LIST";
  function supplierSpend(title){
    const rows=(state.supplierPurchases||[]).filter(r=>r.product_title===title);
    const paid=rows.filter(r=>r.status==="paid");
    /* PRICE LIST rows are prices you typed, not something left to buy. */
    const estimate=rows.filter(r=>r.status==="estimate"&&r.order_name!==PRICE_LIST);
    const sum=list=>list.reduce((s,r)=>s+n(r.amount),0);
    return {
      paid:sum(paid),
      paidN:paid.length,
      paidUnits:paid.reduce((s,r)=>s+n(r.units),0),
      estimate:sum(estimate),
      estimateN:estimate.length
    };
  }
  function lineCost(item){
    const booked=n(item.cogs);
    if(booked>0.004) return booked;
    const title=item.product_title||"Product";
    const qty=packQty(item);
    const tiers=(state.qtyCosts||{})[title]||{};
    let cost=null;
    if(tiers[qty]!=null) cost=n(tiers[qty]);
    else if(qty===1){
      const unit=supplierUnit(title);
      if(unit!=null) cost=unit;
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
    for(const row of (state.lineItemsLoaded?[]:(state.products||[]))){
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
      // Allocate order-level fees and net collected revenue using each line's share of the order.
      // This preserves discounts/refunds and handles orders containing more than one product.
      const orderWeights=new Map();
      const weight=li=>Math.max(0,n(li.gross_sales)-n(li.discounts));
      for(const li of lines){const key=li.orders?.id||li.orders?.order_name;if(!key)continue;const w=orderWeights.get(key)||{total:0,lines:0};w.total+=weight(li);w.lines++;orderWeights.set(key,w);}
      for(const li of lines){
        if(vipText(li.product_title)) continue;
        const key=li.product_title||"Product";
        const g=seen.get(key)||{revenue:0,units:0,orders:new Set(),refunds:0,cost:0,costKnown:true,sawCost:false,fees:0,otherCosts:0,allocatedRevenue:0,allocatedKnown:true};
        const gross=n(li.gross_sales), disc=n(li.discounts), refunds=n(li.refunds);
        g.revenue+=gross-disc-refunds;
        const o=li.orders||{}, keyForOrder=o.id||o.order_name, weights=orderWeights.get(keyForOrder);
        if(weights && o.net_revenue!=null && o.payment_fees!=null){const fraction=weights.total>0?weight(li)/weights.total:1/weights.lines;g.allocatedRevenue+=n(o.net_revenue)*fraction;g.fees+=n(o.payment_fees)*fraction;g.otherCosts+=(n(o.fulfillment_cost)+n(o.variable_costs))*fraction;}else g.allocatedKnown=false;
        g.units+=Math.max(0,Math.round(n(li.quantity)||0));
        g.refunds+=refunds;
        if(li.orders?.order_name) g.orders.add(li.orders.order_name);
        const cost=lineCost(li);
        if(cost==null) g.costKnown=false;
        else { g.cost+=cost; g.sawCost=true; }
        seen.set(key,g);
      }
      for(const [key,g] of seen){
        const cur=map.get(key)||{title:key,orders:0,units:0,revenue:0,refunds:0};
        cur.revenue=g.revenue;
        cur.units=g.units;
        cur.orders=g.orders.size||cur.orders;
        cur.refunds=g.refunds;
        cur.cost=g.costKnown?g.cost:(g.sawCost?g.cost:null);
        cur.costPartial=!g.costKnown && g.sawCost;
        cur.allocatedRevenue=g.allocatedKnown?g.allocatedRevenue:null;
        cur.allocatedFees=g.allocatedKnown?g.fees:null;
        cur.allocatedOrderCosts=g.allocatedKnown?g.otherCosts:null;
        cur.fromOrders=true;
        map.set(key,cur);
      }
    }
    return [...map.values()].sort((a,b)=>b.revenue-a.revenue||a.title.localeCompare(b.title));
  }
  function spendForTitle(title){
    const stop=new Set(["pack","with","your","this","from","that","tool","tools","product","2027"]);
    const tokens=v=>String(v||"").toLowerCase().split(/[^a-z0-9]+/).filter(w=>w.length>3&&!stop.has(w));
    const titles=[...new Set([...(state.catalog||[]).map(x=>x.title),...(state.lineItems||[]).map(x=>x.product_title)].filter(x=>x&&!ignoredCost(x)&&!vipText(x)))].map(name=>({name,words:tokens(name)}));
    let spend=0, matched=false;
    for(const a of (state.ads||[]).filter(onlySelectedAccount)){
      const blob=new Set(tokens((a.campaign_name||"")+" "+(a.adset_name||"")+" "+(a.ad_name||"")));
      const candidates=titles.map(x=>({name:x.name,score:x.words.filter(w=>blob.has(w)).length})).filter(x=>x.score>0).sort((a,b)=>b.score-a.score);
      // Never count the same ad against multiple products. Ambiguous names stay unallocated.
      if(candidates.length && candidates[0].name===title && (candidates.length===1||candidates[0].score>candidates[1].score)){spend+=n(a.spend);matched=true;}
    }
    return {spend,matched};
  }
  function supplierGap(){
    const sold=productGroups().filter(p=>!vipText(p.title) && !ignoredCost(p.title) && (p.units>0 || p.orders>0 || p.revenue>0));
    return sold.filter(p=>{
      if(p.costPartial) return true;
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
    let supplier=0, supplierKnown=true;
    const lines=(state.lineItems||[]).filter(li=>!vipText(li.product_title)&&!ignoredCost(li.product_title)&&!isVipOrder(li.orders||{}));
    if(lines.length){
      for(const li of lines){
        const cost=lineCost(li);
        if(cost==null) supplierKnown=false;
        else supplier+=cost;
      }
    }else supplierKnown=false;
    const lined=new Set((state.lineItems||[]).map(li=>String((li.orders&&li.orders.order_name)||"")));
    for(const o of productOrders){
      if(lined.has(String(o.order_name||""))) continue;
      if(n(o.cogs)>0.004) supplier+=n(o.cogs);
    }
    const shopifyCogs=productOrders.reduce((s0,o)=>s0+n(o.cogs),0);
    const extraSupplier=Math.max(0,supplier-shopifyCogs);
    const afterSupplier=productProfit-extraSupplier;
    const chargebacks=(state.orders||[]).filter(o=>/chargeback|dispute/i.test(String(o.financial_status||"")+" "+String(o.order_name||"")));
    const chargebackCash=chargebacks.reduce((s0,o)=>s0+n(o.refunds||o.net_revenue),0);
    return {vip,productOrders,renewals,adOrders,adRev,adLeft,productProfit,supplier,supplierKnown,extraSupplier,afterSupplier,chargebacks,chargebackCash};
  }

  function expectedVipPerAdOrder(s){
    const b=books(s||summary());
    const denom=b.adOrders.length||0;
    return denom?b.vip.expected/denom:0;
  }


  renderProfit=function(s,c){
    const ready=shopifyLedgerReady();
    const b=books(s);
    const vip=b.vip;
    const included=spendByAccount(state.ads);
    const names=accountLabel(included);
    const missing=supplierGap();
    const cash=n(s.profit);
    const productAfterAds=b.adLeft;
    const productContribution=b.adOrders.reduce((s0,o)=>s0+n(o.net_revenue)-n(o.payment_fees)-n(o.cogs)-n(o.fulfillment_cost)-n(o.variable_costs),0);
    const breakEven=b.adOrders.length?(productContribution-b.extraSupplier)/b.adOrders.length:0;
    if($("profit-board")){
      $("profit-board").innerHTML=ready?[
        '<article class="profit-tile main"><p class="kicker">NET PROFIT</p><h2>After all recorded costs</h2><b class="'+(cash>=0?"positive":"negative")+'">'+money(cash,c)+'</b><small>'+money(s.collected,c)+' collected − '+money(s.adSpend,c)+' ads − '+money(s.fees,c)+' fees − '+money(s.cogs,c)+' supplier − '+money(n(s.fulfillment)+n(s.variable),c)+' other order costs − '+money(s.expenses,c)+' bills and startup costs.</small></article>',
        '<article class="profit-tile"><p class="kicker">PRODUCT ORDERS</p><h2>After ads and recorded expenses</h2><b>'+money(productAfterAds,c)+'</b><small>'+money(b.adRev,c)+' from '+b.adOrders.length+' product order'+(b.adOrders.length===1?"":"s")+' − '+money(s.adSpend,c)+' ads, fees, supplier and recorded overhead. VIP payments are excluded.</small></article>',
        '<article class="profit-tile"><p class="kicker">ALREADY IN SALES</p><h2>VIP collected</h2><b>'+money(vip.shopify,c)+'</b><small>Already inside the '+money(s.collected,c)+'. It is not added again, even if Reign has the same charge.</small></article>',
        '<article class="profit-tile"><p class="kicker">NOT IN THE PROFIT NUMBER</p><h2>Future VIP</h2><b>'+money(vip.expected,c)+'</b><small>'+(vip.payerRate==null?"No payer rate yet, so this is $0 and it is not in the profit.":pct(vip.payerRate)+" of VIP bills get paid. Shown here only. Not added to profit.")+'</small></article>'
      ].join(""):'<article class="profit-tile main"><p class="kicker">CASH PROFIT</p><h2>Sales minus ads and fees</h2><b>—</b><small>Connect Shopify to calculate this.</small></article>';
    }
    $("profit-metrics").innerHTML=[
      metric("Sales",ready?money(s.collected,c):"—","Every Shopify order, once"),
      metric("Product sales",ready?money(b.adRev,c):"—",b.adOrders.length+" product orders"),
      metric("VIP in those sales",ready?money(vip.shopify,c):"—","Not extra profit"),
      metric("Ad spend",money(s.adSpend,c),"Subtracted in full"),
      metric("Net profit",ready?money(cash,c):"—","After supplier, ads, fees and overhead",ready?(cash>=0?"good":"bad"):""),
      metric("Break-even CPA",ready?money(breakEven,c):"—","Does not change the cash profit")
    ].join("");
    const accountRows=included.map(a=>'<div class="account-profit-row"><div><b>'+esc(a.provider.toUpperCase())+'</b><span>'+esc(a.name)+'</span><small>'+esc(a.account_id)+'</small></div><strong>'+money(a.spend,c)+'</strong></div>').join("");
    if($("profit-accounts")){
      $("profit-accounts").innerHTML=included.length?('<div class="account-profit"><div><p class="kicker">AD ACCOUNTS IN THIS MARGIN</p><h2>'+esc(names)+'</h2></div><div class="account-profit-list">'+accountRows+'</div></div>'):"";
    }
    const rows=[
      ["Shopify sales",s.collected,"plus"],
      ["Product orders inside that",b.adRev,"memo"],
      ["VIP already inside that",vip.shopify,"memo"],
      ["Payment fees",-s.fees,"minus"],
      ["Ad spend",-s.adSpend,"minus"],
      [b.supplierKnown?"Supplier cost":"Supplier cost",-s.cogs,"minus"],
      ["Fulfillment and other order costs",-(n(s.fulfillment)+n(s.variable)),"minus"],
      ...expenseBreakdown(s).map(([label,amount])=>[label,-amount,"minus"]),
      ["Net profit",cash,"final"]
    ];
    if($("profit-window")) $("profit-window").textContent="Net profit uses Shopify revenue after refunds, less supplier and fulfillment costs, processing fees, ads, recurring bills, startup costs and confirmed dispute alerts. VIP already in Shopify is not added again. Missing supplier or ad data makes this provisional.";
    const max=Math.max(1,s.collected,Math.abs(cash));
    $("waterfall").innerHTML=!ready?'<div class="empty">Connect and sync Shopify before viewing profit.</div>':rows.map(r=>'<div class="water-row '+r[2]+'"><span>'+esc(r[0])+'</span><div class="water-track"><i style="width:'+Math.min(100,Math.abs(r[1])/max*100)+'%"></i></div><b>'+(r[1]<0?"−":"")+money(Math.abs(r[1]),c)+'</b></div>').join("");
    window.__truthBooks={b,s,c,breakEven,cash};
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

  let productQuery="";
  let productFilter="sold";
  let productOpen="";
  function shopHost(){
    const raw=state.store?.shop_domain || (state.integrations||[]).find(x=>x.provider==="shopify")?.external_account_id || "";
    return String(raw).replace(/^https?:\/\//,"").split("/")[0].trim();
  }
  function productImage(title){
    return (state.productImages||{})[String(title||"").trim().toLowerCase()]||"";
  }
  function ensureProductImages(){
    if(state.productImagesLoaded||state.productImagesLoading) return;
    const host=shopHost();
    if(!host){ state.productImages={}; state.productImagesLoaded=true; return; }
    state.productImagesLoading=true;
    const pages=[1,2,3].map(p=>"https://"+host+"/products.json?limit=250&page="+p);
    (async()=>{
      const map={};
      for(const pageUrl of pages){
        let json=null;
        try{ const r=await fetch(pageUrl); if(r.ok) json=await r.json(); }catch(_e){}
        if(!json){
          try{ const r=await fetch("https://corsproxy.io/?"+encodeURIComponent(pageUrl)); if(r.ok) json=await r.json(); }catch(_e){}
        }
        const products=json?.products||[];
        for(const p of products){
          const src=p.image?.src || p.images?.[0]?.src || "";
          if(src && p.title) map[String(p.title).trim().toLowerCase()]=src;
        }
        if(products.length<250) break;
      }
      state.productImages=map;
      state.productImagesLoaded=true;
      state.productImagesLoading=false;
      if($("page-products")?.classList.contains("active")) renderProducts(state.store?.currency||"USD");
    })();
  }
  function thumb(title){
    const src=productImage(title);
    const letter=esc(String(title||"?").trim().charAt(0).toUpperCase()||"?");
    return '<span class="product-ph">'+letter+(src?'<img src="'+esc(src)+'" alt="" loading="lazy">':"")+'</span>';
  }

  function skipTrialTitle(title){
    return /free|gift|shipping protection|pixel test|processor test|vip_/i.test(String(title||""));
  }
  function packField(tiers, qty){
    const v=tiers[qty];
    if(v==null || v==="") return "";
    return n(v).toFixed(2);
  }
  function allTimeVip(title){
    if(skipTrialTitle(title) || typeof PreselaVip==="undefined" || !state.vipReady || state.vipError) return null;
    const items=state.vipItems||[];
    const buyers=PreselaVip.buyerCount(items, title);
    const row=PreselaVip.productRoas(title, state.vipAds||[], items, state.vipSubs||[], state.vipTx||[], state.vipNow||new Date());
    return {buyers, row};
  }
  function rememberQty(title, qty, cost){
    const map=readLocalQty();
    map[title]=map[title]||{};
    if(cost==null) delete map[title][qty];
    else map[title][qty]=cost;
    writeLocalQty(map);
    state.qtyCosts=state.qtyCosts||{};
    const cur=Object.assign({}, state.qtyCosts[title]||{});
    if(cost==null) delete cur[qty];
    else cur[qty]=cost;
    state.qtyCosts[title]=cur;
  }
  /* A typed cost is saved as a price in the supplier list. The database builds the cost table from that list,
     so the price reaches every device and a later supplier import cannot wipe it. Returns what the app now uses. */
  async function persistQty(title, qty, cost){
    const id=state.store?.id;
    if(!id) throw new Error("Sign in first");
    const mine=q=>q.eq("store_id",id).eq("product_title",title).eq("units",qty).eq("status","estimate");
    const must=res=>{if(res.error) throw new Error(res.error.message); return res.data||[]};
    if(cost==null) must(await mine(sb.from("supplier_purchases").delete()).eq("order_name",PRICE_LIST).select("id"));
    else{
      const changed=must(await mine(sb.from("supplier_purchases").update({amount:cost})).select("id,order_name"));
      if(!changed.some(r=>r.order_name===PRICE_LIST)){
        const added=must(await sb.from("supplier_purchases").insert({store_id:id, order_name:PRICE_LIST, product_title:title, units:qty, amount:cost, status:"estimate", source:"Typed in the app", reference:"price-list:"+title+":x"+qty}).select("id"));
        if(!added.length) throw new Error("The cost was not saved");
      }
      if(qty===1) must(await sb.from("products").update({supplier_cost:cost, updated_at:new Date().toISOString()}).eq("store_id",id).eq("title",title).select("id"));
    }
    const rules=must(await sb.from("cost_rules").select("id,kind,label,value,priority,active").eq("store_id",id).eq("active",true).order("id"));
    state.costRules=rules;
    const rule=rules.find(x=>x.kind==="qty_cost"&&x.label===title&&Number(x.priority)===qty);
    const now=rule?n(rule.value):null;
    rememberQty(title, qty, now);
    if(cost!=null&&now==null) throw new Error("The cost was not saved");
    return now;
  }
  async function saveCosts(title, jobs, btn){
    const old=btn?.textContent;
    if(btn){btn.disabled=true; btn.textContent="Saving…"}
    const receipts=[];
    try{
      for(const [qty,cost] of jobs){
        const used=await persistQty(title, qty, cost);
        if(used!=null && (cost==null || Math.abs(used-cost)>0.005)) receipts.push(qty+" unit"+(qty===1?"":"s")+" stays "+money(used,state.store?.currency||"USD"));
      }
      await loadData(); render();
      toast(receipts.length?"Saved. "+receipts.join(", ")+", because you have real receipts for that.":"Saved on all your devices.");
    }catch(err){
      if(btn){btn.disabled=false; btn.textContent=old}
      toast("Not saved: "+(err.message||"try again"),"bad");
    }
  }

  renderProducts=function(c){
    ensureProductImages();
    $("product-truth")?.remove();
    const all=productGroups().filter(p=>!vipText(p.title));
    const missing=supplierGap();
    const known=all.filter(p=>p.cost!=null || supplierUnit(p.title)!=null);
    const profitTotal=all.reduce((s,p)=>{
      const cost=p.cost!=null?p.cost:(supplierUnit(p.title)==null?null:supplierUnit(p.title)*p.units);
      if(cost==null) return s;
      return s+(p.revenue-cost);
    },0);
    if($("product-summary")){
      $("product-summary").innerHTML=[
        metric("Products",String(all.length),"Click one to edit the supplier price"),
        metric("With a cost",String(known.length),missing.length?missing.length+" still missing":"Every sold product has a cost"),
        metric("Order revenue",money(all.reduce((s,p)=>s+n(p.revenue),0),c),"What customers paid"),
        metric("Profit after supplier",money(profitTotal,c),"Order revenue minus supplier cost")
      ].join("");
    }
    let vipNote=$("product-vip-note");
    if(!vipNote && $("product-summary")){
      vipNote=document.createElement("p");
      vipNote.id="product-vip-note";
      vipNote.className="vip-note";
      $("product-summary").insertAdjacentElement("afterend", vipNote);
    }
    if(vipNote) vipNote.textContent="Buyers, finished trials, paid $39.99, and ROAS with VIP use every order, not the dates selected above.";
    const vip=vipPicture();
    const adOrders=Math.max(1,(state.orders||[]).filter(o=>!isVipOrder(o)&&!isRenewal(o)).length);
    const q=productQuery.trim().toLowerCase();
    let cards=all.filter(p=>!q || String(p.title).toLowerCase().includes(q));
    if(productFilter==="sold") cards=cards.filter(p=>p.revenue||p.orders||p.units);
    if(productFilter==="missing") cards=cards.filter(p=>p.cost==null && supplierUnit(p.title)==null);
    if(!productOpen || !all.some(p=>p.title===productOpen)) productOpen=cards[0]?.title||"";
    const grid=$("product-grid");
    if(grid){
      grid.innerHTML=cards.length?cards.map(p=>{
        const unit=supplierUnit(p.title);
        const cost=p.cost!=null?p.cost:(unit==null?null:unit*p.units);
        const profit=cost==null?null:p.revenue-cost;
        const info=allTimeVip(p.title);
        const vipSmall=info?'<small>'+esc(info.buyers+" buyers · "+info.row.vip.finished+" finished the 10-day trial · "+info.row.vip.paid+" paid $39.99 · "+(info.row.spend?info.row.roas.toFixed(2)+"× with VIP":"no matched ad spend"))+'</small>':"";
        return '<button type="button" class="product-row'+(p.title===productOpen?" active":"")+'" data-title="'+esc(p.title)+'">'
          +thumb(p.title)
          +'<span class="product-row-copy"><b>'+esc(p.title)+'</b><small>'+p.orders+' orders · '+p.units+' units'+(unit==null?" · no supplier price":"")+'</small>'+vipSmall+'</span>'
          +'<strong class="'+(profit!=null&&profit<0?"negative":"")+'">'+(profit==null?"Not set":money(profit,c))+'</strong></button>';
      }).join(""):'<div class="empty">'+(q?"No products match that search.":(productFilter==="sold"?"Nothing sold in this range. Switch to All to set prices ahead of time.":"No products yet."))+'</div>';
      grid.querySelectorAll(".product-row").forEach(btn=>{
        btn.onclick=()=>{ productOpen=btn.dataset.title; renderProducts(c); };
      });
      grid.querySelectorAll("img").forEach(img=>{ img.onerror=()=>img.remove(); });
    }
    const detail=$("product-detail");
    const p=all.find(x=>x.title===productOpen);
    if(!detail) return;
    if(!p){
      detail.innerHTML='<p class="kicker">PRODUCT</p><h2>Pick a product</h2><p class="muted">Search on the left, then click a product. The supplier price and pack cost are edited here.</p>';
      return;
    }
    const rowsCat=(state.catalog||[]).filter(r=>r.title===p.title);
    const siteVals=rowsCat.map(r=>r.website_price).filter(v=>v!=null).map(n);
    const site=siteVals.find(v=>v>0)??(siteVals.length?siteVals[0]:null);
    const unit=supplierUnit(p.title);
    const cost=p.cost!=null?p.cost:(unit==null?null:unit*p.units);
    const profit=cost==null?null:p.revenue-cost;
    const id=rowsCat[0]?.id||"";
    const tiers=(state.qtyCosts||{})[p.title]||{};
    const tierRows=Object.keys(tiers).map(Number).filter(q=>q>3 && tiers[q]!=null).sort((a,b)=>a-b).map(q=>'<div class="qty-line"><span>'+q+'-pack</span><b>'+money(tiers[q],c)+'</b><button type="button" class="secondary qty-remove" data-qty="'+q+'">Remove</button></div>').join("");
    const unitFields=[1,2,3].map(q=>'<label>'+q+" "+(q===1?"unit":"units")+'<input class="unit-cost" data-qty="'+q+'" inputmode="decimal" autocomplete="off" placeholder="Not set" value="'+esc(packField(tiers,q))+'"></label>').join("");
    const ad=spendForTitle(p.title);
    const beforeAds=p.allocatedRevenue!=null&&p.allocatedFees!=null&&cost!=null&&!p.costPartial?p.allocatedRevenue-cost-p.allocatedFees-n(p.allocatedOrderCosts):null;
    const afterAds=beforeAds!=null&&ad.matched?beforeAds-ad.spend:null;
    const spent=supplierSpend(p.title);
    const vipShare=vip.expected*(p.orders?p.orders/adOrders:0);
    const info=allTimeVip(p.title);
    let trialHtml="";
    if(!skipTrialTitle(p.title)){
      if(!state.vipReady) trialHtml='<p class="vip-note">Trial and VIP numbers are still loading.</p>';
      else if(state.vipError) trialHtml='<p class="vip-note">Trial numbers did not load. Refresh and try again.</p>';
      else trialHtml='<p class="vip-note">All orders, not just the dates selected above. Finished means the Reign 10-day trial is over. Paid means that subscription collected $39.99. ROAS adds that cash to Shopify sales for this product and divides by its ads. It is not the ad platform ROAS, and the separate Shopify VIP charge is not added again.</p>'
        +'<div class="mini-grid"><div class="mini-stat"><span>Buyers</span><b>'+info.buyers+'</b></div><div class="mini-stat"><span>Finished 10-day trial</span><b>'+info.row.vip.finished+'</b></div><div class="mini-stat"><span>Paid $39.99</span><b>'+info.row.vip.paid+'</b></div><div class="mini-stat"><span>ROAS with VIP</span><b>'+(info.row.spend?info.row.roas.toFixed(2)+"×":"—")+'</b></div></div>';
    }
    detail.innerHTML='<article class="product-card" data-title="'+esc(p.title)+'" data-product="'+esc(id)+'" data-revenue="'+p.revenue+'" data-units="'+p.units+'">'
      +'<div class="product-detail-head">'+thumb(p.title)+'<div><p class="kicker">PRODUCT</p><h2>'+esc(p.title)+'</h2></div></div>'
      +trialHtml
      +'<div class="mini-grid"><div class="mini-stat"><span>Revenue</span><b>'+money(p.revenue,c)+'</b></div><div class="mini-stat"><span>Orders</span><b>'+p.orders+'</b></div><div class="mini-stat"><span>Units</span><b>'+p.units+'</b></div><div class="mini-stat"><span>Website price</span><b>'+(site==null?"Not set":money(site,c))+'</b></div></div>'
      +'<div class="supplier-box"><div class="supplier-top"><span>Supplier price for 1</span><b class="supplier-readout">'+(unit==null?"Not set":money(unit,c))+'</b></div>'
      +'<input class="supplier-input" type="text" inputmode="decimal" autocomplete="off" spellcheck="false" placeholder="0.00" value="'+(unit==null?"":unit.toFixed(2))+'" '+(id?"":"disabled")+' aria-label="Supplier price for one">'
      +'<button class="primary supplier-save" type="button" '+(id?"":"disabled")+'>Save price</button></div>'
      +'<div class="mini-grid"><div class="mini-stat"><span>Spent so far</span><b>'+money(spent.paid,c)+'</b></div><div class="mini-stat"><span>Buys</span><b>'+spent.paidN+'</b></div><div class="mini-stat"><span>Units bought</span><b>'+spent.paidUnits+'</b></div><div class="mini-stat"><span>Still to buy</span><b>'+(spent.estimateN?money(spent.estimate,c):"—")+'</b></div></div>'
      +'<div class="qty-box"><span>Cost per 1, 2 and 3 units</span><p>Leave a size blank when you do not have that price. A 3-pack is not three times the 1-pack. Orders you already bought keep the real receipt.</p>'
      +'<div class="unit-costs">'+unitFields+'</div><button type="button" class="primary unit-save">Save 1, 2 and 3</button>'+tierRows
      +'<div class="qty-add-row"><input class="qty-n" inputmode="numeric" placeholder="Other qty"><input class="qty-cost" inputmode="decimal" placeholder="Cost"><button type="button" class="secondary qty-add">Save pack</button></div></div>'
      +'<div class="profit-pair"><div><span>Profit after supplier</span><b class="'+(profit!=null&&profit<0?"negative":"")+'">'+(profit==null?"—":money(profit,c))+'</b></div><div><span>Supplier on these orders</span><b>'+(cost==null?"Not set":money(cost,c))+'</b></div></div>'
      +'<div class="mini-grid"><div class="mini-stat"><span>Allocated processing fees</span><b>'+(p.allocatedFees==null?"—":money(p.allocatedFees,c))+'</b></div><div class="mini-stat"><span>Contribution before ads</span><b>'+(beforeAds==null?"Incomplete":money(beforeAds,c))+'</b></div><div class="mini-stat"><span>Matched ad spend</span><b>'+(ad.matched?money(ad.spend,c):"Unallocated")+'</b></div><div class="mini-stat"><span>Est. contribution after matched ads</span><b>'+(afterAds==null?"Incomplete":money(afterAds,c))+'</b></div></div><p class="muted">Product contribution allocates actual order revenue and fees by line share. Ad matching is name-based; unmatched ads, store overhead and startup costs remain in store-level net profit.</p>'
      +'<div class="mini-grid"><div class="mini-stat"><span>Expected VIP (not collected)</span><b>'+money(vipShare,c)+'</b></div></div>'
      +'</article>';
    detail.querySelectorAll("img").forEach(img=>{ img.onerror=()=>img.remove(); });
    const card=detail.querySelector(".product-card");
    const save=card?.querySelector(".supplier-save");
    if(save) save.onclick=()=>saveSupplierCost(save);
    const unitsBtn=card?.querySelector(".unit-save");
    if(unitsBtn) unitsBtn.onclick=()=>saveUnitCosts(card);
    const add=card?.querySelector(".qty-add");
    if(add) add.onclick=()=>savePack(card);
    card?.querySelectorAll(".qty-remove").forEach(btn=>btn.onclick=()=>removePack(card,btn.dataset.qty));
  };

  async function saveUnitCosts(card){
    const title=card.dataset.title||card.querySelector("h2").textContent;
    const jobs=[];
    for(const input of card.querySelectorAll(".unit-cost")){
      const qty=Number(input.dataset.qty);
      const raw=input.value.trim();
      if(!raw){ jobs.push([qty, null]); continue; }
      const cost=moneyInput(raw);
      if(cost==null || cost<0) return toast("Enter the cost for "+qty+" unit"+(qty===1?"":"s"),"bad");
      jobs.push([qty, cost]);
    }
    const had=qty=>{const x=(state.costRules||[]).find(r=>r.kind==="qty_cost"&&r.label===title&&Number(r.priority)===qty);return x?n(x.value):null};
    const changes=jobs.filter(([qty,cost])=>cost==null?had(qty)!=null:had(qty)==null||Math.abs(had(qty)-cost)>0.005);
    if(!changes.length) return toast("Nothing changed");
    await saveCosts(title, changes, card.querySelector(".unit-save"));
  }
  async function savePack(card){
    const title=card.dataset.title||card.querySelector("h2").textContent;
    const qty=Math.round(Number(card.querySelector(".qty-n").value));
    const cost=moneyInput(card.querySelector(".qty-cost").value);
    if(!qty || qty<1) return toast("Enter the pack quantity","bad");
    if(cost==null) return toast("Enter the pack cost","bad");
    await saveCosts(title, [[qty,cost]], card.querySelector(".qty-add"));
  }
  async function removePack(card,qty){
    const title=card.dataset.title||card.querySelector("h2").textContent;
    await saveCosts(title, [[Number(qty),null]], card.querySelector('.qty-remove[data-qty="'+qty+'"]'));
  }

  function missingSpendNotes(){
    const notes=[];
    const connected=(state.integrations||[]).filter(x=>x.status==="connected" && ["meta","tiktok","google"].includes(x.provider));
    const providers=connected.length?connected.map(x=>x.provider):["meta"];
    const start=isoStart(state.range), end=rangeEnd();
    const orderDays=new Set((state.orders||[]).map(o=>new Intl.DateTimeFormat("en-CA",{timeZone:storeZone(),year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(o.created_at))));
    const days=[...orderDays].filter(day=>day>=start&&day<=end).sort();
    for(const provider of providers){
      const rows=(state.ads||[]).filter(a=>(a.provider||"meta")===provider);
      const silent=days.filter(day=>orderDays.has(day) && !rows.some(a=>a.day===day && n(a.spend)>0));
      if(silent.length) notes.push([provider,silent]);
    }
    return notes;
  }

  function taxKey(){ return "pt-tax:"+(state.store&&state.store.id||"local"); }
  function readTax(){
    try{
      const saved=JSON.parse(localStorage.getItem(taxKey())||"null")||{};
      return {enabled:!!saved.enabled, country:saved.country||"United States", region:saved.region||"", llc:saved.llc??"", state:saved.state??""};
    }catch(e){ return {enabled:false, country:"United States", region:"", llc:"", state:""}; }
  }
  function taxRateOf(t){
    if(!t||!t.enabled) return 0;
    const llc=Math.max(0, Number(t.llc)||0);
    const region=Math.max(0, Number(t.state)||0);
    return Math.min(0.8, (llc+region)/100);
  }
  let taxFilled="";
  function fillTaxForm(){
    const id=state.store&&state.store.id||"";
    const form=$("tax-form");
    if(!form||!id||taxFilled===id) return;
    taxFilled=id;
    const t=readTax();
    $("tax-enabled").checked=t.enabled;
    $("tax-country").value=t.country;
    $("tax-region").value=t.region;
    $("tax-llc").value=t.llc;
    $("tax-state").value=t.state;
  }
  function zonedStamp(iso){
    const parts=new Intl.DateTimeFormat("en-US",{timeZone:storeZone(),year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",hourCycle:"h23"}).formatToParts(new Date(iso));
    const get=type=>parts.find(p=>p.type===type)?.value||"";
    return {day:get("year")+"-"+get("month")+"-"+get("day"), hour:Number(get("hour"))||0};
  }
  function shortDay(day){
    const months=["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
    const parts=String(day||"").slice(0,10).split("-");
    const month=months[Number(parts[1])-1]||"";
    return month+" "+Number(parts[2]||0);
  }
  function salesSeries(){
    const end=rangeEnd();
    const start=state.range===YESTERDAY?end:isoStart(Math.min(Math.max(state.range,1),3650));
    const byDay=Object.fromEntries((state.daily||[]).map(row=>[String(row.day).slice(0,10), n(row.net_revenue)]));
    for(const order of state.orders||[]){
      const day=orderDay(order);
      if(!day) continue;
      if(!byDay["__orders__"+day]){ byDay["__orders__"+day]=1; byDay[day]=0; }
      byDay[day]+=shopifySales(order);
    }
    const days=[];
    for(let day=start; day<=end; day=shiftDate(day,1)) days.push({day, value:byDay[day]||0});
    if(days.length<=45) return days.map(row=>({label:shortDay(row.day), value:row.value}));
    const grouped=[];
    const size=days.length<=140?7:30;
    for(let i=0;i<days.length;i+=size){
      const chunk=days.slice(i,i+size);
      grouped.push({label:shortDay(chunk[0].day), value:chunk.reduce((sum,row)=>sum+row.value,0)});
    }
    return grouped;
  }
  function salesChart(currency, hourly){
    let points=[];
    if(hourly){
      const values=Array(24).fill(0);
      (state.orders||[]).forEach(o=>{
        if(!o.created_at) return;
        const stamp=zonedStamp(o.created_at);
        if(stamp.hour>=0 && stamp.hour<24) values[stamp.hour]+=shopifySales(o);
      });
      const nowHour=state.range===YESTERDAY?23:zonedStamp(new Date().toISOString()).hour;
      points=values.slice(0, Math.max(1, nowHour+1)).map((value,hour)=>({label:hour===0?"12a":hour<12?hour+"a":hour===12?"12p":(hour-12)+"p", value}));
    }else points=salesSeries();
    if(!points.length || points.every(point=>point.value<=0)) return '<div class="empty">No sales in this range yet.</div>';
    const w=360,h=190,left=36,right=10,top=16,bottom=28;
    const max=Math.max(1,...points.map(point=>point.value));
    const xAt=i=>points.length<=1? (left+w-right)/2 : left+i/(points.length-1)*(w-left-right);
    const yAt=v=>top+(1-v/max)*(h-top-bottom);
    const line=points.map((point,i)=>xAt(i).toFixed(1)+","+yAt(point.value).toFixed(1)).join(" ");
    const area=line+" "+xAt(points.length-1).toFixed(1)+","+(h-bottom)+" "+xAt(0).toFixed(1)+","+(h-bottom);
    const dots=points.map((point,i)=>point.value>0?'<circle cx="'+xAt(i).toFixed(1)+'" cy="'+yAt(point.value).toFixed(1)+'" r="3.2"><title>'+esc(point.label)+" · "+money(point.value,currency)+'</title></circle>':"").join("");
    const marks=[0, Math.floor((points.length-1)/2), points.length-1].filter((v,i,arr)=>arr.indexOf(v)===i);
    const axis=marks.map(i=>'<text x="'+xAt(i).toFixed(1)+'" y="'+(h-8)+'" text-anchor="'+(i===0?"start":i===points.length-1?"end":"middle")+'">'+esc(points[i].label)+'</text>').join("");
    const peak=points.reduce((best,point)=>point.value>best.value?point:best, points[0]);
    return '<svg class="sales-line" viewBox="0 0 '+w+' '+h+'" role="img" aria-label="Sales chart">'
      +'<defs><linearGradient id="sales-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7eb6ff" stop-opacity=".35"/><stop offset="1" stop-color="#7eb6ff" stop-opacity="0"/></linearGradient></defs>'
      +'<line x1="'+left+'" y1="'+(h-bottom)+'" x2="'+(w-right)+'" y2="'+(h-bottom)+'" stroke="#243041"></line>'
      +'<text class="axis-max" x="4" y="16">'+esc(money(max,currency))+'</text>'
      +'<polygon points="'+area+'" fill="url(#sales-fill)"></polygon>'
      +'<polyline points="'+line+'" fill="none" stroke="#8ec2ff" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"></polyline>'
      +dots+axis+'</svg><p class="chart-note">Highest '+esc(peak.label)+' · '+money(peak.value,currency)+'</p>';
  }
  function expenseBreakdown(s){
    const start=isoStart(state.range), end=rangeEnd();
    const inRange=(state.expenses||[]).filter(x=>x.day>=start&&x.day<=end);
    const startup=inRange.filter(x=>x.category==="startup").reduce((total,x)=>total+n(x.amount),0);
    const alerts=inRange.filter(x=>x.category==="dispute_alert").reduce((total,x)=>total+n(x.amount),0);
    return [["Startup costs",startup],["Confirmed dispute-alert fees",alerts],["Recurring bills and other expenses",n(s.expenses)-startup-alerts]];
  }
  function paintChrome(){
    const c=state.store?.currency||"USD";
    const s=summary();
    const b=books(s);
    const vip=b.vip;
    const missing=supplierGap();
    const label=document.querySelector(".hero .label");
    if(label) label.textContent="NET PROFIT";
    const honest=n(s.profit);
    const hero=$("hero-profit");
    if(hero && shopifyLedgerReady()){
      hero.textContent=money(honest,c);
      hero.className="hero-value "+(honest>=0?"positive":"negative");
    }
    if($("hero-margin")) $("hero-margin").textContent=money(s.collected,c)+" sales − "+money(s.adSpend,c)+" ads − "+money(s.fees,c)+" fees − "+money(s.cogs,c)+" supplier − "+money(n(s.fulfillment)+n(s.variable)+n(s.expenses),c)+" other costs";
    const refunds=n(s.refunds);
    const tax=readTax();
    const rate=taxRateOf(tax);
    const taxCash=honest>0?honest*rate:0;
    const afterTax=honest-taxCash;
    const margin=s.collected?honest/s.collected:0;
    fillTaxForm();
    const preview=$("tax-preview");
    if(preview){
      const where=[tax.region, tax.country].filter(Boolean).join(", ");
      preview.textContent=rate
        ? "Estimate is "+(rate*100).toFixed(2)+"% for "+(where||"this business")+". On this range that is "+money(taxCash,c)+" and leaves "+money(afterTax,c)+"."
        : "Tax estimate is off. Net profit remains before estimated income tax.";
    }
    const explain=$("margin-explain");
    if(explain){
      const line=(name,value,note)=>'<div class="margin-line"><span>'+name+'</span><b>'+value+'</b><small>'+note+'</small></div>';
      explain.innerHTML=[
        line("Sales", money(s.collected,c), "Shopify sales in this range."),
        refunds>0.004?line("Refunds", money(refunds,c), "Already taken out of sales. They are not profit and they are not a cost you still have."):"",
        line("Ad spend", money(s.adSpend,c), "Every connected ad account in this range."),
        line("Card fees", money(s.fees,c), "Shopify's fee, or the processor rate on Expenses."),
        line("Supplier", money(s.cogs,c), missing.length?"Known booked costs only. "+missing.length+" products still have no price.":"Paid costs and recorded estimates for outstanding orders."),
        line("Fulfillment and other order costs",money(n(s.fulfillment)+n(s.variable),c),"Recorded costs; alert fees are not per-order charges."),
        ...expenseBreakdown(s).map(([label,amount])=>line(label,money(amount,c),"Included on the recorded expense date.")),
        line("Net profit", money(honest,c), "Revenue after all recorded costs."),
        line("Margin", pct(margin), "Net profit divided by revenue."),
        rate?line("After tax", money(afterTax,c), money(taxCash,c)+" estimated. Nothing is taxed when contribution is negative."):line("Tax", "Off", "Add an LLC or state percent on the Tax tab. It will not change the sales number.")
      ].join("");
    }
    if($("hero-profit-order")) $("hero-profit-order").textContent=Math.round(n(s.orders))+" orders · "+pct(margin)+" margin after all recorded costs.";
    if($("profit-health")){
      $("profit-health").textContent=missing.length?"Missing a few costs":(honest>=0?"In the green":"Losing");
      $("profit-health").className=honest<0?"negative":"positive";
    }
    const healthSmall=document.querySelector(".profit-health small");
    if(healthSmall) healthSmall.textContent=missing.length?"Known supplier cost is already subtracted. "+missing.length+" products still have no price.":"Revenue after all recorded costs, including recurring bills and startup expenses.";
    const today=storeToday();
    const monthStart=today.slice(0,8)+"01";
    const monthName=new Intl.DateTimeFormat("en-US",{month:"long",timeZone:"UTC"}).format(new Date(monthStart+"T12:00:00Z"));
    const monthRows=(state.dailyAll||[]).filter(d=>d.day>=monthStart&&d.day<=today);
    const month=summary(monthRows);
    let board=$("month-board");
    const heroEl=document.querySelector("#page-overview .hero");
    if(!board && heroEl){
      board=document.createElement("div");
      board.id="month-board";
      board.className="month-board";
      heroEl.before(board);
    }
    const yday=shiftDate(today,-1);
    const ySum=summary((state.dailyAll||[]).filter(d=>d.day===yday));
    const salesMove=deltaText(s.collected, ySum.collected);
    const orderCount=Math.round(n(s.orders));
    if(board){
      const expenses=n(s.adSpend)+n(s.fees)+n(s.cogs)+n(s.fulfillment)+n(s.variable)+n(s.expenses);
      const profitMove=deltaText(honest, n(ySum.profit));
      const profitClass=profitMove.startsWith("-")?"down":"up";
      const salesClass=String(salesMove).startsWith("-")?"down":"up";
      board.className="simple";
      board.innerHTML=
        '<div class="simple-profit"><span>Profit</span><b class="'+(honest>=0?"positive":"negative")+'">'+money(honest,c)+'</b>'
        +'<p><em class="'+profitClass+'">'+esc(profitMove)+'</em> vs yesterday · '+pct(margin)+' margin</p>'
        +'<small>Revenue after all recorded costs.'+(missing.length?" "+missing.length+" products still have no price.":"")+'</small></div>'
        +'<div class="simple-stats">'
        +'<article><span>Revenue</span><b>'+money(s.collected,c)+'</b><small>'+orderCount+' order'+(orderCount===1?"":"s")+' · <em class="'+salesClass+'">'+esc(salesMove)+'</em> vs yesterday</small></article>'
        +'<article><span>Expenses</span><b>'+money(expenses,c)+'</b><small>'+money(s.adSpend,c)+' ads · '+money(s.fees,c)+' card fees · '+money(s.cogs,c)+' supplier · '+money(n(s.fulfillment)+n(s.variable)+n(s.expenses),c)+' other costs</small></article>'
        +'<article><span>Refunds</span><b>'+money(refunds,c)+'</b><small>'+(refunds>0.004?"Already taken out of revenue":"No refunds in this range")+'</small></article>'
        +'</div>'
        +'<p class="simple-month">'+esc(monthName)+' so far <b>'+money(month.collected,c)+'</b> revenue · '+Math.round(n(month.orders))+' orders · net profit <b>'+money(month.profit,c)+'</b>'
        +(rate?' · after tax <b>'+money(afterTax,c)+'</b>':'')+'</p>'
        +projectedSpendHtml(c);
    }
    const chartCard=document.querySelector("#page-overview .chart-card");
    if(chartCard){
      const title=chartCard.querySelector("h2");
      const legend=chartCard.querySelector(".legend");
      const hourly=Number(state.range)<=1;
      if(title) title.textContent=hourly?"Sales through the day":"Sales through the range";
      if(legend) legend.textContent=hourly?"Each peak is an hour when orders came in":"Each point is one day";
      const target=$("trend-chart");
      if(target) target.innerHTML=salesChart(c, hourly);
    }
    const spendMetric=document.querySelector('#overview-metrics [data-metric="Ad spend"]');
    if(spendMetric) spendMetric.querySelector("small").textContent="Subtracted in full from sales";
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
        banner.innerHTML='<div><b>A few products still have no price</b><span>'+esc(missing.slice(0,6).join(", "))+(missing.length>6?" and "+(missing.length-6)+" more":"")+' . Profit already takes out the supplier cost we have. These are not in the number yet.</span></div><button class="primary small" type="button" id="cost-banner-go">Add costs</button>';
        const go=$("cost-banner-go");
        if(go) go.onclick=()=>openPage("products");
      }
    }

    const spendNotes=missingSpendNotes();
    for(const x of (state.integrations||[]).filter(x=>["meta","tiktok","google"].includes(x.provider)&&x.status==="needs_credentials")){const el=$("alerts");if(el)el.insertAdjacentHTML("afterbegin",'<div class="alert warn"><i></i><div><b>'+esc(x.provider.toUpperCase())+' needs reconnection</b><p>Ad spend may be missing. The profit number is provisional until the account is synced.</p></div></div>');}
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
    await saveCosts(title, [[1,cost]], btn);
  };

  const productSearch=$("product-search");
  if(productSearch){
    productSearch.addEventListener("input", ()=>{
      productQuery=productSearch.value;
      const caret=productSearch.selectionStart;
      renderProducts(state.store?.currency||"USD");
      productSearch.focus();
      try{ productSearch.setSelectionRange(caret, caret); }catch(_e){}
    });
  }
  document.querySelectorAll("#product-filters button").forEach(btn=>{
    btn.addEventListener("click", ()=>{
      productFilter=btn.dataset.filter||"sold";
      document.querySelectorAll("#product-filters button").forEach(b=>b.classList.toggle("active", b===btn));
      renderProducts(state.store?.currency||"USD");
    });
  });

  function orderDay(o){
    if(!o?.created_at) return "";
    return new Intl.DateTimeFormat("en-CA",{timeZone:storeZone(),year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(o.created_at));
  }
  function shopifySales(o){
    if(o.gross_sales==null) return n(o.net_revenue);
    return Math.max(0, n(o.gross_sales)-n(o.discounts)+n(o.shipping_revenue));
  }
  // The canonical daily ledger already deducts refunds, booked COGS, fulfillment, processing, variable costs, ads and overhead exactly once.

  document.querySelectorAll("#settings-tabs button").forEach(btn=>{
    btn.addEventListener("click", ()=>{
      document.body.dataset.settingsTab=btn.dataset.tab||"connections";
      document.querySelectorAll("#settings-tabs button").forEach(b=>b.classList.toggle("active", b===btn));
    });
  });
  document.body.dataset.settingsTab="connections";
  const taxForm=$("tax-form");
  if(taxForm){
    taxForm.addEventListener("submit", (e)=>{
      e.preventDefault();
      const next={
        enabled:!!$("tax-enabled").checked,
        country:$("tax-country").value.trim()||"United States",
        region:$("tax-region").value.trim(),
        llc:$("tax-llc").value,
        state:$("tax-state").value
      };
      localStorage.setItem(taxKey(), JSON.stringify(next));
      taxFilled=state.store&&state.store.id||"saved";
      toast("Tax estimate saved");
      render();
    });
  }

  function dollars(v,c){
    return money(Math.round(n(v)),c).replace(/\.00$/,"");
  }
  function metaProjection(){
    if(typeof PreselaVip==="undefined" || !PreselaVip.projectMetaSpend || !state.vipReady) return null;
    return PreselaVip.projectMetaSpend(state.vipAds||[]);
  }
  function projectedSpendHtml(c){
    const projection=metaProjection();
    if(!projection || !projection.count) return "";
    return '<p class="simple-project"><span>Projected Meta today</span><b>'+dollars(projection.low,c)+"–"+dollars(projection.high,c)+'</b><small>'
      +projection.count+" campaign"+(projection.count===1?"":"s")+" still on · about "+dollars(projection.budget,c)+" if they hit the budgets. On a $50 budget Meta says about $47.50 to $87.50.</small></p>";
  }
  function paintProjectedSpend(){
    const box=$("projected-spend");
    if(!box) return;
    const c=state.store?.currency||"USD";
    const projection=metaProjection();
    if(!state.vipReady){
      box.innerHTML='<p class="muted">Loading the campaigns that are still on.</p>';
      return;
    }
    if(!projection || !projection.count){
      box.innerHTML='<p class="muted">No Meta campaign spent on the latest day, so there is nothing to project.</p>';
      return;
    }
    box.innerHTML='<div class="project-hero"><span>Projected Meta today</span><b>'+dollars(projection.low,c)+"–"+dollars(projection.high,c)+'</b><small>'
      +projection.count+" campaign"+(projection.count===1?"":"s")+" still on · about "+dollars(projection.budget,c)+" if they hit the budgets. On a $50 budget Meta says about $47.50 to $87.50.</small></div>"
      +'<details class="project-list"><summary>Campaign budgets</summary><div class="table-wrap"><table><thead><tr><th>Campaign still on</th><th>Daily budget</th><th>Meta low</th><th>Meta high</th></tr></thead><tbody>'
      +projection.campaigns.map(row=>{
        const how=row.source==="name"?"in the name":"guessed from the last week";
        return '<tr><td><b>'+esc(row.name)+'</b></td><td>'+money(row.budget,c)+'<small>'+how+'</small></td><td>'+money(row.low,c)+'</td><td>'+money(row.high,c)+'</td></tr>';
      }).join("")
      +'</tbody></table></div></details>';
  }

  function paintOffCampaigns(){
    const box=$("off-campaigns");
    if(!box) return;
    const c=state.store?.currency||"USD";
    if(typeof PreselaVip==="undefined"){
      box.innerHTML='<p class="muted">VIP math did not load.</p>';
      return;
    }
    if(!state.vipReady){
      box.innerHTML='<p class="muted">Checking turned-off campaigns…</p>';
      return;
    }
    if(state.vipError){
      box.innerHTML='<p class="muted">Could not load the campaign check. Refresh and try again.</p>';
      return;
    }
    const rows=PreselaVip.offProfitable(state.vipAds||[], state.vipItems||[], state.vipSubs||[], state.vipTx||[], state.vipNow||new Date());
    if(!rows.length){
      box.innerHTML='<p class="muted">No turned-off campaign is profitable once the $39.99 is counted.</p>';
      return;
    }
    box.innerHTML='<div class="table-wrap"><table class="off-table"><thead><tr><th>Campaign</th><th>Product</th><th>Spend</th><th>Last spend</th><th>VIP collected</th><th>Profit</th><th>ROAS with VIP</th><th>Front end</th></tr></thead><tbody>'
      +rows.map(r=>'<tr><td><b>'+esc(r.name)+'</b><small>'+esc(r.provider)+' · '+r.paid+' paid · '+r.finished+' finished trial</small></td><td>'+esc(r.product)+'</td><td>'+money(r.spend,c)+'</td><td>'+esc(r.last)+'</td><td>'+money(r.vipCash,c)+'</td><td class="positive"><b>'+money(r.profit,c)+'</b></td><td>'+r.roas.toFixed(2)+'×</td><td>'+r.frontRoas.toFixed(2)+'×</td></tr>').join("")
      +'</tbody></table></div>';
  }

  const prevRender=render;
  render=function(){
    prevRender();
    paintChrome();
    paintOffCampaigns();
    paintProjectedSpend();
  };
})();
