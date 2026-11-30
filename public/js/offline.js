/* Sin internet (Entrega E): cola de ventas en IndexedDB, copia local de lo que necesita Vender y aviso de estado.
   Las ventas llevan client_key (idempotencia): si se reenvían, el servidor no las duplica. */
const IDB=()=>new Promise((ok,no)=>{const q=indexedDB.open('ap-offline',1);q.onupgradeneeded=()=>{q.result.createObjectStore('queue',{keyPath:'client_key'});q.result.createObjectStore('kv')};q.onsuccess=()=>ok(q.result);q.onerror=()=>no(q.error)});
const tx=async(store,mode,fn)=>{const d=await IDB();return new Promise((ok,no)=>{const t=d.transaction(store,mode),s=t.objectStore(store),r=fn(s);t.oncomplete=()=>ok(r&&r.result);t.onerror=()=>no(t.error);t.onabort=()=>no(t.error)})};
const kvPut=(k,v)=>tx('kv','readwrite',s=>s.put(v,k)).catch(()=>{});
const kvGet=k=>tx('kv','readonly',s=>s.get(k)).catch(()=>undefined);
const kvClear=()=>tx('kv','readwrite',s=>s.clear()).catch(()=>{});
const qPut=i=>tx('queue','readwrite',s=>s.put(i));
const qAll=()=>tx('queue','readonly',s=>s.getAll()).then(a=>(a||[]).sort((x,y)=>x.created-y.created)).catch(()=>[]);
const qDel=k=>tx('queue','readwrite',s=>s.delete(k)).catch(()=>{});
const isNet=e=>e instanceof TypeError;
const newKey=()=>(self.crypto&&crypto.randomUUID?crypto.randomUUID():'k'+Date.now().toString(36)+Math.random().toString(36).slice(2,12));
const _api=api,CACHED=/^\/(me|products|branches|customers)(\?|$)/;
let OFFLINE=false;
/* GET de lo básico: si no hay red, se usa la última copia buena (solo mientras la sesión siga abierta). */
api=async function(path,o={}){
  const cache=(o.method||'GET')=='GET'&&!o.raw&&CACHED.test(path);
  try{const r=await _api(path,o);if(cache)kvPut(path,r);if(OFFLINE){OFFLINE=false;bar()}return r}
  catch(e){if(cache&&isNet(e)){const c=await kvGet(path);if(c!==undefined){OFFLINE=true;bar();return c}}if(isNet(e)){OFFLINE=true;bar();throw new Error('No hay conexión con el servidor. Revisa tu internet y vuelve a intentar.')}throw e}};
async function sendSale(body){
  body.client_key=newKey();
  try{return await _api('/sales',{method:'POST',body})}
  catch(e){
    if(!isNet(e))throw e;
    const lines=body.items.map(i=>{const p=S.products.find(x=>x.id==i.product_id);return{...i,p}});
    if(lines.some(l=>!l.p))throw new Error('No hay conexión y no tengo guardado ese producto.');
    const total=lines.reduce((a,l)=>a+l.p.price*l.qty,0);
    await qPut({client_key:body.client_key,uid:S.me.id,created:Date.now(),total,body:{...body,offline:true,client_time:new Date().toISOString()},error:null});
    for(const l of lines)l.p.stock=Math.max(0,l.p.stock-l.qty);   // descuenta en pantalla para no vender de más
    kvPut('/products'+bq(),S.products);OFFLINE=true;await bar();
    return{total,discount:0,offline:true,low:[],points_earned:0}}}
let syncing=false;
async function syncQueue(manual){
  if(syncing||!S.me)return;syncing=true;let sent=0,review=0,failed=0;
  try{
    for(const it of await qAll()){
      if(it.uid!==S.me.id)continue;
      try{const r=await _api('/sales',{method:'POST',body:it.body});await qDel(it.client_key);sent++;if(r.needs_review)review++}
      catch(e){if(isNet(e)){OFFLINE=true;break}it.error=e.message;await qPut(it);failed++}}
  }finally{syncing=false}
  if(sent)OFFLINE=false;
  await bar();
  if(sent)toast('Se enviaron '+sent+' venta(s) que estaban guardadas.'+(review?' '+review+' quedó(aron) por revisar porque ya no alcanzaba el inventario.':''),review?'err':'ok');
  else if(manual&&!failed)toast(OFFLINE?'Sigue sin haber internet.':'No hay ventas por enviar.','');
  if(failed)toast(failed+' venta(s) no se pudieron enviar. Ábrelas en “Ver” para revisarlas.','err');
  if(sent&&S.tab=='vender')vVender()}
async function bar(){
  let el=document.getElementById('offbar');if(!el){el=document.createElement('div');el.id='offbar';document.body.appendChild(el)}
  const mine=S.me?(await qAll()).filter(i=>i.uid===S.me.id):[],n=mine.length,bad=mine.filter(i=>i.error).length;
  if(!S.me||(!OFFLINE&&!n)){el.className='';el.innerHTML='';return}
  el.className='on'+(OFFLINE?' off':'');
  el.innerHTML='<span>'+(OFFLINE?'Sin internet':'Conectado')+(n?' · '+n+' venta'+(n==1?'':'s')+' por enviar'+(bad?' ('+bad+' con problema)':''):'')+'</span>'+(n?'<button class="s sm" data-a="offsync">Enviar ahora</button><button class="g sm" data-a="offlist">Ver</button>':'')}
async function offList(){
  const L=(await qAll()).filter(i=>i.uid===S.me.id);
  const m=modal('<h2>Ventas por enviar</h2><p class="mu">Están guardadas en este equipo. Se envían solas cuando vuelve el internet.</p>'
    +(L.length?L.map(i=>'<div class="card" style="margin-bottom:8px"><b>'+mx(i.total)+'</b> · '+fdt2(new Date(i.created).toISOString())+'<br><small>'+i.body.items.length+' producto(s)</small>'+(i.error?'<br><span class="chip l">No se pudo enviar</span> <small>'+esc(i.error)+'</small><br><button class="g sm" data-a="offdrop" data-id="'+esc(i.client_key)+'">Descartar esta venta</button>':'')+'</div>').join(''):'<div class="card">No hay ventas pendientes.</div>')
    +'<button class="g w" id="ox">Cerrar</button>');$('#ox').onclick=closeModal}
Object.assign(ACT,{
  offsync:()=>syncQueue(true),offlist:offList,
  async offdrop(t,id){if(!confirm('¿Descartar esta venta? No se registrará y el inventario no se descontará.'))return;await qDel(id);await bar();offList()},
  async salerev(t,id){await api('/sales/'+id+'/reviewed',{method:'POST'});toast('Marcada como revisada','ok');vVentas()}});
{const lo=logout;logout=function(){kvClear();OFFLINE=false;lo();bar()}}
/* Ventas: lista de las que quedaron por revisar tras sincronizar */
{const v=VIEWS.ventas;VIEWS.ventas=async()=>{await v();const L=await api('/sales/to-review').catch(()=>[]);
  if(L.length){const h=$('#main h2');if(h)h.insertAdjacentHTML('afterend','<div class="card al"><b>Ventas por revisar ('+L.length+')</b><p class="mu">Se vendieron sin internet y al sincronizar ya no alcanzaba el inventario. Cuenta lo que hay y ajusta si hace falta.</p>'
    +L.map(s=>'<div class="row" style="margin:6px 0"><div class="f">'+fdt2(s.created_at)+' · '+mx(s.total)+' · '+esc(s.branch)+'<br><small>'+esc(s.review_note||'')+'</small></div><button class="s sm" data-a="salerev" data-id="'+s.id+'">Ya la revisé</button></div>').join('')+'</div>')}}}
window.addEventListener('online',()=>{OFFLINE=false;syncQueue()});
window.addEventListener('offline',()=>{OFFLINE=true;bar()});
setInterval(()=>{if(S.me)syncQueue()},30000);
setTimeout(()=>{if(S.me)syncQueue()},2500);
if('serviceWorker' in navigator&&(location.protocol=='https:'||['localhost','127.0.0.1'].includes(location.hostname)))navigator.serviceWorker.register('/sw.js').catch(()=>{});
