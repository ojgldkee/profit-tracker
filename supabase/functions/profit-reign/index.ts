import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.118.0";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS"
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
}

function nyDay(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

function nyShift(days: number) {
  const [y, m, d] = nyDay().split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

function cents(money: { amount?: number } | null | undefined) {
  return Number.isFinite(Number(money?.amount)) ? Math.round(Number(money?.amount)) : null;
}

async function reignGet(key: string, path: string) {
  const base = key.startsWith("reign_test_") ? "https://api.reign-sandbox.com" : "https://api.reign.com";
  let res: Response | undefined;
  for (let attempt=0; attempt<4; attempt++) {
    try {
      res=await fetch(base+path,{headers:{Authorization:"Bearer "+key,Accept:"application/json"},signal:AbortSignal.timeout(15000)});
      if (![408,429,500,502,503,504].includes(res.status)||attempt===3) break;
      const retryAfter=res.headers.get("Retry-After");
      const wait=retryAfter ? (/^\d+$/.test(retryAfter)?Number(retryAfter)*1000:Date.parse(retryAfter)-Date.now()) : 0;
      if (wait>15000) throw new Error("Reign rate limit; scheduled synchronization will retry");
      await res.body?.cancel();
      await new Promise(resolve=>setTimeout(resolve,Math.max(0,wait||0,500*2**attempt)+Math.random()*200));
    } catch (error) {
      if(attempt===3 || String(error).includes("rate limit")) throw error;
      await new Promise(resolve=>setTimeout(resolve,500*2**attempt+Math.random()*200));
    }
  }
  if(!res) throw new Error("Reign connection unavailable");
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = body?.detail || body?.title || body?.code || "Reign request failed";
    throw new Error(String(detail).slice(0, 240));
  }
  return body;
}

async function listPages(key: string, path: string, params: Record<string, string>, pageSize: string) {
  const rows: any[] = [];
  let token = "";
  const tokens = new Set<string>();
  for (;;) {
    const q = new URLSearchParams({ ...params, pageSize });
    if (token) q.set("pageToken", token);
    const page = await reignGet(key, path + "?" + q.toString());
    if(!Array.isArray(page.data)) throw new Error("Unexpected Reign list response");
    rows.push(...page.data);
    token = page.nextPageToken || "";
    if (!token) break;
    if(tokens.has(token)) throw new Error("Reign pagination repeated a cursor; retry required");
    tokens.add(token);
  }
  return rows;
}

async function syncReign(admin: any, storeId: string, key: string) {
  const me = await reignGet(key, "/v1/me");
  const subs = await listPages(key, "/v1/subscriptions", {}, "200");
  const tx = await listPages(key, "/v1/transactions", { from: nyShift(-91), to: nyDay() }, "500");
  const subRows = subs.filter((x) => x?.id).map((x) => ({
    store_id: storeId,
    reign_id: String(x.id),
    customer_id: x.customerId || null,
    reign_store_id: x.storeId || null,
    status: x.status || null,
    product_names: x.productNames || null,
    price_cents: cents(x.price),
    currency: x.price?.currency || "USD",
    next_billing_at: x.nextBillingAt || null,
    billing_cycle: x.billingCycle ?? null,
    updated_at: new Date().toISOString()
  }));
  const txRows = tx.filter((x) => x?.id).map((x) => ({
    store_id: storeId,
    reign_id: String(x.id),
    created_at: x.createdAt || null,
    type: x.type || null,
    subscription_type: x.subscriptionType || null,
    outcome: x.outcome || null,
    amount_cents: cents(x.amount),
    currency: x.amount?.currency || "USD",
    billing_cycle: x.billingCycle ?? null,
    is_salvage: Boolean(x.isSalvage),
    is_upsell: Boolean(x.isUpsell),
    order_id: x.orderId || null,
    customer_id: x.customerId || null,
    processor: x.processor || null,
    updated_at: new Date().toISOString()
  }));
  for (let i = 0; i < subRows.length; i += 200) {
    const chunk = subRows.slice(i, i + 200);
    const up = await admin.from("reign_subscriptions").upsert(chunk, { onConflict: "store_id,reign_id" });
    if (up.error) throw new Error(up.error.message);
  }
  for (let i = 0; i < txRows.length; i += 200) {
    const chunk = txRows.slice(i, i + 200);
    const up = await admin.from("reign_transactions").upsert(chunk, { onConflict: "store_id,reign_id" });
    if (up.error) throw new Error(up.error.message);
  }
  const rebill = txRows.filter((x) => x.subscription_type === "rebill" && x.outcome === "succeeded")
    .reduce((s, x) => s + (x.amount_cents || 0), 0);
  return { me, subscriptions: subRows.length, transactions: txRows.length, rebill_cents: rebill };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const body = await req.json().catch(() => ({}));
    const action = String(body.action || "");
    const storeId = String(body.store_id || "");
    const auth = req.headers.get("Authorization") || "";
    const token = auth.replace(/^Bearer\s+/i, "");
    if (!token || !storeId) return json({ error: "Sign in and choose a store first" }, 401);
    const url = Deno.env.get("SUPABASE_URL") || "";
    const anon = Deno.env.get("SUPABASE_ANON_KEY") || "";
    const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    const admin = createClient(url, service, { auth: { persistSession: false } });
    const automated = req.headers.get("x-pt-automation") === "1";
    if (automated) {
      if (action !== "sync" || !/^[0-9a-f]{64}$/i.test(token)) return json({ error: "Unauthorized scheduler request" }, 401);
      const { data: config } = await admin.from("sync_automation").select("secret_hash,enabled").eq("store_id", storeId).maybeSingle();
      if (!config?.enabled) return json({ error: "Scheduler disabled" }, 403);
      const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
      const computed = Array.from(new Uint8Array(raw), (b) => b.toString(16).padStart(2, "0")).join("");
      const expected = String(config.secret_hash || "");
      let mismatch = computed.length ^ expected.length;
      for (let i = 0; i < Math.min(computed.length, expected.length); i++) mismatch |= computed.charCodeAt(i) ^ expected.charCodeAt(i);
      if (mismatch !== 0) return json({ error: "Unauthorized scheduler request" }, 401);
    } else {
      const userClient = createClient(url, anon, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
      const { data: { user }, error: userError } = await userClient.auth.getUser(token);
      if (userError || !user) return json({ error: "Invalid session" }, 401);
      const { data: store } = await admin.from("stores").select("id,owner_user_id").eq("id", storeId).maybeSingle();
      if (!store || store.owner_user_id !== user.id) return json({ error: "Store not found" }, 403);
    }
    if (action === "disconnect") {
      if (automated) return json({ error: "Scheduler cannot disconnect" }, 403);
      await admin.from("integration_credentials").update({ status: "disconnected", access_token: null, updated_at: new Date().toISOString() })
        .eq("store_id", storeId).eq("provider", "reign");
      return json({ ok: true });
    }

    const existing = await admin.from("integration_credentials").select("id,access_token,metadata")
      .eq("store_id", storeId).eq("provider", "reign").order("updated_at", { ascending: false }).limit(1).maybeSingle();
    const pasted = String(body.api_key || "").trim();
    const key = pasted || existing.data?.access_token || "";
    if (!key.startsWith("reign_live_") && !key.startsWith("reign_test_")) {
      return json({ error: "Paste a Reign API key from Developers → API Keys. It starts with reign_live_." }, 400);
    }
    const result = await syncReign(admin, storeId, key);
    const row = {
      store_id: storeId,
      provider: "reign",
      external_account_id: result.me?.id || "reign",
      access_token: key,
      status: "connected",
      last_sync_at: new Date().toISOString(),
      last_error: null,
      metadata: {
        ...(existing.data?.metadata || {}),
        account_name: (result.me?.name || "Reign") + " · " + result.subscriptions + " subscriptions",
        mode: result.me?.mode || null,
        scopes: result.me?.scopes || [],
        subscriptions: result.subscriptions,
        transactions: result.transactions
      },
      updated_at: new Date().toISOString()
    };
    const saved = existing.data?.id
      ? await admin.from("integration_credentials").update(row).eq("id", existing.data.id)
      : await admin.from("integration_credentials").insert(row);
    if (saved.error) throw new Error(saved.error.message);
    return json({
      ok: true,
      name: row.metadata.account_name,
      mode: row.metadata.mode,
      subscriptions: result.subscriptions,
      transactions: result.transactions,
      rebill_cents: result.rebill_cents
    });
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "Reign sync failed" }, 500);
  }
});
