import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.118.0";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Cache-Control": "public, max-age=86400"
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const url = new URL(req.url);
  const storeId = String(url.searchParams.get("store_id") || "");
  const adId = String(url.searchParams.get("ad_id") || "");
  if (!/^[0-9a-f-]{36}$/i.test(storeId) || !/^[0-9A-Za-z_-]{4,80}$/.test(adId)) {
    return new Response("Bad request", { status: 400, headers: cors });
  }
  const admin = createClient(Deno.env.get("SUPABASE_URL") || "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "", { auth: { persistSession: false } });
  const { data } = await admin.from("creatives").select("thumbnail_url,media_url").eq("store_id", storeId).eq("ad_id", adId).limit(1).maybeSingle();
  const imageUrl = String(data?.media_url || data?.thumbnail_url || "");
  if (!imageUrl.startsWith("https://")) return new Response("No creative", { status: 404, headers: cors });
  const host = new URL(imageUrl).hostname;
  const allowed = host === "www.facebook.com" || host === "facebook.com" || host.endsWith(".fbcdn.net") || host.endsWith(".facebook.com");
  if (!allowed) return new Response("Blocked", { status: 400, headers: cors });
  const image = await fetch(imageUrl, { headers: { "User-Agent": "Mozilla/5.0" }, redirect: "follow" });
  if (!image.ok) return new Response("Creative unavailable", { status: 502, headers: cors });
  const type = image.headers.get("content-type") || "image/jpeg";
  if (!type.startsWith("image/")) return new Response("Not an image", { status: 502, headers: cors });
  return new Response(await image.arrayBuffer(), { headers: { ...cors, "Content-Type": type } });
});
