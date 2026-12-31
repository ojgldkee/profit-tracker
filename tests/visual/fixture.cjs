/* Made-up sample data for looking at the pages. No real orders, customers or costs.
   Shaped like the real tables so the app runs the same code paths. */
const TZ="America/Los_Angeles";
function rng(seed){let s=seed>>>0;return()=>{s=(s*1664525+1013904223)>>>0;return s/4294967296}}
const dayOf=d=>new Intl.DateTimeFormat("en-CA",{timeZone:TZ,year:"numeric",month:"2-digit",day:"2-digit"}).format(d);
const iso=d=>new Date(d).toISOString();
const r2=v=>Math.round(v*100)/100;

module.exports=function makeFixture(nowIso){
  const now=new Date(nowIso), rand=rng(20261230), STORE="00000000-0000-4000-8000-000000000001";
  const P={
    pickup:{title:"4-in-1 Magnetic Pickup Tool with LED Light", price:{1:9.95,2:19.9,3:29.85}, cost:{1:8,2:11.5,3:17.5}},
    neck:{title:"Pendant Neck Relaxer", price:{1:14.95,2:29.9}, cost:{1:8,2:14}},
    light:{title:"Motion Pro 4.0 Under Cabinet Light", price:{1:14.95,2:29.9,3:39.95}, cost:{1:10.2,2:16.5,3:22.8}},
    clip:{title:"Thick Toenail Clippers", price:{1:12.95,2:19.95}, cost:{}},
    scrub:{title:"No-Kneel 3-in-1 Floor Scrubber", price:{1:19.95}, cost:{1:8}},
    cat:{title:"Hide and Seek Interactive Cat Toy", price:{1:14.95,2:29.9}, cost:{1:8.8,2:13.9}}
  };
  const mix=daysAgo=>daysAgo>16?["pickup","pickup","cat","cat","light"]:daysAgo>8?["pickup","pickup","pickup","light","light","cat"]:daysAgo>2?["pickup","pickup","pickup","light","neck","neck","scrub"]:["pickup","pickup","pickup","neck","neck","clip","clip","light","scrub"];
  const orders=[], items=[], tx=[], subs=[], names=[]; let num=2000, li=0, t=0, c=0;
  const dayStartUtc=daysAgo=>{const d=new Date(now.getTime()-daysAgo*86400000);const day=dayOf(d);return new Date(day+"T08:00:00Z").getTime()};
  const addOrder=(at, lines, o)=>{
    num++; const id="ord-"+num;
    const charged=r2(lines.reduce((s,l)=>s+l.gross,0)+(o.shipping||0));
    const refunds=o.refunded?charged:0;
    orders.push({id, store_id:STORE, shopify_order_id:"gid://shopify/Order/"+num, order_name:"#"+num, created_at:iso(at), currency:"USD", financial_status:o.refunded?"REFUNDED":"PAID", source_name:"454032916481",
      gross_sales:o.refunded?0:r2(charged-(o.shipping||0)), discounts:0, refunds, shipping_revenue:o.refunded?0:(o.shipping||0), taxes:0, net_revenue:r2(charged-refunds),
      cogs:r2(lines.reduce((s,l)=>s+(l.cogs||0),0)), fulfillment_cost:0, payment_fees:r2(charged*0.035+0.6), variable_costs:0, pre_ad_contribution:0, blended_ad_cost:0, blended_contribution_profit:0,
      payment_fee_estimated:true, payment_fee_source:"custom"});
    names.push({order_name:"#"+num});
    for(const l of lines) items.push({id:"li-"+(++li), order_id:id, product_title:l.title, variant_title:l.variant||"Default Title", sku:null, quantity:l.qty, gross_sales:l.gross, discounts:0, refunds:0, cogs:l.cogs||0, orders:{id, store_id:STORE, created_at:iso(at), order_name:"#"+num, net_revenue:r2(charged-refunds), gross_sales:r2(charged), refunds, financial_status:o.refunded?"REFUNDED":"PAID", payment_fees:r2(charged*0.035+0.6), fulfillment_cost:0, variable_costs:0, cogs:0, is_test:false, customer_id:o.customer||null, shopify_order_id:"gid://shopify/Order/"+num}});
    return {id, charged};
  };
  const pay=(at, cents, extra)=>tx.push(Object.assign({reign_id:"txn_"+(++t), store_id:STORE, created_at:iso(at), type:"direct_sale_no_vault", subscription_type:"one_time", outcome:"succeeded", amount_cents:cents, currency:"USD", billing_cycle:0, is_salvage:false, is_upsell:false, customer_id:"cus_"+c, processor:"sample", order_id:"ord_"+t}, extra||{}));
  for(let daysAgo=40; daysAgo>=0; daysAgo--){
    const start=dayStartUtc(daysAgo), span=daysAgo===0?Math.max(3600000,now.getTime()-start-600000):86400000-60000;
    const count=daysAgo===0?Math.round(6+rand()*4):Math.round(9+rand()*9);
    for(let i=0;i<count;i++){
      const key=mix(daysAgo)[Math.floor(rand()*mix(daysAgo).length)], p=P[key];
      const maxU=Object.keys(p.price).length, units=1+Math.floor(rand()*rand()*maxU*1.4)%maxU;
      const at=start+Math.floor(rand()*span), customer="cus_"+(++c);
      const booked=daysAgo>=2&&p.cost[units]!=null?r2(p.cost[units]+(rand()-.5)*.6):0;
      const lines=key==="clip"?[{title:p.title, variant:units===2?"2 clippers":"1 clipper", qty:1, gross:p.price[units]}]:[{title:p.title, qty:units, gross:p.price[units], cogs:booked}];
      lines.push({title:"🎁 FREE Mystery Gift", qty:1, gross:0});
      if(rand()<.55) lines.push({title:"Shipping Protection", qty:1, gross:2.95});
      const refunded=daysAgo>3&&rand()<.035;
      const o=addOrder(at, lines, {shipping:4.95, refunded, customer});
      if(rand()<.25) pay(at-40000, Math.round(o.charged*100), {outcome:"failed"});
      pay(at+15000, Math.round(o.charged*100));
      if(refunded) pay(at+86400000*(1+Math.floor(rand()*3)), Math.round(o.charged*100), {type:"refund"});
      const trialEnd=at+10*86400000, ended=trialEnd<now.getTime();
      const sub={id:"s"+c, store_id:STORE, reign_id:"sub_"+c, customer_id:customer, status:"active", product_names:p.title+", 🎁 FREE Mystery Gift", price_cents:3999, currency:"USD", next_billing_at:iso(trialEnd), billing_cycle:0};
      if(ended){
        const roll=rand();
        if(roll<.46){
          pay(trialEnd, 3999, {type:"pre_auth", subscription_type:"initial"}); pay(trialEnd+120000, 3999, {type:"capture", subscription_type:"initial"});
          const back=rand()<.06;
          addOrder(trialEnd+125000, [{title:"vip_initial_sp2566", qty:1, gross:39.99}], {refunded:back, customer});
          if(back) pay(trialEnd+86400000, 3999, {type:"refund", subscription_type:"initial"});
          sub.billing_cycle=1; sub.next_billing_at=iso(trialEnd+28*86400000); if(rand()<.12) sub.status="canceled";
        }else if(roll<.9){pay(trialEnd, 3999, {type:"pre_auth", subscription_type:"initial", outcome:"failed"}); sub.status="salvage"}
        else sub.status="canceled";
      }else if(rand()<.05) sub.status="canceled";
      subs.push(sub);
    }
  }
  orders.sort((a,b)=>a.created_at<b.created_at?-1:1); tx.sort((a,b)=>a.created_at<b.created_at?-1:1);

  const camps=[["c1","Magnetic Pickup Tool | CBO | Test #1",30,0,[70,95],.9,24.85],["c2","Neck Relaxer | CBO | Test #1",5,0,[40,55],.75,19.9],["c3","Motion Light | CBO | Test #1 (at $50/day)",9,0,[45,55],.28,34.8],
    ["c4","Toenail Clippers | CBO | Test #1 (at $50/day)",2,0,[35,50],.8,17.9],["c5","Toothbrush Shield | CBO | Test #1 (at $50/day)",0,0,[36,37],0,0],["c6","Cat Toy | Sales | TOF | Test 1",24,11,[30,45],.55,19.9],["c7","Scrub Brush | CBO | Test #1 (at $50/day)",4,0,[30,40],.5,24.9]];
  const ads=[]; let ad=0;
  for(const [cid,name,firstAgo,lastAgo,[lo,hi],convPer10,aov] of camps){
    for(let daysAgo=firstAgo; daysAgo>=lastAgo; daysAgo--){
      const day=dayOf(new Date(now.getTime()-daysAgo*86400000)), frac=daysAgo===0?Math.min(1,(now.getTime()-dayStartUtc(0))/86400000):1;
      for(let k=1;k<=3;k++){
        const share=[.55,.3,.15][k-1], spend=r2((lo+rand()*(hi-lo))*share*frac), imp=Math.round(spend*(18+rand()*10)), clicks=Math.round(imp*(.012+rand()*.02*(4-k)/2));
        const purchases=convPer10?Math.max(0,Math.round(spend/10*convPer10*(.4+rand()*1.2)*(k===3?.3:1))):0, value=r2(purchases*aov);
        ads.push({id:"ad-row-"+(++ad), store_id:STORE, provider:"meta", account_id:"act_1000000000000001", account_name:"Sample Ad Account", day, campaign_id:cid, campaign_name:name, adset_id:cid+"-s1", adset_name:"Broad US 35+", ad_id:"90000"+cid.slice(1)+k, ad_name:["Video hook A","Static B","Video hook C"][k-1],
          spend, impressions:imp, clicks:Math.round(clicks*1.3), purchases, purchase_value:value, platform_roas:spend?value/spend:0, currency:"USD", source:"api", updated_at:iso(now.getTime()-7*60000),
          raw:{date_start:day, actions:[{action_type:"link_click",value:String(clicks)},{action_type:"offsite_conversion.fb_pixel_purchase",value:String(purchases)}], action_values:[{action_type:"offsite_conversion.fb_pixel_purchase",value:String(value)}]}});
      }
    }
  }
  const today=dayOf(now), ago=n=>dayOf(new Date(now.getTime()-n*86400000));
  const expenses=[{id:"e1",store_id:STORE,day:ago(1),label:"Sample software",category:"software",amount:19.99,variable:false},{id:"e2",store_id:STORE,day:ago(3),label:"Dispute alert",category:"dispute_alert",amount:25,variable:true},{id:"e3",store_id:STORE,day:ago(6),label:"Processor monthly",category:"processing",amount:79,variable:false},{id:"e4",store_id:STORE,day:ago(9),label:"Email tool",category:"email",amount:30,variable:false}];
  [["Sample AI plan",200,"software","s1"],["Sample research tool",119.9,"software","s2"],["Sample processor access",79,"processing","s3"]].forEach(([label,amount,category,sid],i)=>{
    for(const d of [ago(12-i),dayOf(new Date(now.getTime()+(18+i)*86400000))]) expenses.push({id:sid+d,store_id:STORE,day:d,label,category,amount,variable:false,notes:"series:"+sid+"|monthly|0"});
  });
  expenses.push({id:"b1",store_id:STORE,day:ago(20),label:"Sample setup fee",category:"startup",amount:1000,variable:false},{id:"b2",store_id:STORE,day:ago(5),label:"Bank transaction fee",category:"banking",amount:1.2,variable:false});
  const rules=[]; let rid=0;
  for(const p of Object.values(P)) for(const [u,v] of Object.entries(p.cost)) rules.push({id:"r"+(++rid), store_id:STORE, kind:"qty_cost", label:p.title, value:v, priority:Number(u), active:true});
  const products=Object.values(P).map((p,i)=>({id:"p"+i, store_id:STORE, title:p.title, supplier_cost:null, website_price:p.price[1]}));
  // The old day view, built the old way (order day refunds, 3.5% + $0.60 fees, booked costs only) so "before" pictures are fair.
  const daily=new Map();
  const row=day=>daily.get(day)||daily.set(day,{store_id:STORE,day,orders:0,gross_sales:0,discounts:0,refunds:0,shipping_revenue:0,taxes:0,net_revenue:0,cogs:0,fulfillment_cost:0,payment_fees:0,variable_costs:0,ad_spend:0,platform_purchase_value:0,expenses:0,pre_ad_contribution:0,contribution_profit:0}).get(day);
  for(const o of orders){const d=row(dayOf(new Date(o.created_at)));d.orders++;for(const k of ["gross_sales","refunds","shipping_revenue","net_revenue","cogs","payment_fees"])d[k]=r2(d[k]+o[k])}
  for(const a of ads){const d=row(a.day);d.ad_spend=r2(d.ad_spend+a.spend);d.platform_purchase_value=r2(d.platform_purchase_value+a.purchase_value)}
  for(const e of expenses){const d=row(e.day);d.expenses=r2(d.expenses+e.amount)}
  for(const d of daily.values()){d.pre_ad_contribution=r2(d.net_revenue-d.cogs-d.payment_fees);d.contribution_profit=r2(d.pre_ad_contribution-d.ad_spend-d.expenses)}
  const store={id:STORE,name:"Sample Store",shop_domain:"sample-store.myshopify.com",currency:"USD",timezone:TZ,last_shopify_sync_at:iso(now.getTime()-5*86400000),last_ads_sync_at:iso(now.getTime()-7*60000)};
  const integrations=[{store_id:STORE,provider:"shopify",external_account_id:"sample-store.myshopify.com",status:"connected",last_sync_at:iso(now.getTime()-5*86400000),last_error:null,metadata:{}},
    {store_id:STORE,provider:"meta",external_account_id:"act_1000000000000001",status:"connected",last_sync_at:iso(now.getTime()-7*60000),last_error:null,metadata:{account_name:"Sample Ad Account"}},
    {store_id:STORE,provider:"reign",external_account_id:"key_sample",status:"connected",last_sync_at:iso(now.getTime()-4*60000),last_error:null,metadata:{}}];
  return {store, integrations, runs:[{provider:"shopify",status:"success",started_at:iso(now.getTime()-5*86400000),finished_at:iso(now.getTime()-5*86400000)}],
    tables:{order_profitability:orders, orders:names.map((n,i)=>Object.assign({store_id:STORE,created_at:orders.find(o=>o.order_name===n.order_name).created_at},n)), order_items:items, ad_daily:ads, expenses, reign_transactions:tx, reign_subscriptions:subs,
      cost_rules:rules, products, daily_profit:[...daily.values()].sort((a,b)=>a.day<b.day?-1:1), data_freshness:[{store_id:STORE,latest_ad_day:today,latest_ad_update_at:iso(now.getTime()-7*60000),latest_real_order_at:orders[orders.length-1].created_at,last_ads_sync_at:store.last_ads_sync_at,last_shopify_sync_at:store.last_shopify_sync_at}]}};
};
