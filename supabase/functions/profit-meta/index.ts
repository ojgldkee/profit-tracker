import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.118.0";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-pt-automation",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json"
};
const json = (data: any, status = 200) => new Response(JSON.stringify(data), { status, headers: cors });
const num = (v: any) => Number(v || 0);

function normalizeAccount(id: string) {
  const value = String(id || "").trim();
  if (!value || value === "auto") return "";
  return value.startsWith("act_") ? value : "act_" + value.replace(/^act_/, "");
}

async function graphAccounts(token: string, version = "v23.0") {
  let next = `https://graph.facebook.com/${version}/me/adaccounts?fields=id,account_id,name,currency,account_status&limit=100`;
  const result: any[] = [];
  for (let page = 0; page < 8 && next; page++) {
    const response = await fetch(next, { headers: { Authorization: "Bearer " + token } });
    const payload = await response.json();
    if (!response.ok || payload.error) throw new Error(String(payload.error?.message || "Meta rejected this access token"));
    result.push(...(payload.data || []).map((x: any) => ({
      id: normalizeAccount(String(x.id || "act_" + x.account_id)),
      name: String(x.name || "Ad account"),
      currency: String(x.currency || "USD"),
      account_status: x.account_status
    })));
    const candidate = String(payload.paging?.next || "");
    if (candidate && !candidate.startsWith("https://graph.facebook.com/")) throw new Error("Unexpected Meta pagination host");
    next = candidate;
  }
  return result.filter((x) => x.id);
}


function creativeCopy(creative: any) {
  const spec = creative?.object_story_spec || {};
  const link = spec.link_data || {};
  const video = spec.video_data || {};
  const primary = creative?.body || link.message || video.message || "";
  const headline = creative?.title || link.name || video.title || "";
  const videoId = creative?.video_id || video.video_id || "";
  const full = video.image_url || link.picture || creative?.image_url || "";
  const thumb = creative?.thumbnail_url || full || "";
  const image = full || creative?.image_url || creative?.thumbnail_url || "";
  return { primary: String(primary || ""), headline: String(headline || ""), thumb: String(thumb || ""), image: String(image || ""), video: Boolean(videoId || spec.video_data) };
}

async function syncCreativeLibrary(admin: any, store: any, cred: any, account: string, version: string, token: string) {
  let next = `https://graph.facebook.com/${version}/${account}/ads?fields=id,name,created_time,campaign{id,name},adset{id,name},creative{title,body,thumbnail_url,image_url,video_id,object_story_spec}&limit=100`;
  const ads: any[] = [];
  for (let page = 0; page < 6 && next; page++) {
    const response = await fetch(next, { headers: { Authorization: "Bearer " + token } });
    const payload = await response.json();
    if (!response.ok || payload.error) break;
    ads.push(...(payload.data || []));
    const candidate = String(payload.paging?.next || "");
    if (candidate && !candidate.startsWith("https://graph.facebook.com/")) break;
    next = candidate;
  }
  const ageResponse = await fetch(`https://graph.facebook.com/${version}/${account}/insights?level=ad&breakdowns=age&date_preset=last_30d&limit=500&fields=ad_id,spend,impressions,clicks`, { headers: { Authorization: "Bearer " + token } });
  const agePayload = await ageResponse.json();
  const ages: Record<string, any[]> = {};
  for (const row of agePayload.data || []) {
    const id = String(row.ad_id || "");
    if (!id) continue;
    ages[id] = ages[id] || [];
    ages[id].push({ age: row.age, spend: num(row.spend), impressions: num(row.impressions), clicks: num(row.clicks) });
  }
  const records = ads.filter((ad) => ad.id).map((ad) => {
    const copy = creativeCopy(ad.creative || {});
    return {
      store_id: store.id, provider: "meta", account_id: account, ad_id: String(ad.id), ad_name: ad.name || "",
      campaign_id: ad.campaign?.id || "", campaign_name: ad.campaign?.name || "",
      adset_id: ad.adset?.id || "", adset_name: ad.adset?.name || "",
      thumbnail_url: copy.thumb || null, media_url: copy.image || null,
      media_type: copy.video ? "video" : "image", format: copy.video ? "video" : "image",
      primary_text: copy.primary || null, headline: copy.headline || null,
      first_seen_at: ad.created_time || null, last_seen_at: new Date().toISOString(),
      metadata: { created_time: ad.created_time || null, age: ages[String(ad.id)] || [] },
      updated_at: new Date().toISOString()
    };
  });
  for (let i = 0; i < records.length; i += 200) {
    const up = await admin.from("creatives").upsert(records.slice(i, i + 200), { onConflict: "store_id,provider,account_id,ad_id" });
    if (up.error) throw up.error;
  }
  return records.length;
}

async function syncOne(admin: any, store: any, cred: any) {
  const version = cred.metadata?.api_version || "v23.0";
  const account = normalizeAccount(cred.external_account_id);
  if (!account) throw new Error("Meta account id is missing");
  const since = new Date(Date.now() - 60 * 86400000).toISOString().slice(0, 10);
  const until = new Date().toISOString().slice(0, 10);
  let next = `https://graph.facebook.com/${version}/${account}/insights?level=ad&time_increment=1&limit=500&time_range=${encodeURIComponent(JSON.stringify({ since, until }))}&fields=date_start,campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,spend,impressions,clicks,actions,action_values,purchase_roas`;
  let all: any[] = [];
  const visitedInsights = new Set<string>();
  while (next) {
    if (visitedInsights.has(next)) throw new Error("Repeated insights page");
    visitedInsights.add(next);
    const response = await fetch(next, { headers: { Authorization: "Bearer " + cred.access_token } });
    const payload = await response.json();
    if (!response.ok || payload.error) throw new Error(payload.error?.message || "Meta insights failed");
    all = all.concat(payload.data || []);
    const candidate = String(payload.paging?.next || "");
    if (candidate && !candidate.startsWith("https://graph.facebook.com/")) throw new Error("Unexpected Meta pagination host");
    next = candidate;
  }
  const purchaseMetric = (items: any[]) =>
    (items || []).find((x:any) => x.action_type === "offsite_conversion.fb_pixel_purchase");
  const rows = all.map((x: any) => {
    const spend = num(x.spend);
    const purchases = num(purchaseMetric(x.actions)?.value);
    const pv = num(purchaseMetric(x.action_values)?.value);
    return {
      store_id: store.id, provider: "meta", account_id: account, account_name: cred.metadata?.account_name || "",
      day: x.date_start, campaign_id: x.campaign_id || "", campaign_name: x.campaign_name || "",
      adset_id: x.adset_id || "", adset_name: x.adset_name || "", ad_id: x.ad_id || "", ad_name: x.ad_name || "",
      spend, impressions: Math.trunc(num(x.impressions)), clicks: Math.trunc(num(x.clicks)), purchases, purchase_value: pv,
      platform_roas: spend ? pv / spend : 0, currency: store.currency || "USD",
      source: "api", raw: x, updated_at: new Date().toISOString()
    };
  });
  for (let i = 0; i < rows.length; i += 500) {
    const up = await admin.from("ad_daily").upsert(rows.slice(i, i + 500), { onConflict: "store_id,provider,account_id,day,ad_id" });
    if (up.error) throw up.error;
  }
  let creatives = 0;
  try { creatives = await syncCreativeLibrary(admin, store, cred, account, version, cred.access_token); }
  catch (_creativeError) { creatives = 0; }
  await admin.from("integration_credentials").update({
    last_sync_at: new Date().toISOString(), last_error: null, status: "connected", updated_at: new Date().toISOString()
  }).eq("id", cred.id);
  return "Synced " + rows.length + " rows and " + creatives + " creatives for " + (cred.metadata?.account_name || account) + ".";
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST required" }, 405);

  const auth = req.headers.get("Authorization") || "";
  const token = auth.replace(/^Bearer\s+/i, "");
  if (!token) return json({ error: "Not authenticated" }, 401);

  const url = Deno.env.get("SUPABASE_URL") || "";
  const anon = Deno.env.get("SUPABASE_ANON_KEY") || "";
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const admin = createClient(url, service, { auth: { persistSession: false } });
  let body: any = {};
  try { body = await req.json(); } catch { body = {}; }
  const action = String(body.action || "");

  let store: any = null;
  if (req.headers.get("x-pt-automation") === "1") {
    if (action !== "syncMeta" || !/^[0-9a-f-]{36}$/i.test(String(body.store_id || "")) || !/^[0-9a-f]{64}$/i.test(token)) {
      return json({ error: "Unauthorized scheduler request" }, 401);
    }
    const { data: config, error: configError } = await admin.from("sync_automation")
      .select("secret_hash,enabled").eq("store_id", body.store_id).maybeSingle();
    if (configError || !config?.enabled) return json({ error: "Scheduler disabled" }, 403);
    const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
    const computed = Array.from(new Uint8Array(raw), (b) => b.toString(16).padStart(2, "0")).join("");
    const expected = String(config.secret_hash || "");
    let mismatch = computed.length ^ expected.length;
    for (let k = 0; k < Math.min(computed.length, expected.length); k++) mismatch |= computed.charCodeAt(k) ^ expected.charCodeAt(k);
    if (mismatch !== 0) return json({ error: "Unauthorized scheduler request" }, 401);
    const found = await admin.from("stores").select("*").eq("id", body.store_id).maybeSingle();
    if (found.error || !found.data) return json({ error: "Store not found" }, 404);
    store = found.data;
    await admin.from("sync_automation").update({ last_attempt_at: new Date().toISOString() }).eq("store_id", store.id);
  } else {
    const userClient = createClient(url, anon, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
    const { data: { user }, error: userError } = await userClient.auth.getUser(token);
    if (userError || !user) return json({ error: "Invalid session" }, 401);
    const { data: owned } = await admin.from("stores").select("*").eq("owner_user_id", user.id);
    store = (owned || []).find((s: any) => s.id === String(body.store_id || "")) || null;
    if (!store) return json({ error: "Store not found" }, 404);
  }

  if (action === "creativeMedia") {
    const account = normalizeAccount(String(body.account_id || ""));
    const ids = Array.isArray(body.ad_ids) ? [...new Set<string>(body.ad_ids.map(String))] : [];
    if (!/^act_\d+$/.test(account) || !ids.length || ids.length > 25 ||
        ids.some(id => !/^\d{5,25}$/.test(id)) || (body.full && ids.length !== 1))
      return json({error:"Invalid creative request"},400);
    const {data: cred,error} = await admin.from("integration_credentials")
      .select("access_token,metadata").eq("store_id",store.id).eq("provider","meta")
      .eq("external_account_id",account).eq("status","connected").maybeSingle();
    if (error || !cred?.access_token) return json({error:"Reconnect this Meta account"},403);
    const version = String(cred.metadata?.api_version || "v23.0");
    if (!/^v\d+\.\d+$/.test(version)) return json({error:"Invalid Meta version"},400);
    const graph = async (path:string, params:Record<string,string>) => {
      const url = new URL("https://graph.facebook.com/"+version+"/"+path);
      url.search = new URLSearchParams(params).toString();
      const response = await fetch(url,{headers:{Authorization:"Bearer "+cred.access_token},
        signal:AbortSignal.timeout(12000), redirect:"error"});
      const data = await response.json();
      if (!response.ok || data.error) throw new Error("Meta unavailable");
      return data;
    };
    function safeUrl(value:unknown, frame=false) {
      try {
        const u = new URL(String(value));
        if (u.protocol!=="https:" || u.username || u.password || u.searchParams.has("access_token") ||
            u.href.includes(cred.access_token)) return "";
        if (frame) return /(^|\.)facebook\.com$/.test(u.hostname) ? u.href : "";
        return /(^|\.)(fbcdn\.net|cdninstagram\.com|fbsbx\.com|facebook\.com)$/.test(u.hostname)?u.href:"";
      } catch {return ""}
    }
    try {
      const params = {ids:ids.join(","),fields:"id,account_id,creative{id,title,body,thumbnail_url,image_url,image_hash,video_id,object_story_spec,asset_feed_spec}"};
      const ads = await graph("",params).catch(()=>graph("",{...params,fields:"id,account_id,creative{id,title,body,thumbnail_url,image_url,video_id,object_story_spec}"}))
        .catch(async()=>{
          const result=await graph(account+"/ads",{fields:params.fields,limit:String(ids.length),
            filtering:JSON.stringify([{field:"ad.id",operator:"IN",value:ids}])});
          return Object.fromEntries((result.data||[]).map((ad:any)=>[ad.id,ad]));
        });
      const items:any[]=[];
      for (const id of ids) {
        const ad=ads[id];
        if (!ad || String(ad.id)!==id || normalizeAccount(ad.account_id)!==account) continue;
        const c=ad.creative||{}, spec=c.object_story_spec||{}, feed=c.asset_feed_spec||{};
        const link=spec.link_data||{}, video=spec.video_data||{};
        const videoId=String(c.video_id||video.video_id||feed.videos?.[0]?.video_id||"");
        const hash=String(c.image_hash||link.image_hash||feed.images?.[0]?.hash||"");
        const item={id,thumbnail:safeUrl(c.thumbnail_url)||safeUrl(video.image_url)||safeUrl(c.image_url),
          image:safeUrl(c.image_url)||safeUrl(link.picture)||safeUrl(video.image_url),
          kind:videoId||spec.video_data?"video":"image",source:"",frame:"",
          headline:String(c.title||link.name||video.title||feed.titles?.[0]?.text||""),
          copy:String(c.body||link.message||video.message||feed.bodies?.[0]?.text||"")};
        if (body.full) {
          if (/^\d+$/.test(videoId)) {
            const v=await graph(videoId,{fields:"source,picture"}).catch(()=>null);
            item.source=safeUrl(v?.source);
            item.thumbnail=item.thumbnail||safeUrl(v?.picture);
          } else if (hash && hash.length<150) {
            const images=await graph(account+"/adimages",{hashes:JSON.stringify([hash]),fields:"url,hash"}).catch(()=>null);
            item.image=safeUrl(images?.data?.find((x:any)=>x.hash===hash)?.url)||item.image;
          }
          if ((!item.source && item.kind==="video") || !item.image || feed.videos?.length || feed.images?.length || link.child_attachments?.length || body.preview) {
            const p=await graph(id+"/previews",{ad_format:"MOBILE_FEED_STANDARD"}).catch(()=>null);
            const src=String(p?.data?.[0]?.body||"").match(/<iframe[^>]*?\ssrc=["']([^"']+)["']/i)?.[1];
            item.frame=safeUrl(src?.replaceAll("&amp;","&"),true);
          }
        }
        items.push(item);
      }
      return json({items});
    } catch {return json({error:"Creative preview unavailable"},502)}
  }

  if (action === "campaignStatus") {
    // Authenticated owner has already been verified above. No tokens leave the server.
    const {data: creds,error}=await admin.from("integration_credentials").select("external_account_id,access_token,metadata").eq("store_id",store.id).eq("provider","meta").eq("status","connected");
    if(error) return json({error:"Unable to load connected accounts"},500);
    const campaigns:any[]=[]; const failed:string[]=[];
    await Promise.all((creds||[]).map(async (cred:any)=>{
      const account=normalizeAccount(cred.external_account_id);
      if(!/^act_\d+$/.test(account)||!cred.access_token){failed.push(account||"unknown");return;}
      try{
        const version=String(cred.metadata?.api_version||"v23.0");
        if(!/^v\d+\.\d+$/.test(version))throw new Error("Invalid API version");
        let next="https://graph.facebook.com/"+version+"/"+account+"/campaigns?fields=id,name,effective_status&limit=250";
        const seen=new Set<string>(); const found:any[]=[];
        while(next){
          const u=new URL(next); if(u.origin!=="https://graph.facebook.com"||seen.has(next))throw new Error("Invalid pagination");
          seen.add(next);
          const res=await fetch(next,{headers:{Authorization:"Bearer "+cred.access_token},signal:AbortSignal.timeout(12000)});
          const body=await res.json(); if(!res.ok||body.error||!Array.isArray(body.data))throw new Error("Campaign status unavailable");
          for(const c of body.data)if(c.id)found.push({provider:"meta",account_id:account,campaign_id:String(c.id),campaign_name:String(c.name||"Unnamed campaign"),status:String(c.effective_status||"UNKNOWN")});
          next=String(body.paging?.next||"");
        }
        campaigns.push(...found);
      }catch(_e){failed.push(account)}
    }));
    return json({campaigns,failed,checked_at:new Date().toISOString()});
  }

  if (action === "previewMetaAccounts") {
    const access = String(body.access_token || "").trim();
    if (!access) return json({ error: "Meta access token is required" }, 400);
    let accounts: any[];
    try { accounts = await graphAccounts(access, String(body.api_version || "v23.0")); }
    catch (e: any) { return json({ error: String(e?.message || e) }, 502); }
    const { data: existing } = await admin.from("integration_credentials")
      .select("external_account_id,status").eq("store_id", store.id).eq("provider", "meta");
    const connected = new Set((existing || []).filter((x: any) => x.status === "connected" || x.status === "error").map((x: any) => normalizeAccount(x.external_account_id)));
    return json({
      ok: true,
      accounts: accounts.map((a) => ({ ...a, already_connected: connected.has(a.id) }))
    });
  }

  if (action === "connectMetaAccounts") {
    const access = String(body.access_token || "").trim();
    const requested = (Array.isArray(body.account_ids) ? body.account_ids : [body.account_id]).map((x: any) => normalizeAccount(String(x || ""))).filter(Boolean);
    if (!access || !requested.length) return json({ error: "Choose at least one ad account" }, 400);
    let accounts: any[];
    try { accounts = await graphAccounts(access, String(body.api_version || "v23.0")); }
    catch (e: any) { return json({ error: String(e?.message || e) }, 502); }
    const byId = new Map(accounts.map((a) => [a.id, a]));
    const missing = requested.filter((id: string) => !byId.has(id));
    if (missing.length) return json({ error: "This token cannot access " + missing.join(", ") }, 400);
    const { data: existing } = await admin.from("integration_credentials").select("*").eq("store_id", store.id).eq("provider", "meta");
    const saved: string[] = [];
    for (const id of requested) {
      const account = byId.get(id);
      const prior = (existing || []).find((row: any) => normalizeAccount(row.external_account_id) === id);
      const up = await admin.from("integration_credentials").upsert({
        store_id: store.id,
        provider: "meta",
        external_account_id: id,
        access_token: access,
        status: "connected",
        last_error: null,
        metadata: {
          ...(prior?.metadata || {}),
          api_version: String(body.api_version || prior?.metadata?.api_version || "v23.0"),
          account_name: account.name,
          automatic: true,
          cadence: "15m",
          verified_at: new Date().toISOString()
        },
        updated_at: new Date().toISOString()
      }, { onConflict: "store_id,provider,external_account_id" });
      if (up.error) return json({ error: up.error.message }, 500);
      saved.push(account.name);
    }
    return json({ ok: true, message: "Connected " + saved.join(", ") + " without changing your other accounts." });
  }

  if (action === "disconnectMeta") {
    const id = normalizeAccount(String(body.account_id || ""));
    if (!id) return json({ error: "Choose an account to disconnect" }, 400);
    const bare = id.replace(/^act_/, "");
    const { data: rows } = await admin.from("integration_credentials").select("id,external_account_id")
      .eq("store_id", store.id).eq("provider", "meta");
    const match = (rows || []).find((row: any) => normalizeAccount(row.external_account_id) === id || String(row.external_account_id) === bare);
    if (!match) return json({ error: "That Meta account is not connected to this store" }, 404);
    const up = await admin.from("integration_credentials").update({
      status: "disconnected", last_error: null, updated_at: new Date().toISOString()
    }).eq("id", match.id);
    if (up.error) return json({ error: up.error.message }, 500);
    return json({ ok: true, message: "Disconnected " + id + ". Historical ads were kept and are no longer counted in this store's profit." });
  }

  if (action === "syncMeta") {
    const only = normalizeAccount(String(body.account_id || ""));
    const { data: creds } = await admin.from("integration_credentials").select("*")
      .eq("store_id", store.id).eq("provider", "meta").in("status", ["connected", "error"]);
    let usable = (creds || []).filter((c: any) => c.access_token && c.metadata?.sync_mode !== "chatgpt_connector" && normalizeAccount(c.external_account_id));
    if (only) usable = usable.filter((c: any) => normalizeAccount(c.external_account_id) === only);
    if (!usable.length) return json({ error: "No Meta ad account with an API token is connected for this store" }, 400);
    const messages: string[] = [];
    let ok = 0;
    for (const cred of usable) {
      try {
        messages.push(await syncOne(admin, store, cred));
        ok++;
      } catch (e: any) {
        const message = String(e?.message || e);
        await admin.from("integration_credentials").update({
          status: "error", last_error: message, updated_at: new Date().toISOString()
        }).eq("id", cred.id);
        messages.push((cred.metadata?.account_name || cred.external_account_id) + " failed: " + message);
      }
    }
    if (ok) await admin.from("stores").update({ last_ads_sync_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", store.id);
    return json({ ok: ok > 0, message: messages.join(" "), accounts: usable.length, synced: ok }, ok ? 200 : 502);
  }

  return json({ error: "Unknown action" }, 400);
});
