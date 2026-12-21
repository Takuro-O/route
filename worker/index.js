// 料金上限ルート用の中継Worker。GoogleのAPIキーはここ(Secret)にだけ置く。
const ALLOWED_ORIGINS = ["https://takuro-o.github.io"];
const GOOGLE = {
  routes: {
    url: "https://routes.googleapis.com/directions/v2:computeRoutes",
    mask: "routes.duration,routes.distanceMeters,routes.description,routes.polyline.encodedPolyline,routes.travelAdvisory.tollInfo",
    daily: 60,          // 1人あたり1日(1検索=2回)
    cache: 3600,        // 同じ検索は1時間(「今すぐ」は30分区切り)使い回す
  },
  autocomplete: {
    url: "https://places.googleapis.com/v1/places:autocomplete",
    mask: null,
    daily: 300,
  },
  searchtext: {
    url: "https://places.googleapis.com/v1/places:searchText",
    mask: "places.id,places.displayName,places.location",
    daily: 30,
    cache: 2592000,     // ICの場所は変わらないので30日
  },
};
const MAX_BODY = 8000;

function cors(origin) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}
const json = (obj, status, origin) =>
  new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json", ...(origin ? cors(origin) : {}) } });

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    if (!ALLOWED_ORIGINS.includes(origin)) return json({ error: { message: "forbidden" } }, 403);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });

    const path = new URL(request.url).pathname.replace(/^\/api\//, "");

    if (path === "config" && request.method === "GET") {
      return json({ mapsKey: env.MAPS_BROWSER_KEY || "" }, 200, origin);
    }

    const target = GOOGLE[path];
    if (!target || request.method !== "POST") return json({ error: { message: "not found" } }, 404, origin);
    if (!env.GOOGLE_API_KEY) return json({ error: { message: "server key not set" } }, 500, origin);

    const text = await request.text();
    if (text.length > MAX_BODY) return json({ error: { message: "too large" } }, 413, origin);
    try { JSON.parse(text); } catch { return json({ error: { message: "bad json" } }, 400, origin); }

    // 保存済みの結果があれば、Googleを呼ばずに返す(回数にも数えない)
    let cacheKey = null;
    if (target.cache) {
      const jst = new Date(Date.now() + 9 * 3600e3);
      const slot = jst.toISOString().slice(0, 13) + (jst.getUTCMinutes() < 30 ? "a" : "b");
      const norm = JSON.stringify(JSON.parse(text));
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${path}|${path === "routes" ? slot : ""}|${norm}`));
      cacheKey = "c:" + [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
      const hit = await env.LIMITS.get(cacheKey);
      if (hit) return new Response(hit, { status: 200, headers: { "Content-Type": "application/json", "X-Cache": "HIT", ...cors(origin) } });
    }

    // 1人(IP)あたり・1日あたりの回数制限(日本時間の日付で区切る)
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const day = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
    const k = `${path}:${day}:${ip}`;
    const used = Number(await env.LIMITS.get(k)) || 0;
    if (used >= target.daily) return json({ error: { message: "daily limit", code: 429 } }, 429, origin);
    await env.LIMITS.put(k, String(used + 1), { expirationTtl: 172800 });

    const headers = { "Content-Type": "application/json", "X-Goog-Api-Key": env.GOOGLE_API_KEY };
    if (target.mask) headers["X-Goog-FieldMask"] = target.mask;
    const res = await fetch(target.url, { method: "POST", headers, body: text });
    const out = await res.text();
    if (cacheKey && res.ok && out.length < 20e6) await env.LIMITS.put(cacheKey, out, { expirationTtl: target.cache });
    return new Response(out, { status: res.status, headers: { "Content-Type": "application/json", "X-Cache": "MISS", ...cors(origin) } });
  },
};
