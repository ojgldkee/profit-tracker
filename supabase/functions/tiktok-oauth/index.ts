import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import {createClient} from "npm:@supabase/supabase-js@2.118.0";

const APP_URL = "https://ojgldkee.github.io/profit-tracker/";
const headers = {
 "Access-Control-Allow-Origin":"https://ojgldkee.github.io",
 "Access-Control-Allow-Headers":"authorization, apikey, content-type, x-client-info",
 "Access-Control-Allow-Methods":"GET,POST,OPTIONS",
 "Content-Type":"application/json",
 "Cache-Control":"no-store"
};
const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers});
const redirect=(kind:string)=>Response.redirect(APP_URL+(kind==="success"?"?connected=tiktok":"?tiktok_status=failed"),303);
const codePattern=/^[a-zA-Z0-9_\-]{4,200}$/;
const advertiserPattern=/^\d{10,25}$/;

Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers});
 const url=new URL(req.url);
 if(req.method==="GET" && !url.searchParams.has("state") && !url.searchParams.has("auth_code") && !url.searchParams.has("code"))
   return json({ok:true,service:"TikTok Marketing API OAuth callback",status:"ready",authorization:"required"});
 const base=Deno.env.get("SUPABASE_URL")||"";
 const service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"";
 const anon=Deno.env.get("SUPABASE_ANON_KEY")||"";
 if(!base||!service||!anon)return json({error:"OAuth backend not configured"},503);
 const admin=createClient(base,service,{auth:{persistSession:false,autoRefreshToken:false}});
 if(req.method==="POST"){
   const auth=req.headers.get("Authorization")||"";
   const jwt=auth.replace(/^Bearer\s+/i,"");
   if(!jwt)return json({error:"Sign in to Profit Tracker first"},401);
   const userClient=createClient(base,anon,{auth:{persistSession:false}});
   const {data:{user},error}=await userClient.auth.getUser(jwt);
   if(error||!user)return json({error:"Invalid session"},401);
   let body:any={};
   try{body=await req.json()}catch{return json({error:"Invalid request"},400)}
   const storeId=String(body.store_id||"");
   const appId=String(body.app_id||"").trim();
   const appSecret=String(body.app_secret||"").trim();
   const advertiserId=String(body.advertiser_id||"").trim();
   const authUrlRaw=String(body.advertiser_auth_url||"").trim();
   if(!/^[0-9a-f-]{36}$/i.test(storeId)||!/^\d{4,30}$/.test(appId)||
      appSecret.length<8||!advertiserPattern.test(advertiserId))
     return json({error:"Enter a valid App ID, App Secret and Advertiser ID"},400);
   const storeResult=await admin.from("stores").select("id").eq("id",storeId).eq("owner_user_id",user.id).maybeSingle();
   if(storeResult.error||!storeResult.data)return json({error:"Store not found"},403);
   let authorization:URL;
   try{authorization=new URL(authUrlRaw)}catch{return json({error:"Paste the Advertiser authorization URL from TikTok Developer Portal"},400)}
   if(authorization.protocol!=="https:"||!["business-api.tiktok.com","ads.tiktok.com"].includes(authorization.hostname))
     return json({error:"Only TikTok's official Advertiser authorization URL is allowed"},400);
   // State binds authorization to a single authenticated store; the callback consumes it once.
   const state=crypto.randomUUID().replaceAll("-","")+crypto.randomUUID().replaceAll("-","");
   const {error:insertError}=await admin.from("oauth_sessions").insert({
     state,user_id:user.id,store_id:storeId,provider:"tiktok",
     metadata:{app_id:appId,app_secret:appSecret,advertiser_id:advertiserId},
     expires_at:new Date(Date.now()+10*60*1000).toISOString()
   });
   if(insertError)return json({error:"Unable to start authorization"},500);
   authorization.searchParams.set("state",state);
   return json({ok:true,authorization_url:authorization.toString()});
 }
 if(req.method!=="GET")return json({error:"Method not allowed"},405);
 const state=url.searchParams.get("state")||"";
 const authCode=url.searchParams.get("auth_code")||url.searchParams.get("code")||"";
 if(!/^[a-f0-9]{64}$/.test(state)||!authCode||authCode.length>400)return json({error:"Missing or invalid TikTok authorization state"},400);
 const {data:session,error:sessionError}=await admin.from("oauth_sessions").select("*")
   .eq("provider","tiktok").eq("state",state).gt("expires_at",new Date().toISOString()).maybeSingle();
 if(sessionError||!session)return json({error:"Authorization session expired. Restart from Profit Tracker."},403);
 // Delete the one-time state first to prevent code replay or concurrent duplicate exchanges.
 const {error:deleteError}=await admin.from("oauth_sessions").delete().eq("state",state).eq("provider","tiktok");
 if(deleteError)return json({error:"Unable to consume authorization state"},500);
 const meta=session.metadata||{};
 const appId=String(meta.app_id||"");
 const secret=String(meta.app_secret||"");
 const expectedAdvertiser=String(meta.advertiser_id||"");
 if(!appId||!secret||!expectedAdvertiser)return json({error:"Authorization session incomplete"},400);
 let resp:Response;
 try{
  resp=await fetch("https://business-api.tiktok.com/open_api/v2.0/oauth2/access_token/",{
   method:"POST",headers:{"Content-Type":"application/json"},
   body:JSON.stringify({app_id:appId,secret,auth_code:authCode,return_advertiser_ids:true})
  });
 }catch{return json({error:"TikTok token exchange could not connect. Restart authorization."},502)}
 const payload=await resp.json().catch(()=>({}));
 if(!resp.ok||payload.code!==0||!payload.data?.access_token)
   return json({error:"TikTok token exchange was rejected; restart authorization and check approved API permissions",tiktok_message:String(payload.message||"API error").slice(0,220)},400);
 const advertisers=payload.data?.advertiser_ids||payload.data?.advertiser_id_list||[];
 if(Array.isArray(advertisers)&&advertisers.length&&!advertisers.map(String).includes(expectedAdvertiser))
   return json({error:"Authorized TikTok account does not match the expected advertiser ID"},403);
 const {error:saveError}=await admin.from("integration_credentials").upsert({
   store_id:session.store_id,provider:"tiktok",external_account_id:expectedAdvertiser,
   access_token:String(payload.data.access_token),refresh_token:payload.data.refresh_token||null,
   status:"connected",last_error:null,
   metadata:{api_version:"v2.0",auth_mode:"oauth",app_id:appId,authorized_at:new Date().toISOString()},
   updated_at:new Date().toISOString()
 },{onConflict:"store_id,provider,external_account_id"});
 if(saveError)return json({error:"Token verified, but secure storage failed"},500);
 return redirect("success");
});
