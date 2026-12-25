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


// Opens Stripe's customer portal (update card, see receipts, cancel) for the signed-in user.
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const u = await getUser(req);
    if (!u) return json({ error: "Please sign in first." }, 401);
    const rows = await db(`subscriptions?user_id=eq.${u.id}&select=stripe_customer_id`);
    const cid = rows?.[0]?.stripe_customer_id;
    if (!cid) return json({ error: "No billing account found yet." }, 404);
    const s = await stripe("POST", "billing_portal/sessions", { customer: cid, return_url: `${SITE_URL}/#profile` });
    return json({ url: s.url });
  } catch (e) {
    console.error(e);
    return json({ error: "Could not open billing. Please try again." }, 500);
  }
});
