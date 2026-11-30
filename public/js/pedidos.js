/* ---------- Pedidos en línea (F2) ---------- */
const OST=[['new','Nuevos'],['confirmed,preparing','En proceso'],['ready','Listos'],['delivered,cancelled','Historial']];
const OLAB={new:'Nuevo',confirmed:'Confirmado',preparing:'Preparando',ready:'Listo',delivered:'Entregado',cancelled:'Cancelado'};
const ONEXT={new:[['confirmed','Confirmar','ok'],['cancelled','Cancelar','s']],confirmed:[['preparing','Preparando',''],['ready','Listo para recoger','ok'],['cancelled','Cancelar','s']],preparing:[['ready','Listo para recoger','ok'],['cancelled','Cancelar','s']],ready:[['delivered','Ya lo recogió','ok'],['cancelled','Cancelar','s']]};
async function vPedidos(){
  clearInterval(S.poll);
  const L=await api('/orders?status='+S.ost);
  $('#main').innerHTML='<h2>Pedidos en línea</h2><div class="otabs">'+OST.map(o=>'<button class="'+(S.ost==o[0]?'':'s')+' sm" data-a="ost" data-id="'+o[0]+'">'+o[1]+'</button>').join('')+'<button class="g sm" data-a="ordnew">+ Pedido por WhatsApp</button></div>'
   +(L.length?L.map(o=>'<div class="card"><div class="row"><b class="f">'+esc(o.code)+' · '+esc(o.customer_name)+'</b><span class="chip'+(o.status=='cancelled'?' l':'')+'">'+OLAB[o.status]+'</span></div><small>'+(S.branches.length>1?esc(o.branch_name)+' · ':'')+new Date(o.created_at).toLocaleString('es-MX')+' · '+(o.source=='web'?'Tienda':'WhatsApp')+' · <a href="https://wa.me/52'+esc(o.customer_phone)+'" target="_blank" rel="noopener">'+esc(o.customer_phone)+'</a></small><p style="margin:8px 0 0">'+o.items.map(i=>i.qty+' × '+esc(i.product)).join(' · ')+'</p>'+(o.note?'<small>Nota: '+esc(o.note)+'</small><br>':'')+(o.cancel_reason?'<small>Motivo: '+esc(o.cancel_reason)+'</small><br>':'')+'<div class="row" style="margin-top:6px"><b class="f">'+mx(o.total)+'</b></div><div class="obtns">'+(ONEXT[o.status]||[]).map(n=>'<button class="'+n[2]+' sm" data-a="ostatus" data-id="'+o.id+'" data-to="'+n[0]+'">'+n[1]+'</button>').join('')+'</div></div>').join(''):'<div class="card">No hay pedidos aquí.</div>');
  S.poll=setInterval(()=>{if(S.tab=='pedidos'&&!$('#modal').className)run(vPedidos)},20000)}
async function newOrder(){
  const v=await ask('Pedido por WhatsApp',[{k:'n',l:'Nombre del cliente'},{k:'p',l:'Teléfono (10 dígitos)'},{k:'c',l:'¿Apartas el stock ahora?',t:'select',o:[['1','Sí, confirmar ahora'],['0','No, dejarlo como nuevo']]}],'Siguiente');if(!v)return;
  const ps=(await api('/products'+bq())).filter(p=>p.stock>0);
  if(!ps.length)return toast('No hay existencias en esta sucursal.','err');
  const q=await ask('¿Qué pidió?',ps.slice(0,40).map(p=>({k:'q_'+p.id,l:p.name+' (hay '+p.stock+')',t:'number'})),'Crear pedido');if(!q)return;
  const items=ps.map(p=>({product_id:p.id,qty:parseInt(q['q_'+p.id])||0})).filter(i=>i.qty>0);
  if(!items.length)return toast('Escribe cuántas piezas pidió de al menos un producto.','err');
  await api('/orders',{method:'POST',body:{...bb(),customer_name:v.n,customer_phone:v.p,items,source:'whatsapp',confirm:v.c=='1'}});
  toast('Pedido creado','ok');S.ost=v.c=='1'?'confirmed,preparing':'new';vPedidos()}
async function shopCfg(){
  const c=S.shopcfg;
  const v=await ask(c.configured?'Configurar tienda':'Crear mi tienda',[{k:'slug',l:'Enlace (solo letras, números y guiones)',v:c.slug||c.suggested_slug},{k:'public_name',l:'Nombre que ven tus clientes (opcional)',v:c.public_name||''},{k:'description',l:'Descripción corta (opcional)',v:c.description||''},{k:'pickup_note',l:'Aviso para recoger (opcional)',v:c.pickup_note||''},{k:'phone',l:'WhatsApp del negocio (10 dígitos)',v:c.phone||''},{k:'accepting',l:'¿Recibir pedidos?',t:'select',o:[['1','Sí'],['0','En pausa']],v:c.accepting===false?'0':'1'},{k:'auto_confirm',l:'¿Confirmar los pedidos automáticamente?',t:'select',o:[['0','No, yo confirmo cada uno'],['1','Sí, apartar stock al recibirlos']],v:c.auto_confirm?'1':'0'}]);if(!v)return;
  await api('/online/settings',{method:'PUT',body:{...v,accepting:v.accepting=='1',auto_confirm:v.auto_confirm=='1'}});toast('Guardado','ok');vAjustes()}
