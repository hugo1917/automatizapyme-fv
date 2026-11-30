// Facturación electrónica CFDI 4.0 en MODO SIMULADO (F6.3). Todo comprobante sale marcado "SIMULADO · SIN VALIDEZ FISCAL".
// No se timbra de verdad, no se guarda el certificado de sello digital (CSD) y no se promete cumplimiento de plazos fiscales:
// para eso hace falta un PAC contratado y que tu contador revise la configuración. Los adaptadores reales quedan como esqueleto.
import { randomUUID } from 'node:crypto';
import PDFDocument from 'pdfkit';
import { round2 } from './loyalty.js';
import { baseOf, FACTOR, RATE } from './accounting.js';
import { waLink } from './whatsapp.js';

export const SIM = 'SIMULADO · SIN VALIDEZ FISCAL';
const RFC = /^[A-ZÑ&]{3,4}\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])[A-Z0-9]{3}$/;
export const GENERAL = { rfc: 'XAXX010101000', legal_name: 'PUBLICO EN GENERAL', regime: '616', cfdi_use: 'S01' };
const x = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const n2 = (v) => Number(v).toFixed(2), n6 = (v) => Number(v).toFixed(6);

export function buildXml(c, timbre = null) {
  const taxed = c.conceptos.filter((k) => k.tasa !== null);
  const byRate = new Map(); for (const k of taxed) { const r = byRate.get(k.tasa) || { base: 0, importe: 0 }; r.base = round2(r.base + k.base); r.importe = round2(r.importe + k.iva); byRate.set(k.tasa, r); }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!-- ${SIM} -->\n<cfdi:Comprobante xmlns:cfdi="http://www.sat.gob.mx/cfd/4" xmlns:tfd="http://www.sat.gob.mx/TimbreFiscalDigital" Version="4.0" Serie="${x(c.serie)}" Folio="${c.folio}" Fecha="${x(c.fecha)}" FormaPago="${c.formaPago}" MetodoPago="${c.metodoPago}" Moneda="MXN" TipoDeComprobante="I" Exportacion="01" LugarExpedicion="${x(c.emisor.zip)}" SubTotal="${n2(c.subtotal)}" Total="${n2(c.total)}" Sello="SIMULADO" NoCertificado="00000000000000000000" Certificado="SIMULADO">\n`
    + `  <cfdi:Emisor Rfc="${x(c.emisor.rfc)}" Nombre="${x(c.emisor.nombre)}" RegimenFiscal="${x(c.emisor.regimen)}"/>\n`
    + `  <cfdi:Receptor Rfc="${x(c.receptor.rfc)}" Nombre="${x(c.receptor.nombre)}" DomicilioFiscalReceptor="${x(c.receptor.zip)}" RegimenFiscalReceptor="${x(c.receptor.regimen)}" UsoCFDI="${x(c.receptor.uso)}"/>\n  <cfdi:Conceptos>\n`
    + c.conceptos.map((k) => `    <cfdi:Concepto ClaveProdServ="${x(k.claveProdServ)}" Cantidad="${k.cantidad}" ClaveUnidad="${x(k.claveUnidad)}" Descripcion="${x(k.descripcion)}" ValorUnitario="${n6(k.valorUnitario)}" Importe="${n2(k.base)}" ObjetoImp="02">\n      <cfdi:Impuestos><cfdi:Traslados><cfdi:Traslado Base="${n2(k.base)}" Impuesto="002" TipoFactor="${k.tasa === null ? 'Exento' : 'Tasa'}"${k.tasa === null ? '' : ` TasaOCuota="${n6(k.tasa)}" Importe="${n2(k.iva)}"`}/></cfdi:Traslados></cfdi:Impuestos>\n    </cfdi:Concepto>`).join('\n')
    + `\n  </cfdi:Conceptos>\n  <cfdi:Impuestos TotalImpuestosTrasladados="${n2(c.tax)}">\n    <cfdi:Traslados>${[...byRate].map(([t, r]) => `<cfdi:Traslado Base="${n2(r.base)}" Impuesto="002" TipoFactor="Tasa" TasaOCuota="${n6(t)}" Importe="${n2(r.importe)}"/>`).join('')}</cfdi:Traslados>\n  </cfdi:Impuestos>\n`
    + `  <cfdi:Complemento>${timbre ? `<tfd:TimbreFiscalDigital Version="1.1" UUID="${timbre.uuid}" FechaTimbrado="${x(timbre.fecha)}" RfcProvCertif="SIM010101AAA" SelloCFD="SIMULADO" NoCertificadoSAT="00000000000000000000" SelloSAT="SIMULADO"/>` : ''}</cfdi:Complemento>\n`
    + `  <cfdi:Addenda><Simulado aviso="${SIM}"/></cfdi:Addenda>\n</cfdi:Comprobante>\n`;
}

export function buildPdf(inv) {
  return new Promise((resolve) => {
    const c = inv.payload, d = new PDFDocument({ margin: 40 }), b = [];
    d.on('data', (k) => b.push(k)); d.on('end', () => resolve(Buffer.concat(b)));
    d.save().rotate(-35, { origin: [300, 400] }).fontSize(46).fillColor('#d92d20', 0.18).text(SIM, 40, 340, { width: 520, align: 'center' }).restore();
    d.fillColor('#101828').fontSize(16).text(`Factura ${c.serie}${c.folio}`, { continued: false }).fontSize(10).fillColor('#b42318').text(SIM).fillColor('#101828').moveDown(0.5);
    d.fontSize(10).text(`UUID: ${inv.uuid || '(sin timbrar)'}`).text(`Fecha: ${c.fecha}  ·  Lugar de expedición: ${c.emisor.zip}`).moveDown(0.5);
    d.text(`Emisor: ${c.emisor.nombre} (${c.emisor.rfc}) · Régimen ${c.emisor.regimen}`).text(`Receptor: ${c.receptor.nombre} (${c.receptor.rfc}) · CP ${c.receptor.zip} · Régimen ${c.receptor.regimen} · Uso ${c.receptor.uso}`).moveDown();
    for (const k of c.conceptos) d.text(`${k.cantidad} × ${k.descripcion}  [${k.claveProdServ} / ${k.claveUnidad}]  ${k.tasa === null ? 'IVA exento' : 'IVA ' + Math.round(k.tasa * 100) + '%'}  ·  base $${n2(k.base)}  ·  IVA $${n2(k.iva)}`);
    d.moveDown().fontSize(11).text(`Subtotal $${n2(c.subtotal)}   IVA $${n2(c.tax)}   Total $${n2(c.total)}`, { align: 'right' }).moveDown().fontSize(8).fillColor('#667085').text('Documento de prueba generado por AutomatizaPyme en modo simulado. No es un CFDI válido ante el SAT.');
    d.end();
  });
}

// Contrato del PAC: timbrar(comprobante) → {uuid, xml} · cancelar(uuid, motivo, sustituto?)
const needsPac = (name) => async () => { const e = new Error(`${name} necesita un PAC contratado y tu configuración fiscal revisada por tu contador. Mientras tanto usa el modo simulado.`); e.status = 501; e.code = 'provider_unconfigured'; throw e; };
export const PAC = {
  simulado: {
    async timbrar(c) { const uuid = randomUUID().toUpperCase(), fecha = new Date().toISOString().slice(0, 19); return { uuid, xml: buildXml(c, { uuid, fecha }), fecha }; },
    async cancelar(uuid, motivo) { return { ok: true, uuid, motivo, acuse: SIM }; },
  },
  real: { timbrar: needsPac('El timbrado real'), cancelar: needsPac('La cancelación real') },
};
export const activePac = () => PAC[process.env.PAC_PROVIDER === 'real' ? 'real' : 'simulado'];

export function mountInvoicing(app, { db, h, guard, E, id, aud }) {
  const g = (perm = 'invoices.write') => guard(perm, 'invoicing');
  const biz = (req) => req.u.business_id;
  const clean = (v, max = 120) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  const checkReceptor = (r) => {
    const rfc = clean(r.rfc, 13).toUpperCase(), name = clean(r.legal_name ?? r.nombre, 150).toUpperCase(), regime = clean(r.regime, 3), uso = clean(r.cfdi_use, 3).toUpperCase(), zip = clean(r.zip, 5);
    if (!RFC.test(rfc)) throw E(400, 'El RFC del cliente no tiene un formato válido.', 'validation');
    if (name.length < 2) throw E(400, 'Falta la razón social del cliente.', 'validation');
    if (!/^\d{3}$/.test(regime)) throw E(400, 'El régimen fiscal del cliente son 3 números (por ejemplo 612).', 'validation');
    if (!/^[A-Z]\d{2}$/.test(uso)) throw E(400, 'El uso de CFDI tiene una letra y dos números (por ejemplo G03).', 'validation');
    if (!/^\d{5}$/.test(zip)) throw E(400, 'El código postal fiscal son 5 números.', 'validation');
    return { rfc, legal_name: name, regime, cfdi_use: uso, zip };
  };
  const taxProfile = async (t, b) => { const [p] = await t.query('SELECT rfc, legal_name, regime, zip, series, next_folio FROM tax_profiles WHERE business_id=$1', [b]); if (!p) throw E(409, 'Primero captura los datos fiscales de tu negocio (RFC, razón social, régimen y código postal).', 'conflict'); return p; };
  async function receptorFrom(t, b, body) {
    if (body.general === true) return { r: { ...GENERAL, zip: null }, customerId: null, general: true };
    if (body.customer_id) {
      const [c] = await t.query('SELECT c.id, f.rfc, f.legal_name, f.regime, f.cfdi_use, f.zip FROM customers c LEFT JOIN customer_fiscal f ON f.customer_id=c.id WHERE c.id=$1 AND c.business_id=$2 AND c.erased_at IS NULL', [id(body.customer_id), b]);
      if (!c) throw E(404, 'No encontré a ese cliente.', 'not_found');
      if (!c.rfc) throw E(409, 'Ese cliente no tiene datos fiscales. Captúralos primero (con su consentimiento) o factura con datos nuevos.', 'conflict');
      return { r: checkReceptor(c), customerId: c.id };
    }
    if (body.receptor) return { r: checkReceptor(body.receptor), customerId: null };
    throw E(400, 'Indica a quién se factura: un cliente con datos fiscales, datos nuevos o público en general.', 'validation');
  }
  async function compose(t, b, saleId, body) {
    const [s] = await t.query('SELECT id, total::float8 total, returned::float8 returned, voided_at, payment_type, created_at FROM sales WHERE id=$1 AND business_id=$2', [saleId, b]);
    if (!s) throw E(404, 'No encontré esa venta.', 'not_found');
    if (s.voided_at || s.returned > 0) throw E(409, 'Esa venta tiene devoluciones o está cancelada: no se puede facturar.', 'conflict');
    const [live] = await t.query("SELECT id FROM invoices WHERE sale_id=$1 AND status IN ('draft','stamped')", [saleId]); if (live) throw E(409, 'Esa venta ya está facturada.', 'conflict');
    const prof = await taxProfile(t, b), { r, customerId, general } = await receptorFrom(t, b, body || {});
    const items = await t.query(`SELECT i.name, i.qty, round(i.price*i.qty - i.discount,2)::float8 net, i.tax_kind, p.sat_product_key, p.sat_unit_key FROM sale_items i LEFT JOIN products p ON p.id=i.product_id WHERE i.sale_id=$1 ORDER BY i.id`, [saleId]);
    const conceptos = items.map((i) => { const base = baseOf(i.net, i.tax_kind), tasa = i.tax_kind === 'exento' ? null : RATE[i.tax_kind]; return { claveProdServ: i.sat_product_key || '01010101', cantidad: i.qty, claveUnidad: i.sat_unit_key || 'H87', descripcion: i.name, valorUnitario: round2(base / i.qty) === base / i.qty ? base / i.qty : Math.round((base / i.qty) * 1e6) / 1e6, base, iva: round2(i.net - base), tasa, net: i.net }; });
    const subtotal = round2(conceptos.reduce((a, k) => a + k.base, 0)), tax = round2(conceptos.reduce((a, k) => a + k.iva, 0)), total = round2(subtotal + tax);
    if (Math.abs(total - s.total) > 0.005) throw E(409, 'Los importes de la venta no cuadran; revisa la venta antes de facturar.', 'conflict');
    const receptor = { rfc: r.rfc, nombre: r.legal_name, zip: general ? prof.zip : r.zip, regimen: r.regime, uso: r.cfdi_use };
    return { prof, customerId, sale: s, comp: { serie: prof.series, folio: null, fecha: null, formaPago: s.payment_type === 'credit' ? '99' : '01', metodoPago: s.payment_type === 'credit' ? 'PPD' : 'PUE', emisor: { rfc: prof.rfc, nombre: prof.legal_name, regimen: prof.regime, zip: prof.zip }, receptor, conceptos, subtotal, tax, total } };
  }
  const row = (r) => ({ id: r.id, sale_id: r.sale_id, status: r.status, uuid: r.uuid, serie: r.series, folio: r.folio, subtotal: r.subtotal, tax: r.tax, total: r.total, receptor: r.payload?.receptor?.nombre, rfc: r.payload?.receptor?.rfc, simulated: r.provider === 'simulado', notice: r.provider === 'simulado' ? SIM : null, created_at: r.created_at, stamped_at: r.stamped_at, cancelled_at: r.cancelled_at, cancel_reason: r.cancel_reason });
  const SEL = 'id, sale_id, customer_id, status, provider, uuid, series, folio, subtotal::float8 subtotal, tax::float8 tax, total::float8 total, payload, xml, created_at, stamped_at, cancelled_at, cancel_reason';

  // ---- Datos fiscales del negocio ----
  app.get('/tax-profile', g(), h(async (req, res) => res.json((await db.query('SELECT rfc, legal_name, regime, zip, series, next_folio FROM tax_profiles WHERE business_id=$1', [biz(req)]))[0] || null)));
  app.put('/tax-profile', g(), h(async (req, res) => {
    const b = req.body || {}, rfc = clean(b.rfc, 13).toUpperCase(), name = clean(b.legal_name, 150).toUpperCase(), regime = clean(b.regime, 3), zip = clean(b.zip, 5), series = clean(b.series || 'A', 10).toUpperCase().replace(/[^A-Z0-9]/g, '') || 'A';
    if (!RFC.test(rfc)) throw E(400, 'El RFC no tiene un formato válido.', 'validation'); if (name.length < 2) throw E(400, 'Falta la razón social.', 'validation');
    if (!/^\d{3}$/.test(regime)) throw E(400, 'El régimen fiscal son 3 números (por ejemplo 626).', 'validation'); if (!/^\d{5}$/.test(zip)) throw E(400, 'El código postal son 5 números.', 'validation');
    await db.tx(async (t) => {
      await t.query('INSERT INTO tax_profiles(business_id,rfc,legal_name,regime,zip,series) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT (business_id) DO UPDATE SET rfc=$2, legal_name=$3, regime=$4, zip=$5, series=$6, updated_at=now()', [biz(req), rfc, name, regime, zip, series]);
      await aud(t, req.u, 'tax_profile.set', 'tax_profile', null, { rfc });
    });
    res.json({ rfc, legal_name: name, regime, zip, series });
  }));
  // ---- Datos fiscales de un cliente (solo con su consentimiento) ----
  app.get('/customers/:id/fiscal', g(), h(async (req, res) => res.json((await db.query('SELECT f.rfc, f.legal_name, f.regime, f.cfdi_use, f.zip, f.email, f.consent_at FROM customer_fiscal f JOIN customers c ON c.id=f.customer_id WHERE f.customer_id=$1 AND c.business_id=$2', [id(req.params.id), biz(req)]))[0] || null)));
  app.put('/customers/:id/fiscal', g(), h(async (req, res) => {
    if (req.body?.consent !== true) throw E(400, 'Confirma que el cliente te entregó sus datos fiscales y aceptó que los guardes.', 'validation');
    const cid = id(req.params.id), r = checkReceptor(req.body), email = req.body.email ? clean(req.body.email, 120).toLowerCase() : null;
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw E(400, 'El correo no es válido.', 'validation');
    await db.tx(async (t) => {
      if (!(await t.query('SELECT 1 FROM customers WHERE id=$1 AND business_id=$2 AND erased_at IS NULL', [cid, biz(req)])).length) throw E(404, 'No encontré a ese cliente.', 'not_found');
      await t.query('INSERT INTO customer_fiscal(customer_id,business_id,rfc,legal_name,regime,cfdi_use,zip,email) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (customer_id) DO UPDATE SET rfc=$3, legal_name=$4, regime=$5, cfdi_use=$6, zip=$7, email=$8, consent_at=now(), updated_at=now()', [cid, biz(req), r.rfc, r.legal_name, r.regime, r.cfdi_use, r.zip, email]);
      await aud(t, req.u, 'customer.fiscal', 'customer', cid, { rfc: r.rfc });
    });
    res.json({ ...r, email });
  }));
  app.delete('/customers/:id/fiscal', g(), h(async (req, res) => {
    const r = await db.query('DELETE FROM customer_fiscal WHERE customer_id=$1 AND business_id=$2 RETURNING 1', [id(req.params.id), biz(req)]);
    if (!r.length) throw E(404, 'Ese cliente no tiene datos fiscales guardados.', 'not_found'); res.json({ ok: true });
  }));

  // ---- Facturas ----
  app.get('/invoices/eligible-sales', g(), h(async (req, res) => res.json(await db.query(`SELECT s.id, s.created_at, s.total::float8 total, c.name customer FROM sales s LEFT JOIN customers c ON c.id=s.customer_id
    WHERE s.business_id=$1 AND s.voided_at IS NULL AND s.returned=0 AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.sale_id=s.id AND i.status IN ('draft','stamped')) ORDER BY s.created_at DESC LIMIT 60`, [biz(req)]))));
  app.post('/invoices/preview', g(), h(async (req, res) => {
    const out = await db.tx(async (t) => { const { comp, prof } = await compose(t, biz(req), id(req.body?.sale_id), req.body); return { ...comp, serie: prof.series, folio: prof.next_folio, fecha: new Date().toISOString().slice(0, 19), notice: SIM }; });
    res.json(out);
  }));
  app.post('/invoices', g(), h(async (req, res) => {
    const b = biz(req), sid = id(req.body?.sale_id), pac = activePac(), provider = process.env.PAC_PROVIDER === 'real' ? 'real' : 'simulado';
    // 1) reserva folio y deja el borrador (la venta queda bloqueada para que no se facture dos veces)
    const draft = await db.tx(async (t) => {
      await t.query('SELECT id FROM sales WHERE id=$1 AND business_id=$2 FOR UPDATE', [sid, b]);
      const { comp, prof, customerId } = await compose(t, b, sid, req.body);
      const [{ folio }] = await t.query('UPDATE tax_profiles SET next_folio = next_folio + 1 WHERE business_id=$1 RETURNING next_folio - 1 folio', [b]);
      comp.folio = folio; comp.fecha = new Date().toISOString().slice(0, 19);
      const [inv] = await t.query(`INSERT INTO invoices(business_id,sale_id,customer_id,status,provider,series,folio,subtotal,tax,total,payload,created_by) VALUES($1,$2,$3,'draft',$4,$5,$6,$7,$8,$9,$10::jsonb,$11) RETURNING id`,
        [b, sid, customerId, provider, prof.series, folio, comp.subtotal, comp.tax, comp.total, JSON.stringify(comp), req.u.id]);
      return { id: inv.id, comp };
    });
    // 2) timbra fuera de la transacción
    try {
      const r = await pac.timbrar(draft.comp);
      await db.tx(async (t) => {
        await t.query("UPDATE invoices SET status='stamped', uuid=$2, xml=$3, stamped_at=now(), provider_response=$4::jsonb WHERE id=$1", [draft.id, r.uuid, r.xml, JSON.stringify({ uuid: r.uuid, fecha: r.fecha })]);
        await aud(t, req.u, 'invoice.stamp', 'invoice', draft.id, { sale_id: sid, uuid: r.uuid, simulated: provider === 'simulado', total: draft.comp.total });
      });
    } catch (e) {
      await db.query("UPDATE invoices SET status='error', provider_response=$2::jsonb WHERE id=$1", [draft.id, JSON.stringify({ error: e.message })]);
      throw e;
    }
    const [inv] = await db.query(`SELECT ${SEL} FROM invoices WHERE id=$1`, [draft.id]);
    res.status(201).json(row(inv));
  }));
  app.get('/invoices', g(), h(async (req, res) => {
    const st = ['draft', 'stamped', 'cancelled', 'error'].includes(req.query.status) ? req.query.status : null;
    res.json((await db.query(`SELECT ${SEL} FROM invoices WHERE business_id=$1 AND ($2::text IS NULL OR status=$2) ORDER BY created_at DESC LIMIT 200`, [biz(req), st])).map(row));
  }));
  const one = async (req) => { const [i] = await db.query(`SELECT ${SEL} FROM invoices WHERE id=$1 AND business_id=$2`, [id(req.params.id), biz(req)]); if (!i) throw E(404, 'No encontré esa factura.', 'not_found'); return i; };
  app.get('/invoices/:id', g(), h(async (req, res) => {
    const i = await one(req); let wa = null;
    if (i.customer_id) { const [c] = await db.query('SELECT phone FROM customers WHERE id=$1 AND erased_at IS NULL', [i.customer_id]); if (c?.phone && i.status === 'stamped') wa = waLink(c.phone, `Hola, te comparto tu factura ${i.series}${i.folio} (${SIM}). UUID: ${i.uuid}`); }
    res.json({ ...row(i), conceptos: i.payload.conceptos, whatsapp_url: wa });
  }));
  app.get('/invoices/:id/xml', g(), h(async (req, res) => { const i = await one(req); if (!i.xml) throw E(409, 'Esta factura no se ha timbrado.', 'conflict'); res.setHeader('Content-Disposition', `attachment; filename="${i.series}${i.folio}.xml"`); res.type('application/xml').send(i.xml); }));
  app.get('/invoices/:id/pdf', g(), h(async (req, res) => { const i = await one(req); res.setHeader('Content-Disposition', `attachment; filename="${i.series}${i.folio}.pdf"`); res.type('application/pdf').send(await buildPdf(i)); }));
  app.post('/invoices/:id/cancel', g(), h(async (req, res) => {
    const reason = String(req.body?.reason || ''), sub = req.body?.substitute_uuid ? String(req.body.substitute_uuid).toUpperCase() : null;
    if (!['01', '02', '03', '04'].includes(reason)) throw E(400, 'Elige el motivo de cancelación (01, 02, 03 o 04).', 'validation');
    const i = await one(req); if (i.status !== 'stamped') throw E(409, 'Solo se cancela una factura timbrada.', 'conflict');
    if (reason === '01') {
      if (!sub) throw E(400, 'El motivo 01 requiere el UUID de la factura que la sustituye.', 'validation');
      if (!(await db.query("SELECT 1 FROM invoices WHERE business_id=$1 AND uuid=$2 AND status='stamped' AND id<>$3", [biz(req), sub, i.id])).length) throw E(400, 'No encontré una factura timbrada con ese UUID para sustituir.', 'validation');
    }
    const r = await activePac().cancelar(i.uuid, reason, sub);
    await db.tx(async (t) => {
      await t.query("UPDATE invoices SET status='cancelled', cancel_reason=$2, substitute_uuid=$3, cancelled_at=now(), provider_response=$4::jsonb WHERE id=$1 AND status='stamped'", [i.id, reason, sub, JSON.stringify(r)]);
      await aud(t, req.u, 'invoice.cancel', 'invoice', i.id, { uuid: i.uuid, reason, substitute: sub });
    });
    res.json({ ok: true, status: 'cancelled' });
  }));
}
