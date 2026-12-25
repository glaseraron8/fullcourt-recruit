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
const SITE_URL = (env("SITE_URL") || "https://fullcourt-recruit.vercel.app").replace(/\/$/, "");
const PRICE_ID = env("STRIPE_PRICE_ID");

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
async function stripe(method: "GET" | "POST", path: string, body: Record<string, unknown> = {}) {
  const key = env("STRIPE_SECRET_KEY");
  if (!key) throw new Error("STRIPE_SECRET_KEY is not set");
  const init: RequestInit = { method, headers: { Authorization: `Bearer ${key}` } };
  if (method === "POST") {
    (init.headers as Record<string, string>)["Content-Type"] = "application/x-www-form-urlencoded";
    init.body = new URLSearchParams(flat(body)).toString();
  }
  const r = await fetch(`https://api.stripe.com/v1/${path}`, init);
  const j = await r.json();
  if (!r.ok) throw new Error(j?.error?.message || `Stripe error ${r.status}`);
  return j;
}

// Database access as the server (service role is provided to the function by Supabase and never leaves it).
async function db(path: string, init: RequestInit = {}) {
  const k = env("SUPABASE_SERVICE_ROLE_KEY");
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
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
async function getUser(req: Request): Promise<{ id: string; email: string } | null> {
  const a = req.headers.get("Authorization") || "";
  if (!/^Bearer .+/.test(a)) return null;
  const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { Authorization: a, apikey: env("SUPABASE_ANON_KEY") } });
  if (!r.ok) return null;
  const u = await r.json();
  return u?.id ? { id: u.id, email: u.email || "" } : null;
}


// Receives Stripe event notices. It never trusts the request body: it takes only the event id and
// fetches the real event and the current subscription from Stripe with the secret key.
// Deploy this function with "Verify JWT" turned OFF, because Stripe does not send a Supabase token.
Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("ok");
  try {
    const body = JSON.parse(await req.text());
    const id = String(body?.id || "");
    if (!/^evt_[A-Za-z0-9]+$/.test(id)) return new Response("bad event", { status: 400 });
    const ev = await stripe("GET", `events/${id}`);
    const obj = ev.data?.object || {};
    let subId = "";
    if (ev.type?.startsWith("customer.subscription.")) subId = obj.id;
    else if (ev.type === "checkout.session.completed" || ev.type?.startsWith("invoice.")) subId = typeof obj.subscription === "string" ? obj.subscription : obj.subscription?.id || "";
    if (!subId) return new Response("ignored");
    const sub = await stripe("GET", `subscriptions/${subId}`);
    let uid: string = sub.metadata?.user_id || "";
    if (!uid) {
      const r = await db(`subscriptions?stripe_customer_id=eq.${sub.customer}&select=user_id`);
      uid = r?.[0]?.user_id || "";
    }
    if (!uid) return new Response("no user");
    const end = sub.current_period_end ?? sub.items?.data?.[0]?.current_period_end;
    await upsertSub({
      user_id: uid,
      stripe_customer_id: sub.customer,
      stripe_subscription_id: sub.id,
      status: sub.status,
      current_period_end: end ? new Date(end * 1000).toISOString() : null,
      cancel_at_period_end: !!sub.cancel_at_period_end,
    });
    return new Response("ok");
  } catch (e) {
    console.error(e);
    return new Response("error", { status: 500 });
  }
});
