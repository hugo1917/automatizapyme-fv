/* Operación (Entrega B): Ventas y devoluciones, Bitácora, importar productos, proveedores↔productos,
   historial de compras y "Primeros pasos". Se carga después del panel principal. */
const fdt2=d=>d?new Date(d).toLocaleString('es-MX',{dateStyle:'medium',timeStyle:'short'}):'';
const ymd=d=>d.toISOString().slice(0,10);
const modal=(html)=>{const m=$('#modal');m.innerHTML='<div class="box">'+html+'</div>';m.className='on';return m};
const closeModal=()=>{const m=$('#modal');m.className='';m.innerHTML=''};

/* ---------- Ventas y devoluciones ---------- */
S.vf=S.vf||{from:'',to:''};
async function vVentas(){
  const q=new URLSearchParams();if(S.vf.from)q.set('from',S.vf.from);if(S.vf.to)q.set('to',S.vf.to);if(S.branches.length>1&&S.vf.branch)q.set('branch_id',S.vf.branch);
  const L=await api('/sales?'+q);
  $('#main').innerHTML='<h2>Ventas</h2><div class="card"><div class="two" style="margin-top:0"><label>Desde<input type="date" id="vfrom" value="'+esc(S.vf.from)+'"></label><label>Hasta<input type="date" id="vto" value="'+esc(S.vf.to)+'"></label></div></div>'
   +(L.length?'<div class="tw card"><table><tr><th>Fecha</th><th>Vendió</th><th>Sucursal</th><th class="num">Total</th><th></th></tr>'+L.map(s=>'<tr><td>'+fdt2(s.created_at)+'</td><td>'+esc(s.seller||'')+'</td><td>'+esc(s.branch)+'</td><td class="num">'+mx(s.total)+(s.returned>0?'<br><small>devuelto '+mx(s.returned)+'</small>':'')+'</td><td>'+(s.voided_at?'<span class="chip l">Cancelada</span> ':'')+(s.needs_review&&!s.reviewed_at?'<span class="chip l">Revisar</span> ':'')+(s.payment_type=='credit'?'<span class="chip">Fiado</span> ':'')+'<button class="s sm" data-a="sale" data-id="'+s.id+'">Ver</button></td></tr>').join('')+'</table></div>':'<div class="card">No hay ventas en ese periodo.</div>')}
async function saleModal(id){
  const d=await api('/sales/'+id),ret=d.items.some(i=>i.qty>i.returned_qty)&&!d.order_id;
  const m=modal('<h2>Venta del '+fdt2(d.created_at)+'</h2><p class="mu">'+esc(d.seller||'')+' · '+esc(d.branch)+(d.customer?' · '+esc(d.customer):'')+(d.payment_type=='credit'?' · a fiado':'')+'</p>'
   +d.items.map(i=>'<div class="card row" style="margin-bottom:8px"><div class="f"><b>'+esc(i.name)+'</b><br><small>'+i.qty+' × '+mx(i.price)+(i.returned_qty?' · devueltas '+i.returned_qty:'')+'</small></div>'+(ret&&i.qty>i.returned_qty?'<label style="margin:0;width:90px">Devolver<input type="number" min="0" max="'+(i.qty-i.returned_qty)+'" value="0" data-ri="'+i.id+'"></label>':'')+'</div>').join('')
   +'<p><b>Total '+mx(d.total)+'</b>'+(d.discount?' <small>(incluye descuento de '+mx(d.discount)+')</small>':'')+(d.returned?'<br><small>Ya devuelto: '+mx(d.returned)+'</small>':'')+'</p>'
   +(d.returns.length?'<small>Devoluciones: '+d.returns.map(r=>fdt2(r.created_at)+' · '+mx(r.amount)+' · '+esc(r.reason)).join(' | ')+'</small>':'')
   +(d.order_id?'<div class="card al">Esta venta salió de un pedido en línea: se cancela desde Pedidos.</div>':'')
   +(ret?'<label>Motivo<input id="rr" placeholder="Ej. llegó dañado, se equivocó"></label><div class="two"><button class="s" id="rall">Devolver todo</button><button id="rsel">Devolver lo marcado</button></div>':'')
   +'<button class="g w" id="rx" style="margin-top:10px">Cerrar</button>');
  $('#rx').onclick=closeModal;
  const go=async body=>{try{
    const r=await api('/sales/'+id+'/return',{method:'POST',body:{...body,reason:$('#rr').value}});
    closeModal();toast('Devolución hecha: regresa '+mx(r.refund_total)+(r.credit_applied?' (se descontó '+mx(r.credit_applied)+' de su fiado)':'')+'. El inventario ya se actualizó.','ok');await vVentas()}catch(e){toast(e.message,'err')}};
  if(ret){$('#rall').onclick=()=>go({all:true});
    $('#rsel').onclick=()=>{const items=[...document.querySelectorAll('[data-ri]')].map(x=>({sale_item_id:x.dataset.ri,qty:Number(x.value)})).filter(x=>x.qty>0);if(!items.length)return toast('Marca cuántas piezas devuelves.','err');go({items})}}}

/* ---------- Bitácora ---------- */
S.af=S.af||{user:'',action:'',from:'',to:''};
const AL={'sale.create':'Venta','sale.return':'Devolución','product.create':'Producto nuevo','product.update':'Cambio de producto','product.import':'Importación de productos','stock.adjust':'Ajuste de inventario','receivable.payment':'Abono de cliente','po.create':'Pedido de compra','user.create':'Persona nueva','user.pin_reset':'PIN restablecido','user.pin_change':'Cambio de PIN','campaign.launch':'Campaña lanzada','campaign.cancel':'Campaña cancelada'};
const detailText=r=>{const d=r.detail||{};
  if(r.action=='product.update'&&d.before&&d.after){const c=[];for(const k of ['price','cost','name','min_stock']){if(d.before[k]!==d.after[k]&&d.after[k]!==undefined)c.push((({price:'precio',cost:'costo',name:'nombre',min_stock:'mínimo'})[k])+': '+(k=='price'||k=='cost'?mx(d.before[k])+' → '+mx(d.after[k]):d.before[k]+' → '+d.after[k]))}if(d.before.active!==d.after.active&&d.after.active!==undefined)c.push(d.after.active?'reactivado':'desactivado');return c.join(' · ')||'sin cambios visibles'}
  if(r.action=='stock.adjust')return 'de '+d.before+' a '+d.after+' ('+(d.delta>0?'+':'')+d.delta+') · '+esc(d.reason||'');
  if(r.action=='sale.create')return mx(d.total)+(d.discount?' (desc. '+mx(d.discount)+')':'')+' · '+(d.payment=='credit'?'fiado':'contado');
  if(r.action=='sale.return')return mx(d.amount)+' · '+esc(d.reason||'')+(d.full?' · venta cancelada':'');
  if(r.action=='product.import')return d.create+' nuevos, '+d.update+' actualizados, '+d.skip+' omitidos';
  return Object.keys(d).length?esc(JSON.stringify(d)).slice(0,120):''};
async function vBitacora(){
  const f=S.af,q=new URLSearchParams();for(const k of ['from','to','action'])if(f[k])q.set(k,f[k]);if(f.user)q.set('user_id',f.user);
  const [d,us]=await Promise.all([api('/audit?'+q),S.mods.includes('team')?api('/users'):Promise.resolve([])]);
  $('#main').innerHTML='<h2>Bitácora</h2><div class="card"><div class="two" style="margin-top:0"><label>Desde<input type="date" id="afrom" value="'+esc(f.from)+'"></label><label>Hasta<input type="date" id="ato" value="'+esc(f.to)+'"></label></div><label>Acción<select id="aact"><option value="">Todas</option>'+d.actions.map(a=>'<option value="'+esc(a)+'"'+(a==f.action?' selected':'')+'>'+esc(AL[a]||a)+'</option>').join('')+'</select></label>'+(us.length?'<label>Persona<select id="ause"><option value="">Todas</option>'+us.map(u=>'<option value="'+u.id+'"'+(u.id==f.user?' selected':'')+'>'+esc(u.name)+'</option>').join('')+'</select></label>':'')+'<button class="s w" style="margin-top:12px" data-a="auditx">Descargar a Excel</button></div>'
   +(d.rows.length?'<div class="tw card"><table><tr><th>Fecha</th><th>Quién</th><th>Qué</th><th>Sobre</th><th>Detalle</th></tr>'+d.rows.map(r=>'<tr><td>'+fdt2(r.created_at)+'</td><td>'+esc(r.user_name||'')+'</td><td>'+esc(AL[r.action]||r.action)+'</td><td>'+esc(r.entity_name||'')+'</td><td style="white-space:normal;min-width:220px">'+detailText(r)+'</td></tr>').join('')+'</table></div>':'<div class="card">No hay movimientos con esos filtros.</div>')}

/* ---------- Importar productos ---------- */
function importModal(){
  S.imp={};
  modal('<h2>Importar productos</h2><p class="mu">Sube un archivo .xlsx o .csv con columnas <b>Nombre</b> y <b>Precio</b> (y opcionales: Costo, Existencias, Mínimo).</p><button class="s w" data-a="imptpl">Descargar plantilla</button><label>Archivo<input type="file" id="impf" accept=".xlsx,.csv,text/csv"></label><label>Si el producto ya existe<select id="impm"><option value="skip">Dejarlo como está</option><option value="update">Actualizar precio, costo y mínimo</option></select></label><div id="impr"></div><div class="two"><button class="s" id="impx">Cerrar</button><button id="impgo" disabled>Importar</button></div>');
  $('#impx').onclick=closeModal;
  const prev=async()=>{if(!S.imp.body)return;try{
    const r=await api('/products/import',{method:'POST',body:{...S.imp.body,mode:$('#impm').value}});S.imp.r=r;const s=r.summary;
    $('#impr').innerHTML='<div class="card" style="margin-top:12px"><b>Vista previa:</b> '+s.create+' nuevos · '+s.update+' a actualizar · '+s.skip+' ya existen'+(s.error?' · <span style="color:var(--wa)">'+s.error+' con errores</span>':'')+(r.rows.filter(x=>x.errors.length).slice(0,8).map(x=>'<br><small>Fila '+x.line+': '+esc(x.errors.join(' '))+'</small>').join(''))+'</div>';
    $('#impgo').disabled=!(s.create||s.update);$('#impgo').textContent=s.error?'Importar solo las correctas':'Importar'}catch(e){$('#impr').innerHTML='<div class="card al">'+esc(e.message)+'</div>';$('#impgo').disabled=true}};
  $('#impf').onchange=async e=>{const f=e.target.files[0];if(!f)return;
    if(/\.xlsx$/i.test(f.name)){const buf=new Uint8Array(await f.arrayBuffer());let s='';for(let i=0;i<buf.length;i+=8192)s+=String.fromCharCode.apply(null,buf.subarray(i,i+8192));S.imp.body={xlsx_base64:btoa(s)}}
    else S.imp.body={csv:await f.text()};
    await prev()};
  $('#impm').onchange=prev;
  $('#impgo').onclick=async()=>{try{const r=await api('/products/import',{method:'POST',body:{...S.imp.body,mode:$('#impm').value,dry_run:false,ignore_errors:true,...bb()}});closeModal();toast('Listo: '+r.summary.create+' nuevos, '+r.summary.update+' actualizados.','ok');await vInv()}catch(e){toast(e.message,'err')}}}

/* ---------- Proveedor ↔ productos ---------- */
async function supProdsModal(id){
  const L=await api('/suppliers/'+id+'/products'),sup=(await api('/suppliers')).find(x=>x.id==id);
  modal('<h2>Lo que surte '+esc(sup.name)+'</h2><p class="mu">Marca los productos y pon el costo por pieza y de a cuántas piezas viene el paquete. Así la reposición sabe a quién pedirle.</p><div id="spl">'+L.map(p=>'<div class="card" style="margin-bottom:8px"><label class="chk" style="margin:0"><input type="checkbox" data-sp="'+p.product_id+'"'+(p.linked?' checked':'')+'><b>'+esc(p.name)+'</b></label><div class="two" style="margin-top:8px"><label style="margin:0">Costo<input type="number" step="any" data-spc="'+p.product_id+'" value="'+(p.unit_cost??'')+'"></label><label style="margin:0">Paquete de<input type="number" min="1" data-spk="'+p.product_id+'" value="'+p.pack_size+'"></label></div></div>').join('')+'</div><div class="two"><button class="s" id="spx">Cerrar</button><button id="spo">Guardar</button></div>');
  $('#spx').onclick=closeModal;
  $('#spo').onclick=async()=>{try{
    const items=[],drop=[];
    for(const p of L){const on=document.querySelector('[data-sp="'+p.product_id+'"]').checked;
      if(on)items.push({product_id:p.product_id,unit_cost:Number(document.querySelector('[data-spc="'+p.product_id+'"]').value)||0,pack_size:parseInt(document.querySelector('[data-spk="'+p.product_id+'"]').value)||1,preferred:true});
      else if(p.linked)drop.push(p.product_id)}
    if(items.length)await api('/suppliers/'+id+'/products',{method:'PUT',body:{items}});
    for(const d of drop)await api('/suppliers/'+id+'/products/'+d,{method:'DELETE'});
    closeModal();toast('Guardado','ok')}catch(e){toast(e.message,'err')}}}

/* ---------- Historial de compras (se agrega debajo de "Qué conviene pedir") ---------- */
const _vCompras=vCompras;
vCompras=VIEWS.compras=async()=>{await _vCompras();
  const L=await api('/purchase-orders');
  $('#main').insertAdjacentHTML('beforeend','<h2 style="margin-top:22px">Historial de pedidos</h2>'+(L.length?L.map(o=>'<div class="card"><div class="row"><h3 class="f">'+esc(o.supplier)+' · '+mx(o.total)+'</h3><span class="chip'+(o.status=='received'?'':' l')+'">'+({draft:'Borrador',sent:'Enviado',received:'Recibido'})[o.status]+'</span></div><small>'+fdt2(o.created_at)+(o.branch?' · '+esc(o.branch):'')+' · '+esc(o.created_by_name||'')+'</small><br><small>'+(o.lines||[]).map(l=>l.qty+' × '+esc(l.name)).join(' · ')+'</small></div>').join(''):'<div class="card">Todavía no has hecho pedidos.</div>'))};

/* ---------- Primeros pasos ---------- */
async function onboardCard(){
  if(S.me.role!='owner')return'';
  try{const o=await api('/onboarding');if(o.done||S.hideOnb)return'';
    return '<div class="card" style="border-color:var(--pr)"><div class="row"><h3 class="f">Primeros pasos</h3><button class="g sm" data-a="onbhide">Ocultar</button></div>'+o.steps.map(s=>'<div class="row" style="margin:6px 0"><span class="chip'+(s.done?'':' l')+'">'+(s.done?'✓':'•')+'</span><div class="f"><b>'+esc(s.title)+'</b>'+(s.optional?' <small>(opcional)</small>':'')+'<br><small>'+esc(s.hint)+'</small></div>'+(s.done?'':'<button class="s sm" data-a="tab" data-id="'+s.tab+'">Ir</button>')+'</div>').join('')+'</div>'}catch(e){return''}}
for(const k of ['ajustes','vender']){const f=VIEWS[k];VIEWS[k]=async()=>{await f();const h=await onboardCard();if(h)$('#main').insertAdjacentHTML('afterbegin',h)}}

Object.assign(ACT,{
  async sale(t,id){await saleModal(id)},
  async import(){importModal()},
  async imptpl(){const r=await fetch('/products/import/template',{headers:{authorization:'Bearer '+T}});await download(await r.blob(),'plantilla-productos.csv')},
  async supprods(t,id){await supProdsModal(id)},
  async auditx(){const q=new URLSearchParams();for(const k of ['from','to','action'])if(S.af[k])q.set(k,S.af[k]);if(S.af.user)q.set('user_id',S.af.user);await download(await api('/audit/export?'+q,{raw:true}),'bitacora.xlsx')},
  async onbhide(){S.hideOnb=1;await VIEWS[S.tab]()}});
document.addEventListener('change',e=>{const i=e.target.id;if(!i)return;
  if(i=='vfrom'||i=='vto'){S.vf[i=='vfrom'?'from':'to']=e.target.value;run(vVentas)}
  else if(['afrom','ato','aact','ause'].includes(i)){S.af[{afrom:'from',ato:'to',aact:'action',ause:'user'}[i]]=e.target.value;run(vBitacora)}});
VIEWS.ventas=vVentas;VIEWS.bitacora=vBitacora;
