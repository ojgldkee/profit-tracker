/* Today screen, campaigns, alerts and the shared data window for the newer pages.
   All money math lives in ledger.js. This file only loads rows, calls the ledger and draws.
   It never writes anything: no saves, no syncs, no ad changes. */
(function(){
  const L=PTLedger;
  const PT=window.PT={win:null, ledger:null, view:null, key:"", loading:null, partial:true, openCampaign:null, live:null, error:null};
  const STORE_CACHE="pt_store_cache", RANGE_KEY="pt_range", PAGE_KEY="pt_page";
  const GOAL={target:40000, start:"2027-01-01", end:"2027-01-31", label:"January"};
  PT.GOAL=GOAL;

  const cur=()=>state.store?.currency||"USD";
  const usd=v=>v==null?"—":money(v,cur());
  const usd0=v=>v==null?"—":new Intl.NumberFormat("en-US",{style:"currency",currency:cur(),maximumFractionDigits:0}).format(Number(v||0));
  const x2=v=>v==null?"—":Number(v).toFixed(2)+"×";
  const pc=v=>v==null?"—":(Number(v)*100).toFixed(1)+"%";
  const when=iso=>{
    if(!iso) return "never";
    const mins=Math.max(0,Math.round((Date.now()-new Date(iso).getTime())/60000));
    if(mins<2) return "just now";
    if(mins<90) return mins+" min ago";
    if(mins<36*60) return Math.round(mins/60)+" hours ago";
    return new Intl.DateTimeFormat("en-US",{month:"short",day:"numeric",hour:"numeric",minute:"2-digit",timeZone:storeZone()}).format(new Date(iso));
  };
  const niceDay=day=>new Intl.DateTimeFormat("en-US",{month:"short",day:"numeric",timeZone:"UTC"}).format(new Date(day+"T12:00:00Z"));
  const rangeName=()=>state.range===YESTERDAY?"Yesterday":state.range<=1?"Today":state.range===7?"Last 7 days":state.range===30?"Last 30 days":state.range===90?"Last 3 months":state.range===365?"Last year":"All time";
  PT.fmt={usd, usd0, x2, pc, when, niceDay, rangeName};

  /* ---------- loading (read only) ---------- */
  function cachedStore(){try{return JSON.parse(localStorage.getItem(STORE_CACHE)||"null")}catch(e){return null}}
  function rememberStore(){
    if(!state.store?.id) return;
    const allowed=connectedMetaAccounts().map(x=>metaAccountKey(x.external_account_id));
    try{localStorage.setItem(STORE_CACHE,JSON.stringify({id:state.store.id,timezone:state.store.timezone,currency:state.store.currency,name:state.store.name,meta:allowed}))}catch(e){}
  }
  function allowedAd(row, cache){
    const have=(state.integrations||[]).length>0;
    if(have){
      if(row.provider==="meta") return connectedMetaAccounts().some(x=>metaAccountKey(x.external_account_id)===metaAccountKey(row.account_id));
      return state.integrations.some(x=>x.provider===row.provider&&x.status==="connected");
    }
    if(row.provider==="meta" && cache?.meta?.length) return cache.meta.includes(metaAccountKey(row.account_id));
    return true;
  }
  function websiteNumbers(row){
    const read=list=>{const hit=Array.isArray(list)?list.find(x=>x.action_type==="offsite_conversion.fb_pixel_purchase"):null;return hit?Number(hit.value||0):null};
    const p=read(row.actions), v=read(row.action_values);
    const out=Object.assign({},row,{raw:{actions:row.actions||[]}});
    if(row.provider==="meta" && Array.isArray(row.actions)){out.purchases=p||0; out.purchase_value=v||0}
    delete out.actions; delete out.action_values;
    return out;
  }
  function costTableFrom(rules, catalog){
    let table={};
    try{table=JSON.parse(localStorage.getItem("pt_qty_cost_"+(state.store?.id||"none"))||"{}")||{}}catch(e){table={}}
    for(const r of rules||[]){
      if(r.kind!=="qty_cost" || r.active===false) continue;
      const units=Number(r.priority)||1;
      table[r.label]=table[r.label]||{};
      table[r.label][units]=Number(r.value);
    }
    for(const p of catalog||[]){
      if(p.supplier_cost==null) continue;
      table[p.title]=table[p.title]||{};
      if(table[p.title][1]==null) table[p.title][1]=Number(p.supplier_cost);
    }
    return table;
  }
  async function loadWindow(storeId, sinceDay, light){
    const startIso=zonedMidnight(sinceDay), today=storeToday();
    const adCols="provider,account_id,day,campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,spend,impressions,clicks,purchases,purchase_value,updated_at";
    const recentFrom=light?today:shiftDate(today,-35);
    const jobs=[
      readAllRows(sb.from("order_profitability").select("id,shopify_order_id,order_name,created_at,financial_status,source_name,gross_sales,discounts,refunds,shipping_revenue,taxes,net_revenue,cogs,payment_fees,payment_fee_estimated,payment_fee_source").eq("store_id",storeId).gte("created_at",startIso).order("created_at").order("id")),
      readAllRows(sb.from("order_items").select("order_id,product_title,variant_title,sku,quantity,gross_sales,discounts,refunds,cogs,orders!inner(store_id,created_at)").eq("orders.store_id",storeId).gte("orders.created_at",startIso).order("id")),
      readAllRows(sb.from("ad_daily").select(adCols+",actions:raw->actions,action_values:raw->action_values").eq("store_id",storeId).gte("day",recentFrom).lte("day",today).order("day").order("id")),
      light?Promise.resolve({data:[],error:null}):readAllRows(sb.from("ad_daily").select(adCols).eq("store_id",storeId).lt("day",recentFrom).order("day").order("id")),
      readAllRows(sb.from("expenses").select("day,label,category,amount").eq("store_id",storeId).gte("day",sinceDay).lte("day",today).order("day").order("id")),
      readAllRows(sb.from("reign_transactions").select("reign_id,created_at,type,subscription_type,outcome,amount_cents,billing_cycle,is_salvage,is_upsell,customer_id,order_id").eq("store_id",storeId).order("created_at").order("reign_id")),
      light?Promise.resolve({data:null,error:null}):readAllRows(sb.from("reign_subscriptions").select("reign_id,customer_id,status,product_names,price_cents,next_billing_at,billing_cycle").eq("store_id",storeId).order("reign_id")),
      readAllRows(sb.from("cost_rules").select("kind,label,value,priority,active").eq("store_id",storeId).eq("active",true).order("id")),
      readAllRows(sb.from("products").select("title,supplier_cost,website_price").eq("store_id",storeId).order("id")),
      light?Promise.resolve({data:null,error:null}):readAllRows(sb.from("orders").select("order_name").eq("store_id",storeId).gte("created_at",startIso).order("created_at"))
    ];
    const [orders,items,adsRecent,adsOld,expenses,tx,subs,rules,catalog,names]=await Promise.all(jobs);
    for(const [name,res] of [["orders",orders],["order products",items],["ads",adsRecent],["bills",expenses],["cost rules",rules]]){
      if(res.error) throw new Error("Could not load "+name);
    }
    /* Some orders arrive without their product rows. Read the products from the saved Shopify order instead,
       so a test order is still seen as a test and a real order still gets its cost. */
    const itemRows=items.data||[], seenOrders=new Set(itemRows.map(i=>i.order_id));
    const bare=(orders.data||[]).filter(o=>!seenOrders.has(o.id)).map(o=>o.id).slice(0,300);
    if(bare.length){
      const extra=await readAllRows(sb.from("order_profitability").select("id,lines:raw->lineItems").eq("store_id",storeId).in("id",bare).order("id"));
      for(const row of extra.error?[]:(extra.data||[])){
        for(const node of row.lines?.nodes||[]){
          const qty=Number(node.currentQuantity??node.quantity??0), unit=Number(node.originalUnitPriceSet?.shopMoney?.amount||0);
          itemRows.push({order_id:row.id, product_title:node.variant?.product?.title||node.name||"", variant_title:node.variant?.title||null, sku:node.sku||null, quantity:qty, gross_sales:unit*qty, discounts:0, refunds:0, cogs:0, fromSavedOrder:true});
        }
      }
    }
    const cache=cachedStore();
    const ads=[...(adsOld.data||[]),...(adsRecent.data||[])].filter(r=>allowedAd(r,cache)).map(websiteNumbers);
    const numbers=names.data?new Set(names.data.map(r=>Number(String(r.order_name||"").replace(/\D/g,""))).filter(x=>x>0)):null;
    return {storeId, since:sinceDay, today, light:!!light, orders:orders.data||[], items:itemRows, ads,
      expenses:expenses.data||[], reignTx:tx.error?[]:(tx.data||[]), haveReign:!tx.error&&(tx.data||[]).length>0,
      reignSubs:subs.data||null, costTable:costTableFrom(rules.data, catalog.error?[]:catalog.data), catalog:catalog.error?[]:(catalog.data||[]),
      allNumbers:numbers, loadedAt:Date.now()};
  }
  function windowStart(){
    const today=storeToday();
    const monthStart=today.slice(0,8)+"01";
    const monthDays=Math.max(1,L.daysBetween(monthStart,today)+1);
    const extended=state.range>=3000?null:Math.max(rangeDays()*2,30,monthDays,45);
    if(extended==null) return "0001-01-01";
    let start=shiftDate(today,-(extended-1));
    if(today>=GOAL.start && GOAL.start<start) start=GOAL.start;
    return start;
  }
  function build(win){
    PT.win=win;
    PT.ledger=L.buildLedger({orders:win.orders, items:win.items, reignTx:win.reignTx, ads:win.ads, expenses:win.expenses, costTable:win.costTable, tz:storeZone()});
    PT.partial=win.light;
    PT.view=null;
  }
  /* First paint: today's rows only, straight from the saved store id, without waiting for anything else. */
  PT.fastStart=async function(){
    const c=cachedStore();
    if(!c?.id || PT.win) return;
    if(!state.store) state.store={id:c.id,timezone:c.timezone,currency:c.currency,name:c.name,_cached:true};
    try{
      const win=await loadWindow(c.id, storeToday(), true);
      if(PT.win && !PT.win.light) return;
      if(state.store?.id && state.store.id!==c.id) return;
      build(win); PT.paintAll();
    }catch(e){console.warn("Fast start skipped",e)}
  };
  PT.refresh=async function(force){
    const storeId=state.store?.id; if(!storeId || state.store._cached) return;
    rememberStore();
    const key=storeId+"|"+windowStart();
    if(PT.loading && PT.loadingKey===key) return PT.loading;
    PT.loadingKey=key;
    PT.loading=(async()=>{
      try{
        const win=await loadWindow(storeId, windowStart(), false);
        if(state.store?.id!==storeId) return;
        build(win); PT.key=key; PT.error=null;
      }catch(e){PT.error=e.message||"Could not load"; console.warn(e)}
      finally{PT.loading=null}
    })();
    return PT.loading;
  };
  /* Make the older pages use the corrected day totals so every page shows the same money. */
  PT.applyLegacy=function(){
    if(!PT.ledger || PT.partial || !state.store?.id) return;
    const today=storeToday(), currentStart=isoStart(state.range);
    const all=L.legacyDailyRows(PT.ledger, PT.win.since==="0001-01-01"?"0001-01-01":PT.win.since, today, state.store.id);
    if(!all.length && (state.dailyAll||[]).length) return;
    state.dailyAll=all;
    state.daily=all.filter(x=>x.day>=currentStart&&x.day<=rangeEnd());
    if(state.range>=3000) state.previousDaily=[];
    else{
      const prevEnd=shiftDate(currentStart,-1), prevStart=shiftDate(currentStart,-rangeDays());
      state.previousDaily=all.filter(x=>x.day>=prevStart&&x.day<=prevEnd);
    }
    const byId=new Map(PT.ledger.rows.map(r=>[r.id,r]));
    state.orders=(state.orders||[]).filter(o=>byId.has(o.id)).map(o=>{
      const r=byId.get(o.id);
      const cogs=r.cost+r.costGuess;
      const pre=Number(o.net_revenue||0)-cogs-r.fee;
      return Object.assign({},o,{cogs, payment_fees:r.fee, payment_fee_estimated:r.feeGuess, pre_ad_contribution:pre,
        blended_contribution_profit:pre-Number(o.blended_ad_cost||0), _costMissing:r.costMissing.length>0});
    });
  };

  /* ---------- everything the pages need, worked out once per paint ---------- */
  function productOf(name){
    const viaRule=window.PreselaVip?PreselaVip.matchCampaignProduct(name):"";
    if(viaRule) return viaRule;
    const stop=new Set(["sales","test","with","your","this","from","that","tool","tools","pack","2027","campaign"]);
    const words=v=>String(v||"").toLowerCase().split(/[^a-z0-9]+/).filter(w=>w.length>3&&!stop.has(w));
    const head=new Set(words(String(name||"").split("|")[0]));
    let best="", bestScore=0, tie=false;
    for(const title of PT.view?.knownTitles||knownTitles()){
      const score=words(title).filter(w=>head.has(w)).length;
      if(score>bestScore){best=title; bestScore=score; tie=false} else if(score===bestScore && score>0) tie=true;
    }
    return bestScore>0&&!tie?best:"";
  }
  function knownTitles(){
    const set=new Set();
    for(const r of PT.ledger?.rows||[]) for(const t of r.titles) set.add(t);
    for(const t of Object.keys(PT.win?.costTable||{})) set.add(t);
    return [...set].filter(t=>t && !L.isZeroCostTitle(t) && !L.isVipTitle(t) && !L.isTestTitle(t));
  }
  PT.compute=function(){
    if(!PT.ledger) return null;
    if(PT.view && PT.view.range===state.range && PT.view.stamp===PT.win.loadedAt) return PT.view;
    const today=storeToday(), end=rangeEnd(), start=state.range>=3000?(PT.win.since==="0001-01-01"?([...PT.ledger.days.keys()].sort()[0]||today):PT.win.since):isoStart(state.range);
    const t=L.totals(PT.ledger,start,end);
    const titles=knownTitles();
    const view={range:state.range, stamp:PT.win.loadedAt, start, end, today, t, knownTitles:titles};
    PT.view=view;
    if(state.range<3000){
      const prevEnd=shiftDate(start,-1), prevStart=shiftDate(start,-rangeDays());
      view.prev=prevStart>=PT.win.since?L.totals(PT.ledger,prevStart,prevEnd):null;
    }
    view.vip=L.vipMoney(PT.win.reignTx, storeZone(), start, end);
    view.vipRows=PT.win.reignSubs?L.vipByProduct(PT.win.reignSubs, PT.win.reignTx, new Date(), titles):[];
    const ended=view.vipRows.reduce((s,r)=>s+r.ended,0), paid=view.vipRows.reduce((s,r)=>s+r.paid,0), running=view.vipRows.reduce((s,r)=>s+r.running,0);
    view.vipAll={ended, paid, running, payRate:ended>0?paid/ended:null, expected:L.expectedVip(running, ended>0?paid/ended:null, L.VIP.price)};
    view.campaigns=PT.partial?[]:L.campaignTable({ads:PT.win.ads, ledger:PT.ledger, subs:PT.win.reignSubs||[], reignTx:PT.win.reignTx,
      start, end, today, now:new Date(), productOf, knownTitles:titles});
    view.alerts=alerts(view);
    return view;
  };

  /* ---------- alerts ---------- */
  function integration(provider){return (state.integrations||[]).find(x=>x.provider===provider&&x.status==="connected")}
  PT.updated=function(){
    const shop=integration("shopify"), reign=integration("reign");
    const okRun=(state.runs||[]).filter(r=>r.provider==="shopify"&&r.status==="success").map(r=>r.finished_at||r.started_at).sort().pop();
    const shopifyOk=[shop?.last_sync_at, okRun, state.store?.last_shopify_sync_at].filter(Boolean).sort().pop()||null;
    const lastOrder=(PT.win?.orders||[]).map(o=>o.created_at).sort().pop()||null;
    const fromRows=(PT.win?.ads||[]).map(a=>a.updated_at).filter(Boolean).sort().pop(), newest=Math.max(Date.parse(fromRows||0)||0, adsCheckedAt()||0);
    const adsUpdate=newest?new Date(newest).toISOString():null;
    const check=(state.runs||[]).filter(r=>r.provider==="shopify"&&r.details?.check).sort((a,b)=>String(b.started_at).localeCompare(String(a.started_at)))[0]?.details.check||null;
    return {shopifyOk, check, lastOrder, adsUpdate, reign:reign?.last_sync_at||null, haveShopify:!!shop, haveMeta:!!integration("meta"), haveReign:!!reign};
  };
  function alerts(view){
    const out=[], t=view.t, u=PT.updated(), hours=iso=>iso?(Date.now()-new Date(iso).getTime())/3600000:null;
    if(t.costMissing) out.push({tone:"warn", key:"cost", title:"Profit is estimated", text:t.costMissingOrders+" order"+(t.costMissingOrders===1?"":"s")+" in these dates have no product cost: "+t.costMissingTitles.join(", ")+". The app is guessing "+usd(t.costGuess)+" for them until you add the real cost.", go:"products"});
    if(!PT.partial && (state.integrations||[]).length){
      const sh=hours(u.shopifyOk);
      if(u.haveShopify && (sh==null||sh>1.5)) out.push({tone:"bad", key:"shopify", title:"Shopify stopped updating", text:"The last update that finished was "+when(u.shopifyOk)+". New orders may still arrive, but costs, refunds and order details can be missing or late.", go:"trust"});
      const ad=hours(u.adsUpdate);
      if(u.haveMeta && (ad==null||ad>1.5)) out.push({tone:"bad", key:"facebook", title:"Facebook stopped updating", text:"Ad spend was last updated "+when(u.adsUpdate)+".", go:"trust"});
      const rg=hours(u.reign);
      if(u.haveReign && rg!=null && rg>1.5) out.push({tone:"warn", key:"reign", title:"Reign stopped updating", text:"Payments were last updated "+when(u.reign)+". VIP money and refund days may be behind.", go:"trust"});
    }
    const dead=(view.campaigns||[]).filter(c=>c.on && c.life.purchases<=0 && c.life.spend>=L.RULES.stopLossSpend);
    if(dead.length) out.push({tone:"bad", key:"nosale", title:"Spend with no sales", text:dead.map(c=>shortName(c.name)+" ("+usd0(c.life.spend)+")").join(", ")+" spent $"+L.RULES.stopLossSpend+" or more with no sale.", go:"today"});
    if(!PT.partial){
      const end=view.today, a=L.totals(PT.ledger,shiftDate(end,-6),end), b=L.totals(PT.ledger,shiftDate(end,-13),shiftDate(end,-7));
      const ra=a.sales>0?a.refunds/a.sales:0, rb=b.sales>0?b.refunds/b.sales:0;
      if(a.refunds>=20 && ra>rb*1.5 && ra-rb>0.02) out.push({tone:"warn", key:"refunds", title:"Refunds going up", text:"Last 7 days: "+usd(a.refunds)+" back ("+pc(ra)+" of sales). The 7 days before: "+usd(b.refunds)+" ("+pc(rb)+").", go:"trust"});
      const loose=(PT.ledger.unmatchedPayments||[]).filter(p=>L.dayOf(p.created_at,storeZone())>=shiftDate(end,-1));
      if(loose.length) out.push({tone:"warn", key:"loose", title:"Paid in Reign, not in Shopify yet", text:loose.length+" payment"+(loose.length===1?"":"s")+" from today or yesterday ("+usd(loose.reduce((s,p)=>s+p.amount_cents/100,0))+") have no matching order here yet.", go:"trust"});
    }
    return out;
  }
  function shortName(name){return String(name||"Campaign").split("|")[0].trim()||"Campaign"}
  PT.shortName=shortName;

  /* ---------- one tap to explain a number ---------- */
  const guessNote=()=>"The guess uses that product's cost for a different number of units. If it has no cost at all, it uses your usual cost, about "+pc(PT.ledger.costShare||0)+" of the sale.";
  const EXPLAIN={
    profit:v=>({title:v.t.costMissing?"Profit (estimated)":"Profit", value:usd(v.t.profitEstimate),
      how:"What is left after everything is paid for.",
      lines:[["Sales",usd(v.t.sales)],["Refunds",usd(-v.t.refunds)],["Product cost",usd(-v.t.cost)],...(v.t.costMissing?[["Missing costs (guess)",usd(-v.t.costGuess)]]:[]),["Fees"+(v.t.feesAreGuess?" (guess)":""),usd(-v.t.fees)],["Ad spend",usd(-v.t.adSpend)],["Bills",usd(-v.t.bills)],[v.t.costMissing?"Estimated profit":"Profit",usd(v.t.profitEstimate)]],
      note:v.t.costMissing?guessNote(v)+" Add the real cost and this becomes exact.":"VIP money is inside Sales. It is counted once."}),
    spend:v=>({title:"Ad spend", value:usd(v.t.adSpend), how:"What Facebook says you spent in these dates, on the ad account connected to this store. Days use your store's time zone, same as Facebook.", lines:[["Purchases Facebook counted",String(v.t.adPurchases)],["Sales Facebook counted",usd(v.t.adSales)]], note:"Last updated "+when(PT.updated().adsUpdate)+"."}),
    sales:v=>({title:"Sales", value:usd(v.t.sales), how:"Money charged on orders placed in these dates, before refunds. Shipping is included. Test and voided orders are left out.", lines:[["Product orders",usd(v.t.productSales)],["VIP charges",usd(v.t.vipSales)],["Refunds sent back in these dates",usd(-v.t.refunds)],["Sales after refunds (Shopify's Total sales)",usd(v.t.netSales)]], note:"A refund counts on the day the money went back, like Shopify does."}),
    orders:v=>({title:"Orders", value:String(v.t.orders), how:"Product orders placed in these dates. VIP charges are not counted as orders here.", lines:[["Product orders",String(v.t.orders)],["VIP charges",String(v.t.vipCharges)],["Shopify's order count",String(v.t.shopifyOrders)]], note:"Shopify counts every VIP charge as an order too, so its number is higher. An upsell after checkout is its own order."}),
    roas:v=>({title:"ROAS", value:x2(v.t.roas), how:"Product sales after refunds, divided by ad spend. No VIP money in this one.", lines:[["Product sales after refunds",usd(v.t.frontSales)],["Ad spend",usd(v.t.adSpend)],["Facebook's own ROAS",x2(v.t.adSpend>0?v.t.adSales/v.t.adSpend:null)]], note:"This uses real Shopify money, so it can differ from the ROAS inside Facebook."}),
    roasvip:v=>({title:"ROAS with VIP", value:x2(v.t.roasWithVip), how:"All sales after refunds, VIP charges included, divided by ad spend. Only VIP money that was really paid.", lines:[["Product sales after refunds",usd(v.t.frontSales)],["VIP money really paid",usd(v.t.vipPaid)],["Ad spend",usd(v.t.adSpend)]], note:"Expected VIP is not in this number. It is shown apart and marked a guess."}),
    cost:v=>({title:"Product cost", value:usd(v.t.cost+v.t.costGuess), how:"The supplier cost on the order when there is one. If not, your saved cost for that many units. Only an order with neither gets a guess.", lines:[["Real or saved costs",usd(v.t.cost)],["Guessed",usd(v.t.costGuess)],["Orders with no cost",String(v.t.costMissingOrders)]], note:v.t.costMissing?guessNote(v)+" Missing: "+v.t.costMissingTitles.join(", ")+".":"Every order in these dates has a cost."}),
    fees:v=>({title:"Fees", value:usd(v.t.fees), how:v.t.feesAreGuess?"A guess: about 8.7% of each charge plus $0.30. Real card fees are not in the app yet.":"Real fees from the processor.", lines:[["Guessed part",usd(v.t.feesGuess)],["Real part",usd(v.t.fees-v.t.feesGuess)]], note:"A refunded sale still paid its fee. A voided one did not."}),
    refunds:v=>({title:"Refunds", value:usd(v.t.refunds), how:"Money sent back in these dates, counted once, on the day it went back.", lines:[["VIP refunds and voids",usd(v.t.vipRefunds)],["Product refunds",usd(v.t.refunds-v.t.vipRefunds)],["Refunds with no known day",String(v.t.refundDateUnknown)]], note:"Chargeback alert fees are in Bills."}),
    vip:v=>({title:"VIP money", value:usd(v.t.vipPaid), how:"VIP charges that really went through in these dates, less any voided or refunded. It is already inside Sales.", lines:[["Charges",String(v.t.vipCharges)],["Failed tries (from Reign)",String(v.vip.failedAttempts)],["Expected from trials still running (a guess)",v.vipAll.expected.known?usd(v.vipAll.expected.amount):"not known yet"]], note:"VIP is $39.99 every 28 days after a 10-day trial. Older members may pay $29.99. Whatever was really charged is what counts."}),
    bills:v=>({title:"Bills", value:usd(v.t.bills), how:"Other costs with a date in these dates: software, processor monthly fees, chargeback alert fees.", lines:[["Chargeback alert fees",usd(v.t.chargebackFees)],["Everything else",usd(v.t.bills-v.t.chargebackFees)]], note:"Edit these in More, then Bills."}),
    cpa:v=>({title:"Cost per order", value:usd(v.t.cpa), how:"Ad spend divided by product orders.", lines:[["Ad spend",usd(v.t.adSpend)],["Product orders",String(v.t.orders)]], note:""})
  };
  PT.explain=function(key, custom){
    const v=PT.compute(); if(!v && !custom) return;
    const info=custom||(EXPLAIN[key]?EXPLAIN[key](v):null); if(!info) return;
    $("metric-drawer-title").textContent=info.title;
    $("metric-drawer-value").textContent=info.value||"";
    $("metric-drawer-formula").textContent=info.how||"";
    $("metric-drawer-sources").innerHTML=(info.lines||[]).map(([a,b])=>'<span class="pt-line"><em>'+esc(a)+'</em><b>'+esc(b)+'</b></span>').join("")+(info.note?'<p class="pt-note">'+esc(info.note)+'</p>':"");
    $("metric-drawer").classList.remove("hidden");
  };
  document.addEventListener("click",e=>{
    const el=e.target.closest("[data-explain]");
    if(el){e.preventDefault(); PT.explain(el.dataset.explain)}
  });

  /* ---------- Today ---------- */
  function tile(key,label,value,sub,tone,big){
    return '<button type="button" class="pt-tile '+(big?"pt-big ":"")+(tone||"")+'" data-explain="'+key+'"><span>'+esc(label)+'</span><b>'+esc(value)+'</b><small>'+esc(sub||"")+'</small><i class="fa-solid fa-circle-info" aria-hidden="true"></i></button>';
  }
  function change(now, before, lowerBetter){
    if(before==null || now==null || !before) return "";
    const d=(now-before)/Math.abs(before);
    if(!Number.isFinite(d) || Math.abs(d)<0.005) return "same as before";
    return (d>0?"up ":"down ")+Math.abs(d*100).toFixed(0)+"% vs the "+(state.range<=1?"day":state.range+" days")+" before";
  }
  function paintToday(){
    const root=$("pt-today"); if(!root) return;
    const v=PT.compute();
    if(!v){root.innerHTML='<div class="pt-wait"><i class="fa-solid fa-spinner fa-spin"></i> Loading '+esc(rangeName().toLowerCase())+'…</div>'+(PT.error?'<p class="pt-note bad">'+esc(PT.error)+'. Pull down to refresh.</p>':"");return}
    const t=v.t, p=v.prev;
    const head='<div class="pt-head"><h2>'+esc(rangeName())+'</h2><small>'+esc(v.start===v.end?niceDay(v.end):niceDay(v.start)+" to "+niceDay(v.end))+" · "+esc(zoneLabel())+(PT.partial?' · <span class="pt-soft">loading the rest…</span>':"")+'</small></div>';
    const profitTile=t.costMissing
      ?tile("profit","Profit (estimated)",usd(t.profitEstimate),"Guessing "+usd(t.costGuess)+" of product cost on "+t.costMissingOrders+" order"+(t.costMissingOrders===1?"":"s"),t.profitEstimate>=0?"good":"bad",true)
      :tile("profit","Profit",usd(t.profit),(t.feesAreGuess?"Fees are a guess. ":"")+(p&&p.profit!=null?change(t.profit,p.profit):""),t.profit>=0?"good":"bad",true);
    const pair=[tile("spend","Ad spend",usd(t.adSpend),t.cpa!=null?usd(t.cpa)+" per order":"",""),
      tile("sales","Sales",usd(t.sales),t.refunds>0?usd(t.refunds)+" refunded":"No refunds","")].join("");
    const trio=[tile("orders","Orders",String(t.orders),"+ "+t.vipCharges+" VIP charge"+(t.vipCharges===1?"":"s"),""),
      tile("roas","ROAS",x2(t.roas),"Product sales ÷ ads",""),
      tile("roasvip","ROAS with VIP",x2(t.roasWithVip),"Real VIP only","")].join("");
    const more=[tile("cost","Product cost",usd(t.cost+t.costGuess),t.costMissing?usd(t.costGuess)+" is a guess":"",t.costMissing?"warn":""),
      tile("fees","Fees"+(t.feesAreGuess?" (guess)":""),usd(t.fees),t.feesAreGuess?"About 8.7% + $0.30":"Real fees",""),
      tile("refunds","Refunds",usd(t.refunds),"",""),
      tile("vip","VIP money",usd(t.vipPaid),v.vipAll.expected.known?"Expected later: "+usd0(v.vipAll.expected.amount)+" (a guess)":"Already inside Sales",""),
      tile("bills","Bills",usd(t.bills),t.chargebackFees>0?usd(t.chargebackFees)+" chargeback alerts":"","")].join("");
    root.innerHTML=alertsHtml(v)+head+'<div class="pt-main"><div class="pt-tiles pt-one">'+profitTile+'</div><div class="pt-side"><div class="pt-tiles pt-two">'+pair+'</div><div class="pt-tiles pt-three">'+trio+'</div></div></div><div class="pt-tiles pt-small">'+more+'</div>';
  }
  function alertsHtml(v){
    if(!v.alerts.length) return "";
    return '<div class="pt-alerts">'+v.alerts.map(a=>{
      const open=PT.openAlert===a.key;
      return '<div class="pt-alert '+a.tone+(open?" open":"")+'"><button type="button" class="pt-alerthead" data-alert="'+a.key+'" aria-expanded="'+open+'"><i class="fa-solid '+(a.tone==="bad"?"fa-triangle-exclamation":"fa-circle-exclamation")+'"></i><b>'+esc(a.title)+'</b></button><span class="pt-alerttext">'+esc(a.text)+' <button type="button" class="link-btn" data-go="'+a.go+'">'+(a.go==="products"?"Open product costs":a.go==="trust"?"Open trust check":"Show")+'</button></span></div>';
    }).join("")+'</div>';
  }

  /* ---------- campaigns ---------- */
  function badge(c){return '<span class="pt-badge '+c.tone+'">'+esc(c.label)+'</span>'}
  function adRows(c, v){
    const ads=L.groupAds(PT.win.ads.filter(a=>String(a.campaign_id||a.campaign_name||"")===c.key && a.day>=v.start && a.day<=v.end), a=>String(a.ad_id||a.ad_name||""));
    const life=new Map(L.groupAds(PT.win.ads.filter(a=>String(a.campaign_id||a.campaign_name||"")===c.key), a=>String(a.ad_id||a.ad_name||"")).map(g=>[g.key,g]));
    const names=new Map(PT.win.ads.filter(a=>String(a.campaign_id||a.campaign_name||"")===c.key).map(a=>[String(a.ad_id||a.ad_name||""),a.ad_name||"Ad"]));
    if(!ads.length) return '<p class="pt-note">No ad spent in these dates.</p>';
    ads.sort((a,b)=>b.spend-a.spend);
    return '<div class="pt-ads"><div class="pt-ad pt-adhead"><span>Ad</span><span>Spend</span><span>Sales</span><span>CPA</span><span>ROAS</span><span>CTR</span></div>'+ads.map(a=>{
      const all=life.get(a.key)||a;
      const flag=all.purchases<=0&&all.spend>=L.RULES.stopLossSpend?'<em class="pt-badge bad">'+usd0(all.spend)+' no sale</em>':(c.breakevenCpa!=null&&all.cpa!=null&&all.purchases>=2&&all.cpa>c.breakevenCpa*1.5?'<em class="pt-badge warn">CPA too high</em>':"");
      return '<div class="pt-ad"><span class="pt-adname">'+esc(names.get(a.key)||"Ad")+flag+'</span><span data-l="Spend">'+usd(a.spend)+'</span><span data-l="Sales">'+usd(a.sales)+'</span><span data-l="CPA">'+usd(a.cpa)+'</span><span data-l="ROAS">'+x2(a.roas)+'</span><span data-l="CTR">'+pc(a.ctr)+'</span></div>';
    }).join("")+'</div><p class="pt-note">CTR is link clicks ÷ times shown. Sales, CPA and ROAS here are what Facebook reports for each ad.</p>';
  }
  function paintCampaigns(){
    const root=$("pt-campaigns"); if(!root) return;
    const v=PT.compute();
    if(!v || PT.partial){root.innerHTML='<div class="pt-wait"><i class="fa-solid fa-spinner fa-spin"></i> Loading campaigns…</div>';return}
    const show=v.campaigns.filter(c=>c.spend>0.004 || c.on);
    const off=v.campaigns.filter(c=>!(c.spend>0.004 || c.on));
    if(!show.length){root.innerHTML='<p class="pt-note">No campaign spent money in these dates.</p>';return}
    const cell=(l,val,cls)=>'<span data-l="'+l+'"'+(cls?' class="'+cls+'"':"")+'>'+val+'</span>';
    root.innerHTML='<div class="pt-camps"><div class="pt-camp pt-camphead"><span>Campaign</span><span>Spend</span><span>Sales</span><span>CPA</span><span>Breakeven CPA</span><span>ROAS</span><span>ROAS with VIP</span><span>Profit</span></div>'+show.map(c=>{
      const open=PT.openCampaign===c.key;
      const est=c.costMissing?'<small>estimated</small>':"";
      const profit=c.profit==null?"—":'<b class="'+(c.profit>=0?"good":"bad")+'">'+usd(c.profit)+'</b>'+est;
      return '<div class="pt-campwrap '+(open?"open":"")+'"><button type="button" class="pt-camp" data-campaign="'+esc(c.key)+'" aria-expanded="'+open+'">'
        +'<span class="pt-campname"><b>'+esc(shortName(c.name))+'</b>'+badge(c)+'<small>'+esc(c.reason)+'</small><small class="pt-soft">Day '+c.ageDays+(c.on?"":" · not spending now")+(c.product?" · "+esc(c.product):" · no product matched")+'</small></span>'
        +cell("Spend",usd(c.spend))+cell("Sales",usd(c.sales))+cell("CPA",usd(c.cpa))+cell("Breakeven CPA",usd(c.breakevenCpa)+est)+cell("ROAS",x2(c.roas))+cell("ROAS with VIP",x2(c.roasWithVip))+cell("Profit",profit)
        +'</button>'+(open?'<div class="pt-campbody"><p class="pt-note">Whole life of this campaign: '+usd(c.life.spend)+' spent, '+c.life.purchases+' sale'+(c.life.purchases===1?"":"s")+(c.life.profit!=null?', '+usd(c.life.profit)+' before VIP, '+usd(c.life.vipPaid)+' VIP paid'+(c.life.expectedVip>0?', '+usd(c.life.expectedVip)+' VIP expected (a guess)':""):"")+'. The label uses these whole-life numbers.</p>'+adRows(c,v)+'</div>':"")+'</div>';
    }).join("")+'</div><p class="pt-note">Sales, CPA and ROAS are what Facebook reports. Breakeven CPA and Profit use real Shopify orders of that product, your saved costs and fees. The app only suggests Keep, Watch or Turn off. It never changes an ad.'+(off.length?" "+off.length+" older campaign"+(off.length===1?"":"s")+" with no spend in these dates are on All ads, under All campaigns.":"")+'</p>';
  }
  document.addEventListener("click",e=>{
    const camp=e.target.closest("[data-campaign]");
    if(camp){PT.openCampaign=PT.openCampaign===camp.dataset.campaign?null:camp.dataset.campaign; paintCampaigns(); return}
    const al=e.target.closest("[data-alert]");
    if(al){PT.openAlert=PT.openAlert===al.dataset.alert?null:al.dataset.alert; paintToday(); return}
    const go=e.target.closest("[data-go]");
    if(go) openPage(go.dataset.go);
  });

  /* Older pages: never let a profit number stand on its own while a cost is missing. */
  function guardOlderPages(){
    const v=PT.compute(); if(!v || PT.partial) return;
    let bar=$("pt-cost-banner");
    if(!bar){bar=document.createElement("button");bar.id="pt-cost-banner";bar.type="button";bar.dataset.go="products";document.querySelector("main.main .sticky-head")?.after(bar)}
    bar.hidden=!v.t.costMissing;
    if(v.t.costMissing){
      bar.textContent="Cost missing on "+v.t.costMissingOrders+" order"+(v.t.costMissingOrders===1?"":"s")+" ("+v.t.costMissingTitles.join(", ")+"). Profit here is estimated, using a guess of "+usd(v.t.costGuess)+". Tap to add the real cost.";
    }
    if($("hero-profit-order") && !v.t.costMissing) $("hero-profit-order").textContent="After product cost, fees"+(v.t.feesAreGuess?" (a guess)":"")+", ads and bills";
    const label=document.querySelector("#page-overview .hero .label"); if(label) label.textContent=v.t.costMissing?"PROFIT (ESTIMATED)":"PROFIT";
  }
  PT.paintAll=function(){
    try{paintToday(); paintCampaigns(); guardOlderPages(); if(window.PTPages) PTPages.paint()}catch(e){console.error("Paint failed",e)}
  };

  /* ---------- wiring into the existing app ---------- */
  const legacyLoad=loadData;
  loadData=async function(){
    const mine=PT.refresh();
    await legacyLoad();
    await mine;
    PT.applyLegacy();
  };
  /* Missing costs are now guessed inside the totals, so the older "before supplier" wording no longer applies. */
  missingSupplierTitles=()=>[];
  const legacyRender=render;
  render=function(){legacyRender(); PT.paintAll()};

  const TITLES={today:["TODAY","Today"],products2:["PRODUCTS","Products"],vip:["VIP","VIP by product"],goal:["GOAL","January goal"],trust:["TRUST CHECK","Trust check"],
    overview:["OLDER PAGE","Overview"],profit:["MONEY","Profit detail"],ads:["ADS","All ads"],creatives:["ADS","Ad pictures"],customers:["BUYERS","Customers"],subscriptions:["VIP","Subscriptions"],payments:["MONEY","Payments"],planning:["MONEY","Planning"],orders:["MONEY","Orders"],products:["COSTS","Product costs"],expenses:["MONEY","Bills"],settings:["SETUP","Settings"]};
  const legacyOpen=openPage;
  openPage=function(page){
    if(page==="tests"||page==="whatif") page="ads"; /* both now live on All ads */
    legacyOpen(page);
    const t=TITLES[page];
    if(t){$("page-kicker").textContent=t[0]; $("page-title").textContent=page==="today"?rangeName():t[1]}
    try{localStorage.setItem(PAGE_KEY,page)}catch(e){}
    document.body.dataset.page=page;
    const more=$("nav-more"), inMore=!!document.querySelector('#nav-more-list button[data-page="'+page+'"]');
    if(more && inMore) more.open=true;
    window.scrollTo(0,0);
    PT.paintAll();
  };
  document.querySelectorAll("#nav button[data-page]").forEach(b=>b.onclick=()=>openPage(b.dataset.page));
  document.querySelectorAll("[data-jump]").forEach(b=>b.onclick=()=>openPage(b.dataset.jump));

  function rememberRange(){try{localStorage.setItem(RANGE_KEY,String(state.range))}catch(e){} if($("page-today")?.classList.contains("active")) $("page-title").textContent=rangeName()}
  $("range-select").addEventListener("change",()=>setTimeout(rememberRange,0));
  document.querySelectorAll("#range-chips button").forEach(b=>b.addEventListener("click",()=>setTimeout(rememberRange,0)));
  $("page-title").textContent=rangeName();
  document.body.dataset.page="today";
  /* On a phone the store picker lives in the menu, so the first screen starts with numbers. */
  const phone=window.matchMedia("(max-width:780px)"), picker=document.querySelector(".store-switcher"), pickerHome=picker?.parentNode, pickerNext=picker?.nextSibling;
  function placePicker(){
    if(!picker) return;
    if(phone.matches) document.querySelector(".sidebar .brand")?.after(picker);
    else pickerHome.insertBefore(picker, pickerNext);
  }
  placePicker(); phone.addEventListener?.("change",placePicker);

  sb.auth.getSession().then(({data})=>{if(data?.session) PT.fastStart()}).catch(()=>{});
})();
