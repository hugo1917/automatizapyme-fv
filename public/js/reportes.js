/* ---------- Reportes ---------- */
const REPS=[['branches','Comparar sucursales'],['trends','Ventas por periodo'],['profit','Utilidad por producto'],['slow','Productos que no se mueven'],['by-employee','Ventas por empleado']];
async function vRep(){
  const per=S.rep=='trends'||S.rep=='branches',qs=per?'?period='+S.period:'';
  const rows=await api('/reports/'+S.rep+qs);
  const cols=rows.length?Object.keys(rows[0]).filter(k=>!/(^|_)id$/.test(k)).map(k=>[k,HEAD[k]||k,MONEY.has(k)?'$':(typeof rows[0][k]=='number'?'n':'')]):[];
  $('#main').innerHTML='<h2>Reportes</h2><div class="row" style="margin-bottom:10px">'+REPS.filter(r=>r[0]!='branches'||S.mods.includes('branches')).map(r=>'<button class="'+(S.rep==r[0]?'':'s')+' sm" data-a="rep" data-id="'+r[0]+'">'+r[1]+'</button>').join('')+'</div>'
   +(per?'<div class="row" style="margin-bottom:10px"><button class="'+(S.period=='week'?'':'s')+' sm" data-a="period" data-id="week">Esta semana</button><button class="'+(S.period=='month'?'':'s')+' sm" data-a="period" data-id="month">Este mes</button></div>':'')
   +tbl(rows,cols)+'<div class="row"><button class="s sm" data-a="dl" data-id="xlsx">Descargar Excel</button><button class="s sm" data-a="dl" data-id="pdf">Descargar PDF</button></div>'}
