// GomGom Store API — Cloudflare Pages Functions + D1
// Public: GET /api/products
// Orders: POST /api/orders (public capture)
// Admin:  /api/admin/session | setup | login | logout | products | reorder | orders | orders?format=csv

const SESSION_COOKIE = 'gg_admin';
const SESSION_TTL = 7 * 24 * 60 * 60; // 7 days, seconds
const PBKDF2_ITER = 100000;
const ADMIN_HOSTS = ['gomgom-store.pages.dev', 'localhost', '127.0.0.1'];
const MAX_FAILS = 10;
const FAIL_WINDOW = 15 * 60; // seconds

const ORDER_STATUSES = ['new', 'confirmed', 'delivered', 'cancelled'];
const ORDER_STATUS_AR = { new: 'جديد', confirmed: 'مؤكد', delivered: 'تم التسليم', cancelled: 'ملغي' };
const PAY_AR = { cash: 'كاش', instapay: 'انستاباي', wallet: 'محفظة إلكترونية' };
const ORDER_RATE_WINDOW = 10 * 60; // seconds
const ORDER_RATE_MAX = 8;          // orders per IP per window
const ORDER_RATE_DAY_MAX = 40;     // orders per IP per day
const MAX_ORDER_LINES = 30;

const IMAGES = [
  'img/gg-01.jpg', 'img/gg-02.jpg', 'img/gg-03.jpg', 'img/gg-04.jpg',
  'img/gg-05.jpg', 'img/gg-06.jpg', 'img/gg-07.jpg', 'img/gg-08.jpg',
  'img/gg-09.jpg', 'img/gg-10.jpg', 'img/gg-11.jpg'
];

// Uploaded images live in D1 and are served from /api/img/<sha256>.<ext>.
const UPLOAD_DIR = 'api/img/';
const UPLOAD_ID = /^[0-9a-f]{64}\.(jpg|png|webp)$/;
const MAX_IMAGE_BYTES = 1024 * 1024;
const MAX_COLORS = 12;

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
function isUploadedImage(v) {
  return typeof v === 'string' && v.indexOf(UPLOAD_DIR) === 0 && UPLOAD_ID.test(v.slice(UPLOAD_DIR.length));
}
function pickImage(v) {
  const img = clean(v, 120);
  if (IMAGES.indexOf(img) >= 0) return img;
  return isUploadedImage(img) ? img : null;
}
// A colour is an Arabic name plus an optional photo of its own (null = use the product photo).
function buildColorsInput(v) {
  if (!Array.isArray(v)) return null;
  const out = [];
  const seen = {};
  for (const raw of v.slice(0, MAX_COLORS)) {
    if (!raw || typeof raw !== 'object') continue;
    const name_ar = clean(raw.name_ar, 40);
    if (!name_ar) continue;
    const key = name_ar.toLowerCase();
    if (seen[key]) continue;
    seen[key] = 1;
    let image = null;
    if (raw.image != null && raw.image !== '') image = pickImage(raw.image);
    out.push({ id: clean(raw.id, 24), name_ar, name_en: clean(raw.name_en, 40), image });
  }
  return out;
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

/* ---------------- colours ---------------- */
async function coloursByProduct(env, ids) {
  const map = {};
  if (!ids || !ids.length) return map;
  const ph = ids.map(() => '?').join(',');
  const { results } = await env.DB.prepare(
    `SELECT id, product_id, name_ar, name_en, image FROM product_colors
      WHERE product_id IN (${ph}) ORDER BY sort_order ASC, id ASC`
  ).bind(...ids).all();
  for (const r of results || []) {
    if (!map[r.product_id]) map[r.product_id] = [];
    map[r.product_id].push({ id: r.id, name_ar: r.name_ar, name_en: r.name_en || '', image: r.image || '' });
  }
  return map;
}
async function coloursForProduct(env, id) {
  const { results } = await env.DB.prepare(
    'SELECT id, name_ar, name_en, image FROM product_colors WHERE product_id = ? ORDER BY sort_order ASC, id ASC'
  ).bind(id).all();
  return (results || []).map(r => ({ id: r.id, name_ar: r.name_ar, name_en: r.name_en || '', image: r.image || '' }));
}
// Replace one product's colours with the list the panel sent: keep what stayed,
// update names and photos, insert the new ones, delete the dropped ones, and
// drop any photo that nothing points at any more.
async function saveColors(env, productId, colors) {
  const { results } = await env.DB.prepare(
    'SELECT id, image FROM product_colors WHERE product_id = ?'
  ).bind(productId).all();
  const existing = {};
  for (const r of results || []) existing[r.id] = r;
  const keep = {};
  let order = 0;
  for (const c of colors) {
    order++;
    if (c.id && existing[c.id]) {
      await env.DB.prepare(
        'UPDATE product_colors SET name_ar = ?, name_en = ?, image = ?, sort_order = ? WHERE id = ? AND product_id = ?'
      ).bind(c.name_ar, c.name_en || '', c.image || null, order, c.id, productId).run();
      keep[c.id] = 1;
      continue;
    }
    const id = 'c' + randomHex(4);
    await env.DB.prepare(
      'INSERT INTO product_colors (id, product_id, name_ar, name_en, image, sort_order) VALUES (?, ?, ?, ?, ?, ?)'
    ).bind(id, productId, c.name_ar, c.name_en || '', c.image || null, order).run();
    keep[id] = 1;
  }
  for (const id of Object.keys(existing)) {
    if (keep[id]) continue;
    await env.DB.prepare('DELETE FROM product_colors WHERE id = ?').bind(id).run();
    if (existing[id].image) await dropImage(env, existing[id].image);
  }
}

/* ---------------- route handlers ---------------- */
async function publicProducts(env) {
  const { results } = await env.DB.prepare(
    'SELECT id, name_ar, name_en, desc_ar, desc_en, price, old_price, image FROM products WHERE visible = 1 ORDER BY sort_order ASC, id ASC'
  ).all();
  const rows = results || [];
  const colours = await coloursByProduct(env, rows.map(r => r.id));
  const products = rows.map(r => ({
    id: r.id,
    name: { ar: r.name_ar, en: r.name_en || r.name_ar },
    desc: { ar: r.desc_ar || '', en: r.desc_en || r.desc_ar || '' },
    price: r.price,
    oldPrice: r.old_price || null,
    image: r.image,
    colors: (colours[r.id] || []).map(c => ({
      id: c.id,
      name: { ar: c.name_ar, en: c.name_en || c.name_ar },
      image: c.image || null
    }))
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
  const products = results || [];
  const colours = await coloursByProduct(env, products.map(r => r.id));
  for (const p of products) p.colors = colours[p.id] || [];
  return json({ ok: true, products, images: IMAGES });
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
  const colors = buildColorsInput(body.colors);
  if (colors && colors.length) await saveColors(env, id, colors);
  return json({ ok: true, id, colors: await coloursForProduct(env, id) });
}

async function handleUpdate(request, env, id) {
  const existing = await env.DB.prepare('SELECT * FROM products WHERE id = ?').bind(id).first();
  if (!existing) return fail(404, 'not_found');
  let body;
  try { body = await request.json(); } catch { return fail(400, 'bad_json'); }
  const { out, errs } = buildProductInput(body, true);
  if (errs.length) return json({ ok: false, error: 'invalid', fields: errs }, 400);
  const colors = buildColorsInput(body.colors);
  const fields = Object.keys(out);
  if (!fields.length && !colors) return fail(400, 'nothing_to_update');
  if (fields.length) {
    const price = out.price !== undefined ? out.price : existing.price;
    const oldPrice = out.old_price !== undefined ? out.old_price : existing.old_price;
    if (oldPrice != null && oldPrice <= price) { out.old_price = null; if (!fields.includes('old_price')) fields.push('old_price'); }
    const sets = fields.map(f => `${f} = ?`).join(', ');
    const vals = fields.map(f => out[f]);
    await env.DB.prepare(`UPDATE products SET ${sets}, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?`)
      .bind(...vals, id).run();
  } else {
    await env.DB.prepare("UPDATE products SET updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?").bind(id).run();
  }
  if (colors) await saveColors(env, id, colors);
  const row = await env.DB.prepare('SELECT * FROM products WHERE id = ?').bind(id).first();
  if (out.image !== undefined && existing.image !== row.image) await dropImage(env, existing.image);
  row.colors = await coloursForProduct(env, id);
  return json({ ok: true, product: row });
}

async function handleDelete(env, id) {
  const existing = await env.DB.prepare('SELECT image FROM products WHERE id = ?').bind(id).first();
  if (!existing) return fail(404, 'not_found');
  const colours = await env.DB.prepare('SELECT image FROM product_colors WHERE product_id = ?').bind(id).all();
  await env.DB.prepare('DELETE FROM product_colors WHERE product_id = ?').bind(id).run();
  const res = await env.DB.prepare('DELETE FROM products WHERE id = ?').bind(id).run();
  if (!res.meta || res.meta.changes === 0) return fail(404, 'not_found');
  await dropImage(env, existing.image);
  for (const c of colours.results || []) if (c.image) await dropImage(env, c.image);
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

/* ---------------- orders ---------------- */
function normPhone(raw) {
  let d = String(raw == null ? '' : raw).replace(/[\u0660-\u0669]/g, c => String(c.charCodeAt(0) - 1632)).replace(/\D/g, '');
  if (d.indexOf('0020') === 0) d = d.slice(4);
  if (d.length === 12 && d.indexOf('20') === 0) d = '0' + d.slice(2);
  if (d.length === 10 && d.charAt(0) === '1') d = '0' + d;
  return /^01[0125]\d{8}$/.test(d) ? d : '';
}
// "2026-12-13 14:05" in Cairo wall-clock time: what the owner sees, and what date filters compare
function cairoStamp(d) {
  const p = {};
  for (const x of new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false
  }).formatToParts(d)) p[x.type] = x.value;
  const hh = p.hour === '24' ? '00' : p.hour;
  return `${p.year}-${p.month}-${p.day} ${hh}:${p.minute}`;
}
function orderCode() {
  return 'GG-' + Date.now().toString(36).slice(-5).toUpperCase() + randomHex(1).toUpperCase();
}
function csvCell(v) {
  const s = String(v == null ? '' : v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
// The distinct colours a customer picked on one order, in the order they appear.
function orderColours(itemsJson) {
  let items = [];
  try { items = JSON.parse(itemsJson) || []; } catch { items = []; }
  const seen = [];
  for (const it of items) {
    const c = it && it.color ? String(it.color) : '';
    if (c && seen.indexOf(c) < 0) seen.push(c);
  }
  return seen.join('، ');
}
function orderFilters(url) {
  const q = clean(url.searchParams.get('q'), 60);
  const status = clean(url.searchParams.get('status'), 20);
  const from = clean(url.searchParams.get('from'), 10);
  const to = clean(url.searchParams.get('to'), 10);
  const where = [], args = [];
  if (q) {
    const like = '%' + q + '%';
    const ors = ['customer_name LIKE ?', 'order_no LIKE ?', 'items_summary LIKE ?'];
    args.push(like, like, like);
    const digits = q.replace(/\D/g, '');
    if (digits.length >= 3) { ors.push('phone LIKE ?'); args.push('%' + digits + '%'); }
    where.push('(' + ors.join(' OR ') + ')');
  }
  if (ORDER_STATUSES.indexOf(status) >= 0) { where.push('status = ?'); args.push(status); }
  if (/^\d{4}-\d{2}-\d{2}$/.test(from)) { where.push('created_local >= ?'); args.push(from + ' 00:00'); }
  if (/^\d{4}-\d{2}-\d{2}$/.test(to)) { where.push('created_local <= ?'); args.push(to + ' 23:59'); }
  return { where, args };
}

// POST /api/orders — public, no auth: the shop's own order form calls this before WhatsApp.
async function handleOrderCreate(request, env) {
  if (Number(request.headers.get('content-length') || 0) > 20000) return fail(413, 'too_large');
  let body;
  try { body = await request.json(); } catch { return fail(400, 'bad_json'); }
  if (!body || typeof body !== 'object') return fail(400, 'bad_json');

  const name = clean(body.name, 80);
  const phone = normPhone(body.phone);
  const emailRaw = clean(body.email, 190).toLowerCase();
  const email = validEmail(emailRaw) ? emailRaw : '';
  const address = clean(body.address, 300);
  const pay = ['cash', 'instapay', 'wallet'].indexOf(clean(body.pay, 10)) >= 0 ? clean(body.pay, 10) : 'cash';
  const rawItems = Array.isArray(body.items) ? body.items.slice(0, MAX_ORDER_LINES) : [];

  const errs = [];
  if (name.length < 3) errs.push('name');
  if (!phone) errs.push('phone');
  if (address.length < 8) errs.push('address');
  if (!rawItems.length) errs.push('items');
  if (errs.length) return json({ ok: false, error: 'invalid', fields: errs }, 400);

  // prices come from the catalogue, never from the browser
  const ids = rawItems.map(it => clean(it && it.id, 40)).filter(Boolean);
  const known = {};
  if (ids.length) {
    const ph = ids.map(() => '?').join(',');
    const { results } = await env.DB.prepare(
      `SELECT id, name_ar, price FROM products WHERE id IN (${ph})`
    ).bind(...ids).all();
    for (const r of results || []) known[r.id] = r;
  }
  const items = [];
  for (const it of rawItems) {
    const id = clean(it && it.id, 40);
    const qty = Math.max(1, Math.min(99, Math.round(Number(it && it.qty) || 1)));
    const k = known[id];
    const price = k && k.price > 0 ? k.price : toPrice(it && it.price);
    const nm = (k && k.name_ar) || clean(it && it.name, 80);
    const color = clean(it && it.color, 40);
    if (!price || !nm) continue;
    items.push({ id, name: nm, color: color || '', price, qty, line: price * qty });
  }
  if (!items.length) return json({ ok: false, error: 'invalid', fields: ['items'] }, 400);

  const total = items.reduce((a, i) => a + i.line, 0);
  const count = items.reduce((a, i) => a + i.qty, 0);
  const summary = items.map(i => i.name + (i.color ? ' — ' + i.color : '') + ' ×' + i.qty).join('، ');

  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const now = Math.floor(Date.now() / 1000);
  const recent = await env.DB.prepare('SELECT COUNT(*) AS n FROM order_rate WHERE ip = ? AND ts > ?')
    .bind(ip, now - ORDER_RATE_WINDOW).first();
  if (recent && recent.n >= ORDER_RATE_MAX) return fail(429, 'too_many_orders');
  const daily = await env.DB.prepare('SELECT COUNT(*) AS n FROM order_rate WHERE ip = ? AND ts > ?')
    .bind(ip, now - 86400).first();
  if (daily && daily.n >= ORDER_RATE_DAY_MAX) return fail(429, 'too_many_orders');

  const createdAt = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const stamp = cairoStamp(new Date());
  let code = clean(body.code, 20).toUpperCase();
  if (!/^GG-[A-Z0-9]{3,12}$/.test(code)) code = orderCode();

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await env.DB.prepare(
        `INSERT INTO orders (order_no, customer_name, phone, email, address, payment,
           items_json, items_summary, items_count, total, status, created_at, created_local)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?)`
      ).bind(code, name, phone, email, address, pay, JSON.stringify(items), summary, count, total, createdAt, stamp).run();
      await env.DB.prepare('INSERT INTO order_rate (ip, ts) VALUES (?, ?)').bind(ip, now).run();
      await env.DB.prepare('DELETE FROM order_rate WHERE ts < ?').bind(now - 172800).run();
      return json({ ok: true, order_no: code, total, items: count, created_local: stamp });
    } catch (e) {
      code = orderCode(); // number already taken: take a fresh one
    }
  }
  return fail(500, 'order_not_saved');
}

// GET /api/admin/orders — newest first, optional search / status / date range
async function adminOrders(env, url) {
  const { where, args } = orderFilters(url);
  const sql = `SELECT order_no, customer_name, phone, email, address, payment, items_json,
      items_summary, items_count, total, status, created_at, created_local
    FROM orders ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY created_at DESC, id DESC LIMIT 200`;
  const { results } = await env.DB.prepare(sql).bind(...args).all();
  const orders = (results || []).map(r => {
    let items = [];
    try { items = JSON.parse(r.items_json) || []; } catch { items = []; }
    return {
      order_no: r.order_no, name: r.customer_name, phone: r.phone, email: r.email || '',
      address: r.address || '', payment: r.payment || '', items, summary: r.items_summary,
      count: r.items_count, total: r.total, status: r.status,
      created_at: r.created_at, created_local: r.created_local
    };
  });
  const counts = { all: 0, new: 0, confirmed: 0, delivered: 0, cancelled: 0 };
  const c = await env.DB.prepare('SELECT status, COUNT(*) AS n FROM orders GROUP BY status').all();
  for (const row of c.results || []) {
    if (counts[row.status] !== undefined) counts[row.status] = row.n;
    counts.all += row.n;
  }
  return json({ ok: true, count: orders.length, orders, counts });
}

// GET /api/admin/orders?format=csv — every matching order, UTF-8 BOM so Excel reads Arabic
async function adminOrdersCsv(env, url) {
  const { where, args } = orderFilters(url);
  const sql = `SELECT order_no, created_local, customer_name, phone, email, address, payment,
      items_json, items_summary, items_count, total, status
    FROM orders ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY created_at DESC, id DESC LIMIT 5000`;
  const { results } = await env.DB.prepare(sql).bind(...args).all();
  const head = ['رقم الأوردر', 'التاريخ', 'الاسم', 'الموبايل', 'الإيميل', 'العنوان',
    'طريقة الدفع', 'المنتجات', 'الألوان', 'عدد القطع', 'الإجمالي (ج.م)', 'الحالة'];
  const lines = [head.map(csvCell).join(',')];
  for (const r of results || []) {
    lines.push([
      r.order_no, r.created_local, r.customer_name, r.phone, r.email || '', r.address || '',
      PAY_AR[r.payment] || r.payment || '', r.items_summary, orderColours(r.items_json), r.items_count, r.total,
      ORDER_STATUS_AR[r.status] || r.status
    ].map(csvCell).join(','));
  }
  const day = new Date().toISOString().slice(0, 10);
  return new Response('\uFEFF' + lines.join('\r\n') + '\r\n', {
    status: 200,
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="gomgom-orders-${day}.csv"`,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff'
    }
  });
}

// PATCH /api/admin/orders/:no — move one order along
async function handleOrderStatus(request, env, no) {
  let body;
  try { body = await request.json(); } catch { return fail(400, 'bad_json'); }
  const status = clean(body.status, 20).toLowerCase();
  if (ORDER_STATUSES.indexOf(status) < 0) return fail(400, 'bad_status');
  const res = await env.DB.prepare(
    "UPDATE orders SET status = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE order_no = ?"
  ).bind(status, no).run();
  if (!res.meta || res.meta.changes === 0) return fail(404, 'not_found');
  return json({ ok: true, order_no: no, status });
}

/* ---------------- uploaded images ---------------- */
function imageExt(bytes) {
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
      bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'png';
  if (bytes.length > 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'webp';
  return null;
}

// POST /api/admin/upload — the panel sends one already-shrunk image as multipart/form-data.
async function handleUpload(request, env) {
  if (!/^multipart\/form-data/i.test(request.headers.get('content-type') || '')) return fail(400, 'bad_type');
  if (Number(request.headers.get('content-length') || 0) > MAX_IMAGE_BYTES + 262144) return fail(413, 'too_large');
  let form;
  try { form = await request.formData(); } catch { return fail(400, 'bad_body'); }
  const file = form.get('file');
  if (!file || typeof file === 'string' || typeof file.arrayBuffer !== 'function') return fail(400, 'missing_file');
  if (file.size > MAX_IMAGE_BYTES) return fail(413, 'too_large');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const ext = imageExt(bytes);
  if (!ext) return fail(415, 'bad_type');
  const id = toHex(await crypto.subtle.digest('SHA-256', bytes)) + '.' + ext;
  const mime = ext === 'jpg' ? 'image/jpeg' : 'image/' + ext;
  await env.DB.prepare(
    'INSERT OR IGNORE INTO images (id, mime, bytes, size, created_at) VALUES (?, ?, ?, ?, ?)'
  ).bind(id, mime, bytes, bytes.length, Math.floor(Date.now() / 1000)).run();
  await sweepImages(env);
  return json({ ok: true, path: UPLOAD_DIR + id, size: bytes.length });
}

// A photo the shop no longer points at is dropped once it has been unused for a day.
async function sweepImages(env) {
  const cutoff = Math.floor(Date.now() / 1000) - 86400;
  try {
    await env.DB.prepare(
      "DELETE FROM images WHERE created_at < ? AND id NOT IN (" +
      "SELECT substr(image, 9) FROM products WHERE image LIKE 'api/img/%' UNION " +
      "SELECT substr(image, 9) FROM product_colors WHERE image LIKE 'api/img/%')"
    ).bind(cutoff).run();
  } catch { /* housekeeping only, never blocks an upload */ }
}

async function dropImage(env, ref) {
  if (!isUploadedImage(ref)) return;
  const id = ref.slice(UPLOAD_DIR.length);
  const used = await env.DB.prepare(
    'SELECT 1 FROM products WHERE image = ? UNION ALL SELECT 1 FROM product_colors WHERE image = ? LIMIT 1'
  ).bind(ref, ref).first();
  if (!used) await env.DB.prepare('DELETE FROM images WHERE id = ?').bind(id).run();
}

// GET /api/img/<id> — public. The id is the content hash, so it never changes.
async function serveImage(env, id, method) {
  if (!UPLOAD_ID.test(id)) return fail(404, 'not_found');
  const row = await env.DB.prepare('SELECT mime, bytes FROM images WHERE id = ?').bind(id).first();
  if (!row) return fail(404, 'not_found');
  const bytes = row.bytes instanceof ArrayBuffer ? new Uint8Array(row.bytes) : new Uint8Array(row.bytes);
  return new Response(method === 'HEAD' ? null : bytes, {
    status: 200,
    headers: {
      'content-type': row.mime,
      'content-length': String(bytes.length),
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
      'access-control-allow-origin': '*'
    }
  });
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

    // public order capture from the shop's order form (no auth, rate limited)
    if (segs.length === 1 && segs[0] === 'orders' && method === 'POST') {
      return await handleOrderCreate(request, env);
    }

    if (segs.length === 2 && segs[0] === 'img' && (method === 'GET' || method === 'HEAD')) {
      return await serveImage(env, segs[1], method);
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

    if (action === 'upload' && segs.length === 2 && method === 'POST') return await handleUpload(request, env);

    if (action === 'orders') {
      if (segs.length === 2 && method === 'GET') {
        if (url.searchParams.get('format') === 'csv') return await adminOrdersCsv(env, url);
        return await adminOrders(env, url);
      }
      if (segs.length === 3 && (method === 'PATCH' || method === 'PUT')) {
        return await handleOrderStatus(request, env, clean(segs[2], 20).toUpperCase());
      }
    }

    return fail(404, 'not_found');
  } catch (err) {
    return json({ ok: false, error: 'server_error', detail: String(err && err.message || err).slice(0, 200) }, 500);
  }
}
