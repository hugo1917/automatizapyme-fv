// API pública (F7): llaves con alcances, /v1 con paginación por cursor, límite de uso, Idempotency-Key, OpenAPI y /docs.
// En la base solo vive el HASH de cada llave (SHA-256) y su prefijo visible; el secreto se muestra una sola vez al crearla.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { tenantContext } from './db.js';
import { createOrder, normPhone, clean } from './orders.js';

const sha = (s) => createHash('sha256').update(s).digest('hex');
export const SCOPES = {
  'products:read': 'Ver el catálogo (nombre, precio, estado).',
  'products:cost': 'Ver también los costos de los productos.',
  'stock:read': 'Ver existencias por sucursal.',
  'orders:read': 'Ver pedidos (sin datos personales del cliente).',
  'orders:write': 'Crear pedidos.',
  'sales:read': 'Ver ventas (sin costos ni utilidad).',
  'branches:read': 'Ver sucursales.',
  'customers:read': 'Ver datos personales de clientes (también los muestra en pedidos).',
};
export const newKey = () => { const prefix = randomBytes(4).toString('hex'), full = `apk_${prefix}_${randomBytes(24).toString('base64url')}`; return { prefix, full, hash: sha(full) }; };
const KEY_RE = /^apk_([0-9a-f]{8})_[A-Za-z0-9_-]{20,}$/;

// Límite por llave: ventana de un minuto en memoria (un proceso; con varios procesos cada uno cuenta aparte)
const windows = new Map();
export const resetRateLimits = () => windows.clear();
const hitLimit = (key) => {
  const nowMs = Date.now(), w = windows.get(key.id);
  if (!w || nowMs - w.start >= 60e3) { windows.set(key.id, { start: nowMs, n: 1 }); return { ok: true, limit: key.rate_limit, remaining: key.rate_limit - 1, retry: 0 }; }
  w.n++; const retry = Math.max(1, Math.ceil((w.start + 60e3 - nowMs) / 1000));
  return { ok: w.n <= key.rate_limit, limit: key.rate_limit, remaining: Math.max(0, key.rate_limit - w.n), retry };
};

const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const dec = (c) => { if (!c) return null; try { return JSON.parse(Buffer.from(String(c), 'base64url').toString()); } catch { return undefined; } };

export function mountApi(app, { db, h, guard, E, id, aud, modOn }) {
  const biz = (req) => req.key.business_id;
  const apiAuth = (scope) => Object.assign(async (req, res, next) => {
    try {
      const raw = (req.headers.authorization || '').replace(/^Bearer\s+/i, '') || String(req.headers['x-api-key'] || ''), m = KEY_RE.exec(raw);
      const bad = () => E(401, 'La llave de API falta o no es válida.', 'invalid_api_key');
      if (!m) throw bad();
      const [k] = await db.query('SELECT id, business_id, name, key_hash, scopes, branch_ids, rate_limit, expires_at, revoked_at, last_used_at FROM api_keys WHERE prefix=$1', [m[1]]);
      const given = Buffer.from(sha(raw)), real = Buffer.from(k?.key_hash || '0'.repeat(64));
      if (!k || given.length !== real.length || !timingSafeEqual(given, real)) throw bad();
      if (k.revoked_at) throw E(401, 'Esta llave fue revocada.', 'revoked_api_key');
      if (k.expires_at && new Date(k.expires_at) <= new Date()) throw E(401, 'Esta llave venció.', 'expired_api_key');
      if (!(await modOn(k.business_id, 'api'))) throw E(403, 'La API está apagada para este negocio.', 'module_disabled');
      const rl = hitLimit(k);
      res.setHeader('X-RateLimit-Limit', rl.limit); res.setHeader('X-RateLimit-Remaining', rl.remaining);
      if (!rl.ok) { res.setHeader('Retry-After', rl.retry); throw E(429, `Demasiadas solicitudes. Intenta de nuevo en ${rl.retry} segundos.`, 'rate_limited'); }
      if (scope && !k.scopes.includes(scope)) throw E(403, `Esta llave no tiene el alcance “${scope}”.`, 'insufficient_scope');
      req.key = k; req.scopes = new Set(k.scopes);
      return tenantContext.run({ businessId: k.business_id }, async () => {
        const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date());
        res.on('finish', () => { db.query('UPDATE api_usage SET errors = errors + 1 WHERE key_id=$1 AND day=$2 AND $3::boolean', [k.id, day, res.statusCode >= 400]).catch(() => {}); });
        await db.query('INSERT INTO api_usage(business_id,key_id,day,requests) VALUES($1,$2,$3,1) ON CONFLICT (key_id,day) DO UPDATE SET requests = api_usage.requests + 1', [k.business_id, k.id, day]);
        if (!k.last_used_at || Date.now() - new Date(k.last_used_at).getTime() > 60e3) await db.query('UPDATE api_keys SET last_used_at=now() WHERE id=$1', [k.id]);
        next();
      });
    } catch (e) { next(e); }
  }, { isGuard: true });

  const lim = (req) => Math.min(100, Math.max(1, parseInt(req.query.limit) || 50));
  const allowed = (req) => req.key.branch_ids;   // null = todas
  const inBranches = (req, col, params) => { const b = allowed(req); if (!b) return ''; params.push(b); return ` AND ${col} = ANY($${params.length}::uuid[])`; };
  const page = (rows, n, keyOf) => ({ data: rows.slice(0, n), next_cursor: rows.length > n ? enc(keyOf(rows[n - 1])) : null });
  const cursorOf = (req) => { const c = dec(req.query.cursor); if (c === undefined) throw E(400, 'El cursor no es válido.', 'invalid_cursor'); return c; };

  // ---------------- Servicio /v1 ----------------
  app.get('/v1/products', apiAuth('products:read'), h(async (req, res) => {
    const n = lim(req), c = cursorOf(req), cost = req.scopes.has('products:cost'), p = [biz(req), n + 1];
    let w = ''; if (c?.id) { p.push(id(c.id)); w = ` AND id > $${p.length}`; }
    const rows = await db.query(`SELECT id, name, price::float8 price${cost ? ', cost::float8 cost' : ''}, active, online, image_url, updated_at FROM products WHERE business_id=$1${w} ORDER BY id LIMIT $2`, p);
    res.json(page(rows, n, (r) => ({ id: r.id })));
  }));
  app.get('/v1/products/:id', apiAuth('products:read'), h(async (req, res) => {
    const cost = req.scopes.has('products:cost'), [r] = await db.query(`SELECT id, name, price::float8 price${cost ? ', cost::float8 cost' : ''}, active, online, image_url, updated_at FROM products WHERE id=$1 AND business_id=$2`, [id(req.params.id), biz(req)]);
    if (!r) throw E(404, 'No encontré ese producto.', 'not_found'); res.json(r);
  }));
  app.get('/v1/stock', apiAuth('stock:read'), h(async (req, res) => {
    const n = lim(req), c = cursorOf(req), p = [biz(req), n + 1]; let w = inBranches(req, 'bi.branch_id', p);
    if (req.query.branch_id) { p.push(id(req.query.branch_id)); w += ` AND bi.branch_id = $${p.length}`; }
    if (c?.b && c?.p) { p.push(id(c.b), id(c.p)); w += ` AND (bi.branch_id, bi.product_id) > ($${p.length - 1}, $${p.length})`; }
    const rows = await db.query(`SELECT bi.branch_id, bi.product_id, pr.name product, bi.stock::int stock FROM branch_inventory bi JOIN products pr ON pr.id=bi.product_id WHERE bi.business_id=$1${w} ORDER BY bi.branch_id, bi.product_id LIMIT $2`, p);
    res.json(page(rows, n, (r) => ({ b: r.branch_id, p: r.product_id })));
  }));
  app.get('/v1/branches', apiAuth('branches:read'), h(async (req, res) => {
    const p = [biz(req)], w = inBranches(req, 'id', p);
    res.json({ data: await db.query(`SELECT id, name, is_main FROM branches WHERE business_id=$1 AND active${w} ORDER BY is_main DESC, name`, p), next_cursor: null });
  }));
  const orderCols = (req) => `o.id, o.code, o.status, o.branch_id, o.total::float8 total, o.discount::float8 discount, o.source, o.paid_at, o.created_at${req.scopes.has('customers:read') ? ', o.customer_name, o.customer_phone' : ''}`;
  app.get('/v1/orders', apiAuth('orders:read'), h(async (req, res) => {
    const n = lim(req), c = cursorOf(req), p = [biz(req), n + 1]; let w = inBranches(req, 'o.branch_id', p);
    if (['new', 'confirmed', 'preparing', 'ready', 'delivered', 'cancelled'].includes(req.query.status)) { p.push(req.query.status); w += ` AND o.status = $${p.length}`; }
    if (c?.t && c?.id) { p.push(c.t, id(c.id)); w += ` AND (o.created_at, o.id) < ($${p.length - 1}::timestamptz, $${p.length})`; }
    const rows = await db.query(`SELECT ${orderCols(req)} FROM orders o WHERE o.business_id=$1${w} ORDER BY o.created_at DESC, o.id DESC LIMIT $2`, p);
    res.json(page(rows, n, (r) => ({ t: new Date(r.created_at).toISOString(), id: r.id })));
  }));
  app.get('/v1/orders/:id', apiAuth('orders:read'), h(async (req, res) => {
    const p = [id(req.params.id), biz(req)], w = inBranches(req, 'o.branch_id', p);
    const [o] = await db.query(`SELECT ${orderCols(req)} FROM orders o WHERE o.id=$1 AND o.business_id=$2${w}`, p); if (!o) throw E(404, 'No encontré ese pedido.', 'not_found');
    o.items = await db.query(`SELECT product_id, name, qty, price::float8 price${req.scopes.has('products:cost') ? ', cost::float8 cost' : ''} FROM order_items WHERE order_id=$1 ORDER BY name`, [o.id]);
    res.json(o);
  }));
  app.post('/v1/orders', apiAuth('orders:write'), h(async (req, res) => {
    const idem = String(req.headers['idempotency-key'] || '');
    if (!/^[A-Za-z0-9_.:-]{8,64}$/.test(idem)) throw E(400, 'Falta la cabecera Idempotency-Key (8 a 64 caracteres) para crear pedidos.', 'idempotency_key_required');
    const b = req.body || {}, name = clean(b.customer?.name, 80), phone = normPhone(b.customer?.phone);
    if (name.length < 2) throw E(400, 'Falta el nombre del cliente.', 'validation'); if (!phone) throw E(400, 'El teléfono del cliente debe tener 10 dígitos.', 'validation');
    let branchId = b.branch_id ? id(b.branch_id) : null;
    const br = await db.query('SELECT id, is_main FROM branches WHERE business_id=$1 AND active ORDER BY is_main DESC', [biz(req)]);
    if (!branchId) branchId = (allowed(req) ? br.find((x) => allowed(req).includes(x.id)) : br[0])?.id;
    if (!branchId || !br.some((x) => x.id === branchId)) throw E(404, 'No encontré esa sucursal.', 'not_found');
    if (allowed(req) && !allowed(req).includes(branchId)) throw E(403, 'Esta llave no puede usar esa sucursal.', 'branch_not_allowed');
    const hash = sha(JSON.stringify({ branchId, name, phone, items: b.items, note: b.note ?? null }));
    const out = await db.tx(async (t) => {
      const [fresh] = await t.query('INSERT INTO api_idempotency(business_id,key_id,idem_key,request_hash) VALUES($1,$2,$3,$4) ON CONFLICT (key_id,idem_key) DO NOTHING RETURNING idem_key', [biz(req), req.key.id, idem, hash]);
      if (!fresh) { const [old] = await t.query('SELECT request_hash, status, response FROM api_idempotency WHERE key_id=$1 AND idem_key=$2', [req.key.id, idem]); return { replay: old }; }
      const ord = await createOrder(t, { biz: biz(req), branchId, items: b.items, customer: { name, phone }, note: clean(b.note, 300), source: 'manual', clientKey: `api:${req.key.id}:${idem}`.slice(0, 120), autoConfirm: false, actor: null, onlyOnline: true });
      const body = { id: ord.id, code: ord.code, status: ord.status, branch_id: ord.branch_id, total: ord.total, discount: ord.discount };
      await t.query('UPDATE api_idempotency SET status=201, response=$3::jsonb WHERE key_id=$1 AND idem_key=$2', [req.key.id, idem, JSON.stringify(body)]);
      await aud(t, { id: null, business_id: biz(req) }, 'api.order.create', 'order', ord.id, { key: req.key.name, total: ord.total });
      return { body };
    });
    if (out.replay) {
      if (out.replay.request_hash !== hash) throw E(422, 'Esa Idempotency-Key ya se usó con otro contenido.', 'idempotency_mismatch');
      res.setHeader('Idempotent-Replay', 'true'); return res.status(out.replay.status || 201).json(out.replay.response);
    }
    res.status(201).json(out.body);
  }));
  app.get('/v1/sales', apiAuth('sales:read'), h(async (req, res) => {
    const n = lim(req), c = cursorOf(req), p = [biz(req), n + 1]; let w = inBranches(req, 's.branch_id', p);
    if (c?.t && c?.id) { p.push(c.t, id(c.id)); w += ` AND (s.created_at, s.id) < ($${p.length - 1}::timestamptz, $${p.length})`; }
    const rows = await db.query(`SELECT s.id, s.created_at, s.branch_id, s.total::float8 total, s.discount::float8 discount, s.returned::float8 returned, s.payment_type, (s.voided_at IS NOT NULL) voided FROM sales s WHERE s.business_id=$1${w} ORDER BY s.created_at DESC, s.id DESC LIMIT $2`, p);
    res.json(page(rows, n, (r) => ({ t: new Date(r.created_at).toISOString(), id: r.id })));
  }));
  app.get('/v1/customers', apiAuth('customers:read'), h(async (req, res) => {
    const n = lim(req), c = cursorOf(req), p = [biz(req), n + 1]; let w = '';
    if (c?.id) { p.push(id(c.id)); w = ` AND id > $${p.length}`; }
    const rows = await db.query(`SELECT id, name, phone, email, consent_orders, consent_marketing, created_at FROM customers WHERE business_id=$1 AND erased_at IS NULL${w} ORDER BY id LIMIT $2`, p);
    res.json(page(rows, n, (r) => ({ id: r.id })));
  }));

  // ---------------- OpenAPI y documentación (públicas, sin cargar nada de internet) ----------------
  const spec = () => {
    const sec = [{ ApiKey: [] }], P = (extra) => ({ security: sec, ...extra }), cur = [{ name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } }, { name: 'cursor', in: 'query', schema: { type: 'string' }, description: 'Valor de next_cursor de la respuesta anterior.' }];
    const err = { description: 'Error', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } };
    const list = (summary, scope, extra = []) => P({ summary, description: `Alcance requerido: \`${scope}\`.`, parameters: [...cur, ...extra], responses: { 200: { description: 'Página de resultados', content: { 'application/json': { schema: { $ref: '#/components/schemas/Page' } } } }, 401: err, 403: err, 429: err } });
    return {
      openapi: '3.0.3', info: { title: 'API de AutomatizaPyme', version: '1.0.0', description: 'Autenticación: cabecera `Authorization: Bearer apk_…` (o `X-API-Key`). Límite por llave (60 por minuto por omisión): cabeceras `X-RateLimit-Limit`, `X-RateLimit-Remaining` y `Retry-After`. Los errores tienen la forma `{error, message, request_id}`.' },
      servers: [{ url: '/' }],
      components: { securitySchemes: { ApiKey: { type: 'http', scheme: 'bearer' } }, schemas: { Error: { type: 'object', properties: { error: { type: 'string' }, message: { type: 'string' }, request_id: { type: 'string' } } }, Page: { type: 'object', properties: { data: { type: 'array', items: { type: 'object' } }, next_cursor: { type: 'string', nullable: true } } } } },
      paths: {
        '/v1/products': { get: list('Lista de productos', 'products:read') }, '/v1/products/{id}': { get: P({ summary: 'Un producto', description: 'Alcance: `products:read` (el costo solo con `products:cost`).', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }], responses: { 200: { description: 'Producto' }, 404: err } }) },
        '/v1/stock': { get: list('Existencias por sucursal', 'stock:read', [{ name: 'branch_id', in: 'query', schema: { type: 'string', format: 'uuid' } }]) }, '/v1/branches': { get: list('Sucursales', 'branches:read') },
        '/v1/orders': { get: list('Pedidos', 'orders:read', [{ name: 'status', in: 'query', schema: { type: 'string', enum: ['new', 'confirmed', 'preparing', 'ready', 'delivered', 'cancelled'] } }]),
          post: P({ summary: 'Crear un pedido', description: 'Alcance: `orders:write`. **Requiere** la cabecera `Idempotency-Key`: repetir la misma petición devuelve el mismo pedido (cabecera `Idempotent-Replay: true`) y no crea otro; la misma clave con otro contenido responde 422.', parameters: [{ name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', minLength: 8, maxLength: 64 } }],
            requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['customer', 'items'], properties: { branch_id: { type: 'string', format: 'uuid' }, note: { type: 'string' }, customer: { type: 'object', required: ['name', 'phone'], properties: { name: { type: 'string' }, phone: { type: 'string', description: '10 dígitos' } } }, items: { type: 'array', items: { type: 'object', required: ['product_id', 'qty'], properties: { product_id: { type: 'string', format: 'uuid' }, qty: { type: 'integer', minimum: 1, maximum: 50 } } } } } } } } },
            responses: { 201: { description: 'Pedido creado' }, 400: err, 409: err, 422: err } }) },
        '/v1/orders/{id}': { get: P({ summary: 'Un pedido con sus partidas', description: 'Alcance: `orders:read` (datos del cliente solo con `customers:read`).', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }], responses: { 200: { description: 'Pedido' }, 404: err } }) },
        '/v1/sales': { get: list('Ventas (sin costos ni utilidad)', 'sales:read') }, '/v1/customers': { get: list('Clientes (datos personales)', 'customers:read') },
      },
    };
  };
  app.get('/v1/openapi.json', (req, res) => res.json(spec()));
  app.get('/docs', (req, res) => {
    const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const sp = spec(), rows = Object.entries(sp.paths).flatMap(([path, ops]) => Object.entries(ops).map(([m, o]) => `<tr><td><b>${m.toUpperCase()}</b></td><td><code>${esc(path)}</code></td><td>${esc(o.summary)}<br><small>${esc(o.description || '')}</small></td></tr>`)).join('');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'");
    res.type('html').send(`<!doctype html><html lang="es-MX"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>API de AutomatizaPyme</title><link rel="stylesheet" href="/styles.css"></head><body><main>
<h2>API de AutomatizaPyme</h2><p class="mu">Versión 1 · <a href="/v1/openapi.json">especificación OpenAPI 3</a> · todo se sirve desde tu equipo.</p>
<div class="card"><h3>Empezar</h3><p>1. En <b>Ajustes → API</b> crea una llave con los alcances que necesites y cópiala: se muestra <b>una sola vez</b>.<br>2. Mándala en cada petición:</p><pre><code>curl -H "Authorization: Bearer apk_xxxxxxxx_..." http://localhost:3000/v1/products?limit=20</code></pre>
<p>Las listas se paginan con <code>limit</code> (1 a 100) y <code>cursor</code> (usa el <code>next_cursor</code> de la respuesta). Para crear pedidos manda <code>Idempotency-Key</code>.</p>
<p>Límite: 60 peticiones por minuto por llave. Al pasarte recibes 429 con <code>Retry-After</code>. Una llave sin el alcance correcto recibe 403; una revocada o vencida, 401.</p></div>
<div class="card"><h3>Alcances</h3><table>${Object.entries(SCOPES).map(([k, v]) => `<tr><td><code>${k}</code></td><td>${esc(v)}</td></tr>`).join('')}</table></div>
<div class="card tw"><h3>Rutas</h3><table>${rows}</table></div></main></body></html>`);
  });

  // ---------------- Administración de llaves (sesión del dueño) ----------------
  const g = () => guard('api.manage', 'api');
  app.get('/api/keys', g(), h(async (req, res) => res.json({ scopes: SCOPES, keys: await db.query(`SELECT k.id, k.name, k.prefix, k.scopes, k.branch_ids, k.rate_limit, k.expires_at, k.revoked_at, k.last_used_at, k.created_at,
      COALESCE((SELECT sum(requests) FROM api_usage u WHERE u.key_id=k.id AND u.day > current_date - 30),0)::int requests_30d, COALESCE((SELECT sum(errors) FROM api_usage u WHERE u.key_id=k.id AND u.day > current_date - 30),0)::int errors_30d
    FROM api_keys k WHERE k.business_id=$1 ORDER BY k.created_at DESC`, [req.u.business_id]) })));
  app.post('/api/keys', g(), h(async (req, res) => {
    const b = req.body || {}, name = clean(b.name, 60), scopes = [...new Set(Array.isArray(b.scopes) ? b.scopes : [])];
    if (name.length < 2) throw E(400, 'Ponle un nombre a la llave (por ejemplo: Tienda web).', 'validation');
    if (!scopes.length || scopes.some((s) => !(s in SCOPES))) throw E(400, 'Elige al menos un alcance válido.', 'validation');
    const rate = b.rate_limit === undefined ? 60 : Number(b.rate_limit); if (!Number.isInteger(rate) || rate < 1 || rate > 10000) throw E(400, 'El límite por minuto debe estar entre 1 y 10,000.', 'validation');
    let exp = null; if (b.expires_at) { exp = new Date(b.expires_at); if (Number.isNaN(exp.getTime()) || exp <= new Date()) throw E(400, 'El vencimiento debe ser una fecha futura.', 'validation'); }
    let branches = null; if (Array.isArray(b.branch_ids) && b.branch_ids.length) {
      branches = b.branch_ids.map(id); const ok = await db.query('SELECT id FROM branches WHERE business_id=$1 AND id = ANY($2::uuid[])', [req.u.business_id, branches]);
      if (ok.length !== new Set(branches).size) throw E(404, 'Una sucursal no existe.', 'not_found');
    }
    const k = newKey();
    const row = await db.tx(async (t) => {
      const [r] = await t.query('INSERT INTO api_keys(business_id,name,prefix,key_hash,scopes,branch_ids,rate_limit,expires_at,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id, created_at', [req.u.business_id, name, k.prefix, k.hash, scopes, branches, rate, exp, req.u.id]);
      await aud(t, req.u, 'apikey.create', 'api_key', r.id, { name, scopes, prefix: k.prefix });
      return r;
    });
    res.status(201).json({ id: row.id, name, prefix: k.prefix, scopes, key: k.full, notice: 'Cópiala ahora: no se vuelve a mostrar.' });
  }));
  app.post('/api/keys/:id/revoke', g(), h(async (req, res) => {
    const r = await db.tx(async (t) => {
      const [x] = await t.query('UPDATE api_keys SET revoked_at=now() WHERE id=$1 AND business_id=$2 AND revoked_at IS NULL RETURNING id, prefix', [id(req.params.id), req.u.business_id]);
      if (!x) throw E(409, 'Esa llave no existe o ya estaba revocada.', 'conflict'); await aud(t, req.u, 'apikey.revoke', 'api_key', x.id, { prefix: x.prefix }); return x;
    });
    res.json({ ok: true, id: r.id });
  }));
  app.get('/api/keys/:id/usage', g(), h(async (req, res) => res.json(await db.query("SELECT to_char(u.day,'YYYY-MM-DD') AS day, u.requests, u.errors FROM api_usage u WHERE u.key_id=$1 AND u.business_id=$2 ORDER BY u.day DESC LIMIT 30", [id(req.params.id), req.u.business_id]))));
}
