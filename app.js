const SUPABASE_URL="https://mujnjfllyklnuydoiotj.supabase.co";
const SUPABASE_KEY="sb_publishable_Ow4gfh354q6hFXNtkEVIqg_VGUEbvqL";
const sb=supabase.createClient(SUPABASE_URL,SUPABASE_KEY);
const API=SUPABASE_URL+"/functions/v1/profit-api";
const META_API=SUPABASE_URL+"/functions/v1/profit-meta";

const state={session:null,store:null,stores:[],addingStore:false,editingShopify:false,editingMeta:false,addingMeta:false,pendingMetaToken:"",pendingMetaAccounts:[],daily:[],dailyAll:[],previousDaily:[],ads:[],orders:[],products:[],expenses:[],creatives:[],creativeDaily:[],customerDaily:[],customerSummary:null,subscriptions:[],subscriptionSummary:null,subscriptionStatuses:[],cohortMonthly:[],cohortWeekly:[],anomalyAlerts:[],attributionSummary:[],attributionDaily:[],freshness:null,integrations:[],runs:[],catalog:[],assets:[],excludedAds:[],openAd:null,range:7,provider:"all",adAccount:"",adQuery:"",adCampaign:"",adSet:"",adStatus:"active",adSort:"spend",authMode:"signin",autoRangeAdjusted:false};

const $=id=>document.getElementById(id);
const money=(v,c="USD")=>new Intl.NumberFormat("en-US",{style:"currency",currency:c,maximumFractionDigits:2}).format(Number(v||0));
const pct=v=>new Intl.NumberFormat("en-US",{style:"percent",maximumFractionDigits:1}).format(Number(v||0));
const n=v=>Number(v||0);
const sum=(arr,key)=>arr.reduce((s,x)=>s+n(x[key]),0);
const esc=s=>String(s??"").replace(/[&<>"']/g,m=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[m]));
const localISO=(d=new Date())=>{const y=d.getFullYear(),m=String(d.getMonth()+1).padStart(2,"0"),day=String(d.getDate()).padStart(2,"0");return y+"-"+m+"-"+day};
const addLocalDays=(days,from=new Date())=>{const d=new Date(from);d.setDate(d.getDate()+days);return localISO(d)};
const storeZone=()=>state.store?.timezone||"America/Los_Angeles";
const storeToday=()=>new Intl.DateTimeFormat("en-CA",{timeZone:storeZone(),year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
const shiftDate=(dateStr,days)=>{const [y,m,d]=dateStr.split("-").map(Number);return new Date(Date.UTC(y,m-1,d+days)).toISOString().slice(0,10)};
const isoStart=days=>days>=3000?"0001-01-01":shiftDate(storeToday(),-(days-1));
const zonedMidnight=dateStr=>{
  if(dateStr==="0001-01-01")return "0001-01-01T00:00:00Z";
  const tz=storeZone();
  const utc=new Date(dateStr+"T00:00:00Z");
  const fmt=new Intl.DateTimeFormat("en-US",{timeZone:tz,hourCycle:"h23",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit"});
  const read=d=>{const p=Object.fromEntries(fmt.formatToParts(d).map(x=>[x.type,x.value]));return Date.UTC(+p.year,+p.month-1,+p.day,+p.hour,+p.minute,+p.second)};
  const target=Date.UTC(+dateStr.slice(0,4),+dateStr.slice(5,7)-1,+dateStr.slice(8,10));
  return new Date(utc.getTime()-(read(utc)-target)).toISOString();
};
const zoneLabel=()=>storeZone()==="America/Los_Angeles"?"Pacific time":storeZone().replace(/_/g," ");
const toast=(msg,type="good")=>{const box=$("toast");box.querySelectorAll(".toast").forEach(x=>x.remove());const d=document.createElement("div");d.className="toast "+type;d.textContent=msg;box.appendChild(d);setTimeout(()=>d.remove(),4200)};

async function invoke(action,payload={}){
  const token=state.session?.access_token;
  if(!token) throw new Error("Sign in first");
  const r=await fetch(API,{method:"POST",headers:{"content-type":"application/json","authorization":"Bearer "+token,"apikey":SUPABASE_KEY},body:JSON.stringify({action,store_id:state.store?.id||null,...payload})});
  const j=await r.json().catch(()=>({}));
  if(!r.ok) throw new Error(j.error||"Request failed");
  return j;
}
async function invokeMeta(action,payload={}){
  const token=state.session?.access_token;
  if(!token) throw new Error("Sign in first");
  const r=await fetch(META_API,{method:"POST",headers:{"content-type":"application/json","authorization":"Bearer "+token,"apikey":SUPABASE_KEY},body:JSON.stringify({action,store_id:state.store?.id||null,...payload})});
  const j=await r.json().catch(()=>({}));
  if(!r.ok) throw new Error(j.error||"Request failed");
  return j;
}
function metaAccountKey(id){return String(id||"").replace(/^act_/,"")}
function connectedMetaAccounts(){
  return state.integrations.filter(x=>x.provider==="meta" && (x.status==="connected"||x.status==="error") && x.external_account_id && x.external_account_id!=="auto");
}

// Only retry transport failures. Never retry invalid credentials or other Auth errors.
const isNetworkFailure=err=>err?.name==="AuthRetryableFetchError"||
  /networkerror|failed to fetch|load failed|network request failed/i.test(String(err?.message||""));
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function authWithNetworkRetry(operation){
  try{
    const result=await operation();
    if(!isNetworkFailure(result?.error))return result;
  }catch(err){
    if(!isNetworkFailure(err))throw err;
  }
  await delay(900);
  return await operation();
}
function authErrorMessage(err){
  if(isNetworkFailure(err))return "Couldn't reach the sign-in service. Check your connection and try again. If this keeps happening, check the Supabase project status.";
  return err?.message||String(err);
}
async function boot(){
  try{
    const {data,error}=await authWithNetworkRetry(()=>sb.auth.getSession());
    if(error)throw error;
    state.session=data?.session||null;
    showAuth(!state.session);
    if(state.session)await loadAll();
  }catch(err){
    state.session=null;
    showAuth(true);
    $("auth-msg").textContent=authErrorMessage(err);
  }
}
function showAuth(show){
  if(show&&document.getElementById("pt-data-warning"))document.getElementById("pt-data-warning").hidden=true;
  $("auth-screen").classList.toggle("hidden",!show);
  $("app").classList.toggle("hidden",show);
  if(!show) paintProfile();
}

document.querySelectorAll(".auth-tab").forEach(b=>b.onclick=()=>{
  state.authMode=b.dataset.auth;
  document.querySelectorAll(".auth-tab").forEach(x=>x.classList.toggle("active",x===b));
  document.querySelectorAll(".signup-only").forEach(x=>x.classList.toggle("hidden",state.authMode!=="signup"));
  $("auth-form").querySelector("button").textContent=state.authMode==="signup"?"Create account":"Sign in";
  $("auth-msg").textContent="";
});

$("auth-form").onsubmit=async e=>{
  e.preventDefault();
  const form=$("auth-form"),button=form.querySelector("button");
  if(button.disabled)return;
  const email=$("auth-email").value.trim(),password=$("auth-password").value,store_name=$("auth-store").value.trim();
  button.disabled=true;
  $("auth-msg").textContent="Connecting securely…";
  try{
    if(state.authMode==="signup"){
      const {data,error}=await authWithNetworkRetry(()=>sb.auth.signUp({email,password,options:{data:{store_name}}}));if(error)throw error;
      if(!data.session){$("auth-msg").textContent="Account created. Check your email to verify, then sign in.";return}
      state.session=data.session;
    }else{
      const {data,error}=await authWithNetworkRetry(()=>sb.auth.signInWithPassword({email,password}));if(error)throw error;
      if(!data.session)throw new Error("Sign-in did not return a session. Please try again.");
      state.session=data.session;
    }
    showAuth(false);await loadAll();
  }catch(err){$("auth-msg").textContent=authErrorMessage(err)}
  finally{button.disabled=false}
};

$("signout-btn").onclick=async()=>{await sb.auth.signOut();state.session=null;showAuth(true)};

$("menu-btn")?.addEventListener("click", ()=>document.body.classList.toggle("nav-open"));
$("nav-backdrop")?.addEventListener("click", ()=>document.body.classList.remove("nav-open"));
document.querySelectorAll("#nav button").forEach(b=>b.onclick=()=>openPage(b.dataset.page));
document.querySelectorAll("[data-jump]").forEach(b=>b.onclick=()=>openPage(b.dataset.jump));
function openPage(page){
  document.body.classList.remove("nav-open");
  document.querySelectorAll("#nav button").forEach(b=>b.classList.toggle("active",b.dataset.page===page));
  document.querySelectorAll(".page").forEach(p=>p.classList.toggle("active",p.id==="page-"+page));
  $("page-title").textContent=page[0].toUpperCase()+page.slice(1);
  $("page-kicker").textContent=({overview:"FINANCIAL TRUTH",profit:"CONTRIBUTION ECONOMICS",ads:"MEDIA PERFORMANCE",creatives:"CREATIVE ECONOMICS",customers:"CUSTOMER ECONOMICS",subscriptions:"SUBSCRIPTION ECONOMICS",payments:"PAYMENTS & CASH FLOW",planning:"SUBSCRIPTION & CASH PLANNING",orders:"ORDER ECONOMICS",products:"PRODUCT ECONOMICS",expenses:"COST CONTROL",settings:"DATA CONNECTIONS"})[page]||"PROFIT TRACKER";
  if(page==="ads"){resetAdDesk();renderAds();window.scrollTo(0,0)}
  if(page==="profit" && state.session && state.store?.id){
    state.range=1;
    if($("range-select"))$("range-select").value="1";
    loadData().then(()=>render()).catch(err=>toast(err.message||"Could not load today","bad"));
  }
}

$("range-select").onchange=async e=>{state.range=Number(e.target.value);await loadData();render()};
document.querySelectorAll("#range-chips button").forEach(btn=>btn.onclick=async()=>{
  state.range=Number(btn.dataset.range);
  if($("range-select")) $("range-select").value=String(state.range);
  await loadData();
  render();
});
$("refresh-btn").onclick=async()=>{await loadAll();toast("Dashboard refreshed")};
if($("store-select"))$("store-select").onchange=async e=>{
  const id=e.target.value;if(!id||id==="No store")return;
  localStorage.setItem("pt_store_id",id);
  state.addingStore=false;state.editingShopify=false;
  await loadAll(id);
};

async function loadAll(preferredStoreId=null){
  try{
    const picked=Number($("range-select")?.value||0);
    if(picked)state.range=picked;
    const saved=preferredStoreId||localStorage.getItem("pt_store_id")||state.store?.id||null;
    const status=await invoke("getStatus",{store_id:saved});
    state.store=status.store;state.stores=status.stores||[];state.integrations=status.integrations||[];state.runs=status.runs||[];
    if(state.store?.id)localStorage.setItem("pt_store_id",state.store.id);
    $("brand-store").textContent=state.store?.name||"My Store";
    renderStoreSwitcher();
    await loadData();
    // On a new session, reveal previously synced ads instead of showing a misleading empty 7-day page.
    if(!state.autoRangeAdjusted && state.range===7 && state.daily.length===0
       && state.dailyAll.some(x=>x.day<isoStart(7)) ){
      state.autoRangeAdjusted=true;state.range=30;
      $("range-select").value="30";
      await loadData();
      toast("No records for the last 7 days. Showing the last 30 days of historical data.");
    }
    render();
  }catch(err){dataWarning("Data unavailable or outdated. Refresh before relying on totals.");toast(err.message,"bad")}
}
function renderStoreSwitcher(){
  const sel=$("store-select");if(!sel)return;
  sel.innerHTML=(state.stores||[]).map(s=>'<option value="'+esc(s.id)+'" '+(s.id===state.store?.id?"selected":"")+'>'+esc(s.name||s.shop_domain||"Store")+'</option>').join("");
  if(!(state.stores||[]).length)sel.innerHTML='<option>No store</option>';
}


// Read-only retries; never replay writes or financial mutations.
async function readWithRetry(query){
  let result;
  for(let attempt=0;attempt<4;attempt++){
    try{result=await query()}catch(error){result={data:null,error}}
    if(!result.error)return result;
    const status=Number(result.status||result.error.status||0);
    const retryable=[408,429,500,502,503,504].includes(status)||isNetworkFailure(result.error)||/fetch failed|timeout|connection reset/i.test(String(result.error.message||""));
    if(!retryable||attempt===3)return result;
    await delay(400*2**attempt+Math.random()*200);
  }
  return result;
}
async function readAllRows(query){
  const rows=[];
  for(let offset=0;;offset+=1000){
    const page=await readWithRetry(()=>query.range(offset,offset+999));
    if(page.error)return {data:null,error:page.error};
    if(!Array.isArray(page.data))return {data:null,error:new Error("Unexpected data response")};
    rows.push(...page.data);
    if(page.data.length<1000)return {data:rows,error:null};
  }
}
function dataWarning(message){
  let el=document.getElementById("pt-data-warning");
  if(!el){el=document.createElement("div");el.id="pt-data-warning";el.setAttribute("role","alert");el.style.cssText="position:sticky;top:0;z-index:1000;background:#8b2f19;color:white;padding:12px 18px;font-weight:600;text-align:center";document.querySelector("main.main").prepend(el);}
  el.textContent=message||"";el.hidden=!message;
}
function requireRead(result,source){
  if(result.error){dataWarning("Data incomplete: "+source+" could not be loaded. Figures may be outdated. Refresh before making decisions.");throw new Error(source+" unavailable");}
  return result;
}
function showSyncWarning(){
  const stale=(state.integrations||[]).filter(x=>x.status==="connected"&&(!x.last_sync_at||Date.now()-Date.parse(x.last_sync_at)>45*60000||x.last_error));
  dataWarning(stale.length?"Outdated data: "+stale.map(x=>x.provider+" (last successful sync "+(x.last_sync_at?new Date(x.last_sync_at).toLocaleString():"never")+")").join(", ")+". Profit may be incomplete until synchronization recovers.":"");
}

async function loadData(){
  const monthStart=storeToday().slice(0,8)+"01";
  const monthDays=Math.max(1,Math.round((new Date(storeToday()+"T12:00:00Z")-new Date(monthStart+"T12:00:00Z"))/86400000)+1);
  const extendedDays=Math.max(state.range*2,30,monthDays);
  const extendedStart=isoStart(extendedDays);
  const currentStart=isoStart(state.range);
  const storeId=state.store?.id;if(!storeId)return;
  setBusy(true);
  try{
  const [dailyAll,ads,orders,products,catalog,expenses,creatives,creativeDaily,customerDaily,customerSummary,subscriptions,subscriptionSummary,subscriptionStatuses,cohortMonthly,cohortWeekly,anomalyAlerts,attributionSummary,attributionDaily,freshness,assets]=await Promise.all([
    readAllRows(sb.from("daily_profit").select("*").eq("store_id",storeId).gte("day",extendedStart).lte("day",storeToday()).order("day")),
    readAllRows(sb.from("ad_daily").select("*").eq("store_id",storeId).gte("day",currentStart<shiftDate(storeToday(),-2)?currentStart:shiftDate(storeToday(),-2)).lte("day",storeToday()).order("spend",{ascending:false}).order("id")),
    readAllRows(sb.from("order_profitability").select("*").eq("store_id",storeId).gte("created_at",zonedMidnight(currentStart)).order("created_at",{ascending:false}).order("id")),
    readAllRows(sb.from("product_profitability").select("*").eq("store_id",storeId).order("gross_contribution",{ascending:false}).order("day").order("product_title")),
    readAllRows(sb.from("products").select("id,title,supplier_cost,website_price").eq("store_id",storeId).order("id")),
    readAllRows(sb.from("expenses").select("*").eq("store_id",storeId).gte("day",currentStart).order("day",{ascending:false}).order("id")),
    readAllRows(sb.from("creative_profitability").select("*").eq("store_id",storeId).order("profit",{ascending:false}).order("provider").order("account_id").order("ad_id")),
    readAllRows(sb.from("creative_daily_profitability").select("*").eq("store_id",storeId).gte("day",currentStart).order("day").order("provider").order("account_id").order("ad_id")),
    readAllRows(sb.from("customer_economics_daily").select("*").eq("store_id",storeId).gte("day",extendedStart).order("day")),
    readWithRetry(()=>sb.from("customer_summary").select("*").eq("store_id",storeId).maybeSingle()),
    readAllRows(sb.from("subscription_contract_economics").select("*").eq("store_id",storeId).order("ltv_contribution_profit",{ascending:false}).order("subscription_contract_id")),
    readWithRetry(()=>sb.from("subscription_summary").select("*").eq("store_id",storeId).maybeSingle()),
    readAllRows(sb.from("subscription_contract_status").select("*").eq("store_id",storeId).order("id")),
    readAllRows(sb.from("subscription_cohorts_monthly").select("*").eq("store_id",storeId).order("cohort_month").order("period_index")),
    readAllRows(sb.from("subscription_cohorts_weekly").select("*").eq("store_id",storeId).order("cohort_week").order("period_index")),
    readAllRows(sb.from("profit_anomaly_alerts").select("*").eq("store_id",storeId).gte("day",extendedStart).order("day",{ascending:false}).order("alert_type")),
    readAllRows(sb.from("attribution_summary").select("*").eq("store_id",storeId).order("model")),
    readAllRows(sb.from("attribution_daily_summary").select("*").eq("store_id",storeId).gte("day",currentStart).order("day").order("model")),
    readWithRetry(()=>sb.from("data_freshness").select("*").eq("store_id",storeId).maybeSingle()),
    readAllRows(sb.from("creatives").select("provider,account_id,ad_id,ad_name,campaign_name,adset_name,thumbnail_url,media_url,media_type,primary_text,headline,first_seen_at,metadata").eq("store_id",storeId).order("id"))
  ]);
  const reignSubs=await readAllRows(sb.from("reign_subscriptions").select("reign_id,status,product_names,price_cents,currency,next_billing_at,billing_cycle,customer_id").eq("store_id",storeId).order("reign_id"));
  const reignTx=await readAllRows(sb.from("reign_transactions").select("reign_id,created_at,type,subscription_type,outcome,amount_cents,currency,billing_cycle,is_salvage,is_upsell,customer_id,processor,order_id").eq("store_id",storeId).order("created_at",{ascending:false}).order("reign_id",{ascending:false}));
  const results={dailyAll,ads,orders,products,catalog,expenses,creatives,creativeDaily,customerDaily,customerSummary,subscriptions,subscriptionSummary,subscriptionStatuses,cohortMonthly,cohortWeekly,anomalyAlerts,attributionSummary,attributionDaily,freshness,assets,reignSubs,reignTx};
  for(const [source,result] of Object.entries(results)) requireRead(result,source);
  if(state.store?.id!==storeId)return;
  state.reignTxIncomplete=false;
  state.reignSubs=reignSubs.data||[];
  state.reignTx=reignTx.data||[];
  showSyncWarning();
  state.dailyAll=dailyAll.data||[];
  state.daily=state.dailyAll.filter(x=>x.day>=currentStart&&x.day<=storeToday());
  const prevEnd=state.range>=3000?currentStart:new Date(new Date(currentStart+"T00:00:00Z").getTime()-86400000).toISOString().slice(0,10);
  const prevStart=state.range>=3000?currentStart:new Date(new Date(currentStart+"T00:00:00Z").getTime()-state.range*86400000).toISOString().slice(0,10);
  state.previousDaily=state.range>=3000?[]:state.dailyAll.filter(x=>x.day>=prevStart&&x.day<=prevEnd);
  // Only count the Meta account explicitly configured for the selected store.
  // Historic imports from other BM accounts stay in the database for audit, never in the active ledger.
  const allAds=ads.data||[];
  const allowed=new Set(connectedMetaAccounts().map(x=>metaAccountKey(x.external_account_id)));
  const liveProviders=new Set((state.integrations||[]).filter(x=>x.status==="connected").map(x=>x.provider));
  state.excludedAds=allAds.filter(a=>a.provider==="meta"&&!allowed.has(metaAccountKey(a.account_id)));
  state.adComparisonRows=allAds.filter(a=>a.provider==="meta"?allowed.has(metaAccountKey(a.account_id)):liveProviders.has(a.provider));
  state.ads=state.adComparisonRows.filter(a=>a.day>=currentStart);
  state.orders=orders.data||[];state.products=products.data||[];state.catalog=catalog.data||[];state.expenses=expenses.data||[];
  state.creatives=creatives.data||[];state.creativeDaily=creativeDaily.data||[];
  state.customerDaily=(customerDaily.data||[]).filter(x=>x.day>=currentStart);
  state.customerSummary=customerSummary.data||null;
  state.subscriptions=subscriptions.data||[];
  state.subscriptionSummary=subscriptionSummary.data||null;
  state.subscriptionStatuses=subscriptionStatuses.data||[];
  state.cohortMonthly=cohortMonthly.data||[];
  state.cohortWeekly=cohortWeekly.data||[];
  state.anomalyAlerts=anomalyAlerts.data||[];
  state.attributionSummary=attributionSummary.data||[];
  state.attributionDaily=attributionDaily.data||[];
  state.freshness=freshness.data||null;
  state.assets=assets.data||[];
  } finally { setBusy(false); }
}
function setBusy(on){
  state.busy=on?1:0;
  const el=$("load-state");
  if(el) el.classList.add("hidden");
  const btn=$("refresh-btn");
  if(btn) btn.textContent=on?"Loading…":"Refresh";
  document.body.classList.toggle("is-loading", !!on);
}
function shopifyLedgerReady(){
  return state.integrations.some(x=>x.provider==="shopify"&&x.status==="connected"&&!!x.last_sync_at);
}
function summary(rows=state.daily){
  const d=rows;
  const gross=sum(d,"gross_sales"),net=sum(d,"net_revenue"),orders=sum(d,"orders"),adSpend=sum(d,"ad_spend"),cogs=sum(d,"cogs"),fulfillment=sum(d,"fulfillment_cost"),fees=sum(d,"payment_fees"),variable=sum(d,"variable_costs"),refunds=sum(d,"refunds"),expenses=sum(d,"expenses"),shipping=sum(d,"shipping_revenue"),discounts=sum(d,"discounts"),reported=sum(d,"platform_purchase_value");
  // net_revenue already has the refund removed once. Do not subtract refunds again.
  const collected=net;
  const preAd=collected-cogs-fulfillment-fees-variable;
  const profit=preAd-adSpend-expenses;
  return {gross,net,orders,adSpend,cogs,fulfillment,fees,variable,refunds,expenses,shipping,discounts,collected,preAd,profit,reported,margin:collected?profit/collected:0,mer:adSpend?collected/adSpend:0,platformRoas:adSpend?reported/adSpend:0,aov:orders?collected/orders:0,cpa:orders?adSpend/orders:0,profitOrder:orders?profit/orders:0,breakEvenRoas:preAd>0?collected/preAd:0};
}

function metric(label,value,sub="",tone=""){
  const icons={"Order revenue":"fa-receipt","Pre-ad contribution":"fa-layer-group","Ad spend":"fa-bullhorn","Profit":"fa-sack-dollar","Margin":"fa-percent","Ad accounts":"fa-building-columns","Net revenue":"fa-cash-register","Blended MER":"fa-scale-balanced","Reported ROAS":"fa-chart-line","Break-even ROAS":"fa-flag-checkered","AOV":"fa-tag","Active":"fa-user-check","Went through":"fa-circle-check","Failed":"fa-circle-xmark","Canceled":"fa-user-xmark","In salvage":"fa-rotate","Pending":"fa-clock","Spend":"fa-coins","CPC":"fa-computer-mouse","CPM":"fa-eye","CTR":"fa-arrow-pointer","CPA":"fa-cart-shopping","ROAS":"fa-chart-simple"};
  const icon=icons[label]||"fa-chart-simple";
  return '<button type="button" class="metric metric-click '+tone+'" data-metric="'+esc(label)+'"><i class="fa-solid '+icon+' metric-icon"></i><span>'+esc(label)+'</span><b>'+esc(value)+'</b><small>'+esc(sub)+'</small></button>';
}
function reignSaleType(t){return ["direct_sale","direct_sale_no_vault","capture"].includes(t.type)}
function reignPaid(t){return t.outcome==="succeeded"&&reignSaleType(t)}
function reignSubscriptionAttempt(t){return (t.subscription_type==="initial"||t.subscription_type==="rebill"||n(t.billing_cycle)>=1)&&(reignSaleType(t)||t.type==="pre_auth")}
function rebillSummary(){
  const start=isoStart(state.range), end=storeToday();
  const rows=(state.reignTx||[]).filter(t=>{
    if(!reignPaid(t)) return false;
    if(!(t.subscription_type==="rebill"||n(t.billing_cycle)>=1)) return false;
    if(!t.created_at) return false;
    const day=new Intl.DateTimeFormat("en-CA",{timeZone:storeZone(),year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(t.created_at));
    return day>=start&&day<=end;
  });
  return {count:rows.length, amount:rows.reduce((s,t)=>s+n(t.amount_cents),0)/100};
}
function paintProfile(){
  const user=state.session?.user;
  const meta=user?.user_metadata||{};
  const email=user?.email||"";
  const name=meta.full_name||meta.name||(email?email.split("@")[0]:"Account");
  const initial=(name.trim()[0]||"P").toUpperCase();
  if($("profile-name"))$("profile-name").textContent=name;
  if($("settings-profile-name"))$("settings-profile-name").textContent=name;
  document.querySelectorAll(".avatar-fallback").forEach(el=>el.textContent=initial);
  const url=meta.avatar_url||localStorage.getItem("pt_avatar")||"";
  document.querySelectorAll(".avatar").forEach(img=>{
    if(!url){img.hidden=true;return}
    img.hidden=false;
    img.src=url;
  });
  document.querySelectorAll(".avatar-fallback").forEach(el=>el.classList.toggle("hidden",!!url));
}
async function uploadAvatar(file){
  if(!file) return;
  if(!state.session?.user){toast("Sign in first","bad");return}
  const path=state.session.user.id+"/avatar.jpg";
  const up=await sb.storage.from("avatars").upload(path,file,{upsert:true,contentType:file.type||"image/jpeg"});
  if(up.error){toast(up.error.message,"bad");return}
  const pub=sb.storage.from("avatars").getPublicUrl(path);
  const url=(pub.data?.publicUrl||"")+"?v="+Date.now();
  localStorage.setItem("pt_avatar",url);
  const saved=await sb.auth.updateUser({data:{avatar_url:url}});
  if(saved.data?.user) state.session.user=saved.data.user;
  else if(state.session.user.user_metadata) state.session.user.user_metadata.avatar_url=url;
  paintProfile();
  toast("Profile photo updated");
}

function render(){
  state.busy=0;
  $("load-state")?.classList.add("hidden");
  document.body.classList.remove("is-loading");
  const s=summary(),currency=state.store?.currency||"USD";
  if($("range-note")){
    const start=state.range>=3000?(state.dailyAll[0]?.day||storeToday()):isoStart(state.range), end=storeToday();
    const fmt=d=>new Intl.DateTimeFormat("en-US",{month:"short",day:"numeric",timeZone:"UTC"}).format(new Date(d+"T12:00:00Z"));
    const name=state.range<=1?"Today":state.range===7?"Week":state.range===30?"30 days":state.range===90?"3 months":state.range===365?"Year":state.range>=3000?"All time":"Last "+state.range+" days";
    $("range-note").textContent=name+" · "+(start===end?fmt(end):fmt(start)+"–"+fmt(end))+" · "+zoneLabel();
  }
  document.querySelectorAll("#range-chips button").forEach(b=>b.classList.toggle("active", Number(b.dataset.range)===Number(state.range)));
  const rebills=rebillSummary();
  const withRebills=s.profit; // Shopify payments must not be counted again from Reign.
  $("hero-profit").textContent=money(s.profit,currency);
  $("hero-margin").textContent=pct(s.margin)+" margin";
  $("hero-profit-order").textContent=money(s.profitOrder,currency)+" / order";
  const profitReady=shopifyLedgerReady();
  const health=!profitReady?"Incomplete":s.margin>=.25?"Strong":s.margin>=.1?"Watch":s.profit>=0?"Thin":"Losing";
  $("profit-health").textContent=health;$("profit-health").className=profitReady&&s.profit<0?"negative":"";
  $("hero-profit").textContent=profitReady?money(withRebills,currency):"—";
  $("hero-margin").textContent=profitReady?"Net profit after recorded costs":"Shopify sales required";
  const missingSupplier=missingSupplierTitles().length;
  $("hero-profit-order").textContent=profitReady?("Includes booked supplier costs, ads, fees and expenses"):"Profit not calculated";
  $("setup-banner").classList.toggle("hidden",state.orders.length>0||state.integrations.length>0);

  renderComparisons(currency);
  $("overview-metrics").innerHTML=[
    metric("Net revenue",money(s.net,currency),s.orders+" real order"+(s.orders===1?"":"s")+" · test orders excluded"),
    metric("Ad spend",money(s.adSpend,currency),money(s.cpa,currency)+" blended CPA"),
    metric("Blended MER",s.mer.toFixed(2)+"×","Shopify revenue ÷ all ad spend"),
    metric("Reported ROAS",s.platformRoas.toFixed(2)+"×","Platform-reported attribution"),
    metric("Break-even ROAS",s.breakEvenRoas.toFixed(2)+"×",s.mer>=s.breakEvenRoas?"Above break-even":"Below break-even",s.mer>=s.breakEvenRoas?"good":"bad"),
    metric("AOV",money(s.aov,currency),pct(s.margin)+" contribution margin")
  ].join("");

  renderTrend();
  renderTrendMetrics(currency);
  renderAlerts(s);
  renderPlatforms();
  renderTopAds();
  renderProfit(s,currency);
  renderAds();
  renderCreatives(currency);
  renderCustomers(currency);
  renderSubscriptions(currency);
  renderCohorts(currency);
  renderOrders(currency);
  renderProducts(currency);
  renderExpenses(currency);
  renderSettings();
  renderHealth();
  loadFeeSettings();
  renderFreshness();
  attachMetricExplainers();
}
function delta(current,previous){
  if(!previous)return current?100:0;
  return ((current-previous)/Math.abs(previous))*100;
}
function deltaText(current,previous){
  const d=delta(current,previous);
  if(!isFinite(d))return "—";
  return (d>=0?"+":"")+d.toFixed(1)+"%";
}
function renderComparisons(currency){
  const rows=[...state.dailyAll].sort((a,b)=>a.day.localeCompare(b.day));
  const byDay=Object.fromEntries(rows.map(x=>[x.day,x]));
  const today=localISO();
  const yesterday=addLocalDays(-1);
  const lastWeek=addLocalDays(-7);
  const t=summary(byDay[today]?[byDay[today]]:[]);
  const y=summary(byDay[yesterday]?[byDay[yesterday]]:[]);
  const lw=summary(byDay[lastWeek]?[byDay[lastWeek]]:[]);
  const curr7=summary(rows.filter(x=>x.day>=isoStart(7)));
  const prev7Start=addLocalDays(-13);
  const prev7End=addLocalDays(-7);
  const prev7=summary(rows.filter(x=>x.day>=prev7Start&&x.day<=prev7End));
  $("comparison-strip").innerHTML=[
    '<div class="comparison"><span>Sales vs yesterday</span><b class="'+(t.collected>=y.collected?"positive":"negative")+'">'+deltaText(t.collected,y.collected)+'</b><small>'+Math.round(n(t.orders))+' orders today · '+money(t.collected,currency)+'</small></div>',
    '<div class="comparison"><span>Sales vs last week</span><b class="'+(t.collected>=lw.collected?"positive":"negative")+'">'+deltaText(t.collected,lw.collected)+'</b><small>'+Math.round(n(lw.orders))+' orders that day · '+money(lw.collected,currency)+'</small></div>',
    '<div class="comparison"><span>Last 7 vs previous 7</span><b class="'+(curr7.collected>=prev7.collected?"positive":"negative")+'">'+deltaText(curr7.collected,prev7.collected)+' sales</b><small>'+Math.round(n(curr7.orders))+' orders this week</small></div>'
  ].join("");
}

const metricInfo={
  "Net revenue":{formula:"Gross sales − discounts − refunds + shipping revenue.",sources:["Shopify orders","Shopify refunds","Shipping collected"]},
  "Ad spend":{formula:"Sum of spend across every connected/imported ad platform.",sources:["Meta Ads","Google/TikTok/etc imports or APIs"]},
  "Blended MER":{formula:"Shopify net revenue ÷ total ad spend. This does not depend on platform attribution.",sources:["Shopify financial ledger","All advertising platforms"]},
  "Reported ROAS":{formula:"Platform-reported purchase value ÷ platform spend. Useful directionally, but not treated as financial truth.",sources:["Meta/Google/TikTok reported attribution"]},
  "Break-even ROAS":{formula:"Net revenue ÷ pre-ad contribution. It estimates the ROAS required for contribution profit to reach zero.",sources:["Shopify revenue","COGS","Fulfillment","Payment fees","Variable costs"]},
  "AOV":{formula:"Net revenue ÷ orders.",sources:["Shopify orders"]},
  "True profit":{formula:"Net revenue − COGS − fulfillment − payment fees − variable costs − ad spend − operating expenses.",sources:["Shopify","Ad platforms","Profit Tracker cost rules"]},
  "Margin":{formula:"True contribution profit ÷ net revenue.",sources:["Profit Tracker contribution ledger"]},
  "Spend":{formula:"Total advertising spend in the selected period.",sources:["Ad platform ledger"]},
  "Reported revenue":{formula:"Purchase/conversion value reported by the ad platform.",sources:["Ad platform attribution"]},
  "Reported CPA":{formula:"Ad spend ÷ platform-reported purchases.",sources:["Ad platform ledger"]},
  "CPC":{formula:"Ad spend ÷ clicks.",sources:["Ad platform ledger"]},
  "Orders":{formula:"Count of Shopify orders in the selected period.",sources:["Shopify"]},
  "Revenue":{formula:"Net Shopify revenue in the selected period.",sources:["Shopify"]},
  "Blended profit":{formula:"Order pre-ad contribution minus blended share of that day's ad spend.",sources:["Shopify","All ad platforms"]},
  "COGS":{formula:"Quantity × Shopify variant unit cost or configured override.",sources:["Shopify inventory cost","Profit Tracker override"]},
  "Payment fees":{formula:"Actual Shopify transaction fees when available. If Shopify does not return a fee, Profit Tracker estimates it from the detected Shopify plan and labels it Estimated.",sources:["Shopify transactions","Detected Shopify plan"]},
  "Profit / order":{formula:"Total blended contribution profit ÷ order count.",sources:["Profit Tracker order ledger"]}
};
function attachMetricExplainers(){
  document.querySelectorAll(".metric-click").forEach(el=>el.onclick=()=>{
    const label=el.dataset.metric||"Metric",info=metricInfo[label]||{formula:"Calculated from the live Profit Tracker ledger.",sources:["Profit Tracker"]};
    $("metric-drawer-title").textContent=label;
    $("metric-drawer-value").textContent=el.querySelector("b")?.textContent||"";
    $("metric-drawer-formula").textContent=info.formula;
    $("metric-drawer-sources").innerHTML='<b>Data sources</b>'+info.sources.map(x=>'<span>'+esc(x)+'</span>').join("");
    $("metric-drawer").classList.remove("hidden");
  });
}
$("metric-drawer-close").onclick=()=>$("metric-drawer").classList.add("hidden");

function creativeRangeAgg(){
  const metaMap=new Map((state.creatives||[]).map(x=>[(x.provider||"unknown")+"|"+(x.ad_id||""),x]));
  const map={};
  for(const r of (state.creativeDaily||[]).filter(onlySelectedAccount)){
    const key=(r.provider||"unknown")+"|"+(r.ad_id||"");
    const meta=metaMap.get(key)||r;
    if(!map[key]) map[key]={
      ...meta,provider:r.provider||meta.provider||"unknown",ad_id:r.ad_id||meta.ad_id||"",ad_name:r.ad_name||meta.ad_name||"Unnamed creative",
      campaign_name:r.campaign_name||meta.campaign_name||"",spend:0,orders:0,revenue:0,pre_ad_contribution:0,profit:0,
      impressions:0,clicks:0,platform_revenue:0,view_through_orders:0,confidenceWeighted:0,confidenceWeight:0
    };
    const x=map[key];
    x.spend+=n(r.spend);x.orders+=n(r.orders);x.revenue+=n(r.revenue);x.pre_ad_contribution+=n(r.pre_ad_contribution);
    x.impressions+=n(r.impressions);x.clicks+=n(r.clicks);x.platform_revenue+=n(r.platform_revenue);x.view_through_orders+=n(r.view_through_orders);
    const w=Math.max(1,n(r.orders));x.confidenceWeighted+=n(r.attribution_confidence)*w;x.confidenceWeight+=w;
  }
  const platform={};
  for(const a of (state.ads||[]).filter(onlySelectedAccount)){
    const key=(a.provider||"unknown")+"|"+(a.ad_id||"");
    if(!platform[key]) platform[key]={provider:a.provider||"unknown",ad_id:a.ad_id||"",ad_name:a.ad_name||"Unnamed ad",campaign_id:a.campaign_id||"",adset_id:a.adset_id||"",campaign_name:a.campaign_name||"",spend:0,revenue:0,purchases:0,impressions:0,clicks:0};
    const p=platform[key];
    p.spend+=n(a.spend);p.revenue+=n(a.purchase_value);p.purchases+=n(a.purchases);p.impressions+=n(a.impressions);p.clicks+=n(a.clicks);
    if(a.ad_name) p.ad_name=a.ad_name;
    if(a.campaign_name) p.campaign_name=a.campaign_name;
  }
  for(const [key,p] of Object.entries(platform)){
    if(!p.ad_id||p.spend<=0) continue;
    if(!map[key]){
      const meta=metaMap.get(key)||{};
      map[key]={...meta,provider:p.provider,ad_id:p.ad_id,ad_name:p.ad_name,campaign_name:p.campaign_name,spend:p.spend,orders:0,revenue:0,pre_ad_contribution:0,profit:0,impressions:p.impressions,clicks:p.clicks,platform_revenue:0,view_through_orders:0,confidenceWeighted:0,confidenceWeight:0};
    }
    const row=map[key];
    if(n(row.orders)<0.5 && p.purchases>0){
      row.orders=p.purchases;
      row.revenue=p.revenue;
      row.platform_revenue=p.revenue;
      row.fromPlatform=true;
    }
  }
  const arr=Object.values(map).map(x=>{
    x.profit=x.pre_ad_contribution-x.spend;
    x.cpa=x.orders?x.spend/x.orders:0;
    x.true_roas=x.spend?x.revenue/x.spend:0;
    x.platform_roas=x.spend?x.platform_revenue/x.spend:0;
    x.attribution_confidence=x.confidenceWeight?x.confidenceWeighted/x.confidenceWeight:0;
    const baseline=n(x.store_break_even_cpa||x.break_even_cpa||0);
    x.break_even_cpa=x.orders?x.pre_ad_contribution/x.orders:baseline;
    if(x.orders>=5&&x.break_even_cpa>0&&x.cpa<=x.break_even_cpa*.8&&x.profit>0&&x.attribution_confidence>=.6) x.recommendation="scale";
    else if(x.orders>=3&&x.break_even_cpa>0&&x.cpa<=x.break_even_cpa*1.05&&x.profit>=0) x.recommendation="hold";
    else if(x.orders===0&&baseline>0&&x.spend>=baseline*2) x.recommendation="kill";
    else if(x.orders>=3&&x.break_even_cpa>0&&x.cpa>x.break_even_cpa*1.25&&x.spend>=Math.max(baseline*2,x.break_even_cpa*2)) x.recommendation="kill";
    else x.recommendation="watch";
    if(!shopifyLedgerReady()){
      x.recommendation="watch";
      x.profit=null;
    }
    x.data_strength=x.orders>=5&&x.spend>=Math.max(baseline*3,1)?"meaningful":(x.orders>=2||x.spend>=Math.max(baseline*1.5,1)?"developing":"early");
    x.decision_reason=!shopifyLedgerReady()?"Connect Shopify to verify creative profit, order attribution and break-even economics.":x.data_strength==="early"?"Not enough statistically useful spend/order evidence for a stronger decision yet.":
      (x.recommendation==="scale"?"5+ orders, CPA at least 20% below break-even, positive profit and adequate attribution confidence.":
      x.recommendation==="hold"?"3+ orders with CPA at or below break-even and positive contribution profit.":
      x.recommendation==="kill"?(x.orders===0?"No attributed orders after spending at least 2× break-even CPA.":"CPA is materially above break-even after meaningful spend."):
      "More data is needed before a stronger decision.");
    if(x.fromPlatform){
      x.data_strength="reported";
      x.decision_reason="Meta reported "+Math.round(n(x.orders))+" purchase"+(Math.round(n(x.orders))===1?"":"s")+" and "+money(x.revenue)+" revenue on this ad. Shopify has not matched those orders to the ad yet.";
    }
    const roas=Math.max(n(x.true_roas), n(x.platform_roas));
    if(roas>=2){
      x.recommendation=signal(roas);
      x.decision_reason=(roas>=3?"Reported ROAS is "+roas.toFixed(2)+"×, so this can scale.":"Reported ROAS is "+roas.toFixed(2)+"×, so hold it.");
    }
    return x;
  });
  return arr.sort((a,b)=>b.spend-a.spend);
}
function rangeAttributionSummary(){
  const out={};
  for(const r of state.attributionDaily||[]){
    const m=r.model||"unknown";
    out[m]||={model:m,attributed_orders:0,attributed_revenue:0,confidenceWeighted:0,confidenceWeight:0,meta_orders:0,google_orders:0,tiktok_orders:0,first_party_session_matches:0,view_through_orders:0};
    const x=out[m],w=Math.max(1,n(r.attributed_orders));
    x.attributed_orders+=n(r.attributed_orders);x.attributed_revenue+=n(r.attributed_revenue);x.confidenceWeighted+=n(r.avg_confidence)*w;x.confidenceWeight+=w;
    x.meta_orders+=n(r.meta_orders);x.google_orders+=n(r.google_orders);x.tiktok_orders+=n(r.tiktok_orders);
    x.first_party_session_matches+=n(r.first_party_session_matches);x.view_through_orders+=n(r.view_through_orders);
  }
  Object.values(out).forEach(x=>x.avg_confidence=x.confidenceWeight?x.confidenceWeighted/x.confidenceWeight:0);
  return out;
}
function renderFreshness(){
  const el=$("freshness-badge");if(!el)return;
  const f=state.freshness||{},today=localISO(),latest=f.latest_ad_day||null;
  const updated=f.latest_ad_update_at?new Date(f.latest_ad_update_at):null;
  const minutes=updated?Math.max(0,Math.round((Date.now()-updated.getTime())/60000)):null;
  const stale=!latest||latest<today||minutes==null||minutes>90;
  el.className="freshness-badge "+(stale?"stale":"live");
  el.innerHTML=stale?'<i class="fa-solid fa-triangle-exclamation"></i> Data stale':('<i class="fa-solid fa-circle"></i> Ads updated '+(minutes<2?"just now":minutes+"m ago"));
  el.title=latest?"Latest ad day: "+latest:"No ad data synced";
}

function renderCreatives(currency){
  renderAdAccountPicker();
  const arr=creativeRangeAgg();
  const spend=sum(arr,"spend"),orders=sum(arr,"orders"),revenue=sum(arr,"revenue"),profit=sum(arr,"profit");
  $("creative-metrics").innerHTML=[
    metric("Spend",money(spend,currency),arr.length+" creatives in selected range"),
    metric("Orders",Math.round(orders).toString(),"Shopify-attributed in selected range"),
    metric("Revenue",money(revenue,currency),"Attributed Shopify revenue in selected range"),
    metric("Creative profit",shopifyLedgerReady()?money(profit,currency):"—",shopifyLedgerReady()?"Estimated contribution after ad spend":"Requires Shopify sales and costs",shopifyLedgerReady()?(profit>=0?"good":"bad"):""),
    metric("Margin",shopifyLedgerReady()?pct(revenue?profit/revenue:0):"—","Requires Shopify sales and costs"),
    metric("CPA",money(orders?spend/orders:0,currency),"Spend ÷ attributed orders")
  ].join("");
  $("creative-grid").innerHTML=arr.length?arr.map(x=>{
    const thumb=mediaTag(x.ad_id, x.thumbnail_url||x.media_url||"", "");
    const play=String(x.media_type||x.format||"").toLowerCase()==="video"?'<span class="play-badge"><i class="fa-solid fa-play"></i></span>':"";
    const media=(thumb.includes("<img")||thumb.includes("<video")?thumb:'<div class="creative-placeholder">'+esc((x.media_type||x.format||"AD").toUpperCase())+'</div>')+play;
    const strength=x.data_strength||"early";
    const days=Math.max(1,Math.min(state.range,Math.ceil((Date.now()-new Date(x.first_seen_at||Date.now()).getTime())/86400000)+1));
    return '<article class="creative-card creative-open" tabindex="0" role="button" aria-label="View detailed analysis for '+esc(x.ad_name||"creative")+'" data-creative-provider="'+esc(x.provider||"unknown")+'" data-creative-ad-id="'+esc(x.ad_id||"")+'">'+
      '<div class="creative-media">'+media+'<span class="provider">'+providerIcon(x.provider||"unknown")+' '+esc(x.provider||"unknown")+'</span></div>'+
      '<div class="creative-body"><div class="creative-head"><div><b>'+esc(x.ad_name||"Unnamed creative")+'</b><small>'+esc(x.campaign_name||"")+'</small>'+(x.headline?'<p class="creative-headline">'+esc(x.headline)+'</p>':'')+(x.primary_text?'<p class="creative-copy">'+esc(x.primary_text)+'</p>':'')+'</div><span class="signal '+esc(x.recommendation||"watch")+'">'+esc(x.recommendation||"watch")+'</span></div>'+
      '<div class="decision-note"><b>'+esc(strength)+' data</b><span>'+esc(x.decision_reason||"Waiting for enough spend and orders.")+'</span></div>'+
      '<div class="creative-kpis"><div><span>Spend</span><b>'+money(x.spend,currency)+'</b></div><div><span>Orders</span><b>'+Math.round(n(x.orders))+'</b></div><div><span>Revenue</span><b>'+money(x.revenue,currency)+'</b></div><div><span>CPA</span><b>'+money(x.cpa,currency)+'</b></div><div><span>Break-even CPA</span><b>'+money(x.break_even_cpa||x.store_break_even_cpa,currency)+'</b></div><div><span>True ROAS</span><b>'+n(x.true_roas).toFixed(2)+'×</b></div><div><span>Profit</span><b class="'+(n(x.profit)>=0?"positive":"negative")+'">'+(shopifyLedgerReady()?money(x.profit,currency):"—")+'</b></div><div><span>Confidence</span><b>'+pct(x.attribution_confidence)+'</b></div></div>'+
      '<div class="creative-tags"><span>Hook: '+esc(x.hook||"Not tagged")+'</span><span>Angle: '+esc(x.angle||"Not tagged")+'</span><span>Format: '+esc(x.format||x.media_type||"Unknown")+'</span><span>'+days+' days in range</span><span>'+n(x.view_through_orders)+' view-through</span></div>'+
      '</div></article>';
  }).join(""):'<div class="empty">No creative activity in this date range.</div>';
  bindMediaFallbacks($("creative-grid"));

  const coverage=rangeAttributionSummary();
  const det=coverage.deterministic||{},blend=coverage.blended||{},modeled=coverage.modeled||{};
  $("attribution-coverage").innerHTML=[
    '<div class="coverage"><span>Deterministic orders</span><b>'+n(det.attributed_orders)+'</b><small>'+pct(det.avg_confidence||0)+' avg confidence</small></div>',
    '<div class="coverage"><span>First-party session matches</span><b>'+n(det.first_party_session_matches)+'</b><small>Selected date range</small></div>',
    '<div class="coverage"><span>Modeled orders</span><b>'+n(modeled.attributed_orders)+'</b><small>'+pct(modeled.avg_confidence||0)+' avg confidence</small></div>',
    '<div class="coverage"><span>View-through matches</span><b>'+n(blend.view_through_orders||det.view_through_orders)+'</b><small>Selected date range</small></div>',
    '<div class="coverage"><span>Blended coverage</span><b>'+n(blend.attributed_orders)+'</b><small>'+money(blend.attributed_revenue||0,currency)+' mapped in range</small></div>'
  ].join("");
}

function openCreativeDetail(provider,adId){
  const ad=creativeRangeAgg().find(x=>String(x.provider||"unknown")===provider&&String(x.ad_id||"")===adId);
  if(!ad)return;
  const c=state.store?.currency||"USD";
  const rows=(state.creativeDaily||[]).filter(r=>String(r.provider||"unknown")===provider&&String(r.ad_id||"")===adId)
    .sort((a,b)=>String(a.day||"").localeCompare(String(b.day||"")));
  const metricCell=(label,value)=>'<div class="creative-detail-kpi"><small>'+esc(label)+'</small><strong>'+esc(value)+'</strong></div>';
  const maxSpend=Math.max(1,...rows.map(r=>n(r.spend)));
  const daily=rows.length?rows.map(r=>{
    const day=String(r.day||r.date||"");
    const spend=n(r.spend),revenue=n(r.revenue);
    return '<div class="creative-detail-day"><span>'+esc(day.slice(5)||day)+'</span><div class="creative-detail-track"><div style="width:'+Math.max(0,Math.min(100,spend/maxSpend*100))+'%"></div></div><small>'+money(spend,c)+' spent · '+money(revenue,c)+' attributed</small></div>';
  }).join(""):'<p class="muted">No historical creative-level records are available yet.</p>';
  let modal=$("creative-detail-modal");
  if(!modal){
    modal=document.createElement("div");modal.id="creative-detail-modal";modal.className="creative-detail-overlay";
    modal.setAttribute("role","dialog");modal.setAttribute("aria-modal","true");modal.setAttribute("aria-label","Creative performance details");
    document.body.appendChild(modal);
    modal.addEventListener("click",e=>{if(e.target===modal||e.target.closest("[data-close-creative]"))modal.remove()});
  }
  modal.innerHTML='<div class="creative-detail-panel"><div class="creative-detail-header"><div><small>'+esc(provider.toUpperCase())+' · AD '+esc(adId)+'</small><h2>'+esc(ad.ad_name||"Creative analysis")+'</h2><p>'+esc(ad.campaign_name||"")+'</p></div><button type="button" class="secondary" data-close-creative aria-label="Close creative details">Close ×</button></div>'+
    '<div class="creative-detail-kpis">'+
      metricCell("Ad spend",money(ad.spend,c))+metricCell("Attributed revenue",money(ad.revenue,c))+
      metricCell("Estimated contribution profit",shopifyLedgerReady()?money(ad.profit,c):"—")+metricCell("CPA",ad.orders?money(ad.cpa,c):"—")+
      metricCell("Attributed orders",String(Math.round(n(ad.orders))))+metricCell("ROAS",n(ad.true_roas).toFixed(2)+"×")+
      metricCell("Impressions",Math.round(n(ad.impressions)).toLocaleString())+metricCell("CTR",(n(ad.impressions)?n(ad.clicks)/n(ad.impressions)*100:0).toFixed(2)+"%")+
    '</div><section><h3>Daily ad spend</h3><p class="muted">Financial attribution is an estimate. Platform metrics may differ from Shopify orders.</p>'+daily+'</section>'+
    '<section><h3>Creative analysis roadmap</h3><p class="muted">Video retention, hook rate, 25–100% completion, fatigue trends, audience breakdowns, creative comparisons, and richer per-ad insights will appear after the corresponding TikTok or Meta reporting fields are connected.</p></section></div>';
  const close=modal.querySelector("[data-close-creative]");
  close?.focus();
}
document.addEventListener("click",e=>{
  const card=e.target.closest?.(".creative-open");
  if(card&&!e.target.closest("a,button"))openCreativeDetail(card.dataset.creativeProvider,card.dataset.creativeAdId);
});
document.addEventListener("keydown",e=>{
  if(e.key==="Escape"&&$("creative-detail-modal"))$("creative-detail-modal").remove();
  if((e.key==="Enter"||e.key===" ")&&e.target.matches?.(".creative-open")){
    e.preventDefault();openCreativeDetail(e.target.dataset.creativeProvider,e.target.dataset.creativeAdId);
  }
});
function renderCustomers(currency){
  const rows=state.customerDaily||[],cs=state.customerSummary||{};
  const newOrders=sum(rows,"new_orders"),retOrders=sum(rows,"returning_orders"),newRev=sum(rows,"new_revenue"),retRev=sum(rows,"returning_revenue"),adSpend=sum(rows,"ad_spend"),newProfit=sum(rows,"new_customer_profit");
  const newCpa=newOrders?adSpend/newOrders:0,newRoas=adSpend?newRev/adSpend:0,newMargin=newRev?newProfit/newRev:0;
  $("customer-metrics").innerHTML=[
    metric("New customer CPA",money(newCpa,currency),"All spend ÷ new orders"),
    metric("Returning revenue",money(retRev,currency),retOrders+" returning orders"),
    metric("New customer profit",money(newProfit,currency),"After acquisition spend",newProfit>=0?"good":"bad"),
    metric("Repeat purchase rate",pct(cs.repeat_purchase_rate||0),n(cs.repeat_customers)+" repeat customers"),
    metric("New customer ROAS",newRoas.toFixed(2)+"×","New-customer revenue ÷ ad spend"),
    metric("New customer margin",pct(newMargin),"After acquisition spend")
  ].join("");
  $("new-customer-panel").innerHTML='<div class="customer-big">'+money(newProfit,currency)+'</div><p class="muted">New-customer contribution profit after all advertising spend.</p><div class="mini-grid"><div class="mini-stat"><span>New orders</span><b>'+newOrders+'</b></div><div class="mini-stat"><span>CPA</span><b>'+money(newCpa,currency)+'</b></div><div class="mini-stat"><span>Revenue</span><b>'+money(newRev,currency)+'</b></div><div class="mini-stat"><span>ROAS</span><b>'+newRoas.toFixed(2)+'×</b></div></div>';
  $("returning-customer-panel").innerHTML='<div class="customer-big">'+money(retRev,currency)+'</div><p class="muted">Revenue generated by customers after their first order.</p><div class="mini-grid"><div class="mini-stat"><span>Returning orders</span><b>'+retOrders+'</b></div><div class="mini-stat"><span>Repeat rate</span><b>'+pct(cs.repeat_purchase_rate||0)+'</b></div><div class="mini-stat"><span>Avg LTV</span><b>'+money(cs.avg_customer_ltv||0,currency)+'</b></div><div class="mini-stat"><span>Orders/customer</span><b>'+n(cs.avg_orders_per_customer).toFixed(2)+'</b></div></div>';
  $("customer-table").innerHTML='<table><thead><tr><th>Date</th><th>New orders</th><th>Returning orders</th><th>New revenue</th><th>Returning revenue</th><th>New CPA</th><th>New profit</th></tr></thead><tbody>'+rows.map(x=>'<tr><td>'+esc(x.day)+'</td><td>'+x.new_orders+'</td><td>'+x.returning_orders+'</td><td>'+money(x.new_revenue,currency)+'</td><td>'+money(x.returning_revenue,currency)+'</td><td>'+money(x.blended_new_customer_cpa,currency)+'</td><td class="'+(n(x.new_customer_profit)>=0?"positive":"negative")+'">'+money(x.new_customer_profit,currency)+'</td></tr>').join("")+'</tbody></table>';
}

function renderSubscriptions(currency){
  const reign=state.integrations.find(x=>x.provider==="reign"&&x.status==="connected");
  const subs=state.reignSubs||[];
  const tx=(state.reignTx||[]).filter(reignSubscriptionAttempt);
  const table=$("subscriptions-body")?.closest("table");
  if(reign||subs.length){
    const byCustomer=new Map();
    tx.forEach(t=>{
      const key=t.customer_id||"";
      if(!byCustomer.has(key))byCustomer.set(key,{ok:0,bad:0,pending:0});
      const row=byCustomer.get(key);
      if(reignPaid(t))row.ok+=1;
      else if(t.outcome==="failed")row.bad+=1;
      else if(t.outcome==="pending")row.pending+=1;
    });
    const active=subs.filter(x=>x.status==="active");
    const canceled=subs.filter(x=>x.status==="canceled");
    const salvage=subs.filter(x=>x.status==="salvage");
    const went=tx.filter(reignPaid);
    const failed=tx.filter(x=>x.outcome==="failed");
    const pending=tx.filter(x=>x.outcome==="pending");
    const dollars=rows=>rows.reduce((s,x)=>s+n(x.amount_cents),0)/100;
    $("subscription-metrics").innerHTML=[
      metric("Active",String(active.length),money(active.reduce((s,x)=>s+n(x.price_cents),0)/100,currency)+" if every one renews"),
      metric("Charges paid",String(went.length),money(dollars(went),currency)+" Reign has collected. Not today's orders."),
      metric("Failed",String(failed.length),money(dollars(failed),currency)+" declined"),
      metric("Canceled",String(canceled.length),"People who canceled"),
      metric("In salvage",String(salvage.length),"Failed and being retried"),
      metric("Pending",String(pending.length),"No approval yet")
    ].join("");
    if(table)table.querySelector("thead").innerHTML='<tr><th>Subscription</th><th>Status</th><th>Price</th><th>Next bill</th><th>Went through</th><th>Failed</th></tr>';
    const rank={salvage:0,canceled:1,paused:2,active:3};
    const rows=[...subs].sort((a,b)=>(rank[a.status]??4)-(rank[b.status]??4)||String(a.product_names||"").localeCompare(String(b.product_names||"")));
    $("subscriptions-body").innerHTML=rows.length?rows.map(x=>{
      const hits=byCustomer.get(x.customer_id||"")||{ok:0,bad:0};
      const badge=x.status==="active"?"good":x.status==="canceled"||x.status==="salvage"?"bad":"";
      return '<tr><td><b>'+esc(x.product_names||"Subscription")+'</b><small>'+esc((x.customer_id||"").replace(/^cus_/,"").slice(0,10))+'</small></td>'
        +'<td><span class="status-badge '+badge+'">'+esc(x.status||"unknown")+'</span></td>'
        +'<td>'+money((x.price_cents||0)/100,x.currency||currency)+'</td>'
        +'<td>'+esc(x.next_billing_at?new Date(x.next_billing_at).toLocaleDateString():"—")+'</td>'
        +'<td>'+hits.ok+'</td><td>'+hits.bad+'</td></tr>';
    }).join(""):'<tr><td colspan="6" class="empty">Reign is connected. Use Sync now in Settings.</td></tr>';
    if($("cohort-monthly"))$("cohort-monthly").innerHTML='<div class="sub-breakdown"><div><b>'+active.length+'</b><span>Active</span></div><div><b>'+canceled.length+'</b><span>Canceled</span></div><div><b>'+salvage.length+'</b><span>Salvage</span></div></div>';
    const signups=(state.orders||[]).filter(o=>{
      const sub=o.is_subscription===true||o.is_subscription==="true"||o.is_subscription===1||!!o.selling_plan_name;
      const rebill=o.is_rebill===true||o.is_rebill==="true"||o.is_rebill===1;
      return sub&&!rebill;
    });
    const soon=subs.filter(x=>{
      if(!x.next_billing_at||x.status==="canceled") return false;
      const days=(new Date(x.next_billing_at).getTime()-Date.now())/86400000;
      return days>=-1&&days<=14;
    });
    const soonMoney=soon.reduce((s,x)=>s+n(x.price_cents),0)/100;
    const nextWhen=soon.length?new Date(Math.min(...soon.map(x=>new Date(x.next_billing_at).getTime()))).toLocaleDateString():"about 10 days";
    if($("cohort-weekly"))$("cohort-weekly").innerHTML=
      '<div class="sub-explain"><b>'+signups.length+'</b> order'+(signups.length===1?"":"s")+' in this range started a subscription. The next charge is not money yet. '+
      soon.length+' active subscriptions bill by '+esc(nextWhen)+' ('+money(soonMoney,currency)+' if they all go through). '+
      'Charges paid ('+went.length+') is how many Reign charges already succeeded. It is not your balance and it is not today\'s orders.</div>'+
      '<div class="sub-breakdown"><div><b>'+went.length+'</b><span>Charges paid</span></div><div><b>'+failed.length+'</b><span>Declined</span></div><div><b>'+pending.length+'</b><span>Waiting</span></div></div>';
    return;
  }
  if(table)table.querySelector("thead").innerHTML='<tr><th>Subscription</th><th>Status</th><th>Orders</th><th>Rebills</th><th>First-order profit</th><th>Rebill revenue</th><th>LTV</th><th>30d profit</th><th>60d</th><th>90d</th><th>Payback</th></tr>';
  const ss=state.subscriptionSummary||{},arr=state.subscriptions||[];
  const statusMap=Object.fromEntries((state.subscriptionStatuses||[]).map(x=>[x.subscription_contract_id,x]));
  const confirmedStatuses=(state.subscriptionStatuses||[]).filter(x=>x.status_confirmed);
  const confirmedChurn=confirmedStatuses.filter(x=>["CANCELLED","EXPIRED","FAILED"].includes(String(x.status||"").toUpperCase())).length;
  const churnRate=confirmedStatuses.length?confirmedChurn/confirmedStatuses.length:n(ss.churn_rate||0);
  $("subscription-metrics").innerHTML=[
    metric("Subscriptions",String(n(ss.subscriptions)),"Detected Shopify selling-plan cohorts"),
    metric("Rebill revenue",money(ss.rebill_revenue||0,currency),"Revenue after first order"),
    metric("Churn",pct(churnRate),confirmedStatuses.length?"Confirmed provider status":"Inferred until provider status is available"),
    metric("LTV",money(ss.avg_ltv||0,currency),"Average subscription revenue"),
    metric("30-day profit",money(ss.avg_contribution_30d||0,currency),"Average cohort contribution"),
    metric("CAC payback",ss.avg_cac_payback_days==null?"—":Math.round(n(ss.avg_cac_payback_days))+" days","Average payback")
  ].join("");
  $("subscriptions-body").innerHTML=arr.length?arr.map(x=>{
    const st=statusMap[x.subscription_contract_id];
    const label=st?.status||x.current_status||"Inferred active";
    const confirmed=Boolean(st?.status_confirmed);
    return '<tr><td><b>'+esc(String(x.subscription_contract_id).split("|").slice(-1)[0])+'</b><small>'+new Date(x.first_order_at).toLocaleDateString()+'</small></td>'+
      '<td><span class="status-badge '+(confirmed?"good":"")+'">'+esc(label)+'</span><small>'+(confirmed?"Confirmed":"Inferred")+'</small></td>'+
      '<td>'+x.orders+'</td><td>'+x.rebill_orders+'</td><td>'+money(x.first_order_profit,currency)+'</td><td>'+money(x.rebill_revenue,currency)+'</td><td>'+money(x.ltv_revenue,currency)+'</td><td>'+money(x.contribution_30d,currency)+'</td><td>'+money(x.contribution_60d,currency)+'</td><td>'+money(x.contribution_90d,currency)+'</td><td>'+(x.cac_payback_days==null?"—":x.cac_payback_days+"d")+'</td></tr>';
  }).join(""):'<tr><td colspan="11" class="empty">No Shopify selling plans. Connect Reign in Settings to load subscription billing.</td></tr>';
}

function cohortHeatmap(rows,labelKey,prefix,currency){
  if(!rows.length)return '<div class="empty">More subscription history is needed for a cohort heatmap.</div>';
  const cohorts=[...new Set(rows.map(x=>x[labelKey]))];
  const maxPeriod=Math.min(8,Math.max(...rows.map(x=>n(x.period_index))));
  const maxAbs=Math.max(1,...rows.map(x=>Math.abs(n(x.contribution))));
  let html='<table class="cohort-table"><thead><tr><th>Cohort</th>';
  for(let p=0;p<=maxPeriod;p++)html+='<th>'+prefix+p+'</th>';
  html+='</tr></thead><tbody>';
  for(const cohort of cohorts){
    html+='<tr><td><b>'+esc(new Date(cohort+"T12:00:00").toLocaleDateString("en-US",{month:"short",day:labelKey==="cohort_week"?"numeric":undefined,year:"2-digit"}))+'</b></td>';
    for(let p=0;p<=maxPeriod;p++){
      const x=rows.find(r=>r[labelKey]===cohort&&n(r.period_index)===p);
      if(!x){html+='<td class="cohort-empty">—</td>';continue}
      const v=n(x.contribution),intensity=Math.min(.85,Math.abs(v)/maxAbs*.75+.1);
      const bg=v>=0?'rgba(88,213,139,'+intensity+')':'rgba(255,111,119,'+intensity+')';
      html+='<td style="background:'+bg+'" title="'+money(v,currency)+' contribution"><b>'+money(v,currency)+'</b><small>'+x.active_subscriptions+' subs</small></td>';
    }
    html+='</tr>';
  }
  return html+'</tbody></table>';
}
function renderCohorts(currency){
  if($("cohort-monthly"))$("cohort-monthly").innerHTML=cohortHeatmap(state.cohortMonthly||[],"cohort_month","M",currency);
  if($("cohort-weekly"))$("cohort-weekly").innerHTML=cohortHeatmap(state.cohortWeekly||[],"cohort_week","W",currency);
}

function renderTrend(){
  const rows=[...state.daily].sort((a,b)=>a.day.localeCompare(b.day)),max=Math.max(1,...rows.map(x=>Math.max(n(x.net_revenue),Math.abs(n(x.contribution_profit)),n(x.ad_spend))));
  $("trend-chart").innerHTML=rows.length?rows.map(x=>{
    const label=new Date(x.day+"T12:00:00").toLocaleDateString("en-US",{weekday:"short"});
    return '<div class="chart-day"><div class="chart-bars"><i class="rev" title="Revenue '+money(x.net_revenue)+'" style="height:'+Math.max(2,n(x.net_revenue)/max*100)+'%"></i><i class="prof '+(n(x.contribution_profit)<0?"neg":"")+'" title="Profit '+money(x.contribution_profit)+'" style="height:'+Math.max(2,Math.abs(n(x.contribution_profit))/max*100)+'%"></i><i class="spend" title="Ad spend '+money(x.ad_spend)+'" style="height:'+Math.max(2,n(x.ad_spend)/max*100)+'%"></i></div><small>'+label+'</small></div>'
  }).join(""):'<div class="empty">Sync Shopify and ads to see the profit trend.</div>';
}

function sparkline(values){
  const vals=values.map(n).filter(Number.isFinite);
  if(vals.length<2)return '<div class="spark-empty">Not enough data</div>';
  const w=220,h=64,p=5,min=Math.min(...vals),max=Math.max(...vals),range=max-min||1;
  const pts=vals.map((v,i)=>((i/(vals.length-1))*(w-p*2)+p).toFixed(1)+','+(h-p-((v-min)/range)*(h-p*2)).toFixed(1)).join(' ');
  return '<svg viewBox="0 0 '+w+' '+h+'" role="img"><polyline points="'+pts+'" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>';
}
function renderTrendMetrics(currency){
  const rows=[...state.daily].sort((a,b)=>a.day.localeCompare(b.day));
  const series={
    cpa:rows.map(x=>n(x.orders)>0?n(x.ad_spend)/n(x.orders):0),
    mer:rows.map(x=>n(x.ad_spend)>0?n(x.net_revenue)/n(x.ad_spend):0),
    margin:rows.map(x=>n(x.net_revenue)>0?n(x.contribution_profit)/n(x.net_revenue):0),
    aov:rows.map(x=>n(x.orders)>0?n(x.net_revenue)/n(x.orders):0),
    becpa:rows.map(x=>n(x.orders)>0?n(x.pre_ad_contribution)/n(x.orders):0)
  };
  const last=a=>a.length?a[a.length-1]:0;
  if($("trend-cpa")){$("trend-cpa").innerHTML=sparkline(series.cpa);$("trend-cpa-value").textContent=money(last(series.cpa),currency)}
  if($("trend-mer")){$("trend-mer").innerHTML=sparkline(series.mer);$("trend-mer-value").textContent=last(series.mer).toFixed(2)+"×"}
  if($("trend-margin")){$("trend-margin").innerHTML=sparkline(series.margin);$("trend-margin-value").textContent=pct(last(series.margin))}
  if($("trend-aov")){$("trend-aov").innerHTML=sparkline(series.aov);$("trend-aov-value").textContent=money(last(series.aov),currency)}
  if($("trend-becpa")){$("trend-becpa").innerHTML=sparkline(series.becpa);$("trend-becpa-value").textContent=money(last(series.becpa),currency)}
}

function renderAlerts(s){
  const alerts=[];
  const latestAuto=(state.anomalyAlerts||[]).slice(0,3);
  latestAuto.forEach(a=>{
    const type=String(a.alert_type||"");
    const map={
      profit_drop:["bad","Profit dropped abnormally","Contribution profit fell well below its recent 7-day baseline."],
      spend_spike_unprofitable:["bad","Spend spiked while profit was negative","Ad spend jumped above its recent baseline without profitable contribution."],
      cpa_spike:["warn","CPA spiked","CPA is materially above its recent 7-day average."],
      mer_drop:["warn","MER dropped","Blended MER fell materially below its recent baseline."]
    };
    if(map[type])alerts.push(map[type]);
  });
  if(!state.orders.length)alerts.push(["warn","Shopify order data is missing","Connect and sync Shopify so Profit Tracker can calculate real revenue and COGS."]);
  if(!state.ads.length){
    const latest=state.freshness?.latest_ad_day;
    alerts.push(["warn",latest?"No recent advertising data":"No advertising data available",latest?"Latest imported ad activity was "+latest+". Verify the Meta ad account selected in Settings and refresh the sync.":"Connect a reporting account, then run its first sync."]);
  }
  if(state.ads.length && !state.orders.length)alerts.push(["warn","Ad spend imported, profit not ready","Advertising spend can be shown now, but Shopify orders and costs are still missing."]);
  if(s.profit<0)alerts.push(["bad","You are below contribution break-even","Selected-period contribution profit is "+money(s.profit)+"."]);
  else if(s.margin>0.25)alerts.push(["good","Healthy contribution margin",pct(s.margin)+" remains after product, operating and ad costs."]);
  if(s.adSpend&&s.mer<s.breakEvenRoas)alerts.push(["bad","Blended MER is below break-even",s.mer.toFixed(2)+"× MER vs "+s.breakEvenRoas.toFixed(2)+"× break-even ROAS."]);
  else if(s.adSpend)alerts.push(["good","Blended advertising is above break-even",s.mer.toFixed(2)+"× MER vs "+s.breakEvenRoas.toFixed(2)+"× break-even ROAS."]);
  $("alerts").innerHTML=alerts.slice(0,5).map(a=>'<div class="alert '+a[0]+'"><i></i><div><b>'+esc(a[1])+'</b><p>'+esc(a[2])+'</p></div></div>').join("")||'<div class="empty">No alerts right now.</div>';
}
function providerIcon(provider){
  const p=String(provider||"other").toLowerCase();
  if(p==="meta"||p==="facebook")return '<i class="fa-brands fa-meta"></i>';
  if(p==="google")return '<i class="fa-brands fa-google"></i>';
  if(p==="tiktok")return '<i class="fa-brands fa-tiktok"></i>';
  if(p==="shopify")return '<i class="fa-brands fa-shopify"></i>';
  if(p==="microsoft")return '<i class="fa-brands fa-microsoft"></i>';
  if(p==="reddit")return '<i class="fa-brands fa-reddit-alien"></i>';
  if(p==="x"||p==="twitter")return '<i class="fa-brands fa-x-twitter"></i>';
  if(p==="pinterest")return '<i class="fa-brands fa-pinterest"></i>';
  if(p==="amazon")return '<i class="fa-brands fa-amazon"></i>';
  return '<i class="fa-solid fa-bullhorn"></i>';
}
function platformAgg(){
  const map={};
  state.ads.forEach(a=>{const p=a.provider||"other";map[p]||={provider:p,spend:0,revenue:0,purchases:0,impressions:0,clicks:0};map[p].spend+=n(a.spend);map[p].revenue+=n(a.purchase_value);map[p].purchases+=n(a.purchases);map[p].impressions+=n(a.impressions);map[p].clicks+=n(a.clicks)});
  return Object.values(map).sort((a,b)=>b.spend-a.spend);
}
function renderPlatforms(){
  const arr=platformAgg();
  $("platform-cards").innerHTML=arr.length?arr.map(p=>'<div class="platform-card"><div class="platform-main"><b class="provider-name">'+providerIcon(p.provider)+' '+esc(p.provider)+'</b><span>'+money(p.spend)+' spent</span></div><div class="platform-stats"><b>'+(p.spend?p.revenue/p.spend:0).toFixed(2)+'×</b><span>ROAS</span></div><div class="platform-stats"><b>'+Math.round(p.purchases)+'</b><span>Purchases</span></div></div>').join(""):'<div class="empty">No ad platforms connected yet.</div>';
}

function adAccountsForCurrentRange(){
  const accounts=new Map();
  for(const a of state.ads||[]){
    if(!a.account_id)continue;
    const key=String(a.provider||"other")+"|"+(a.provider==="meta"?"act_"+metaAccountKey(a.account_id):String(a.account_id));
    if(!accounts.has(key))accounts.set(key,{key,provider:String(a.provider||"other"),account_id:String(a.account_id),account_name:String(a.account_name||a.account_id),spend:0});
    accounts.get(key).spend+=n(a.spend);
  }
  for(const meta of connectedMetaAccounts()){
    const key="meta|act_"+metaAccountKey(meta.external_account_id);
    if(!accounts.has(key))accounts.set(key,{key,provider:"meta",account_id:meta.external_account_id,
      account_name:meta.metadata?.account_name||"Connected Meta account",spend:0});
  }
  return [...accounts.values()].sort((a,b)=>b.spend-a.spend);
}
function renderAdAccountPicker(){
  const select=$("ad-account-filter");if(!select)return;
  const accounts=adAccountsForCurrentRange();
  // Never silently mix two different ad accounts in Ads or Creative Intelligence.
  if(state.adAccount!=="all" && !accounts.some(a=>a.key===state.adAccount)) state.adAccount=accounts.length>1?"all":(accounts[0]?.key||"");
  const allOption=accounts.length>1?'<option value="all">All connected accounts</option>':"";
  select.innerHTML=accounts.length?allOption+accounts.map(a=>
    '<option value="'+esc(a.key)+'">'+esc(a.provider.toUpperCase()+' · '+a.account_name+' ('+a.account_id+')')+'</option>'
  ).join(""):'<option value="">No accounts with data in this range</option>';
  select.value=state.adAccount;
  select.disabled=accounts.length===0;
  select.onchange=()=>{
    state.adAccount=select.value;resetAdDesk();
    state.provider="all";
    renderAds();
    renderCreatives(state.store?.currency||"USD");
  };
  if($("creative-account-notice")){
    const selected=accounts.find(a=>a.key===state.adAccount);
    $("creative-account-notice").textContent=state.adAccount==="all"?
      "Creative insights: all connected accounts for this store.":
      selected?('Creative insights: '+selected.provider.toUpperCase()+' · '+selected.account_name+' · '+selected.account_id):
      'No advertising account data is available in this period.';
  }
}
function onlySelectedAccount(row){
  if(!state.adAccount || state.adAccount==="all") return true;
  const [provider,account]=state.adAccount.split("|");return provider===(row.provider||"other")&&(provider==="meta"?metaAccountKey(account)===metaAccountKey(row.account_id):account===String(row.account_id||""));
}
function adKey(a){return (a.provider||"other")+"|"+(a.account_id||"")+"|"+(a.ad_id||a.campaign_id||a.ad_name)}
function assetFor(ad){
  const id=cleanAdId(ad?.ad_id);
  const name=String(ad?.ad_name||"").trim().toLowerCase();
  const rows=state.assets||[];
  return rows.find(x=>cleanAdId(x.ad_id)===id && id)
    || rows.find(x=>name && String(x.ad_name||"").trim().toLowerCase()===name)
    || null;
}
function creativeMeta(asset){
  let meta=asset?.metadata;
  if(typeof meta==="string"){ try{ meta=JSON.parse(meta); }catch(_e){ meta={}; } }
  return meta&&typeof meta==="object"?meta:{};
}
function missingSupplierTitles(){
  const sold=new Set((state.products||[]).filter(p=>n(p.units_sold)>0).map(p=>p.product_title||"Product"));
  return [...sold].filter(title=>!(state.catalog||[]).some(row=>row.title===title&&row.supplier_cost!=null));
}
function adAgg(){
  const map={};
  state.ads.filter(onlySelectedAccount).forEach(a=>{
    const key=adKey(a);
    if(!map[key]) map[key]={key,provider:a.provider||"other",account_id:a.account_id||"",ad_id:a.ad_id||"",ad_name:a.ad_name||"Unnamed ad",campaign_id:a.campaign_id||"",adset_id:a.adset_id||"",campaign_name:a.campaign_name||"",adset_name:a.adset_name||"",spend:0,revenue:0,purchases:0,impressions:0,clicks:0};
    const x=map[key];
    x.spend+=n(a.spend);x.revenue+=n(a.purchase_value);x.purchases+=n(a.purchases);x.impressions+=n(a.impressions);x.clicks+=n(a.clicks);
    if(a.campaign_id) x.campaign_id=a.campaign_id;
    if(a.adset_id) x.adset_id=a.adset_id;
    if(a.campaign_name) x.campaign_name=a.campaign_name;
    if(a.adset_name) x.adset_name=a.adset_name;
  });
  return Object.values(map).sort((a,b)=>b.spend-a.spend);
}
function signal(roas){return roas>=3?"scale":roas>=2?"hold":roas>=1.5?"watch":"kill"}
function renderTopAds(){
  const arr=creativeRangeAgg().filter(x=>n(x.spend)>0).slice(0,8);
  if(arr.length){
    $("top-ads-body").innerHTML=arr.map(a=>{
      const tag=a.fromPlatform?"Meta reported":((a.data_strength||"early")+" data");
      const asset=assetFor(a)||{};
      const thumb=mediaTag(a.ad_id, asset.thumbnail_url||a.thumbnail_url||asset.media_url||a.media_url||"", "ad-thumb");
      return '<tr><td><div class="ad-cell">'+thumb+'<div><b>'+esc(a.ad_name)+'</b><small>'+esc(tag)+'</small></div></div></td><td><span class="provider">'+providerIcon(a.provider)+' '+esc(a.provider)+'</span></td><td>'+money(a.spend)+'</td><td>'+money(a.revenue)+'</td><td>'+n(a.true_roas).toFixed(2)+'×</td><td>'+Math.round(n(a.orders))+'</td><td><span class="signal '+esc(a.recommendation||"watch")+'" title="'+esc(a.decision_reason||"")+'">'+esc(a.recommendation||"watch")+'</span></td></tr>';
    }).join("");
    bindMediaFallbacks($("top-ads-body"));
    const list=$("top-ads-list");
    if(list){
      list.innerHTML=arr.map(a=>{
        const roas=Math.max(n(a.true_roas), n(a.platform_roas));
        const call=a.recommendation||signal(roas);
        const asset=assetFor(a)||{};
        const thumb=mediaTag(a.ad_id, asset.thumbnail_url||a.thumbnail_url||asset.media_url||a.media_url||"", "ad-thumb");
        return '<article class="ad-rank"><div class="ad-cell">'+thumb+'<div><b>'+esc(a.ad_name)+'</b><small>'+money(a.spend)+' spent</small></div></div><div class="ad-rank-stats"><b>'+roas.toFixed(2)+'×</b><span>'+Math.round(n(a.orders))+' purchases</span><span class="signal '+esc(call)+'">'+esc(call)+'</span></div></article>';
      }).join("");
      bindMediaFallbacks(list);
    }
  }else{
    $("top-ads-body").innerHTML='<tr><td colspan="7" class="empty">No ad activity in this date range.</td></tr>';
    if($("top-ads-list")) $("top-ads-list").innerHTML='<div class="empty">No ad activity in this date range.</div>';
  }
}
function spendByAccount(rows){
  const map=new Map();
  (rows||[]).forEach(a=>{
    const key=(a.provider||"other")+"|"+(a.account_id||"");
    if(!map.has(key))map.set(key,{key,provider:a.provider||"other",account_id:a.account_id||"",name:a.account_name||a.account_id||"Ad account",spend:0});
    const x=map.get(key);
    x.spend+=n(a.spend);
    if(a.account_name)x.name=a.account_name;
  });
  return [...map.values()].filter(x=>x.spend>0).sort((a,b)=>b.spend-a.spend);
}
function realImage(url){
  try{
    const host=new URL(String(url||"")).hostname;
    if(host.endsWith("fbcdn.net")||host.endsWith("fbsbx.com")||host.endsWith("cdninstagram.com")) return String(url);
  }catch(_e){}
  return "";
}
function cleanAdId(id){
  const raw=String(id||"");
  const digits=raw.match(/\d{8,20}/);
  if(digits) return digits[0];
  return raw.replace(/[^0-9A-Za-z_-]/g,"").slice(0,80);
}
function creativeProxy(adId){
  const id=cleanAdId(adId);
  if(!id||!state.store?.id) return "";
  return "https://mujnjfllyklnuydoiotj.supabase.co/functions/v1/creative-image?store_id="+encodeURIComponent(state.store.id)+"&ad_id="+encodeURIComponent(id);
}
function creativeSrc(adId,url){
  return realImage(url)||"";
}
function bestCreativeUrl(asset){
  const candidates=[asset?.media_url, asset?.thumbnail_url];
  for(const url of candidates){
    if(/\.(mp4|webm|mov)(\?|$)/i.test(String(url||""))) continue;
    const ok=realImage(url);
    if(ok) return ok;
  }
  return "";
}
function mediaTag(adId,url,cls){
  const direct=realImage(url);
  if(!direct) return '<span class="media-missing">No preview</span>';
  return '<img class="'+cls+'" src="'+esc(direct)+'" alt="" referrerpolicy="no-referrer" loading="lazy">';
}
function bindMediaFallbacks(root){
  (root||document).querySelectorAll("img[data-origin],img[data-fallback]").forEach(img=>{
    img.onerror=()=>{
      const next=img.dataset.fallback||"";
      if(next && img.src!==next){ img.dataset.fallback=""; img.src=next; return; }
      const origin=realImage(img.dataset.origin||"");
      if(origin && img.src!==origin){ img.src=origin; return; }
      const wrap=img.parentElement;
      img.remove();
      if(wrap && !wrap.querySelector("img,video,.media-missing")){
        const ph=document.createElement("span");
        ph.className="media-missing";
        ph.textContent="No preview";
        wrap.appendChild(ph);
      }
    };
  });
}
function accountLabel(list){
  if(!list.length)return "No ad account in this range";
  return list.map(a=>a.name||a.provider).join(" + ");
}
function renderProfit(s,c){
  const ready=shopifyLedgerReady();
  const included=spendByAccount(state.ads);
  const excluded=spendByAccount(state.excludedAds);
  const names=accountLabel(included);
  const missingSupplier=missingSupplierTitles().length;
  const profitLabel=missingSupplier?"Before supplier":"After known costs";
  const rebills=rebillSummary();
  const withRebills=s.profit+rebills.amount;
  if($("profit-board")){
    $("profit-board").innerHTML=ready?[
      '<article class="profit-tile main"><p class="kicker">THE PROFIT</p><h2>Profit with rebills</h2><b class="'+(withRebills>=0?"positive":"negative")+'">'+money(withRebills,c)+'</b><small>Shopify profit plus Reign rebill charges in this range.</small></article>',
      '<article class="profit-tile"><p class="kicker">BEFORE SUPPLIER</p><h2>Profit before supplier</h2><b>'+money(s.profit,c)+'</b><small>'+(missingSupplier?"Product cost is not in this number yet.":"After the supplier costs you entered.")+'</small></article>',
      '<article class="profit-tile"><p class="kicker">REBILLS</p><h2>Rebill cash</h2><b>'+money(rebills.amount,c)+'</b><small>'+rebills.count+" succeeded rebill"+(rebills.count===1?"":"s")+" from Reign. First orders stay in Shopify."+'</small></article>'
    ].join(""):'<article class="profit-tile main"><p class="kicker">THE PROFIT</p><h2>Profit with rebills</h2><b>—</b><small>Connect Shopify to calculate this.</small></article>';
  }
  $("profit-metrics").innerHTML=[
    metric("Order revenue",ready?money(s.collected,c):"—","Shopify order totals · "+zoneLabel()),
    metric("Pre-ad contribution",ready?money(s.preAd,c):"—",missingSupplier?"Supplier cost still missing":"After product and fee costs"),
    metric("Ad spend",money(s.adSpend,c),names),
    metric("Profit",ready?money(s.profit,c):"—",ready?profitLabel:"Requires Shopify orders",ready?(s.profit>=0?"good":"bad"):""),
    metric("Margin",ready?pct(s.margin):"—",ready?profitLabel+" · "+names:""),
    metric("Ad accounts",String(included.length),included.length?"Included in this margin":"No spend in this range")
  ].join("");
  const accountRows=included.map(a=>'<div class="account-profit-row"><div><b>'+esc(a.provider.toUpperCase())+'</b><span>'+esc(a.name)+'</span><small>'+esc(a.account_id)+'</small></div><strong>'+money(a.spend,c)+'</strong></div>').join("");
  const excludedNote=excluded.length?'<p class="muted">Not in this margin: '+excluded.map(a=>esc(a.name)+" ("+money(a.spend,c)+")").join(", ")+'. Those accounts are not connected to this store.</p>':'';
  if($("profit-accounts")){
    $("profit-accounts").innerHTML=included.length?('<div class="account-profit"><div><p class="kicker">AD ACCOUNTS IN THIS MARGIN</p><h2>'+esc(names)+'</h2>'+excludedNote+'</div><div class="account-profit-list">'+accountRows+'</div></div>'):'';
  }
  const rows=[["Gross sales",s.gross,"plus"],["Shipping",s.shipping,"plus"],["Discounts",-s.discounts,"minus"],["Refunds",-s.refunds,"minus"],[missingSupplier?"Supplier cost not entered":"Supplier cost",-s.cogs,"minus"],["Fulfillment",-s.fulfillment,"minus"],["Payment fees",-s.fees,"minus"],["Variable costs",-s.variable,"minus"],["Ad spend",-s.adSpend,"minus"],["Operating expenses",-s.expenses,"minus"],[missingSupplier?"Profit before supplier":"Contribution profit",s.profit,"total"],["Rebill cash",rebills.amount,"plus"],["Profit with rebills",withRebills,"final"]];
  if($("profit-window"))$("profit-window").textContent="Order revenue is the Shopify order total, including shipping, for "+($("range-note")?.textContent||zoneLabel())+". It is not a list price.";
  const max=Math.max(1,s.collected,s.gross);
  $("waterfall").innerHTML=!ready?'<div class="empty">Advertising spend has imported. Connect and sync Shopify before viewing a profit waterfall.</div>':rows.map(r=>'<div class="water-row '+r[2]+'"><span>'+esc(r[0])+'</span><div class="water-track"><i style="width:'+Math.min(100,Math.abs(r[1])/max*100)+'%"></i></div><b>'+(r[1]<0?"−":"")+money(Math.abs(r[1]),c)+'</b></div>').join("");
}

function adRates(a){
  const impr=n(a.impressions),clicks=n(a.clicks),purchases=n(a.purchases),spend=n(a.spend);
  return {ctr:impr?clicks/impr:0,cpc:clicks?spend/clicks:0,cpm:impr?spend/impr*1000:0,cpa:purchases?spend/purchases:0,roas:spend?n(a.revenue)/spend:0};
}
function renderAdDetail(ad,c){
  const asset=assetFor(ad)||{};
  const rates=adRates(ad);
  const picture=bestCreativeUrl(asset);
  const img=mediaTag(ad.ad_id, picture, "");
  const video=asset.media_type==="video";
  const ages=creativeMeta(asset).age||[];
  const maxAge=Math.max(1,...ages.map(x=>n(x.spend)));
  const started=asset.first_seen_at?new Date(asset.first_seen_at):null;
  const ageDays=started?Math.max(1,Math.round((Date.now()-started.getTime())/86400000)):null;
  const ageRows=ages.length?ages.map(x=>{
    const bucket=adRates({impressions:x.impressions,clicks:x.clicks,purchases:0,spend:x.spend,revenue:0});
    return '<div class="age-row"><span>'+esc(x.age)+'</span><div class="age-track"><i style="width:'+Math.max(4,n(x.spend)/maxAge*100)+'%"></i></div><b>'+money(x.spend,c)+'</b><small>'+money(bucket.cpm,c)+' CPM · '+money(bucket.cpc,c)+' CPC · '+pct(bucket.ctr)+' CTR</small></div>';
  }).join(""):'<p class="muted">Meta has not sent an age split for this ad yet. Spend, CPC, and CPM above are still this ad.</p>';
  $("ad-detail").classList.remove("hidden");
  $("ads-ledger").classList.add("hidden");
  $("ad-detail").innerHTML='<button class="secondary ad-back" type="button"><i class="fa-solid fa-arrow-left"></i> Back to ads</button>'
    +'<div class="ad-detail"><div class="ad-detail-media">'+(picture?img:'<div class="creative-placeholder">No preview from Meta</div>')+(video?'<span class="play-badge"><i class="fa-solid fa-play"></i></span>':'')+'<span class="provider">'+(video?"Video":"Image")+'</span></div>'
    +'<div><p class="kicker">'+esc((ad.provider||"").toUpperCase())+' · '+(ageDays?ageDays+" days old":"Age unavailable")+'</p><h2>'+esc(ad.ad_name)+'</h2>'
    +'<p class="muted">'+esc(ad.campaign_name||"No campaign")+' · '+esc(asset.adset_name||ad.adset_name||"No ad set")+'</p>'
    +(asset.headline?'<h3 class="ad-headline">'+esc(asset.headline)+'</h3>':'')
    +(asset.primary_text?'<p class="ad-copy">'+esc(asset.primary_text)+'</p>':'')
    +'<div class="mini-grid ad-rate-grid"><div class="mini-stat"><span>Spend</span><b>'+money(ad.spend,c)+'</b></div><div class="mini-stat"><span>CPC</span><b>'+money(rates.cpc,c)+'</b></div><div class="mini-stat"><span>CPM</span><b>'+money(rates.cpm,c)+'</b></div><div class="mini-stat"><span>CPA</span><b>'+(ad.purchases?money(rates.cpa,c):"—")+'</b></div><div class="mini-stat"><span>CTR</span><b>'+pct(rates.ctr)+'</b></div><div class="mini-stat"><span>ROAS</span><b>'+rates.roas.toFixed(2)+'×</b></div></div>'
    +'<h3>Age</h3>'+ageRows+'</div></div>';
  $("ad-detail").querySelector(".ad-back").onclick=()=>{state.openAd=null;renderAds()};
  bindMediaFallbacks($("ad-detail"));
}
function adHaystack(a){
  const asset=assetFor(a)||{};
  return [a.ad_name,a.campaign_name,a.adset_name,a.campaign_id,a.adset_id,a.ad_id,asset.headline,asset.primary_text].join(" ").toLowerCase();
}
function adMatchesQuery(a, query){
  const words=String(query||"").toLowerCase().split(/\s+/).filter(Boolean);
  if(!words.length) return true;
  const hay=adHaystack(a);
  return words.every(word=>hay.includes(word));
}
const desk={};
function resetAdDesk(){
  Object.assign(desk,{store:state.store?.id,level:0,campaign:null,set:null,asc:false,rule:""});
  Object.assign(state,{adQuery:"",adCampaign:"",adSet:"",adStatus:"active",adSort:"spend",openAd:null,provider:"all"});
  for(const id of ["ad-search","ad-campaign-filter","ad-set-filter","ax-rule"])$(id).value="";
  $("ad-status").value="active";
  $("ax-more").classList.add("hidden");
  $("ax-filters").setAttribute("aria-expanded","false");
  $("ad-campaign-list").scrollTo(0,0);
}
function setDeskLevel(level){
  desk.level=level;
  if(level===0)desk.campaign=null;
  if(level<2)desk.set=null;
  state.openAd=null;
  $("ad-campaign-list").scrollTo(0,0);
  renderAds();
}
for(const [id,key] of [["ad-search","adQuery"],["ad-campaign-filter","adCampaign"],["ad-set-filter","adSet"],["ad-status","adStatus"]]){
  $(id).oninput=e=>{
    state[key]=e.target.value;
    if(key==="adStatus"){desk.campaign=null;desk.set=null}
    state.openAd=null;renderAds();
  };
}
$("ax-filters").onclick=()=>{
  const show=!$("ax-more").classList.toggle("hidden");
  $("ax-filters").setAttribute("aria-expanded",String(show));
};
$("ax-rule").onchange=e=>{desk.rule=e.target.value;state.openAd=null;renderAds()};
$("ax-columns").onchange=()=>{state.adSort="spend";desk.asc=false;renderAds()};
$("ad-reset").onclick=()=>{resetAdDesk();renderAds()};
$("ad-status-refresh").onclick=()=>{state.adInventory=null;renderAds()};
function deskKey(row,level){
  const key=campaignKey(row);
  if(!level)return key;
  const set=key+"|"+(row.adset_id||row.adset_name||"unspecified");
  return level===1?set:set+"|"+(row.ad_id||row.ad_name||"unspecified");
}
function deskRate(row,key){
  const denom={cpa:"purchases",roas:"spend",ctr:"impressions",cpm:"impressions",cpc:"clicks"}[key];
  if(denom)return row[denom]?adRates(row)[key]:null;
  return row[key];
}
function exportDesk(data){
  const csv=data.map(row=>row.map(v=>{
    const text=String(v??"");
    return '"'+(typeof v==="string"&&/^\s*[=+@-]/.test(text)?"'":"")+text.replaceAll('"','""')+'"';
  }).join(",")).join("\r\n");
  const link=document.createElement("a");
  link.href=URL.createObjectURL(new Blob(["\ufeff"+csv],{type:"text/csv;charset=utf-8"}));
  link.download="presela-"+["campaigns","ad-sets","ads"][desk.level]+"-"+storeToday()+".csv";
  link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000);
}
function campaignKey(a){
  const account=a.provider==="meta"?metaAccountKey(a.account_id):String(a.account_id||"");
  return [a.provider||"other",account,a.campaign_id||a.campaign_name||"uncategorized"].join("|");
}
function campaignScope(a){
  if(state.provider!=="all"&&a.provider!==state.provider)return false;
  if(!state.adAccount||state.adAccount==="all")return true;
  const [p,account]=state.adAccount.split("|");
  return p===a.provider&&(p==="meta"?metaAccountKey(account)===metaAccountKey(a.account_id):account===String(a.account_id||""));
}
function totalsForAds(rows){
  return rows.reduce((x,r)=>({spend:x.spend+n(r.spend),revenue:x.revenue+n(r.revenue??r.purchase_value),purchases:x.purchases+n(r.purchases),impressions:x.impressions+n(r.impressions),clicks:x.clicks+n(r.clicks)}),{spend:0,revenue:0,purchases:0,impressions:0,clicks:0});
}
function comparisonFor(rows,day){
  const selected=rows.filter(x=>x.day===day);
  return selected.length?totalsForAds(selected):null;
}
function rateDelta(now,prior,metric){
  if(!now||!prior)return null;
  let a,b;
  if(metric==="roas"){if(!now.spend||!prior.spend)return null;a=now.revenue/now.spend;b=prior.revenue/prior.spend;}
  else if(metric==="cpa"){if(!now.purchases||!prior.purchases)return null;a=now.spend/now.purchases;b=prior.spend/prior.purchases;}
  else {a=now[metric];b=prior[metric]}
  return b>0?(a-b)/b:null;
}
function deltaHtml(delta,lowerBetter=false,neutral=false){
  if(delta==null||!Number.isFinite(delta))return '<span class="ad-delta flat">—</span>';
  const good=lowerBetter?delta<0:delta>0;
  return '<span class="ad-delta '+(neutral||Math.abs(delta)<.005?"flat":good?"up":"down")+'">'+(delta>0?"+":"")+Math.round(delta*100)+'%</span>';
}
async function loadCampaignInventory(){
  const id=state.store?.id;
  if(!id||state.inventoryRequest===id)return;state.inventoryRequest=id;
  
  state.adInventoryLoading=true;
  try{
    const result=await invokeMeta("campaignStatus");
    if(state.store?.id!==id)return;
    state.adInventory={store:id,at:Date.now(),rows:result.campaigns||[],failed:result.failed||[],checked:result.checked_at};
  }catch(e){
    if(state.store?.id===id)state.adInventory={store:id,at:Date.now(),rows:[],failed:["unavailable"]};
  }finally{if(state.inventoryRequest===id){state.inventoryRequest=null;state.adInventoryLoading=false;if(state.store?.id===id)renderAds()}}
}
function renderAds(){
  if(!$("ad-campaign-list"))return;
  renderAdAccountPicker();
  if(!$("page-ads").classList.contains("active"))return;
  if(desk.store!==state.store?.id)resetAdDesk();
  const c=state.store?.currency||"USD";
  const providers=["all",...new Set((state.adComparisonRows||state.ads).filter(onlySelectedAccount).map(a=>a.provider||"other"))];
  if(!providers.includes(state.provider))state.provider="all";
  $("platform-filter").innerHTML=providers.map(p=>'<button data-provider="'+esc(p)+'" class="'+(state.provider===p?"active":"")+'">'+esc(p==="all"?"All":p.toUpperCase())+'</button>').join("");
  $("platform-filter").querySelectorAll("button").forEach(b=>b.onclick=()=>{state.provider=b.dataset.provider;desk.campaign=null;desk.set=null;state.openAd=null;renderAds()});
  if(!state.adInventory||state.adInventory.store!==state.store?.id||Date.now()-state.adInventory.at>300000)loadCampaignInventory();
  const inventory=state.adInventory?.store===state.store?.id&&Date.now()-state.adInventory.at<=300000?state.adInventory:null;
  const shortDay=d=>new Date(d+"T12:00Z").toLocaleDateString("en-US",{month:"short",day:"numeric",timeZone:"UTC"});
  const latest=storeToday(),y=shiftDate(latest,-1),before=shiftDate(latest,-2);
  const compare=(state.adComparisonRows||[]).filter(campaignScope);
  const accountKeys=day=>new Set(compare.filter(x=>x.day===day).map(x=>x.provider+"|"+(x.provider==="meta"?metaAccountKey(x.account_id):x.account_id)));
  const nowKeys=accountKeys(y),priorKeys=accountKeys(before);
  const sameCoverage=nowKeys.size===priorKeys.size&&[...nowKeys].every(key=>priorKeys.has(key));
  const dayNow=comparisonFor(compare,y),dayBefore=comparisonFor(compare,before);
  const format=(row,key)=>!row?"—":key==="roas"?(row.spend?(row.revenue/row.spend).toFixed(2)+"×":"—"):key==="cpa"?(row.purchases?money(row.spend/row.purchases,c):"—"):key==="purchases"?row.purchases.toLocaleString():money(row[key],c);
  $("ad-morning-date").textContent=shortDay(y)+" vs "+shortDay(before)+" · Account total";
  $("ad-morning").innerHTML=[["Reported ROAS","roas"],["CPA","cpa"],["Purchases","purchases"],["Spend","spend"],["Reported revenue","revenue"]].map(([label,key])=>'<div class="morning-tile"><span>'+label+'</span><b>'+format(dayNow,key)+'</b><div>'+deltaHtml(sameCoverage?rateDelta(dayNow,dayBefore,key):null,key==="cpa",key==="spend")+' <small>was '+format(dayBefore,key)+'</small></div></div>').join("");
  const alerts=[];
  if(!dayNow||!dayBefore)alerts.push("Comparison unavailable: one or both days have no imported rows.");
  else if(!sameCoverage)alerts.push("Account coverage changed between days; comparison withheld.");
  else {
    const roas=rateDelta(dayNow,dayBefore,"roas"),cpa=rateDelta(dayNow,dayBefore,"cpa");
    if(roas!=null&&roas<=-.15)alerts.push("Reported ROAS fell "+Math.round(-roas*100)+"%.");
    if(cpa!=null&&cpa>=.15)alerts.push("CPA rose "+Math.round(cpa*100)+"%.");
    if(dayNow.spend>0&&dayNow.purchases===0)alerts.push("Yesterday had spend but no reported purchases.");
  }
  const fresh=(state.integrations||[]).filter(x=>providers.includes(x.provider)&&x.status==="connected"&&(state.provider==="all"||x.provider===state.provider));
  if(fresh.some(x=>!x.last_sync_at||Date.now()-Date.parse(x.last_sync_at)>45*60000))alerts.push("One or more ad sources are stale; verify data before changing budgets.");
  $("ad-morning-alert").textContent=alerts.join(" ");
  $("ad-morning-alert").className="ad-morning-alert "+(alerts.length?"warn":"");
  const {level,campaign,set,rule}=desk;
  const levels=["Campaigns","Ad sets","Ads"],names=["Campaign","Ad set","Ad"];
  const match=(v,q)=>String(v||"").toLowerCase().includes(q.trim().toLowerCase());
  const campaigns=new Map(),recent=new Set();
  for(const r of inventory?.rows||[])if(campaignScope(r))campaigns.set(campaignKey(r),r);
  for(const r of compare)if(r.day>=y&&n(r.spend)>0)recent.add(campaignKey(r));
  const groups=new Map();
  function include(row,activity){
    const ck=campaignKey(row),live=campaigns.get(ck),status=live?.status||"UNKNOWN";
    const title=live?.campaign_name||row.campaign_name||"Unnamed campaign";
    if(campaign&&ck!==campaign.key||set&&deskKey(row,1)!==set.key)return;
    if(state.adStatus==="active"&&status!=="ACTIVE"||state.adStatus==="paused"&&status!=="PAUSED"||
       state.adStatus==="unknown"&&status!=="UNKNOWN"||state.adStatus==="recent"&&!recent.has(ck))return;
    if(!match(title,state.adCampaign)||!match(row.adset_name,state.adSet))return;
    if(state.adQuery&&!adMatchesQuery({...row,campaign_name:title},state.adQuery))return;
    const key=deskKey(row,level);
    if(!groups.has(key))groups.set(key,{key,title,status,name:[title,row.adset_name||"Unassigned ad set",row.ad_name||"Unnamed ad"][level],row,ads:[],days:[]});
    if(activity)groups.get(key).ads.push(row);
  }
  if(!level&&!state.adSet)for(const row of campaigns.values())include(row,false);
  for(const row of adAgg().filter(campaignScope))include(row,true);
  for(const row of compare){
    if(row.day!==y&&row.day!==before)continue;
    const g=groups.get(deskKey(row,level));
    if(!g||!match(row.adset_name,state.adSet)||state.adQuery&&!adMatchesQuery({...row,campaign_name:g.title},state.adQuery))continue;
    g.days.push(row);
  }
  const enrich=g=>{
    const d1=comparisonFor(g.days,y),d2=comparisonFor(g.days,before);
    return {...g,...totalsForAds(g.ads),change:rateDelta(d1,d2,"roas"),costChange:rateDelta(d1,d2,"cpa")};
  };
  const rows=[...groups.values()].map(enrich).filter(r=>!rule||({
    spending:r.spend>0,sales:r.purchases>0,empty:r.spend>0&&!r.purchases,drop:r.change<0,cpa:r.costChange>0
  })[rule]);
  const columns={name:names[level],status:level?"Campaign status":"Status",spend:"Spend",purchases:"Purchases",revenue:"Revenue",cpa:"CPA",roas:"ROAS",change:"ROAS Δ",costChange:"CPA Δ",ctr:"CTR",clicks:"Clicks",impressions:"Impressions",cpc:"CPC",cpm:"CPM"};
  const view=$("ax-columns").value;
  const keys=Object.keys(columns).filter(k=>view==="all"||(view==="traffic"?["name","status","spend","ctr","clicks","impressions","cpc","cpm"]:["name","status","spend","purchases","revenue","cpa","roas","change","costChange","ctr"]).includes(k));
  rows.sort((a,b)=>{
    const x=deskRate(a,state.adSort),z=deskRate(b,state.adSort);
    if(x==null||z==null)return Number(x==null)-Number(z==null);
    return (desk.asc?1:-1)*(typeof x==="string"?x.localeCompare(z):x-z)||a.name.localeCompare(b.name);
  });
  const total=enrich({ads:rows.flatMap(r=>r.ads),days:rows.flatMap(r=>r.days)});
  $("ax-levels").innerHTML=levels.map((v,i)=>'<button aria-pressed="'+(level===i)+'"><i class="fa-solid fa-'+["folder","layer-group","rectangle-ad"][i]+'"></i>'+v+'</button>').join("");
  $("ax-levels").querySelectorAll("button").forEach((b,i)=>b.onclick=()=>setDeskLevel(i));
  $("ax-path").innerHTML=[campaign,set].map((x,i)=>x?'<button data-back="'+i+'" title="Return to '+levels[i]+'">'+esc(x.name)+' ×</button>':"").join("");
  $("ax-path").querySelectorAll("button").forEach(b=>b.onclick=()=>setDeskLevel(+b.dataset.back));
  const count=[state.adCampaign,state.adSet,rule,state.provider==="all"?"":state.provider].filter(Boolean).length;
  $("ax-filters").innerHTML='<i class="fa-solid fa-sliders"></i> Filters'+(count?" ("+count+")":"");
  const waiting=state.adInventoryLoading,failed=!inventory?.checked||inventory.failed.length>0;
  $("ad-status-note").textContent=waiting?"Checking Meta status…":failed?"Some campaign statuses unavailable":"Meta status · "+new Date(inventory.checked).toLocaleTimeString([],{hour:"numeric",minute:"2-digit"});
  $("ad-status-refresh").disabled=!!waiting;
  $("ad-result-count").textContent=rows.length+" "+(rows.length===1?names[level]:levels[level]).toLowerCase()+" · Platform reporting · Δ "+shortDay(y)+" vs "+shortDay(before);
  const detail=level===2&&rows.find(r=>r.key===state.openAd);
  $("ax-export").disabled=!rows.length||!!detail;
  if(detail){renderAdDetail(detail.ads[0],c);return}
  $("ad-detail").classList.add("hidden");$("ads-ledger").classList.remove("hidden");
  const root=$("ad-campaign-list");
  root.onclick=null;
  if(!rows.length){
    const checking=waiting&&["active","paused"].includes(state.adStatus);
    const message=checking?"Checking campaign status…":failed&&["active","paused"].includes(state.adStatus)?"Campaign status unavailable. Retry or select All campaigns.":level?"No matching "+levels[level].toLowerCase()+" with reporting data in this period.":"No campaigns match these filters.";
    root.innerHTML='<div class="ax-empty">'+message+(checking?'':' <button>View all campaigns</button>')+'</div>';
    const b=root.querySelector("button");if(b)b.onclick=()=>{resetAdDesk();state.adStatus=$("ad-status").value="all";renderAds()};
    return;
  }
  const value=(r,k)=>{
    const v=deskRate(r,k);
    if(v==null)return "—";
    if(k==="change"||k==="costChange")return deltaHtml(v,k==="costChange");
    if(k==="status")return '<span class="ax-state '+(v==="ACTIVE"?"on":"")+'">'+esc(v[0]+v.slice(1).toLowerCase().replaceAll("_"," "))+'</span>';
    if(k==="roas")return '<strong>'+v.toFixed(2)+'×</strong>';
    if(k==="ctr")return pct(v);
    return ["impressions","clicks","purchases"].includes(k)?v.toLocaleString():money(v,c);
  };
  const heading=k=>'<th scope="col" aria-sort="'+(state.adSort===k?(desk.asc?"ascending":"descending"):"none")+'"><button data-sort="'+k+'">'+columns[k]+(state.adSort===k?(desk.asc?" ↑":" ↓"):"")+'</button></th>';
  function label(r,i){
    const sub=level===0?r.ads.length+" reporting ads":level===1?r.title:r.row.adset_name||r.title;
    return '<button class="ax-name" data-row="'+i+'" title="'+esc(r.name+" · "+sub)+'"><span><strong>'+esc(r.name)+'</strong><small>'+esc(sub)+'</small></span><span aria-hidden="true">›</span></button>';
  }
  const cells=(r,i)=>keys.map(k=>'<td>'+(k==="name"?(r===total?"Total · "+rows.length:label(r,i)):r===total&&k==="status"?"":value(r,k))+'</td>').join("");
  root.innerHTML='<table><thead><tr>'+keys.map(heading).join("")+'</tr></thead><tbody>'+rows.map((r,i)=>'<tr>'+cells(r,i)+'</tr>').join("")+'</tbody><tfoot><tr>'+cells(total)+'</tr></tfoot></table>';
  root.onclick=e=>{
    const b=e.target.closest("button");if(!b)return;
    if(b.dataset.sort){
      const k=b.dataset.sort;
      desk.asc=state.adSort===k?!desk.asc:["name","status","change","cpa","cpc"].includes(k);
      state.adSort=k;renderAds();root.querySelector('[data-sort="'+k+'"]').focus({preventScroll:true});
    }else if(b.dataset.row!=null){
      const r=rows[+b.dataset.row];
      if(level===2){state.openAd=r.key;renderAds()}
      else {desk[level?"set":"campaign"]={key:r.key,name:r.name};setDeskLevel(level+1)}
    }
  };
  $("ax-export").onclick=()=>exportDesk([keys.map(k=>columns[k]),...rows.map(r=>keys.map(k=>{
    const v=deskRate(r,k);return v!=null&&["change","costChange","ctr"].includes(k)?(100*v).toFixed(2)+"%":v;
  }))]);
}

function renderOrders(c){
  const arr=state.orders;
  const rev=sum(arr,"net_revenue"),profit=sum(arr,"blended_contribution_profit"),fees=sum(arr,"payment_fees"),cogs=sum(arr,"cogs");
  $("orders-metrics").innerHTML=[metric("Orders",arr.length.toString()),metric("Revenue",money(rev,c)),metric("Blended profit",money(profit,c),"",profit>=0?"good":"bad"),metric("COGS",money(cogs,c)),metric("Payment fees",money(fees,c)),metric("Profit / order",money(arr.length?profit/arr.length:0,c))].join("");
  $("orders-body").innerHTML=arr.map(o=>'<tr><td><b>'+esc(o.order_name)+'</b></td><td>'+new Date(o.created_at).toLocaleString()+'</td><td>'+money(o.net_revenue,c)+'</td><td>'+money(o.cogs,c)+'</td><td>'+money(o.fulfillment_cost,c)+'</td><td>'+money(o.payment_fees,c)+'<small>'+(o.payment_fee_source==="custom"?"Custom processor fee":(o.payment_fee_estimated?"Estimated from "+esc(state.store?.shopify_plan||"Shopify")+" plan":"Actual Shopify fee"))+'</small></td><td>'+money(o.blended_ad_cost,c)+'</td><td class="'+(n(o.blended_contribution_profit)>=0?"positive":"negative")+'"><b>'+money(o.blended_contribution_profit,c)+'</b></td></tr>').join("")||'<tr><td colspan="8" class="empty">No Shopify orders synced.</td></tr>';
}

function catalogFor(title){
  return (state.catalog||[]).filter(p=>p.title===title);
}
function moneyInput(value){
  const raw=String(value??"").replace(/[^0-9.]/g,"");
  if(raw===""||raw===".") return null;
  const num=Number(raw);
  return Number.isFinite(num)?num:null;
}
function renderProducts(c){
  const grouped=new Map();
  for(const row of state.products){
    const key=row.product_title||"Product";
    const cur=grouped.get(key)||{product_title:key,orders:0,units:0,net_revenue:0,gross_contribution:0};
    cur.orders+=n(row.orders); cur.units+=n(row.units_sold); cur.net_revenue+=n(row.net_revenue); cur.gross_contribution+=n(row.gross_contribution||row.contribution_profit);
    grouped.set(key,cur);
  }
  for(const item of state.catalog||[]){
    if(!grouped.has(item.title)) grouped.set(item.title,{product_title:item.title,orders:0,units:0,net_revenue:0,gross_contribution:0});
  }
  const cards=[...grouped.values()].sort((a,b)=>b.net_revenue-a.net_revenue||a.product_title.localeCompare(b.product_title));
  const withSite=cards.filter(p=>catalogFor(p.product_title).some(x=>x.website_price!=null));
  const withCost=cards.filter(p=>catalogFor(p.product_title).some(x=>x.supplier_cost!=null));
  const profitTotal=cards.reduce((s,p)=>{
    const row=catalogFor(p.product_title)[0];
    if(!row||row.website_price==null||row.supplier_cost==null) return s;
    return s+(n(row.website_price)-n(row.supplier_cost))*p.units;
  },0);
  if($("product-summary")){
    $("product-summary").innerHTML=[
      metric("Products",String(cards.length),"In this store"),
      metric("Website prices",String(withSite.length),"Pulled from Shopify"),
      metric("Supplier costs",String(withCost.length),withCost.length?"Sourcing prices saved":"Add what you pay"),
      metric("Profit after supplier",money(profitTotal,c),"Website price minus supplier cost")
    ].join("");
  }
  $("product-grid").innerHTML=cards.length?cards.map(p=>{
    const rows=catalogFor(p.product_title);
    const siteVals=rows.map(r=>r.website_price).filter(v=>v!=null).map(n);
    const site=siteVals.find(v=>v>0)??(siteVals.length?siteVals[0]:null);
    const costRow=rows.find(r=>r.supplier_cost!=null);
    const cost=costRow?n(costRow.supplier_cost):null;
    const row=rows[0];
    const unit=site!=null&&cost!=null?site-cost:null;
    const total=unit!=null?unit*p.units:null;
    const beforeUnit=site!=null?site:(p.units?p.net_revenue/p.units:null);
    const shownUnit=cost==null?beforeUnit:unit;
    const shownTotal=cost==null?p.net_revenue:total;
    const id=row?.id||"";
    return '<article class="product-card" data-product="'+esc(id)+'" data-site="'+(site==null?"":site)+'" data-units="'+p.units+'" data-revenue="'+p.net_revenue+'">'
      +'<p class="kicker">PRODUCT</p><h2>'+esc(p.product_title)+'</h2>'
      +'<div class="site-price"><span>Website price</span><b>'+(site==null?"Not on Shopify yet":money(site,c))+'</b><small>From your store</small></div>'
      +'<div class="supplier-box"><div class="supplier-top"><span>Supplier price</span><b class="supplier-readout">'+(cost==null?"Not set":money(cost,c))+'</b></div>'
      +'<input class="supplier-input" type="text" inputmode="decimal" autocomplete="off" spellcheck="false" placeholder="0.00" value="'+(cost==null?"":cost.toFixed(2))+'" '+(id?"":"disabled")+' aria-label="Supplier price">'
      +'<button class="primary supplier-save" type="button" '+(id?"":"disabled")+'>Save supplier price</button></div>'
      +'<div class="profit-pair"><div><span class="unit-label">'+(cost==null?"Before supplier / unit":"Profit / unit")+'</span><b class="unit-profit">'+(shownUnit==null?"—":money(shownUnit,c))+'</b></div><div><span class="total-label">'+(cost==null?"Sales before supplier":"Profit on units sold")+'</span><b class="total-profit">'+(shownTotal==null?"—":money(shownTotal,c))+'</b></div></div>'
      +'<div class="mini-grid"><div class="mini-stat"><span>Revenue</span><b>'+money(p.net_revenue,c)+'</b></div><div class="mini-stat"><span>Orders</span><b>'+p.orders+'</b></div><div class="mini-stat"><span>Units</span><b>'+p.units+'</b></div><div class="mini-stat"><span>'+(cost==null?"Supplier":"After supplier")+'</span><b>'+(cost==null?"Not set":money(p.gross_contribution,c))+'</b></div></div></article>';
  }).join(""):'<div class="empty">Sync Shopify to load website prices, then add the supplier cost.</div>';
  $("product-grid").querySelectorAll(".product-card").forEach(card=>{
    const input=card.querySelector(".supplier-input");
    const save=card.querySelector(".supplier-save");
    if(!input||!save)return;
    input.oninput=()=>paintSupplier(card);
    save.onclick=()=>saveSupplierCost(save);
  });
}
function paintSupplier(card){
  const input=card.querySelector(".supplier-input");
  const cost=moneyInput(input.value);
  const site=card.dataset.site===""?null:n(card.dataset.site);
  const units=n(card.dataset.units);
  const c=state.store?.currency||"USD";
  card.querySelector(".supplier-readout").textContent=cost==null?"Not set":money(cost,c);
  const unit=cost==null||site==null?null:site-cost;
  const before=site==null?null:site;
  card.querySelector(".unit-label").textContent=cost==null?"Before supplier / unit":"Profit / unit";
  card.querySelector(".total-label").textContent=cost==null?"Sales before supplier":"Profit on units sold";
  card.querySelector(".unit-profit").textContent=(cost==null?before:unit)==null?"—":money(cost==null?before:unit,c);
  card.querySelector(".total-profit").textContent=cost==null?(site==null&&!units?"—":money(n(card.dataset.revenue||0),c)):(unit==null?"—":money(unit*units,c));
  card.querySelector(".unit-profit").classList.toggle("negative",unit!=null&&unit<0);
  card.querySelector(".total-profit").classList.toggle("negative",unit!=null&&unit<0);
}
async function saveSupplierCost(btn){
  const card=btn.closest(".product-card");
  const input=card.querySelector(".supplier-input");
  const cost=moneyInput(input.value);
  const title=card.querySelector("h2").textContent;
  if(!card.dataset.product)return toast("This product is not in the catalog yet","bad");
  if(cost==null)return toast("Type the supplier price","bad");
  btn.disabled=true;
  const {error}=await sb.rpc("set_supplier_cost",{p_store_id:state.store.id,p_title:title,p_cost:cost});
  btn.disabled=false;
  if(error)return toast(error.message,"bad");
  for(const row of state.catalog) if(row.title===title) row.supplier_cost=cost;
  toast("Supplier price saved. Profit updated.");
  paintSupplier(card);
  await loadData();
}

function renderExpenses(c){
  $("expense-list").innerHTML=state.expenses.length?state.expenses.map(x=>'<div class="list-row"><div><b>'+esc(x.label)+'</b><small>'+esc(x.day)+' · '+esc(x.category)+'</small></div><b>'+money(x.amount,c)+'</b></div>').join(""):'<div class="empty">No expenses in this date range.</div>';
}


function renderMetaConnections(){
  const box=$("meta-connected-list"); if(!box)return;
  const rows=state.integrations.filter(x=>x.provider==="meta"&&x.status!=="disconnected"&&x.external_account_id);
  box.innerHTML=rows.map(x=>{
    const mirror=x.metadata?.sync_mode==="chatgpt_connector";
    const bad=x.status==="error"||x.last_error;
    const name=x.metadata?.account_name||"Meta ad account";
    const when=x.last_sync_at?new Date(x.last_sync_at).toLocaleString():"Not synced yet";
    return '<article class="card connected-store-card meta-account-card">'
      +'<div class="connected-store-main"><div class="platform-icon meta brand-logo"><i class="fa-brands fa-meta"></i></div><div><p class="kicker">META ADS</p><h2>'+esc(name)+'</h2><p class="muted">'+esc(x.external_account_id)+'</p></div></div>'
      +'<div class="connected-store-facts"><div><span>Status</span><b>'+(bad?"Needs attention":"Connected")+'</b></div><div><span>Last sync</span><b>'+esc(when)+'</b></div><div><span>Sync</span><b>'+(mirror?"Connector mirror":"Every 15 min")+'</b></div><div><span>API</span><b>'+(bad?"Check token":"Verified")+'</b></div></div>'
      +(x.last_error?'<p class="muted" style="grid-column:1/-1;color:#ffb4b4">'+esc(x.last_error)+'</p>':'')
      +'<div class="connected-store-actions">'
      +'<button class="primary" type="button" data-meta-sync="'+esc(x.external_account_id)+'" '+(mirror?'disabled':'')+'><i class="fa-solid fa-rotate"></i> Sync now</button>'
      +'<button class="secondary" type="button" data-meta-manage="'+esc(x.external_account_id)+'" '+(mirror?'disabled':'')+'><i class="fa-solid fa-key"></i> Manage connection</button>'
      +'<button class="secondary" type="button" data-meta-disconnect="'+esc(x.external_account_id)+'"><i class="fa-solid fa-link-slash"></i> Disconnect</button>'
      +'</div></article>';
  }).join("")+'<p class="muted account-note">Each Facebook ad account is its own connection. Adding another one does not remove the one you already have. The Ads page can show one account or all of them.</p><button id="add-meta-account" class="secondary add-account" type="button"><i class="fa-solid fa-plus"></i> Connect another Facebook ad account</button>';
  box.querySelectorAll("[data-meta-sync]").forEach(btn=>btn.onclick=()=>syncMetaAccount(btn.dataset.metaSync,btn));
  box.querySelectorAll("[data-meta-manage]").forEach(btn=>btn.onclick=()=>openMetaForm(btn.dataset.metaManage));
  box.querySelectorAll("[data-meta-disconnect]").forEach(btn=>btn.onclick=()=>disconnectMetaAccount(btn.dataset.metaDisconnect));
  const add=$("add-meta-account"); if(add) add.onclick=()=>openMetaForm("");
}
function openMetaForm(){
  state.addingMeta=true; state.editingMeta=true; state.pendingMetaToken=""; state.pendingMetaAccounts=[];
  if($("meta-card"))$("meta-card").classList.remove("hidden");
  if($("meta-account-picker"))$("meta-account-picker").classList.add("hidden");
  const form=$("meta-form"); if(form) form.reset();
  if($("meta-card"))$("meta-card").scrollIntoView({behavior:"smooth",block:"start"});
}
async function syncMetaAccount(accountId,btn){
  const old=btn.innerHTML; btn.disabled=true; btn.innerHTML='<i class="fa-solid fa-spinner fa-spin"></i> Syncing…';
  try{const j=await invokeMeta("syncMeta",{account_id:accountId});toast(j.message||"Meta synced");await loadAll()}
  catch(err){toast(err.message,"bad")}
  finally{btn.disabled=false;btn.innerHTML=old}
}
async function disconnectMetaAccount(accountId){
  if(!confirm("Disconnect this Meta account from the store? Past ad data stays saved, but its spend stops counting in profit."))return;
  try{const j=await invokeMeta("disconnectMeta",{account_id:accountId});toast(j.message||"Disconnected");await loadAll()}
  catch(err){toast(err.message,"bad")}
}
async function loadFeeSettings(){
  if(!state.store||!$("fee-percent"))return;
  const {data}=await sb.from("stores").select("custom_processor_percent,custom_processor_flat,use_custom_processor_fees").eq("id",state.store.id).maybeSingle();
  if(data){
    $("fee-percent").value=data.custom_processor_percent??2.9;
    $("fee-flat").value=data.custom_processor_flat??0.30;
    $("fee-use").checked=!!data.use_custom_processor_fees;
  }
  const board=$("mid-board");
  if(!board)return;
  const rules=await sb.from("cost_rules").select("label,value,metadata,priority,active").eq("store_id",state.store.id);
  const rows=rules.data||[];
  const mids=rows.filter(r=>r.active&&(r.metadata||{}).role==="processor_mid");
  const alerts=rows.filter(r=>(r.metadata||{}).role==="alert_fee");
  const cash=v=>"$"+Number(v||0).toFixed(2);
  board.innerHTML=mids.map(r=>{
    const m=r.metadata||{};
    return '<article class="mid-card"><header><b>'+esc(r.label)+'</b><span>Office MID '+esc(m.mid||"")+'</span></header><p>Interchange plus '+Number(m.percent||r.value).toFixed(2)+'% and '+cash(m.discount_per_txn)+' on '+esc(m.cards||"cards")+'.</p><ul>'
      +'<li><span>Per order in this box</span><b>'+Number(m.percent||0).toFixed(2)+'% + '+cash(m.flat_applied)+'</b></li>'
      +'<li><span>AVS</span><b>'+cash(m.avs)+'</b></li>'
      +'<li><span>Authorization</span><b>'+cash(m.auth)+'</b></li>'
      +'<li><span>Monthly access</span><b>'+cash(m.monthly_access)+'</b></li>'
      +'<li><span>Breach protection</span><b>'+cash(m.monthly_breach)+'</b></li>'
      +'<li><span>Technology</span><b>'+cash(m.semiannual_tech)+' / 6 mo</b></li>'
      +'<li><span>Chargeback</span><b>'+cash(m.chargeback)+'</b></li>'
      +'<li><span>Representment</span><b>'+cash(m.representment)+'</b></li>'
      +'</ul><small>Interchange is billed on top of the 3.50%. The $25 monthly minimum is only charged if discount fees that month are under $25.</small></article>';
  }).join("")+(alerts.length?'<article class="mid-card"><header><b>Disputely</b><span>Per alert</span></header><ul>'+alerts.map(r=>'<li><span>'+esc(String(r.label).replace("Disputely ",""))+'</span><b>'+cash(r.value)+' each</b></li>').join("")+'</ul><small>Reference rates only. Never charged per order. Record each confirmed alert as a one-time expense with the actual amount and date.</small><button type="button" class="secondary small" id="record-alert-fee">Record confirmed alert</button></article>':"");
  const addAlert=$("record-alert-fee");
  if(addAlert) addAlert.onclick=()=>{openPage("expenses");const form=$("expense-form");if(!form)return;form.elements.label.value="Disputely - ";form.elements.category.value="dispute_alert";form.elements.cadence.value="once";form.elements.category.dispatchEvent(new Event("change"));form.elements.amount.focus();};
}
let feeBusy=false;
async function saveFees(mode){
  if(feeBusy)return;
  if(!state.store)return toast("No store selected","bad");
  const percent=Number($("fee-percent").value||0), flat=Number($("fee-flat").value||0);
  if(!Number.isFinite(percent)||!Number.isFinite(flat)||percent<0||flat<0)return toast("Enter a percent and flat fee of zero or more","bad");
  const use=mode!=="off";
  $("fee-use").checked=use;
  feeBusy=true;
  const saveBtn=$("save-fees"),old=saveBtn?saveBtn.textContent:"";
  if(saveBtn){saveBtn.disabled=true;saveBtn.textContent=use?"Applying…":"Turning off…"}
  try{
    const {error}=await sb.from("stores").update({custom_processor_percent:percent,custom_processor_flat:flat,use_custom_processor_fees:use,updated_at:new Date().toISOString()}).eq("id",state.store.id);
    if(error)throw error;
    if(use){
      const {data,error:rpc}=await sb.rpc("recalculate_processor_fees",{p_store_id:state.store.id});
      if(rpc)throw rpc;
      toast(percent+"% + "+money(flat)+" applied to "+(data||0)+" orders");
    }else toast("Custom fees are off. New orders use Shopify's fee.");
    await loadAll();
  }catch(err){toast(err.message||String(err),"bad")}
  finally{feeBusy=false;if(saveBtn){saveBtn.disabled=false;saveBtn.textContent=old||"Save and apply"}}
}

function renderSettings(){
  const by={};state.integrations.forEach(x=>by[x.provider]=x);
  const sh=by.shopify,me=by.meta,go=by.google,tt=by.tiktok;
  const connected=sh?.status==="connected";
  const trackerInstalled=Boolean(sh?.metadata?.tracker_installed);
  const permissionsOk=sh?.metadata?.permissions_ok;
  const missing=sh?.metadata?.missing_scopes||[];
  const missingOptional=sh?.metadata?.missing_optional_scopes||[];
  const grantedScopes=String(sh?.metadata?.scope||"").split(",").map(x=>x.trim()).filter(Boolean);
  const trackerPermission=grantedScopes.includes("write_themes")||grantedScopes.includes("write_script_tags");

  if($("setup-intro"))$("setup-intro").classList.toggle("hidden",connected);
  if($("shopify-connected-summary"))$("shopify-connected-summary").classList.toggle("hidden",!connected);
  if($("shopify-card"))$("shopify-card").classList.toggle("hidden",connected&&!state.editingShopify&&!state.addingStore);
  if($("cancel-shopify-edit"))$("cancel-shopify-edit").classList.toggle("hidden",!connected&&!state.addingStore);

  $("shopify-status").textContent=sh?.status==="needs_credentials"?"Needs API credentials":connected?(permissionsOk===false?"Connected · needs permissions":(permissionsOk===true?(trackerInstalled?"Connected + tracking":"Connected"):"Connected · verify permissions")):"Not connected";
  $("shopify-status").classList.toggle("good",connected&&permissionsOk===true);

  if(connected){
    $("connected-store-name").textContent=state.store?.name||"Shopify store";
    $("connected-store-domain").textContent=state.store?.shop_domain||sh.external_account_id||"";
    $("connected-store-plan").textContent=state.store?.shopify_plan||"Detected on next sync";
    const rate=n(state.store?.estimated_card_rate);
    const flat=n(state.store?.estimated_card_flat_fee);
    $("connected-store-fees").textContent=rate?(pct(rate)+" + "+money(flat)):"Actual Shopify fees";
    $("connected-store-sync").textContent=sh.last_sync_at?new Date(sh.last_sync_at).toLocaleString():"Not synced yet";
    $("connected-store-tracker").textContent=trackerInstalled?"Installed":"Not installed";

    const warning=$("shopify-permission-warning");
    if(permissionsOk!==true||sh.last_error){
      warning.classList.remove("hidden");
      const unverified=permissionsOk==null&&!sh.last_error;
      const detail=missing.length?("Missing required: "+missing.join(", ")):(sh.last_error||(unverified?"Permissions have not been verified yet.":"Shopify permissions need attention."));
      warning.innerHTML='<i class="fa-solid fa-triangle-exclamation"></i><div><b>'+(unverified?"Verify Shopify permissions":"Connection needs permissions")+'</b><span>'+esc(detail)+'</span><small><strong>Do this once:</strong> Shopify Dev Dashboard → Apps → Profit Tracker → Versions → Create version → add <code>read_orders</code>, <code>read_products</code>, <code>read_customers</code>, <code>read_all_orders</code>, <code>write_themes</code> → Release. Then click <b>Re-check permissions</b> here.</small></div>';
    }else warning.classList.add("hidden");
  }

  if($("install-tracker")){
    const btn=$("install-tracker");
    btn.innerHTML=trackerInstalled?'<i class="fa-solid fa-check"></i> Tracking installed':(trackerPermission?'<i class="fa-solid fa-crosshairs"></i> Install tracking':'<i class="fa-solid fa-lock"></i> Tracking needs write_themes');
    btn.disabled=trackerInstalled||(!trackerPermission&&permissionsOk===true);
    btn.title=!trackerPermission?"Add write_themes to the Shopify app version and release it.":"";
  }

  renderMetaConnections();
  const liveMeta=state.integrations.filter(x=>x.provider==="meta"&&(x.status==="connected"||x.status==="error"));
  if($("meta-status")){
    $("meta-status").textContent=liveMeta.length?(liveMeta.length+" connected"):"Not connected";
    $("meta-status").classList.toggle("good",liveMeta.some(x=>x.status==="connected"&&!x.last_error));
  }
  if($("meta-card"))$("meta-card").classList.toggle("hidden",liveMeta.length>0&&!state.addingMeta&&!state.editingMeta);
  if($("google-status")){$("google-status").textContent=go?"Connected":"Not connected";$("google-status").classList.toggle("good",!!go)}
  if($("tiktok-status")){$("tiktok-status").textContent=tt?.status==="connected"?"Connected · auto-sync every 15 min":"Not connected";$("tiktok-status").classList.toggle("good",tt?.status==="connected")}
  const reign=state.integrations.find(x=>x.provider==="reign");
  if($("reign-status")){
    const on=reign?.status==="connected";
    $("reign-status").textContent=on?"Connected":"Not connected";
    $("reign-status").classList.toggle("good",on);
  }
  if($("reign-status-line")){
    $("reign-status-line").textContent=reign?.status==="connected"
      ?(reign.metadata?.account_name||"Reign")+" · "+(reign.metadata?.subscriptions||0)+" subscriptions · last sync "+(reign.last_sync_at?new Date(reign.last_sync_at).toLocaleString():"not yet")
      :"Paste a read key from Reign → Developers → API Keys. The key stays in Supabase, not in the page source.";
  }

  $("integration-list").innerHTML=state.integrations.length?state.integrations.map(x=>'<div class="integration-row"><div class="integration-name">'+providerIcon(x.provider)+'<div><b>'+esc(x.provider)+'</b><small>'+(x.metadata?.sync_mode==="chatgpt_connector"?"Hourly connector sync · ":"")+(x.last_sync_at?"Last synced "+new Date(x.last_sync_at).toLocaleString():x.status==="needs_credentials"?"API credentials required":"Connected · sync not run yet")+(x.last_error?'<br>'+esc(x.last_error):'')+'</small></div></div><span class="status-badge '+(x.last_error||x.status==="needs_credentials"?"":"good")+'">'+(x.status==="needs_credentials"?"Needs keys":x.last_error?"Needs attention":(x.metadata?.automatic?"Auto":"Connected"))+'</span></div>').join(""):'<div class="empty">No API connections yet.</div>';
}
function renderHealth(){
  const shopify=state.integrations.find(x=>x.provider==="shopify");
  const meta=state.integrations.find(x=>x.provider==="meta");
  const synced=state.integrations.some(x=>x.last_sync_at);
  const hardErrors=state.integrations.some(x=>x.last_error||x.status==="needs_credentials");
  const latest=state.freshness?.latest_ad_day||null;
  const today=localISO();
  const adsStale=Boolean(meta)&&(!latest||latest<today);
  const hasError=hardErrors||adsStale;
  $("health-dot").classList.toggle("good",synced&&!hasError);
  $("health-title").textContent=hardErrors?"Connection needs API credentials":adsStale?"Ad data is stale":synced?"Data syncing":shopify?.status==="connected"?"Shopify connected":"Setup incomplete";
  const last=state.integrations.map(x=>x.last_sync_at).filter(Boolean).sort().pop();
  $("health-sub").textContent=adsStale?(latest?"Last recorded ad activity: "+latest+" · check selected ad account":"No recent ads have been imported"):hardErrors?"Open Settings to repair":last?"Last sync "+new Date(last).toLocaleString():shopify?"Run your first sync":"Connect Shopify + ads";
}
async function callReign(action,apiKey){
  const token=state.session?.access_token;
  if(!token)throw new Error("Sign in first");
  const r=await fetch(SUPABASE_URL+"/functions/v1/profit-reign",{method:"POST",headers:{"content-type":"application/json","authorization":"Bearer "+token,"apikey":SUPABASE_KEY},body:JSON.stringify({action,store_id:state.store?.id,api_key:apiKey||""})});
  const j=await r.json().catch(()=>({}));
  if(!r.ok||j.error)throw new Error(j.error||"Reign request failed");
  return j;
}
if($("reign-form"))$("reign-form").onsubmit=async e=>{
  e.preventDefault();
  const btn=e.target.querySelector('button[type="submit"]');
  btn.disabled=true;
  try{
    const res=await callReign("connect",new FormData(e.target).get("api_key"));
    e.target.reset();
    await loadAll();
    toast("Reign connected. "+res.subscriptions+" subscriptions, "+res.transactions+" charges.");
  }catch(err){toast(err.message,"bad")}
  finally{btn.disabled=false}
};
if($("reign-sync"))$("reign-sync").onclick=async()=>{
  const btn=$("reign-sync");
  btn.disabled=true;
  try{
    const res=await callReign("sync");
    await loadAll();
    toast("Reign synced. "+res.subscriptions+" subscriptions.");
  }catch(err){toast(err.message,"bad")}
  finally{btn.disabled=false}
};
document.querySelectorAll("#avatar-input,#settings-avatar-input").forEach(input=>input.addEventListener("change",()=>uploadAvatar(input.files&&input.files[0])));
$("shopify-form").onsubmit=async e=>{
  e.preventDefault();
  const form=e.target;
  const submit=form.querySelector('button[type="submit"]');
  if(submit?.disabled)return;
  const originalLabel=submit?.textContent||"Connect Shopify";
  if(submit){submit.disabled=true;submit.textContent="Verifying Shopify installation…"}
  const payload=Object.fromEntries(new FormData(form));
  if(state.addingStore){payload.new_store=true;payload.store_id=null}
  try{
    const j=await invoke("saveShopify",payload);
    if(j.store_id){localStorage.setItem("pt_store_id",j.store_id)}
    state.addingStore=false;state.editingShopify=false;
    toast(j.message,j.permissions_ok===false?"bad":"good");
    await loadAll(j.store_id||state.store?.id);
    if(j.permissions_ok){
      try{
        const synced=await invoke("syncShopify");
        toast(synced.message||"Shopify orders imported");
        await loadAll(j.store_id||state.store?.id);
      }catch(syncError){
        toast("Shopify connected but the first order import failed: "+(syncError.message||syncError),"bad");
      }
    }
  }catch(err){
    const msg=isNetworkFailure(err)?"Couldn't reach the Shopify connection API. Refresh and retry. If the issue continues, inspect the Supabase Edge Function response.":(err.message||String(err));
    toast(msg,"bad");
    if($("shopify-connect-message")){$("shopify-connect-message").textContent=msg;$("shopify-connect-message").classList.remove("hidden")}
  }finally{if(submit){submit.disabled=false;submit.textContent=originalLabel}}
};
if($("repair-shopify"))$("repair-shopify").onclick=async()=>{
  const btn=$("repair-shopify"),old=btn.innerHTML;btn.disabled=true;btn.innerHTML='<i class="fa-solid fa-spinner fa-spin"></i> Checking…';
  try{
    const r=await invoke("repairShopify");
    toast(r.message,r.permissions_ok?"good":"bad");
    await loadAll(state.store?.id);
  }catch(err){toast(err.message,"bad")}
  finally{btn.disabled=false;btn.innerHTML=old}
};
if($("edit-shopify"))$("edit-shopify").onclick=()=>{
  state.editingShopify=true;state.addingStore=false;
  $("shopify-card").classList.remove("hidden");
  const form=$("shopify-form");
  form.elements.namedItem("shop_domain").value=state.store?.shop_domain||"";
  form.elements.namedItem("client_id").value=(state.integrations.find(x=>x.provider==="shopify")?.metadata?.client_id)||"";
  form.elements.namedItem("client_secret").value="";
  form.elements.namedItem("access_token").value="";
  $("shopify-card").scrollIntoView({behavior:"smooth",block:"start"});
};
if($("add-store"))$("add-store").onclick=()=>{
  state.addingStore=true;state.editingShopify=true;
  $("shopify-card").classList.remove("hidden");
  $("shopify-form").reset();
  $("shopify-status").textContent="New store";
  $("shopify-card").scrollIntoView({behavior:"smooth",block:"start"});
};
if($("cancel-shopify-edit"))$("cancel-shopify-edit").onclick=()=>{
  state.addingStore=false;state.editingShopify=false;
  renderSettings();
};
$("meta-form").onsubmit=async e=>{
  e.preventDefault();
  const form=e.target, button=form.querySelector('button[type="submit"]');
  const access=String(form.elements.namedItem("access_token").value||"").trim();
  if(!access)return toast("Paste a Meta access token","bad");
  button.disabled=true; button.textContent="Checking token…";
  try{
    const result=await invokeMeta("previewMetaAccounts",{access_token:access});
    state.pendingMetaToken=access;
    state.pendingMetaAccounts=result.accounts||[];
    const box=$("meta-account-options");
    box.innerHTML=state.pendingMetaAccounts.map(a=>'<label class="account-choice"><input type="checkbox" value="'+esc(a.id)+'" '+(a.already_connected?"":"checked")+'><span><b>'+esc(a.name)+'</b><small>'+esc(a.id)+' · '+esc(a.currency)+(a.already_connected?" · already connected":"")+'</small></span></label>').join("")||'<div class="empty">This token cannot see any ad accounts.</div>';
    $("meta-account-picker").classList.remove("hidden");
    $("meta-account-message").textContent="Token works. Choose which accounts belong to this store.";
    form.elements.namedItem("access_token").value="";
  }catch(err){toast(err.message,"bad")}
  finally{button.disabled=false;button.textContent="Find ad accounts"}
};
if($("cancel-meta-edit"))$("cancel-meta-edit").onclick=()=>{state.addingMeta=false;state.editingMeta=false;state.pendingMetaToken="";renderSettings()};
if($("meta-account-select"))$("meta-account-select").onclick=async()=>{
  const ids=[...document.querySelectorAll("#meta-account-options input:checked")].map(x=>x.value);
  if(!ids.length)return toast("Select at least one ad account","bad");
  if(!state.pendingMetaToken)return toast("Find ad accounts again before connecting","bad");
  const btn=$("meta-account-select"), old=btn.textContent;
  btn.disabled=true; btn.textContent="Connecting…";
  try{
    const result=await invokeMeta("connectMetaAccounts",{access_token:state.pendingMetaToken,account_ids:ids});
    state.pendingMetaToken=""; state.addingMeta=false; state.editingMeta=false;
    toast(result.message||"Meta accounts connected");
    await loadAll();
    try{const synced=await invokeMeta("syncMeta");toast(synced.message||"Meta sync finished")}catch(err){toast(err.message,"bad")}
  }catch(err){toast(err.message,"bad")}
  finally{btn.disabled=false;btn.textContent=old}
};
if($("google-form"))$("google-form").onsubmit=async e=>{e.preventDefault();const f=new FormData(e.target);try{const j=await invoke("saveGoogle",Object.fromEntries(f));toast(j.message);await loadAll()}catch(err){toast(err.message,"bad")}};
if($("tiktok-oauth-form"))$("tiktok-oauth-form").onsubmit=async e=>{
  e.preventDefault();
  const form=e.target,button=form.querySelector('button[type="submit"]');
  if(button.disabled)return;
  const payload=Object.fromEntries(new FormData(form));
  payload.store_id=state.store?.id;
  if(!payload.store_id)return toast("Select your store before authorizing TikTok","bad");
  const session=state.session;
  if(!session?.access_token)return toast("Sign in to Profit Tracker first","bad");
  button.disabled=true;
  button.textContent="Starting secure TikTok authorization…";
  try{
    const response=await fetch("https://mujnjfllyklnuydoiotj.supabase.co/functions/v1/tiktok-oauth",{
      method:"POST",
      headers:{"content-type":"application/json","authorization":"Bearer "+session.access_token,"apikey":SUPABASE_KEY},
      body:JSON.stringify(payload)
    });
    const result=await response.json();
    if(!response.ok||!result.authorization_url)throw new Error(result.error||"Could not start TikTok authorization");
    form.elements.namedItem("app_secret").value="";
    window.location.assign(result.authorization_url);
  }catch(err){
    toast(err.message||String(err),"bad");
    button.disabled=false;button.textContent="Authorize TikTok automatically";
  }
};
if($("tiktok-form"))$("tiktok-form").onsubmit=async e=>{e.preventDefault();const f=new FormData(e.target);try{const j=await invoke("saveTikTok",Object.fromEntries(f));toast(j.message);await loadAll()}catch(err){toast(err.message,"bad")}};
$("sync-shopify").onclick=()=>sync("syncShopify",$("sync-shopify"));
if($("save-fees"))$("save-fees").onclick=()=>saveFees("apply");
if($("recalc-fees"))$("recalc-fees").onclick=()=>saveFees("apply");
if($("fee-off"))$("fee-off").onclick=()=>saveFees("off");
if($("sync-google"))$("sync-google").onclick=()=>sync("syncGoogle",$("sync-google"));
if($("sync-tiktok"))$("sync-tiktok").onclick=()=>sync("syncTikTok",$("sync-tiktok"));
$("install-tracker").onclick=async()=>{
  const shopify=state.integrations.find(x=>x.provider==="shopify");
  const scopes=String(shopify?.metadata?.scope||"").split(",");
  if(!scopes.includes("write_themes")&&!scopes.includes("write_script_tags")){
    return toast("Add write_themes to your Shopify app version, release it, then click Re-check permissions first.","bad");
  }
  const btn=$("install-tracker"),old=btn.innerHTML;btn.disabled=true;btn.innerHTML='<i class="fa-solid fa-spinner fa-spin"></i> Installing…';
  try{const r=await invoke("installTracker");toast(r.message||"Tracker installed");await loadAll()}
  catch(err){toast(err.message,"bad")}
  finally{btn.disabled=false;btn.innerHTML=old}
};
async function sync(action,btn){const old=btn.textContent;btn.disabled=true;btn.textContent="Syncing…";try{const j=await invoke(action);toast(j.message);await loadAll()}catch(err){toast(err.message,"bad")}finally{btn.disabled=false;btn.textContent=old}}

$("expense-form").onsubmit=async e=>{e.preventDefault();const f=Object.fromEntries(new FormData(e.target));try{await invoke("addExpense",f);toast("Expense added");e.target.reset();await loadData();render()}catch(err){toast(err.message,"bad")}};
$("cost-form").onsubmit=async e=>{e.preventDefault();const f=Object.fromEntries(new FormData(e.target));try{await invoke("saveCostRule",f);toast("Cost rule saved");e.target.reset()}catch(err){toast(err.message,"bad")}};

$("import-btn").onclick=async()=>{
  const file=$("import-file").files[0],provider=$("import-provider").value;if(!file)return toast("Choose a CSV file","bad");
  try{const rows=parseCSV(await file.text());const j=await invoke("importAds",{provider,rows});toast(j.message);await loadData();render()}catch(err){toast(err.message,"bad")}
};
function parseCSV(text){
  const lines=text.replace(/\r/g,"").split("\n").filter(Boolean);if(lines.length<2)return[];
  const split=line=>{const out=[];let v="",q=false;for(let i=0;i<line.length;i++){const ch=line[i];if(ch=='"'){if(q&&line[i+1]=='"'){v+='"';i++}else q=!q}else if(ch==","&&!q){out.push(v.trim());v=""}else v+=ch}out.push(v.trim());return out};
  const h=split(lines[0]).map(x=>x.toLowerCase().replace(/[^a-z0-9]+/g,"_").replace(/^_|_$/g,""));
  return lines.slice(1).map(line=>{const vals=split(line),o={};h.forEach((k,i)=>o[k]=vals[i]??"");return o});
}

sb.auth.onAuthStateChange(async(event,session)=>{state.session=session;if(event==="SIGNED_OUT")showAuth(true)});
let silentRefreshBusy=false,lastNativeAdsSync=0;
async function silentLiveRefresh(){
  if(silentRefreshBusy||!state.session||document.visibilityState!=="visible"||!state.store?.id)return;
  silentRefreshBusy=true;
  try{
    const meta=state.integrations.find(x=>x.provider==="meta");
    const nativeMeta=meta&&meta.metadata?.sync_mode!=="chatgpt_connector";
    if(nativeMeta&&Date.now()-lastNativeAdsSync>15*60*1000){
      try{await invokeMeta("syncMeta");lastNativeAdsSync=Date.now()}catch(e){console.warn("Background Meta sync failed",e)}
    }
    await loadData();render();
  }catch(e){console.warn("Live refresh failed",e)}
  finally{silentRefreshBusy=false}
}
setInterval(silentLiveRefresh,60*1000);
document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible")silentLiveRefresh()});
boot();