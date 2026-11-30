// Tienda pública. Sin estilos ni manejadores en línea (la página los prohíbe con su política de seguridad).
(() => {
const $ = (s) => document.querySelector(s), slug = location.pathname.split('/')[2] || '';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const mx = (n) => new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(n || 0);
const ST = { new: ['Recibido', 'Esperando que el negocio lo confirme.'], confirmed: ['Confirmado', 'Ya estamos apartando tus productos.'], preparing: ['Preparando tu pedido', 'Pronto estará listo.'], ready: ['¡Listo para recoger!', 'Pasa por él a la sucursal.'], delivered: ['Entregado', '¡Gracias por tu compra!'], cancelled: ['Cancelado', ''] };
const S = { cat: null, branch: null, cart: {}, form: { name: '', phone: '', note: '', co: false, cm: false, coupon: '' }, quote: null, key: null, poll: null, busy: false };
const KEY = 'ap_cart_' + slug;
const saved = () => { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; } };
const keep = () => { try { localStorage.setItem(KEY, JSON.stringify(S.cart)); } catch { /* sin almacenamiento: no pasa nada */ } };
let tt; const toast = (m, k) => { const t = $('#toast'); t.textContent = m; t.className = 'show ' + (k || ''); clearTimeout(tt); tt = setTimeout(() => { t.className = ''; }, 4500); };

async function api(path, body) {
  const r = await fetch('/public/' + encodeURIComponent(slug) + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.message || 'Algo salió mal. Intenta de nuevo.'); e.status = r.status; throw e; }
  return j;
}
const prods = () => (S.cat ? S.cat.products : []);
const lines = () => Object.entries(S.cart).map(([id, q]) => { const p = prods().find((x) => x.id === id); return p ? { p, q } : null; }).filter(Boolean);
const total = () => lines().reduce((a, l) => a + l.p.price * l.q, 0);
const count = () => lines().reduce((a, l) => a + l.q, 0);
function clamp() { for (const id of Object.keys(S.cart)) { const p = prods().find((x) => x.id === id); if (!p || p.max_qty < 1) delete S.cart[id]; else S.cart[id] = Math.min(S.cart[id], p.max_qty); } keep(); }
async function load() { S.cat = await api('/catalog' + (S.branch ? '?branch_id=' + S.branch : '')); S.branch = S.cat.branch_id; clamp(); }

const head = () => { const b = S.cat.business; return '<header class="shop-head"><h1>' + esc(b.name) + '</h1>' + (b.description ? '<p class="mu">' + esc(b.description) + '</p>' : '') + '</header>'; };
function card(p) {
  const q = S.cart[p.id] || 0, out = p.max_qty < 1, open = S.cat.business.accepting;
  return '<div class="pcard"><div class="pimg">' + (p.image_url ? '<img src="' + esc(p.image_url) + '" alt="" loading="lazy" referrerpolicy="no-referrer">' : '<span>' + esc(p.name.slice(0, 1)) + '</span>') + '</div><b class="pname">' + esc(p.name) + '</b><span class="pprice">' + mx(p.price) + '</span>' +
    (out ? '<span class="chip l">Agotado</span>'
      : q ? '<div class="q"><button class="s" data-a="minus" data-id="' + p.id + '" aria-label="Quitar uno">−</button><b>' + q + '</b><button class="s" data-a="plus" data-id="' + p.id + '" aria-label="Agregar uno"' + (q >= p.max_qty ? ' disabled' : '') + '>+</button></div>'
        : '<button class="sm" data-a="plus" data-id="' + p.id + '"' + (open ? '' : ' disabled') + '>Agregar</button>') + '</div>';
}
function shop() {
  const c = S.cat;
  $('#shop').innerHTML = '<main class="shop">' + head() + (c.business.accepting ? '' : '<div class="card al">Por ahora no estamos recibiendo pedidos.</div>')
    + (c.branches.length > 1 ? '<label>¿En qué sucursal recoges?<select id="br">' + c.branches.map((x) => '<option value="' + x.id + '"' + (x.id === S.branch ? ' selected' : '') + '>' + esc(x.name) + '</option>').join('') + '</select></label>' : '')
    + '<div class="pgrid">' + c.products.map(card).join('') + '</div></main>'
    + (count() ? '<div class="cartbar"><button class="w" data-a="checkout">Ver mi pedido · ' + count() + ' · ' + mx(total()) + '</button></div>' : '');
}
function checkout() {
  const b = S.cat.business, f = S.form, br = S.cat.branches.find((x) => x.id === S.branch);
  $('#shop').innerHTML = '<main class="shop">' + head() + '<h2>Tu pedido</h2><div class="card">'
    + lines().map((l) => '<div class="row"><span class="f">' + l.q + ' × ' + esc(l.p.name) + '</span><b>' + mx(l.p.price * l.q) + '</b></div>').join('')
    + (S.quote ? '<div class="row"><span class="f">Cupón ' + esc(S.quote.code) + '</span><b>−' + mx(S.quote.discount) + '</b></div>' : '')
    + '<div class="row total"><span class="f">Total (se paga al recoger)</span><b>' + mx(S.quote ? S.quote.total : total()) + '</b></div></div>'
    + '<div class="card"><p>Recoges en <b>' + esc(br ? br.name : '') + '</b>.' + (b.pickup_note ? ' ' + esc(b.pickup_note) : '') + '</p>'
    + '<label>Tu nombre<input id="f-name" autocomplete="name" value="' + esc(f.name) + '"></label>'
    + '<label>Tu teléfono (10 dígitos)<input id="f-phone" inputmode="numeric" autocomplete="tel" value="' + esc(f.phone) + '"></label>'
    + '<label>Notas para el negocio (opcional)<input id="f-note" value="' + esc(f.note) + '"></label>'
    + (b.coupons ? '<label>¿Tienes un cupón? (opcional)<input id="f-cp" autocomplete="off" value="' + esc(f.coupon) + '"></label><button class="s sm" data-a="coupon">Aplicar cupón</button>' : '')
    + '<input class="hp" id="f-web" tabindex="-1" autocomplete="off" aria-hidden="true">'
    + '<label class="chk"><input type="checkbox" id="f-co"' + (f.co ? ' checked' : '') + '>Quiero recibir avisos de mi pedido por WhatsApp</label>'
    + '<label class="chk"><input type="checkbox" id="f-cm"' + (f.cm ? ' checked' : '') + '>Quiero recibir promociones y cupones</label>'
    + '<p class="mu">Al enviar aceptas el <a href="/privacidad/' + encodeURIComponent(slug) + '" target="_blank" rel="noopener">aviso de privacidad</a>.</p>'
    + '<button class="w" data-a="send">Enviar pedido</button>' + (b.phone ? '<button class="s w" data-a="wa">Pedir por WhatsApp</button>' : '') + '<button class="g w" data-a="back">Seguir comprando</button></div></main>';
}
async function applyCoupon() {
  S.quote = null;
  try {
    S.quote = await api('/coupon', { code: S.form.coupon, phone: S.form.phone, items: lines().map((l) => ({ product_id: l.p.id, qty: l.q })) });
    toast('Cupón aplicado: −' + mx(S.quote.discount), 'ok');
  } catch (e) { toast(e.message, 'err'); }
  checkout();
}
function wa() {
  const d = String(S.cat.business.phone || '').replace(/\D/g, ''), br = S.cat.branches.find((x) => x.id === S.branch);
  const text = 'Hola, quiero hacer un pedido para recoger en ' + (br ? br.name : '') + ':\n' + lines().map((l) => '• ' + l.q + ' × ' + l.p.name).join('\n') + '\nTotal estimado: ' + mx(total()) + (S.form.name ? '\nNombre: ' + S.form.name : '');
  window.open('https://wa.me/' + (d.length === 10 ? '52' + d : d) + '?text=' + encodeURIComponent(text), '_blank', 'noopener');
}
async function send() {
  if (S.busy) return;
  S.busy = true;
  try {
    S.key = S.key || (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(16).slice(2));   // mismo pedido si se reintenta
    const r = await api('/orders', { name: S.form.name, phone: S.form.phone, note: S.form.note, branch_id: S.branch, consent_orders: S.form.co, consent_marketing: S.form.cm, website: $('#f-web') ? $('#f-web').value : '', coupon_code: S.form.coupon, client_key: S.key, items: lines().map((l) => ({ product_id: l.p.id, qty: l.q })) });
    S.cart = {}; keep(); S.key = null;
    history.replaceState(null, '', '?pedido=' + encodeURIComponent(r.token));
    await track(r.token);
  } catch (e) {
    toast(e.message, 'err');
    if (e.status === 409) { await load().catch(() => {}); if (count()) checkout(); else shop(); }
  } finally { S.busy = false; }
}
async function track(tk) {
  clearInterval(S.poll);
  const draw = async () => {
    try {
      const o = await api('/orders/' + encodeURIComponent(tk)), [label, hint] = ST[o.status] || [o.status, ''];
      $('#shop').innerHTML = '<main class="shop"><h2>Tu pedido</h2><div class="card center"><span class="mu">Tu código</span><div class="code">' + esc(o.code) + '</div><div class="statusbig">' + esc(label) + '</div>'
        + '<p class="mu">' + esc(o.status === 'cancelled' && o.cancel_reason ? 'Motivo: ' + o.cancel_reason : hint) + '</p>' + (o.status === 'ready' && o.pickup_note ? '<p>' + esc(o.pickup_note) + '</p>' : '') + '<p>Recoges en <b>' + esc(o.branch) + '</b></p></div>'
        + '<div class="card">' + o.items.map((i) => '<div class="row"><span class="f">' + i.qty + ' × ' + esc(i.name) + '</span><b>' + mx(i.price * i.qty) + '</b></div>').join('') + '<div class="row total"><span class="f">Total</span><b>' + mx(o.total) + '</b></div></div>'
        + '<div class="card steps">' + o.timeline.map((x) => '<div><b>' + esc((ST[x.status] || [x.status])[0]) + '</b> <small>' + new Date(x.created_at).toLocaleString('es-MX') + '</small></div>').join('') + '</div>'
        + (o.phone ? '<a class="btnlink" href="tel:' + esc(o.phone) + '">Llamar al negocio</a>' : '') + '<button class="s w" data-a="again">Hacer otro pedido</button></main>';
      if (o.status === 'delivered' || o.status === 'cancelled') clearInterval(S.poll);
    } catch (e) { $('#shop').innerHTML = '<main class="shop"><div class="card">' + esc(e.message) + '</div></main>'; clearInterval(S.poll); }
  };
  await draw();
  S.poll = setInterval(draw, 15000);
}
async function init() {
  const tk = new URLSearchParams(location.search).get('pedido');
  if (tk) return track(tk);
  S.cart = saved();
  try { await load(); shop(); } catch (e) { $('#shop').innerHTML = '<main class="shop"><div class="card">' + esc(e.message) + '</div></main>'; }
}

document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-a]');
  if (!t) return;
  const a = t.dataset.a, id = t.dataset.id;
  if (a === 'plus') { const p = prods().find((x) => x.id === id); if (p) { S.cart[id] = Math.min((S.cart[id] || 0) + 1, p.max_qty); keep(); shop(); } }
  else if (a === 'minus') { S.cart[id] = (S.cart[id] || 1) - 1; if (S.cart[id] < 1) delete S.cart[id]; keep(); shop(); }
  else if (a === 'checkout') checkout();
  else if (a === 'back') shop();
  else if (a === 'send') send();
  else if (a === 'wa') wa();
  else if (a === 'coupon') applyCoupon();
  else if (a === 'again') { clearInterval(S.poll); history.replaceState(null, '', location.pathname); init(); }
});
document.addEventListener('input', (e) => {
  const m = { 'f-name': 'name', 'f-phone': 'phone', 'f-note': 'note', 'f-cp': 'coupon' };
  if (m[e.target.id]) { S.form[m[e.target.id]] = e.target.value; if (e.target.id === 'f-cp' || e.target.id === 'f-phone') S.quote = null; }
  else if (e.target.id === 'f-co') S.form.co = e.target.checked;
  else if (e.target.id === 'f-cm') S.form.cm = e.target.checked;
});
document.addEventListener('change', async (e) => {
  if (e.target.id !== 'br') return;
  S.branch = e.target.value;
  try { await load(); shop(); } catch (err) { toast(err.message, 'err'); }
});
init();
})();
