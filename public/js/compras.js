/* ---------- Compras ---------- */
async function vCompras(){
  const d=await api('/replenishment'+bq());
  const rows=d.items.slice().sort((a,b)=>(b.needs-a.needs)||((a.daysLeft??1e9)-(b.daysLeft??1e9)));
  $('#main').innerHTML='<h2>Qué conviene pedir</h2>'+(d.orders.length?d.orders.map(o=>'<div class="card"><div class="row"><h3 class="f">'+esc(o.supplier)+'</h3><b>≈ '+mx(o.estimated_total)+'</b><button class="sm" data-a="mkorder" data-id="'+o.supplier_id+'">Crear pedido</button></div>'+o.items.map(i=>'<div style="margin-top:8px"><b>'+i.qty+' × '+esc(i.name)+'</b><br><small>'+esc(i.why)+'</small></div>').join('')+'</div>').join(''):'<div class="card">Por ahora no hace falta pedir nada. 🎉</div>')
   +(d.without_supplier.length?'<div class="card al">Sin proveedor asignado: '+d.without_supplier.map(esc).join(', ')+'</div>':'')
   +(S.orders.length?'<h2>Pedidos creados</h2>'+S.orders.map(o=>'<div class="card"><div class="row"><h3 class="f">'+esc(o.supplier)+' · '+mx(o.total)+'</h3><span class="chip">'+(o.status=='sent'?'Enviado':'Borrador')+'</span></div><small>'+o.items.map(i=>i.qty+' × '+esc(i.name)).join(' · ')+'</small><div class="row" style="margin-top:8px"><button class="sm" data-a="send" data-id="'+o.id+'">Enviar por WhatsApp</button><button class="s sm" data-a="pdf" data-id="'+o.id+'">PDF</button><button class="s sm" data-a="recv" data-id="'+o.id+'">Ya llegó</button></div></div>').join(''):'')
   +'<h2>Cuántos días te alcanza cada producto</h2>'+tbl(rows.map(r=>({...r,days:r.daysLeft==null?'sin ventas':r.daysLeft+' días',status:r.needs?'Pedir':'Bien',per_day:r.daily})),[['name','Producto'],['stock','Tienes','n'],['per_day','Vendes por día','n'],['days','Te alcanza'],['supplier','Proveedor'],['status','Estado']])}
async function download(blob,name){const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;document.body.appendChild(a);a.click();a.remove()}

/* ---------- Proveedores ---------- */
async function vProv(){
  const L=await api('/suppliers');
  $('#main').innerHTML='<h2>Proveedores</h2><button class="s w" data-a="newsup">+ Agregar proveedor</button>'+(L.length?L.map(s=>'<div class="card"><b>'+esc(s.name)+'</b><br><small>'+esc(s.contact_name||'Sin contacto')+' · '+esc(s.phone||'sin teléfono')+' · entrega en '+s.lead_days+' día(s)</small><div class="obtns"><button class="s sm" data-a="supprods" data-id="'+s.id+'">Productos que surte</button></div></div>').join(''):'<div class="card">Aún no tienes proveedores.</div>')}
async function newSup(){
  const v=await ask('Nuevo proveedor',[{k:'name',l:'Nombre del proveedor'},{k:'contact_name',l:'Contacto'},{k:'phone',l:'WhatsApp (10 dígitos)'},{k:'lead_days',l:'Días que tarda en entregar',t:'number',v:2}]);if(!v)return;
  await api('/suppliers',{method:'POST',body:{name:v.name,contact_name:v.contact_name,phone:v.phone,lead_days:parseInt(v.lead_days)||0}});toast('Guardado','ok');vProv()}
