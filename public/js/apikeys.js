/* Ajustes → API (Entrega E): crear llaves con alcances, copiarlas una sola vez, revocarlas y ver su uso. */
const SC_LABEL={'products:read':'Ver productos y precios','products:cost':'Ver costos','stock:read':'Ver existencias','orders:read':'Ver pedidos','orders:write':'Crear pedidos','sales:read':'Ver ventas (sin costos)','branches:read':'Ver sucursales','customers:read':'Ver datos de clientes'};
async function apiCard(){
  const d=await api('/api/keys');
  return '<div class="card"><h3>API para conectar otras herramientas</h3><p class="mu">Una llave le da a otro programa (tu tienda web, una hoja de cálculo) acceso solo a lo que tú elijas. <a href="/docs" target="_blank" rel="noopener">Ver la guía</a></p>'
   +d.keys.map(k=>{const dead=k.revoked_at||(k.expires_at&&new Date(k.expires_at)<new Date());
     return '<div class="card" style="margin:8px 0"><div class="row"><div class="f"><b>'+esc(k.name)+'</b> <small>apk_'+esc(k.prefix)+'…</small> '+(k.revoked_at?'<span class="chip l">Revocada</span>':dead?'<span class="chip l">Vencida</span>':'<span class="chip">Activa</span>')+'<br><small>'+k.scopes.map(s=>esc(SC_LABEL[s]||s)).join(' · ')+'</small><br><small>Último uso: '+(k.last_used_at?fdt2(k.last_used_at):'nunca')+' · '+k.requests_30d+' peticiones en 30 días'+(k.errors_30d?' ('+k.errors_30d+' con error)':'')+' · límite '+k.rate_limit+'/min'+(k.expires_at?' · vence '+fdt2(k.expires_at):'')+'</small></div>'
     +(k.revoked_at?'':'<button class="g sm" data-a="keyrev" data-id="'+k.id+'" data-n="'+esc(k.name)+'">Revocar</button>')+'</div></div>'}).join('')
   +'<button class="s w" data-a="keynew">+ Crear llave</button></div>'}
async function keyNew(){
  const sc=Object.keys(SC_LABEL),f=[{k:'name',l:'Nombre (para qué la usarás)'},{k:'scopes',t:'checks',l:'Qué podrá hacer',o:sc.map(s=>[s,SC_LABEL[s]]),v:['products:read']},{k:'rate_limit',l:'Peticiones por minuto',t:'number',v:60},{k:'expires_at',l:'Vence el (opcional)',t:'date'}];
  if(S.branches.length>1)f.push({k:'branch_ids',t:'checks',l:'Solo estas sucursales (déjalo vacío para todas)',o:S.branches.map(b=>[b.id,b.name]),v:[]});
  const v=await ask('Nueva llave de API',f,'Crear llave');if(!v)return;
  const r=await api('/api/keys',{method:'POST',body:{name:v.name,scopes:v.scopes,rate_limit:Number(v.rate_limit)||60,expires_at:v.expires_at?v.expires_at+'T23:59:59':undefined,branch_ids:v.branch_ids}});
  const m=modal('<h2>Tu llave</h2><p class="mu"><b>Cópiala ahora.</b> Por seguridad no se vuelve a mostrar; si la pierdes, crea otra y revoca ésta.</p><div class="card" style="word-break:break-all"><code>'+esc(r.key)+'</code></div><div class="two"><button id="kc">Copiar llave</button><button class="g" id="kx">Ya la guardé</button></div>');
  $('#kc').onclick=()=>copyText(r.key);$('#kx').onclick=()=>{closeModal();vAjustes()}}
Object.assign(ACT,{keynew:()=>keyNew(),async keyrev(t,id){if(!confirm('¿Revocar “'+t.dataset.n+'”? Lo que la use dejará de funcionar de inmediato.'))return;await api('/api/keys/'+id+'/revoke',{method:'POST'});toast('Llave revocada','ok');vAjustes()}});
{const f=VIEWS.ajustes;VIEWS.ajustes=async()=>{await f();if(S.mods.includes('api')&&S.me.role=='owner')$('#main').insertAdjacentHTML('beforeend',await apiCard())}}
