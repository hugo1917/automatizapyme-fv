// Campañas por WhatsApp. Reglas que no se negocian:
//  · solo se escribe a quien aceptó promociones, y se vuelve a comprobar justo antes de cada envío;
//  · solo con plantillas aprobadas por Meta, que deben incluir cómo darse de baja (BAJA);
//  · de 9:00 a 20:59 (hora de México), con tope diario y sin repetirle a la misma persona en N días;
//  · cada envío es "máximo una vez": ante la duda no se reintenta (no se manda doble);
//  · parte de la audiencia queda como grupo de control para medir qué logró la campaña de verdad.
import { createHash } from 'node:crypto';
import { tenantContext } from './db.js';
import { statsSql, view } from './crm.js';
import { SEGMENTS, round2 } from './loyalty.js';
import { normPhone, clean } from './orders.js';
import { sendTemplate, sendWhatsApp, isConfigured, simulating } from './whatsapp.js';
import { inc } from './obs.js';

const TZ = "'America/Mexico_City'";
export const VARIABLES = ['customer_name', 'shop_name', 'coupon_code', 'coupon_value'];
export const WINDOW = { startHour: 9, endHour: 21 };
export const ATTRIBUTION_DAYS = 7;

// ---------- Piezas puras ----------
export const firstName = (n) => { const w = String(n || '').trim().split(/\s+/)[0] || ''; return w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : 'cliente'; };
export const param = (s) => String(s ?? '').replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim().slice(0, 60);   // WhatsApp no admite saltos de línea en variables
export const renderBody = (body, params) => body.replace(/\{\{(\d+)\}\}/g, (_, i) => params[Number(i) - 1] ?? '');
export const metaName = (biz, name) => 'ap_' + biz.slice(0, 8) + '_' + (String(name).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'plantilla');
export const inHoldout = (customerId, campaignId, pct) => pct > 0 && parseInt(createHash('sha1').update(customerId + ':' + campaignId).digest('hex').slice(0, 8), 16) % 100 < pct;
export const mxHour = (d) => Number(new Intl.DateTimeFormat('en-US', { hour: '2-digit', hour12: false, timeZone: 'America/Mexico_City' }).format(d)) % 24;
const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
// Respuestas que significan "ya no me escriban". Se evita confundir con "quiero cancelar mi pedido" o "el precio es alto".
export function isStop(text) {
  const t = norm(text);
  if (!t || t.length > 40) return false;
  if (['alto', 'cancelar', 'salir', 'ya no', 'no mas', 'cancelar suscripcion', 'dar de baja', 'darme de baja'].includes(t)) return true;
  return /\b(baja|stop|unsubscribe)\b/.test(t) || /\bno (me )?(escrib|mand|envi|molest)\w*/.test(t);
}
export function checkTemplate({ body, variables, category }) {
  const E = (m) => Object.assign(new Error(m), { status: 400, code: 'bad_request' });
  if (!['marketing', 'utility'].includes(category)) throw E('Elige si la plantilla es de promoción o de aviso.');
  if (typeof body !== 'string' || body.trim().length < 10 || body.length > 1024) throw E('El mensaje debe tener entre 10 y 1,024 letras.');
  if (!Array.isArray(variables) || variables.length > 4 || variables.some((v) => !VARIABLES.includes(v))) throw E('Las variables pueden ser: nombre del cliente, nombre del negocio, código del cupón y valor del cupón (hasta 4).');
  const marks = [...body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]));
  if (marks.length !== variables.length || marks.some((n, i) => n !== i + 1)) throw E('Los huecos del mensaje deben ser {{1}}, {{2}}… en orden, uno por cada variable.');
  if (category === 'marketing' && !/\bbaja\b/i.test(norm(body))) throw E('Todo mensaje de promoción debe decir cómo darse de baja, por ejemplo: “Responde BAJA para no recibir más”.');
}

// ---------- Audiencia ----------
export async function buildAudience(t, { biz, segments, freqDays }) {
  const rows = (await t.query(statsSql(), [biz])).map(view);
  const recent = new Set((await t.query("SELECT DISTINCT customer_id FROM campaign_messages WHERE business_id=$1 AND status IN ('queued','sending','sent','delivered','read') AND created_at >= now() - make_interval(days => $2::int)", [biz, freqDays])).map((r) => r.customer_id));
  const excluded = { no_consent: 0, no_phone: 0, recent: 0 }, eligible = [];
  let inSegments = 0;
  for (const r of rows) {
    if (!segments.includes(r.segment)) continue;
    inSegments++;
    const phone = normPhone(r.phone);
    if (!r.consent_marketing) excluded.no_consent++;
    else if (!phone) excluded.no_phone++;
    else if (freqDays > 0 && recent.has(r.id)) excluded.recent++;
    else eligible.push({ id: r.id, name: r.name, phone });
  }
  return { eligible, excluded, in_segments: inSegments };
}
const couponText = (c) => (c.kind === 'percent' ? `${c.value}%` : `$${c.value}`);
const paramsFor = (tpl, c, ctx) => tpl.variables.map((v) => param({ customer_name: firstName(c.name), shop_name: ctx.shop, coupon_code: ctx.coupon?.code, coupon_value: ctx.coupon ? couponText(ctx.coupon) : '' }[v]));

// ---------- Envío por lotes ----------
// Reserva hasta `limit` mensajes. La CTE MATERIALIZED se evalúa UNA sola vez: con el patrón
// "WHERE id IN (SELECT … LIMIT n FOR UPDATE SKIP LOCKED)" PostgreSQL puede repetir la subconsulta por fila y reservar más de n.
export const claimMessages = (db, campaignId, limit) => db.query(
  `WITH picked AS MATERIALIZED (
     SELECT id FROM campaign_messages WHERE campaign_id=$1 AND status='queued' ORDER BY id LIMIT $2 FOR UPDATE SKIP LOCKED)
   UPDATE campaign_messages m SET status='sending', locked_until = now() + interval '10 minutes'
   FROM picked WHERE m.id = picked.id RETURNING m.id, m.customer_id, m.phone, m.params`, [campaignId, limit]);
export async function runCampaigns(db, { send = sendTemplate, now = () => new Date(), batch = 20 } = {}) {
  await db.query("UPDATE campaigns SET status='sending', started_at=COALESCE(started_at, now()) WHERE status='scheduled' AND scheduled_at <= now()");
  await db.query("UPDATE campaign_messages SET status='failed', error='Sin confirmación del envío', locked_until=NULL WHERE status='sending' AND locked_until < now()");   // máximo una vez: no se reintenta lo dudoso
  const camps = await db.query("SELECT c.id, c.business_id FROM campaigns c WHERE c.status='sending' AND (c.resume_at IS NULL OR c.resume_at <= now()) AND EXISTS (SELECT 1 FROM business_modules m WHERE m.business_id=c.business_id AND m.module='campaigns' AND m.enabled)");
  let sent = 0;
  for (const c of camps) sent += await tenantContext.run({ businessId: c.business_id }, () => sendBatch(db, c, { send, now, batch }));
  return sent;
}
async function sendBatch(db, camp, { send, now, batch }) {
  const hour = mxHour(now());
  if (hour < WINDOW.startHour || hour >= WINDOW.endHour) return 0;
  const [c] = await db.query('SELECT c.id, c.business_id, c.status, t.meta_name, t.language, t.status tstatus FROM campaigns c JOIN whatsapp_templates t ON t.id = c.template_id WHERE c.id=$1', [camp.id]);
  if (!c || c.status !== 'sending') return 0;
  const cap = (await db.query('SELECT daily_cap FROM campaign_settings WHERE business_id=$1', [c.business_id]))[0]?.daily_cap ?? 250;
  const [{ n: today }] = await db.query(`SELECT count(*)::int n FROM campaign_messages WHERE business_id=$1 AND sent_at IS NOT NULL AND (sent_at AT TIME ZONE ${TZ})::date = (now() AT TIME ZONE ${TZ})::date`, [c.business_id]);
  const room = Math.min(batch, cap - today);
  if (room <= 0) { await db.query("UPDATE campaigns SET note='Se alcanzó el tope diario de envíos; sigue mañana.' WHERE id=$1", [c.id]); return 0; }
  const msgs = await claimMessages(db, c.id, room);
  const left = new Set(msgs.map((m) => m.id));
  let sent = 0;
  for (const m of msgs) {
    left.delete(m.id);
    const skip = (why) => db.query("UPDATE campaign_messages SET status='skipped', error=$2, locked_until=NULL WHERE id=$1", [m.id, why]);
    const [cu] = await db.query('SELECT consent_marketing, erased_at FROM customers WHERE id=$1', [m.customer_id]);
    if (!cu || cu.erased_at) { await skip('Cliente eliminado'); continue; }
    if (!cu.consent_marketing) { await skip('Retiró su permiso'); continue; }   // el permiso se revisa de nuevo justo antes de enviar
    if (c.tstatus !== 'approved') { await skip('La plantilla ya no está aprobada'); continue; }
    let r;
    try { r = await send({ to: m.phone, name: c.meta_name, language: c.language, params: m.params }); } catch (e) { r = { status: 'failed', error: e.message }; }
    if (r.status === 'sent') {
      await db.query("UPDATE campaign_messages SET status='sent', provider_id=$2, sent_at=now(), locked_until=NULL, error=NULL WHERE id=$1", [m.id, r.providerId || null]);
      sent++; inc('campaign_messages_sent_total');
    } else if (r.status === 'rate_limited' || r.status === 'unconfigured') {
      const [why, mins] = r.status === 'rate_limited' ? ['WhatsApp pidió ir más despacio; se reanuda solo en 15 minutos.', 15] : ['WhatsApp no está conectado en este servidor.', 60];
      await db.query("UPDATE campaign_messages SET status='queued', locked_until=NULL WHERE id = ANY($1::bigint[])", [[m.id, ...left]]);   // lo que no se alcanzó a enviar vuelve a la fila
      await db.query("UPDATE campaigns SET resume_at = now() + make_interval(mins => $2::int), note=$3 WHERE id=$1", [c.id, mins, why]);
      return sent;
    } else {
      await db.query("UPDATE campaign_messages SET status='failed', error=$2, locked_until=NULL WHERE id=$1", [m.id, String(r.error || 'No se pudo enviar').slice(0, 200)]);
    }
  }
  const [{ pending }] = await db.query("SELECT count(*)::int pending FROM campaign_messages WHERE campaign_id=$1 AND status IN ('queued','sending')", [c.id]);
  if (!pending) await db.query("UPDATE campaigns SET status='done', finished_at=now(), note=NULL WHERE id=$1 AND status='sending'", [c.id]);
  return sent;
}

// ---------- Webhook de WhatsApp: entregas, respuestas, bajas y estado de plantillas (todo entre negocios, sin sesión) ----------
export async function processWebhook(db, body, { sendText = sendWhatsApp } = {}) {
  const TEMPLATE = { APPROVED: 'approved', REJECTED: 'rejected', PAUSED: 'paused', DISABLED: 'paused', PENDING: 'pending' };
  for (const entry of body?.entry || []) for (const ch of entry.changes || []) {
    const v = ch.value || {};
    if (ch.field === 'message_template_status_update') {
      const s = TEMPLATE[String(v.event || '').toUpperCase()];
      if (s && v.message_template_name) await db.query("UPDATE whatsapp_templates SET status=$1, reject_reason=CASE WHEN $1='rejected' THEN $3 ELSE NULL END, updated_at=now() WHERE meta_name=$2", [s, v.message_template_name, String(v.reason || '').slice(0, 200) || null]);
    }
    for (const st of v.statuses || []) {
      if (st.status === 'delivered') await db.query("UPDATE campaign_messages SET status='delivered', delivered_at=COALESCE(delivered_at, now()) WHERE provider_id=$1 AND status IN ('sent','delivered')", [st.id]);
      else if (st.status === 'read') await db.query("UPDATE campaign_messages SET status='read', read_at=now(), delivered_at=COALESCE(delivered_at, now()) WHERE provider_id=$1 AND status IN ('sent','delivered','read')", [st.id]);   // nunca se "baja" de leído a entregado
      else if (st.status === 'failed') await db.query("UPDATE campaign_messages SET status='failed', error=$2 WHERE provider_id=$1 AND status IN ('sent','delivered')", [st.id, String(st.errors?.[0]?.title || 'No se pudo entregar').slice(0, 200)]);
    }
    for (const m of v.messages || []) {
      const phone = normPhone(m.from), text = m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? '';
      let targets = m.context?.id ? await db.query('SELECT DISTINCT business_id, customer_id FROM campaign_messages WHERE provider_id=$1', [m.context.id]) : [];
      if (!targets.length && phone) targets = await db.query("SELECT DISTINCT business_id, customer_id FROM campaign_messages WHERE phone=$1 AND sent_at >= now() - interval '30 days' AND status IN ('sent','delivered','read')", [phone]);
      if (!targets.length) continue;   // no es respuesta a una campaña: este módulo no la toca
      await db.query("UPDATE campaign_messages SET replied_at=COALESCE(replied_at, now()) WHERE provider_id=$1 OR (phone=$2 AND sent_at >= now() - interval '30 days' AND status IN ('sent','delivered','read'))", [m.context?.id || null, phone]);
      if (!isStop(text)) continue;
      for (const t of targets) {   // solo los negocios que le escribieron: la baja no toca a los demás
        const rev = await db.query('UPDATE customers SET consent_marketing=false, consent_at=now() WHERE id=$1 AND consent_marketing RETURNING id', [t.customer_id]);
        if (!rev.length) continue;
        await db.query("INSERT INTO consent_log(business_id,customer_id,kind,value,source,note) VALUES($1,$2,'marketing',false,'whatsapp','Respondió pidiendo la baja')", [t.business_id, t.customer_id]);
        await db.query("UPDATE campaign_messages SET status='skipped', error='Retiró su permiso', locked_until=NULL WHERE customer_id=$1 AND status IN ('queued','sending')", [t.customer_id]);
        const [b] = await db.query('SELECT COALESCE(s.public_name, b.name) shop FROM businesses b LEFT JOIN online_settings s ON s.business_id=b.id WHERE b.id=$1', [t.business_id]);
        try { await sendText({ to: phone, body: `Listo, ya no recibirás promociones de ${b?.shop || 'este negocio'}. Gracias.` }); } catch { /* la baja ya quedó registrada */ }
      }
    }
  }
}

// ---------- Rutas (solo el dueño) ----------
export function mountMarketing(app, d) {
  const { db, h, guard, E, id, aud, now = () => new Date(), send = sendTemplate } = d;
  const g = (perm = 'campaigns.manage') => guard(perm, 'campaigns');
  const ready = () => { if (!isConfigured() && !simulating()) throw E(409, 'WhatsApp todavía no está conectado en este servidor. Pide que agreguen las credenciales de WhatsApp Business antes de enviar.', 'conflict'); };
  const shopName = async (t, biz) => (await t.query('SELECT COALESCE(s.public_name, b.name) n FROM businesses b LEFT JOIN online_settings s ON s.business_id=b.id WHERE b.id=$1', [biz]))[0].n;

  // Plantillas
  app.get('/whatsapp/templates', g(), h(async (req, res) => res.json(await db.query('SELECT id,name,meta_name,language,category,body,variables,status,reject_reason FROM whatsapp_templates WHERE business_id=$1 ORDER BY created_at DESC', [req.u.business_id]))));
  app.post('/whatsapp/templates', g(), h(async (req, res) => {
    const b = req.body || {}, name = clean(b.name, 60), variables = b.variables || [];
    if (name.length < 3) throw E(400, 'Ponle un nombre a la plantilla (mínimo 3 letras).');
    checkTemplate({ body: b.body, variables, category: b.category });
    try {
      const r = await db.tx(async (t) => {
        const [x] = await t.query('INSERT INTO whatsapp_templates(business_id,name,meta_name,category,body,variables) VALUES($1,$2,$3,$4,$5,$6) RETURNING id, meta_name', [req.u.business_id, name, metaName(req.u.business_id, name), b.category, b.body.trim(), variables]);
        await aud(t, req.u, 'template.create', 'template', x.id, { name });
        return x;
      });
      res.status(201).json(r);
    } catch (e) { if (e.code === '23505') throw E(409, 'Ya tienes una plantilla con ese nombre.', 'conflict'); throw e; }
  }));
  app.patch('/whatsapp/templates/:id', g(), h(async (req, res) => {   // el estado lo confirma Meta (webhook); aquí el dueño lo marca a mano si hace falta
    const b = req.body || {}, tid = id(req.params.id);
    const [cur] = await db.query('SELECT body, variables, category FROM whatsapp_templates WHERE id=$1 AND business_id=$2', [tid, req.u.business_id]);
    if (!cur) throw E(404, 'No encontré esa plantilla.', 'not_found');
    let status = null;
    if (b.status !== undefined) { if (!['draft', 'pending', 'approved', 'rejected'].includes(b.status)) throw E(400, 'Estado no válido.'); status = b.status; }
    let body = null, variables = null;
    if (b.body !== undefined || b.variables !== undefined) {
      body = b.body ?? cur.body; variables = b.variables ?? cur.variables; checkTemplate({ body, variables, category: cur.category });
      status = 'draft';   // si cambia el texto, Meta tiene que volver a aprobarlo
    }
    const [r] = await db.query('UPDATE whatsapp_templates SET status=COALESCE($1,status), body=COALESCE($2,body), variables=COALESCE($3,variables), updated_at=now() WHERE id=$4 AND business_id=$5 RETURNING id, status', [status, body, variables, tid, req.u.business_id]);
    res.json(r);
  }));
  app.post('/whatsapp/templates/:id/test', g(), h(async (req, res) => {   // prueba al teléfono del propio dueño
    const [tpl] = await db.query('SELECT meta_name, language, variables, status FROM whatsapp_templates WHERE id=$1 AND business_id=$2', [id(req.params.id), req.u.business_id]);
    if (!tpl) throw E(404, 'No encontré esa plantilla.', 'not_found');
    const phone = normPhone(req.u.phone);
    if (!phone) throw E(409, 'Tu usuario no tiene un teléfono de 10 dígitos para recibir la prueba.', 'conflict');
    ready();
    const sample = { customer_name: firstName(req.u.name), shop_name: await shopName(db, req.u.business_id), coupon_code: 'EJEMPLO10', coupon_value: '10%' };
    const r = await send({ to: phone, name: tpl.meta_name, language: tpl.language, params: tpl.variables.map((v) => param(sample[v])) });
    if (r.status !== 'sent') throw E(409, r.status === 'rate_limited' ? 'WhatsApp pidió ir más despacio. Intenta en unos minutos.' : `No se pudo enviar la prueba${r.error ? ': ' + r.error : ''}. Revisa que Meta ya haya aprobado la plantilla.`, 'conflict');
    res.json({ ok: true, to: phone });
  }));

  // Ajustes: tope diario y frecuencia
  const getSettings = async (t, biz) => (await t.query('SELECT daily_cap, frequency_days FROM campaign_settings WHERE business_id=$1', [biz]))[0] || { daily_cap: 250, frequency_days: 7 };
  app.get('/campaigns/settings', g(), h(async (req, res) => res.json(await getSettings(db, req.u.business_id))));
  app.put('/campaigns/settings', g(), h(async (req, res) => {
    const cap = Math.round(Number(req.body?.daily_cap)), fd = Math.round(Number(req.body?.frequency_days));
    if (!(cap >= 1 && cap <= 100000)) throw E(400, 'El tope diario debe ir de 1 a 100,000 mensajes.');
    if (!(fd >= 0 && fd <= 365)) throw E(400, 'Los días entre mensajes deben ir de 0 a 365.');
    await db.query('INSERT INTO campaign_settings(business_id,daily_cap,frequency_days) VALUES($1,$2,$3) ON CONFLICT (business_id) DO UPDATE SET daily_cap=$2, frequency_days=$3, updated_at=now()', [req.u.business_id, cap, fd]);
    res.json({ daily_cap: cap, frequency_days: fd });
  }));

  // Campañas
  const load = async (t, biz, cid) => {
    const [c] = await t.query('SELECT c.*, t.name template_name, t.status template_status, t.variables, t.body, t.category FROM campaigns c JOIN whatsapp_templates t ON t.id=c.template_id WHERE c.id=$1 AND c.business_id=$2', [cid, biz]);
    if (!c) throw E(404, 'No encontré esa campaña.', 'not_found');
    return c;
  };
  const couponFor = async (t, biz, couponId) => {
    if (!couponId) return null;
    const [cp] = await t.query(`SELECT id, code, kind, value::float8 value, customer_id, active, (valid_to IS NOT NULL AND valid_to < (now() AT TIME ZONE ${TZ})::date) expired FROM coupons WHERE id=$1 AND business_id=$2`, [couponId, biz]);
    if (!cp) throw E(404, 'No encontré ese cupón.', 'not_found');
    if (!cp.active || cp.expired) throw E(409, 'Ese cupón está apagado o ya venció.', 'conflict');
    if (cp.customer_id) throw E(409, 'Elige un cupón general: los cupones personales son para una sola persona.', 'conflict');
    return cp;
  };
  const preview = async (t, biz, c) => {
    const aud0 = await buildAudience(t, { biz, segments: c.segments, freqDays: c.frequency_days });
    const coupon = await couponFor(t, biz, c.coupon_id), shop = await shopName(t, biz), cs = await getSettings(t, biz);
    const tpl = { variables: c.variables };
    const holdout = aud0.eligible.filter((x) => inHoldout(x.id, c.id || 'preview', c.holdout_pct)).length;
    return { in_segments: aud0.in_segments, eligible: aud0.eligible.length, excluded: aud0.excluded, holdout, will_send: aud0.eligible.length - holdout, daily_cap: cs.daily_cap, days_needed: Math.ceil((aud0.eligible.length - holdout) / cs.daily_cap) || 0,
      samples: aud0.eligible.slice(0, 3).map((x) => ({ name: x.name, text: renderBody(c.body, paramsFor(tpl, x, { shop, coupon })) })) };
  };
  app.get('/campaigns', g(), h(async (req, res) => res.json(await db.query(
    `SELECT c.id, c.name, c.status, c.segments, c.audience_count, c.scheduled_at, c.started_at, c.finished_at, c.note, t.name template, cp.code coupon,
       (SELECT count(*) FROM campaign_messages m WHERE m.campaign_id=c.id AND m.status IN ('sent','delivered','read'))::int sent,
       (SELECT count(*) FROM campaign_messages m WHERE m.campaign_id=c.id AND m.status IN ('queued','sending'))::int pending,
       (SELECT count(*) FROM campaign_messages m WHERE m.campaign_id=c.id AND m.status='failed')::int failed
     FROM campaigns c JOIN whatsapp_templates t ON t.id=c.template_id LEFT JOIN coupons cp ON cp.id=c.coupon_id WHERE c.business_id=$1 ORDER BY c.created_at DESC LIMIT 100`, [req.u.business_id]))));
  const parse = async (req) => {
    const b = req.body || {}, biz = req.u.business_id, cs = await getSettings(db, biz);
    const segments = [...new Set(Array.isArray(b.segments) ? b.segments : [])];
    if (!segments.length || segments.some((s) => !SEGMENTS[s])) throw E(400, 'Elige a quién le escribes (por ejemplo: clientes en riesgo de perderse).');
    const [tpl] = await db.query('SELECT id, variables, body FROM whatsapp_templates WHERE id=$1 AND business_id=$2', [id(b.template_id), biz]);
    if (!tpl) throw E(404, 'No encontré esa plantilla.', 'not_found');
    const hp = b.holdout_pct === undefined ? 10 : Math.round(Number(b.holdout_pct)), fd = b.frequency_days === undefined ? cs.frequency_days : Math.round(Number(b.frequency_days));
    if (!(hp >= 0 && hp <= 50)) throw E(400, 'El grupo de control debe ir de 0% a 50%.');
    if (!(fd >= 0 && fd <= 365)) throw E(400, 'Los días entre mensajes deben ir de 0 a 365.');
    if (tpl.variables.some((v) => v.startsWith('coupon_')) && !b.coupon_id) throw E(400, 'Esa plantilla menciona un cupón: elige cuál.');
    await couponFor(db, biz, b.coupon_id);
    return { segments, template_id: tpl.id, coupon_id: b.coupon_id || null, holdout_pct: hp, frequency_days: fd, variables: tpl.variables, body: tpl.body };
  };
  app.post('/campaigns/preview', g(), h(async (req, res) => { const p = await parse(req); res.json(await preview(db, req.u.business_id, { ...p, id: null })); }));
  app.post('/campaigns', g(), h(async (req, res) => {
    const name = clean(req.body?.name, 80);
    if (name.length < 3) throw E(400, 'Ponle un nombre a la campaña (mínimo 3 letras).');
    const p = await parse(req);
    const out = await db.tx(async (t) => {
      const [c] = await t.query('INSERT INTO campaigns(business_id,name,template_id,segments,coupon_id,holdout_pct,frequency_days,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id', [req.u.business_id, name, p.template_id, p.segments, p.coupon_id, p.holdout_pct, p.frequency_days, req.u.id]);
      await aud(t, req.u, 'campaign.create', 'campaign', c.id, { name, segments: p.segments });
      return c;
    });
    res.status(201).json(out);
  }));
  app.get('/campaigns/:id/preview', g(), h(async (req, res) => { const c = await load(db, req.u.business_id, id(req.params.id)); res.json(await preview(db, req.u.business_id, c)); }));

  // Lanzar: congela la audiencia, aparta el grupo de control y deja los mensajes en la fila
  app.post('/campaigns/:id/launch', g(), h(async (req, res) => {
    const cid = id(req.params.id), biz = req.u.business_id;
    ready();
    let when = null;
    if (req.body?.schedule_at) { when = new Date(req.body.schedule_at); if (isNaN(when) || when <= now()) throw E(400, 'La fecha de envío debe ser futura.'); }
    const out = await db.tx(async (t) => {
      const [lock] = await t.query('SELECT status FROM campaigns WHERE id=$1 AND business_id=$2 FOR UPDATE', [cid, biz]);
      if (!lock) throw E(404, 'No encontré esa campaña.', 'not_found');
      if (lock.status !== 'draft') throw E(409, 'Esa campaña ya se lanzó o se canceló.', 'conflict');
      const c = await load(t, biz, cid);
      if (c.template_status !== 'approved') throw E(409, 'La plantilla todavía no está aprobada por WhatsApp. Cuando Meta la apruebe, márcala como aprobada.', 'conflict');
      const coupon = await couponFor(t, biz, c.coupon_id), shop = await shopName(t, biz), a = await buildAudience(t, { biz, segments: c.segments, freqDays: c.frequency_days });
      if (!a.eligible.length) throw E(409, 'No hay a quién escribirle: nadie de ese grupo aceptó recibir promociones (o ya le escribiste hace poco).', 'conflict');
      let hold = 0;
      for (const x of a.eligible) {
        const holdout = inHoldout(x.id, cid, c.holdout_pct);
        if (holdout) hold++;
        await t.query('INSERT INTO campaign_messages(business_id,campaign_id,customer_id,phone,params,status) VALUES($1,$2,$3,$4,$5::jsonb,$6)', [biz, cid, x.id, x.phone, JSON.stringify(paramsFor(c, x, { shop, coupon })), holdout ? 'holdout' : 'queued']);
      }
      await t.query("UPDATE campaigns SET status=$2, audience_count=$3, scheduled_at=$4, started_at=$5 WHERE id=$1", [cid, when ? 'scheduled' : 'sending', a.eligible.length, when, when ? null : new Date().toISOString()]);
      await aud(t, req.u, 'campaign.launch', 'campaign', cid, { audience: a.eligible.length, holdout: hold, scheduled: !!when });
      return { audience: a.eligible.length, holdout: hold, will_send: a.eligible.length - hold, status: when ? 'scheduled' : 'sending' };
    });
    res.json(out);
  }));
  app.post('/campaigns/:id/cancel', g(), h(async (req, res) => {
    const cid = id(req.params.id), biz = req.u.business_id;
    const out = await db.tx(async (t) => {
      const [c] = await t.query('SELECT status FROM campaigns WHERE id=$1 AND business_id=$2 FOR UPDATE', [cid, biz]);
      if (!c) throw E(404, 'No encontré esa campaña.', 'not_found');
      if (!['draft', 'scheduled', 'sending'].includes(c.status)) throw E(409, 'Esa campaña ya terminó.', 'conflict');
      const r = await t.query("UPDATE campaign_messages SET status='skipped', error='Campaña cancelada', locked_until=NULL WHERE campaign_id=$1 AND status IN ('queued','sending') RETURNING id", [cid]);
      await t.query("UPDATE campaigns SET status='cancelled', finished_at=now() WHERE id=$1", [cid]);
      await aud(t, req.u, 'campaign.cancel', 'campaign', cid, { skipped: r.length });
      return { cancelled: true, not_sent: r.length };
    });
    res.json(out);
  }));
  app.get('/campaigns/:id', g(), h(async (req, res) => {
    const biz = req.u.business_id, c = await load(db, biz, id(req.params.id));
    const [m] = await db.query(`SELECT count(*) FILTER (WHERE status <> 'holdout')::int total, count(*) FILTER (WHERE status IN ('sent','delivered','read'))::int sent, count(*) FILTER (WHERE status IN ('delivered','read'))::int delivered,
      count(*) FILTER (WHERE status='read')::int read, count(*) FILTER (WHERE status='failed')::int failed, count(*) FILTER (WHERE status='skipped')::int skipped,
      count(*) FILTER (WHERE status IN ('queued','sending'))::int pending, count(*) FILTER (WHERE status='holdout')::int holdout, count(*) FILTER (WHERE replied_at IS NOT NULL)::int replied
      FROM campaign_messages WHERE campaign_id=$1`, [c.id]);
    const stats = { ...m, attribution_days: ATTRIBUTION_DAYS };
    if (c.started_at) {
      const grp = async (cond) => (await db.query(`SELECT count(*)::int n, count(*) FILTER (WHERE r.cnt > 0)::int returned, COALESCE(sum(r.rev),0)::float8 revenue
        FROM campaign_messages m CROSS JOIN LATERAL (SELECT count(*) cnt, COALESCE(sum(s.total),0) rev FROM sales s WHERE s.customer_id=m.customer_id AND s.created_at > $2::timestamptz AND s.created_at <= $2::timestamptz + interval '${ATTRIBUTION_DAYS} days') r
        WHERE m.campaign_id=$1 AND ${cond}`, [c.id, c.started_at]))[0];
      const a = await grp("m.status IN ('sent','delivered','read')"), b = await grp("m.status = 'holdout'");
      const rate = (g) => (g.n ? g.returned / g.n : 0);
      stats.messaged = { ...a, rate: round2(rate(a) * 100) }; stats.control = { ...b, rate: round2(rate(b) * 100) };
      stats.lift_points = round2((rate(a) - rate(b)) * 100);
      stats.reliable = a.n >= 30 && b.n >= 30;   // con muestras chicas, la diferencia puede ser pura casualidad
      stats.window_closed = Date.now() >= new Date(c.started_at).getTime() + ATTRIBUTION_DAYS * 864e5;
      if (c.coupon_id) stats.coupon = (await db.query('SELECT count(*)::int uses, COALESCE(sum(amount),0)::float8 discount FROM coupon_redemptions WHERE coupon_id=$1 AND reverted_at IS NULL AND created_at >= $2', [c.coupon_id, c.started_at]))[0];
      stats.opt_outs = (await db.query("SELECT count(DISTINCT cl.customer_id)::int n FROM consent_log cl WHERE cl.kind='marketing' AND cl.value=false AND cl.created_at >= $2 AND cl.customer_id IN (SELECT customer_id FROM campaign_messages WHERE campaign_id=$1 AND status IN ('sent','delivered','read'))", [c.id, c.started_at]))[0].n;
    }
    const messages = await db.query("SELECT CASE WHEN cu.erased_at IS NULL THEN cu.name ELSE 'Cliente eliminado' END name, m.status, m.error, m.sent_at FROM campaign_messages m JOIN customers cu ON cu.id=m.customer_id WHERE m.campaign_id=$1 ORDER BY m.id LIMIT 30", [c.id]);
    res.json({ id: c.id, name: c.name, status: c.status, segments: c.segments, template: c.template_name, holdout_pct: c.holdout_pct, frequency_days: c.frequency_days, audience_count: c.audience_count, started_at: c.started_at, finished_at: c.finished_at, note: c.note, stats, messages });
  }));
}
