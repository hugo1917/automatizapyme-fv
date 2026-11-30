/* ---------- Sucursales y traspasos (F1) ---------- */
async function vSucursales(){
  const L=await api('/branches');
  $('#main').innerHTML='<h2>Sucursales</h2><button class="s w" data-a="newbranch">+ Agregar sucursal</button>'+L.map(b=>'<div class="card row"><div class="f"><b>'+esc(b.name)+'</b> '+(b.is_main?'<span class="chip">Principal</span>':'')+'</div><button class="s sm" data-a="renbranch" data-id="'+b.id+'" data-name="'+esc(b.name)+'">Renombrar</button>'+(b.is_main?'':'<button class="s sm" data-a="offbranch" data-id="'+b.id+'" data-name="'+esc(b.name)+'">Desactivar</button>')+'</div>').join('')}
async function vTraspasos(){
  const L=await api('/transfers');
  $('#main').innerHTML='<h2>Traspasos</h2><button class="w" data-a="newtransfer">+ Nuevo traspaso</button><button class="s w" data-a="matrix">Ver inventario por sucursal</button>'+(L.length?L.map(x=>'<div class="card"><div class="row"><b class="f">'+esc(x.from_name)+' → '+esc(x.to_name)+'</b><small>'+new Date(x.created_at).toLocaleString('es-MX')+'</small></div><small>'+x.items.map(i=>i.qty+' × '+esc(i.product)).join(' · ')+(x.by_name?' · '+esc(x.by_name):'')+'</small></div>').join(''):'<div class="card">Todavía no hay traspasos.</div>')}
async function vMatrix(){
  const m=await api('/inventory/matrix');
  const cols=[['name','Producto']].concat(m.branches.map(b=>['b_'+b.id,b.name,'n'])).concat([['total','Total','n']]);
  const rows=m.rows.map(r=>{const o={name:r.name,total:r.total};m.branches.forEach(b=>{o['b_'+b.id]=r.by_branch[b.id]??0});return o});
  $('#main').innerHTML='<h2>Inventario por sucursal</h2>'+tbl(rows,cols)+'<button class="s" data-a="tab" data-id="inv">Volver a Me queda</button>'}
async function newTransfer(){
  const all=await api('/branches/all');
  const v=await ask('Nuevo traspaso',[{k:'from',l:'Sale de',t:'select',o:S.branches.map(b=>[b.id,b.name]),v:S.branch},{k:'to',l:'Entra a',t:'select',o:all.map(b=>[b.id,b.name])}],'Siguiente');if(!v)return;
  if(v.from==v.to)return toast('Elige dos sucursales distintas.','err');
  const ps=(await api('/products?branch_id='+v.from)).filter(p=>p.stock>0);
  if(!ps.length)return toast('Esa sucursal no tiene existencias para pasar.','err');
  const q=await ask('¿Qué pasas?',ps.slice(0,40).map(p=>({k:'q_'+p.id,l:p.name+' (hay '+p.stock+')',t:'number'})),'Hacer traspaso');if(!q)return;
  const items=ps.map(p=>({product_id:p.id,qty:parseInt(q['q_'+p.id])||0})).filter(i=>i.qty>0);
  if(!items.length)return toast('Escribe cuántas piezas pasas de al menos un producto.','err');
  const r=await api('/transfers',{method:'POST',body:{from_branch_id:v.from,to_branch_id:v.to,items}});
  toast('Listo: pasaste '+r.units+' pieza(s) de '+r.from+' a '+r.to,'ok');vTraspasos()}
