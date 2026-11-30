// Operación diaria (Entrega B): importar productos, historial de compras, vínculos producto-proveedor,
// bitácora de auditoría y lista de "primeros pasos".
import ExcelJS from 'exceljs';
import { round2 } from './loyalty.js';
import { moveStock, lockStock } from './inventory.js';

const strip = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
export const norm = (s) => strip(s).replace(/\s+/g, ' ');
const ALIAS = {
  name: ['nombre', 'producto', 'name', 'descripcion', 'articulo'],
  price: ['precio', 'precio venta', 'precio de venta', 'price', 'pventa'],
  cost: ['costo', 'cost', 'precio compra', 'precio de compra'],
  stock: ['existencias', 'existencia', 'stock', 'cantidad', 'inventario'],
  min_stock: ['minimo', 'min', 'min stock', 'stock minimo', 'min_stock', 'avisar cuando queden'],
};
export const MAX_ROWS = 2000;

// CSV con comillas, BOM y separador , o ; (Excel en español usa ;)
export function parseCsv(text) {
  const t = String(text).replace(/^﻿/, ''), first = t.split(/\r?\n/, 1)[0] || '';
  const sep = (first.match(/;/g) || []).length > (first.match(/,/g) || []).length ? ';' : ',';
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some((x) => x.trim() !== '')) rows.push(row); row = []; }
    else cell += c;
  }
  row.push(cell); if (row.some((x) => x.trim() !== '')) rows.push(row);
  return rows;
}
export async function parseXlsx(b64) {
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(Buffer.from(b64, 'base64'));
  const ws = wb.worksheets[0]; if (!ws) return [];
  const rows = []; ws.eachRow({ includeEmpty: false }, (r) => rows.push(r.values.slice(1).map((v) => (v && typeof v === 'object' ? (v.result ?? v.text ?? '') : (v ?? '')))));
  return rows.map((r) => r.map((x) => String(x)));
}
const num = (v) => { const s = String(v ?? '').replace(/[$\s]/g, '').replace(/,(?=\d{3}\b)/g, '').replace(',', '.'); return s === '' ? null : Number(s); };

// Convierte filas crudas en productos y los valida; no toca la base.
export function readRows(rows) {
  if (!rows.length) return { errors: ['El archivo está vacío.'], items: [] };
  const head = rows[0].map(norm), col = {};
  for (const [k, al] of Object.entries(ALIAS)) { const i = head.findIndex((h) => al.includes(h)); if (i >= 0) col[k] = i; }
  if (col.name === undefined || col.price === undefined) return { errors: ['Faltan columnas: necesito al menos "Nombre" y "Precio" en la primera fila.'], items: [] };
  if (rows.length - 1 > MAX_ROWS) return { errors: [`El archivo tiene más de ${MAX_ROWS} filas. Divídelo en partes.`], items: [] };
  const seen = new Map(), items = [];
  rows.slice(1).forEach((r, k) => {
    const line = k + 2, name = String(r[col.name] ?? '').trim().replace(/\s+/g, ' '), errs = [];
    const price = num(r[col.price]), cost = col.cost === undefined ? null : num(r[col.cost]);
    const stock = col.stock === undefined ? null : num(r[col.stock]), min = col.min_stock === undefined ? null : num(r[col.min_stock]);
    if (name.length < 2) errs.push('Falta el nombre.');
    if (name.length > 120) errs.push('El nombre es muy largo (máximo 120).');
    if (!(price > 0)) errs.push('El precio debe ser un número mayor a 0.');
    if (cost !== null && !(cost >= 0)) errs.push('El costo no es válido.');
    if (stock !== null && !(Number.isInteger(stock) && stock >= 0)) errs.push('Las existencias deben ser un entero de 0 o más.');
    if (min !== null && !(Number.isInteger(min) && min >= 0)) errs.push('El mínimo debe ser un entero de 0 o más.');
    const key = norm(name);
    if (key && seen.has(key)) errs.push(`Repetido: ya aparece en la fila ${seen.get(key)}.`); else if (key) seen.set(key, line);
    items.push({ line, name, price, cost, stock, min_stock: min, key, errors: errs });
  });
  return { errors: [], items };
}

export function mountOperacion(app, { db, h, guard, E, id, aud, modOn }) {
  // ---------- Importar productos ----------
  const resolveBranchFor = async (biz, user, branchId) => {
    const [r] = branchId
      ? await db.query('SELECT id FROM branches WHERE id=$1 AND business_id=$2 AND active', [id(branchId), biz])
      : await db.query('SELECT id FROM branches WHERE business_id=$1 AND is_main', [biz]);
    if (!r) throw E(404, 'No encontré esa sucursal.', 'not_found');
    return r.id;
  };
  app.post('/products/import', guard('products.write'), h(async (req, res) => {
    const b = req.body || {}, biz = req.u.business_id;
    let rows;
    try { rows = b.xlsx_base64 ? await parseXlsx(b.xlsx_base64) : parseCsv(b.csv ?? ''); } catch { throw E(400, 'No pude leer el archivo. Usa un .xlsx o un .csv.'); }
    const { errors, items } = readRows(rows);
    if (errors.length) throw E(400, errors[0]);
    const update = b.mode === 'update';
    const existing = new Map((await db.query('SELECT id, name, price::float8 price, cost::float8 cost, min_stock, active FROM products WHERE business_id=$1', [biz])).map((p) => [norm(p.name), p]));
    for (const it of items) {
      const ex = existing.get(it.key);
      it.action = it.errors.length ? 'error' : ex ? (update ? 'update' : 'skip') : 'create';
      if (ex) it.product_id = ex.id;
    }
    const sum = (a) => items.filter((i) => i.action === a).length;
    const summary = { total: items.length, create: sum('create'), update: sum('update'), skip: sum('skip'), error: sum('error') };
    if (b.dry_run !== false) return res.json({ dry_run: true, summary, rows: items.map(({ key, ...x }) => x).slice(0, 500) });
    if (summary.error && !b.ignore_errors) throw E(409, `Hay ${summary.error} fila(s) con errores. Corrígelas o confirma que quieres importar solo las correctas.`, 'conflict');
    const branchId = await resolveBranchFor(biz, req.u, b.branch_id);
    await db.tx(async (t) => {
      for (const it of items) {
        if (it.action === 'create') {
          const [p] = await t.query('INSERT INTO products(business_id,created_by,name,price,cost,stock,min_stock) VALUES($1,$2,$3,$4,$5,0,$6) RETURNING id', [biz, req.u.id, it.name, it.price, it.cost ?? 0, it.min_stock ?? 0]);
          if (it.stock > 0) { await lockStock(t, biz, branchId, p.id); await moveStock(t, { biz, branchId, productId: p.id, delta: it.stock, kind: 'initial', userId: req.u.id }); }
        } else if (it.action === 'update') {
          await t.query('UPDATE products SET price=$2, cost=COALESCE($3,cost), min_stock=COALESCE($4,min_stock), updated_at=now() WHERE id=$1 AND business_id=$5', [it.product_id, it.price, it.cost, it.min_stock, biz]);
        }
      }
      await aud(t, req.u, 'product.import', 'product', null, summary);
    });
    res.status(201).json({ dry_run: false, summary });
  }));
  app.get('/products/import/template', guard('products.write'), h(async (_req, res) => {
    res.type('text/csv; charset=utf-8').set('content-disposition', 'attachment; filename="plantilla-productos.csv"')
      .send('﻿Nombre,Precio,Costo,Existencias,Minimo\r\nHuevo (kg),42,35,20,5\r\nRefresco 600 ml,18,13,48,12\r\n');
  }));

  // ---------- Historial de pedidos de compra ----------
  app.get('/purchase-orders', guard('purchases.read', 'purchasing'), h(async (req, res) => {
    const q = req.query, params = [req.u.business_id], w = [];
    if (['draft', 'sent', 'received'].includes(q.status)) { params.push(q.status); w.push(`o.status = $${params.length}`); }
    if (q.supplier_id) { params.push(id(q.supplier_id)); w.push(`o.supplier_id = $${params.length}`); }
    res.json(await db.query(`SELECT o.id, o.status, o.created_at, s.name supplier, b.name branch, u.name created_by_name,
        COALESCE(sum(i.qty * i.unit_cost),0)::float8 total, count(i.*)::int items,
        json_agg(json_build_object('name', p.name, 'qty', i.qty) ORDER BY p.name) FILTER (WHERE i.purchase_order_id IS NOT NULL) lines
      FROM purchase_orders o JOIN suppliers s ON s.id=o.supplier_id LEFT JOIN branches b ON b.id=o.branch_id LEFT JOIN users u ON u.id=o.created_by
        LEFT JOIN purchase_order_items i ON i.purchase_order_id=o.id LEFT JOIN products p ON p.id=i.product_id
      WHERE o.business_id=$1 ${w.map((x) => 'AND ' + x).join(' ')} GROUP BY o.id, s.name, b.name, u.name ORDER BY o.created_at DESC LIMIT 100`, params));
  }));

  // ---------- Vincular productos con proveedores ----------
  app.get('/suppliers/:id/products', guard('suppliers.read', 'suppliers'), h(async (req, res) => {
    const sid = id(req.params.id), biz = req.u.business_id;
    if (!(await db.query('SELECT 1 FROM suppliers WHERE id=$1 AND business_id=$2', [sid, biz])).length) throw E(404, 'No encontré a ese proveedor.', 'not_found');
    res.json(await db.query(`SELECT p.id product_id, p.name, (ps.product_id IS NOT NULL) linked, COALESCE(ps.pack_size,1) pack_size, ps.unit_cost::float8 unit_cost, COALESCE(ps.preferred,false) preferred
      FROM products p LEFT JOIN product_suppliers ps ON ps.product_id=p.id AND ps.supplier_id=$2 WHERE p.business_id=$1 AND p.active ORDER BY (ps.product_id IS NULL), p.name`, [biz, sid]));
  }));
  app.delete('/suppliers/:id/products/:pid', guard('suppliers.write', 'suppliers'), h(async (req, res) => {
    const sid = id(req.params.id), pid = id(req.params.pid), biz = req.u.business_id;
    const r = await db.query('DELETE FROM product_suppliers ps USING suppliers s WHERE ps.supplier_id=s.id AND s.business_id=$3 AND ps.supplier_id=$1 AND ps.product_id=$2 RETURNING 1', [sid, pid, biz]);
    if (!r.length) throw E(404, 'Ese producto no estaba vinculado a este proveedor.', 'not_found');
    res.json({ ok: true });
  }));

  // ---------- Bitácora ----------
  const auditWhere = (req) => {
    const q = req.query, params = [req.u.business_id], w = [];
    if (q.user_id) { params.push(id(q.user_id)); w.push(`a.user_id = $${params.length}`); }
    if (q.action) { params.push(String(q.action).slice(0, 60)); w.push(`a.action = $${params.length}`); }
    if (q.entity) { params.push(String(q.entity).slice(0, 40)); w.push(`a.entity = $${params.length}`); }
    if (q.from && /^\d{4}-\d{2}-\d{2}$/.test(q.from)) { params.push(q.from); w.push(`a.created_at >= $${params.length}::date`); }
    if (q.to && /^\d{4}-\d{2}-\d{2}$/.test(q.to)) { params.push(q.to); w.push(`a.created_at < ($${params.length}::date + 1)`); }
    return { params, w: w.map((x) => 'AND ' + x).join(' ') };
  };
  const AUDIT_SQL = (w, lim, off) => `SELECT a.id, a.created_at, a.action, a.entity, a.entity_id, a.detail, u.name user_name,
      CASE a.entity WHEN 'product' THEN (SELECT name FROM products WHERE id=a.entity_id) WHEN 'customer' THEN (SELECT name FROM customers WHERE id=a.entity_id) WHEN 'user' THEN (SELECT name FROM users WHERE id=a.entity_id) ELSE NULL END entity_name
    FROM audit_log a LEFT JOIN users u ON u.id=a.user_id WHERE a.business_id=$1 ${w} ORDER BY a.id DESC LIMIT ${lim} OFFSET ${off}`;
  app.get('/audit', guard('audit.read'), h(async (req, res) => {
    const { params, w } = auditWhere(req), lim = Math.min(Number(req.query.limit) || 50, 200), off = Math.max(Number(req.query.offset) || 0, 0);
    res.json({ rows: await db.query(AUDIT_SQL(w, lim, off), params), actions: (await db.query('SELECT DISTINCT action FROM audit_log WHERE business_id=$1 ORDER BY action', [req.u.business_id])).map((r) => r.action) });
  }));
  app.get('/audit/export', guard('audit.read'), h(async (req, res) => {
    const { params, w } = auditWhere(req), rows = await db.query(AUDIT_SQL(w, 5000, 0), params);
    const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('Bitácora');
    ws.columns = [{ header: 'Fecha', key: 'f', width: 20 }, { header: 'Quién', key: 'u', width: 20 }, { header: 'Acción', key: 'a', width: 22 }, { header: 'Sobre', key: 's', width: 28 }, { header: 'Detalle', key: 'd', width: 80 }];
    for (const r of rows) ws.addRow({ f: new Date(r.created_at).toLocaleString('es-MX', { timeZone: 'America/Mexico_City' }), u: r.user_name || '', a: r.action, s: r.entity_name || r.entity, d: JSON.stringify(r.detail) });
    res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(Buffer.from(await wb.xlsx.writeBuffer()));
  }));

  // ---------- Primeros pasos ----------
  app.get('/onboarding', guard('users.manage'), h(async (req, res) => {
    const biz = req.u.business_id, one = async (sql) => (await db.query(sql, [biz]))[0].n;
    const [prods, users, mods, shop, sales] = await Promise.all([
      one('SELECT count(*)::int n FROM products WHERE business_id=$1 AND active'),
      one("SELECT count(*)::int n FROM users WHERE business_id=$1 AND role<>'owner'"),
      one('SELECT count(*)::int n FROM business_modules WHERE business_id=$1 AND enabled'),
      one('SELECT count(*)::int n FROM online_settings WHERE business_id=$1').catch(() => 0),
      one('SELECT count(*)::int n FROM sales WHERE business_id=$1'),
    ]);
    const steps = [
      { key: 'products', title: 'Agrega tus productos', hint: 'Uno por uno o importando un Excel.', done: prods > 0, tab: 'inv' },
      { key: 'team', title: 'Invita a tu equipo', hint: 'Enciende el módulo Equipo y da de alta a cajeros y almacén.', done: users > 0, tab: 'equipo' },
      { key: 'modules', title: 'Enciende solo lo que necesites', hint: 'Uno por uno, cuando estés listo.', done: mods > 0, tab: 'ajustes' },
      { key: 'shop', title: 'Configura tu tienda en línea', hint: 'Opcional: tu enlace para pedidos.', done: shop > 0, tab: 'ajustes', optional: true },
      { key: 'sale', title: 'Haz tu primera venta', hint: 'Una de prueba sirve; luego la puedes devolver.', done: sales > 0, tab: 'vender' },
    ];
    res.json({ steps, done: steps.filter((s) => s.done || s.optional).length === steps.length });
  }));
}
