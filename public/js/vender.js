/* ---------- Vender ---------- */
async function vVender(){
  S.products=(await api('/products'+bq())).filter(p=>p.active!==false);
  S.customers=S.mods.includes('credit')?await api('/customers'):[];
  drawVender()}
function drawVender(){
  const low=S.products.filter(p=>p.stock<=p.min_stock);
  $('#main').innerHTML=(low.length?'<div class="card al">⚠️ Se te acaba: '+low.map(p=>esc(p.name)+' ('+p.stock+')').join(', ')+'</div>':'')+'<input id="q" type="search" placeholder="Buscar producto" aria-label="Buscar producto" value="'+esc(S.q)+'"><div id="grid"></div><div id="cart"></div>';
  grid();cartUI()}
function grid(){
  if(!S.products.length){$('#grid').innerHTML='<div class="card" style="grid-column:1/-1"><b>Todavía no tienes productos.</b><p class="mu">Agrégalos en “Me queda” para empezar a vender.</p><button data-a="tab" data-id="inv">Agregar mis productos</button></div>';return}
  const n=S.q.trim().toLowerCase(),L=S.products.filter(p=>p.name.toLowerCase().includes(n));
  $('#grid').innerHTML=L.length?L.map(p=>'<button class="tile'+(p.stock<=p.min_stock?' l':'')+'" data-a="add" data-id="'+p.id+'"><b>'+esc(p.name)+'</b><span class="p">'+mx(p.price)+'</span><small>Me quedan '+p.stock+'</small>'+(S.cart[p.id]?'<span class="n">'+S.cart[p.id]+'</span>':'')+'</button>').join(''):'<div class="card" style="grid-column:1/-1">No encontré “'+esc(S.q)+'”. Revisa cómo lo escribiste.</div>'}
function cartUI(){
  const ids=Object.keys(S.cart);let tot=0;
  if(!ids.length){$('#cart').innerHTML='';return}
  const lines=ids.map(id=>{const p=S.products.find(x=>x.id==id);tot+=p.price*S.cart[id];return '<div class="row" style="margin-bottom:6px"><div class="f">'+esc(p.name)+'<br><small>'+mx(p.price*S.cart[id])+'</small></div><div class="q"><button class="s" data-a="minus" data-id="'+id+'" aria-label="Quitar uno">−</button><b>'+S.cart[id]+'</b><button class="s" data-a="add" data-id="'+id+'" aria-label="Agregar uno">+</button></div></div>'}).join('');
  const credit=S.customers.length||S.mods.includes('credit');
  $('#cart').innerHTML='<div class="card" style="border-color:var(--ok)">'+lines+(credit?'<label>Forma de pago<select id="pay"><option value="cash"'+(S.pay=='cash'?' selected':'')+'>De contado</option><option value="credit"'+(S.pay=='credit'?' selected':'')+'>A fiado</option></select></label>'+(S.pay=='credit'?'<label>Cliente<select id="cust"><option value="">Elige un cliente</option>'+S.customers.map(c=>'<option value="'+c.id+'"'+(S.cust==c.id?' selected':'')+'>'+esc(c.name)+' (debe '+mx(c.balance)+')</option>').join('')+'</select></label>':''):'')+crmBox()+'<button class="ok w" style="margin-top:12px;min-height:56px;font-size:18px" data-a="sell">Vendí · '+mx(tot)+'</button></div>'}
async function sell(){
  const body={...bb(),items:Object.entries(S.cart).map(([product_id,qty])=>({product_id,qty}))};
  if(S.pay=='credit'){body.payment='credit';body.customer_id=S.cust}
  if(S.cphone)body.customer_phone=S.cphone;if(S.ccode)body.coupon_code=S.ccode;
  const r=await sendSale(body);
  S.cart={};S.pay='cash';S.cust='';S.cphone='';S.ccode='';S.cinfo=null;
  toast((r.offline?'Sin internet: venta guardada en este equipo. ':'')+'¡Vendiste '+mx(r.total)+'!'+(r.discount?' Descuento: '+mx(r.discount)+'.':'')+(r.points_earned?' El cliente ganó '+r.points_earned+' punto(s).':'')+(r.low.length?' Se te acaba: '+r.low.map(p=>p.name+' (quedan '+p.stock+')').join(', '):''),r.low.length?'err':'ok');
  vVender()}
