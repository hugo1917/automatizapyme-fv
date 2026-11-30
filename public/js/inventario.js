/* ---------- Inventario ---------- */
async function vInv(){
  const ps=S.products=await api('/products'+bq()),can=['owner','warehouse'].includes(S.me.role);
  ps.sort((a,b)=>((b.stock<=b.min_stock)-(a.stock<=a.min_stock))||a.name.localeCompare(b.name));
  $('#main').innerHTML='<h2>Me queda</h2>'+(can?'<button class="s w" data-a="newp">+ Agregar producto</button><button class="s w" data-a="import">Importar desde Excel o CSV</button>':'')+(can&&S.branches.length?'<button class="s w" data-a="matrix">Ver todas las sucursales</button>':'')+ps.map(p=>{const l=p.stock<=p.min_stock&&p.active!==false;return '<div class="card row"'+(p.active===false?' style="opacity:.6"':'')+'><div class="f"><b>'+esc(p.name)+'</b>'+(p.active===false?' <span class="chip l">Desactivado</span>':'')+'<br><span class="chip'+(l?' l':'')+'">'+(l?'Se te acaba · ':'')+'Me quedan '+p.stock+'</span> <small>'+mx(p.price)+(p.cost!==undefined?' · costo '+mx(p.cost):'')+'</small></div>'+(can?'<button class="s sm" data-a="adj" data-id="'+p.id+'">Ajustar</button><button class="s sm" data-a="edit" data-id="'+p.id+'">Editar</button><button class="s sm" data-a="ptax" data-id="'+p.id+'">IVA</button>':'')+'</div>'}).join('')}
async function newP(){
  const v=await ask('Nuevo producto',[{k:'name',l:'Nombre'},{k:'price',l:'Precio de venta',t:'number'},{k:'cost',l:'Lo que me costó (opcional)',t:'number'},{k:'stock',l:'Cuántos tengo',t:'number'},{k:'min_stock',l:'Avísame cuando queden',t:'number',v:3}]);if(!v)return;
  await api('/products',{method:'POST',body:{...bb(),name:v.name,price:Number(v.price),cost:Number(v.cost)||0,stock:parseInt(v.stock)||0,min_stock:parseInt(v.min_stock)||0}});toast('Guardado','ok');vInv()}
async function adj(id){
  const p=S.products.find(x=>x.id==id);
  const v=await ask('Ajustar '+p.name,[{k:'delta',l:'Piezas a sumar (usa − para restar)',t:'number'},{k:'reason',l:'Motivo (ej. conteo físico, se rompió)'}]);if(!v)return;
  const r=await api('/products/'+id+'/adjust',{method:'POST',body:{...bb(),delta:Number(v.delta),reason:v.reason}});toast('Ahora tienes '+r.stock,'ok');vInv()}
async function edit(id){
  const p=S.products.find(x=>x.id==id),own=S.me.role=='owner';
  const f=[{k:'name',l:'Nombre',v:p.name}];if(own)f.push({k:'price',l:'Precio de venta',t:'number',v:p.price});f.push({k:'cost',l:'Costo',t:'number',v:p.cost},{k:'active',l:'¿Lo sigues vendiendo?',t:'select',o:[['1','Sí'],['0','No, ya no lo manejo']],v:p.active===false?'0':'1'},{k:'min_stock',l:'Avísame cuando queden',t:'number',v:p.min_stock});if(S.mods.includes('online_orders'))f.push({k:'online',l:'¿Mostrar en la tienda en línea?',t:'select',o:[['1','Sí'],['0','No']],v:p.online===false?'0':'1'},{k:'image_url',l:'Foto (enlace https, opcional)',v:p.image_url||''});
  const v=await ask('Editar producto',f);if(!v)return;
  const body={name:v.name,cost:Number(v.cost),min_stock:parseInt(v.min_stock),active:v.active!='0'};if(own)body.price=Number(v.price);if(v.online!==undefined){body.online=v.online=='1';body.image_url=v.image_url}
  await api('/products/'+id,{method:'PATCH',body});toast('Guardado','ok');vInv()}
