const test=require("node:test"),assert=require("node:assert/strict");
const L=require("../ledger.js");
const TZ="America/Los_Angeles";
const near=(a,b,msg)=>assert.ok(Math.abs(a-b)<0.006,(msg||"")+" expected "+b+" got "+a);

let seq=0;
function order(o){
  seq++;
  return Object.assign({id:"o"+seq, shopify_order_id:"gid://shopify/Order/"+seq, order_name:"#"+(1000+seq), created_at:"2026-12-20T18:00:00Z",
    financial_status:"PAID", net_revenue:0, refunds:0, taxes:0, cogs:0, payment_fees:0, payment_fee_estimated:true, payment_fee_source:"custom"}, o);
}
function item(orderId, title, qty, extra){return Object.assign({order_id:orderId, product_title:title, variant_title:"Default Title", quantity:qty, gross_sales:0, discounts:0, refunds:0, cogs:0}, extra||{})}
function tx(o){return Object.assign({reign_id:"t"+(++seq), created_at:"2026-12-20T18:00:30Z", type:"direct_sale_no_vault", subscription_type:"one_time", outcome:"succeeded", amount_cents:0, billing_cycle:0, is_upsell:false, is_salvage:false, customer_id:"c"+seq}, o)}
const COSTS={"Pickup Tool":{1:8,2:11.5,3:17.5},"Neck Relaxer":{1:8,2:14},"Clippers":{1:7.5}};

/* ---------- days ---------- */
test("days follow the store's time zone, not UTC",()=>{
  assert.equal(L.dayOf("2026-12-21T07:59:59Z",TZ),"2026-12-20");
  assert.equal(L.dayOf("2026-12-21T08:00:00Z",TZ),"2026-12-21");
  assert.equal(L.dayOf("2026-07-04T06:59:59Z",TZ),"2026-07-03"); // summer time
  assert.equal(L.dayOf("2026-12-21T04:59:59Z","America/New_York"),"2026-12-20");
});
test("day maths",()=>{
  assert.equal(L.addDays("2026-12-31",1),"2027-01-01");
  assert.equal(L.daysBetween("2026-12-25","2027-01-01"),7);
  assert.deepEqual(L.eachDay("2026-12-30","2027-01-01"),["2026-12-30","2026-12-31","2027-01-01"]);
});

/* ---------- what counts ---------- */
test("test orders and voided orders never count",()=>{
  const real=order({net_revenue:14.9}), flagged=order({net_revenue:1,is_test:true}), mid=order({net_revenue:1}), voided=order({net_revenue:0,financial_status:"VOIDED"});
  const led=L.buildLedger({tz:TZ, costTable:COSTS, orders:[real,flagged,mid,voided],
    items:[item(real.id,"Pickup Tool",1), item(mid.id,"MID Test",1), item(voided.id,"Pickup Tool",3)]});
  const t=L.totals(led,"2026-12-20","2026-12-20");
  assert.equal(t.orders,1); near(t.sales,14.9); assert.equal(led.skippedTest,2); assert.equal(led.skippedVoided,1);
});
test("the same order loaded twice counts once",()=>{
  const a=order({net_revenue:20});
  const led=L.buildLedger({tz:TZ, costTable:COSTS, orders:[a,Object.assign({},a)], items:[item(a.id,"Pickup Tool",1)]});
  assert.equal(L.totals(led,"2026-12-20","2026-12-20").orders,1); assert.equal(led.duplicates,1);
});
test("a sale lands on the store day it was placed",()=>{
  const late=order({net_revenue:10,created_at:"2026-12-21T07:30:00Z"}), next=order({net_revenue:10,created_at:"2026-12-21T08:30:00Z"});
  const led=L.buildLedger({tz:TZ, costTable:{}, orders:[late,next], items:[]});
  near(L.totals(led,"2026-12-20","2026-12-20").sales,10); near(L.totals(led,"2026-12-21","2026-12-21").sales,10);
});

/* ---------- refunds ---------- */
test("a refund counts once, on the day the money went back",()=>{
  const o=order({net_revenue:0,refunds:39.99,financial_status:"REFUNDED",created_at:"2026-12-29T09:01:00Z"});
  const led=L.buildLedger({tz:TZ, costTable:{}, orders:[o], items:[item(o.id,"vip_initial_sp2566",1)],
    reignTx:[tx({type:"capture",subscription_type:"initial",amount_cents:3999,created_at:"2026-12-29T09:01:10Z"}),
             tx({type:"refund",subscription_type:"initial",amount_cents:3999,created_at:"2026-12-30T17:00:00Z"})]});
  const d29=L.totals(led,"2026-12-29","2026-12-29"), d30=L.totals(led,"2026-12-30","2026-12-30"), both=L.totals(led,"2026-12-29","2026-12-30");
  near(d29.sales,39.99); near(d29.refunds,0); near(d30.sales,0); near(d30.refunds,39.99); near(both.netSales,0); near(both.refunds,39.99);
});
test("a refund with no Reign record stays on the order day and is flagged",()=>{
  const o=order({net_revenue:5,refunds:9.95});
  const led=L.buildLedger({tz:TZ, costTable:COSTS, orders:[o], items:[item(o.id,"Pickup Tool",1)], reignTx:[]});
  const t=L.totals(led,"2026-12-20","2026-12-20");
  near(t.sales,14.95); near(t.refunds,9.95); assert.equal(t.refundDateUnknown,1);
});
test("two refunds of the same amount are each used once",()=>{
  const a=order({net_revenue:0,refunds:39.99,created_at:"2026-12-20T09:00:00Z"}), b=order({net_revenue:0,refunds:39.99,created_at:"2026-12-21T09:00:00Z"});
  const led=L.buildLedger({tz:TZ, costTable:{}, orders:[a,b], items:[item(a.id,"vip_initial",1),item(b.id,"vip_initial",1)],
    reignTx:[tx({type:"refund",subscription_type:"initial",amount_cents:3999,created_at:"2026-12-22T20:00:00Z"}),tx({type:"refund",subscription_type:"initial",amount_cents:3999,created_at:"2026-12-23T20:00:00Z"})]});
  near(L.totals(led,"2026-12-22","2026-12-22").refunds,39.99); near(L.totals(led,"2026-12-23","2026-12-23").refunds,39.99);
  near(L.totals(led,"2026-12-01","2026-12-31").refunds,79.98);
});
test("net sales for a day match Shopify's way of counting (sales that day minus money sent back that day)",()=>{
  // Shaped like a real day: 3 product orders, 1 VIP paid, 1 VIP voided the same day, 1 older order refunded today.
  const p1=order({net_revenue:24.85}), p2=order({net_revenue:34.8}), p3=order({net_revenue:14.9});
  const vipPaid=order({net_revenue:39.99,created_at:"2026-12-20T09:03:00Z"}), vipVoid=order({net_revenue:0,refunds:39.99,financial_status:"REFUNDED",created_at:"2026-12-20T09:02:00Z"});
  const old=order({net_revenue:0,refunds:28.85,financial_status:"REFUNDED",created_at:"2026-12-15T20:00:00Z"});
  const led=L.buildLedger({tz:TZ, costTable:COSTS, orders:[p1,p2,p3,vipPaid,vipVoid,old],
    items:[item(p1.id,"Pickup Tool",2),item(p2.id,"Pickup Tool",3),item(p3.id,"Pickup Tool",1),item(vipPaid.id,"vip_initial_sp2566",1),item(vipVoid.id,"vip_initial_sp2566",1),item(old.id,"Pickup Tool",1)],
    reignTx:[tx({type:"void",subscription_type:"initial",amount_cents:3999,created_at:"2026-12-20T09:10:00Z"}),tx({type:"refund",amount_cents:2885,created_at:"2026-12-20T21:00:00Z"})]});
  const t=L.totals(led,"2026-12-20","2026-12-20");
  near(t.sales,154.53); near(t.refunds,68.84); near(t.netSales,85.69);
  assert.equal(t.orders,3); assert.equal(t.vipCharges,1); assert.equal(t.vipVoided,1); assert.equal(t.shopifyOrders,5);
  near(t.vipPaid,0+39.99-0); // one paid, the voided one nets to zero
});

/* ---------- fees ---------- */
test("fees are a marked guess of 8.7% + $0.30 when there is no real fee",()=>{
  const o=order({net_revenue:24.85,payment_fees:1.47});
  const led=L.buildLedger({tz:TZ, costTable:COSTS, orders:[o], items:[item(o.id,"Pickup Tool",2)]});
  const t=L.totals(led,"2026-12-20","2026-12-20");
  near(t.fees,24.85*0.087+0.30); assert.equal(t.feesAreGuess,true); near(t.feesGuess,t.fees);
});
test("a real fee is used as it is and not marked a guess",()=>{
  const o=order({net_revenue:24.85,payment_fees:1.02,payment_fee_estimated:false,payment_fee_source:"shopify_actual"});
  const t=L.totals(L.buildLedger({tz:TZ, costTable:COSTS, orders:[o], items:[item(o.id,"Pickup Tool",2)]}),"2026-12-20","2026-12-20");
  near(t.fees,1.02); assert.equal(t.feesAreGuess,false);
});
test("a refunded sale still paid its fee, a voided one did not",()=>{
  const refunded=order({net_revenue:0,refunds:39.99}), voided=order({net_revenue:0,refunds:39.99});
  const led=L.buildLedger({tz:TZ, costTable:{}, orders:[refunded,voided], items:[item(refunded.id,"vip_initial",1),item(voided.id,"vip_initial",1)],
    reignTx:[tx({type:"refund",subscription_type:"initial",amount_cents:3999,created_at:"2026-12-20T18:05:00Z"}),tx({type:"void",subscription_type:"initial",amount_cents:3999,created_at:"2026-12-20T18:06:00Z"})]});
  near(L.totals(led,"2026-12-20","2026-12-20").fees,39.99*0.087+0.30);
});

/* ---------- product cost ---------- */
test("cost uses the saved price for the number of units in the order",()=>{
  const o=order({net_revenue:34.8});
  assert.equal(L.orderCost(o,[item(o.id,"Pickup Tool",3),item(o.id,"🎁 FREE Mystery Gift",1),item(o.id,"Shipping Protection",1)],COSTS).cost,17.5);
});
test("two colors of one product are one 2-unit order, not two 1-unit orders",()=>{
  const o=order({net_revenue:34.85});
  const c=L.orderCost(o,[item(o.id,"Neck Relaxer",1,{variant_title:"Grey"}),item(o.id,"Neck Relaxer",1,{variant_title:"Red"})],COSTS);
  assert.equal(c.cost,14); assert.deepEqual(c.missing,[]);
});
test("a '2 clippers' variant is 2 units, and a missing 2-unit cost is never guessed",()=>{
  assert.equal(L.unitsOf(item("x","Clippers",1,{variant_title:"2 clippers"})),2);
  assert.equal(L.unitsOf(item("x","Clippers",1,{variant_title:"1 clipper"})),1);
  assert.equal(L.unitsOf(item("x","Rat",1,{variant_title:"Buy 2 / White"})),2);
  assert.equal(L.unitsOf(item("x","Sneakers",1,{variant_title:"13C"})),1);
  const o=order({net_revenue:24.9});
  const c=L.orderCost(o,[item(o.id,"Clippers",1,{variant_title:"2 clippers"})],COSTS);
  assert.deepEqual(c.missing,["Clippers"]); assert.equal(c.cost,0);
});
test("a missing tier is not filled in from other tiers",()=>{
  const o=order({net_revenue:44.75});
  assert.deepEqual(L.orderCost(o,[item(o.id,"Pickup Tool",4)],COSTS).missing,["Pickup Tool"]);
});
test("a real supplier cost on the order beats the saved price",()=>{
  const o=order({net_revenue:24.85});
  assert.equal(L.orderCost(o,[item(o.id,"Pickup Tool",2,{cogs:13.8})],COSTS).cost,13.8);
});
test("missing cost means no profit number, only 'cost missing'",()=>{
  const a=order({net_revenue:24.85}), b=order({net_revenue:47.89});
  const led=L.buildLedger({tz:TZ, costTable:COSTS, orders:[a,b], items:[item(a.id,"Pickup Tool",2),item(b.id,"Sneakers",1)]});
  const t=L.totals(led,"2026-12-20","2026-12-20");
  assert.equal(t.costMissing,true); assert.equal(t.profit,null); assert.deepEqual(t.costMissingTitles,["Sneakers"]); assert.equal(t.costMissingOrders,1);
});
test("VIP charges and free gifts have no product cost and are never 'cost missing'",()=>{
  const v=order({net_revenue:39.99});
  const t=L.totals(L.buildLedger({tz:TZ, costTable:{}, orders:[v], items:[item(v.id,"vip_initial_sp2566",1)]}),"2026-12-20","2026-12-20");
  assert.equal(t.costMissing,false); assert.equal(t.cost,0); assert.equal(t.vipCharges,1); assert.equal(t.orders,0);
});

/* ---------- profit ---------- */
test("profit = sales - refunds - product cost - fees - ad spend - bills, each once",()=>{
  const a=order({net_revenue:24.85}), b=order({net_revenue:14.9}), v=order({net_revenue:39.99});
  const led=L.buildLedger({tz:TZ, costTable:COSTS, orders:[a,b,v], items:[item(a.id,"Pickup Tool",2),item(b.id,"Pickup Tool",1),item(v.id,"vip_initial",1)],
    ads:[{day:"2026-12-20",spend:20,purchases:2,purchase_value:39.75},{day:"2026-12-20",spend:5.5,purchases:0,purchase_value:0}],
    expenses:[{day:"2026-12-20",amount:25,category:"dispute_alert"},{day:"2026-12-20",amount:2,category:"software"}]});
  const t=L.totals(led,"2026-12-20","2026-12-20");
  const fees=(24.85+14.9+39.99)*0.087+0.9;
  near(t.sales,79.74); near(t.cost,19.5); near(t.fees,fees); near(t.adSpend,25.5); near(t.bills,27); near(t.chargebackFees,25);
  near(t.profit,79.74-19.5-fees-25.5-27);
  near(t.roas,39.75/25.5); near(t.roasWithVip,79.74/25.5); near(t.cpa,12.75);
});
test("ROAS is blank, not zero or infinite, when nothing was spent",()=>{
  const a=order({net_revenue:24.85});
  const t=L.totals(L.buildLedger({tz:TZ, costTable:COSTS, orders:[a], items:[item(a.id,"Pickup Tool",2)]}),"2026-12-20","2026-12-20");
  assert.equal(t.roas,null); assert.equal(t.roasWithVip,null); assert.equal(t.cpa,null);
});

/* ---------- VIP ---------- */
test("VIP money is captured charges only: an approved hold is not money, and voids and refunds come off",()=>{
  const rows=[tx({type:"pre_auth",subscription_type:"initial",amount_cents:3999}),tx({type:"capture",subscription_type:"initial",amount_cents:3999}),
    tx({type:"pre_auth",subscription_type:"initial",outcome:"failed",amount_cents:3999}),
    tx({type:"capture",subscription_type:"rebill",billing_cycle:1,amount_cents:2999}),
    tx({type:"void",subscription_type:"initial",amount_cents:3999}),tx({type:"direct_sale_no_vault",amount_cents:1490})];
  const v=L.vipMoney(rows,TZ,"2026-12-20","2026-12-20");
  near(v.paid,69.98); near(v.back,39.99); near(v.net,29.99); assert.equal(v.charges,2); assert.equal(v.failedAttempts,1);
  assert.deepEqual(v.prices.map(p=>p.price).sort(),[29.99,39.99]);
});
test("VIP by product: running, ended, paid, failed, cancels, refunds and real money per buyer",()=>{
  const now=new Date("2026-12-30T20:00:00Z");
  const subs=[
    {customer_id:"a",status:"active",billing_cycle:0,next_billing_at:"2027-01-05T00:00:00Z",product_names:"Pickup Tool, 🎁 FREE Mystery Gift"},
    {customer_id:"b",status:"active",billing_cycle:1,next_billing_at:"2027-01-22T00:00:00Z",product_names:"Shipping Protection, Pickup Tool, 🎁 FREE Mystery Gift"},
    {customer_id:"c",status:"salvage",billing_cycle:0,next_billing_at:"2027-01-01T00:00:00Z",product_names:"Pickup Tool"},
    {customer_id:"d",status:"canceled",billing_cycle:1,next_billing_at:"2027-01-20T00:00:00Z",product_names:"Pickup Tool"},
    {customer_id:"e",status:"canceled",billing_cycle:0,next_billing_at:"2026-12-26T00:00:00Z",product_names:"MID Test"}];
  const txs=[tx({customer_id:"b",type:"capture",subscription_type:"initial",amount_cents:3999}),
    tx({customer_id:"c",type:"pre_auth",subscription_type:"initial",outcome:"failed",amount_cents:3999}),
    tx({customer_id:"d",type:"capture",subscription_type:"initial",amount_cents:3999}),tx({customer_id:"d",type:"refund",subscription_type:"initial",amount_cents:3999})];
  const rows=L.vipByProduct(subs,txs,now,["Pickup Tool"]);
  assert.equal(rows.length,1); const r=rows[0];
  assert.deepEqual([r.trials,r.running,r.ended,r.paid,r.failed,r.cancels,r.refunds],[4,1,3,1,1,1,1]);
  near(r.money,39.99); near(r.payRate,1/3); near(r.moneyPerBuyer,10);
});
test("expected VIP is a guess and stays at zero when no trial has ended yet",()=>{
  assert.deepEqual(L.expectedVip(10,null,39.99),{amount:0,guess:true,known:false});
  const e=L.expectedVip(10,0.5,39.99); assert.equal(e.guess,true); near(e.amount,10*0.5*39.99*(1-0.087));
});

/* ---------- payments matched to orders ---------- */
test("each order finds its own Reign payment once; leftovers are reported",()=>{
  const a=order({net_revenue:14.95,created_at:"2026-12-20T18:00:00Z"}), b=order({net_revenue:14.95,created_at:"2026-12-20T18:04:00Z"}), c=order({net_revenue:22.85,created_at:"2026-12-20T19:00:00Z"});
  const pays=[tx({amount_cents:1495,created_at:"2026-12-20T18:00:20Z"}),tx({amount_cents:1495,created_at:"2026-12-20T18:04:10Z",is_upsell:true,type:"direct_sale"}),tx({amount_cents:9900,created_at:"2026-12-20T20:00:00Z"})];
  const led=L.buildLedger({tz:TZ, costTable:COSTS, orders:[a,b,c], items:[], reignTx:pays});
  const byId=Object.fromEntries(led.rows.map(r=>[r.id,r]));
  assert.equal(byId[a.id].matchedPayment,true); assert.equal(byId[a.id].upsell,false);
  assert.equal(byId[b.id].upsell,true); assert.equal(byId[c.id].matchedPayment,false);
  assert.equal(led.unmatchedPayments.length,1);
});

/* ---------- campaign labels ---------- */
test("$35 spent with no sale = Turn off",()=>{
  assert.equal(L.campaignLabel({spend:35,purchases:0,ageDays:1}).label,"Turn off");
  assert.equal(L.campaignLabel({spend:34.99,purchases:0,ageDays:9}).label,"Watch");
});
test("under 7 days and close to breakeven = Watch",()=>{
  const v=L.campaignLabel({spend:100,purchases:6,ageDays:3,profit:-20,profitWithVip:-10,cpa:16.6,breakevenCpa:15});
  assert.equal(v.label,"Watch"); assert.match(v.reason,/Close to breakeven/);
});
test("under 7 days and far from breakeven is still Watch, never an early Turn off",()=>{
  const v=L.campaignLabel({spend:100,purchases:2,ageDays:3,profit:-80,profitWithVip:-70,cpa:50,breakevenCpa:15});
  assert.equal(v.label,"Watch"); assert.match(v.reason,/Far from breakeven/);
});
test("over 7 days and losing money even with VIP = Turn off",()=>{
  assert.equal(L.campaignLabel({spend:400,purchases:20,ageDays:8,profit:-90,profitWithVip:-15,cpa:20,breakevenCpa:15}).label,"Turn off");
  assert.equal(L.campaignLabel({spend:400,purchases:20,ageDays:7,profit:-90,profitWithVip:-15,cpa:20,breakevenCpa:15}).label,"Turn off");
});
test("over 7 days and in profit once VIP counts = Keep",()=>{
  const v=L.campaignLabel({spend:400,purchases:20,ageDays:12,profit:-40,profitWithVip:60,cpa:20,breakevenCpa:15,usesGuess:true});
  assert.equal(v.label,"Keep"); assert.match(v.reason,/once VIP counts/); assert.match(v.reason,/guess/);
});
test("no label pretends to know profit when a cost is missing",()=>{
  const v=L.campaignLabel({spend:80,purchases:5,ageDays:9,profit:null,profitWithVip:null,costMissing:true});
  assert.equal(v.label,"Watch"); assert.match(v.reason,/Cost missing/);
});
test("campaign table joins Facebook spend to real orders and real VIP money",()=>{
  const day="2026-12-20";
  const o1=order({net_revenue:24.85}), o2=order({net_revenue:24.85}), v=order({net_revenue:39.99});
  const led=L.buildLedger({tz:TZ, costTable:COSTS, orders:[o1,o2,v], items:[item(o1.id,"Pickup Tool",2),item(o2.id,"Pickup Tool",2),item(v.id,"vip_initial",1)]});
  const ads=[{campaign_id:"1",campaign_name:"Magnetic Pickup Tool | CBO",day:"2026-12-12",spend:30,purchases:0,purchase_value:0,impressions:1000,clicks:20},
    {campaign_id:"1",campaign_name:"Magnetic Pickup Tool | CBO",day,spend:20,purchases:2,purchase_value:49.7,impressions:1000,clicks:30},
    {campaign_id:"2",campaign_name:"Barn Door Guide | CBO",day,spend:36,purchases:0,purchase_value:0,impressions:500,clicks:5}];
  const subs=[{customer_id:"s1",status:"active",billing_cycle:1,next_billing_at:"2027-01-20T00:00:00Z",product_names:"Pickup Tool"}];
  const txs=[tx({customer_id:"s1",type:"capture",subscription_type:"initial",amount_cents:3999,created_at:"2026-12-20T09:00:00Z"})];
  const rows=L.campaignTable({ads, ledger:led, subs, reignTx:txs, start:day, end:day, today:day, now:new Date("2026-12-20T23:00:00Z"),
    productOf:name=>/pickup/i.test(name)?"Pickup Tool":"", knownTitles:["Pickup Tool"]});
  const pick=rows.find(r=>r.campaign_id==="1"), barn=rows.find(r=>r.campaign_id==="2");
  assert.equal(pick.ageDays,9); near(pick.spend,20); near(pick.sales,49.7); near(pick.cpa,10); near(pick.roas,2.485);
  const perOrder=24.85-11.5-(24.85*0.087+0.3);
  near(pick.breakevenCpa,perOrder); near(pick.profit,2*perOrder-20); near(pick.vipPaid,39.99); near(pick.roasWithVip,(49.7+39.99)/20);
  near(pick.life.profit,2*perOrder-50); near(pick.life.profitWithVip,2*perOrder-50+39.99); assert.equal(pick.label,"Keep");
  assert.equal(barn.label,"Turn off"); assert.match(barn.reason,/\$36 spent with no sale/);
});
test("CTR uses link clicks over impressions",()=>{
  const g=L.groupAds([{ad_id:"9",spend:10,impressions:2000,clicks:90,raw:{actions:[{action_type:"link_click",value:"50"}]},day:"2026-12-20"}],a=>a.ad_id)[0];
  near(g.ctr,0.025);
});

/* ---------- product page and what-if ---------- */
test("profit per order, breakeven CPA and ROAS, and profit at $10/$15/$20/$25 CPA",()=>{
  const e=L.orderEconomics({price:19.9,shipping:4.95},11.5);
  near(e.revenue,24.85); near(e.fee,24.85*0.087+0.3); near(e.profit,24.85-(24.85*0.087+0.3)-11.5);
  near(e.breakevenCpa,e.profit); near(e.breakevenRoas,24.85/e.profit);
  near(e.at[10],e.profit-10); near(e.at[25],e.profit-25);
});
test("product numbers say 'cost missing' instead of inventing a profit",()=>{
  const e=L.orderEconomics({price:19.95,shipping:4.95},null);
  assert.equal(e.costMissing,true); assert.equal(e.profit,null); assert.equal(e.breakevenCpa,null);
});
test("an order that loses money before ads has a breakeven CPA of zero",()=>{
  const e=L.orderEconomics({price:9.95,shipping:0},12); assert.equal(e.breakevenCpa,0); assert.equal(e.breakevenRoas,null);
});
test("what-if changes price, cost or CPA and saves nothing",()=>{
  const w=L.whatIf({price:14.95,shipping:4.95,cost:8,cpa:15,vipRate:0.4});
  const fee=19.9*0.087+0.3; near(w.profit,19.9-fee-8); near(w.profitAfterAds,19.9-fee-8-15);
  near(w.vip,0.4*(39.99-(39.99*0.087+0.3))); near(w.profitWithVip,w.profitAfterAds+w.vip);
  assert.equal(L.whatIf({price:14.95,cost:"",cpa:10}).profitAfterAds,null);
});

/* ---------- goal ---------- */
test("January goal: what is left and what each remaining day needs",()=>{
  const g=L.goalPace(6200,40000,"2027-01-10","2027-01-01","2027-01-31");
  assert.equal(g.totalDays,31); assert.equal(g.daysElapsed,10); assert.equal(g.daysLeft,21); near(g.remaining,33800);
  near(g.needPerDay,33800/22); assert.equal(g.onPace,false); near(g.evenPace,40000/31);
});
test("before January starts the goal shows the full month",()=>{
  const g=L.goalPace(0,40000,"2026-12-30","2027-01-01","2027-01-31");
  assert.equal(g.started,false); assert.equal(g.daysElapsed,0); near(g.needPerDay,40000/31); assert.equal(g.onPace,null);
});
test("a goal already met needs nothing more",()=>{
  assert.equal(L.goalPace(41000,40000,"2027-01-20","2027-01-01","2027-01-31").needPerDay,0);
});

/* ---------- trust check ---------- */
test("trust check is green only when nothing is off",()=>{
  const a=order({net_revenue:24.85,created_at:"2026-12-19T18:00:00Z"});
  const led=L.buildLedger({tz:TZ, costTable:COSTS, orders:[a], items:[item(a.id,"Pickup Tool",2)], reignTx:[tx({amount_cents:2485,created_at:"2026-12-19T18:00:20Z"})]});
  const facts={day:"2026-12-19",today:"2026-12-20",now:"2026-12-20T20:00:00Z",shopifyLastOk:"2026-12-20T19:45:00Z",adsLastUpdate:"2026-12-20T19:50:00Z",haveReign:true};
  assert.equal(L.trustCheck(led.days.get("2026-12-19"),led,facts).ok,true);
  const stale=L.trustCheck(led.days.get("2026-12-19"),led,Object.assign({},facts,{shopifyLastOk:"2026-12-19T09:00:00Z"}));
  assert.equal(stale.ok,false); assert.match(stale.issues.join(" "),/Shopify has not finished an update/);
});
test("trust check shows how far off we are when the real totals are given",()=>{
  const a=order({net_revenue:24.85,created_at:"2026-12-19T18:00:00Z"});
  const led=L.buildLedger({tz:TZ, costTable:COSTS, orders:[a], items:[item(a.id,"Pickup Tool",2)], ads:[{day:"2026-12-19",spend:40}]});
  const facts={day:"2026-12-19",today:"2026-12-20",now:"2026-12-20T20:00:00Z",shopifyLastOk:"2026-12-20T19:45:00Z",adsLastUpdate:"2026-12-20T19:50:00Z"};
  const same=L.trustCheck(led.days.get("2026-12-19"),led,Object.assign({source:{shopifySales:24.85,facebookSpend:40}},facts));
  assert.equal(same.ok,true); assert.equal(same.shopifyDiff,0); assert.equal(same.facebookDiff,0);
  const off=L.trustCheck(led.days.get("2026-12-19"),led,Object.assign({source:{shopifySales:64.84,facebookSpend:47.34}},facts));
  assert.equal(off.ok,false); near(off.shopifyDiff,-39.99); near(off.facebookDiff,-7.34); assert.match(off.issues.join(" "),/\$39\.99 under Shopify/);
});
test("trust check catches a missing order number, a cost gap and an order with no products",()=>{
  const a=order({net_revenue:24.85,order_name:"#2001",created_at:"2026-12-19T18:00:00Z"}), b=order({net_revenue:19.9,order_name:"#2004",created_at:"2026-12-19T19:00:00Z"});
  const led=L.buildLedger({tz:TZ, costTable:COSTS, orders:[a,b], items:[item(a.id,"Sneakers",1)]});
  const t=L.trustCheck(led.days.get("2026-12-19"),led,{day:"2026-12-19",today:"2026-12-20",now:"2026-12-20T20:00:00Z",allNumbers:new Set([2001,2002,2004])});
  assert.equal(t.ok,false); const text=t.issues.join(" | ");
  assert.match(text,/#2003 missing/); assert.doesNotMatch(text,/#2002/); assert.match(text,/no product cost/); assert.match(text,/without products/);
});

/* ---------- cost check ---------- */
test("cost check lists wrong and missing saved costs and changes nothing",()=>{
  const saved={"Tool Mat":{1:3.9,2:9.7,3:14.1},"Cat Toy":{1:8.8,2:13.9}}, before=JSON.stringify(saved);
  const out=L.compareCosts(saved,{"Tool Mat":{1:6.9,2:9.9,3:14.1},"Cat Toy":{1:8.8,2:13.9,3:18.6},"Clippers":{1:7.5}});
  assert.deepEqual(out.map(x=>x.title+" "+x.units+" "+x.status),["Tool Mat 1 wrong","Tool Mat 2 wrong","Cat Toy 3 missing","Clippers 1 missing"]);
  assert.equal(JSON.stringify(saved),before);
});

/* ---------- older pages ---------- */
test("the older pages get the same corrected day totals",()=>{
  const a=order({net_revenue:24.85,shipping_revenue:4.95}), v=order({net_revenue:39.99}), old=order({net_revenue:0,refunds:14.9,created_at:"2026-12-18T18:00:00Z"});
  const led=L.buildLedger({tz:TZ, costTable:COSTS, orders:[a,v,old], items:[item(a.id,"Pickup Tool",2),item(v.id,"vip_initial",1),item(old.id,"Pickup Tool",1)],
    reignTx:[tx({type:"refund",amount_cents:1490,created_at:"2026-12-20T20:00:00Z"})], ads:[{day:"2026-12-20",spend:30,purchase_value:24.85,purchases:1}], expenses:[{day:"2026-12-20",amount:5}]});
  const rows=L.legacyDailyRows(led,"2026-12-20","2026-12-20","s1"); assert.equal(rows.length,1); const r=rows[0], t=L.totals(led,"2026-12-20","2026-12-20");
  near(r.net_revenue,t.netSales); near(r.net_revenue,24.85+39.99-14.9); near(r.refunds,14.9); near(r.cogs,11.5); near(r.payment_fees,t.fees);
  near(r.ad_spend,30); near(r.expenses,5); near(r.contribution_profit,t.profit); near(r.gross_sales+r.shipping_revenue-r.refunds,r.net_revenue);
  assert.equal(r.orders,1); assert.equal(r.shopify_orders,2);
});

test("a void is only matched to an order from the same day, a later refund to the older order",()=>{
  const older=order({net_revenue:0,refunds:39.99,created_at:"2026-12-29T09:01:00Z"}), sameDay=order({net_revenue:0,refunds:39.99,created_at:"2026-12-30T09:01:00Z"});
  const led=L.buildLedger({tz:TZ, costTable:{}, orders:[older,sameDay], items:[item(older.id,"vip_initial",1),item(sameDay.id,"vip_initial",1)],
    reignTx:[tx({type:"void",subscription_type:"initial",amount_cents:3999,created_at:"2026-12-30T09:10:00Z"}),tx({type:"refund",subscription_type:"initial",amount_cents:3999,created_at:"2026-12-30T17:00:00Z"})]});
  const d29=L.totals(led,"2026-12-29","2026-12-29"), d30=L.totals(led,"2026-12-30","2026-12-30");
  assert.equal(d29.vipCharges,1); assert.equal(d29.vipVoided,0); near(d29.fees,39.99*0.087+0.3);
  assert.equal(d30.vipCharges,0); assert.equal(d30.vipVoided,1); near(d30.fees,0); near(d30.refunds,79.98);
});

/* ---------- bills page ---------- */
test("one-time bills split at $100 and none is lost or counted twice",()=>{
  const bills=[{id:1,day:"2026-12-02",amount:1000},{id:2,day:"2026-12-28",amount:"132.49"},{id:3,day:"2026-12-10",amount:1.19},{id:4,day:"2026-12-20",amount:99.99},{id:5,day:"2026-12-21",amount:100}];
  const b=L.splitBills(bills);
  assert.deepEqual(b.big.map(x=>x.id),[2,5,1]); assert.deepEqual(b.small.map(x=>x.id),[4,3]);
  near(b.bigTotal+b.smallTotal,1333.67); assert.equal(b.big.length+b.small.length,bills.length);
});
test("the small-charges file is a safe spreadsheet",()=>{
  const csv=L.billsCsv([{day:"2026-12-10",label:'Fee, "bank"',category:"banking",amount:1.19},{day:"2026-12-11",label:"=1+1",category:"other",amount:5}],c=>c.toUpperCase());
  assert.equal(csv,'Date,Name,Type,Amount\r\n2026-12-10,"Fee, ""bank""",BANKING,1.19\r\n2026-12-11,\'=1+1,OTHER,5.00');
});

/* ---------- What to do, on All ads ---------- */
test("What to do: live campaigns keep their label, campaigns already off get a result",()=>{
  const c=(o,life)=>Object.assign({label:"Watch",tone:"warn",reason:"r",ageDays:3,first:"2026-12-29",last:"2026-12-31",on:true,costMissing:false,life:Object.assign({purchases:5,profitWithVip:-0.08,expectedVip:9},life)},o);
  const t="2026-12-31";
  let a=L.adVerdict(c(),"ACTIVE",t); assert.equal(a.label,"Watch"); assert.equal(a.day,"2027-01-04"); near(a.profit,-0.08); assert.equal(a.guess,true);
  a=L.adVerdict(c({label:"Turn off",ageDays:10,first:"2026-12-22"}),"ACTIVE",t); assert.equal(a.label,"Turn off"); assert.equal(a.rank,1); assert.equal(a.when,"Now, day 10");
  a=L.adVerdict(c({costMissing:true}),"ACTIVE",t); near(a.profit,-0.08); assert.equal(a.costMissing,true); assert.equal(a.guess,true);
  assert.equal(L.adVerdict(c({label:"Turn off"}),"PAUSED",t).label,"Lost money");
  assert.equal(L.adVerdict(c({label:"Keep"},{profitWithVip:40}),"PAUSED",t).label,"Made money");
  assert.equal(L.adVerdict(c({},{profitWithVip:null}),"PAUSED",t).label,"Can't tell");
  assert.equal(L.adVerdict(null,"ACTIVE",t).label,"New"); assert.equal(L.adVerdict(null,"PAUSED",t).label,"Never ran");
  assert.equal(L.adVerdict(c({on:false}),"UNKNOWN",t).label,"Lost money");
});

/* ---------- estimated profit when a cost is missing ---------- */
test("a missing cost is guessed for the estimate only, and is never mixed into real cost",()=>{
  const costs={"Pickup Tool":{1:8,2:12,6:36}};
  near(L.guessUnits(costs,"Pickup Tool",21),126); near(L.guessUnits(costs,"Pickup Tool",3),18); near(L.guessUnits({X:{2:10}},"X",1),5); assert.equal(L.guessUnits(costs,"Clippers",1),null);
  const known=order({net_revenue:20}), big=order({net_revenue:200}), none=order({net_revenue:10});
  const led=L.buildLedger({tz:TZ,costTable:costs,orders:[known,big,none],items:[item(known.id,"Pickup Tool",1),item(big.id,"Pickup Tool",21),item(none.id,"Clippers",1)],ads:[{day:"2026-12-20",spend:10}]});
  const day=led.rows[0].day, t=L.totals(led,day,day);
  near(led.costShare,0.4); near(t.cost,8); near(t.costGuess,126+4); assert.equal(t.profit,null);
  near(t.profitEstimate,t.profitBeforeMissing-130);
  const m=L.productMargins(led,day,day).get("Clippers"); assert.equal(m.costMissing,true); near(m.cost,4); assert.ok(m.perOrder!=null);
  const r=L.legacyDailyRows(led,day,day,"s")[0]; near(r.contribution_profit,t.profitEstimate); near(r.cogs,138);
});
test("with every cost known the estimate is exactly the profit",()=>{
  const o=order({net_revenue:20}); const led=L.buildLedger({tz:TZ,costTable:{"Pickup Tool":{1:8}},orders:[o],items:[item(o.id,"Pickup Tool",1)]});
  const t=L.totals(led,led.rows[0].day,led.rows[0].day); assert.equal(t.costGuess,0); near(t.profitEstimate,t.profit);
});

test("a payment for a test order is not reported as missing from Shopify",()=>{
  const t=order({net_revenue:1,created_at:"2026-12-20T20:00:00Z"});
  const led=L.buildLedger({tz:TZ,costTable:{},orders:[t],items:[item(t.id,"MID Test",1)],reignTx:[tx({type:"direct_sale",amount_cents:100,created_at:"2026-12-20T20:01:00Z"}),tx({type:"direct_sale",amount_cents:500,created_at:"2026-12-20T20:01:00Z"})]});
  assert.equal(led.skippedTest,1); assert.deepEqual(led.unmatchedPayments.map(p=>p.amount_cents),[500]);
});
