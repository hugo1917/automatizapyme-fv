import express from 'express';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { can, MODULES, DEPS } from './permissions.js';
import { checkPin, hashPin, makeTokens } from './auth.js';
import { pinError, newRecoveryCode, normCode, signupError, createBusiness } from './accounts.js';
import { analyze, WINDOW_DAYS } from './replenish.js';
import { waLink, orderText, money, validSignature } from './whatsapp.js';
import { tenantContext } from './db.js';
import { requestMiddleware, log, inc, renderMetrics } from './obs.js';
import { lockedMinutes, hit, clear } from './throttle.js';
import { emit, stats as outboxStats } from './outbox.js';
import { lockStock, moveStock } from './inventory.js';
import { mountOnline } from './online.js';
import { mountCrm } from './crm.js';
import { mountMarketing, processWebhook } from './marketing.js';
import { mountReturns } from './returns.js';
import { mountOperacion } from './operacion.js';
import { mountAnalytics } from './analytics.js';
import { mountForecast } from './forecast.js';
import { mountPricing } from './pricing.js';
import { mountPayments } from './payments.js';
import { mountAccounting } from './accounting.js';
import { mountInvoicing } from './invoicing.js';
import { mountApi } from './api.js';
import { clean, normPhone, ensureCustomer } from './orders.js';
import { applyCoupon, redeemCoupon, earnPoints, allocate, pointsBalance } from './loyalty.js';

const E = (status, message, code) => Object.assign(new Error(message), { status, code: code || (status === 403 ? 'forbidden' : 'bad_request') });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = (s) => { if (!UUID.test(String(s))) throw E(400, 'Dato inválido.'); return s; };
const round2 = (n) => Math.round(n * 100) / 100;
const DUMMY_HASH = hashPin('000000');
const LOCAL = "AT TIME ZONE 'America/Mexico_City'";
const ES = { name: 'Producto', units: 'Unidades', revenue: 'Ventas', cost: 'Costo', profit: 'Utilidad', stock: 'Existencias', stock_value: 'Valor en costo', employee: 'Empleado', sales: 'Ventas (núm.)', total: 'Total', period: 'Periodo', supplier: 'Proveedor', qty: 'Cantidad', unit_cost: 'Costo unitario', subtotal: 'Subtotal' };

export function createApp(db, { secret = 'dev-secret-change-me', now = () => new Date(), sendTemplate: sendOverride, sendText: sendTextOverride } = {}) {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(requestMiddleware);
  app.use(express.json({ limit: '100kb', verify: (req, _r, buf) => { req.raw = buf; } }));
  // Panel: sin scripts en línea; solo se permiten los de este mismo origen (los estilos en línea se conservan para los colores dinámicos).
  const PANEL_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'";
  app.use((req, res, next) => { if (req.method === 'GET' && (req.path === '/' || req.path === '/index.html')) { res.setHeader('Content-Security-Policy', PANEL_CSP); res.setHeader('Cache-Control', 'no-cache'); } next(); });
  app.use(express.static(fileURLToPath(new URL('../public/', import.meta.url))));   // interfaz web
  const tokens = makeTokens(secret);
  const h = (fn) => (req, res, next) => fn(req, res).catch(next);
  const modOn = async (biz, m) => (await db.query('SELECT enabled FROM business_modules WHERE business_id=$1 AND module=$2', [biz, m]))[0]?.enabled === true;
  const since = (days) => new Date(now().getTime() - days * 864e5).toISOString();

  // ---- Sucursales: a cuáles puede entrar cada quien, y cuál usa una operación ----
  const branchRows = (u) => u.role === 'owner'
    ? db.query('SELECT id,name,is_main FROM branches WHERE business_id=$1 AND active ORDER BY is_main DESC, name', [u.business_id])
    : db.query('SELECT b.id,b.name,b.is_main FROM branches b JOIN user_branches ub ON ub.branch_id=b.id WHERE ub.user_id=$1 AND b.active ORDER BY b.is_main DESC, b.name', [u.id]);
  async function resolveBranch(u, requested) {
    if (!(await modOn(u.business_id, 'branches'))) return (await db.query('SELECT id FROM branches WHERE business_id=$1 AND is_main', [u.business_id]))[0].id;   // módulo apagado: todo va a la principal
    const list = await branchRows(u);
    if (requested) {
      const want = String(id(requested)).toLowerCase();
      if (!list.some((b) => b.id === want)) throw E(403, 'No tienes acceso a esa sucursal.');
      return want;
    }
    if (!list.length) throw E(403, 'Aún no tienes una sucursal asignada. Pide al dueño que te asigne una.');
    return list[0].id;
  }
  const aud = (t, u, action, entity, entityId, detail = {}) =>
    t.query('INSERT INTO audit_log(business_id,user_id,action,entity,entity_id,detail) VALUES($1,$2,$3,$4,$5,$6::jsonb)', [u.business_id, u.id, action, entity, entityId, JSON.stringify(detail)]);

  // Permiso + módulo, siempre en el servidor. El rol se lee de la BD, nunca del token.
  const guardFn = (perm, mod) => async (req, _res, next) => {
    try {
      const p = tokens.verify((req.headers.authorization || '').replace('Bearer ', ''));
      if (!p) throw E(401, 'Inicia sesión para continuar.', 'unauthenticated');
      const [u] = await db.query('SELECT id,name,role,business_id,phone,session_version,(recovery_hash IS NOT NULL) recovery_set FROM users WHERE id=$1 AND active', [p.uid]);
      if (!u || (p.sv ?? 0) !== u.session_version) throw E(401, 'Tu sesión ya no es válida. Inicia sesión otra vez.', 'unauthenticated');
      if (perm && !can(u.role, perm)) throw E(403, 'No tienes permiso para hacer esto.');
      if (mod && !(await modOn(u.business_id, mod))) throw E(403, 'Este módulo está apagado. El dueño puede encenderlo en Ajustes.', 'module_disabled');
      req.u = u;
      return tenantContext.run({ businessId: u.business_id }, next);   // desde aquí, RLS aísla cada consulta
    } catch (e) { next(e); }
  };
  const guard = (perm, mod) => Object.assign(guardFn(perm, mod), { isGuard: true });

  const session = (u) => tokens.sign({ uid: u.id, sv: u.session_version, exp: Date.now() + 12 * 36e5 });
  const outside = (fn) => tenantContext.run({}, fn);   // las tablas de intentos no son accesibles dentro del aislamiento por negocio

  // ---------- Públicas: configuración, salud, métricas, acceso y alta ----------
  const DEMO = () => process.env.SEED_DEMO === '1' || process.env.ALLOW_DEMO === '1';
  app.get('/config', (_req, res) => res.json({ demo: DEMO() }));
  app.get('/healthz', (_req, res) => res.json({ ok: true }));
  app.get('/readyz', h(async (_req, res) => { try { await db.query('SELECT 1'); res.json({ ok: true }); } catch { res.status(503).json({ ok: false }); } }));
  app.get('/metrics', h(async (req, res) => {
    const tk = process.env.METRICS_TOKEN;
    if (!tk) return res.sendStatus(404);
    if (req.headers.authorization !== `Bearer ${tk}`) return res.sendStatus(401);
    const o = await outboxStats(db);
    res.type('text/plain').send(renderMetrics({ outbox_pending: o.pending, outbox_dead: o.dead, outbox_oldest_pending_seconds: o.oldest }));
  }));

  app.post('/auth/login', h(async (req, res) => {
    const { login, pin } = req.body || {};
    const lk = 'login:' + String(login || '').toLowerCase().trim(), ik = 'ip:' + req.ip;
    for (const k of [lk, ik]) { const m = await lockedMinutes(db, k); if (m) throw E(429, `Demasiados intentos. Intenta de nuevo en ${m} minuto(s).`, 'throttled'); }
    const [u] = await db.query('SELECT id,pin_hash,session_version FROM users WHERE (email=$1 OR phone=$1) AND active', [String(login || '').trim()]);
    const ok = checkPin(pin || '', u ? u.pin_hash : DUMMY_HASH) && !!u;      // mismo trabajo exista o no el usuario
    if (!ok) {
      await hit(db, lk, { max: 5, windowMin: 15, lockMin: 15 });
      await hit(db, ik, { max: 30, windowMin: 15, lockMin: 15 });
      inc('login_failures_total');
      throw E(401, 'Usuario o PIN incorrecto. Revísalos e intenta de nuevo.', 'bad_login');
    }
    await clear(db, lk);
    res.json({ token: session(u) });
  }));

  app.post('/signup', h(async (req, res) => {
    const sk = 'signup:' + req.ip;
    if (await lockedMinutes(db, sk)) throw E(429, 'Se crearon demasiadas cuentas desde esta conexión. Intenta más tarde.', 'throttled');
    const b = req.body || {}, bad = signupError(b);
    if (bad) throw E(400, bad);
    await hit(db, sk, { max: 5, windowMin: 60, lockMin: 60 });
    try {
      const { user, recovery_code } = await createBusiness(db, b);
      res.status(201).json({ token: session(user), recovery_code });
    } catch (e) {
      if (e.code === '23505') throw E(409, 'Ese teléfono o correo ya tiene una cuenta. Inicia sesión.', 'conflict');
      throw e;
    }
  }));

  // ---------- Mi cuenta: cambiar PIN, cerrar sesiones, código de recuperación ----------
  app.post('/me/pin', guard(), h(async (req, res) => {
    const { current_pin, new_pin } = req.body || {}, key = 'pin:' + req.u.id;
    const m = await outside(() => lockedMinutes(db, key));
    if (m) throw E(429, `Demasiados intentos. Intenta de nuevo en ${m} minuto(s).`, 'throttled');
    const [row] = await db.query('SELECT pin_hash FROM users WHERE id=$1', [req.u.id]);
    if (!checkPin(String(current_pin || ''), row.pin_hash)) { await outside(() => hit(db, key, { max: 5, windowMin: 15, lockMin: 15 })); throw E(403, 'Tu PIN actual no es correcto.', 'bad_pin'); }
    const bad = pinError(new_pin);
    if (bad) throw E(400, bad);
    if (String(new_pin) === String(current_pin)) throw E(400, 'El PIN nuevo debe ser distinto al actual.');
    await outside(() => clear(db, key));
    const [u] = await db.tx(async (t) => {
      const r = await t.query('UPDATE users SET pin_hash=$1, pin_changed_at=now(), session_version=session_version+1 WHERE id=$2 RETURNING id, session_version', [hashPin(String(new_pin)), req.u.id]);
      await aud(t, req.u, 'user.pin_change', 'user', req.u.id);
      return r;
    });
    res.json({ ok: true, token: session(u) });   // las demás sesiones de esta persona quedan cerradas; esta sigue abierta
  }));
  app.post('/me/sessions/revoke', guard(), h(async (req, res) => {
    const [u] = await db.tx(async (t) => {
      const r = await t.query('UPDATE users SET session_version=session_version+1 WHERE id=$1 RETURNING id, session_version', [req.u.id]);
      await aud(t, req.u, 'user.sessions_revoked', 'user', req.u.id);
      return r;
    });
    res.json({ ok: true, token: session(u) });
  }));
  app.post('/me/recovery-code', guard('users.manage'), h(async (req, res) => {   // solo el dueño; pide el PIN para que nadie con la pantalla abierta lo genere
    const key = 'pin:' + req.u.id, m = await outside(() => lockedMinutes(db, key));
    if (m) throw E(429, `Demasiados intentos. Intenta de nuevo en ${m} minuto(s).`, 'throttled');
    const [row] = await db.query('SELECT pin_hash FROM users WHERE id=$1', [req.u.id]);
    if (!checkPin(String(req.body?.pin || ''), row.pin_hash)) { await outside(() => hit(db, key, { max: 5, windowMin: 15, lockMin: 15 })); throw E(403, 'Tu PIN no es correcto.', 'bad_pin'); }
    const code = newRecoveryCode();
    await db.tx(async (t) => { await t.query('UPDATE users SET recovery_hash=$1 WHERE id=$2', [hashPin(normCode(code)), req.u.id]); await aud(t, req.u, 'user.recovery_code_new', 'user', req.u.id); });
    res.json({ recovery_code: code });
  }));
  // Recuperar la cuenta del dueño con el código que recibió al crearla. Mismo error si el usuario o el código no existen.
  app.post('/auth/recover', h(async (req, res) => {
    const { login, code, new_pin } = req.body || {};
    const lk = 'recover:' + String(login || '').toLowerCase().trim(), ik = 'recover-ip:' + req.ip;
    for (const k of [lk, ik]) { const m = await lockedMinutes(db, k); if (m) throw E(429, `Demasiados intentos. Intenta de nuevo en ${m} minuto(s).`, 'throttled'); }
    const [u] = await db.query("SELECT id,business_id,recovery_hash FROM users WHERE (email=$1 OR phone=$1) AND active AND role='owner'", [String(login || '').trim()]);
    const ok = checkPin(normCode(code), u?.recovery_hash || DUMMY_HASH) && !!u?.recovery_hash;
    if (!ok) {
      await hit(db, lk, { max: 5, windowMin: 60, lockMin: 60 }); await hit(db, ik, { max: 20, windowMin: 60, lockMin: 60 });
      throw E(403, 'El usuario o el código de recuperación no son correctos.', 'bad_recovery');
    }
    const bad = pinError(new_pin);
    if (bad) throw E(400, bad);
    const fresh = newRecoveryCode();
    const [nu] = await db.tx(async (t) => {   // el código se gasta: sale uno nuevo
      const r = await t.query('UPDATE users SET pin_hash=$1, recovery_hash=$2, pin_changed_at=now(), session_version=session_version+1 WHERE id=$3 RETURNING id, session_version', [hashPin(String(new_pin)), hashPin(normCode(fresh)), u.id]);
      await aud(t, u, 'user.recovered', 'user', u.id);
      return r;
    });
    await clear(db, lk); await clear(db, 'login:' + String(login || '').toLowerCase().trim());
    res.json({ token: session(nu), recovery_code: fresh });
  }));

  app.get('/me', guard(), h(async (req, res) => {
    const mods = await db.query('SELECT module FROM business_modules WHERE business_id=$1 AND enabled', [req.u.business_id]);
    const on = mods.some((m) => m.module === 'branches');
    res.json({ user: { id: req.u.id, name: req.u.name, role: req.u.role, recovery_set: req.u.role === 'owner' ? req.u.recovery_set : undefined }, modules: mods.map((m) => m.module), branches: on ? await branchRows(req.u) : [] });
  }));

  // ---------- Módulos (etapas) ----------
  app.put('/modules/:key', guard('modules.manage'), h(async (req, res) => {
    const key = req.params.key, on = req.body?.enabled === true, biz = req.u.business_id;
    if (!MODULES.includes(key)) throw E(404, 'Ese módulo no existe.', 'not_found');
    if (on) for (const d of DEPS[key] || []) if (!(await modOn(biz, d))) throw E(409, `Primero enciende “${d}”.`, 'dependency');
    if (!on) for (const [m, ds] of Object.entries(DEPS)) if (ds.includes(key) && (await modOn(biz, m))) throw E(409, `Primero apaga “${m}”, que depende de este módulo.`, 'dependency');
    await db.tx(async (t) => {
      await t.query('INSERT INTO business_modules(business_id,module,enabled) VALUES($1,$2,$3) ON CONFLICT (business_id,module) DO UPDATE SET enabled=$3, updated_at=now()', [biz, key, on]);
      await aud(t, req.u, on ? 'module.on' : 'module.off', 'module', null, { key });
    });
    res.json({ module: key, enabled: on });
  }));

  // ---------- Equipo ----------
  app.get('/users', guard('users.manage', 'team'), h(async (req, res) =>
    res.json(await db.query('SELECT id,name,role,phone,active,(SELECT COALESCE(array_agg(branch_id),ARRAY[]::uuid[]) FROM user_branches ub WHERE ub.user_id=users.id) branch_ids FROM users WHERE business_id=$1 ORDER BY name', [req.u.business_id]))));
  app.post('/users', guard('users.manage', 'team'), h(async (req, res) => {
    const { name, role, pin, phone } = req.body || {};
    if (!name || !['cashier', 'warehouse'].includes(role)) throw E(400, 'Escribe el nombre y elige el puesto: cajero o encargado de almacén.');
    if (!/^\d{4,8}$/.test(String(pin || ''))) throw E(400, 'El PIN debe tener de 4 a 8 números.');
    const biz = req.u.business_id, allB = await db.query('SELECT id,is_main FROM branches WHERE business_id=$1 AND active', [biz]);
    const picked = Array.isArray(req.body.branch_ids) && req.body.branch_ids.length ? [...new Set(req.body.branch_ids.map((x) => String(id(x)).toLowerCase()))] : [allB.find((x) => x.is_main).id];
    if (picked.some((x) => !allB.some((b) => b.id === x))) throw E(404, 'Una de las sucursales no existe.', 'not_found');
    const [u] = await db.tx(async (t) => {
      const r = await t.query('INSERT INTO users(name,role,phone,pin_hash,business_id) VALUES($1,$2,$3,$4,$5) RETURNING id,name,role', [name, role, phone || null, hashPin(pin), biz]);
      for (const bid of picked) await t.query('INSERT INTO user_branches(business_id,user_id,branch_id) VALUES($1,$2,$3)', [biz, r[0].id, bid]);
      await aud(t, req.u, 'user.create', 'user', r[0].id, { role });
      return r;
    });
    res.status(201).json(u);
  }));
  app.patch('/users/:id', guard('users.manage', 'team'), h(async (req, res) => {
    const uid = id(req.params.id);
    if (uid === req.u.id) throw E(409, 'No puedes cambiar tu propio puesto ni desactivarte.', 'conflict');
    const { active, role } = req.body || {};
    const [u] = await db.query('UPDATE users SET active=COALESCE($1,active), role=COALESCE($2,role) WHERE id=$3 AND business_id=$4 AND role<>\'owner\' RETURNING id,name,role,active', [typeof active === 'boolean' ? active : null, ['cashier', 'warehouse'].includes(role) ? role : null, uid, req.u.business_id]);
    if (!u) throw E(404, 'No encontré a esa persona.', 'not_found');
    res.json(u);
  }));

  app.put('/users/:id/pin', guard('users.manage', 'team'), h(async (req, res) => {   // el dueño restablece el PIN de alguien de su equipo
    const uid = id(req.params.id), bad = pinError(req.body?.pin);
    if (bad) throw E(400, bad);
    const [u] = await db.tx(async (t) => {
      const r = await t.query("UPDATE users SET pin_hash=$1, pin_changed_at=now(), session_version=session_version+1 WHERE id=$2 AND business_id=$3 AND role<>'owner' RETURNING id, name, phone", [hashPin(String(req.body.pin)), uid, req.u.business_id]);
      if (r.length) await aud(t, req.u, 'user.pin_reset', 'user', uid);
      return r;
    });
    if (!u) throw E(404, 'No encontré a esa persona.', 'not_found');
    if (u.phone) await outside(() => clear(db, 'login:' + u.phone));   // si se había bloqueado por intentos, vuelve a poder entrar
    res.json({ ok: true });
  }));

  // ---------- Productos e inventario ----------
  app.get('/products', guard('products.read'), h(async (req, res) => {
    const biz = req.u.business_id, bOn = await modOn(biz, 'branches');
    // Con sucursales: el dueño ve el total consolidado (o una sucursal con ?branch_id=); el resto, solo la suya.
    const rows = !bOn || (req.u.role === 'owner' && !req.query.branch_id)
      ? await db.query('SELECT id,name,price::float8 price,cost::float8 cost,stock,min_stock,online,image_url,active,tax_kind,sat_product_key,sat_unit_key FROM products WHERE business_id=$1 ORDER BY name', [biz])
      : await db.query('SELECT p.id,p.name,p.price::float8 price,p.cost::float8 cost,COALESCE(bi.stock,0)::int stock,p.min_stock,p.online,p.image_url,p.active,p.tax_kind,p.sat_product_key,p.sat_unit_key FROM products p LEFT JOIN branch_inventory bi ON bi.product_id=p.id AND bi.branch_id=$2 WHERE p.business_id=$1 ORDER BY p.name', [biz, await resolveBranch(req.u, req.query.branch_id)]);
    res.json(can(req.u.role, 'costs.read') ? rows : rows.map(({ cost, ...x }) => x));  // el cajero nunca recibe costos
  }));
  app.post('/products', guard('products.write'), h(async (req, res) => {
    const { name, price, cost = 0, stock = 0, min_stock = 0 } = req.body || {};
    if (!name || !(price > 0)) throw E(400, 'Escribe el nombre y un precio mayor a 0.');
    const qty0 = Math.max(0, parseInt(stock) || 0), branchId = await resolveBranch(req.u, req.body.branch_id);
    const [p] = await db.tx(async (t) => {
      const r = await t.query('INSERT INTO products(business_id,created_by,name,price,cost,stock,min_stock) VALUES($1,$2,$3,$4,$5,0,$6) RETURNING id,name,price::float8 price,stock,min_stock', [req.u.business_id, req.u.id, name, price, cost, min_stock]);
      if (qty0 > 0) {
        await lockStock(t, req.u.business_id, branchId, r[0].id);
        await moveStock(t, { biz: req.u.business_id, branchId, productId: r[0].id, delta: qty0, kind: 'initial', userId: req.u.id });
        r[0].stock = qty0;
      }
      await aud(t, req.u, 'product.create', 'product', r[0].id, { name, price });
      return r;
    });
    res.status(201).json(p);
  }));
  app.patch('/products/:id', guard('products.write'), h(async (req, res) => {
    const pid = id(req.params.id), b = req.body || {};
    if ('price' in b && !can(req.u.role, 'products.price')) throw E(403, 'Solo el dueño puede cambiar precios.');
    if ('price' in b && !(b.price > 0)) throw E(400, 'El precio debe ser mayor a 0.');
    const out = await db.tx(async (t) => {
      const [old] = await t.query('SELECT name,price::float8 price,cost::float8 cost,min_stock,active FROM products WHERE id=$1 AND business_id=$2 FOR UPDATE', [pid, req.u.business_id]);
      if (!old) throw E(404, 'No encontré ese producto.', 'not_found');
      const [n] = await t.query('UPDATE products SET name=COALESCE($1,name), price=COALESCE($2,price), cost=COALESCE($3,cost), min_stock=COALESCE($4,min_stock), updated_at=now() WHERE id=$5 RETURNING name,price::float8 price,min_stock', [b.name ?? null, b.price ?? null, b.cost ?? null, b.min_stock ?? null, pid]);
      if ('active' in b) await t.query('UPDATE products SET active=$1 WHERE id=$2', [b.active === true, pid]);
      if ('online' in b) await t.query('UPDATE products SET online=$1 WHERE id=$2', [b.online === true || b.online === 1 || b.online === '1', pid]);
      if ('image_url' in b) {
        const u = String(b.image_url || '').trim();
        if (u && !/^https:\/\/[^\s]{4,480}$/.test(u)) throw E(400, 'La foto debe ser un enlace que empiece con https://');
        await t.query('UPDATE products SET image_url=$1 WHERE id=$2', [u || null, pid]);
      }
      await aud(t, req.u, 'product.update', 'product', pid, { before: old, after: n });
      await emit(t, req.u.business_id, 'product.updated', { product_id: pid, price_changed: 'price' in b });
      return n;
    });
    res.json(out);
  }));
  app.post('/products/:id/adjust', guard('stock.adjust'), h(async (req, res) => {
    const pid = id(req.params.id), delta = Number(req.body?.delta), reason = String(req.body?.reason || '').trim();
    if (!Number.isInteger(delta) || delta === 0) throw E(400, 'Escribe cuántas piezas sumas o restas.');
    if (!reason) throw E(400, 'Escribe el motivo del ajuste (por ejemplo: se rompió, conteo físico).');
    const biz = req.u.business_id, branchId = await resolveBranch(req.u, req.body?.branch_id);
    const out = await db.tx(async (t) => {
      if (!(await t.query('SELECT 1 FROM products WHERE id=$1 AND business_id=$2', [pid, biz])).length) throw E(404, 'No encontré ese producto.', 'not_found');
      const cur = await lockStock(t, biz, branchId, pid);
      if (cur + delta < 0) throw E(409, `Solo tienes ${cur}; no puedes restar ${-delta}.`, 'conflict');
      await moveStock(t, { biz, branchId, productId: pid, delta, kind: 'adjust', userId: req.u.id });
      await aud(t, req.u, 'stock.adjust', 'product', pid, { branch_id: branchId, before: cur, after: cur + delta, delta, reason });
      await emit(t, biz, 'stock.adjusted', { product_id: pid, branch_id: branchId, delta, reason });
      return { stock: cur + delta };
    });
    res.json(out);
  }));

  // ---------- Ventas ----------
  app.post('/sales', guard('sales.create'), h(async (req, res) => {
    const { items, payment = 'cash', customer_id } = req.body || {};
    const biz = req.u.business_id, merged = {};
    // Ventas sin internet: la misma clave devuelve la misma venta (un reintento no duplica ni descuenta dos veces)
    const clientKey = req.body.client_key === undefined ? null : String(req.body.client_key);
    if (clientKey !== null && !/^[A-Za-z0-9_.:-]{8,80}$/.test(clientKey)) throw E(400, 'La clave de la venta no es válida.');
    const offline = req.body.offline === true && clientKey !== null;
    if (clientKey) {
      const [dup] = await db.query('SELECT id,total::float8 total,discount::float8 discount,needs_review FROM sales WHERE business_id=$1 AND client_key=$2', [biz, clientKey]);
      if (dup) return res.status(200).json({ id: dup.id, total: dup.total, discount: dup.discount, low: [], points_earned: 0, points_balance: null, duplicate: true, needs_review: dup.needs_review });
    }
    let when = now(); const ct = req.body.client_time ? new Date(req.body.client_time) : null;
    if (offline && ct && !Number.isNaN(ct.getTime()) && ct.getTime() <= Date.now() + 300e3 && ct.getTime() >= Date.now() - 7 * 864e5) when = ct;   // hora real de la venta (máx. 7 días atrás)
    const shortages = [];
    if (!Array.isArray(items) || !items.length) throw E(400, 'Agrega al menos un producto.');
    for (const i of items) {
      const q = Number(i.qty ?? 1);
      if (!Number.isInteger(q) || q < 1) throw E(400, 'La cantidad debe ser un número entero mayor a 0.');
      merged[id(i.product_id)] = (merged[i.product_id] || 0) + q;
    }
    if (!['cash', 'credit'].includes(payment)) throw E(400, 'La forma de pago debe ser contado o fiado.');
    if (payment === 'credit') {
      if (!(await modOn(biz, 'credit'))) throw E(403, 'Las ventas a fiado están apagadas. El dueño puede encenderlas en Ajustes.', 'module_disabled');
      if (!customer_id) throw E(400, 'Elige a qué cliente le vas a fiar.');
      if (!(await db.query('SELECT 1 FROM customers WHERE id=$1 AND business_id=$2 AND active', [id(customer_id), biz])).length) throw E(404, 'No encontré a ese cliente.', 'not_found');
    }
    const phoneIn = req.body.customer_phone ? normPhone(req.body.customer_phone) : null, couponCode = clean(req.body.coupon_code, 30);
    if (req.body.customer_phone && !phoneIn) throw E(400, 'Escribe el teléfono del cliente a 10 dígitos.');
    if (phoneIn && !(await modOn(biz, 'crm'))) throw E(403, 'La función de clientes está apagada. El dueño puede encenderla en Ajustes.', 'module_disabled');
    const loyaltyOn = await modOn(biz, 'loyalty');
    if (couponCode && !loyaltyOn) throw E(403, 'Los cupones están apagados. El dueño puede encenderlos en Ajustes.', 'module_disabled');
    const branchId = await resolveBranch(req.u, req.body.branch_id);
    const out = await db.tx(async (t) => {
      let total = 0; const lines = [], low = [];
      for (const [pid, qty] of Object.entries(merged).sort(([a], [b]) => (a < b ? -1 : 1))) {
        const [p0] = await t.query('SELECT name,price::float8 price,cost::float8 cost,min_stock,active FROM products WHERE id=$1 AND business_id=$2', [pid, biz]);
        if (!p0) throw E(404, 'Uno de los productos ya no existe.', 'not_found');
        if (!p0.active) throw E(409, `${p0.name} está desactivado: actívalo para venderlo.`, 'conflict');
        const p = { ...p0, stock: await lockStock(t, biz, branchId, pid) };   // existencias de ESTA sucursal
        let take = qty;
        if (qty > p.stock) {
          if (!offline) throw E(409, `Solo te quedan ${p.stock} de ${p.name}.`, 'conflict');
          take = p.stock; shortages.push(`${p.name}: se vendieron ${qty} y solo había ${p.stock}`);   // la venta ya ocurrió: se registra y se marca para revisar
        }
        lines.push({ pid, qty, take, ...p }); total += p.price * qty;
        if (p.stock - take <= p.min_stock) low.push({ name: p.name, stock: p.stock - take });
      }
      const gross = round2(total);
      let customerId = payment === 'credit' ? customer_id : null;
      if (!customerId && phoneIn) customerId = await ensureCustomer(t, biz, { phone: phoneIn, name: clean(req.body.customer_name, 80) || 'Cliente ' + phoneIn.slice(-4) });
      let discount = 0, coupon = null;
      if (couponCode) ({ coupon, discount } = await applyCoupon(t, { biz, code: couponCode, customerId, hasPhone: !!customerId, subtotal: gross }));
      total = round2(gross - discount);   // lo que realmente se cobra (y lo que se fía)
      const per = allocate(lines.map((l) => l.price * l.qty), discount);
      const [s] = await t.query('INSERT INTO sales(business_id,user_id,total,payment_type,customer_id,created_at,branch_id,discount,coupon_id,client_key,needs_review,review_note) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id', [biz, req.u.id, total, payment, customerId, when.toISOString(), branchId, discount, coupon?.id || null, clientKey, shortages.length > 0, shortages.length ? shortages.join('; ').slice(0, 500) : null]);
      for (const [i, l] of lines.entries()) {
        await t.query('INSERT INTO sale_items(sale_id,product_id,name,qty,price,cost,discount) VALUES($1,$2,$3,$4,$5,$6,$7)', [s.id, l.pid, l.name, l.qty, l.price, l.cost, per[i]]);
        if (l.take > 0) await moveStock(t, { biz, branchId, productId: l.pid, delta: -l.take, kind: 'sale', refType: 'sale', refId: s.id, userId: req.u.id });
      }
      if (coupon) await redeemCoupon(t, { biz, couponId: coupon.id, customerId, saleId: s.id, amount: discount });
      if (payment === 'credit') await t.query("INSERT INTO receivable_entries(business_id,customer_id,kind,amount,sale_id,created_by) VALUES($1,$2,'charge',$3,$4,$5)", [biz, customer_id, total, s.id, req.u.id]);
      let points = 0, balance = null;
      if (loyaltyOn && customerId) { points = await earnPoints(t, { biz, customerId, saleId: s.id, total, userId: req.u.id }); balance = await pointsBalance(t, customerId); }
      await aud(t, req.u, 'sale.create', 'sale', s.id, { total, discount, payment, branch_id: branchId, items: lines.length });
      await emit(t, biz, 'sale.created', { sale_id: s.id, branch_id: branchId, total, discount, payment, customer_id: customerId, items: lines.map((l) => ({ product_id: l.pid, qty: l.qty, price: l.price, cost: l.cost })) });
      if (shortages.length) await emit(t, biz, 'sale.needs_review', { sale_id: s.id, branch_id: branchId, note: shortages.join('; ').slice(0, 300) });
      return { id: s.id, total, discount, low, points_earned: points, points_balance: balance, needs_review: shortages.length > 0 };
    }).catch(async (e) => {
      if (clientKey && e.code === '23505') { const [dup] = await db.query('SELECT id,total::float8 total,discount::float8 discount,needs_review FROM sales WHERE business_id=$1 AND client_key=$2', [biz, clientKey]); if (dup) return { ...dup, low: [], points_earned: 0, points_balance: null, duplicate: true }; }   // dos envíos a la vez: gana uno
      throw e;
    });
    res.status(out.duplicate ? 200 : 201).json(out);
  }));

  // ---------- Fiado ----------
  const BAL = "COALESCE(SUM(CASE e.kind WHEN 'charge' THEN e.amount ELSE -e.amount END),0)::float8";
  const balanceOf = async (q, cid) => (await q.query(`SELECT ${BAL} b FROM receivable_entries e WHERE e.customer_id=$1`, [cid]))[0].b;
  app.get('/customers', guard('customers.lookup', 'credit'), h(async (req, res) => {
    const rows = await db.query(`SELECT c.id,c.name,c.phone,${BAL} balance FROM customers c LEFT JOIN receivable_entries e ON e.customer_id=c.id WHERE c.business_id=$1 AND c.active GROUP BY c.id ORDER BY c.name`, [req.u.business_id]);
    res.json(can(req.u.role, 'receivables.read') ? rows : rows.map(({ id, name, balance }) => ({ id, name, balance })));  // cajero: solo nombre y saldo
  }));
  app.post('/customers', guard('receivables.write', 'credit'), h(async (req, res) => {
    if (!req.body?.name) throw E(400, 'Escribe el nombre del cliente.');
    const [c] = await db.query('INSERT INTO customers(business_id,name,phone) VALUES($1,$2,$3) RETURNING id,name', [req.u.business_id, req.body.name, req.body.phone || null]);
    res.status(201).json({ ...c, balance: 0 });
  }));
  app.post('/customers/:id/payments', guard('receivables.write', 'credit'), h(async (req, res) => {
    const cid = id(req.params.id), amount = round2(Number(req.body?.amount));
    if (!(amount > 0)) throw E(400, 'Escribe cuánto abona el cliente.');
    const out = await db.tx(async (t) => {
      if (!(await t.query('SELECT 1 FROM customers WHERE id=$1 AND business_id=$2 FOR UPDATE', [cid, req.u.business_id])).length) throw E(404, 'No encontré a ese cliente.', 'not_found');
      const bal = await balanceOf(t, cid);
      if (amount > bal + 0.001) throw E(409, `El abono es mayor que lo que debe (${money(bal)}).`, 'conflict');
      await t.query("INSERT INTO receivable_entries(business_id,customer_id,kind,amount,created_by) VALUES($1,$2,'payment',$3,$4)", [req.u.business_id, cid, amount, req.u.id]);
      await aud(t, req.u, 'receivable.payment', 'customer', cid, { amount });
      await emit(t, req.u.business_id, 'receivable.paid', { customer_id: cid, amount });
      return { balance: round2(await balanceOf(t, cid)) };   // saldo nuevo en la misma respuesta
    });
    res.status(201).json(out);
  }));

  // ---------- Proveedores ----------
  app.get('/suppliers', guard('suppliers.read', 'suppliers'), h(async (req, res) =>
    res.json(await db.query('SELECT id,name,contact_name,phone,lead_days FROM suppliers WHERE business_id=$1 AND active ORDER BY name', [req.u.business_id]))));
  app.post('/suppliers', guard('suppliers.write', 'suppliers'), h(async (req, res) => {
    const { name, contact_name, phone, lead_days = 2 } = req.body || {};
    if (!name) throw E(400, 'Escribe el nombre del proveedor.');
    const [s] = await db.query('INSERT INTO suppliers(business_id,name,contact_name,phone,lead_days) VALUES($1,$2,$3,$4,$5) RETURNING id,name,lead_days', [req.u.business_id, name, contact_name || null, phone || null, lead_days]);
    res.status(201).json(s);
  }));
  app.put('/suppliers/:id/products', guard('suppliers.write', 'suppliers'), h(async (req, res) => {
    const sid = id(req.params.id), items = req.body?.items;
    if (!Array.isArray(items)) throw E(400, 'Manda la lista de productos que surte.');
    await db.tx(async (t) => {
      if (!(await t.query('SELECT 1 FROM suppliers WHERE id=$1 AND business_id=$2', [sid, req.u.business_id])).length) throw E(404, 'No encontré a ese proveedor.', 'not_found');
      for (const i of items) {
        if (!(await t.query('SELECT 1 FROM products WHERE id=$1 AND business_id=$2', [id(i.product_id), req.u.business_id])).length) throw E(404, 'Uno de los productos no existe.', 'not_found');
        await t.query('INSERT INTO product_suppliers(product_id,supplier_id,pack_size,unit_cost,preferred) VALUES($1,$2,$3,$4,$5) ON CONFLICT (product_id,supplier_id) DO UPDATE SET pack_size=$3, unit_cost=$4, preferred=$5', [i.product_id, sid, i.pack_size || 1, i.unit_cost ?? null, i.preferred !== false]);
      }
    });
    res.json({ ok: true });
  }));

  // ---------- Reposición y compras ----------
  async function suggestions(biz, branchId = null) {
    const rows = await db.query(`
      SELECT p.id product_id, p.name, CASE WHEN $3::uuid IS NULL THEN p.stock ELSE COALESCE(bi.stock,0)::int END stock, p.min_stock,
        COALESCE((SELECT SUM(si.qty - si.returned_qty) FROM sale_items si JOIN sales s ON s.id=si.sale_id WHERE si.product_id=p.id AND s.created_at>=$2 AND ($3::uuid IS NULL OR s.branch_id=$3)),0)::float8 sold28,
        ps.supplier_id, sp.name supplier, sp.lead_days, ps.pack_size, ps.unit_cost::float8 unit_cost
      FROM products p
      LEFT JOIN branch_inventory bi ON bi.product_id=p.id AND bi.branch_id=$3
      LEFT JOIN LATERAL (SELECT * FROM product_suppliers WHERE product_id=p.id ORDER BY preferred DESC, unit_cost ASC NULLS LAST LIMIT 1) ps ON true
      LEFT JOIN suppliers sp ON sp.id=ps.supplier_id AND sp.active
      WHERE p.business_id=$1 AND p.active ORDER BY p.name`, [biz, since(WINDOW_DAYS), branchId]);
    return rows.map((r) => ({ ...r, ...analyze({ sold28: r.sold28, stock: r.stock, min: r.min_stock, leadDays: r.lead_days ?? 2, pack: r.pack_size ?? 1, supplier: r.supplier || 'Tu proveedor' }) }));
  }
  app.get('/replenishment', guard('replenish.read', 'purchasing'), h(async (req, res) => {
    const bsel = req.query.branch_id && (await modOn(req.u.business_id, 'branches')) ? await resolveBranch(req.u, req.query.branch_id) : null;
    const items = await suggestions(req.u.business_id, bsel), by = {};
    for (const i of items.filter((x) => x.needs && x.supplier_id)) {
      (by[i.supplier_id] ||= { supplier_id: i.supplier_id, supplier: i.supplier, items: [], estimated_total: 0 }).items.push({ product_id: i.product_id, name: i.name, qty: i.qty, why: i.why });
      by[i.supplier_id].estimated_total = round2(by[i.supplier_id].estimated_total + i.qty * (i.unit_cost || 0));
    }
    res.json({ items, orders: Object.values(by), without_supplier: items.filter((x) => x.needs && !x.supplier_id).map((x) => x.name) });
  }));
  async function loadOrder(biz, oid) {
    const [o] = await db.query('SELECT o.id,o.status,o.supplier_id,o.branch_id,s.name supplier,s.contact_name,s.phone,b.name business FROM purchase_orders o JOIN suppliers s ON s.id=o.supplier_id JOIN businesses b ON b.id=o.business_id WHERE o.id=$1 AND o.business_id=$2', [oid, biz]);
    if (!o) throw E(404, 'No encontré ese pedido.', 'not_found');
    o.items = await db.query('SELECT i.product_id,p.name,i.qty,i.unit_cost::float8 unit_cost,(i.qty*i.unit_cost)::float8 subtotal FROM purchase_order_items i JOIN products p ON p.id=i.product_id WHERE i.purchase_order_id=$1 ORDER BY p.name', [oid]);
    o.total = round2(o.items.reduce((a, i) => a + i.subtotal, 0));
    return o;
  }
  app.post('/purchase-orders', guard('purchases.write', 'purchasing'), h(async (req, res) => {
    const sid = id(req.body?.supplier_id), biz = req.u.business_id;
    if (!(await db.query('SELECT 1 FROM suppliers WHERE id=$1 AND business_id=$2 AND active', [sid, biz])).length) throw E(404, 'No encontré a ese proveedor.', 'not_found');
    const sug = (await suggestions(biz)).filter((x) => x.supplier_id === sid);
    let lines;
    if (Array.isArray(req.body.items) && req.body.items.length) {
      lines = req.body.items.map((i) => { const s = sug.find((x) => x.product_id === i.product_id); if (!s || !(i.qty >= 1)) throw E(400, 'Ese producto no es de este proveedor o la cantidad no es válida.'); return { product_id: s.product_id, qty: Math.floor(i.qty), unit_cost: s.unit_cost || 0 }; });
    } else lines = sug.filter((x) => x.needs).map((x) => ({ product_id: x.product_id, qty: x.qty, unit_cost: x.unit_cost || 0 }));
    if (!lines.length) throw E(409, 'Por ahora no hace falta pedirle a este proveedor.', 'conflict');
    const poBranch = await resolveBranch(req.u, req.body.branch_id);
    const oid = await db.tx(async (t) => {
      const [o] = await t.query('INSERT INTO purchase_orders(business_id,supplier_id,created_by,branch_id) VALUES($1,$2,$3,$4) RETURNING id', [biz, sid, req.u.id, poBranch]);
      for (const l of lines) await t.query('INSERT INTO purchase_order_items(purchase_order_id,product_id,qty,unit_cost) VALUES($1,$2,$3,$4)', [o.id, l.product_id, l.qty, l.unit_cost]);
      await aud(t, req.u, 'po.create', 'purchase_order', o.id, { items: lines.length });
      return o.id;
    });
    res.status(201).json(await loadOrder(biz, oid));
  }));
  app.post('/purchase-orders/:id/send', guard('purchases.write', 'purchasing'), h(async (req, res) => {
    const o = await loadOrder(req.u.business_id, id(req.params.id));
    if (!o.phone) throw E(409, 'Ese proveedor no tiene teléfono. Agrégalo para enviar el pedido por WhatsApp.', 'conflict');
    const text = orderText(o.business, o, o.items, o.total);
    await db.query("UPDATE purchase_orders SET status='sent' WHERE id=$1 AND status='draft'", [o.id]);
    res.json({ url: waLink(o.phone, text), text });
  }));
  app.get('/purchase-orders/:id/pdf', guard('purchases.read', 'purchasing'), h(async (req, res) => {
    const o = await loadOrder(req.u.business_id, id(req.params.id));
    const buf = await toPdf(`Pedido a ${o.supplier}`, [...o.items.map((i) => ({ qty: i.qty, name: i.name, unit_cost: money(i.unit_cost), subtotal: money(i.subtotal) })), { qty: '', name: 'TOTAL', unit_cost: '', subtotal: money(o.total) }]);
    res.type('application/pdf').send(buf);
  }));
  app.post('/purchase-orders/:id/receive', guard('purchases.write', 'purchasing'), h(async (req, res) => {
    const oid = id(req.params.id), biz = req.u.business_id, due = req.body?.due_date;
    const o = await loadOrder(biz, oid);
    if (o.status === 'received') throw E(409, 'Ese pedido ya se recibió.', 'conflict');
    const bill = due && (await modOn(biz, 'payables'));
    await db.tx(async (t) => {
      for (const i of o.items) {
        await lockStock(t, biz, o.branch_id, i.product_id);
        await moveStock(t, { biz, branchId: o.branch_id, productId: i.product_id, delta: i.qty, kind: 'purchase', refType: 'purchase_order', refId: oid, userId: req.u.id });
      }
      await t.query("UPDATE purchase_orders SET status='received' WHERE id=$1", [oid]);
      if (bill && o.total > 0) await t.query('INSERT INTO supplier_bills(business_id,supplier_id,purchase_order_id,amount,due_date) VALUES($1,$2,$3,$4,$5)', [biz, o.supplier_id, oid, o.total, due]);
      await aud(t, req.u, 'po.receive', 'purchase_order', oid, { items: o.items.length, bill: !!bill });
    });
    res.json({ received: o.items.length, bill_created: !!(bill && o.total > 0) });
  }));

  // ---------- Cuentas por pagar ----------
  app.get('/bills', guard('payables.read', 'payables'), h(async (req, res) => res.json(await db.query(
    `SELECT b.id,s.name supplier,b.amount::float8 amount,(b.amount-COALESCE(SUM(p.amount),0))::float8 balance,to_char(b.due_date,'YYYY-MM-DD') due_date,(b.due_date-current_date)::int days_to_due
     FROM supplier_bills b JOIN suppliers s ON s.id=b.supplier_id LEFT JOIN supplier_payments p ON p.bill_id=b.id
     WHERE b.business_id=$1 GROUP BY b.id,s.name HAVING b.amount-COALESCE(SUM(p.amount),0)>0 ORDER BY b.due_date`, [req.u.business_id]))));
  app.post('/bills', guard('payables.write', 'payables'), h(async (req, res) => {
    const { supplier_id, amount, due_date, note } = req.body || {};
    if (!(amount > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(due_date || '')) throw E(400, 'Escribe el monto y la fecha de vencimiento (AAAA-MM-DD).');
    if (!(await db.query('SELECT 1 FROM suppliers WHERE id=$1 AND business_id=$2', [id(supplier_id), req.u.business_id])).length) throw E(404, 'No encontré a ese proveedor.', 'not_found');
    const [b] = await db.query('INSERT INTO supplier_bills(business_id,supplier_id,amount,due_date,note) VALUES($1,$2,$3,$4,$5) RETURNING id', [req.u.business_id, supplier_id, amount, due_date, note || null]);
    res.status(201).json(b);
  }));
  app.post('/bills/:id/payments', guard('payables.write', 'payables'), h(async (req, res) => {
    const bid = id(req.params.id), amount = round2(Number(req.body?.amount));
    if (!(amount > 0)) throw E(400, 'Escribe cuánto pagaste.');
    const out = await db.tx(async (t) => {
      const [b] = await t.query('SELECT amount::float8 amount FROM supplier_bills WHERE id=$1 AND business_id=$2 FOR UPDATE', [bid, req.u.business_id]);
      if (!b) throw E(404, 'No encontré esa cuenta.', 'not_found');
      const [{ paid }] = await t.query('SELECT COALESCE(SUM(amount),0)::float8 paid FROM supplier_payments WHERE bill_id=$1', [bid]);
      if (amount > b.amount - paid + 0.001) throw E(409, `El pago es mayor que lo que falta (${money(b.amount - paid)}).`, 'conflict');
      await t.query('INSERT INTO supplier_payments(bill_id,amount,created_by) VALUES($1,$2,$3)', [bid, amount, req.u.id]);
      await aud(t, req.u, 'bill.payment', 'supplier_bill', bid, { amount });
      return { balance: round2(b.amount - paid - amount) };
    });
    res.status(201).json(out);
  }));

  // ---------- Sucursales, traspasos e inventario consolidado (F1) ----------
  app.get('/branches', guard('branches.read', 'branches'), h(async (req, res) => res.json(await branchRows(req.u))));
  app.get('/branches/all', guard('transfers.write', 'branches'), h(async (req, res) =>
    res.json(await db.query('SELECT id,name,is_main FROM branches WHERE business_id=$1 AND active ORDER BY is_main DESC, name', [req.u.business_id]))));
  const branchName = (v) => {
    const n = String(v ?? '').trim();
    if (n.length < 2 || n.length > 60) throw E(400, 'Escribe el nombre de la sucursal (de 2 a 60 letras).');
    return n;
  };
  app.post('/branches', guard('branches.write', 'branches'), h(async (req, res) => {
    const name = branchName(req.body?.name);
    try {
      const [b] = await db.tx(async (t) => {
        const r = await t.query('INSERT INTO branches(business_id,name,address) VALUES($1,$2,$3) RETURNING id,name,is_main', [req.u.business_id, name, req.body.address || null]);
        await aud(t, req.u, 'branch.create', 'branch', r[0].id, { name });
        return r;
      });
      res.status(201).json(b);
    } catch (e) { if (e.code === '23505') throw E(409, 'Ya tienes una sucursal con ese nombre.', 'conflict'); throw e; }
  }));
  app.patch('/branches/:id', guard('branches.write', 'branches'), h(async (req, res) => {
    const bid = id(req.params.id), b = req.body || {}, biz = req.u.business_id;
    const name = b.name === undefined ? null : branchName(b.name);
    if (b.active === false) {
      const [x] = await db.query('SELECT is_main, COALESCE((SELECT sum(stock) FROM branch_inventory WHERE branch_id=$1),0)::int stock FROM branches WHERE id=$1 AND business_id=$2', [bid, biz]);
      if (!x) throw E(404, 'No encontré esa sucursal.', 'not_found');
      if (x.is_main) throw E(409, 'La sucursal principal no se puede desactivar.', 'conflict');
      if (x.stock > 0) throw E(409, `Esa sucursal todavía tiene ${x.stock} pieza(s). Pásalas a otra con un traspaso antes de desactivarla.`, 'conflict');
    }
    try {
      const [r] = await db.query('UPDATE branches SET name=COALESCE($1,name), address=COALESCE($2,address), active=COALESCE($3,active) WHERE id=$4 AND business_id=$5 RETURNING id,name,is_main,active', [name, b.address ?? null, typeof b.active === 'boolean' ? b.active : null, bid, biz]);
      if (!r) throw E(404, 'No encontré esa sucursal.', 'not_found');
      res.json(r);
    } catch (e) { if (e.code === '23505') throw E(409, 'Ya tienes una sucursal con ese nombre.', 'conflict'); throw e; }
  }));
  app.put('/users/:id/branches', guard('users.manage', 'team'), h(async (req, res) => {
    const uid = id(req.params.id), ids = req.body?.branch_ids, biz = req.u.business_id;
    if (!Array.isArray(ids) || !ids.length) throw E(400, 'Elige al menos una sucursal.');
    await db.tx(async (t) => {
      const [u] = await t.query('SELECT role FROM users WHERE id=$1 AND business_id=$2', [uid, biz]);
      if (!u) throw E(404, 'No encontré a esa persona.', 'not_found');
      if (u.role === 'owner') throw E(409, 'El dueño ya tiene acceso a todas las sucursales.', 'conflict');
      const want = [...new Set(ids.map((x) => String(id(x)).toLowerCase()))];
      for (const bid of want) if (!(await t.query('SELECT 1 FROM branches WHERE id=$1 AND business_id=$2 AND active', [bid, biz])).length) throw E(404, 'Una de las sucursales no existe.', 'not_found');
      await t.query('DELETE FROM user_branches WHERE user_id=$1', [uid]);
      for (const bid of want) await t.query('INSERT INTO user_branches(business_id,user_id,branch_id) VALUES($1,$2,$3)', [biz, uid, bid]);
      await aud(t, req.u, 'user.branches', 'user', uid, { branches: want });
    });
    res.json({ ok: true });
  }));

  // Traspaso: sale de una sucursal y entra a otra en UNA transacción. Si algo falla, no cambia nada.
  app.post('/transfers', guard('transfers.write', 'branches'), h(async (req, res) => {
    const biz = req.u.business_id, b = req.body || {};
    const from = String(id(b.from_branch_id)).toLowerCase(), to = String(id(b.to_branch_id)).toLowerCase();
    if (from === to) throw E(400, 'El origen y el destino deben ser sucursales distintas.');
    if (!Array.isArray(b.items) || !b.items.length) throw E(400, 'Agrega al menos un producto al traspaso.');
    const merged = {};
    for (const i of b.items) {
      const q = Number(i.qty);
      if (!Number.isInteger(q) || q < 1) throw E(400, 'Cada cantidad debe ser un número entero mayor a 0.');
      const pid = String(id(i.product_id)).toLowerCase();
      merged[pid] = (merged[pid] || 0) + q;
    }
    if (!(await branchRows(req.u)).some((x) => x.id === from)) throw E(403, 'No tienes acceso a la sucursal de origen.');
    const names = Object.fromEntries((await db.query('SELECT id,name FROM branches WHERE business_id=$1 AND active AND id = ANY($2::uuid[])', [biz, [from, to]])).map((x) => [x.id, x.name]));
    if (!names[from] || !names[to]) throw E(404, 'No encontré una de las sucursales.', 'not_found');
    const pids = Object.keys(merged).sort();
    const out = await db.tx(async (t) => {
      const prods = {};
      for (const pid of pids) {
        const [p] = await t.query('SELECT name FROM products WHERE id=$1 AND business_id=$2', [pid, biz]);
        if (!p) throw E(404, 'Uno de los productos ya no existe.', 'not_found');
        prods[pid] = p.name;
      }
      const stock = {};
      for (const br of [from, to].sort()) for (const pid of pids) stock[br + pid] = await lockStock(t, biz, br, pid);   // orden fijo: sin bloqueos cruzados
      for (const pid of pids) if (merged[pid] > stock[from + pid]) throw E(409, `En ${names[from]} solo hay ${stock[from + pid]} de ${prods[pid]}.`, 'conflict');
      const [tr] = await t.query('INSERT INTO transfers(business_id,from_branch_id,to_branch_id,note,created_by,created_at) VALUES($1,$2,$3,$4,$5,$6) RETURNING id', [biz, from, to, b.note ? String(b.note).slice(0, 200) : null, req.u.id, now().toISOString()]);
      let units = 0;
      for (const pid of pids) {
        units += merged[pid];
        await t.query('INSERT INTO transfer_items(business_id,transfer_id,product_id,qty) VALUES($1,$2,$3,$4)', [biz, tr.id, pid, merged[pid]]);
        await moveStock(t, { biz, branchId: from, productId: pid, delta: -merged[pid], kind: 'transfer_out', refType: 'transfer', refId: tr.id, userId: req.u.id });
        await moveStock(t, { biz, branchId: to, productId: pid, delta: merged[pid], kind: 'transfer_in', refType: 'transfer', refId: tr.id, userId: req.u.id });
      }
      await aud(t, req.u, 'transfer.create', 'transfer', tr.id, { from, to, items: pids.length, units });
      await emit(t, biz, 'transfer.created', { transfer_id: tr.id, from, to, items: pids.map((pid) => ({ product_id: pid, qty: merged[pid] })) });
      return { id: tr.id, from: names[from], to: names[to], items: pids.length, units };
    });
    res.status(201).json(out);
  }));
  app.get('/transfers', guard('transfers.read', 'branches'), h(async (req, res) => {
    const mine = (await branchRows(req.u)).map((x) => x.id);
    res.json(await db.query(
      `SELECT t.id, t.created_at, t.note, fb.name from_name, tb.name to_name, u.name by_name,
              json_agg(json_build_object('product', p.name, 'qty', i.qty) ORDER BY p.name) items
       FROM transfers t JOIN branches fb ON fb.id=t.from_branch_id JOIN branches tb ON tb.id=t.to_branch_id
            LEFT JOIN users u ON u.id=t.created_by JOIN transfer_items i ON i.transfer_id=t.id JOIN products p ON p.id=i.product_id
       WHERE t.business_id=$1 AND ($2::boolean OR t.from_branch_id = ANY($3::uuid[]) OR t.to_branch_id = ANY($3::uuid[]))
       GROUP BY t.id, fb.name, tb.name, u.name ORDER BY t.created_at DESC LIMIT 50`, [req.u.business_id, req.u.role === 'owner', mine]));
  }));
  app.get('/inventory/matrix', guard('inventory.matrix', 'branches'), h(async (req, res) => {
    const br = await branchRows(req.u);
    const rows = await db.query('SELECT p.id product_id,p.name,p.min_stock,bi.branch_id,bi.stock FROM products p LEFT JOIN branch_inventory bi ON bi.product_id=p.id AND bi.branch_id = ANY($2::uuid[]) WHERE p.business_id=$1 ORDER BY p.name', [req.u.business_id, br.map((x) => x.id)]);
    const by = new Map();
    for (const r of rows) {
      const e = by.get(r.product_id) || { product_id: r.product_id, name: r.name, min_stock: r.min_stock, total: 0, by_branch: {} };
      if (r.branch_id) { e.by_branch[r.branch_id] = r.stock; e.total += r.stock; }
      by.set(r.product_id, e);
    }
    res.json({ branches: br, rows: [...by.values()] });
  }));
  async function branchCompare(biz, q) {
    const days = q.period === 'month' ? 30 : q.period === 'day' ? 1 : 7;
    const rows = await db.query(
      `SELECT b.id branch_id, b.name branch, COALESCE(s.sales,0)::int sales, COALESCE(s.total,0)::float8 total,
              CASE WHEN COALESCE(s.sales,0) > 0 THEN round(s.total / s.sales, 2) ELSE 0 END::float8 avg_ticket,
              COALESCE(s.profit,0)::float8 profit, COALESCE(i.stock_value,0)::float8 stock_value, COALESCE(i.low,0)::int low_stock,
              COALESCE(m.out_units,0)::int transfers_out, COALESCE(m.in_units,0)::int transfers_in
       FROM branches b
       LEFT JOIN (SELECT s.branch_id, count(*) FILTER (WHERE s.voided_at IS NULL) sales, sum(s.total - s.returned) total, sum(pr.profit) profit FROM sales s
                  LEFT JOIN (SELECT sale_id, sum((qty-returned_qty)*(price-cost) - discount*(qty-returned_qty)/qty) profit FROM sale_items GROUP BY sale_id) pr ON pr.sale_id = s.id
                  WHERE s.created_at >= $2 GROUP BY s.branch_id) s ON s.branch_id = b.id
       LEFT JOIN (SELECT bi.branch_id, sum(bi.stock * p.cost) stock_value, count(*) FILTER (WHERE bi.stock <= p.min_stock) low
                  FROM branch_inventory bi JOIN products p ON p.id = bi.product_id GROUP BY bi.branch_id) i ON i.branch_id = b.id
       LEFT JOIN (SELECT branch_id, sum(CASE WHEN kind='transfer_out' THEN -qty_delta ELSE 0 END) out_units, sum(CASE WHEN kind='transfer_in' THEN qty_delta ELSE 0 END) in_units
                  FROM inventory_movements WHERE created_at >= $2 GROUP BY branch_id) m ON m.branch_id = b.id
       WHERE b.business_id=$1 AND b.active ORDER BY total DESC, b.name`, [biz, since(days)]);
    const grand = rows.reduce((a, r) => a + r.total, 0);
    return rows.map((r) => ({ ...r, share_pct: grand ? Math.round((r.total / grand) * 1000) / 10 : 0 }));
  }
  app.get('/branches/compare', guard('reports.read', 'branches'), h(async (req, res) => res.json(await branchCompare(req.u.business_id, req.query))));

  // ---------- Reportes y exportación ----------
  const REPORTS = {
    branches: (biz, q) => branchCompare(biz, q),
    trends: (biz, q) => q.period === 'month'
      ? db.query(`SELECT to_char(date_trunc('week',created_at ${LOCAL}),'YYYY-MM-DD') period,count(*) FILTER (WHERE voided_at IS NULL)::int sales,SUM(total-returned)::float8 total FROM sales WHERE business_id=$1 AND created_at>=$2 GROUP BY 1 ORDER BY 1`, [biz, since(30)])
      : db.query(`SELECT to_char((created_at ${LOCAL})::date,'YYYY-MM-DD') period,count(*) FILTER (WHERE voided_at IS NULL)::int sales,SUM(total-returned)::float8 total FROM sales WHERE business_id=$1 AND created_at>=$2 GROUP BY 1 ORDER BY 1`, [biz, since(7)]),
    profit: (biz) => db.query(`SELECT p.name,SUM(si.qty-si.returned_qty)::int units,SUM((si.qty-si.returned_qty)*si.price - si.discount*(si.qty-si.returned_qty)/si.qty)::float8 revenue,SUM((si.qty-si.returned_qty)*si.cost)::float8 cost,SUM((si.qty-si.returned_qty)*(si.price-si.cost) - si.discount*(si.qty-si.returned_qty)/si.qty)::float8 profit
      FROM sale_items si JOIN sales s ON s.id=si.sale_id JOIN products p ON p.id=si.product_id WHERE s.business_id=$1 AND s.created_at>=$2 GROUP BY p.name ORDER BY profit DESC`, [biz, since(30)]),
    slow: (biz) => db.query(`SELECT p.name,p.stock,COALESCE(SUM(si.qty),0)::int units,(p.stock*p.cost)::float8 stock_value FROM products p
      LEFT JOIN (SELECT si.product_id,si.qty-si.returned_qty qty FROM sale_items si JOIN sales s ON s.id=si.sale_id WHERE s.created_at>=$2) si ON si.product_id=p.id
      WHERE p.business_id=$1 AND p.stock>0 GROUP BY p.id HAVING COALESCE(SUM(si.qty),0)<=2 ORDER BY units, stock_value DESC`, [biz, since(WINDOW_DAYS)]),
    'by-employee': (biz) => db.query(`SELECT u.name employee,count(*) FILTER (WHERE s.voided_at IS NULL)::int sales,SUM(s.total-s.returned)::float8 total FROM sales s JOIN users u ON u.id=s.user_id WHERE s.business_id=$1 AND s.created_at>=$2 GROUP BY u.name ORDER BY total DESC`, [biz, since(30)]),
  };
  app.get('/reports/:name', guard('reports.read', 'reports'), h(async (req, res) => {
    if (!REPORTS[req.params.name]) throw E(404, 'Ese reporte no existe.', 'not_found');
    res.json(await REPORTS[req.params.name](req.u.business_id, req.query));
  }));
  app.get('/export/:name', guard('reports.export', 'reports'), h(async (req, res) => {
    if (!REPORTS[req.params.name]) throw E(404, 'Ese reporte no existe.', 'not_found');
    const rows = (await REPORTS[req.params.name](req.u.business_id, req.query)).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v])));
    if (req.query.format === 'pdf') return res.type('application/pdf').send(await toPdf(`Reporte: ${req.params.name}`, rows));
    res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(Buffer.from(await toXlsx(req.params.name, rows)));
  }));

  mountOnline(app, { db, h, guard, E, id, modOn, branchRows, resolveBranch, aud, now });
  mountCrm(app, { db, h, guard, E, id, modOn, aud });
  mountMarketing(app, { db, h, guard, E, id, aud, now, send: sendOverride });
  mountReturns(app, { db, h, guard, E, id, aud });
  mountOperacion(app, { db, h, guard, E, id, aud, modOn, can });
  mountAnalytics(app, { db, h, guard, E, id, aud, toXlsx, toPdf, now: () => new Date() });
  mountForecast(app, { db, h, guard, E, id, aud, modOn, now: () => new Date() });
  mountPricing(app, { db, h, guard, E, id, aud, now: () => new Date() });
  mountPayments(app, { db, h, guard, E, id, aud, modOn });
  mountAccounting(app, { db, h, guard, E, aud });
  mountInvoicing(app, { db, h, guard, E, id, aud });
  mountApi(app, { db, h, guard, E, id, aud, modOn });

  // ---------- Webhook de WhatsApp ----------
  app.get('/webhooks/whatsapp', (req, res) => {
    const tk = process.env.WHATSAPP_VERIFY_TOKEN;
    return tk && req.query['hub.verify_token'] === tk ? res.send(req.query['hub.challenge']) : res.sendStatus(403);
  });
  app.post('/webhooks/whatsapp', h(async (req, res) => {
    if (!validSignature(req.raw, req.headers['x-hub-signature-256'], process.env.WHATSAPP_APP_SECRET)) return res.sendStatus(401);
    for (const e of req.body?.entry || []) for (const c of e.changes || []) for (const st of c.value?.statuses || [])
      await db.query('UPDATE notification_log SET status=$1 WHERE provider_id=$2', [st.status, st.id]);
    await processWebhook(db, req.body, sendTextOverride ? { sendText: sendTextOverride } : undefined);   // entregas, respuestas y bajas de campañas
    res.sendStatus(200);
  }));

  // eslint-disable-next-line no-unused-vars
  app.use((e, req, res, _next) => {
    let status = e.status || 500, message = e.message, code = e.code || 'error';
    if (e.type === 'entity.parse.failed') { status = 400; message = 'El formato de los datos no es válido.'; code = 'bad_request'; }
    if (e.type === 'entity.too.large') { status = 413; message = 'Los datos son demasiado grandes.'; code = 'too_large'; }
    if (status >= 500) {
      log('error', 'unhandled', { request_id: req.id, err: e.message });
      inc('http_errors_total', { kind: 'unhandled' });
      message = 'Algo salió mal. Intenta de nuevo en un momento.'; code = 'error';
    }
    res.status(status).json({ error: code, message, ...(status >= 500 ? { request_id: req.id } : {}) });
  });
  return app;
}

export async function toXlsx(title, rows) {
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet(title.slice(0, 30));
  if (rows.length) { ws.columns = Object.keys(rows[0]).map((k) => ({ header: ES[k] || k, key: k, width: 20 })); ws.addRows(rows); ws.getRow(1).font = { bold: true }; }
  return wb.xlsx.writeBuffer();
}
export function toPdf(title, rows) {
  return new Promise((resolve) => {
    const d = new PDFDocument({ margin: 40 }), b = [];
    d.on('data', (c) => b.push(c)); d.on('end', () => resolve(Buffer.concat(b)));
    d.fontSize(16).text(title).moveDown();
    if (rows.length) d.fontSize(9).text(Object.keys(rows[0]).map((k) => ES[k] || k).join('  |  ')).moveDown(0.3);
    rows.forEach((r) => d.fontSize(10).text(Object.values(r).join('  |  ')));
    d.end();
  });
}
