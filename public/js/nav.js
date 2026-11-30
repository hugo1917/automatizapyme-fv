/* Navegación (v3.7): menú lateral por grupos en escritorio, barra inferior + "Más" en celular y buscador de opciones (Ctrl+K). */
const GROUPS=[['mostrador','🛒','Mostrador',['vender','pedidos','cobros','ventas','fiado']],['inventario','📦','Inventario',['inv','traspasos','sucursales']],['compras','🚚','Compras y proveedores',['compras','prov','pagar']],['clientes','👥','Clientes y marketing',['clientes','lealtad','campanas']],['analisis','📈','Análisis',['tablero','pronostico','precios','rep']],['negocio','⚙️','Mi negocio',['factura','equipo','bitacora','ajustes','cuenta']]];
const SPLIT=l=>{const i=l.indexOf(' ');return[l.slice(0,i),l.slice(i+1)]};
const grpOf=id=>(GROUPS.find(g=>g[3].includes(id))||[])[0];
const navOpen=()=>{try{return JSON.parse(localStorage.getItem('ap_nav')||'{}')}catch(e){return{}}};
function navGroups(tabs){return GROUPS.map(g=>({k:g[0],ic:g[1],n:g[2],items:g[3].map(id=>tabs.find(t=>t[0]==id)).filter(Boolean)})).filter(g=>g.items.length)}
function navHTML(tabs){
  const gs=navGroups(tabs),open=navOpen(),act=grpOf(S.tab);
  const side='<nav class="side" aria-label="Menú principal"><button class="find" data-a="find" aria-label="Buscar una opción"><span>🔍 Buscar opción</span><kbd>Ctrl K</kbd></button>'
   +gs.map(g=>{const o=open[g.k]!==undefined?open[g.k]:g.k==act||gs.length<=2;
     return'<div class="grp'+(o?' open':'')+(g.k==act?' cur':'')+'" data-g="'+g.k+'"><button class="gh" data-a="grp" data-id="'+g.k+'" aria-expanded="'+o+'"><span class="gi">'+g.ic+'</span><span class="gn">'+g.n+'</span><span class="gc">'+g.items.length+'</span><span class="gv" aria-hidden="true">›</span></button>'
     +'<div class="gb"><div>'+g.items.map(t=>{const[e,l]=SPLIT(t[1]);return'<button data-a="tab" data-id="'+t[0]+'" class="'+(t[0]==S.tab?'on':'')+'"'+(t[0]==S.tab?' aria-current="page"':'')+'><span class="ie">'+e+'</span>'+l+'</button>'}).join('')+'</div></div></div>'}).join('')+'</nav>';
  const PRI=['vender','inv','pedidos','tablero','ventas','compras','clientes','cobros','cuenta'];
  let bar=tabs.length<=5?tabs:PRI.map(id=>tabs.find(t=>t[0]==id)).filter(Boolean).slice(0,4);
  const more=tabs.length>5,inBar=bar.some(t=>t[0]==S.tab);
  const bottom='<div class="bottom" role="navigation" aria-label="Menú rápido">'+bar.map(t=>{const[e,l]=SPLIT(t[1]);return'<button data-a="tab" data-id="'+t[0]+'" class="'+(t[0]==S.tab?'on':'')+'"'+(t[0]==S.tab?' aria-current="page"':'')+'><span class="ie">'+e+'</span><span class="il">'+l+'</span></button>'}).join('')
   +(more?'<button data-a="more" class="'+(inBar?'':'on')+'"><span class="ie">☰</span><span class="il">Más</span></button>':'')+'</div>';
  return side+bottom}
/* Hoja de opciones: grupos + buscador (sirve de "Más" en el celular y de Ctrl+K en escritorio) */
const norm=s=>s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g,'');
const EXTRA={vender:'caja cobrar venta mostrador',inv:'inventario existencias stock almacen',pedidos:'tienda en linea ordenes',cobros:'pagos link tarjeta',sucursales:'tiendas locales',traspasos:'mover mercancia entre sucursales',compras:'surtir pedido proveedor',prov:'proveedores',fiado:'credito deudas cuentas por cobrar',pagar:'deudas proveedores cuentas por pagar',clientes:'crm contactos',lealtad:'puntos cupones premios',tablero:'dashboard metas ventas graficas',pronostico:'prediccion demanda',precios:'rebajas liquidar margen',rep:'reportes informes',equipo:'empleados usuarios cajeros permisos',ventas:'historial tickets devoluciones',campanas:'whatsapp promociones mensajes',factura:'cfdi sat facturas',bitacora:'auditoria historial cambios',ajustes:'configuracion modulos api respaldo contador',cuenta:'perfil pin contrasena sesion'};
let SHEET={tabs:[],sel:0};
function sheetList(q){
  const tabs=SHEET.tabs,n=norm(q.trim());
  if(!n)return navGroups(tabs).map(g=>'<div class="sg"><h4>'+g.ic+' '+g.n+'</h4><div class="sgrid">'+g.items.map(t=>{const[e,l]=SPLIT(t[1]);return'<button data-a="navgo" data-id="'+t[0]+'" class="'+(t[0]==S.tab?'on':'')+'"><span class="ie">'+e+'</span>'+l+'</button>'}).join('')+'</div></div>').join('');
  const hits=tabs.filter(t=>norm(t[1]+' '+(EXTRA[t[0]]||'')).includes(n));SHEET.sel=Math.min(SHEET.sel,Math.max(0,hits.length-1));
  return hits.length?'<div class="sgrid one" role="listbox">'+hits.map((t,i)=>{const[e,l]=SPLIT(t[1]);return'<button role="option" data-a="navgo" data-id="'+t[0]+'" class="'+(i==SHEET.sel?'sel':'')+'"><span class="ie">'+e+'</span>'+l+'</button>'}).join('')+'</div>':'<p class="mu center">No encontré esa opción. Prueba con otra palabra.</p>'}
function openSheet(){
  SHEET={tabs:TABS.filter(t=>t[2].includes(S.me.role)&&(!t[3]||S.mods.includes(t[3]))),sel:0};
  modal('<div class="sheet"><div class="sh-h"><input id="nq" type="search" placeholder="Buscar una opción… (ventas, clientes, factura)" aria-label="Buscar una opción" autocomplete="off"><button class="g sm" id="nx" aria-label="Cerrar">✕</button></div><div id="nl">'+sheetList('')+'</div></div>');
  $('#modal').classList.add('sheetm');$('#nx').onclick=closeModal;const i=$('#nq');i&&i.focus()}
Object.assign(ACT,{
  more:openSheet,find:openSheet,
  async navgo(t,id){closeModal();await go(id)},
  grp(t,id){const g=t.closest('.grp'),o=!g.classList.contains('open');g.classList.toggle('open',o);t.setAttribute('aria-expanded',o);const s=navOpen();s[id]=o;try{localStorage.setItem('ap_nav',JSON.stringify(s))}catch(e){}}});
document.addEventListener('input',e=>{if(e.target.id=='nq'){SHEET.sel=0;$('#nl').innerHTML=sheetList(e.target.value)}});
document.addEventListener('keydown',e=>{
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()=='k'&&S.me&&$('#main')){e.preventDefault();$('#modal').classList.contains('on')?closeModal():openSheet();return}
  if(!$('#modal').classList.contains('on'))return;
  if(e.key=='Escape'){closeModal();return}
  const q=$('#nq');if(!q||document.activeElement!==q)return;
  const opts=[...document.querySelectorAll('#nl [role=option]')];
  if(e.key=='ArrowDown'||e.key=='ArrowUp'){if(!opts.length)return;e.preventDefault();SHEET.sel=(SHEET.sel+(e.key=='ArrowDown'?1:-1)+opts.length)%opts.length;opts.forEach((o,i)=>o.classList.toggle('sel',i==SHEET.sel));opts[SHEET.sel].scrollIntoView({block:'nearest'})}
  else if(e.key=='Enter'){const o=opts[SHEET.sel]||document.querySelector('#nl .sgrid button');if(o){e.preventDefault();o.click()}}});
