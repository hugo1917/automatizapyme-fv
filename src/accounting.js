// Paquete mensual para el contador (F6.2): ventas, compras, cuentas por cobrar y por pagar, notas de crédito.
// Los precios del negocio YA incluyen IVA: subtotal = total / (1 + tasa) y IVA = total − subtotal, así que subtotal + IVA = total en cada renglón.
// No se afirma compatibilidad con ningún software contable: el formato lo define tu contador (las columnas se pueden elegir con ?columns=).
import ExcelJS from 'exceljs';
import { round2 } from './loyalty.js';
import { todayMx } from './analytics.js';

const TZ = "'America/Mexico_City'";
export const FACTOR = { iva16: 1.16, iva8: 1.08, iva0: 1, exento: 1 };
export const RATE = { iva16: 0.16, iva8: 0.08, iva0: 0, exento: 0 };
export const baseOf = (gross, kind) => round2(gross / (FACTOR[kind] ?? 1));
const MONEY = new Set(['subtotal', 'iva', 'total', 'discount', 'returned', 'net', 'amount', 'paid', 'balance', 'charges', 'payments']);

const SHEETS = {
  sales: { title: 'Ventas', cols: { date: 'Fecha', folio: 'Folio', branch: 'Sucursal', payment: 'Forma de pago', subtotal: 'Subtotal', discount: 'Descuento aplicado', iva: 'IVA', total: 'Total', returned: 'Devuelto', net: 'Neto' } },
  purchases: { title: 'Compras', cols: { date: 'Fecha', folio: 'Folio', supplier: 'Proveedor', subtotal: 'Subtotal', iva: 'IVA', total: 'Total' } },
  receivable: { title: 'Por cobrar', cols: { customer: 'Cliente', charges: 'Cargos', payments: 'Abonos', balance: 'Saldo al cierre' } },
  payable: { title: 'Por pagar', cols: { date: 'Fecha', supplier: 'Proveedor', due: 'Vence', amount: 'Importe', paid: 'Pagado', balance: 'Saldo' } },
  credit_notes: { title: 'Notas de crédito', cols: { date: 'Fecha', folio: 'Venta', branch: 'Sucursal', reason: 'Motivo', subtotal: 'Subtotal', iva: 'IVA', total: 'Total' } },
};
const monthRange = (m) => { const mm = /^\d{4}-(0[1-9]|1[0-2])$/.test(m || '') ? m : todayMx().slice(0, 7), [y, mo] = mm.split('-').map(Number), next = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`; return { month: mm, from: mm + '-01', to: next + '-01' }; };
const short = (id) => String(id).slice(0, 8).toUpperCase();
const PAY = { cash: 'Efectivo', card: 'Tarjeta', transfer: 'Transferencia', credit: 'Fiado' };

export async function buildSheets(db, biz, month) {
  const { from, to } = monthRange(month), out = {};
  // Ventas
  const L = await db.query(`SELECT s.id, to_char((s.created_at AT TIME ZONE ${TZ})::date,'YYYY-MM-DD') d, b.name branch, s.payment_type pay, s.returned::float8 returned,
      round(i.price*i.qty - i.discount, 2)::float8 net, i.discount::float8 disc, i.tax_kind
    FROM sales s JOIN sale_items i ON i.sale_id=s.id LEFT JOIN branches b ON b.id=s.branch_id
    WHERE s.business_id=$1 AND (s.created_at AT TIME ZONE ${TZ})::date >= $2::date AND (s.created_at AT TIME ZONE ${TZ})::date < $3::date ORDER BY s.created_at, s.id`, [biz, from, to]);
  const sales = new Map();
  for (const l of L) {
    const r = sales.get(l.id) || { date: l.d, folio: short(l.id), branch: l.branch, payment: PAY[l.pay] || l.pay, subtotal: 0, discount: 0, iva: 0, total: 0, returned: l.returned, net: 0 };
    r.total = round2(r.total + l.net); r.subtotal = round2(r.subtotal + baseOf(l.net, l.tax_kind)); r.discount = round2(r.discount + l.disc); sales.set(l.id, r);
  }
  out.sales = [...sales.values()].map((r) => ({ ...r, iva: round2(r.total - r.subtotal), net: round2(r.total - r.returned) }));
  // Compras (pedidos recibidos; la fecha es la del pedido). Costos con IVA incluido, igual que los precios.
  const P = await db.query(`SELECT o.id, to_char((o.created_at AT TIME ZONE ${TZ})::date,'YYYY-MM-DD') d, sp.name supplier, round(i.qty*i.unit_cost,2)::float8 amt, p.tax_kind
    FROM purchase_orders o JOIN purchase_order_items i ON i.purchase_order_id=o.id JOIN products p ON p.id=i.product_id JOIN suppliers sp ON sp.id=o.supplier_id
    WHERE o.business_id=$1 AND o.status='received' AND (o.created_at AT TIME ZONE ${TZ})::date >= $2::date AND (o.created_at AT TIME ZONE ${TZ})::date < $3::date ORDER BY o.created_at, o.id`, [biz, from, to]);
  const po = new Map();
  for (const l of P) { const r = po.get(l.id) || { date: l.d, folio: short(l.id), supplier: l.supplier, subtotal: 0, iva: 0, total: 0 }; r.total = round2(r.total + l.amt); r.subtotal = round2(r.subtotal + baseOf(l.amt, l.tax_kind)); po.set(l.id, r); }
  out.purchases = [...po.values()].map((r) => ({ ...r, iva: round2(r.total - r.subtotal) }));
  // Por cobrar al cierre del mes
  out.receivable = (await db.query(`SELECT c.name customer, COALESCE(sum(e.amount) FILTER (WHERE e.kind='charge'),0)::float8 charges,
      COALESCE(sum(e.amount) FILTER (WHERE e.kind<>'charge'),0)::float8 payments
    FROM receivable_entries e JOIN customers c ON c.id=e.customer_id WHERE e.business_id=$1 AND c.erased_at IS NULL AND (e.created_at AT TIME ZONE ${TZ})::date < $2::date GROUP BY c.id, c.name ORDER BY c.name`, [biz, to]))
    .map((r) => ({ customer: r.customer, charges: round2(r.charges), payments: round2(r.payments), balance: round2(r.charges - r.payments) })).filter((r) => r.balance !== 0);
  // Por pagar
  out.payable = (await db.query(`SELECT to_char((b.created_at AT TIME ZONE ${TZ})::date,'YYYY-MM-DD') d, sp.name supplier, to_char(b.due_date,'YYYY-MM-DD') due, b.amount::float8 amount, COALESCE(p.paid,0)::float8 paid
    FROM supplier_bills b JOIN suppliers sp ON sp.id=b.supplier_id LEFT JOIN (SELECT bill_id, sum(amount) paid FROM supplier_payments GROUP BY bill_id) p ON p.bill_id=b.id
    WHERE b.business_id=$1 AND (b.created_at AT TIME ZONE ${TZ})::date < $2::date AND b.amount - COALESCE(p.paid,0) > 0 ORDER BY b.due_date`, [biz, to]))
    .map((r) => ({ date: r.d, supplier: r.supplier, due: r.due, amount: r.amount, paid: r.paid, balance: round2(r.amount - r.paid) }));
  // Notas de crédito = devoluciones del mes (con el IVA de cada partida devuelta)
  const N = await db.query(`SELECT r.id, to_char((r.created_at AT TIME ZONE ${TZ})::date,'YYYY-MM-DD') d, r.sale_id, b.name branch, r.reason, ri.amount::float8 amt, i.tax_kind
    FROM sale_returns r JOIN sale_return_items ri ON ri.return_id=r.id JOIN sale_items i ON i.id=ri.sale_item_id LEFT JOIN branches b ON b.id=r.branch_id
    WHERE r.business_id=$1 AND (r.created_at AT TIME ZONE ${TZ})::date >= $2::date AND (r.created_at AT TIME ZONE ${TZ})::date < $3::date ORDER BY r.created_at, r.id`, [biz, from, to]);
  const cn = new Map();
  for (const l of N) { const r = cn.get(l.id) || { date: l.d, folio: short(l.sale_id), branch: l.branch, reason: l.reason, subtotal: 0, iva: 0, total: 0 }; r.total = round2(r.total + l.amt); r.subtotal = round2(r.subtotal + baseOf(l.amt, l.tax_kind)); cn.set(l.id, r); }
  out.credit_notes = [...cn.values()].map((r) => ({ ...r, iva: round2(r.total - r.subtotal) }));
  return out;
}
const sum = (rows, k) => round2(rows.reduce((s, r) => s + (r[k] || 0), 0));
export const summarize = (sh) => ({
  sales: { count: sh.sales.length, subtotal: sum(sh.sales, 'subtotal'), iva: sum(sh.sales, 'iva'), total: sum(sh.sales, 'total'), returned: sum(sh.sales, 'returned'), net: sum(sh.sales, 'net') },
  purchases: { count: sh.purchases.length, subtotal: sum(sh.purchases, 'subtotal'), iva: sum(sh.purchases, 'iva'), total: sum(sh.purchases, 'total') },
  credit_notes: { count: sh.credit_notes.length, subtotal: sum(sh.credit_notes, 'subtotal'), iva: sum(sh.credit_notes, 'iva'), total: sum(sh.credit_notes, 'total') },
  receivable: { count: sh.receivable.length, balance: sum(sh.receivable, 'balance') },
  payable: { count: sh.payable.length, balance: sum(sh.payable, 'balance') },
});

// CSV con BOM UTF-8 (para que Excel respete los acentos). Se neutralizan celdas que empiecen con = + - @ (inyección de fórmulas).
export function toCsv(rows, cols, labels) {
  const q = (v, isNum) => { if (v === null || v === undefined) return ''; let s = isNum ? Number(v).toFixed(2) : String(v); if (!isNum && /^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  return '﻿' + [cols.map((c) => q(labels[c])).join(','), ...rows.map((r) => cols.map((c) => q(r[c], MONEY.has(c))).join(','))].join('\r\n') + '\r\n';
}
async function toWorkbook(sheets, pick) {
  const wb = new ExcelJS.Workbook();
  for (const [k, def] of Object.entries(SHEETS)) {
    const cols = pick(k), ws = wb.addWorksheet(def.title);
    ws.columns = cols.map((c) => ({ header: def.cols[c], key: c, width: MONEY.has(c) ? 16 : 22, style: MONEY.has(c) ? { numFmt: '#,##0.00' } : {} }));
    for (const r of sheets[k]) ws.addRow(Object.fromEntries(cols.map((c) => [c, typeof r[c] === 'string' && /^[=+\-@]/.test(r[c]) ? "'" + r[c] : r[c]])));
    ws.getRow(1).font = { bold: true };
  }
  return wb.xlsx.writeBuffer();
}

export function mountAccounting(app, { db, h, guard, E, aud }) {
  const g = () => guard('reports.export', 'reports');
  const colsFor = (sheet, q) => { const all = Object.keys(SHEETS[sheet].cols), want = String(q || '').split(',').map((x) => x.trim()).filter(Boolean); if (!want.length) return all; const bad = want.filter((c) => !all.includes(c)); if (bad.length) throw E(400, `Columnas no válidas para ${sheet}: ${bad.join(', ')}.`); return want; };
  app.get('/accounting/summary', g(), h(async (req, res) => { const m = monthRange(req.query.month), sh = await buildSheets(db, req.u.business_id, m.month); res.json({ month: m.month, ...summarize(sh) }); }));
  app.get('/accounting/export', g(), h(async (req, res) => {
    const m = monthRange(req.query.month), fmt = req.query.format === 'xlsx' ? 'xlsx' : 'csv', sh = await buildSheets(db, req.u.business_id, m.month);
    if (fmt === 'csv') {
      const sheet = req.query.sheet || 'sales'; if (!SHEETS[sheet]) throw E(400, 'Elige una hoja: ' + Object.keys(SHEETS).join(', ') + '.');
      const cols = colsFor(sheet, req.query.columns);
      await db.tx((t) => aud(t, req.u, 'accounting.export', 'accounting', null, { month: m.month, sheet, format: 'csv' }));
      res.setHeader('Content-Disposition', `attachment; filename="contador-${sheet}-${m.month}.csv"`);
      return res.type('text/csv; charset=utf-8').send(toCsv(sh[sheet], cols, SHEETS[sheet].cols));
    }
    const per = {}; for (const k of Object.keys(SHEETS)) per[k] = colsFor(k, req.query[`columns_${k}`]);
    await db.tx((t) => aud(t, req.u, 'accounting.export', 'accounting', null, { month: m.month, format: 'xlsx' }));
    res.setHeader('Content-Disposition', `attachment; filename="contador-${m.month}.xlsx"`);
    res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(Buffer.from(await toWorkbook(sh, (k) => per[k])));
  }));
  // Impuestos y claves del SAT por producto
  app.put('/products/:id/tax', guard('products.write'), h(async (req, res) => {
    const b = req.body || {}, kind = b.tax_kind;
    if (kind !== undefined && !(kind in FACTOR)) throw E(400, 'El IVA debe ser 16%, 8%, 0% o exento.', 'validation');
    const key = (v, re, label) => { if (v === undefined) return undefined; if (v === null || v === '') return null; if (!re.test(String(v))) throw E(400, label, 'validation'); return String(v).toUpperCase(); };
    const pk = key(b.sat_product_key, /^\d{8}$/, 'La clave de producto del SAT tiene 8 números.'), uk = key(b.sat_unit_key, /^[A-Za-z0-9]{2,3}$/, 'La clave de unidad del SAT tiene 2 o 3 caracteres (por ejemplo H87).');
    const pid = req.params.id;
    const r = await db.tx(async (t) => {
      const [o] = await t.query('SELECT tax_kind, sat_product_key, sat_unit_key FROM products WHERE id=$1 AND business_id=$2 FOR UPDATE', [pid, req.u.business_id]); if (!o) throw E(404, 'No encontré ese producto.', 'not_found');
      const [n] = await t.query('UPDATE products SET tax_kind=COALESCE($2,tax_kind), sat_product_key=CASE WHEN $3::boolean THEN $4 ELSE sat_product_key END, sat_unit_key=CASE WHEN $5::boolean THEN $6 ELSE sat_unit_key END, updated_at=now() WHERE id=$1 RETURNING tax_kind, sat_product_key, sat_unit_key', [pid, kind ?? null, pk !== undefined, pk ?? null, uk !== undefined, uk ?? null]);
      await aud(t, req.u, 'product.tax', 'product', pid, { before: o, after: n });
      return n;
    });
    res.json(r);
  }));
}
