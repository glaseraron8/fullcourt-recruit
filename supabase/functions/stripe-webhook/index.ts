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

// Stripe calls this when a plan starts, renews, fails or ends. Turn "Verify JWT" off for this function only.
// It trusts nothing in the message but the event id, and asks Stripe for the rest. Repeats and late messages are harmless.
Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("ok");
  try {
    const text = await req.text();
    if (text.length > 500000) return new Response("too large", { status: 413 });
    let id = "";
    try { id = String(JSON.parse(text)?.id || ""); } catch { /* handled below */ }
    if (!/^evt_[A-Za-z0-9]{8,80}$/.test(id)) return new Response("bad event", { status: 400 });
    let ev;
    try {
      ev = await stripe("GET", `events/${id}`);
    } catch (e) {
      if ((e as StripeError).code === "resource_missing") return new Response("bad event", { status: 400 });
      throw e;
    }
    const obj = ev.data?.object || {};
    let subId = "";
    if (ev.type?.startsWith("customer.subscription.")) subId = obj.id;
    else if (ev.type === "checkout.session.completed" || ev.type?.startsWith("invoice.")) {
      const s = obj.subscription || obj.parent?.subscription_details?.subscription; // newer Stripe versions moved it
      subId = typeof s === "string" ? s : s?.id || "";
    }
    if (!subId) return new Response("ignored");
    let sub = await stripe("GET", `subscriptions/${subId}`);
    // An old plan ending must not switch off a newer one that is paid.
    if (!LIVE.includes(sub.status)) {
      const all = (await stripe("GET", `subscriptions?customer=${sub.customer}&status=all&limit=20`)).data || [];
      sub = all.find((s: { status: string }) => LIVE.includes(s.status)) || sub;
    }
    let uid: string = sub.metadata?.user_id || "";
    if (!uid) uid = (await db(`subscriptions?stripe_customer_id=eq.${sub.customer}&select=user_id`))?.[0]?.user_id || "";
    if (!uid) return new Response("no user");
    const now = (await db(`subscriptions?user_id=eq.${uid}&select=status`))?.[0];
    if (now?.status === "comped" && !LIVE.includes(sub.status)) return new Response("free access kept");
    try {
      await upsertSub(subRow(uid, sub));
    } catch (e) {
      if (/23503/.test(String(e))) return new Response("account deleted"); // nothing left to update
      throw e;
    }
    return new Response("ok");
  } catch (e) {
    console.error(e);
    return new Response("error", { status: 500 }); // Stripe tries again later
  }
});
