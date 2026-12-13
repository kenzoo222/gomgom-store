// GomGom Store API — Cloudflare Pages Functions + D1
// Public: GET /api/products
// Admin:  /api/admin/session | setup | login | logout | products | reorder

const SESSION_COOKIE = 'gg_admin';
const SESSION_TTL = 7 * 24 * 60 * 60; // 7 days, seconds
const PBKDF2_ITER = 100000;
const ADMIN_HOSTS = ['gomgom-store.pages.dev', 'localhost', '127.0.0.1'];
const MAX_FAILS = 10;
const FAIL_WINDOW = 15 * 60; // seconds

const IMAGES = [
  'img/gg-01.jpg', 'img/gg-02.jpg', 'img/gg-03.jpg', 'img/gg-04.jpg',
  'img/gg-05.jpg', 'img/gg-06.jpg', 'img/gg-07.jpg', 'img/gg-08.jpg',
  'img/gg-09.jpg', 'img/gg-10.jpg', 'img/gg-11.jpg'
];

const enc = new TextEncoder();

/* ---------------- small helpers ---------------- */
function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...extra
    }
  });
}
function fail(status, error) { return json({ ok: false, error }, status); }

function b64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64url(str) {
  const s = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function toHex(buf) {
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}
function randomHex(n) {
  return toHex(crypto.getRandomValues(new Uint8Array(n)));
}
async function sha256hex(str) {
  return toHex(await crypto.subtle.digest('SHA-256', enc.encode(str)));
}
async function pbkdf2(password, saltHex, iterations = PBKDF2_ITER) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const salt = new Uint8Array(saltHex.match(/.{2}/g).map(h => parseInt(h, 16)));
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
  return toHex(bits);
}
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
function cookieValue(request, name) {
  const raw = request.headers.get('Cookie') || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}
function sessionCookie(token, host) {
  const secure = host === 'localhost' || host === '127.0.0.1' ? '' : ' Secure;';
  const maxAge = token ? ` Max-Age=${SESSION_TTL};` : ' Max-Age=0;';
  return `${SESSION_COOKIE}=${token || ''}; Path=/; HttpOnly;${secure} SameSite=Lax;${maxAge}`;
}

/* ---------------- D1 config store ---------------- */
async function getConfig(env, k) {
  const row = await env.DB.prepare('SELECT v FROM app_config WHERE k = ?').bind(k).first();
  return row ? row.v : null;
}
async function setConfig(env, k, v) {
  await env.DB.prepare('INSERT INTO app_config (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v')
    .bind(k, String(v)).run();
}
async function delConfig(env, k) {
  await env.DB.prepare('DELETE FROM app_config WHERE k = ?').bind(k).run();
}

/* ---------------- sessions ---------------- */
async function signPayload(payload, secret) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(payload));
  return b64url(new Uint8Array(sig));
}
async function makeSession(env, email) {
  let secret = await getConfig(env, 'session_secret');
  if (!secret) { secret = randomHex(32); await setConfig(env, 'session_secret', secret); }
  const payload = b64url(enc.encode(JSON.stringify({ sub: email, exp: Math.floor(Date.now() / 1000) + SESSION_TTL })));
  return `${payload}.${await signPayload(payload, secret)}`;
}
async function readSession(request, env) {
  const raw = cookieValue(request, SESSION_COOKIE);
  if (!raw || raw.indexOf('.') < 0) return null;
  const [payload, sig] = raw.split('.');
  const secret = await getConfig(env, 'session_secret');
  if (!secret) return null;
  if (!safeEqual(sig, await signPayload(payload, secret))) return null;
  try {
    const data = JSON.parse(new TextDecoder().decode(unb64url(payload)));
    if (!data || typeof data.exp !== 'number' || data.exp < Math.floor(Date.now() / 1000)) return null;
    return data;
  } catch { return null; }
}
async function ownerExists(env) {
  return !!(await env.DB.prepare('SELECT id FROM owner WHERE id = 1').first());
}

/* ---------------- validation ---------------- */
function clean(v, max) {
  if (v == null) return '';
  return String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
}
function toPrice(v) {
  if (v === '' || v == null) return null;
  const n = Math.round(Number(String(v).replace(/[^\d.]/g, '')));
  if (!isFinite(n) || n <= 0 || n > 1000000) return null;
  return n;
}
function validEmail(v) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v) && v.length <= 190;
}
function pickImage(v) {
  const img = clean(v, 60);
  return IMAGES.indexOf(img) >= 0 ? img : null;
}
function buildProductInput(body, partial) {
  const out = {};
  const errs = [];
  if (!partial || body.name_ar !== undefined) {
    const n = clean(body.name_ar, 120);
    if (!n) errs.push('name_ar'); else out.name_ar = n;
  }
  if (!partial || body.name_en !== undefined) out.name_en = clean(body.name_en, 120);
  if (!partial || body.desc_ar !== undefined) out.desc_ar = clean(body.desc_ar, 200);
  if (!partial || body.desc_en !== undefined) out.desc_en = clean(body.desc_en, 200);
  if (!partial || body.price !== undefined) {
    const p = toPrice(body.price);
    if (p === null) errs.push('price'); else out.price = p;
  }
  if (!partial || body.old_price !== undefined) {
    out.old_price = toPrice(body.old_price); // null clears it
  }
  if (!partial || body.image !== undefined) {
    const img = pickImage(body.image);
    if (!img) errs.push('image'); else out.image = img;
  }
  if (body.visible !== undefined) out.visible = body.visible ? 1 : 0;
  if (body.sort_order !== undefined) {
    const s = Math.round(Number(body.sort_order));
    if (isFinite(s)) out.sort_order = s;
  }
  return { out, errs };
}

/* ---------------- route handlers ---------------- */
async function publicProducts(env) {
  const { results } = await env.DB.prepare(
    'SELECT id, name_ar, name_en, desc_ar, desc_en, price, old_price, image FROM products WHERE visible = 1 ORDER BY sort_order ASC, id ASC'
  ).all();
  const products = (results || []).map(r => ({
    id: r.id,
    name: { ar: r.name_ar, en: r.name_en || r.name_ar },
    desc: { ar: r.desc_ar || '', en: r.desc_en || r.desc_ar || '' },
    price: r.price,
    oldPrice: r.old_price || null,
    image: r.image
  }));
  return json({ ok: true, count: products.length, products }, 200, {
    'cache-control': 'no-store',
    'access-control-allow-origin': '*'
  });
}

async function adminList(env) {
  const { results } = await env.DB.prepare(
    'SELECT id, name_ar, name_en, desc_ar, desc_en, price, old_price, image, sort_order, visible FROM products ORDER BY sort_order ASC, id ASC'
  ).all();
  return json({ ok: true, products: results || [], images: IMAGES });
}

function hostAllowed(url) {
  return ADMIN_HOSTS.indexOf(url.hostname) >= 0;
}
function sameOrigin(request) {
  const origin = request.headers.get('Origin');
  if (!origin) return true;
  try {
    const u = new URL(origin);
    const h = new URL(request.url);
    return u.hostname === h.hostname;
  } catch { return false; }
}

async function handleSetup(request, env) {
  if (await ownerExists(env)) return fail(409, 'already_setup');
  let body;
  try { body = await request.json(); } catch { return fail(400, 'bad_json'); }

  const digest = await getConfig(env, 'setup_digest');
  const expires = Number(await getConfig(env, 'setup_expires') || 0);
  if (!digest) return fail(403, 'setup_unavailable');
  if (!expires || Date.now() / 1000 > expires) return fail(403, 'code_expired');

  const code = clean(body.code, 40).toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!code) return fail(400, 'missing_code');
  // accept the code with or without its "GG" prefix
  const variants = [code];
  if (code.length > 8 && code.slice(0, 2) === 'GG') variants.push(code.slice(2));
  let match = false;
  for (const v of variants) {
    if (safeEqual(await sha256hex('gomgom-setup:' + v), digest)) { match = true; break; }
  }
  if (!match) return fail(403, 'bad_code');

  const email = clean(body.email, 190).toLowerCase();
  const password = typeof body.password === 'string' ? body.password : '';
  if (!validEmail(email)) return fail(400, 'bad_email');
  if (password.length < 8 || password.length > 200) return fail(400, 'weak_password');

  const salt = randomHex(16);
  const hash = await pbkdf2(password, salt);
  await env.DB.prepare('INSERT INTO owner (id, email, pass_hash, salt) VALUES (1, ?, ?, ?)')
    .bind(email, hash, salt).run();
  // one-time: the code cannot be used again
  await delConfig(env, 'setup_digest');
  await delConfig(env, 'setup_expires');
  await setConfig(env, 'session_secret', randomHex(32));

  const token = await makeSession(env, email);
  const host = new URL(request.url).hostname;
  return json({ ok: true, email }, 200, { 'set-cookie': sessionCookie(token, host) });
}

async function handleLogin(request, env) {
  const owner = await env.DB.prepare('SELECT email, pass_hash, salt FROM owner WHERE id = 1').first();
  if (!owner) return fail(409, 'setup_required');
  let body;
  try { body = await request.json(); } catch { return fail(400, 'bad_json'); }

  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const now = Math.floor(Date.now() / 1000);
  const recent = await env.DB.prepare('SELECT COUNT(*) AS n FROM login_failures WHERE ip = ? AND ts > ?')
    .bind(ip, now - FAIL_WINDOW).first();
  if (recent && recent.n >= MAX_FAILS) return fail(429, 'too_many_attempts');

  const email = clean(body.email, 190).toLowerCase();
  const password = typeof body.password === 'string' ? body.password : '';
  const hash = password ? await pbkdf2(password, owner.salt) : '';
  const okEmail = safeEqual(email, String(owner.email).toLowerCase());
  const okPass = hash ? safeEqual(hash, owner.pass_hash) : false;
  if (!okEmail || !okPass) {
    await env.DB.prepare('INSERT INTO login_failures (ip, ts) VALUES (?, ?)').bind(ip, now).run();
    await env.DB.prepare('DELETE FROM login_failures WHERE ts < ?').bind(now - FAIL_WINDOW * 4).run();
    return fail(401, 'bad_credentials');
  }
  await env.DB.prepare('DELETE FROM login_failures WHERE ip = ?').bind(ip).run();
  const token = await makeSession(env, owner.email);
  const host = new URL(request.url).hostname;
  return json({ ok: true, email: owner.email }, 200, { 'set-cookie': sessionCookie(token, host) });
}

async function handleCreate(request, env) {
  let body;
  try { body = await request.json(); } catch { return fail(400, 'bad_json'); }
  const { out, errs } = buildProductInput(body, false);
  if (errs.length) return json({ ok: false, error: 'invalid', fields: errs }, 400);
  const max = await env.DB.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM products').first();
  if (out.old_price != null && out.old_price <= out.price) out.old_price = null;
  const id = 'p' + randomHex(4);
  const sort = (max ? max.m : 0) + 1;
  await env.DB.prepare(
    `INSERT INTO products (id, name_ar, name_en, desc_ar, desc_en, price, old_price, image, sort_order, visible)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(id, out.name_ar, out.name_en || '', out.desc_ar || '', out.desc_en || '',
    out.price, out.old_price || null, out.image, sort, out.visible === undefined ? 1 : out.visible).run();
  return json({ ok: true, id });
}

async function handleUpdate(request, env, id) {
  const existing = await env.DB.prepare('SELECT * FROM products WHERE id = ?').bind(id).first();
  if (!existing) return fail(404, 'not_found');
  let body;
  try { body = await request.json(); } catch { return fail(400, 'bad_json'); }
  const { out, errs } = buildProductInput(body, true);
  if (errs.length) return json({ ok: false, error: 'invalid', fields: errs }, 400);
  const fields = Object.keys(out);
  if (!fields.length) return fail(400, 'nothing_to_update');
  const price = out.price !== undefined ? out.price : existing.price;
  const oldPrice = out.old_price !== undefined ? out.old_price : existing.old_price;
  if (oldPrice != null && oldPrice <= price) { out.old_price = null; if (!fields.includes('old_price')) fields.push('old_price'); }
  const sets = fields.map(f => `${f} = ?`).join(', ');
  const vals = fields.map(f => out[f]);
  await env.DB.prepare(`UPDATE products SET ${sets}, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?`)
    .bind(...vals, id).run();
  const row = await env.DB.prepare('SELECT * FROM products WHERE id = ?').bind(id).first();
  return json({ ok: true, product: row });
}

async function handleDelete(env, id) {
  const res = await env.DB.prepare('DELETE FROM products WHERE id = ?').bind(id).run();
  if (!res.meta || res.meta.changes === 0) return fail(404, 'not_found');
  return json({ ok: true, deleted: id });
}

async function handleReorder(request, env) {
  let body;
  try { body = await request.json(); } catch { return fail(400, 'bad_json'); }
  const ids = Array.isArray(body.ids) ? body.ids.map(i => clean(i, 40)).filter(Boolean) : [];
  if (!ids.length) return fail(400, 'missing_ids');
  const stmts = ids.map((id, i) => env.DB.prepare(
    "UPDATE products SET sort_order = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?"
  ).bind(i + 1, id));
  await env.DB.batch(stmts);
  return json({ ok: true, order: ids });
}

/* ---------------- router ---------------- */
export async function onRequest(context) {
  const { request, env, params } = context;
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const segs = (params.path || []).filter(s => s !== '');

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type' } });
  }

  try {
    if (segs.length === 1 && segs[0] === 'products' && method === 'GET') {
      return await publicProducts(env);
    }

    if (segs[0] !== 'admin') return fail(404, 'not_found');
    if (!hostAllowed(url)) return fail(403, 'host_not_allowed');

    const action = segs[1] || '';
    const isWrite = method !== 'GET' && method !== 'HEAD';
    if (isWrite && !sameOrigin(request)) return fail(403, 'bad_origin');

    if (action === 'session' && method === 'GET') {
      const setup = !(await ownerExists(env));
      const s = setup ? null : await readSession(request, env);
      return json({ ok: true, needsSetup: setup, authed: !!s, email: s ? s.sub : null });
    }

    if (action === 'setup' && method === 'POST') return await handleSetup(request, env);

    if (action === 'login' && method === 'POST') {
      if (!hostAllowed(url)) return fail(403, 'host_not_allowed');
      return await handleLogin(request, env);
    }

    if (action === 'logout' && method === 'POST') {
      const host = url.hostname;
      return json({ ok: true }, 200, { 'set-cookie': sessionCookie('', host) });
    }

    // everything below requires an owner session
    const session = await readSession(request, env);
    if (!session) return fail(401, 'auth_required');

    if (action === 'products') {
      if (segs.length === 2 && method === 'GET') return await adminList(env);
      if (segs.length === 2 && method === 'POST') return await handleCreate(request, env);
      if (segs.length === 3 && (method === 'PATCH' || method === 'PUT')) return await handleUpdate(request, env, clean(segs[2], 40));
      if (segs.length === 3 && method === 'DELETE') return await handleDelete(env, clean(segs[2], 40));
    }
    if (action === 'reorder' && method === 'POST') return await handleReorder(request, env);

    return fail(404, 'not_found');
  } catch (err) {
    return json({ ok: false, error: 'server_error', detail: String(err && err.message || err).slice(0, 200) }, 500);
  }
}
