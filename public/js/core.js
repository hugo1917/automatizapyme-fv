const $=s=>document.querySelector(s);
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const mx=n=>new Intl.NumberFormat('es-MX',{style:'currency',currency:'MXN'}).format(n||0);
const ROLE={owner:'Dueño',cashier:'Cajero',warehouse:'Almacén'};
const MODS=[['team','Equipo','Dar de alta a tu gente y darles puesto'],['suppliers','Proveedores','A quién le compras y cuánto tardan en entregar'],['purchasing','Compras','Qué pedir y cuándo (necesita Proveedores)'],['credit','Fiado','Lo que te deben tus clientes'],['payables','Cuentas por pagar','Lo que debes a tus proveedores (necesita Proveedores)'],['reports','Reportes','Ventas, utilidad y exportar a Excel o PDF'],['whatsapp','Avisos por WhatsApp','Aviso nocturno de faltantes, pagos y corte'],['branches','Sucursales','Varias sedes con inventario propio, traspasos y comparativo'],['online_orders','Pedidos en línea','Catálogo público con enlace propio y pedidos para recoger'],['crm','Clientes (CRM)','Quién te compra, cuánto y con qué frecuencia; segmentos y permisos'],['loyalty','Lealtad y cupones','Puntos o sellos, premios y cupones de descuento (necesita Clientes)'],['campaigns','Campañas','Mensajes por WhatsApp a tus clientes por segmento (necesita Clientes y Avisos por WhatsApp)'],['payments','Cobros con link','Cobra pedidos en línea con un link de pago (necesita Pedidos en línea)'],['invoicing','Facturación','Facturas CFDI simuladas a partir de tus ventas'],['api','API','Llaves para conectar otras herramientas a tus datos']];
const TABS=[['vender','🛒 Vender',['owner','cashier']],['inv','📦 Me queda',['owner','cashier','warehouse']],['pedidos','🛍️ Pedidos',['owner','cashier','warehouse'],'online_orders'],['cobros','💵 Cobros',['owner','cashier'],'payments'],['sucursales','🏬 Sucursales',['owner'],'branches'],['traspasos','🔁 Traspasos',['owner','warehouse'],'branches'],['compras','🧾 Compras',['owner','warehouse'],'purchasing'],['prov','🚚 Proveedores',['owner','warehouse'],'suppliers'],['fiado','💳 Fiado',['owner'],'credit'],['pagar','💸 Por pagar',['owner'],'payables'],['clientes','👥 Clientes',['owner'],'crm'],['lealtad','🎁 Lealtad',['owner'],'loyalty'],['tablero','📈 Tablero',['owner'],'reports'],['pronostico','🔮 Pronóstico',['owner'],'reports'],['precios','🏷️ Precios',['owner'],'reports'],['rep','📊 Reportes',['owner'],'reports'],['equipo','👥 Equipo',['owner'],'team'],['ventas','🧾 Ventas',['owner']],['campanas','📣 Campañas',['owner'],'campaigns'],['factura','🧾 Facturación',['owner'],'invoicing'],['bitacora','📜 Bitácora',['owner']],['ajustes','⚙️ Ajustes',['owner']],['cuenta','🙍 Mi cuenta',['owner','cashier','warehouse']]];
const DEMO={owner:['2291110001','1111'],cashier:['2291110002','2222'],warehouse:['2291110004','4444']};
const HEAD={name:'Producto',units:'Unidades',revenue:'Ventas',cost:'Costo',profit:'Utilidad',stock:'Existencias',stock_value:'Valor en costo',employee:'Empleado',sales:'Ventas (núm.)',total:'Total',period:'Periodo',branch:'Sucursal',avg_ticket:'Ticket promedio',low_stock:'Por agotarse',transfers_out:'Salieron por traspaso',transfers_in:'Entraron por traspaso',share_pct:'Participación %'};
const MONEY=new Set(['revenue','cost','profit','total','stock_value','avg_ticket']);
const bq=()=>S.branches&&S.branches.length?'?branch_id='+S.branch:'';
const bb=()=>S.branches&&S.branches.length?{branch_id:S.branch}:{};
let T=null,S={cseg:'',cq:'',ost:'new',cart:{},orders:[],pay:'cash',cust:'',q:'',rep:'trends',period:'week'};
try{T=sessionStorage.getItem('ap_t')}catch(e){}
function toast(m,k){const t=$('#toast');t.textContent=m;t.className='show '+(k||'');clearTimeout(toast.t);toast.t=setTimeout(()=>t.className='',4200)}
async function api(path,o={}){
  const r=await fetch(path,{method:o.method||'GET',headers:{'content-type':'application/json',...(T&&{authorization:'Bearer '+T})},body:o.body?JSON.stringify(o.body):undefined});
  if(o.raw){if(!r.ok)throw new Error('No se pudo descargar el archivo.');return r.blob()}
  const j=await r.json().catch(()=>({}));
  if(!r.ok){if(r.status===401&&T&&path!=='/auth/login')logout();throw new Error(j.message||'Algo salió mal. Intenta de nuevo.')}
  return j}
const run=fn=>fn().catch(e=>{toast(e.message,'err');const m=document.getElementById('main');if(m&&m.querySelector('.skel'))m.innerHTML='<div class="card al"><b>No se pudo cargar esta pantalla.</b><p class="mu">'+esc(e.message)+'</p><button data-a="retry">Reintentar</button></div>'});
function ask(title,fields,ok='Guardar'){return new Promise(res=>{
  const m=$('#modal');
  m.innerHTML='<div class="box"><h2>'+esc(title)+'</h2>'+fields.map(f=>f.t=='checks'?'<div style="margin-top:12px"><b style="font-size:14px">'+esc(f.l)+'</b>'+f.o.map(o=>'<label class="chk"><input type="checkbox" name="'+f.k+'" value="'+esc(o[0])+'"'+((f.v||[]).includes(o[0])?' checked':'')+'>'+esc(o[1])+'</label>').join('')+'</div>':'<label>'+esc(f.l)+(f.t=='select'?'<select name="'+f.k+'">'+f.o.map(o=>'<option value="'+esc(o[0])+'"'+(o[0]==f.v?' selected':'')+'>'+esc(o[1])+'</option>').join('')+'</select>':'<input name="'+f.k+'" type="'+(f.t||'text')+'" value="'+esc(f.v)+'"'+(f.t=='number'?' step="any" inputmode="decimal"':'')+'>')+'</label>').join('')+'<div class="two"><button class="s" id="mx">Cancelar</button><button id="mo">'+ok+'</button></div></div>';
  m.className='on';
  const close=v=>{m.className='';m.innerHTML='';res(v)};
  $('#mx').onclick=()=>close(null);
  $('#mo').onclick=()=>{const out=Object.fromEntries([...m.querySelectorAll('[name]:not([type=checkbox])')].map(i=>[i.name,i.value]));fields.filter(f=>f.t=='checks').forEach(f=>{out[f.k]=[...m.querySelectorAll('input[name="'+f.k+'"]:checked')].map(i=>i.value)});close(out)};
  const f=m.querySelector('[name]');if(f)f.focus()})}
const tbl=(rows,cols)=>rows.length?'<div class="tw card"><table><tr>'+cols.map(c=>'<th'+(c[2]?' class="num"':'')+'>'+esc(c[1])+'</th>').join('')+'</tr>'+rows.map(r=>'<tr>'+cols.map(c=>'<td'+(c[2]?' class="num"':'')+'>'+(c[2]=='$'?mx(r[c[0]]):esc(r[c[0]]))+'</td>').join('')+'</tr>').join('')+'</table></div>':'<div class="card mu">Todavía no hay datos para mostrar.</div>';

/* ---------- Sesión ---------- */
async function loginScreen(mode){
  let cfg={demo:false};try{cfg=await api('/config')}catch(e){}
  const brand='<div class="brand"><span class="logo">A</span>AutomatizaPyme</div>';
  const demo=cfg.demo?'<small>Accesos de ejemplo (minisúper):</small><div class="demo"><button class="s sm" data-a="demo" data-id="owner">Dueña</button><button class="s sm" data-a="demo" data-id="cashier">Cajero</button><button class="s sm" data-a="demo" data-id="warehouse">Almacén</button></div>':'';
  $('#app').innerHTML=mode=='signup'
   ?'<main class="auth">'+brand+'<h2>Crea tu cuenta</h2><p class="mu">Tardas un minuto. Luego enciendes solo lo que necesites.</p><div class="card"><label>Nombre de tu negocio<input id="sb" autocomplete="organization"></label><label>Tu nombre<input id="so" autocomplete="name"></label><label>Teléfono (10 dígitos)<input id="sp" inputmode="numeric" autocomplete="tel"></label><label>PIN (6 a 8 números)<input id="sk" type="password" inputmode="numeric" autocomplete="new-password"></label><button class="w" style="margin-top:16px" data-a="signup">Crear mi cuenta</button><button class="g w" data-a="goLogin">Ya tengo cuenta</button></div></main>'
   :'<main class="auth">'+brand+'<h2>Bienvenido</h2><p class="mu">Entra con tu teléfono y tu PIN.</p><div class="card"><label>Teléfono o correo<input id="lg" autocomplete="username"></label><label>PIN<input id="pn" type="password" inputmode="numeric" autocomplete="current-password"></label><button class="w" style="margin-top:16px" data-a="login">Entrar</button><button class="g w" data-a="goSignup">Crear mi cuenta</button><button class="g w" data-a="goRecover">Olvidé mi PIN</button>'+demo+'</div></main>'}
function logout(){T=null;try{sessionStorage.removeItem('ap_t')}catch(e){}S.cart={};loginScreen()}
async function boot(){
  const m=await api('/me');S.me=m.user;S.mods=m.modules;S.branches=m.branches||[];if(!S.branches.find(b=>b.id==S.branch))S.branch=S.branches[0]?S.branches[0].id:null;
  const tabs=TABS.filter(t=>t[2].includes(S.me.role)&&(!t[3]||S.mods.includes(t[3])));
  if(!S.tab){const h=location.hash.replace(/^#\//,'');if(h)S.tab=h}
  if(!tabs.find(t=>t[0]==S.tab))S.tab=tabs[0][0];
  if(location.hash!=='#/'+S.tab)history.replaceState(null,'','#/'+S.tab);
  $('#app').innerHTML='<div class="top"><h1>AutomatizaPyme</h1><span>'+(S.branches.length>1?'<select id="brsel" aria-label="Sucursal">'+S.branches.map(b=>'<option value="'+b.id+'"'+(b.id==S.branch?' selected':'')+'>'+esc(b.name)+'</option>').join('')+'</select>':'')+'<em class="who">'+esc(S.me.name)+' · '+ROLE[S.me.role]+'</em><button class="g" data-a="find" aria-label="Buscar una opción" id="topfind">🔍</button><button data-a="logout">Salir</button></span></div><div class="shell">'+navHTML(tabs)+'<main id="main"><div class="skel" aria-busy="true"><i></i><i></i><i></i><span class="mu">Cargando…</span></div></main></div>';
  await VIEWS[S.tab]()}
async function go(tab){clearInterval(S.poll);S.tab=tab;history.pushState(null,'','#/'+tab);await boot()}
