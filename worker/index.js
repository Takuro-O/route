// さいふにやさしいルート検索用の中継Worker。GoogleのAPIキーはここ(Secret)にだけ置く。
const ALLOWED_ORIGINS = ["https://takuro-o.github.io"];
const GOOGLE = {
  routes: {
    url: "https://routes.googleapis.com/directions/v2:computeRoutes",
    mask: "routes.duration,routes.distanceMeters,routes.description,routes.polyline.encodedPolyline,routes.travelAdvisory.tollInfo",
    daily: 60,          // 1人あたり1日(1検索=2回)
  },
  autocomplete: {
    url: "https://places.googleapis.com/v1/places:autocomplete",
    mask: null,
    daily: 300,
  },
};
const MAX_BODY = 8000;
// Google側の1日上限(Cloud Consoleの「ComputeRoutes per request quota per day」)に合わせる。変えたらここも直す
const GLOBAL_ROUTES = 150;

// 呼び出し回数の計測(日ごとに1キー。同時アクセスでは数件ずれることがある概算)
const jstDay = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
async function record(env, path, kind) {
  try {
    const k = "s:" + jstDay();
    const s = JSON.parse((await env.LIMITS.get(k)) || "{}");
    const e = (s[path] = s[path] || {});
    e[kind] = (e[kind] || 0) + 1;
    await env.LIMITS.put(k, JSON.stringify(s), { expirationTtl: 60 * 86400 });
  } catch {}
}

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
  async fetch(request, env, ctx) {
    const origin = request.headers.get("Origin") || "";
    if (!ALLOWED_ORIGINS.includes(origin)) return json({ error: { message: "forbidden" } }, 403);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });

    const path = new URL(request.url).pathname.replace(/^\/api\//, "");

    if (path === "config" && request.method === "GET") {
      return json({ mapsKey: env.MAPS_BROWSER_KEY || "" }, 200, origin);
    }

    if (path === "stats" && request.method === "GET") {
      const n = Math.min(30, Math.max(1, Number(new URL(request.url).searchParams.get("days")) || 7)), out = {};
      for (let i = 0; i < n; i++) {
        const d = new Date(Date.now() + 9 * 3600e3 - i * 86400e3).toISOString().slice(0, 10);
        const v = await env.LIMITS.get("s:" + d);
        if (v) out[d] = JSON.parse(v);
      }
      return json(out, 200, origin);
    }

    if (path === "quota" && request.method === "GET") {
      const s = JSON.parse((await env.LIMITS.get("s:" + jstDay())) || "{}").routes || {};
      const used = Object.entries(s).reduce((a, [k, v]) => a + (k === "miss" || (k.startsWith("err") && k !== "err429") ? v : 0), 0);
      return json({ routes: { used, limit: GLOBAL_ROUTES, left: Math.max(0, GLOBAL_ROUTES - used) } }, 200, origin);
    }

    const target = GOOGLE[path];
    if (!target || request.method !== "POST") return json({ error: { message: "not found" } }, 404, origin);
    if (!env.GOOGLE_API_KEY) return json({ error: { message: "server key not set" } }, 500, origin);

    const text = await request.text();
    if (text.length > MAX_BODY) return json({ error: { message: "too large" } }, 413, origin);
    try { JSON.parse(text); } catch { return json({ error: { message: "bad json" } }, 400, origin); }

    // 1人(IP)あたり・1日あたりの回数制限(日本時間の日付で区切る)
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const day = jstDay();
    const k = `${path}:${day}:${ip}`;
    const used = Number(await env.LIMITS.get(k)) || 0;
    if (used >= target.daily) { ctx.waitUntil(record(env, path, "limited")); return json({ error: { message: "daily limit", code: 429 } }, 429, origin); }
    await env.LIMITS.put(k, String(used + 1), { expirationTtl: 172800 });

    const headers = { "Content-Type": "application/json", "X-Goog-Api-Key": env.GOOGLE_API_KEY };
    if (target.mask) headers["X-Goog-FieldMask"] = target.mask;
    // 15秒で打ち切り、通信エラーか5xxなら1回だけやり直す
    let res = null, out = "";
    for (let t = 0; t < 2; t++) {
      try {
        res = await fetch(target.url, { method: "POST", headers, body: text, signal: AbortSignal.timeout(15000) });
        out = await res.text();
        if (res.status < 500) break;
      } catch { res = null; }
    }
    if (!res) { ctx.waitUntil(record(env, path, "err504")); return json({ error: { message: "upstream timeout", code: 504 } }, 504, origin); }
    ctx.waitUntil(record(env, path, res.ok ? "miss" : "err" + res.status));
    return new Response(out, { status: res.status, headers: { "Content-Type": "application/json", ...cors(origin) } });
  },
};
