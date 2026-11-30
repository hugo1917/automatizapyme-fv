/* ---------- Equipo ---------- */
async function vEquipo(){
  const L=await api('/users');S.users=L;
  $('#main').innerHTML='<h2>Equipo</h2><button class="s w" data-a="newuser">+ Agregar persona</button>'+L.map(u=>'<div class="card row"><div class="f"><b>'+esc(u.name)+'</b><br><small>'+ROLE[u.role]+' · '+esc(u.phone||'')+(S.branches.length&&u.role!='owner'?' · '+(u.branch_ids||[]).map(i=>esc((S.branches.find(b=>b.id==i)||{}).name||'')).join(', '):'')+'</small></div>'+(u.role=='owner'?'':'<span class="chip'+(u.active?'':' l')+'">'+(u.active?'Activo':'Desactivado')+'</span>'+(S.branches.length>1?'<button class="s sm" data-a="userbranch" data-id="'+u.id+'">Sucursales</button>':'')+'<button class="s sm" data-a="toggleuser" data-id="'+u.id+'">'+(u.active?'Desactivar':'Activar')+'</button><button class="s sm" data-a="resetpin" data-id="'+u.id+'">Restablecer PIN</button>')+'</div>').join('')}
async function newUser(){
  const v=await ask('Nueva persona',[{k:'name',l:'Nombre'},{k:'role',l:'Puesto',t:'select',o:[['cashier','Cajero'],['warehouse','Encargado de almacén']]},{k:'phone',l:'Teléfono (con el que entrará)'},{k:'pin',l:'PIN (4 a 8 números)',t:'password'}].concat(S.branches.length>1?[{k:'branch_ids',l:'¿En qué sucursales trabaja?',t:'checks',o:S.branches.map(b=>[b.id,b.name]),v:[S.branches[0].id]}]:[]));if(!v)return;
  await api('/users',{method:'POST',body:v});toast('Guardado','ok');vEquipo()}

/* ---------- Ajustes ---------- */
async function vAjustes(){
  let shop='';
  if(S.mods.includes('online_orders')){const c=S.shopcfg=await api('/online/settings');
    shop='<h2 style="margin-top:22px">Tienda en línea</h2><div class="card">'+(c.configured?'<p>Tu enlace: <b>'+esc(location.origin+c.path)+'</b></p><div class="obtns"><button class="sm" data-a="copylink">Copiar enlace</button><button class="s sm" data-a="sharelink">Compartir por WhatsApp</button><button class="s sm" data-a="shopcfg">Configurar</button></div><small>'+(c.accepting?'Recibiendo pedidos':'En pausa: no recibe pedidos')+' · '+(c.auto_confirm?'Confirma sola':'Tú confirmas cada pedido')+'</small>':'<p>Aún no la configuras. Elige el enlace que verán tus clientes.</p><button data-a="shopcfg">Crear mi tienda</button>')+'</div>'}
  $('#main').innerHTML='<h2>Módulos</h2><p class="mu">Enciende uno por uno, cuando estés listo. Apagar un módulo no borra tus datos.</p>'+MODS.map(m=>{const on=S.mods.includes(m[0]);return '<div class="card row"><div class="f"><b>'+m[1]+'</b><br><small>'+m[2]+'</small></div><button class="sw '+(on?'ok':'s')+'" data-a="mod" data-id="'+m[0]+'" data-on="'+(on?1:0)+'">'+(on?'Encendido':'Apagado')+'</button></div>'}).join('')+shop}
