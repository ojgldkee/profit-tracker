import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.118.0";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json"
};

const json = (data:any, status=200) => new Response(JSON.stringify(data), {status, headers:cors});
const num = (v:any) => Number(v || 0);
const moneyBag = (x:any) => num(x?.shopMoney?.amount);

async function refreshShopifyToken(cred:any, shop:string, force=false){
  const meta=cred?.metadata||{};
  const clientSecret=cred?.refresh_token||meta.client_secret||"";
  if(meta.client_id && clientSecret){
    const exp=Number(meta.access_token_expires_at||0);
    if(!force && cred.access_token && exp>Date.now()+5*60*1000) return {token:cred.access_token,expiresAt:exp,scope:meta.scope||""};
    const rr=await fetch(`https://${shop}/admin/oauth/access_token`,{
      method:"POST",
      headers:{"content-type":"application/x-www-form-urlencoded"},
      body:new URLSearchParams({grant_type:"client_credentials",client_id:String(meta.client_id),client_secret:String(clientSecret)})
    });
    const payload=await rr.json();
    if(!rr.ok||!payload.access_token) throw new Error(payload.error_description||payload.error||"Shopify credential exchange failed");
    return {token:payload.access_token,expiresAt:Date.now()+Number(payload.expires_in||86399)*1000,scope:payload.scope||meta.scope||""};
  }
  if(cred?.access_token) return {token:cred.access_token,expiresAt:0,scope:meta.scope||""};
  throw new Error("Shopify is not connected");
}

async function upsertAdRows(admin:any, store:any, rows:any[]){
  for(let i=0;i<rows.length;i+=500){
    const up=await admin.from("ad_daily").upsert(rows.slice(i,i+500),{onConflict:"store_id,provider,account_id,day,ad_id"});
    if(up.error) throw up.error;
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", {headers:cors});
  if (req.method !== "POST") return json({error:"POST required"},405);

  const auth = req.headers.get("Authorization") || "";
  const token = auth.replace(/^Bearer\s+/i, "");
  if (!token) return json({error:"Not authenticated"},401);

  const url = Deno.env.get("SUPABASE_URL") || "";
  const anon = Deno.env.get("SUPABASE_ANON_KEY") || "";
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";

  const admin = createClient(url, service, {auth:{persistSession:false}});
  let body:any = {};
  try { body = await req.json(); } catch {}
  const action = String(body.action || "");

  let stores:any[] = [];
  let store:any = null;
  if (req.headers.get("x-pt-automation") === "1") {
    // The scheduler never gets a user's JWT and can ONLY invoke the three read-only sync jobs.
    if (!["syncShopify","syncMeta","syncTikTok"].includes(action) ||
        !/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(String(body.store_id||"")) ||
        !/^[0-9a-f]{64}$/i.test(token)) return json({error:"Unauthorized scheduler request"},401);
    const {data:config,error:configError}=await admin.from("sync_automation")
      .select("secret_hash,enabled").eq("store_id",body.store_id).maybeSingle();
    if(configError || !config?.enabled) return json({error:"Scheduler disabled"},403);
    const raw=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token));
    const computed=Array.from(new Uint8Array(raw),b=>b.toString(16).padStart(2,"0")).join("");
    const expected=String(config.secret_hash||"");
    let mismatch=computed.length ^ expected.length;
    for(let k=0;k<Math.min(computed.length,expected.length);k++) mismatch|=computed.charCodeAt(k)^expected.charCodeAt(k);
    if(mismatch!==0) return json({error:"Unauthorized scheduler request"},401);
    const found=await admin.from("stores").select("*").eq("id",body.store_id).maybeSingle();
    if(found.error || !found.data) return json({error:"Store not found"},404);
    store=found.data;
    stores=[store];
    await admin.from("sync_automation").update({last_attempt_at:new Date().toISOString()}).eq("store_id",store.id);
  } else {
    const userClient = createClient(url, anon, {global:{headers:{Authorization:auth}},auth:{persistSession:false}});
    const {data:{user},error:userError} = await userClient.auth.getUser(token);
    if (userError || !user) return json({error:"Invalid session"},401);
    const {data:ownedStores,error:storesError}=await admin.from("stores").select("*").eq("owner_user_id",user.id).order("created_at");
    if(storesError) return json({error:storesError.message},500);
    stores=ownedStores||[];
    store=(body.store_id ? stores.find((s:any)=>s.id===String(body.store_id)) : null) || stores[0] || null;
    if (!store && action!=="saveShopify") {
      const created = await admin.from("stores").insert({owner_user_id:user.id,name:body.store_name || "My Store"}).select("*").single();
      if (created.error) return json({error:created.error.message},500);
      store = created.data; stores=[store];
    }
  }

  if (action === "getStatus") {
    if(!store) return json({store:null,stores:[],integrations:[],runs:[]});
    const {data:integrations} = await admin.from("integration_credentials")
      .select("provider,external_account_id,status,last_sync_at,last_error,metadata,access_token,refresh_token")
      .eq("store_id",store.id);
    const safeIntegrations=(integrations||[]).map((x:any)=>({
      provider:x.provider,external_account_id:x.external_account_id,
      // A database record is not an active API connection without credentials.
      status:(x.access_token || (x.provider==="shopify" && x.refresh_token && x.metadata?.client_id))
        ? x.status : "needs_credentials",
      last_sync_at:x.last_sync_at,last_error:x.last_error,
      metadata:{
        api_version:x.metadata?.api_version||null,
        auth_mode:x.metadata?.auth_mode||null,
        client_id:x.metadata?.client_id||null,
        scope:x.metadata?.scope||"",
        tracker_installed:Boolean(x.metadata?.tracker_installed),
        tracker_method:x.metadata?.tracker_method||null,
        permissions_ok:x.metadata?.permissions_ok??null,
        missing_scopes:x.metadata?.missing_scopes||[],
        missing_optional_scopes:x.metadata?.missing_optional_scopes||[],
        sync_mode:x.metadata?.sync_mode||null,
        cadence:x.metadata?.cadence||null,
        automatic:Boolean(x.metadata?.automatic),
        account_name:x.metadata?.account_name||null
      }
    }));
    const {data:runs} = await admin.from("sync_runs").select("*").eq("store_id",store.id).order("started_at",{ascending:false}).limit(10);
    return json({store,stores,integrations:safeIntegrations,runs:runs||[]});
  }

  // Enumerate ad accounts using the already securely stored token. Never return tokens to the browser.
  async function accessibleMetaAccounts(cred:any){
    const version=String(cred.metadata?.api_version||"v23.0");
    let next=`https://graph.facebook.com/${version}/me/adaccounts?fields=id,account_id,name,currency,account_status&limit=100`;
    const result:any[]=[];
    for(let page=0;page<5&&next;page++){
      const response=await fetch(next,{headers:{"Authorization":"Bearer "+cred.access_token}});
      const payload=await response.json();
      if(!response.ok||payload.error)throw new Error(String(payload.error?.message||"Could not read Meta ad accounts"));
      result.push(...(payload.data||[]).map((x:any)=>({
        id:String(x.id||"act_"+x.account_id),name:String(x.name||"Ad account"),currency:String(x.currency||"USD"),
        account_status:x.account_status
      })));
      const candidate=String(payload.paging?.next||"");
      if(candidate && !candidate.startsWith("https://graph.facebook.com/"))throw new Error("Unexpected Meta pagination host");
      next=candidate;
    }
    return result;
  }
  if(action==="listMetaAccounts" || action==="selectMetaAccount"){
    const {data:credential,error:ce}=await admin.from("integration_credentials").select("*").eq("store_id",store.id)
      .eq("provider","meta").eq("status","connected").order("updated_at",{ascending:false}).limit(1).maybeSingle();
    if(ce||!credential?.access_token)return json({error:"Connect Meta first to discover your ad accounts"},400);
    let accounts:any[];
    try{accounts=await accessibleMetaAccounts(credential)}catch(e:any){return json({error:String(e?.message||e)},502)}
    if(action==="listMetaAccounts"){
      return json({ok:true,accounts,current_account_id:credential.external_account_id||null});
    }
    const selectedId=String(body.account_id||"");
    const selected=accounts.find(x=>x.id===selectedId);
    if(!selected)return json({error:"Choose an accessible Meta ad account from the list"},400);
    const update=await admin.from("integration_credentials").update({
      external_account_id:selectedId,status:"connected",last_error:null,
      metadata:{...(credential.metadata||{}),account_name:selected.name},
      updated_at:new Date().toISOString()
    }).eq("id",credential.id);
    if(update.error)return json({error:update.error.message},500);
    return json({ok:true,message:"Selected "+selected.name+" for future automatic Meta syncs.",account:selected});
  }
  if (action === "saveShopify") {
    const shop = String(body.shop_domain || "").toLowerCase().trim().replace(/^https?:\/\//,"").replace(/\/$/,"");
    if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(shop)) return json({error:"Enter your permanent *.myshopify.com store domain"},400);

    if(body.new_store){
      const existing=stores.find((s:any)=>String(s.shop_domain||"").toLowerCase()===shop);
      if(existing){ store=existing; }
      else{
        const created=await admin.from("stores").insert({owner_user_id:user.id,name:String(body.store_name||shop.split(".")[0]),shop_domain:shop}).select("*").single();
        if(created.error)return json({error:created.error.message},500);
        store=created.data; stores.push(store);
      }
    }
    if(!store) return json({error:"Could not create store workspace"},500);

    const clientId=String(body.client_id||"").trim();
    const clientSecret=String(body.client_secret||"").trim();
    const legacyToken=String(body.access_token||"").trim();

    // Allow changing the store name/domain without forcing credentials again when already connected.
    const {data:existingCred}=await admin.from("integration_credentials").select("*")
      .eq("store_id",store.id).eq("provider","shopify").order("updated_at",{ascending:false}).limit(1).maybeSingle();

    if(!(clientId&&clientSecret) && !legacyToken && !existingCred){
      return json({error:"Enter the Shopify Client ID + Client secret from Dev Dashboard. Legacy apps can use an Admin API token."},400);
    }

    let accessToken=legacyToken||existingCred?.access_token||"", expiresAt=0, scope=existingCred?.metadata?.scope||"";
    let authMode=existingCred?.metadata?.auth_mode||"legacy_token";
    let finalClientId=clientId||existingCred?.metadata?.client_id||"";
    let finalClientSecret=clientSecret||existingCred?.refresh_token||"";

    if(finalClientId&&finalClientSecret){
      let rr:Response;
      try{
        rr=await fetch(`https://${shop}/admin/oauth/access_token`,{
          method:"POST",headers:{"content-type":"application/x-www-form-urlencoded","accept":"application/json"},
          redirect:"manual",
          body:new URLSearchParams({grant_type:"client_credentials",client_id:finalClientId,client_secret:finalClientSecret})
        });
      }catch(e:any){
        return json({error:"Cannot reach Shopify's token service for "+shop+". Check that this is the permanent .myshopify.com domain of the store where the app is installed."},502);
      }
      if(rr.status>=300&&rr.status<400){
        return json({error:"Shopify redirected the token request (HTTP "+rr.status+"). Check the permanent .myshopify.com store domain, that the app is installed on this store, and that the app belongs to the same Shopify organization."},400);
      }
      const contentType=rr.headers.get("content-type")||"";
      const raw=await rr.text();
      let payload:any={};
      try{payload=JSON.parse(raw)}catch{
        return json({error:"Shopify returned a webpage instead of an API token (HTTP "+rr.status+", "+(contentType||"unknown content type")+"). Verify the permanent .myshopify.com domain in Shopify Admin → Settings → Domains, and install the released developer app on that same store. No credentials were saved."},400);
      }
      if(!rr.ok||!payload.access_token) return json({error:String(payload.error_description||payload.error||payload.message||"Shopify connection failed. Check the Client ID, Client secret, app installation, and scopes.").slice(0,400)},400);
      accessToken=payload.access_token; expiresAt=Date.now()+Number(payload.expires_in||86399)*1000; scope=String(payload.scope||scope||""); authMode="client_credentials";
    }

    const version=String(body.api_version||existingCred?.metadata?.api_version||"2026-10");
    const probeQuery=`query PTConnectionProbe{
      shop{name myshopifyDomain currencyCode plan{displayName}}
      currentAppInstallation{accessScopes{handle}}
    }`;
    const probeResponse=await fetch(`https://${shop}/admin/api/${version}/graphql.json`,{
      method:"POST",headers:{"content-type":"application/json","x-shopify-access-token":accessToken},body:JSON.stringify({query:probeQuery})
    });
    let probe:any={};
    try{probe=await probeResponse.json()}catch{
      return json({error:"Shopify Admin GraphQL returned an unexpected webpage (HTTP "+probeResponse.status+"). Check that the app is installed, its Admin API scopes are released, and the shop domain is correct."},400);
    }
    if(!probeResponse.ok||probe.errors?.some((e:any)=>!String(e.message||"").includes("currentAppInstallation"))){
      return json({error:probe.errors?.[0]?.message||"Shopify token could not access the Admin API."},400);
    }

    const handles=(probe.data?.currentAppInstallation?.accessScopes||[]).map((x:any)=>String(x.handle));
    const required=["read_orders","read_products"];
    const optional=["read_customers","read_all_orders","write_themes"];
    const missing=required.filter(x=>!handles.includes(x));
    const missingOptional=optional.filter(x=>!handles.includes(x));
    const plan=String(probe.data?.shop?.plan?.displayName||"").trim();
    const planKey=plan.toLowerCase();
    const rates=planKey.includes("plus")?{card:.0225,flat:.30,third:.002}:
      planKey.includes("advanced")?{card:.025,flat:.30,third:.006}:
      (planKey.includes("grow")||planKey.includes("shopify"))?{card:.027,flat:.30,third:.01}:
      {card:.029,flat:.30,third:.02};

    await admin.from("stores").update({
      shop_domain:shop,name:probe.data?.shop?.name||body.store_name||store.name,currency:probe.data?.shop?.currencyCode||store.currency||"USD",
      shopify_plan:plan||store.shopify_plan||null,estimated_card_rate:rates.card,estimated_card_flat_fee:rates.flat,third_party_transaction_rate:rates.third,
      updated_at:new Date().toISOString()
    }).eq("id",store.id);

    const metadata:any={
      api_version:version,auth_mode:authMode,scope:handles.join(",")||scope,client_id:finalClientId||null,
      access_token_expires_at:expiresAt,permissions_ok:missing.length===0,missing_scopes:missing,missing_optional_scopes:missingOptional
    };
    const up=await admin.from("integration_credentials").upsert({
      store_id:store.id,provider:"shopify",external_account_id:shop,access_token:accessToken,refresh_token:authMode==="client_credentials"?finalClientSecret:null,
      status:"connected",last_error:missing.length?("Missing Shopify scopes: "+missing.join(", ")):null,
      metadata,updated_at:new Date().toISOString()
    },{onConflict:"store_id,provider,external_account_id"});
    if(up.error)return json({error:up.error.message},500);

    return json({
      ok:true,store_id:store.id,permissions_ok:missing.length===0,missing_scopes:missing,plan,
      message:missing.length?"Shopify is connected, but Sync still needs: "+missing.join(", ")+". Add those scopes in Dev Dashboard and release a new app version.":
        (missingOptional.length?"Shopify Sync is ready. Optional features still need: "+missingOptional.join(", "):"Shopify connected and all Profit Tracker permissions are verified.")
    });
  }

  if (action === "repairShopify") {
    const {data:cred}=await admin.from("integration_credentials").select("*")
      .eq("store_id",store.id).eq("provider","shopify").order("updated_at",{ascending:false}).limit(1).maybeSingle();
    if(!cred) return json({error:"Shopify is not connected."},400);

    const shop=cred.external_account_id||store.shop_domain;
    const version=cred.metadata?.api_version||"2026-10";
    let fresh;
    try{ fresh=await refreshShopifyToken(cred,shop,true); }
    catch(e:any){ return json({error:String(e?.message||e)},400); }

    const probeQuery=`query PTRepairProbe{
      shop{name myshopifyDomain currencyCode plan{displayName}}
      currentAppInstallation{accessScopes{handle}}
    }`;
    const pr=await fetch(`https://${shop}/admin/api/${version}/graphql.json`,{
      method:"POST",headers:{"content-type":"application/json","x-shopify-access-token":fresh.token},
      body:JSON.stringify({query:probeQuery})
    });
    const pp=await pr.json();
    if(!pr.ok||pp.errors?.length) return json({error:pp.errors?.[0]?.message||"Shopify permission check failed."},400);

    const handles=(pp.data?.currentAppInstallation?.accessScopes||[]).map((x:any)=>String(x.handle));
    const required=["read_orders","read_products"];
    const optional=["read_customers","read_all_orders","write_themes"];
    const missing=required.filter((x:string)=>!handles.includes(x));
    const missingOptional=optional.filter((x:string)=>!handles.includes(x));
    const plan=String(pp.data?.shop?.plan?.displayName||store.shopify_plan||"Basic");
    const planKey=plan.toLowerCase();
    const rates=planKey.includes("plus")?{card:.0225,flat:.30,third:.002}:
      planKey.includes("advanced")?{card:.025,flat:.30,third:.006}:
      (planKey.includes("grow")||planKey==="shopify")?{card:.027,flat:.30,third:.01}:{card:.029,flat:.30,third:.02};

    await admin.from("stores").update({
      name:pp.data?.shop?.name||store.name,currency:pp.data?.shop?.currencyCode||store.currency||"USD",
      shopify_plan:plan,estimated_card_rate:rates.card,estimated_card_flat_fee:rates.flat,
      third_party_transaction_rate:rates.third,updated_at:new Date().toISOString()
    }).eq("id",store.id);

    const lastError=missing.length?("Missing required Shopify scopes: "+missing.join(", ")):null;
    await admin.from("integration_credentials").update({
      access_token:fresh.token,last_error:lastError,last_sync_at:cred.last_sync_at,
      metadata:{...(cred.metadata||{}),scope:handles.join(","),access_token_expires_at:fresh.expiresAt,
        permissions_ok:missing.length===0,missing_scopes:missing,missing_optional_scopes:missingOptional},
      updated_at:new Date().toISOString()
    }).eq("id",cred.id);

    return json({
      ok:true,permissions_ok:missing.length===0,scopes:handles,missing_scopes:missing,
      missing_optional_scopes:missingOptional,plan,
      message:missing.length
        ?"Still missing required Shopify permissions: "+missing.join(", ")+". Release a new app version with those scopes, then click Repair connection again."
        :(missingOptional.length
          ?"Shopify Sync is fixed. Optional features still need: "+missingOptional.join(", ")+"."
          :"Shopify connection repaired and all permissions verified.")
    });
  }

  if (action === "installTracker") {
    const {data:cred} = await admin.from("integration_credentials").select("*")
      .eq("store_id",store.id).eq("provider","shopify").eq("status","connected")
      .order("updated_at",{ascending:false}).limit(1).maybeSingle();
    if (!cred) return json({error:"Connect Shopify first."},400);

    const shop=cred.external_account_id||store.shop_domain;
    const version=cred.metadata?.api_version||"2026-10";
    let fresh;
    try{fresh=await refreshShopifyToken(cred,shop,true);}catch(e:any){return json({error:String(e?.message||e)},400)}
    if(fresh.token!==cred.access_token || fresh.expiresAt){
      await admin.from("integration_credentials").update({
        access_token:fresh.token,
        metadata:{...(cred.metadata||{}),access_token_expires_at:fresh.expiresAt,scope:fresh.scope||cred.metadata?.scope||""},
        updated_at:new Date().toISOString()
      }).eq("id",cred.id);
    }
    const permProbe=`query PTTrackerPermissions{currentAppInstallation{accessScopes{handle}}}`;
    const ppr=await fetch(`https://${shop}/admin/api/${version}/graphql.json`,{
      method:"POST",headers:{"content-type":"application/json","x-shopify-access-token":fresh.token},body:JSON.stringify({query:permProbe})
    });
    const ppp=await ppr.json();
    const trackerScopes=(ppp.data?.currentAppInstallation?.accessScopes||[]).map((x:any)=>String(x.handle));
    if(!trackerScopes.includes("write_themes")&&!trackerScopes.includes("write_script_tags")){
      const msg="Tracking installation needs write_themes. Add write_themes to the Shopify app version, release it, then click Repair connection.";
      await admin.from("integration_credentials").update({
        last_error:null,metadata:{...(cred.metadata||{}),scope:trackerScopes.join(","),tracker_installed:false,
          missing_optional_scopes:Array.from(new Set([...(cred.metadata?.missing_optional_scopes||[]),"write_themes"]))}
      }).eq("id",cred.id);
      return json({error:msg,required_scope:"write_themes"},409);
    }

    const src="https://ojgldkee.github.io/profit-tracker/tracker.js?key="+store.tracking_key+"&v=2";
    const scriptMutation=`mutation InstallProfitTracker($input: ScriptTagInput!){
      scriptTagCreate(input:$input){scriptTag{id src displayScope} userErrors{field message}}
    }`;
    const sr=await fetch(`https://${shop}/admin/api/${version}/graphql.json`,{
      method:"POST",headers:{"content-type":"application/json","x-shopify-access-token":fresh.token},
      body:JSON.stringify({query:scriptMutation,variables:{input:{src,displayScope:"ONLINE_STORE",cache:false}}})
    });
    const sp=await sr.json();
    const sErr=sp.errors?.[0]?.message||sp.data?.scriptTagCreate?.userErrors?.[0]?.message;
    if(!sErr && sp.data?.scriptTagCreate?.scriptTag){
      const tag=sp.data.scriptTagCreate.scriptTag;
      await admin.from("integration_credentials").update({
        last_error:null,metadata:{...(cred.metadata||{}),tracker_installed:true,tracker_method:"script_tag",tracker_script_tag_id:tag.id,tracker_src:src,tracker_installed_at:new Date().toISOString()}
      }).eq("id",cred.id);
      return json({ok:true,message:"First-party tracker installed automatically.",method:"script_tag"});
    }

    // Newer Shopify apps often don't have script-tag scope. Fall back to the main theme if write_themes is granted.
    const themeQuery=`query PTMainTheme{
      themes(first:1,roles:[MAIN]){
        nodes{id name files(first:5,filenames:["layout/theme.liquid"]){nodes{filename body{__typename ... on OnlineStoreThemeFileBodyText{content}}}}}
      }
    }`;
    const tr=await fetch(`https://${shop}/admin/api/${version}/graphql.json`,{
      method:"POST",headers:{"content-type":"application/json","x-shopify-access-token":fresh.token},
      body:JSON.stringify({query:themeQuery})
    });
    const tp=await tr.json();
    const theme=tp.data?.themes?.nodes?.[0], file=theme?.files?.nodes?.[0];
    if(theme?.id && file?.body?.content){
      const marker="profit-tracker-first-party";
      let themeContent=String(file.body.content);
      if(!themeContent.includes(marker)){
        themeContent=themeContent.replace("</head>",`\n    <!-- ${marker} -->\n    <script src="${src}" defer></script>\n  </head>`);
        const upsertMutation=`mutation PTTrackerTheme($themeId:ID!,$files:[OnlineStoreThemeFilesUpsertFileInput!]!){
          themeFilesUpsert(themeId:$themeId,files:$files){upsertedThemeFiles{filename} userErrors{field message}}
        }`;
        const ur=await fetch(`https://${shop}/admin/api/${version}/graphql.json`,{
          method:"POST",headers:{"content-type":"application/json","x-shopify-access-token":fresh.token},
          body:JSON.stringify({query:upsertMutation,variables:{themeId:theme.id,files:[{filename:"layout/theme.liquid",body:{type:"TEXT",value:themeContent}}]}})
        });
        const up=await ur.json();
        const uErr=up.errors?.[0]?.message||up.data?.themeFilesUpsert?.userErrors?.[0]?.message;
        if(!uErr){
          await admin.from("integration_credentials").update({
            last_error:null,metadata:{...(cred.metadata||{}),tracker_installed:true,tracker_method:"theme_file",tracker_theme_id:theme.id,tracker_src:src,tracker_installed_at:new Date().toISOString()}
          }).eq("id",cred.id);
          return json({ok:true,message:"First-party tracker installed automatically.",method:"theme_file"});
        }
      }else{
        await admin.from("integration_credentials").update({
          last_error:null,metadata:{...(cred.metadata||{}),tracker_installed:true,tracker_method:"theme_file",tracker_theme_id:theme.id,tracker_src:src}
        }).eq("id",cred.id);
        return json({ok:true,message:"First-party tracker is already installed.",method:"theme_file"});
      }
    }

    const msg="Automatic install needs Shopify Online Store write permission (write_themes) or legacy write_script_tags. Add write_themes in the app version, release it, then reconnect.";
    await admin.from("integration_credentials").update({last_error:msg,metadata:{...(cred.metadata||{}),tracker_installed:false,tracker_error:msg}}).eq("id",cred.id);
    return json({error:msg,required_scope:"write_themes"},403);
  }

  if (action === "saveMeta") {
    const access = String(body.access_token || "").trim();
    let account = String(body.account_id || "").trim();
    if (!access) return json({error:"Meta access token is required"},400);
    if (account && !account.startsWith("act_")) account = "act_"+account;
    const up = await admin.from("integration_credentials").upsert({
      store_id:store.id,provider:"meta",external_account_id:account||"auto",access_token:access,status:"connected",last_error:null,
      metadata:{api_version:String(body.api_version||"v23.0")},updated_at:new Date().toISOString()
    },{onConflict:"store_id,provider,external_account_id"});
    if (up.error) return json({error:up.error.message},500);
    return json({ok:true,message:"Meta saved. Run sync to import ad spend."});
  }

  if (action === "saveGoogle") {
    const access=String(body.access_token||"").trim();
    const developerToken=String(body.developer_token||"").trim();
    const customerId=String(body.customer_id||"").replace(/\D/g,"");
    const loginCustomerId=String(body.login_customer_id||"").replace(/\D/g,"");
    if(!access||!developerToken||!customerId) return json({error:"Google Ads needs an OAuth access token, developer token, and customer ID."},400);
    const up=await admin.from("integration_credentials").upsert({
      store_id:store.id,provider:"google",external_account_id:customerId,access_token:access,status:"connected",last_error:null,
      metadata:{developer_token:developerToken,login_customer_id:loginCustomerId,api_version:"v26"},updated_at:new Date().toISOString()
    },{onConflict:"store_id,provider,external_account_id"});
    if(up.error)return json({error:up.error.message},500);
    return json({ok:true,message:"Google Ads connected. Run sync to import ad-level spend and conversion value."});
  }

  if (action === "saveTikTok") {
    const access=String(body.access_token||"").trim();
    const advertiserId=String(body.advertiser_id||"").trim();
    if(!access||!advertiserId) return json({error:"TikTok Ads needs an access token and advertiser ID."},400);
    const up=await admin.from("integration_credentials").upsert({
      store_id:store.id,provider:"tiktok",external_account_id:advertiserId,access_token:access,status:"connected",last_error:null,
      metadata:{api_version:"v2.0"},updated_at:new Date().toISOString()
    },{onConflict:"store_id,provider,external_account_id"});
    if(up.error)return json({error:up.error.message},500);
    return json({ok:true,message:"TikTok Ads connected. Run sync to import ad-level performance."});
  }

  if (action === "saveCostRule") {
    const allowed = ["fulfillment_per_order","shipping_per_order","payment_percent","variable_per_order","revenue_percent","daily_fixed","monthly_fixed"];
    if (!allowed.includes(body.kind)) return json({error:"Unsupported cost rule"},400);
    if(body.kind==="variable_per_order" && (body.metadata?.role==="alert_fee" || body.metadata?.unit==="alert" || /disputely/i.test(String(body.label||"")))) return json({error:"Dispute alerts must be recorded as actual one-time expenses, not per-order rules."},400);
    const value = num(body.value);
    if (value < 0) return json({error:"Cost cannot be negative"},400);
    const ins = await admin.from("cost_rules").insert({
      store_id:store.id,kind:body.kind,label:String(body.label||body.kind),value,
      priority:num(body.priority)||10,active:true,metadata:body.metadata||{}
    }).select("*").single();
    if (ins.error) return json({error:ins.error.message},500);
    return json({ok:true,rule:ins.data});
  }

  if (action === "addExpense") {
    const amount = num(body.amount);
    if (!body.label || amount < 0) return json({error:"Expense label and non-negative amount required"},400);
    const ins = await admin.from("expenses").insert({
      store_id:store.id,day:body.day||new Date().toISOString().slice(0,10),
      label:String(body.label),category:String(body.category||"other"),amount,variable:Boolean(body.variable),notes:body.notes||null
    }).select("*").single();
    if (ins.error) return json({error:ins.error.message},500);
    return json({ok:true,expense:ins.data});
  }

  if (action === "updateExpense") {
    const label = String(body.label||"").trim(), amount = Number(body.amount), category = String(body.category||"other");
    if (!label || !Number.isFinite(amount) || amount < 0) return json({error:"Name and amount are required"},400);
    const series = String(body.series_id||""), id = String(body.id||""), from = String(body.from||"").slice(0,10);
    if (!series && !id) return json({error:"Missing bill"},400);
    if (series && (!/^[\w-]+$/.test(series) || !/^\d{4}-\d{2}-\d{2}$/.test(from))) return json({error:"Missing bill"},400);
    const mine = () => admin.from("expenses");
    // A new price only changes bills from that day on. Bills already paid keep what was paid.
    const upd = series
      ? await mine().update({label,category}).eq("store_id",store.id).like("notes","series:"+series+"|%").select("id")
      : await mine().update({label,category,amount,...(body.day?{day:String(body.day).slice(0,10)}:{})}).eq("store_id",store.id).eq("id",id).select("id");
    if (upd.error) return json({error:upd.error.message},500);
    if (!upd.data?.length) return json({error:"That bill was not found, so nothing changed."},404);
    if (series) {
      const price = await mine().update({amount}).eq("store_id",store.id).like("notes","series:"+series+"|%").gte("day",from).select("id");
      if (price.error) return json({error:price.error.message},500);
    }
    return json({ok:true,changed:upd.data.length});
  }

  if (action === "deleteExpense") {
    const series = String(body.series_id||""), id = String(body.id||""), after = String(body.after||"").slice(0,10);
    if (!series && !id) return json({error:"Missing bill"},400);
    if (series && !/^[\w-]+$/.test(series)) return json({error:"Missing bill"},400);
    if (after && !/^\d{4}-\d{2}-\d{2}$/.test(after)) return json({error:"Bad date"},400);
    let del:any = admin.from("expenses").delete().eq("store_id",store.id);
    del = series ? del.like("notes","series:"+series+"|%") : del.eq("id",id);
    if (series && after) del = del.gt("day",after);
    const gone = await del.select("id");
    if (gone.error) return json({error:gone.error.message},500);
    if (!gone.data?.length) return json({error:"That bill was not found, so nothing was removed."},404);
    return json({ok:true,removed:gone.data.length});
  }

  if (action === "importAds") {
    const provider = String(body.provider || "manual").toLowerCase().trim();
    const accountId = String(body.account_id || "manual");
    const rows = Array.isArray(body.rows) ? body.rows : [];
    if (!rows.length) return json({error:"No rows supplied"},400);
    const normalized = rows.slice(0,10000).map((r:any)=>({
      store_id:store.id,provider,account_id:accountId,account_name:String(r.account_name||provider),
      day:String(r.day||r.date||"").slice(0,10),campaign_id:String(r.campaign_id||""),campaign_name:String(r.campaign_name||r.campaign||""),
      adset_id:String(r.adset_id||""),adset_name:String(r.adset_name||r.ad_set||""),
      ad_id:String(r.ad_id||r.ad||r.campaign_id||r.campaign_name||"manual"),
      ad_name:String(r.ad_name||r.ad||r.campaign_name||"Manual row"),
      spend:num(r.spend),impressions:Math.trunc(num(r.impressions)),clicks:Math.trunc(num(r.clicks)),
      purchases:num(r.purchases||r.conversions),purchase_value:num(r.purchase_value||r.revenue),
      platform_roas:num(r.platform_roas||r.roas)||(num(r.spend)>0?num(r.purchase_value||r.revenue)/num(r.spend):0),
      currency:String(r.currency||store.currency||"USD"),source:"import",raw:r,updated_at:new Date().toISOString()
    })).filter((r:any)=>/^\d{4}-\d{2}-\d{2}$/.test(r.day));
    if (!normalized.length) return json({error:"Rows need a YYYY-MM-DD date/day column"},400);
    const up = await admin.from("ad_daily").upsert(normalized,{onConflict:"store_id,provider,account_id,day,ad_id"});
    if (up.error) return json({error:up.error.message},500);
    await admin.from("stores").update({last_ads_sync_at:new Date().toISOString(),updated_at:new Date().toISOString()}).eq("id",store.id);
    return json({ok:true,message:"Imported "+normalized.length+" "+provider+" ad rows.",rows:normalized.length});
  }

  if (action === "syncShopify") {
    // Only orders that changed are read. Progress is saved after every page, so a cut-off run
    // continues where it stopped instead of starting over.
    const busy = await admin.from("sync_runs").select("id").eq("store_id",store.id).eq("provider","shopify").eq("status","running")
      .gte("started_at",new Date(Date.now()-4*60000).toISOString()).limit(1);
    if (busy.data?.length) return json({ok:true,message:"Shopify is already updating. It will finish in a minute.",rows:0});
    const startedAt = Date.now();
    const started = await admin.from("sync_runs").insert({store_id:store.id,provider:"shopify"}).select("id").single();
    const runId = started.data?.id;
    const details:any = {};
    try {
      const {data:cred} = await admin.from("integration_credentials").select("*").eq("store_id",store.id).eq("provider","shopify").eq("status","connected").order("updated_at",{ascending:false}).limit(1).maybeSingle();
      if (!cred) throw new Error("Shopify is not connected");
      const shop = cred.external_account_id || store.shop_domain;
      const version = cred.metadata?.api_version || "2026-10";
      const freshShopify=await refreshShopifyToken(cred,shop,cred.metadata?.permissions_ok!==true);
      const shopifyAccessToken=freshShopify.token;
      if(shopifyAccessToken!==cred.access_token || freshShopify.expiresAt){
        await admin.from("integration_credentials").update({
          access_token:shopifyAccessToken,
          metadata:{...(cred.metadata||{}),access_token_expires_at:freshShopify.expiresAt,scope:freshShopify.scope||cred.metadata?.scope||""},
          updated_at:new Date().toISOString()
        }).eq("id",cred.id);
      }
      const scopeProbe=`query PTSyncProbe{
        shop{name myshopifyDomain currencyCode plan{displayName}}
        currentAppInstallation{accessScopes{handle}}
      }`;
      const pr=await fetch(`https://${shop}/admin/api/${version}/graphql.json`,{
        method:"POST",headers:{"content-type":"application/json","x-shopify-access-token":shopifyAccessToken},body:JSON.stringify({query:scopeProbe})
      });
      const pp=await pr.json();
      const handles=(pp.data?.currentAppInstallation?.accessScopes||[]).map((x:any)=>String(x.handle));
      const required=["read_orders","read_products"];
      const optional=["read_customers","read_all_orders","write_themes"];
      const missing=required.filter((x:string)=>!handles.includes(x));
      const missingOptional=optional.filter((x:string)=>!handles.includes(x));
      if(!pr.ok||pp.errors?.length||missing.length){
        const detail=missing.length?("Missing required Shopify scopes: "+missing.join(", ")):(pp.errors?.[0]?.message||"Shopify permission check failed");
        await admin.from("integration_credentials").update({
          last_error:detail,metadata:{...(cred.metadata||{}),scope:handles.join(","),permissions_ok:false,missing_scopes:missing,missing_optional_scopes:missingOptional}
        }).eq("id",cred.id);
        throw new Error(detail+". In Shopify Dev Dashboard, add the scopes to the app version, release it, then reconnect Profit Tracker.");
      }

      const plan=String(pp.data?.shop?.plan?.displayName||store.shopify_plan||"Basic");
      const planKey=plan.toLowerCase();
      const rates=planKey.includes("plus")?{card:.0225,flat:.30,third:.002}:
        planKey.includes("advanced")?{card:.025,flat:.30,third:.006}:
        (planKey.includes("grow")||planKey==="shopify")?{card:.027,flat:.30,third:.01}:{card:.029,flat:.30,third:.02};
      await admin.from("stores").update({
        name:pp.data?.shop?.name||store.name,currency:pp.data?.shop?.currencyCode||store.currency||"USD",shopify_plan:plan,
        estimated_card_rate:rates.card,estimated_card_flat_fee:rates.flat,third_party_transaction_rate:rates.third,updated_at:new Date().toISOString()
      }).eq("id",store.id);
      await admin.from("integration_credentials").update({
        last_error:null,metadata:{...(cred.metadata||{}),scope:handles.join(","),permissions_ok:true,missing_scopes:[],missing_optional_scopes:missingOptional}
      }).eq("id",cred.id);

      const hasCustomers=handles.includes("read_customers");
      const gql = async (text:string, variables:any) => {
        for (let attempt=0;;attempt++) {
          const res = await fetch(`https://${shop}/admin/api/${version}/graphql.json`,{
            method:"POST",headers:{"content-type":"application/json","x-shopify-access-token":shopifyAccessToken},
            body:JSON.stringify({query:text,variables})
          });
          const out:any = await res.json().catch(()=>({}));
          const throttled = res.status===429 || res.status>=500 || (out.errors||[]).some?.((e:any)=>e?.extensions?.code==="THROTTLED");
          if (throttled && attempt<4) { await new Promise(r=>setTimeout(r,1500*(attempt+1))); continue; }
          if (!res.ok || out.errors) throw new Error("Shopify: "+(out.errors?.[0]?.message || "request failed ("+res.status+")"));
          return out.data;
        }
      };
      const customerFields=hasCustomers?"customer{id createdAt numberOfOrders}":"";
      const orderFields = `
            id name createdAt updatedAt currencyCode displayFinancialStatus sourceName registeredSourceUrl test
            cartToken checkoutToken customAttributes{key value}
            ${customerFields}
            customerJourneySummary{
              ready customerOrderIndex daysToConversion
              firstVisit{
                occurredAt landingPage referrerUrl source sourceDescription sourceType
                utmParameters{source medium campaign content term}
              }
              lastVisit{
                occurredAt landingPage referrerUrl source sourceDescription sourceType
                utmParameters{source medium campaign content term}
              }
            }
            currentSubtotalPriceSet{shopMoney{amount currencyCode}}
            currentTotalDiscountsSet{shopMoney{amount currencyCode}}
            netPaymentSet{shopMoney{amount currencyCode}}
            totalRefundedSet{shopMoney{amount currencyCode}}
            currentShippingPriceSet{shopMoney{amount currencyCode}}
            currentTotalTaxSet{shopMoney{amount currencyCode}}
            paymentGatewayNames
            transactions{status kind gateway formattedGateway fees{amount{amount currencyCode} flatFee{amount currencyCode} rate}}
            lineItems(first:100){nodes{
              id name quantity currentQuantity sku
              originalUnitPriceSet{shopMoney{amount currencyCode}}
              totalDiscountSet{shopMoney{amount currencyCode}}
              sellingPlan{name sellingPlanId}
              variant{id title product{id title} inventoryItem{id unitCost{amount currencyCode}}}
            }}
      `;

      const {data:rules} = await admin.from("cost_rules").select("*").eq("store_id",store.id).eq("active",true);
      const fulfillmentRule = (rules||[]).filter((r:any)=>r.kind==="fulfillment_per_order").sort((a:any,b:any)=>b.priority-a.priority)[0];
      const variableRule = (rules||[]).filter((r:any)=>r.kind==="variable_per_order" && r.metadata?.role!=="alert_fee" && r.metadata?.unit!=="alert" && !/disputely/i.test(String(r.label||""))).sort((a:any,b:any)=>b.priority-a.priority)[0];
      let written = 0, unchanged = 0, attributed = 0, subscriptions = 0;
      const must = (result:any, what:string) => { if (result.error) throw new Error(what+": "+result.error.message); return result.data || []; };

      const parseUrl=(value:any)=>{
        try{
          const u=new URL(String(value||""));
          return {
            fbclid:u.searchParams.get("fbclid"),gclid:u.searchParams.get("gclid"),
            ttclid:u.searchParams.get("ttclid"),msclkid:u.searchParams.get("msclkid"),
            utm_source:u.searchParams.get("utm_source"),utm_medium:u.searchParams.get("utm_medium"),
            utm_campaign:u.searchParams.get("utm_campaign"),utm_content:u.searchParams.get("utm_content"),
            utm_term:u.searchParams.get("utm_term")
          };
        }catch{return {fbclid:null,gclid:null,ttclid:null,msclkid:null,utm_source:null,utm_medium:null,utm_campaign:null,utm_content:null,utm_term:null}}
      };
      const providerFrom=(source:any,clicks:any)=>{
        const s=String(source||"").toLowerCase();
        if(clicks.fbclid || s.includes("facebook") || s.includes("instagram") || s==="meta") return "meta";
        if(clicks.gclid || s.includes("google") || s.includes("youtube")) return "google";
        if(clicks.ttclid || s.includes("tiktok")) return "tiktok";
        if(clicks.msclkid || s.includes("bing") || s.includes("microsoft")) return "microsoft";
        if(s.includes("pinterest")) return "pinterest";
        if(s.includes("snap")) return "snapchat";
        return s || null;
      };
      const customMap=(attrs:any[])=>Object.fromEntries((attrs||[]).map((x:any)=>[String(x.key||""),String(x.value||"")]));

      // Save one page of orders with one write per table, not one per product line.
      const saveOrders = async (page:any[], force=false) => {
        if (!page.length) return;
        const known = new Map(must(await admin.from("orders")
          .select("id,shopify_order_id,seen:raw->>updatedAt,order_items(shopify_line_item_id),order_attributions(id)")
          .eq("store_id",store.id).in("shopify_order_id",page.map((o:any)=>o.id)),"Read saved orders").map((r:any)=>[r.shopify_order_id,r]));
        const orders = page.filter((o:any)=>{
          const k:any = known.get(o.id);
          const same = !force && k && k.seen===o.updatedAt && k.order_items?.length && (o.test || k.order_attributions?.length);
          if (same) unchanged++;
          return !same;
        });
        if (!orders.length) return;

        const now = new Date().toISOString();
        const products = new Map<string,any>(), variants = new Map<string,any>();
        for (const o of orders) for (const li of o.lineItems?.nodes||[]) {
          const v = li.variant;
          if (!v?.product?.id) continue;
          products.set(v.product.id,{store_id:store.id,shopify_product_id:v.product.id,title:v.product.title,updated_at:now});
          if (v.id) variants.set(v.id,{product:v.product.id,store_id:store.id,shopify_variant_id:v.id,title:v.title||"",sku:li.sku||null,
            unit_cost:num(v.inventoryItem?.unitCost?.amount),updated_at:now});
        }
        if (products.size) {
          const saved = must(await admin.from("products").upsert([...products.values()],{onConflict:"store_id,shopify_product_id"}).select("id,shopify_product_id"),"Save products");
          const productId = new Map(saved.map((r:any)=>[r.shopify_product_id,r.id]));
          const rows = [...variants.values()].filter((v:any)=>productId.has(v.product)).map(({product,...v}:any)=>({...v,product_id:productId.get(product)}));
          if (rows.length) must(await admin.from("variants").upsert(rows,{onConflict:"store_id,shopify_variant_id"}),"Save variants");
        }

        const orderRows:any[] = [], work:any[] = [];
        for (const o of orders) {
          const items = o.lineItems?.nodes || [];
          const cogs = items.reduce((s:number,li:any)=>s+num(li.currentQuantity||li.quantity)*num(li.variant?.inventoryItem?.unitCost?.amount),0);
          const actualFees = (o.transactions||[]).filter((t:any)=>t.status==="SUCCESS").flatMap((t:any)=>t.fees||[]).reduce((s:number,f:any)=>s+num(f.amount?.amount),0);
          const gross = moneyBag(o.currentSubtotalPriceSet)+moneyBag(o.currentTotalDiscountsSet);
          const discounts = moneyBag(o.currentTotalDiscountsSet), refunds = moneyBag(o.totalRefundedSet);
          const shipping = moneyBag(o.currentShippingPriceSet), taxes = moneyBag(o.currentTotalTaxSet);
          // After a refund, Shopify's own "payments less refunds" is the money kept. It is right for full and partial refunds.
          const net = refunds>0 && o.netPaymentSet
            ? Math.max(0,moneyBag(o.netPaymentSet)-taxes)
            : Math.max(0,moneyBag(o.currentSubtotalPriceSet)+shipping);
          const chargeAmount=Math.max(0,net+taxes);
          const gateways=(o.paymentGatewayNames||[]).map((x:any)=>String(x).toLowerCase());
          const usesShopifyPayments=gateways.some((x:string)=>x.includes("shopify_payments")||x.includes("shopify payments")||x.includes("shop pay"));
          const estimatedFees=usesShopifyPayments?(chargeAmount*rates.card+(chargeAmount>0?rates.flat:0)):(chargeAmount*rates.third);
          const fees=actualFees>0?actualFees:estimatedFees;
          const feeEstimated=actualFees<=0&&fees>0;
          const feeSource=actualFees>0?"shopify_actual":(usesShopifyPayments?("estimated_"+plan+"_card_rate"):("estimated_"+plan+"_third_party_shopify_fee"));
          const fulfillment = num(fulfillmentRule?.value);
          const variable = num(variableRule?.value);
          const preAd = net-cogs-fulfillment-fees-variable;

        const attrs=customMap(o.customAttributes||[]);
        const journey=o.customerJourneySummary||{};
        const first=journey.firstVisit||null,last=journey.lastVisit||first;
        const firstUrl=parseUrl(first?.landingPage||attrs.pt_first_url);
        const lastUrl=parseUrl(last?.landingPage||attrs.pt_first_url);
        const firstUtm=first?.utmParameters||{};
        const lastUtm=last?.utmParameters||firstUtm||{};
        const clicks={
          fbclid:attrs.pt_fbclid||lastUrl.fbclid||firstUrl.fbclid||null,
          gclid:attrs.pt_gclid||lastUrl.gclid||firstUrl.gclid||null,
          ttclid:attrs.pt_ttclid||lastUrl.ttclid||firstUrl.ttclid||null,
          msclkid:lastUrl.msclkid||firstUrl.msclkid||null
        };
        const browserIds={
          fbp:attrs.pt_fbp||null,
          fbc:attrs.pt_fbc||null,
          ttp:attrs.pt_ttp||null
        };
        const utm={
          source:lastUtm.source||attrs.pt_utm_source||lastUrl.utm_source||firstUtm.source||firstUrl.utm_source||null,
          medium:lastUtm.medium||lastUrl.utm_medium||firstUtm.medium||firstUrl.utm_medium||null,
          campaign:lastUtm.campaign||attrs.pt_utm_campaign||lastUrl.utm_campaign||firstUtm.campaign||firstUrl.utm_campaign||null,
          content:lastUtm.content||attrs.pt_utm_content||lastUrl.utm_content||firstUtm.content||firstUrl.utm_content||null,
          term:lastUtm.term||lastUrl.utm_term||firstUtm.term||firstUrl.utm_term||null
        };
        const provider=providerFrom(utm.source||last?.source||first?.source,clicks);
        const customerOrderIndex=num(journey.customerOrderIndex)||null;
        const isNew=customerOrderIndex ? customerOrderIndex===1 : (o.customer?.createdAt ? Math.abs(new Date(o.createdAt).getTime()-new Date(o.customer.createdAt).getTime())<86400000 : null);
        const sellingItems=items.filter((li:any)=>li.sellingPlan?.sellingPlanId);
        const sellingPlan=sellingItems[0]?.sellingPlan||null;
        const isSubscription=Boolean(sellingPlan) || String(o.sourceName||"").includes("subscription");
        const isRebill=String(o.sourceName||"").includes("subscription_contract") || (isSubscription && customerOrderIndex && customerOrderIndex>1);
        const subscriptionKey=isSubscription && o.customer?.id && sellingPlan?.sellingPlanId ? o.customer.id+"|"+sellingPlan.sellingPlanId : (isSubscription && o.customer?.id ? o.customer.id+"|subscription" : null);
        if(isSubscription) subscriptions++;
          orderRows.push({
          store_id:store.id,shopify_order_id:o.id,order_name:o.name,created_at:o.createdAt,currency:o.currencyCode,
          financial_status:o.displayFinancialStatus,source_name:o.sourceName||null,
          landing_site:last?.landingPage||first?.landingPage||attrs.pt_first_url||o.registeredSourceUrl||null,
          referring_site:last?.referrerUrl||first?.referrerUrl||attrs.pt_first_referrer||null,payment_gateways:o.paymentGatewayNames||[],
          customer_id:o.customer?.id||null,customer_created_at:o.customer?.createdAt||null,customer_order_index:customerOrderIndex,
          is_new_customer:isNew,cart_token:o.cartToken||null,checkout_token:o.checkoutToken||null,
          is_subscription:isSubscription,is_rebill:isRebill,subscription_contract_id:subscriptionKey,
          subscription_status:isSubscription?"ACTIVE":null,selling_plan_name:sellingPlan?.name||null,
          gross_sales:gross,discounts,refunds,shipping_revenue:shipping,taxes,net_revenue:net,cogs,
          fulfillment_cost:fulfillment,payment_fees:fees,payment_fee_estimated:feeEstimated,payment_fee_source:feeSource,
          variable_costs:variable,pre_ad_contribution:preAd,is_test:Boolean(o.test),raw:o,updated_at:new Date().toISOString()
          });
          work.push({o,items,net,preAd,attrs,journey,first,last,utm,clicks,browserIds,provider,customerOrderIndex});
        }
        const savedOrders = must(await admin.from("orders").upsert(orderRows,{onConflict:"store_id,shopify_order_id"}).select("id,shopify_order_id"),"Save orders");
        const idOf = new Map<string,string>(savedOrders.map((r:any)=>[r.shopify_order_id,r.id]));
        if (idOf.size!==orders.length) throw new Error("Saved "+idOf.size+" of "+orders.length+" orders");

        const itemRows = work.flatMap(({o,items}:any)=>items.map((li:any)=>({
          order_id:idOf.get(o.id),shopify_line_item_id:li.id,shopify_variant_id:li.variant?.id||null,
          product_title:li.variant?.product?.title||li.name,variant_title:li.variant?.title||null,sku:li.sku||null,
          quantity:num(li.currentQuantity||li.quantity),
          gross_sales:num(li.originalUnitPriceSet?.shopMoney?.amount)*num(li.currentQuantity||li.quantity),
          discounts:num(li.totalDiscountSet?.shopMoney?.amount),cogs:num(li.variant?.inventoryItem?.unitCost?.amount)*num(li.currentQuantity||li.quantity)
        })));
        // Lines that Shopify no longer has on the order.
        const gone = work.flatMap(({o,items}:any)=>{
          const have = new Set(items.map((li:any)=>li.id));
          return ((known.get(o.id) as any)?.order_items||[]).map((x:any)=>x.shopify_line_item_id).filter((id:any)=>id && items.length && !have.has(id));
        });
        if (gone.length) must(await admin.from("order_items").delete().in("order_id",[...idOf.values()]).in("shopify_line_item_id",gone),"Remove old order lines");
        if (itemRows.length) must(await admin.from("order_items").upsert(itemRows,{onConflict:"order_id,shopify_line_item_id"}),"Save order lines");

        // Where each order came from.
        const sessionIds=[...new Set(work.map((w:any)=>w.attrs.pt_session_id).filter(Boolean))], carts=[...new Set(work.map((w:any)=>w.o.cartToken).filter(Boolean))];
        const bySession = new Map<string,any>(), byCart = new Map<string,any>();
        if (sessionIds.length) for (const r of (await admin.from("tracking_sessions").select("*").eq("store_id",store.id).in("session_id",sessionIds)).data||[]) bySession.set(r.session_id,r);
        if (carts.length) for (const r of (await admin.from("tracking_sessions").select("*").eq("store_id",store.id).in("cart_token",carts).order("last_seen_at",{ascending:true})).data||[]) byCart.set(r.cart_token,r);
        const attributionRows:any[] = [];
        for (const {o,net,preAd,attrs,journey,first,last,utm,clicks,browserIds,provider,customerOrderIndex} of work) {
          if (o.test) continue;
          const orderId = idOf.get(o.id);
          const sessionId=attrs.pt_session_id||null;
          const session:any=(sessionId&&bySession.get(sessionId))||(o.cartToken&&byCart.get(o.cartToken))||null;
          const hasStrong=Boolean(session || utm.campaign || utm.content || clicks.fbclid || clicks.gclid || clicks.ttclid || clicks.msclkid);
          const hasMedium=Boolean(provider || last?.referrerUrl || first?.referrerUrl || last?.source || first?.source);
          const deterministicConfidence=session?.session_id ? 0.99 : (utm.content||clicks.fbclid||clicks.gclid||clicks.ttclid ? 0.95 : (utm.campaign ? 0.9 : 0));
          if(hasStrong){
            const det={
              order_id:orderId,provider:provider||providerFrom(session?.last_utm_source||session?.first_utm_source,session||{}),
              campaign_id:utm.campaign||session?.last_utm_campaign||session?.first_utm_campaign||null,
              adset_id:utm.term||session?.last_utm_term||session?.first_utm_term||null,
              ad_id:utm.content||session?.last_utm_content||session?.first_utm_content||null,
              model:"deterministic",confidence:deterministicConfidence,
              utm_source:utm.source||session?.last_utm_source||session?.first_utm_source||null,
              utm_medium:utm.medium||session?.last_utm_medium||session?.first_utm_medium||null,
              utm_campaign:utm.campaign||session?.last_utm_campaign||session?.first_utm_campaign||null,
              utm_content:utm.content||session?.last_utm_content||session?.first_utm_content||null,
              utm_term:utm.term||session?.last_utm_term||session?.first_utm_term||null,
              fbclid:clicks.fbclid||session?.fbclid||null,gclid:clicks.gclid||session?.gclid||null,
              ttclid:clicks.ttclid||session?.ttclid||null,msclkid:clicks.msclkid||session?.msclkid||null,
              fbp:browserIds.fbp||session?.fbp||null,fbc:browserIds.fbc||session?.fbc||null,ttp:browserIds.ttp||session?.ttp||null,
              touch_type:"click",view_through:false,
              landing_page:last?.landingPage||first?.landingPage||session?.last_url||session?.first_url||null,
              referrer_url:last?.referrerUrl||first?.referrerUrl||session?.last_referrer||session?.first_referrer||null,
              session_id:session?.session_id||sessionId,cart_token:o.cartToken||session?.cart_token||null,checkout_token:o.checkoutToken||null,
              source_detail:session?"first_party_session":"shopify_customer_journey",
              attributed_revenue:net,attributed_contribution:preAd,
              evidence:{journey_ready:journey.ready||false,customer_order_index:customerOrderIndex,days_to_conversion:journey.daysToConversion,first_visit:first,last_visit:last,session_match:Boolean(session)}
            };
            attributionRows.push(det);
            attributionRows.push({...det,model:"blended",confidence:Math.min(1,deterministicConfidence+0.01),source_detail:"deterministic_blended"});
            attributed++;
          }else if(hasMedium){
            const modProvider=providerFrom(last?.source||first?.source||last?.referrerUrl||first?.referrerUrl,{});
            const modeled={
              order_id:orderId,provider:modProvider,model:"modeled",confidence:0.55,
              utm_source:utm.source,utm_medium:utm.medium,utm_campaign:utm.campaign,utm_content:utm.content,utm_term:utm.term,
              fbp:browserIds.fbp||null,fbc:browserIds.fbc||null,ttp:browserIds.ttp||null,touch_type:"modeled",view_through:false,
              landing_page:last?.landingPage||first?.landingPage||null,referrer_url:last?.referrerUrl||first?.referrerUrl||null,
              cart_token:o.cartToken||null,checkout_token:o.checkoutToken||null,source_detail:"shopify_referrer_model",
              attributed_revenue:net,attributed_contribution:preAd,
              evidence:{journey_ready:journey.ready||false,source:last?.source||first?.source,source_description:last?.sourceDescription||first?.sourceDescription}
            };
            attributionRows.push(modeled);
            attributionRows.push({...modeled,model:"blended",confidence:0.5,source_detail:"modeled_blended"});
            attributed++;
          }else{
            attributionRows.push({
              order_id:orderId,provider:"blended",model:"blended",confidence:0.15,
              cart_token:o.cartToken||null,checkout_token:o.checkoutToken||null,touch_type:"unknown",view_through:false,source_detail:"financial_blended_fallback",
              attributed_revenue:net,attributed_contribution:preAd,
              evidence:{reason:"No deterministic click or journey evidence"}
            });
          }
        }
        must(await admin.from("order_attributions").delete().in("order_id",[...idOf.values()]),"Clear old order sources");
        if (attributionRows.length) must(await admin.from("order_attributions").insert(attributionRows,{defaultToNull:false}),"Save order sources");
        written += orders.length;
      };

      // Start one hour before the last saved point. Orders that did not change are skipped.
      const previous = must(await admin.from("sync_runs").select("details").eq("store_id",store.id).eq("provider","shopify")
        .not("details->>cursor","is",null).order("started_at",{ascending:false}).limit(1),"Read last position")[0]?.details || {};
      const DAY = 86400000;
      let from = Date.parse(previous.cursor || store.last_shopify_sync_at || "") || startedAt-60*DAY;
      const recheck = previous.recheck===true;
      if (recheck) from = Math.min(from,startedAt-8*DAY);
      details.cursor = new Date(from).toISOString();
      const search = "updated_at:>='"+new Date(from-3600000).toISOString()+"'";
      let after:string|null = null, finished = false;
      for (let page=0; page<12 && Date.now()-startedAt<80000; page++) {
        const conn:any = (await gql(`query PTOrders($after:String,$query:String){
          orders(first:50,after:$after,sortKey:UPDATED_AT,query:$query){ pageInfo{hasNextPage endCursor} nodes{${orderFields}} }
        }`,{after,query:search})).orders;
        await saveOrders(conn.nodes||[],recheck);
        const newest = conn.nodes?.[conn.nodes.length-1]?.updatedAt;
        if (newest && Date.parse(newest)>Date.parse(details.cursor)) details.cursor = newest;
        if (runId) await admin.from("sync_runs").update({rows_written:written,details}).eq("id",runId);
        if (!conn.pageInfo?.hasNextPage) { finished = true; break; }
        after = conn.pageInfo.endCursor;
      }
      if (!finished) throw new Error("Saved "+written+" orders so far. The next update continues from here.");
      details.cursor = new Date(startedAt).toISOString();

      // Repair orders that were saved without their products by an older, cut-off update.
      const bare = must(await admin.from("orders").select("shopify_order_id,order_items(id)").eq("store_id",store.id).is("order_items",null).limit(25),"Find incomplete orders");
      if (bare.length) {
        const fixed:any = await gql(`query PTRepair($ids:[ID!]!){ nodes(ids:$ids){ ... on Order{${orderFields}} } }`,{ids:bare.map((r:any)=>r.shopify_order_id)});
        await saveOrders((fixed.nodes||[]).filter((o:any)=>o?.id && o.lineItems?.nodes?.length),true);
      }

      // Count the last 7 days on both sides. If they differ, the next update re-reads those days once.
      const since = new Date(startedAt-7*DAY).toISOString(), until = new Date(startedAt-5*60000).toISOString();
      const counted:any = await gql(`query PTCount($query:String){ ordersCount(query:$query){count} }`,{query:"created_at:>='"+since+"' created_at:<='"+until+"'"});
      const mine = await admin.from("orders").select("id",{count:"exact",head:true}).eq("store_id",store.id).gte("created_at",since).lte("created_at",until);
      const shopifyCount = Number(counted.ordersCount?.count ?? -1), appCount = Number(mine.count ?? -1);
      details.check = {days:7,shopify:shopifyCount,app:appCount,match:shopifyCount===appCount,at:new Date().toISOString()};
      const lastRecheck = recheck ? startedAt : Date.parse(previous.rechecked_at||"")||0;
      if (lastRecheck) details.rechecked_at = new Date(lastRecheck).toISOString();
      if (!details.check.match && startedAt-lastRecheck>6*3600000) details.recheck = true;

      Object.assign(details,{attributed,subscriptions,unchanged,seconds:Math.round((Date.now()-startedAt)/1000)});
      const doneAt = new Date().toISOString();
      await admin.from("stores").update({last_shopify_sync_at:doneAt,updated_at:doneAt}).eq("id",store.id);
      await admin.from("integration_credentials").update({last_sync_at:doneAt,last_error:null}).eq("id",cred.id);
      if (runId) await admin.from("sync_runs").update({status:"success",finished_at:doneAt,rows_written:written,message:"Shopify update finished",details}).eq("id",runId);
      return json({ok:true,message:"Shopify is up to date. "+written+" order"+(written===1?"":"s")+" updated.",rows:written,check:details.check,plan,customer_features:hasCustomers,missing_optional_scopes:missingOptional});
    } catch (e:any) {
      if (runId) await admin.from("sync_runs").update({status:"error",finished_at:new Date().toISOString(),message:String(e?.message||e),details}).eq("id",runId);
      return json({error:String(e?.message||e)},500);
    }
  }

  if (action === "syncMeta") {
    const started = await admin.from("sync_runs").insert({store_id:store.id,provider:"meta"}).select("id").single();
    const runId = started.data?.id;
    try {
      const {data:cred} = await admin.from("integration_credentials").select("*").eq("store_id",store.id).eq("provider","meta").eq("status","connected").order("updated_at",{ascending:false}).limit(1).maybeSingle();
      if (!cred?.access_token) throw new Error("Meta is not connected");
      const version = cred.metadata?.api_version || "v23.0";
      let account = cred.external_account_id;
      if (!account || account === "auto") {
        const ar = await fetch(`https://graph.facebook.com/${version}/me/adaccounts?fields=id,name,account_id&limit=50&access_token=${encodeURIComponent(cred.access_token)}`);
        const aj = await ar.json();
        account = aj.data?.[0]?.id;
        if (!account) throw new Error(aj.error?.message || "No accessible Meta ad account found");
        await admin.from("integration_credentials").update({external_account_id:account,metadata:{...(cred.metadata||{}),account_name:aj.data?.[0]?.name||""}}).eq("id",cred.id);
      }
      const since = new Date(Date.now()-60*86400000).toISOString().slice(0,10);
      const until = new Date().toISOString().slice(0,10);
      let next = `https://graph.facebook.com/${version}/${account}/insights?level=ad&time_increment=1&limit=500&time_range=${encodeURIComponent(JSON.stringify({since,until}))}&fields=date_start,date_stop,campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,spend,impressions,clicks,actions,action_values,purchase_roas&access_token=${encodeURIComponent(cred.access_token)}`;
      let all:any[] = [];
      for (let page=0; page<10 && next; page++) {
        const mr = await fetch(next); const mj = await mr.json();
        if (!mr.ok || mj.error) throw new Error(mj.error?.message || "Meta insights failed");
        all = all.concat(mj.data||[]);
        next = mj.paging?.next || "";
      }
      // Meta reports overlapping purchase action categories. Pick ONE priority value;
      // summing purchase, omni_purchase and pixel_purchase would triple-count orders.
      const purchaseMetric=(items:any[])=>
        ["purchase","omni_purchase","offsite_conversion.fb_pixel_purchase","onsite_web_purchase"]
          .map(type=>(items||[]).find((x:any)=>x.action_type===type))
          .find(Boolean);
      const rows = all.map((x:any)=> {
        const spend=num(x.spend),purchases=num(purchaseMetric(x.actions)?.value),pv=num(purchaseMetric(x.action_values)?.value);
        return {
          store_id:store.id,provider:"meta",account_id:account,account_name:cred.metadata?.account_name||"",
          day:x.date_start,campaign_id:x.campaign_id||"",campaign_name:x.campaign_name||"",
          adset_id:x.adset_id||"",adset_name:x.adset_name||"",ad_id:x.ad_id||"",ad_name:x.ad_name||"",
          spend,impressions:Math.trunc(num(x.impressions)),clicks:Math.trunc(num(x.clicks)),purchases,purchase_value:pv,
          platform_roas:num(x.purchase_roas?.[0]?.value)||(spend?pv/spend:0),currency:store.currency||"USD",source:"api",raw:x,updated_at:new Date().toISOString()
        };
      });
      for (let i=0;i<rows.length;i+=500) {
        const up = await admin.from("ad_daily").upsert(rows.slice(i,i+500),{onConflict:"store_id,provider,account_id,day,ad_id"});
        if (up.error) throw up.error;
      }
      await admin.from("stores").update({last_ads_sync_at:new Date().toISOString(),updated_at:new Date().toISOString()}).eq("id",store.id);
      await admin.from("integration_credentials").update({last_sync_at:new Date().toISOString(),last_error:null}).eq("id",cred.id);
      const latestDay=rows.reduce((max:string,row:any)=>row.day>max?row.day:max,"");
      const recentCutoff=new Date(Date.now()-7*86400000).toISOString().slice(0,10);
      const stale=rows.length===0 || latestDay<recentCutoff;
      const notice=stale
        ?" The latest ad activity returned for this account is "+(latestDay||"unavailable")+". Check that you selected your current advertiser account."
        :" Latest activity: "+latestDay+".";
      const message="Synced "+rows.length+" Meta ad-day rows for "+account+"."+notice;
      if (runId) await admin.from("sync_runs").update({status:"success",finished_at:new Date().toISOString(),rows_written:rows.length,message,details:{account_id:account,latest_ad_day:latestDay,stale}}).eq("id",runId);
      return json({ok:true,message,rows:rows.length,account_id:account,latest_ad_day:latestDay,stale});
    } catch (e:any) {
      if (runId) await admin.from("sync_runs").update({status:"error",finished_at:new Date().toISOString(),message:String(e?.message||e)}).eq("id",runId);
      return json({error:String(e?.message||e)},500);
    }
  }

  if (action === "syncGoogle") {
    const started=await admin.from("sync_runs").insert({store_id:store.id,provider:"google"}).select("id").single();
    const runId=started.data?.id;
    try{
      const {data:cred}=await admin.from("integration_credentials").select("*").eq("store_id",store.id).eq("provider","google").eq("status","connected").order("updated_at",{ascending:false}).limit(1).maybeSingle();
      if(!cred?.access_token) throw new Error("Google Ads is not connected");
      const customerId=String(cred.external_account_id||"").replace(/\D/g,"");
      const version=cred.metadata?.api_version||"v26";
      const since=new Date(Date.now()-90*86400000).toISOString().slice(0,10);
      const until=new Date().toISOString().slice(0,10);
      const gaql=`SELECT segments.date, campaign.id, campaign.name, ad_group.id, ad_group.name, ad_group_ad.ad.id, ad_group_ad.ad.name, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value FROM ad_group_ad WHERE segments.date BETWEEN '${since}' AND '${until}'`;
      const headers:any={"content-type":"application/json","authorization":"Bearer "+cred.access_token,"developer-token":cred.metadata?.developer_token||""};
      if(cred.metadata?.login_customer_id) headers["login-customer-id"]=String(cred.metadata.login_customer_id);
      const rr=await fetch(`https://googleads.googleapis.com/${version}/customers/${customerId}/googleAds:searchStream`,{method:"POST",headers,body:JSON.stringify({query:gaql})});
      const payload=await rr.json();
      if(!rr.ok) throw new Error(payload?.error?.message||"Google Ads API request failed");
      const results=(Array.isArray(payload)?payload:[]).flatMap((b:any)=>b.results||[]);
      const rows=results.map((x:any)=>{
        const spend=num(x.metrics?.costMicros)/1e6, conversions=num(x.metrics?.conversions), value=num(x.metrics?.conversionsValue);
        return {store_id:store.id,provider:"google",account_id:customerId,account_name:"",
          day:x.segments?.date,campaign_id:String(x.campaign?.id||""),campaign_name:x.campaign?.name||"",
          adset_id:String(x.adGroup?.id||""),adset_name:x.adGroup?.name||"",ad_id:String(x.adGroupAd?.ad?.id||""),ad_name:x.adGroupAd?.ad?.name||"",
          spend,impressions:Math.trunc(num(x.metrics?.impressions)),clicks:Math.trunc(num(x.metrics?.clicks)),purchases:conversions,purchase_value:value,
          platform_roas:spend?value/spend:0,currency:store.currency||"USD",source:"api",raw:x,updated_at:new Date().toISOString()};
      }).filter((x:any)=>x.day&&x.ad_id);
      await upsertAdRows(admin,store,rows);
      await admin.from("stores").update({last_ads_sync_at:new Date().toISOString(),updated_at:new Date().toISOString()}).eq("id",store.id);
      await admin.from("integration_credentials").update({last_sync_at:new Date().toISOString(),last_error:null}).eq("id",cred.id);
      if(runId)await admin.from("sync_runs").update({status:"success",finished_at:new Date().toISOString(),rows_written:rows.length,message:"Google Ads sync complete"}).eq("id",runId);
      return json({ok:true,message:"Synced "+rows.length+" Google Ads ad-day rows.",rows:rows.length});
    }catch(e:any){
      if(runId)await admin.from("sync_runs").update({status:"error",finished_at:new Date().toISOString(),message:String(e?.message||e)}).eq("id",runId);
      return json({error:String(e?.message||e)},500);
    }
  }

  if (action === "syncTikTok") {
    const started=await admin.from("sync_runs").insert({store_id:store.id,provider:"tiktok"}).select("id").single();
    const runId=started.data?.id;
    try{
      const {data:cred}=await admin.from("integration_credentials").select("*").eq("store_id",store.id).eq("provider","tiktok").eq("status","connected").order("updated_at",{ascending:false}).limit(1).maybeSingle();
      if(!cred?.access_token) throw new Error("TikTok Ads is not connected");
      const advertiserId=String(cred.external_account_id||"");
      const since=new Date(Date.now()-30*86400000).toISOString().slice(0,10);
      const until=new Date().toISOString().slice(0,10);
      // v2.0 consolidated synchronous report.
      const params=new URLSearchParams({
        advertiser_ids:JSON.stringify([advertiserId]),
        dimensions:JSON.stringify(["stat_time_day","campaign_id","adgroup_id","ad_id"]),
        metrics:JSON.stringify(["campaign_name","adgroup_name","ad_name","spend","impressions","clicks","complete_payment","total_complete_payment_rate","value_per_complete_payment","currency"]),
        start_date:since,end_date:until,page_size:"1000",page:"1"
      });
      const rr=await fetch("https://business-api.tiktok.com/open_api/v2.0/report/integrated/get/?"+params.toString(),{headers:{"Access-Token":cred.access_token}});
      const payload=await rr.json();
      if(!rr.ok||payload.code!==0) throw new Error(payload.message||payload.subcode||"TikTok Ads API request failed");
      const list=payload.data?.list||payload.data?.rows||[];
      const rows=list.map((x:any)=>{
        const d=x.dimensions||x.dimension||x, m=x.metrics||x.metric||x;
        const spend=num(m.spend), purchases=num(m.complete_payment), value=num(m.complete_payment_value||m.total_complete_payment_value||m.value_per_complete_payment)*Math.max(purchases,1);
        return {store_id:store.id,provider:"tiktok",account_id:advertiserId,account_name:"",
          day:d.stat_time_day||d.stat_time_day_local,campaign_id:String(d.campaign_id||""),campaign_name:m.campaign_name||d.campaign_name||"",
          adset_id:String(d.adgroup_id||""),adset_name:m.adgroup_name||d.adgroup_name||"",ad_id:String(d.ad_id||""),ad_name:m.ad_name||d.ad_name||"",
          spend,impressions:Math.trunc(num(m.impressions)),clicks:Math.trunc(num(m.clicks)),purchases,purchase_value:value,
          platform_roas:spend?value/spend:0,currency:m.currency||store.currency||"USD",source:"api",raw:x,updated_at:new Date().toISOString()};
      }).filter((x:any)=>x.day&&x.ad_id);
      await upsertAdRows(admin,store,rows);
      await admin.from("stores").update({last_ads_sync_at:new Date().toISOString(),updated_at:new Date().toISOString()}).eq("id",store.id);
      await admin.from("integration_credentials").update({last_sync_at:new Date().toISOString(),last_error:null}).eq("id",cred.id);
      if(runId)await admin.from("sync_runs").update({status:"success",finished_at:new Date().toISOString(),rows_written:rows.length,message:"TikTok Ads sync complete"}).eq("id",runId);
      return json({ok:true,message:"Synced "+rows.length+" TikTok ad-day rows.",rows:rows.length});
    }catch(e:any){
      if(runId)await admin.from("sync_runs").update({status:"error",finished_at:new Date().toISOString(),message:String(e?.message||e)}).eq("id",runId);
      return json({error:String(e?.message||e)},500);
    }
  }

  return json({error:"Unknown action"},400);
});
