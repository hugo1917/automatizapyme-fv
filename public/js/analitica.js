/* Analítica (Entrega C): Tablero, Pronóstico y Precios/baja rotación. */
const aMonth=()=>new Date().toISOString().slice(0,7);
const pctTxt=v=>v===null||v===undefined?'<small>nuevo</small>':'<small style="color:'+(v>=0?'var(--ok)':'var(--wa)')+'">'+(v>=0?'▲ ':'▼ ')+(Math.abs(v)>999?'más de 999':Math.abs(v))+'% vs. periodo anterior</small>';
S.tf=S.tf||{preset:'30',from:'',to:'',branch:''};
function tPeriod(){const t=new Date(),iso=d=>d.toISOString().slice(0,10),add=n=>{const d=new Date(t);d.setDate(d.getDate()-n);return iso(d)};
  if(S.tf.preset=='custom'&&S.tf.from&&S.tf.to)return{from:S.tf.from,to:S.tf.to};
  if(S.tf.preset=='month')return{from:aMonth()+'-01',to:iso(t)};
  return{from:add(Number(S.tf.preset||30)-1),to:iso(t)}}
const kpi=(l,v,ch)=>'<div class="card" style="margin:0"><small>'+l+'</small><div class="kpiv" style="font-size:26px;font-weight:800;letter-spacing:-.6px">'+v+'</div>'+(ch!==undefined?pctTxt(ch):'')+'</div>';
async function vTablero(){
  const p=tPeriod(),q=new URLSearchParams(p);if(S.tf.branch)q.set('branch_id',S.tf.branch);
  const d=await api('/analytics/dashboard?'+q),c=d.current,ch=d.change;
  $('#main').innerHTML='<h2>Tablero</h2><div class="card"><div class="two" style="margin-top:0"><label>Periodo<select id="tpre">'+[['7','Últimos 7 días'],['30','Últimos 30 días'],['90','Últimos 90 días'],['month','Este mes'],['custom','Fechas a elegir']].map(o=>'<option value="'+o[0]+'"'+(S.tf.preset==o[0]?' selected':'')+'>'+o[1]+'</option>').join('')+'</select></label>'
   +(S.branches.length>1?'<label>Sucursal<select id="tbr"><option value="">Todas</option>'+S.branches.map(b=>'<option value="'+b.id+'"'+(S.tf.branch==b.id?' selected':'')+'>'+esc(b.name)+'</option>').join('')+'</select></label>':'')+'</div>'
   +(S.tf.preset=='custom'?'<div class="two"><label>Desde<input type="date" id="tfrom" value="'+esc(S.tf.from)+'"></label><label>Hasta<input type="date" id="tto" value="'+esc(S.tf.to)+'"></label></div>':'')+'<small>'+d.period.from+' a '+d.period.to+' · comparado con '+d.period.prev_from+' a '+d.period.prev_to+'</small></div>'
   +'<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px;margin-bottom:12px">'
   +kpi('Ventas',mx(c.net),ch.net)+kpi('Utilidad',mx(c.profit),ch.profit)+kpi('Margen',c.margin_pct+'%')+kpi('Tickets',c.tickets,ch.tickets)+kpi('Ticket promedio',mx(c.avg_ticket),ch.avg_ticket)
   +kpi('Clientes nuevos',c.new_customers,ch.new_customers)+kpi('Clientes que regresan',c.recurring_customers)+kpi('Pedidos en línea',c.online_tickets+' · '+c.online_share_pct+'%',ch.online_tickets)+'</div>'
   +'<div class="card"><h3>Ventas por día</h3>'+CH.line(d.by_day.map(x=>({l:x.d.slice(5),v:x.net})),{label:'Ventas por día'})+'</div>'
   +'<div class="card"><h3>¿A qué hora vendes más?</h3>'+CH.bars(d.by_hour.map(x=>({l:x.hour+'h',v:x.net})),{label:'Ventas por hora'})+'</div>'
   +'<div class="card"><h3>Lo que más te deja</h3>'+(d.top_products.length?CH.hbars(d.top_products.map(x=>({l:x.name+' · '+x.units+' pzas',v:x.profit})),{fmt:mx}):'<p class="mu">Aún no hay ventas.</p>')+'</div>'
   +(d.by_branch.length>1?'<div class="card"><h3>Por sucursal</h3>'+CH.hbars(d.by_branch.map(x=>({l:x.branch,v:x.net})),{fmt:mx})+'</div>':'')
   +'<div class="card"><h3>Tu negocio hoy</h3><div class="row"><span class="f">Inventario (a costo)</span><b>'+mx(d.inventory_value)+'</b></div><div class="row"><span class="f">Productos por agotarse</span><b>'+d.low_stock+'</b></div><div class="row"><span class="f">Te deben (fiado)</span><b>'+mx(d.receivable)+'</b></div><div class="row"><span class="f">Debes a proveedores (vencido)</span><b>'+mx(d.payable_overdue)+'</b></div></div>'
   +'<div class="card"><h3>Metas de '+d.goals_month.slice(0,7)+'</h3>'+d.goals.map(g=>'<div style="margin:10px 0"><div class="row"><span class="f">'+esc(g.branch)+'</span><b>'+(g.target?mx(g.achieved)+' de '+mx(g.target)+' · '+Math.round(g.pct)+'%':'Sin meta')+'</b></div>'+(g.target?CH.progress(g.pct,'Avance de '+g.branch):'')+'</div>').join('')+'<button class="s w" data-a="goals">Capturar metas</button></div>'
   +'<div class="two"><button class="s" data-a="tabx" data-id="xlsx">Descargar Excel</button><button class="s" data-a="tabx" data-id="pdf">Descargar PDF</button></div>'}
async function goalsModal(){
  const month=aMonth(),g=await api('/analytics/goals?month='+month),m=modal('<h2>Metas de '+month+'</h2><p class="mu">Cuánto quieres vender este mes en cada sucursal. El margen es opcional.</p>'
   +g.goals.map(x=>'<div class="card"><b>'+esc(x.branch)+'</b><div class="two"><label>Ventas ($)<input type="number" min="0" step="any" data-gs="'+x.branch_id+'" value="'+(x.sales_target||'')+'"></label><label>Margen (%)<input type="number" min="0" max="100" step="any" data-gm="'+x.branch_id+'" value="'+(x.margin_target??'')+'"></label></div></div>').join('')
   +'<div class="two"><button class="s" id="gx">Cancelar</button><button id="go">Guardar</button></div>');
  $('#gx').onclick=closeModal;
  $('#go').onclick=async()=>{try{await api('/analytics/goals',{method:'PUT',body:{month,goals:g.goals.map(x=>({branch_id:x.branch_id,sales_target:Number(m.querySelector('[data-gs="'+x.branch_id+'"]').value||0),margin_target:m.querySelector('[data-gm="'+x.branch_id+'"]').value||null}))}});closeModal();toast('Metas guardadas.','ok');await vTablero()}catch(e){toast(e.message,'err')}}}

/* ---------- Pronóstico ---------- */
S.fb=S.fb||'';
async function vPronostico(){
  const L=await api('/forecast'+(S.fb?'?branch_id='+S.fb:''));
  $('#main').innerHTML='<h2>Pronóstico</h2><p class="mu">Cuánto esperamos vender la próxima semana y para cuántos días te alcanza lo que tienes.'+(L.trained_at?' Actualizado '+fdt2(L.trained_at)+'.':'')+'</p>'
   +'<div class="card"><div class="two" style="margin-top:0">'+(S.branches.length>1?'<label>Sucursal<select id="fbr"><option value="">Todas</option>'+S.branches.map(b=>'<option value="'+b.id+'"'+(S.fb==b.id?' selected':'')+'>'+esc(b.name)+'</option>').join('')+'</select></label>':'')+'<button class="s" data-a="fre">Actualizar ahora</button></div></div>'
   +(L.items.length?L.items.map(i=>{const dl=i.days_left,warn=dl!==null&&dl<7;return'<div class="card"><div class="row"><div class="f"><b>'+esc(i.name)+'</b>'+(S.fb?'':'')+'<br><small>'+esc(i.explanation)+'</small></div><div style="text-align:right"><b>'+Math.round(i.total)+' pzas</b><br><small>entre '+Math.round(i.p10)+' y '+Math.round(i.p90)+'</small></div></div>'
     +'<div class="row" style="margin-top:6px"><span class="chip'+(warn?' l':'')+'">'+(dl===null?'Sin ventas esperadas':'Te alcanza para '+dl+' días')+'</span><small>Tienes '+i.stock+' · '+esc(i.label)+(i.note?' · '+esc(i.note):'')+'</small></div>'
     +'<details style="margin-top:8px"><summary class="mu" style="cursor:pointer">Ver día por día</summary>'+CH.line(i.daily.map(d=>({l:d.date.slice(5),v:d.yhat})),{label:'Pronóstico diario de '+i.name,h:150,band:i.daily.map(d=>({lo:Math.max(0,d.yhat-(i.total-i.p10)/7),hi:d.yhat+(i.p90-i.total)/7})),fmt:v=>String(Math.round(v*10)/10)})+'</details></div>'}).join('')
    +(S.mods.includes('purchasing')?'<button class="w" data-a="fpo">Crear pedido con este pronóstico</button>':''):'<div class="card">Todavía no hay suficientes ventas para pronosticar. Cuando lleves unas semanas vendiendo, aquí aparecerá.</div>')}
async function fpoModal(){
  const sup=await api('/suppliers');if(!sup.length)return toast('Primero agrega un proveedor.','err');
  const v=await ask('Pedido con el pronóstico',[{k:'s',l:'Proveedor',t:'select',o:sup.map(s=>[s.id,s.name])}],'Crear pedido');if(!v)return;
  try{const r=await api('/forecast/purchase-order',{method:'POST',body:{supplier_id:v.s,...(S.fb?{branch_id:S.fb}:{})}});toast('Pedido creado con '+r.items+' productos. Revísalo en Compras.','ok')}catch(e){toast(e.message,'err')}}

/* ---------- Precios y baja rotación ---------- */
async function vPrecios(){
  const[sl,sg,cf]=await Promise.all([api('/pricing/slow'),api('/pricing/suggestions'),api('/pricing/settings')]);
  const RL={cost_rise:'Subió el costo',low_margin:'Margen bajo',elasticity:'Los clientes aguantan más'};
  $('#main').innerHTML='<h2>Precios y baja rotación</h2>'
   +'<div class="card"><h3>Precios sugeridos</h3><p class="mu">Son sugerencias: tú decides. Tu meta de margen es '+cf.target_margin+'%. <button class="g sm" data-a="pmargin">Cambiar</button></p>'
   +(sg.items.length?sg.items.map(x=>'<div class="card" style="box-shadow:none"><div class="row"><div class="f"><b>'+esc(x.name)+'</b> <span class="chip l">'+RL[x.rule]+'</span><br><small>'+esc(x.reason)+'</small><br><small>Confianza: '+x.evidence+'</small></div><div style="text-align:right"><small>'+mx(x.current)+' →</small><br><b>'+mx(x.suggested)+'</b><br><button class="sm" data-a="papply" data-id="'+x.product_id+'" data-p="'+x.suggested+'" data-r="'+x.rule+'">Aplicar</button></div></div></div>').join(''):'<p>Tus precios están bien: no encontramos ninguno que ajustar.</p>')+'</div>'
   +'<div class="card"><h3>Lo que no se mueve</h3><p class="mu">Dinero detenido en la bodega: <b>'+mx(sl.total_capital)+'</b></p>'
   +(sl.items.length?'<div class="tw"><table><tr><th>Producto</th><th class="num">Piezas</th><th class="num">Dinero detenido</th><th>Sin vender</th><th>Qué hacer</th></tr>'+sl.items.map(x=>'<tr><td>'+esc(x.name)+'</td><td class="num">'+x.stock+'</td><td class="num">'+mx(x.capital)+'</td><td>'+(x.days_idle===null?'nunca':x.days_idle+' días')+'</td><td style="white-space:normal;min-width:200px">'+esc(x.action)+'</td></tr>').join('')+'</table></div>':'<p>Todo lo que tienes se está vendiendo.</p>')+'</div>'}
Object.assign(ACT,{
  async goals(){await goalsModal()},
  async tabx(t,id){await download(await api('/analytics/export?'+new URLSearchParams({...tPeriod(),format:id,...(S.tf.branch?{branch_id:S.tf.branch}:{})}),{raw:true}),'tablero.'+(id=='pdf'?'pdf':'xlsx'))},
  async fre(){await api('/forecast/run',{method:'POST'});toast('Pronóstico actualizado.','ok');await vPronostico()},
  async fpo(){await fpoModal()},
  async pmargin(){const v=await ask('Meta de margen',[{k:'m',l:'Margen mínimo que quieres ganar (%)',t:'number',v:20}],'Guardar');if(!v)return;try{await api('/pricing/settings',{method:'PUT',body:{target_margin:Number(v.m)}});await vPrecios()}catch(e){toast(e.message,'err')}},
  async papply(t,id){const p=Number(t.dataset.p);if(!confirm('¿Cambiar el precio a '+mx(p)+'? Queda anotado en la bitácora.'))return;await api('/pricing/apply',{method:'POST',body:{product_id:id,price:p,rule:t.dataset.r}});toast('Precio actualizado.','ok');await vPrecios()}});
document.addEventListener('change',e=>{const i=e.target.id;if(!i)return;
  if(i=='tpre'){S.tf.preset=e.target.value;run(vTablero)}else if(i=='tbr'){S.tf.branch=e.target.value;run(vTablero)}
  else if(i=='tfrom'||i=='tto'){S.tf[i=='tfrom'?'from':'to']=e.target.value;run(vTablero)}
  else if(i=='fbr'){S.fb=e.target.value;run(vPronostico)}});
VIEWS.tablero=vTablero;VIEWS.pronostico=vPronostico;VIEWS.precios=vPrecios;
