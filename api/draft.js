// Vercel serverless function: writes recruiting drafts with Claude.
// Needs env vars: ANTHROPIC_API_KEY (secret), SUPABASE_URL, SUPABASE_ANON_KEY.
// Only signed-in users can call it, and input size is capped.
module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return res.status(503).json({ error: "AI not configured" });
  const tok = (req.headers.authorization || "").replace(/^Bearer /, "");
  if (!tok) return res.status(401).json({ error: "Sign in required" });
  try {
    const u = await fetch(process.env.SUPABASE_URL + "/auth/v1/user", {
      headers: { Authorization: "Bearer " + tok, apikey: process.env.SUPABASE_ANON_KEY },
    });
    if (!u.ok) return res.status(401).json({ error: "Invalid session" });
    const prompt = (req.body && req.body.prompt) || "";
    if (typeof prompt !== "string" || !prompt || prompt.length > 20000) return res.status(400).json({ error: "Bad prompt" });
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: process.env.DRAFT_MODEL || "claude-sonnet-5-5", max_tokens: 900, messages: [{ role: "user", content: prompt }] }),
    });
    if (!r.ok) return res.status(502).json({ error: "AI error " + r.status });
    const j = await r.json();
    const text = ((j.content || []).find((b) => b.type === "text") || {}).text || "";
    return res.status(200).json({ text });
  } catch (e) {
    return res.status(500).json({ error: "Server error" });
  }
};
