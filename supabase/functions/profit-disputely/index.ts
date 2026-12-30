import {createClient} from "npm:@supabase/supabase-js@2.118.0";
const STORE="a2a4e8b2-c341-477c-a6a7-95cdb3cc8ad9";
const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"Content-Type":"application/json","Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization,x-client-info,apikey,content-type","Access-Control-Allow-Methods":"POST,OPTIONS"}});
Deno.serve(async(req)=>{
 if(req.method==="OPTIONS")return json({});
 if(req.method!=="POST")return json({error:"POST only"},405);
 const body=await req.json().catch(()=>({}));const token=(req.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"");
 if(body.store_id!==STORE||!token)return json({error:"Unauthorized"},401);
 const url=Deno.env.get("SUPABASE_URL")||"",service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"",anon=Deno.env.get("SUPABASE_ANON_KEY")||"";
 const admin=createClient(url,service,{auth:{persistSession:false}});
 const automated=req.headers.get("x-pt-automation")==="1";
 if(automated){
  if(!/^[a-f0-9]{64}$/i.test(token))return json({error:"Unauthorized"},401);
  const {data:c}=await admin.from("sync_automation").select("secret_hash,enabled").eq("store_id",STORE).maybeSingle();
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token))),x=>x.toString(16).padStart(2,"0")).join("");
  const expected=String(c?.secret_hash||"");let mismatch=hash.length^expected.length;for(let i=0;i<Math.min(hash.length,expected.length);i++)mismatch|=hash.charCodeAt(i)^expected.charCodeAt(i);
  if(!c?.enabled||mismatch)return json({error:"Unauthorized"},401);
 }else{
  const userClient=createClient(url,anon,{global:{headers:{Authorization:"Bearer "+token}},auth:{persistSession:false}});
  const {data:{user}}=await userClient.auth.getUser(token);
  const {data:store}=await admin.from("stores").select("owner_user_id").eq("id",STORE).maybeSingle();
  if(!user||user.id!==store?.owner_user_id)return json({error:"Unauthorized"},401);
 }
 const key=Deno.env.get("DISPUTELY_API_KEY");
 if(body.action!=="sync")return json({error:"Unsupported action"},400);

 const recordError=async(message:string)=>{
  await admin.from("disputely_sync_state").upsert({store_id:STORE,last_attempt_at:new Date().toISOString(),last_error:message},{onConflict:"store_id"});
  return json({error:message},502);
 };
 if(!key)return await recordError("DISPUTELY_API_KEY not configured");
 const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
 const hash=async(x:unknown)=>typeof x==="string"&&x.trim()?Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(x.trim()))),v=>v.toString(16).padStart(2,"0")).join(""):null;
 const str=(x:unknown)=>typeof x==="string"&&x.trim()?x.trim():null;
 const money=(x:unknown)=>typeof x==="number"&&Number.isFinite(x)&&x>=0&&x<1e12?Math.round(x*100)/100:null;
 const iso=(x:unknown)=>typeof x==="string"&&Number.isFinite(Date.parse(x))?new Date(x).toISOString():null;
 const day=(x:string|null)=>x?new Intl.DateTimeFormat("en-CA",{timeZone:"America/Los_Angeles",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(x)):null;
 try{
  const rows=new Map<string,unknown>();const cursors=new Set<string>();let cursor:string|null=null;
  do{
   const endpoint=new URL("https://api.disputely.com/v1/alerts");
   if(cursor)endpoint.searchParams.set("cursor",cursor);
   let result:Response|undefined;
   for(let attempt=0;attempt<3;attempt++){
    try{result=await fetch(endpoint,{method:"GET",headers:{Authorization:"Bearer "+key,Accept:"application/json"},signal:AbortSignal.timeout(15000),redirect:"error"});}
    catch{result=undefined;}
    if(result?.ok)break;
    if(result&&result.status!==429&&result.status<500)break;
    if(attempt<2){const retry=Number(result?.headers.get("retry-after")||"0");await sleep(Math.min(10000,Math.max(500*2**attempt,Number.isFinite(retry)?retry*1000:0)));}
   }
   if(!result?.ok)return await recordError(result?"Disputely HTTP "+result.status:"Disputely connection timed out");
   const p=await result.json();
   if(!Array.isArray(p.data)||typeof p.has_more!=="boolean")return await recordError("Unexpected Disputely response");
   for(const a of p.data){
    const id=str(a.id),status=str(a.status),network=str(a.type);
    if(!id||!status||!network)return await recordError("Alert missing stable ID, status or network");
    const ref=iso(a.referenceTransactionDate),ts=iso(a.timestamp);
    rows.set(id,{external_alert_id:id,network:network.toUpperCase(),provider_status:status.toUpperCase(),alert_date:day(ts),
      alert_amount:money(a.disputeAmount),alert_currency:str(a.disputeCurrency)?.toUpperCase()||null,
      reference_transaction_at:ref,reference_transaction_amount:money(a.referenceTransactionAmount),
      reference_transaction_currency:str(a.referenceTransactionCurrency)?.toUpperCase()||null,
      arn_hash:await hash(a.acquirerReferenceNumber),transaction_hash:await hash(a.transactionId),
      api_refunded_amount:money(a.refundedAmount),
      merchant_matches:/^PRESELA(?:\.COM)?$/i.test(str(a.paymentDescriptor)||""),
      reference_precise:!!ref&&!ref.includes("T00:00:00.000Z")});
   }
   cursor=p.has_more?str(p.next_cursor):null;
   if(p.has_more&&(!cursor||cursors.has(cursor)))return await recordError("Disputely pagination did not advance");
   if(cursor)cursors.add(cursor);
  }while(cursor);
  const {data,error}=await admin.rpc("import_disputely_alerts",{p_store:STORE,p_alerts:[...rows.values()]});
  if(error)return await recordError("Could not reconcile alerts: database rejected import");
  return json({ok:true,...data});
 }catch{return await recordError("Disputely synchronization failed; retry scheduled")}
});