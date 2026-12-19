import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.118.0";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const url = new URL(req.url);
  const storeId = String(url.searchParams.get("store_id") || "");
  const adId = String(url.searchParams.get("ad_id") || "").match(/\d{6,24}/)?.[0] || "";
  if (!/^[0-9a-f-]{36}$/i.test(storeId) || !adId) {
    return new Response("Missing ad", { status: 404, headers: { ...cors, "Cache-Control": "no-store" } });
  }
  const admin = createClient(Deno.env.get("SUPABASE_URL") || "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "", { auth: { persistSession: false } });
  const { data } = await admin.from("creatives").select("thumbnail_url,media_url,account_id").eq("store_id", storeId).eq("ad_id", adId).limit(1).maybeSingle();
  const cred = await admin.from("integration_credentials").select("access_token,metadata").eq("store_id", storeId).eq("provider", "meta").not("access_token", "is", null).limit(1).maybeSingle();
  const token = String(cred.data?.access_token || "");
  const version = String(cred.data?.metadata?.api_version || "v23.0");
  const candidates: string[] = [];
  if (token) {
    const graph = await fetch(`https://graph.facebook.com/${version}/${adId}?fields=creative{thumbnail_url,image_url,object_story_spec}&access_token=${encodeURIComponent(token)}`);
    const payload = await graph.json();
    const creative = payload?.creative || {};
    const spec = creative.object_story_spec || {};
    const fresh = [
      creative.thumbnail_url,
      spec.video_data?.image_url,
      spec.link_data?.picture,
      creative.image_url,
    ].map((x: unknown) => String(x || ""));
    candidates.push(...fresh);
  }
  candidates.push(String(data?.thumbnail_url || ""), String(data?.media_url || ""));
  const allowedHost = (host: string) => host.endsWith(".fbcdn.net") || host.endsWith(".fbsbx.com") || host.endsWith(".cdninstagram.com") || host === "facebook.com" || host.endsWith(".facebook.com");
  for (const imageUrl of candidates) {
    if (!imageUrl.startsWith("https://")) continue;
    let host = "";
    try { host = new URL(imageUrl).hostname; } catch { continue; }
    if (!allowedHost(host)) continue;
    const image = await fetch(imageUrl, { headers: { "User-Agent": "Mozilla/5.0", "Accept": "image/avif,image/webp,image/*,*/*" }, redirect: "follow" });
    const type = image.headers.get("content-type") || "";
    if (!image.ok || !type.startsWith("image/")) continue;
    return new Response(await image.arrayBuffer(), { headers: { ...cors, "Content-Type": type, "Cache-Control": "public, max-age=3600" } });
  }
  return new Response("No preview", { status: 404, headers: { ...cors, "Cache-Control": "no-store" } });
});
