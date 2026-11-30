// Minisúper de ejemplo: dueña + 3 empleados, 3 sucursales, 4 proveedores, 16 productos, 4 semanas de ventas.
import { randomUUID } from 'node:crypto';
import { hashPin } from '../src/auth.js';
import { MODULES } from '../src/permissions.js';
import { metaName } from '../src/marketing.js';

export const DEMO_LOGINS = {
  owner: { login: '2291110001', pin: '1111' },      // Lupita (dueña, ve todas las sucursales)
  cashier: { login: '2291110002', pin: '2222' },     // Marco (cajero, Centro)
  cashier2: { login: '2291110003', pin: '3333' },    // Ana (cajera, Norte)
  warehouse: { login: '2291110004', pin: '4444' },   // Rosa (almacén, las tres sucursales)
};
const BRANCHES = ['Centro', 'Norte', 'Boca del Río'];   // Centro es la principal
const SUPPLIERS = [['Bebidas del Golfo', 'Chuy', '2291230001', 1], ['Abarrotes Veracruz', 'Don Beto', '2291230002', 2], ['Lácteos y Pan del Puerto', 'Mary', '2291230003', 1], ['Higiene y Hogar MX', 'Luis', '2291230004', 3]];
// nombre, precio, costo, existencias TOTALES, mínimo, ventas/día aprox., proveedor, piezas por paquete
const PRODUCTS = [
  ['Coca-Cola 600 ml', 18, 13, 10, 6, 6, 0, 24], ['Agua 1 L', 12, 8, 40, 8, 4, 0, 12], ['Jugo del Valle 1 L', 28, 22, 10, 4, 1.5, 0, 12],
  ['Sabritas 45 g', 17, 13, 9, 5, 3, 1, 20], ['Sopa Maruchan', 15, 11, 30, 6, 2, 1, 24], ['Arroz 1 kg', 27, 22, 8, 3, 1, 1, 10],
  ['Frijoles refritos', 24, 18, 7, 3, 1.2, 1, 12], ['Aceite 1 L', 48, 40, 12, 3, 0.8, 1, 12], ['Atún en lata', 22, 17, 25, 4, 1, 1, 24],
  ['Azúcar 1 kg', 30, 25, 3, 3, 1.5, 1, 10], ['Leche Lala 1 L', 29, 24, 6, 6, 5, 2, 12], ['Pan Bimbo blanco', 42, 35, 4, 3, 3, 2, 8],
  ['Huevo 12 piezas', 52, 44, 5, 3, 2.5, 2, 6], ['Papel higiénico 4 rollos', 38, 30, 15, 3, 1, 3, 12], ['Jabón Zote', 19, 14, 10, 2, 0.5, 3, 24],
  ['Cloro 1 L', 20, 14, 12, 2, 0.05, 3, 12],
];

export async function seedMinisuper(db, { days = 28 } = {}) {
  let n = 7; const rnd = () => (n = (n * 16807) % 2147483647) / 2147483647;
  return db.tx(async (t) => {
    const [{ id: B }] = await t.query("INSERT INTO businesses(name) VALUES('Minisúper La Esperanza') RETURNING id");
    await t.query("SELECT set_config('app.business_id', $1, true)", [B]);   // las tablas hijas toman el negocio de aquí
    const branches = [];
    for (let i = 0; i < BRANCHES.length; i++) branches.push((await t.query('INSERT INTO branches(business_id,name,is_main) VALUES($1,$2,$3) RETURNING id', [B, BRANCHES[i], i === 0]))[0].id);
    const people = [['Lupita Ramos', 'owner', 'owner', 'lupita@esperanza.mx'], ['Marco Díaz', 'cashier', 'cashier'], ['Ana Torres', 'cashier', 'cashier2'], ['Rosa Pérez', 'warehouse', 'warehouse']];
    const users = {};
    for (const [name, role, key, email] of people) {
      const d = DEMO_LOGINS[key];
      [{ id: users[key] }] = await t.query('INSERT INTO users(name,role,phone,email,pin_hash,business_id) VALUES($1,$2,$3,$4,$5,$6) RETURNING id', [name, role, d.login, email || null, hashPin(d.pin), B]);
    }
    const access = { cashier: [0], cashier2: [1], warehouse: [0, 1, 2] };
    for (const [key, list] of Object.entries(access)) for (const i of list) await t.query('INSERT INTO user_branches(business_id,user_id,branch_id) VALUES($1,$2,$3)', [B, users[key], branches[i]]);
    for (const m of MODULES) await t.query('INSERT INTO business_modules(business_id,module,enabled) VALUES($1,$2,true)', [B, m]);
    await t.query("INSERT INTO online_settings(business_id,slug,public_name,description,pickup_note,phone) VALUES($1,'esperanza','Minisúper La Esperanza','Tu minisúper de siempre. Pide en línea y recoge en la sucursal que te quede cerca.','Presenta tu código al recoger. Pagas en tienda.','2291110001')", [B]);
    const suppliers = [];
    for (const [name, contact, phone, lead] of SUPPLIERS) suppliers.push((await t.query('INSERT INTO suppliers(business_id,name,contact_name,phone,lead_days) VALUES($1,$2,$3,$4,$5) RETURNING id', [B, name, contact, phone, lead]))[0].id);
    const products = {};
    const sellers = [[users.cashier, users.owner], [users.cashier2], [users.owner]];   // quién vende en cada sucursal
    const pickBranch = () => { const r = rnd(); return r < 0.6 ? 0 : r < 0.85 ? 1 : 2; };
    for (const [name, price, cost, stock, min, rate, si, pack] of PRODUCTS) {
      const [{ id: pid }] = await t.query('INSERT INTO products(business_id,created_by,name,price,cost,stock,min_stock) VALUES($1,$2,$3,$4,$5,0,$6) RETURNING id', [B, users.owner, name, price, cost, min]);
      products[name] = pid;
      await t.query('INSERT INTO product_suppliers(product_id,supplier_id,pack_size,unit_cost,preferred) VALUES($1,$2,$3,$4,true)', [pid, suppliers[si], pack, cost]);
      const s1 = Math.floor(stock * 0.25), s2 = Math.floor(stock * 0.15), split = [stock - s1 - s2, s1, s2];   // Centro / Norte / Boca
      for (let i = 0; i < 3; i++) if (split[i] > 0) {
        await t.query('INSERT INTO branch_inventory(business_id,branch_id,product_id,stock) VALUES($1,$2,$3,$4)', [B, branches[i], pid, split[i]]);
        await t.query("INSERT INTO inventory_movements(business_id,branch_id,product_id,qty_delta,kind) VALUES($1,$2,$3,$4,'initial')", [B, branches[i], pid, split[i]]);
      }
      for (let d = 0; d < days; d++) {
        const units = Math.round(rate * (0.6 + 0.8 * rnd()));
        if (!units) continue;
        const b = pickBranch(), who = sellers[b], sid = randomUUID(), ts = new Date(Date.now() - d * 864e5 - rnd() * 10 * 36e5);
        await t.query('INSERT INTO sales(id,business_id,user_id,total,created_at,branch_id) VALUES($1,$2,$3,$4,$5,$6)', [sid, B, who[(d + units) % who.length], units * price, ts, branches[b]]);
        await t.query('INSERT INTO sale_items(sale_id,product_id,name,qty,price,cost) VALUES($1,$2,$3,$4,$5,$6)', [sid, pid, name, units, price, cost]);
      }
    }
    const customers = {};
    for (const [name, phone, owed, paid] of [['Doña Chela', '2291240001', 340, 100], ['Taller Hernández', '2291240002', 580, 0], ['Pepe el de la esquina', '2291240003', 120, 120]]) {
      const [{ id: cid }] = await t.query('INSERT INTO customers(business_id,name,phone) VALUES($1,$2,$3) RETURNING id', [B, name, phone]);
      customers[name] = cid;
      await t.query("INSERT INTO receivable_entries(business_id,customer_id,kind,amount,created_by) VALUES($1,$2,'charge',$3,$4)", [B, cid, owed, users.cashier]);
      if (paid) await t.query("INSERT INTO receivable_entries(business_id,customer_id,kind,amount,created_by) VALUES($1,$2,'payment',$3,$4)", [B, cid, paid, users.owner]);
    }
    // CRM de ejemplo: un cliente por segmento (con historial real de compras, puntos y permisos).
    await t.query("INSERT INTO loyalty_settings(business_id) VALUES($1)", [B]);   // 1 punto por cada $10; 100 puntos = cupón de $50
    await t.query("INSERT INTO coupons(business_id,code,kind,value,min_purchase,per_customer,valid_to,note) VALUES($1,'BIENVENIDA10','percent',10,100,1,(now() AT TIME ZONE 'America/Mexico_City')::date + 60,'Primera compra')", [B]);
    await t.query("INSERT INTO coupons(business_id,code,kind,value,min_purchase,per_customer,max_uses,valid_to,note) VALUES($1,'VERANO50','amount',50,300,1,100,(now() AT TIME ZONE 'America/Mexico_City')::date + 60,'Compras de $300 o más')", [B]);
    // Campañas de ejemplo: una plantilla ya aprobada y un cupón general para invitar a volver.
    const [{ id: vuelve }] = await t.query("INSERT INTO coupons(business_id,code,kind,value,per_customer,valid_to,note) VALUES($1,'VUELVE10','percent',10,1,(now() AT TIME ZONE 'America/Mexico_City')::date + 90,'Para clientes que dejaron de venir') RETURNING id", [B]);
    const [{ id: tpl }] = await t.query("INSERT INTO whatsapp_templates(business_id,name,meta_name,category,body,variables,status) VALUES($1,'Te extrañamos',$2,'marketing',$3,$4,'approved') RETURNING id",
      [B, metaName(B, 'Te extrañamos'), 'Hola {{1}}, en {{2}} te extrañamos. Usa el cupón {{3}} y llévate {{4}} de descuento en tu próxima compra. Responde BAJA para no recibir más mensajes.', ['customer_name', 'shop_name', 'coupon_code', 'coupon_value']]);
    const crm = {};
    for (const [name, phone, ago, co, cm] of [
      ['Carla Mendoza', '2291250001', [2, 9, 16, 23, 30, 44], true, true],   // frecuente
      ['Luis Ortega', '2291250002', [5], true, false],                       // nuevo
      ['Marta Ríos', '2291250003', [70, 84, 98, 112], false, true],           // en riesgo: compraba cada 14 días y ya van 70 sin venir
      ['Jorge Salas', '2291250004', [150, 170], false, false],                // perdido
      ['Elena Vega', '2291250005', [3, 35, 66], true, false],                 // ocasional
      ['Pablo Núñez', '2291250006', [1, 8, 15, 21], true, true],              // frecuente
      ['Rosa Dávila', '2291250007', [], false, false],                        // sin compras
    ]) {
      const [{ id: cid }] = await t.query("INSERT INTO customers(business_id,name,phone,source,consent_orders,consent_marketing,consent_at) VALUES($1,$2,$3,'manual',$4,$5,now() - interval '40 days') RETURNING id", [B, name, phone, co, cm]);
      crm[name] = cid;
      if (co) await t.query("INSERT INTO consent_log(business_id,customer_id,kind,value,source,created_at) VALUES($1,$2,'orders',true,'web',now() - interval '40 days')", [B, cid]);
      if (cm) await t.query("INSERT INTO consent_log(business_id,customer_id,kind,value,source,created_at) VALUES($1,$2,'marketing',true,'web',now() - interval '40 days')", [B, cid]);
      for (const d of ago) {
        const qty = 5 + (d % 6), total = qty * 12, sid = randomUUID(), ts = new Date(Date.now() - d * 864e5 - 3 * 36e5);
        await t.query('INSERT INTO sales(id,business_id,user_id,total,created_at,branch_id,customer_id) VALUES($1,$2,$3,$4,$5,$6,$7)', [sid, B, users.cashier, total, ts, branches[0], cid]);
        await t.query("INSERT INTO sale_items(sale_id,product_id,name,qty,price,cost) VALUES($1,$2,'Agua 1 L',$3,12,8)", [sid, products['Agua 1 L'], qty]);
        await t.query("INSERT INTO loyalty_ledger(business_id,customer_id,kind,points,sale_id,created_at) VALUES($1,$2,'earn',$3,$4,$5)", [B, cid, Math.floor(total / 10), sid, ts]);
      }
    }
    for (const [si, amount, offset] of [[0, 2880, 2], [1, 5400, 10], [2, 1200, -1]])
      await t.query("INSERT INTO supplier_bills(business_id,supplier_id,amount,due_date) VALUES($1,$2,$3,current_date + $4::int)", [B, suppliers[si], amount, offset]);
    return { business: B, users, suppliers, products, customers, crm, marketing: { template: tpl, coupon: vuelve }, branches: { main: branches[0], norte: branches[1], boca: branches[2] } };
  });
}
