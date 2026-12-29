// Finds a school's men's basketball coaches on its official athletics site, then VERIFIES each name
// by fetching the cited page and checking the name really appears there. Unverified names are dropped.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const strip = (h: string) => h.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/g, " ").replace(/&nbsp;|&#160;/g, " ").replace(/\s+/g, " ").toLowerCase();
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } });
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return json({ error: "sign in required" }, 401);
  const { school, division, conference, state } = await req.json();
  if (typeof school !== "string" || !school || JSON.stringify([school, division, conference, state]).length > 400) return json({ error: "school required" }, 400);
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: hit } = await admin.from("coach_cache").select("data,checked_at").eq("school", school).maybeSingle();
  if (hit && Date.now() - new Date(hit.checked_at).getTime() < (hit.data?.coaches?.length ? 14 : 1) * 864e5) return json(hit.data);
  // Same daily limits as the AI writer (supabase/limits.sql). No answer means no lookup.
  const { data: ok } = await sb.rpc("take_ai");
  if (ok !== true) return json({ error: "Daily limit reached" }, 429);
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": Deno.env.get("ANTHROPIC_API_KEY")!, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({
      model: Deno.env.get("ANTHROPIC_MODEL") ?? "claude-sonnet-5-5", max_tokens: 1500,
      tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 4 }],
      messages: [{ role: "user", content: `Find the CURRENT men's basketball coaching staff (head coach and assistants) of ${school} (${division ?? ""}, ${conference ?? ""}, ${state ?? ""}). Use the school's official athletics website staff page. Reply with ONLY JSON: {"coaches":[{"name":"First Last","title":"...","source_url":"https://..."}]}. source_url must be the official page that lists that person. Never guess; return {"coaches":[]} if you cannot find it.` }],
    }),
  });
  if (!r.ok) return json({ error: "lookup failed" }, 502);
  const text = ((await r.json()).content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
  let cand: any[] = []; try { cand = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)).coaches ?? []; } catch { /* none */ }
  const checked = new Date().toISOString().slice(0, 10), pages = new Map<string, string>(), coaches: any[] = [];
  for (const c of cand.slice(0, 8)) {
    try {
      const u = new URL(c.source_url); if (u.protocol !== "https:") continue;
      if (!pages.has(u.href)) { const p = await fetch(u.href, { signal: AbortSignal.timeout(8000), headers: { "user-agent": "Mozilla/5.0 FullCourtRecruit" } }); pages.set(u.href, p.ok ? strip(await p.text()) : ""); }
      const t = pages.get(u.href)!, parts = String(c.name).toLowerCase().trim().split(/\s+/);
      if (parts.length >= 2 && t.includes(parts[0]) && t.includes(parts[parts.length - 1]) && /basketball|coach/.test(t))
        coaches.push({ name: c.name, title: c.title, url: u.href, checked, verified: true });
    } catch { /* skip unverifiable */ }
  }
  const out = { coaches, checked };
  await admin.from("coach_cache").upsert({ school, data: out, checked_at: new Date().toISOString() });
  return json(out);
});
