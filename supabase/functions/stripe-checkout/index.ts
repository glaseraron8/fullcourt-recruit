// Self-contained so it can be pasted into the Supabase dashboard editor as a single file.
// Shared helpers for the Stripe functions. Uses plain fetch, so there are no dependencies.
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

const env = (k: string) => Deno.env.get(k) || "";
const SUPABASE_URL = env("SUPABASE_URL");
const PRICE_ID = env("STRIPE_PRICE_ID");
// People go back to the address they came from, because that is where they are signed in.
const SITES = ["https://fullcourt-recruit.pages.dev", "https://fullcourt-recruit.vercel.app"];
const siteOf = (req: Request) => {
  const own = env("SITE_URL").replace(/\/$/, ""), o = req.headers.get("Origin") || "";
  return SITES.includes(o) || (o && o === own) ? o : own || SITES[0];
};

// Flattens nested objects into Stripe's form encoding, e.g. {a:{b:1}} -> a[b]=1
function flat(o: Record<string, unknown>, p = "", out: [string, string][] = []) {
  for (const [k, v] of Object.entries(o)) {
    const key = p ? `${p}[${k}]` : k;
    if (v === undefined || v === null) continue;
    if (Array.isArray(v)) v.forEach((x, i) => typeof x === "object" ? flat(x as Record<string, unknown>, `${key}[${i}]`, out) : out.push([`${key}[${i}]`, String(x)]));
    else if (typeof v === "object") flat(v as Record<string, unknown>, key, out);
    else out.push([key, String(v)]);
  }
  return out;
}
class StripeError extends Error {
  code: string;
  constructor(m: string, code: string) { super(m); this.code = code; }
}
// `once` is Stripe's idempotency key: the same key can never create two of the same thing.
async function stripe(method: "GET" | "POST", path: string, body: Record<string, unknown> = {}, once = "") {
  const key = env("STRIPE_SECRET_KEY");
  if (!key) throw new Error("STRIPE_SECRET_KEY is not set");
  const headers: Record<string, string> = { Authorization: `Bearer ${key}` };
  const init: RequestInit = { method, headers, signal: AbortSignal.timeout(12000) };
  if (method === "POST") {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    if (once) headers["Idempotency-Key"] = once;
    init.body = new URLSearchParams(flat(body)).toString();
  }
  let r = await fetch(`https://api.stripe.com/v1/${path}`, init);
  if (r.status === 409 && once) { // the same request is still running: wait for its answer instead of making a second one
    await new Promise((ok) => setTimeout(ok, 1200));
    r = await fetch(`https://api.stripe.com/v1/${path}`, { ...init, signal: AbortSignal.timeout(12000) });
  }
  const j = await r.json();
  if (!r.ok) throw new StripeError(j?.error?.message || `Stripe error ${r.status}`, j?.error?.code || "");
  return j;
}

// Database access as the server (service role is provided to the function by Supabase and never leaves it).
async function db(path: string, init: RequestInit = {}) {
  const k = env("SUPABASE_SERVICE_ROLE_KEY");
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    signal: AbortSignal.timeout(8000),
    headers: { apikey: k, Authorization: `Bearer ${k}`, "Content-Type": "application/json", ...(init.headers || {}) },
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`db ${r.status}: ${t}`);
  return t ? JSON.parse(t) : null;
}
async function upsertSub(row: Record<string, unknown>) {
  await db("subscriptions?on_conflict=user_id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ ...row, updated_at: new Date().toISOString() }),
  });
}
// Counts tries in the database (supabase/hardening.sql). If that isn't set up, the request goes through.
async function rateOk(k: string, max: number, secs: number) {
  try {
    return (await db("rpc/rate_ok", { method: "POST", body: JSON.stringify({ k, max_n: max, secs }) })) !== false;
  } catch (e) {
    console.error("rate limit not checked:", String(e).slice(0, 120));
    return true;
  }
}
async function getUser(req: Request): Promise<{ id: string; email: string } | null> {
  const a = req.headers.get("Authorization") || "";
  if (!/^Bearer .+/.test(a)) return null;
  const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { Authorization: a, apikey: env("SUPABASE_ANON_KEY") }, signal: AbortSignal.timeout(8000) });
  if (r.status >= 500) throw new Error(`auth ${r.status}`);
  if (!r.ok) return null;
  const u = await r.json();
  return u?.id ? { id: u.id, email: u.email || "" } : null;
}
// deno-lint-ignore no-explicit-any
const subRow = (uid: string, sub: any) => {
  const end = sub.current_period_end ?? sub.items?.data?.[0]?.current_period_end;
  return {
    user_id: uid,
    stripe_customer_id: typeof sub.customer === "string" ? sub.customer : sub.customer?.id,
    stripe_subscription_id: sub.id,
    status: sub.status,
    current_period_end: end ? new Date(end * 1000).toISOString() : null,
    // Stripe records "cancel at the end of the period" in either of these, depending on the billing mode.
    cancel_at_period_end: !!(sub.cancel_at_period_end || sub.cancel_at),
  };
};
const LIVE = ["active", "trialing"], OWES = ["past_due", "unpaid", "paused"];

// Starts a Stripe Checkout session for the $18.99 every-30-days plan and returns its URL.
// Nobody can be billed twice: it asks Stripe first, reuses an open checkout, and sends a failed card to billing instead of a second plan.
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const u = await getUser(req);
    if (!u) return json({ error: "Please sign in first." }, 401);
    if (!PRICE_ID) return json({ error: "Payments are not set up yet." }, 503);
    if (!(await rateOk(`pay:${u.id}`, 12, 600))) return json({ error: "Too many tries. Wait a few minutes, then try again. You haven’t been charged." }, 429);
    const site = siteOf(req);
    const rows = await db(`subscriptions?user_id=eq.${u.id}&select=stripe_customer_id,status`);
    const row = rows?.[0];
    if (row?.status === "comped") return json({ error: "You already have an active plan." }, 409);
    let cid: string = row?.stripe_customer_id || "";
    // deno-lint-ignore no-explicit-any
    let subs: any[] = [];
    if (cid) {
      try {
        subs = (await stripe("GET", `subscriptions?customer=${cid}&status=all&limit=20`)).data || [];
      } catch (e) {
        // A customer from Stripe's test mode doesn't exist in live mode. Start fresh.
        if ((e as StripeError).code !== "resource_missing") throw e;
        cid = "";
      }
    }
    const have = subs.find((s) => LIVE.includes(s.status));
    if (have) {
      await upsertSub(subRow(u.id, have));
      return json({ error: "You already have an active plan. Refresh this page to open it." }, 409);
    }
    if (subs.some((s) => OWES.includes(s.status))) {
      const p = await stripe("POST", "billing_portal/sessions", { customer: cid, return_url: `${site}/#profile` });
      return json({ url: p.url });
    }
    if (!cid) {
      const c = await stripe("POST", "customers", { email: u.email, metadata: { user_id: u.id } }, `cus_${u.id}_${row?.stripe_customer_id || "new"}`);
      cid = c.id as string;
      await upsertSub({ user_id: u.id, stripe_customer_id: cid, stripe_subscription_id: null, current_period_end: null, cancel_at_period_end: false, status: "none" });
    }
    const open = (await stripe("GET", `checkout/sessions?customer=${cid}&status=open&limit=10`)).data || [];
    let again = "";
    for (const s of open) {
      const same = s.url && s.metadata?.price === PRICE_ID && String(s.success_url).startsWith(`${site}/`) && s.expires_at * 1000 > Date.now() + 6e5;
      if (same && !again) again = s.url;
      else await stripe("POST", `checkout/sessions/${s.id}/expire`).catch((e) => console.error("expire:", e.message));
    }
    if (again) return json({ url: again });
    const s = await stripe("POST", "checkout/sessions", {
      mode: "subscription",
      customer: cid,
      client_reference_id: u.id,
      line_items: [{ price: PRICE_ID, quantity: 1 }],
      metadata: { price: PRICE_ID },
      subscription_data: { metadata: { user_id: u.id } },
      success_url: `${site}/?paid=1#dash`,
      cancel_url: `${site}/?canceled=1#dash`,
    }, `co_${cid}_${PRICE_ID}_${site.length}_${Math.floor(Date.now() / 6e4)}`);
    return json({ url: s.url });
  } catch (e) {
    console.error(e);
    return json({ error: "Could not start checkout. You haven’t been charged. Please try again." }, 500);
  }
});
