const S="a2a4e8b2-c341-477c-a6a7-95cdb3cc8ad9", tok="a".repeat(64);
const hex=async(x:string)=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(x)))].map(b=>b.toString(16).padStart(2,"0")).join("");
const H=3600000,ago=(h:number)=>new Date(Date.now()-h*H).toISOString(), m=(a:number)=>({shopMoney:{amount:String(a)}});
const db:any=(globalThis as any).__db={calls:[],sync_automation:[{store_id:S,enabled:true,secret_hash:await hex(tok)}],stores:[{id:S,last_shopify_sync_at:ago(150)}],
 integration_credentials:[{id:"c",store_id:S,provider:"shopify",status:"connected",external_account_id:"x.myshopify.com",access_token:"t",updated_at:ago(1),metadata:{}}],orders:[],order_items:[],order_attributions:[],products:[],variants:[],sync_runs:[],cost_rules:[],tracking_sessions:[]};
const mk=(i:number,o:any={})=>({id:"gid://o/"+i,name:"#"+i,createdAt:ago(140-i/2),updatedAt:ago(140-i/2),currencyCode:"USD",displayFinancialStatus:"PAID",test:false,cartToken:"c"+i,customAttributes:[],currentSubtotalPriceSet:m(20),currentTotalDiscountsSet:m(0),totalRefundedSet:m(0),netPaymentSet:m(24.95),currentShippingPriceSet:m(4.95),currentTotalTaxSet:m(0),paymentGatewayNames:["kurv"],transactions:[],
 customerJourneySummary:i%2?{lastVisit:{landingPage:"https://s.com/?fbclid=1&utm_content=9"}}:null,lineItems:{nodes:[{id:"l"+i+"a",name:"Tool",quantity:1,currentQuantity:1,originalUnitPriceSet:m(20),variant:{id:"v1",title:"d",product:{id:"p1",title:"Tool"}}},{id:"l"+i+"b",name:"Gift",quantity:1,currentQuantity:1,variant:{id:"v2",title:"d",product:{id:"p2",title:"Gift"}}}]},...o});
let shop:any[]=Array.from({length:130},(_,i)=>mk(i+1));
globalThis.fetch=(async(_u:any,init:any)=>{const b=JSON.parse(init.body),q=b.query,v=b.variables||{};const R=(data:any)=>new Response(JSON.stringify({data}));
 if(q.includes("PTSyncProbe"))return R({shop:{name:"P",plan:{displayName:"Basic"}},currentAppInstallation:{accessScopes:["read_orders","read_products","read_customers"].map(handle=>({handle}))}});
 if(q.includes("PTOrders")){const since=v.query.match(/'(.*)'/)[1];const all=shop.filter(o=>o.updatedAt>=since).sort((a,b)=>a.updatedAt>b.updatedAt?1:-1);const at=Number(v.after||0);return R({orders:{pageInfo:{hasNextPage:at+50<all.length,endCursor:String(at+50)},nodes:all.slice(at,at+50)}})}
 if(q.includes("PTRepair"))return R({nodes:v.ids.map((id:string)=>shop.find(o=>o.id===id)||null)});
 if(q.includes("PTCount")){const [a,z]=[...v.query.matchAll(/'(.*?)'/g)].map((x:any)=>x[1]);return R({ordersCount:{count:shop.filter(o=>o.createdAt>=a&&o.createdAt<=z).length}})}
 throw new Error("unexpected "+q)}) as any;
let handler:any;(Deno as any).serve=(h:any)=>{handler=h}; 
await import("../../supabase/functions/profit-api/index.ts");
const go=async()=>{db.calls.length=0;const r=await handler(new Request("http://x",{method:"POST",headers:{"x-pt-automation":"1",authorization:"Bearer "+tok},body:JSON.stringify({action:"syncShopify",store_id:S})}));return [r.status,await r.json(),db.calls.length]};
const ok=(c:any,t:string)=>{console.log((c?"ok   ":"FAIL ")+t);if(!c)Deno.exitCode=1};
let [s,r,c]=await go(); console.log(s,r.message,r.check,"db calls",c); ok(db.orders.length===130&&db.order_items.length===260,"first run saves all 130 orders, 260 lines"); ok(c<70,"few database calls"); ok(r.check.match,"counts match"); ok(new Set(db.order_attributions.map((a:any)=>a.order_id)).size===130,"every order has a source");
[s,r,c]=await go(); ok(s===200&&r.rows===0,"second run changes nothing ("+c+" calls)");
shop.push(mk(131,{createdAt:ago(.2),updatedAt:ago(.2)})); Object.assign(shop[4],{updatedAt:ago(.1),displayFinancialStatus:"PARTIALLY_REFUNDED",totalRefundedSet:m(10),netPaymentSet:m(14.95),currentSubtotalPriceSet:m(20)}); shop[5].updatedAt=ago(.1);shop[5].lineItems.nodes.pop();
[s,r]=await go(); const five=db.orders.find((o:any)=>o.order_name==="#5"); ok(r.rows===3,"new, refunded and edited orders only"); ok(Math.abs(five.net_revenue-14.95)<.001&&five.refunds===10,"partial refund keeps the right money"); ok(db.order_items.length===261,"removed line is gone, new lines in"); ok(five.financial_status==="PARTIALLY_REFUNDED","status updated");
shop.push(mk(132,{createdAt:ago(.15),updatedAt:ago(.15)})); db.failOn="delete order_attributions"; [s]=await go(); ok(s===500,"a cut-off run is reported as failed"); [s,r]=await go(); ok(s===200&&db.order_attributions.some((a:any)=>a.order_id===db.orders.find((o:any)=>o.order_name==="#132").id),"the next run finishes the job");
db.order_items=db.order_items.filter((i:any)=>i.order_id!==five.id); await go(); ok(db.order_items.filter((i:any)=>i.order_id===five.id).length===2,"an order with no products gets repaired");
const lost=db.orders.find((o:any)=>o.order_name==="#100"); db.orders=db.orders.filter((o:any)=>o!==lost); [s,r]=await go(); ok(!r.check.match,"a missing order is noticed"); [s,r]=await go(); ok(r.check.match&&db.orders.some((o:any)=>o.order_name==="#100"),"and brought back on the next run");
db.sync_runs.push({store_id:S,provider:"shopify",status:"running",started_at:ago(.01)}); [s,r]=await go(); ok(/already/.test(r.message),"two runs never overlap");
