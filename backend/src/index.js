const SITE_ORIGIN = "https://dinosem777-png.github.io";

function json(data, status=200, origin=SITE_ORIGIN) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type":"application/json; charset=utf-8",
      "access-control-allow-origin": origin,
      "access-control-allow-methods":"GET,POST,OPTIONS",
      "access-control-allow-headers":"Content-Type, X-Admin-Key",
      "vary":"Origin",
      "cache-control":"no-store"
    }
  });
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}
function firstArray(...values) {
  return values.find(Array.isArray) || [];
}
function safeInbound(item) {
  if (!item || typeof item !== "object") return null;
  const out = {};
  for (const key of ["id","name","tag","protocol","network","type","port","enabled","clients_count"]) {
    if (["string","number","boolean"].includes(typeof item[key])) out[key] = item[key];
  }
  return out;
}
function safeFederation(body) {
  const nodes = firstArray(body?.nodes, body?.data?.nodes, body?.result?.nodes);
  return {
    nodes_count: nodes.length,
    online_nodes: nodes.filter(n => n?.online === true).length,
    nodes: nodes.map(n => ({
      id: n?.id ?? null,
      name: typeof n?.name === "string" ? n.name : null,
      online: n?.online === true,
      inbounds_count: firstArray(n?.inbounds, n?.data?.inbounds).length,
      inbounds: firstArray(n?.inbounds, n?.data?.inbounds).map(safeInbound).filter(Boolean)
    }))
  };
}
function safeInbounds(body) {
  const items = firstArray(body?.inbounds, body?.data?.inbounds, body?.result?.inbounds, body?.data, body?.result, body);
  return { count: items.length, items: items.map(safeInbound).filter(Boolean) };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";
    if (request.method === "OPTIONS") {
      if (origin && origin !== SITE_ORIGIN) return new Response(null,{status:403});
      return new Response(null,{status:204,headers:{
        "access-control-allow-origin":SITE_ORIGIN,
        "access-control-allow-methods":"GET,POST,OPTIONS",
        "access-control-allow-headers":"Content-Type, X-Admin-Key",
        "access-control-max-age":"86400",
        "vary":"Origin"
      }});
    }
    if (origin && origin !== SITE_ORIGIN) return json({ok:false,error:"origin_not_allowed"},403);

    if (url.pathname === "/health" && request.method === "GET") {
      return json({ok:true,service:"dimasvpn-api",database:!!env.DB ? "bound" : "not_configured"});
    }

    if (url.pathname === "/api/config-check" && request.method === "GET") {
      return json({
        ok: true,
        bindings: {
          DB: !!env.DB,
          ADMIN_SETUP_KEY: !!env.ADMIN_SETUP_KEY,
          H1_PANEL_BASE_URL: !!env.H1_PANEL_BASE_URL,
          H1_PANEL_API_TOKEN: !!env.H1_PANEL_API_TOKEN
        }
      });
    }

    // Admin diagnostic returns a strict allow-list summary only.
    // Raw H1 payloads can contain Reality private keys, UUIDs and subscription URLs.
    if (url.pathname === "/api/admin/h1-check" && request.method === "POST") {
      if (!env.ADMIN_SETUP_KEY) return json({ok:false,error:"admin_key_secret_missing"},503);
      const suppliedAdminKey = request.headers.get("X-Admin-Key");
      if (!suppliedAdminKey) return json({ok:false,error:"admin_key_header_missing"},401);
      if (suppliedAdminKey !== env.ADMIN_SETUP_KEY) return json({ok:false,error:"admin_key_mismatch"},401);
      if (!env.H1_PANEL_BASE_URL || !env.H1_PANEL_API_TOKEN) {
        return json({ok:false,error:"h1_secrets_not_configured"},503);
      }
      const base = env.H1_PANEL_BASE_URL.replace(/\\/+$/,"");
      const headers = { "Authorization": "Bearer " + env.H1_PANEL_API_TOKEN, "Accept":"application/json" };
      const results = {};
      for (const [key,path] of [["federation","/fed/lagg"],["inbounds","/inbounds"]]) {
        try {
          const response = await fetch(base + path,{headers,signal:AbortSignal.timeout(20000)});
          const body = await response.json().catch(()=>({}));
          const apiOk = response.ok && body?.ok !== false;
          results[key] = {
            http_status: response.status,
            ok: apiOk,
            ...(key === "federation" ? safeFederation(body) : safeInbounds(body))
          };
        } catch (e) {
          results[key] = {ok:false,error:"h1_request_failed"};
        }
      }
      return json({ok:results.federation.ok && results.inbounds.ok,results});
    }

    if (url.pathname === "/api/checkout" || url.pathname === "/api/paydex/webhook") {
      return json({ok:false,error:"payments_not_configured"},503);
    }
    return json({ok:false,error:"not_found"},404);
  }
};
