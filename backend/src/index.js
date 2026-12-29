const SITE_ORIGIN = "https://dimasvpn.pages.dev";
const TELEGRAM_REDIRECT_URI = "https://dimasvpn-site.dinosem777.workers.dev/auth/telegram/callback";
const TELEGRAM_ISSUER = "https://oauth.telegram.org";
const TELEGRAM_DEFAULT_CLIENT_ID = "9010904754";

const PLANS = {
  "3d": { days: 3, amount: 50 },
  "7d": { days: 7, amount: 100 },
  "1m": { days: 30, amount: 300 },
  "3m": { days: 90, amount: 800 },
  "1y": { days: 365, amount: 2000 }
};

function json(data, status=200, origin=SITE_ORIGIN) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type":"application/json; charset=utf-8",
      "access-control-allow-origin": origin,
      "access-control-allow-methods":"GET,POST,OPTIONS",
      "access-control-allow-headers":"Content-Type, Authorization, X-Admin-Key, X-Bot-Key",
      "vary":"Origin",
      "cache-control":"no-store"
    }
  });
}
function arr(...values) { return values.find(Array.isArray) || []; }
function safeInbound(item) {
  if (!item || typeof item !== "object") return null;
  const out = {};
  for (const key of ["id","name","tag","protocol","network","type","port","enabled","clients_count"]) {
    if (["string","number","boolean"].includes(typeof item[key])) out[key] = item[key];
  }
  return out;
}
function safeFederation(body) {
  const nodes = arr(body?.nodes, body?.data?.nodes, body?.result?.nodes);
  return {
    nodes_count: nodes.length,
    online_nodes: nodes.filter(n => n?.online === true).length,
    nodes: nodes.map(n => ({
      id: String(n?.id ?? ""),
      name: typeof n?.name === "string" ? n.name : null,
      online: n?.online === true,
      inbounds_count: arr(n?.inbounds, n?.data?.inbounds).length,
      inbounds: arr(n?.inbounds, n?.data?.inbounds).map(safeInbound).filter(Boolean)
    }))
  };
}
function safeInbounds(body) {
  const items = arr(body?.inbounds, body?.data?.inbounds, body?.result?.inbounds, body?.data, body?.result, body);
  return { count: items.length, items: items.map(safeInbound).filter(Boolean) };
}
function inboundItems(body) {
  return arr(body?.inbounds, body?.data?.inbounds, body?.result?.inbounds, body?.data, body?.result, body);
}
function clientObject(body) {
  return body?.client || body?.data?.client || body?.result?.client || body?.data || body?.result || body;
}
async function h1Request(env, path, method="GET", payload=null) {
  const base = env.H1_PANEL_BASE_URL.replace(/\/+$/, "");
  const headers = {
    "Authorization": "Bearer " + env.H1_PANEL_API_TOKEN,
    "Accept": "application/json"
  };
  if (payload !== null) headers["Content-Type"] = "application/json";
  const response = await fetch(base + path, {
    method,
    headers,
    body: payload === null ? undefined : JSON.stringify(payload),
    signal: AbortSignal.timeout(20000)
  });
  const body = await response.json().catch(() => ({}));
  return { status: response.status, ok: response.ok && body?.ok !== false, body };
}
let schemaReady = null;
async function ensureSchema(db) {
  if (schemaReady) return schemaReady;
  schemaReady = (async () => {
  await db.prepare(`CREATE TABLE IF NOT EXISTS vpn_subscriptions (
    telegram_id TEXT PRIMARY KEY,
    client_name TEXT NOT NULL UNIQUE,
    client_uuid TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    subscription_url TEXT,
    status TEXT NOT NULL DEFAULT 'provisioning',
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS bot_payment_events (
    event_id TEXT PRIMARY KEY,
    telegram_id TEXT NOT NULL,
    plan_code TEXT NOT NULL,
    amount_rub INTEGER NOT NULL,
    target_expires_at INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    result_json TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`).run();

  await ensureAccountSchema(db);
  await db.prepare(`CREATE TABLE IF NOT EXISTS telegram_oauth_states (
    state_hash TEXT PRIMARY KEY, verifier TEXT NOT NULL, nonce TEXT NOT NULL,
    expires_at INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS telegram_login_tickets (
    ticket_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, telegram_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`).run();
  })();
  try {
    await schemaReady;
  } catch (error) {
    schemaReady = null;
    throw error;
  }
}
async function ensureAccountSchema(db) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY, email TEXT UNIQUE, email_verified_at INTEGER,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS account_identities (
    id TEXT PRIMARY KEY, account_id TEXT NOT NULL, provider TEXT NOT NULL,
    provider_user_id TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(provider, provider_user_id), UNIQUE(account_id, provider),
    FOREIGN KEY(account_id) REFERENCES accounts(id)
  )`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS account_sessions (
    token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, expires_at INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, last_seen_at INTEGER,
    FOREIGN KEY(account_id) REFERENCES accounts(id)
  )`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS email_login_codes (
    id TEXT PRIMARY KEY, email TEXT NOT NULL, code_hash TEXT NOT NULL,
    expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
    consumed_at INTEGER, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS telegram_link_codes (
    code_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, expires_at INTEGER NOT NULL,
    consumed_at INTEGER, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(account_id) REFERENCES accounts(id)
  )`).run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_account_identities_account ON account_identities(account_id)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_account_sessions_account ON account_sessions(account_id)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_email_login_codes_email ON email_login_codes(email, created_at)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_telegram_link_codes_account ON telegram_link_codes(account_id)").run();
}
async function readSubscription(db, telegramId) {
  return await db.prepare("SELECT * FROM vpn_subscriptions WHERE telegram_id = ?")
    .bind(telegramId).first();
}
function adminAuthorized(request, env) {
  return !!env.ADMIN_SETUP_KEY && request.headers.get("X-Admin-Key") === env.ADMIN_SETUP_KEY;
}
function botAuthorized(request, env) {
  return !!env.BOT_API_KEY && request.headers.get("X-Bot-Key") === env.BOT_API_KEY;
}
async function topology(env) {
  const [fed, local] = await Promise.all([
    h1Request(env, "/fed/lagg"),
    h1Request(env, "/inbounds")
  ]);
  if (!fed.ok || !local.ok) throw new Error("h1_topology_unavailable");
  const nodes = arr(fed.body?.nodes, fed.body?.data?.nodes, fed.body?.result?.nodes);
  const localInbounds = inboundItems(local.body).filter(x => x?.enabled !== false && String(x?.protocol || "").toLowerCase() === "vless");
  if (!nodes.length || !localInbounds.length) throw new Error("h1_topology_incomplete");
  const remotes = nodes.map(node => ({
    id: String(node?.id ?? ""),
    online: node?.online === true,
    inbounds: arr(node?.inbounds, node?.data?.inbounds)
      .filter(x => x?.enabled !== false && String(x?.protocol || "").toLowerCase() === "vless")
  }));
  if (remotes.some(n => !n.id || !n.online || !n.inbounds.length)) throw new Error("h1_node_unavailable");
  return {
    primary: { id: null, inbounds: localInbounds },
    remotes
  };
}
function inboundIds(items) {
  return items.map(x => x?.id).filter(x => x !== undefined && x !== null).map(String);
}
async function getNodeClient(env, nodeId, name) {
  const suffix = "/clients/" + encodeURIComponent(name);
  return nodeId === null
    ? await h1Request(env, suffix)
    : await h1Request(env, "/fed/lproxy/" + encodeURIComponent(nodeId) + suffix);
}
async function createNodeClient(env, nodeId, name, uuid, expiresAt, ids) {
  const existing = await getNodeClient(env, nodeId, name);
  if (existing.ok) {
    const found = clientObject(existing.body);
    if (found?.uuid !== uuid) throw new Error("h1_client_name_conflict");
    return;
  }
  if (existing.status !== 404 && existing.body?.error !== "user_not_found") {
    throw new Error("h1_client_lookup_failed");
  }
  const payload = {
    name, uuid, days: 1, expires_at: expiresAt,
    traffic_limit_gb: 0, device_limit: 3,
    inbound_ids: ids, manual: true
  };
  const path = nodeId === null
    ? "/create"
    : "/fed/lproxy/" + encodeURIComponent(nodeId) + "/create";
  const created = await h1Request(env, path, "POST", payload);
  if (created.ok) return;
  if (created.status === 409) {
    const check = await getNodeClient(env, nodeId, name);
    if (check.ok && clientObject(check.body)?.uuid === uuid) return;
  }
  throw new Error("h1_client_create_failed");
}
async function setNodeExpiry(env, nodeId, name, expiresAt) {
  const suffix = "/clients/" + encodeURIComponent(name);
  const path = nodeId === null
    ? suffix
    : "/fed/lproxy/" + encodeURIComponent(nodeId) + suffix;
  const updated = await h1Request(env, path, "PATCH", { expires_at: expiresAt });
  if (!updated.ok) throw new Error("h1_client_renew_failed");
}
async function provisionOrRenew(env, subscription, targetExpiry) {
  const layout = await topology(env);
  const nodes = [layout.primary, ...layout.remotes];
  for (const node of nodes) {
    const ids = inboundIds(node.inbounds);
    if (!ids.length) throw new Error("h1_inbounds_missing");
    await createNodeClient(env, node.id, subscription.client_name, subscription.client_uuid, targetExpiry, ids);
  }
  // Absolute expiry makes retries idempotent: the same event cannot add days twice.
  for (const node of nodes) {
    await setNodeExpiry(env, node.id, subscription.client_name, targetExpiry);
  }
  const primaryClient = await getNodeClient(env, null, subscription.client_name);
  if (!primaryClient.ok) throw new Error("h1_primary_client_read_failed");
  const client = clientObject(primaryClient.body);
  const subscriptionUrl = client?.subscription_url || client?.sub_url ||
    primaryClient.body?.subscription_url || primaryClient.body?.sub_url || "";
  if (!subscriptionUrl || typeof subscriptionUrl !== "string") throw new Error("h1_subscription_url_missing");
  return subscriptionUrl;
}
async function activate(request, env) {
  if (!env.BOT_API_KEY) return json({ok:false,error:"bot_api_key_missing"},503);
  if (!botAuthorized(request, env)) return json({ok:false,error:"unauthorized"},401);
  if (!env.DB || !env.H1_PANEL_BASE_URL || !env.H1_PANEL_API_TOKEN) {
    return json({ok:false,error:"service_not_configured"},503);
  }
  let input;
  try { input = await request.json(); } catch { return json({ok:false,error:"invalid_json"},400); }
  const telegramId = String(input?.telegram_id ?? "");
  const eventId = String(input?.payment_event_id ?? "");
  const planCode = String(input?.plan_code ?? "");
  const amount = Number(input?.amount_rub);
  const plan = PLANS[planCode];
  if (!/^\d{5,20}$/.test(telegramId) || !eventId || eventId.length > 200 ||
      !plan || !Number.isInteger(amount) || amount !== plan.amount) {
    return json({ok:false,error:"invalid_activation_request"},400);
  }

  try {
    await ensureSchema(env.DB);
    let event = await env.DB.prepare("SELECT * FROM bot_payment_events WHERE event_id = ?")
      .bind(eventId).first();
    if (event) {
      if (event.telegram_id !== telegramId || event.plan_code !== planCode || event.amount_rub !== amount) {
        return json({ok:false,error:"payment_event_conflict"},409);
      }
      if (event.status === "processed" && event.result_json) {
        return json(JSON.parse(event.result_json));
      }
    } else {
      const current = await readSubscription(env.DB, telegramId);
      const target = Math.max(Number(current?.expires_at || 0), Math.floor(Date.now()/1000)) + plan.days * 86400;
      await env.DB.prepare(`INSERT OR IGNORE INTO bot_payment_events
        (event_id,telegram_id,plan_code,amount_rub,target_expires_at,status)
        VALUES (?,?,?,?,?,'pending')`)
        .bind(eventId,telegramId,planCode,amount,target).run();
      event = await env.DB.prepare("SELECT * FROM bot_payment_events WHERE event_id = ?")
        .bind(eventId).first();
    }

    let subscription = await readSubscription(env.DB, telegramId);
    if (!subscription) {
      const clientName = "tg_" + telegramId;
      const uuid = crypto.randomUUID();
      await env.DB.prepare(`INSERT OR IGNORE INTO vpn_subscriptions
        (telegram_id,client_name,client_uuid,expires_at,status)
        VALUES (?,?,?,?,'provisioning')`)
        .bind(telegramId,clientName,uuid,event.target_expires_at).run();
      subscription = await readSubscription(env.DB, telegramId);
    }
    if (!subscription) throw new Error("subscription_record_unavailable");

    const targetExpiry = Number(event.target_expires_at);
    if (!Number.isInteger(targetExpiry) || targetExpiry <= Math.floor(Date.now()/1000)) {
      throw new Error("invalid_target_expiry");
    }
    const subscriptionUrl = await provisionOrRenew(env, subscription, targetExpiry);
    await env.DB.prepare(`UPDATE vpn_subscriptions
      SET expires_at = ?, subscription_url = ?, status = 'active', updated_at = CURRENT_TIMESTAMP
      WHERE telegram_id = ?`)
      .bind(targetExpiry,subscriptionUrl,telegramId).run();

    const result = {
      ok: true,
      telegram_id: telegramId,
      plan_code: planCode,
      amount_rub: amount,
      expires_at: targetExpiry,
      subscription_url: subscriptionUrl
    };
    await env.DB.prepare(`UPDATE bot_payment_events
      SET status = 'processed', result_json = ?, updated_at = CURRENT_TIMESTAMP
      WHERE event_id = ?`)
      .bind(JSON.stringify(result),eventId).run();
    return json(result);
  } catch (error) {
    // Keep the event retryable. Never expose raw H1 responses or credentials.
    return json({ok:false,error:"activation_incomplete",retryable:true},502);
  }
}
async function subscriptionStatus(request, env) {
  if (!env.BOT_API_KEY) return json({ok:false,error:"bot_api_key_missing"},503);
  if (!botAuthorized(request, env)) return json({ok:false,error:"unauthorized"},401);
  if (!env.DB) return json({ok:false,error:"database_not_configured"},503);
  const url = new URL(request.url);
  const telegramId = url.searchParams.get("telegram_id") || "";
  if (!/^\d{5,20}$/.test(telegramId)) return json({ok:false,error:"invalid_telegram_id"},400);
  await ensureSchema(env.DB);
  const sub = await readSubscription(env.DB, telegramId);
  if (!sub) return json({ok:true,active:false});
  return json({
    ok:true,active:sub.status === "active" && Number(sub.expires_at) > Math.floor(Date.now()/1000),
    expires_at:Number(sub.expires_at),subscription_url:sub.subscription_url || null
  });
}


function b64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
}
function decodeB64url(value) {
  const normalized = value.replace(/-/g,"+").replace(/_/g,"/");
  const binary = atob(normalized + "=".repeat((4-normalized.length%4)%4));
  return Uint8Array.from(binary, c => c.charCodeAt(0));
}
function randomString(size=32) {
  const bytes = crypto.getRandomValues(new Uint8Array(size));
  return b64url(bytes);
}
async function hashHex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2,"0")).join("");
}
async function hashB64(value) {
  return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
}
function decodeJwtPart(part) {
  return JSON.parse(new TextDecoder().decode(decodeB64url(part)));
}
async function verifyTelegramIdToken(token, clientId, expectedNonce) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) throw new Error("invalid_id_token");
  const header = decodeJwtPart(parts[0]);
  const claims = decodeJwtPart(parts[1]);
  if (header.alg !== "RS256" || !header.kid) throw new Error("unexpected_signing_algorithm");
  const jwksResponse = await fetch(TELEGRAM_ISSUER + "/.well-known/jwks.json", { cf:{cacheTtl:300,cacheEverything:true} });
  if (!jwksResponse.ok) throw new Error("jwks_unavailable");
  const jwks = await jwksResponse.json();
  const jwk = (jwks.keys || []).find(key => key.kid === header.kid && key.kty === "RSA");
  if (!jwk) throw new Error("signing_key_not_found");
  const publicKey = await crypto.subtle.importKey("jwk", jwk, {
    name:"RSASSA-PKCS1-v1_5", hash:"SHA-256"
  }, false, ["verify"]);
  const signedData = new TextEncoder().encode(parts[0] + "." + parts[1]);
  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5", publicKey, decodeB64url(parts[2]), signedData
  );
  const now = Math.floor(Date.now()/1000);
  const audOk = Array.isArray(claims.aud) ? claims.aud.includes(clientId) : claims.aud === clientId;
  if (!valid || claims.iss !== TELEGRAM_ISSUER || !audOk ||
      !Number.isFinite(claims.exp) || claims.exp <= now ||
      !Number.isFinite(claims.iat) || claims.iat > now + 60 ||
      claims.nonce !== expectedNonce || !/^\d{5,20}$/.test(String(claims.sub || ""))) {
    throw new Error("id_token_validation_failed");
  }
  return claims;
}
async function telegramStart(env) {
  const clientId = String(env.TELEGRAM_CLIENT_ID || TELEGRAM_DEFAULT_CLIENT_ID);
  if (!env.DB || !env.TELEGRAM_CLIENT_SECRET) return new Response("Telegram login is not configured", {status:503});
  const state = randomString(32), nonce = randomString(32), verifier = randomString(48);
  const stateHash = await hashHex(state);
  await ensureSchema(env.DB);
  await env.DB.prepare("DELETE FROM telegram_oauth_states WHERE expires_at <= ?").bind(Math.floor(Date.now()/1000)).run();
  await env.DB.prepare("INSERT INTO telegram_oauth_states (state_hash,verifier,nonce,expires_at) VALUES (?,?,?,?)")
    .bind(stateHash,verifier,nonce,Math.floor(Date.now()/1000)+600).run();
  const challenge = await hashB64(verifier);
  const auth = new URL(TELEGRAM_ISSUER + "/auth");
  auth.search = new URLSearchParams({
    client_id:clientId, redirect_uri:TELEGRAM_REDIRECT_URI,
    response_type:"code", scope:"openid profile", state,
    nonce, code_challenge:challenge, code_challenge_method:"S256"
  }).toString();
  return Response.redirect(auth.toString(), 302);
}
async function telegramCallback(request, env) {
  const url = new URL(request.url);
  const fail = code => Response.redirect(SITE_ORIGIN + "/?telegram_error=" + encodeURIComponent(code), 302);
  if (url.searchParams.has("error")) return fail("login_cancelled");
  const code = url.searchParams.get("code") || "";
  const state = url.searchParams.get("state") || "";
  if (!code || !state || !env.TELEGRAM_CLIENT_SECRET || !env.DB) return fail("login_not_configured");
  try {
    await ensureSchema(env.DB);
    const stateHash = await hashHex(state);
    const saved = await env.DB.prepare("SELECT * FROM telegram_oauth_states WHERE state_hash = ? AND expires_at > ?")
      .bind(stateHash,Math.floor(Date.now()/1000)).first();
    if (!saved) return fail("invalid_or_expired_state");
    await env.DB.prepare("DELETE FROM telegram_oauth_states WHERE state_hash = ?").bind(stateHash).run();
    const clientId = String(env.TELEGRAM_CLIENT_ID || TELEGRAM_DEFAULT_CLIENT_ID);
    const basic = btoa(clientId + ":" + env.TELEGRAM_CLIENT_SECRET);
    const tokenResponse = await fetch(TELEGRAM_ISSUER + "/token", {
      method:"POST",
      headers:{"content-type":"application/x-www-form-urlencoded","authorization":"Basic " + basic},
      body:new URLSearchParams({
        grant_type:"authorization_code",code,redirect_uri:TELEGRAM_REDIRECT_URI,
        client_id:clientId,code_verifier:saved.verifier
      })
    });
    const tokenData = await tokenResponse.json().catch(() => ({}));
    if (!tokenResponse.ok || !tokenData.id_token) return fail("token_exchange_failed");
    const claims = await verifyTelegramIdToken(tokenData.id_token,clientId,saved.nonce);
    const telegramId = String(claims.sub);
    let identity = await env.DB.prepare(
      "SELECT account_id FROM account_identities WHERE provider = 'telegram' AND provider_user_id = ?"
    ).bind(telegramId).first();
    let accountId = identity?.account_id;
    if (!accountId) {
      accountId = crypto.randomUUID();
      await env.DB.prepare("INSERT INTO accounts (id) VALUES (?)").bind(accountId).run();
      await env.DB.prepare(
        "INSERT INTO account_identities (id,account_id,provider,provider_user_id) VALUES (?,?,'telegram',?)"
      ).bind(crypto.randomUUID(),accountId,telegramId).run();
    }
    const ticket = randomString(32);
    await env.DB.prepare("INSERT INTO telegram_login_tickets (ticket_hash,account_id,telegram_id,expires_at) VALUES (?,?,?,?)")
      .bind(await hashHex(ticket),accountId,telegramId,Math.floor(Date.now()/1000)+120).run();
    return Response.redirect(SITE_ORIGIN + "/?telegram_ticket=" + encodeURIComponent(ticket),302);
  } catch {
    return fail("telegram_login_failed");
  }
}
async function telegramExchange(request, env) {
  if (!env.DB) return json({ok:false,error:"database_not_configured"},503);
  let input;
  try { input = await request.json(); } catch { return json({ok:false,error:"invalid_json"},400); }
  const ticket = String(input?.ticket || "");
  if (!/^[A-Za-z0-9_-]{30,100}$/.test(ticket)) return json({ok:false,error:"invalid_ticket"},400);
  await ensureSchema(env.DB);
  const ticketHash = await hashHex(ticket);
  const row = await env.DB.prepare(
    "SELECT * FROM telegram_login_tickets WHERE ticket_hash = ? AND expires_at > ?"
  ).bind(ticketHash,Math.floor(Date.now()/1000)).first();
  if (!row) return json({ok:false,error:"ticket_expired"},401);
  await env.DB.prepare("DELETE FROM telegram_login_tickets WHERE ticket_hash = ?").bind(ticketHash).run();
  const sessionToken = randomString(32);
  const expiresAt = Math.floor(Date.now()/1000)+30*86400;
  await env.DB.prepare("INSERT INTO account_sessions (token_hash,account_id,expires_at) VALUES (?,?,?)")
    .bind(await hashHex(sessionToken),row.account_id,expiresAt).run();
  return json({ok:true,session_token:sessionToken,expires_at:expiresAt,telegram_id:row.telegram_id});
}
async function accountMe(request, env) {
  const auth = request.headers.get("Authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!token || !env.DB) return json({ok:false,error:"unauthorized"},401);
  await ensureSchema(env.DB);
  const tokenHash = await hashHex(token);
  const session = await env.DB.prepare(
    "SELECT s.account_id FROM account_sessions s WHERE s.token_hash = ? AND s.expires_at > ?"
  ).bind(tokenHash,Math.floor(Date.now()/1000)).first();
  if (!session) return json({ok:false,error:"session_expired"},401);
  await env.DB.prepare("UPDATE account_sessions SET last_seen_at = ? WHERE token_hash = ?")
    .bind(Math.floor(Date.now()/1000),tokenHash).run();
  const identity = await env.DB.prepare(
    "SELECT provider_user_id FROM account_identities WHERE account_id = ? AND provider = 'telegram'"
  ).bind(session.account_id).first();
  if (!identity) return json({ok:false,error:"telegram_identity_missing"},404);
  const sub = await readSubscription(env.DB,String(identity.provider_user_id));
  return json({ok:true,account:{telegram_id:String(identity.provider_user_id)},subscription:sub ? {
    active:sub.status === "active" && Number(sub.expires_at) > Math.floor(Date.now()/1000),
    expires_at:Number(sub.expires_at),subscription_url:sub.subscription_url || null
  } : null});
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
        "access-control-allow-headers":"Content-Type, Authorization, X-Admin-Key, X-Bot-Key",
        "access-control-max-age":"86400",
        "vary":"Origin"
      }});
    }
    if (origin && origin !== SITE_ORIGIN) return json({ok:false,error:"origin_not_allowed"},403);

    if (url.pathname === "/auth/telegram/start" && request.method === "GET") return await telegramStart(env);
    if (url.pathname === "/auth/telegram/callback" && request.method === "GET") return await telegramCallback(request,env);
    if (url.pathname === "/api/auth/telegram/exchange" && request.method === "POST") return await telegramExchange(request,env);
    if (url.pathname === "/api/account/me" && request.method === "GET") return await accountMe(request,env);
    if (url.pathname === "/health" && request.method === "GET") {
      return json({ok:true,service:"dimasvpn-api",database:!!env.DB ? "bound" : "not_configured"});
    }
    if (url.pathname === "/api/config-check" && request.method === "GET") {
      return json({ok:true,bindings:{
        DB:!!env.DB, ADMIN_SETUP_KEY:!!env.ADMIN_SETUP_KEY,
        BOT_API_KEY:!!env.BOT_API_KEY,
        TELEGRAM_CLIENT_ID:!!(env.TELEGRAM_CLIENT_ID || TELEGRAM_DEFAULT_CLIENT_ID),
        TELEGRAM_CLIENT_SECRET:!!env.TELEGRAM_CLIENT_SECRET,
        H1_PANEL_BASE_URL:!!env.H1_PANEL_BASE_URL,
        H1_PANEL_API_TOKEN:!!env.H1_PANEL_API_TOKEN
      }});
    }
    if (url.pathname === "/api/admin/h1-check" && request.method === "POST") {
      if (!env.ADMIN_SETUP_KEY) return json({ok:false,error:"admin_key_secret_missing"},503);
      if (!request.headers.get("X-Admin-Key")) return json({ok:false,error:"admin_key_header_missing"},401);
      if (!adminAuthorized(request,env)) return json({ok:false,error:"admin_key_mismatch"},401);
      if (!env.H1_PANEL_BASE_URL || !env.H1_PANEL_API_TOKEN) return json({ok:false,error:"h1_secrets_not_configured"},503);
      const results = {};
      for (const [key,path] of [["federation","/fed/lagg"],["inbounds","/inbounds"]]) {
        try {
          const response = await h1Request(env,path);
          results[key] = {
            http_status:response.status,ok:response.ok,
            ...(key === "federation" ? safeFederation(response.body) : safeInbounds(response.body))
          };
        } catch {
          results[key] = {ok:false,error:"h1_request_failed"};
        }
      }
      return json({ok:results.federation.ok && results.inbounds.ok,results});
    }
    if (url.pathname === "/api/bot/activate" && request.method === "POST") {
      return await activate(request,env);
    }
    if (url.pathname === "/api/bot/status" && request.method === "GET") {
      return await subscriptionStatus(request,env);
    }
    if (url.pathname === "/api/checkout" || url.pathname === "/api/paydex/webhook") {
      return json({ok:false,error:"payments_not_configured"},503);
    }
    return json({ok:false,error:"not_found"},404);
  }
};
