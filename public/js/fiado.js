/* ---------- Fiado ---------- */
async function vFiado(){
  const L=await api('/customers'),tot=L.reduce((a,c)=>a+c.balance,0);
  S.customers=L;
  $('#main').innerHTML='<h2>Fiado</h2><div class="card"><small>Total que te deben</small><h2 style="margin:0">'+mx(tot)+'</h2></div><button class="s w" data-a="newcust">+ Agregar cliente</button>'+L.map(c=>'<div class="card row"><div class="f"><b>'+esc(c.name)+'</b><br><small>'+esc(c.phone||'')+'</small></div><b>'+mx(c.balance)+'</b>'+(c.balance>0?'<button class="sm" data-a="abonar" data-id="'+c.id+'">Abonar</button>':'<span class="chip">Al corriente</span>')+'</div>').join('')}
async function newCust(){
  const v=await ask('Nuevo cliente',[{k:'name',l:'Nombre'},{k:'phone',l:'Teléfono (opcional)'}]);if(!v)return;
  await api('/customers',{method:'POST',body:v});toast('Guardado','ok');vFiado()}
async function abonar(id){
  const c=S.customers.find(x=>x.id==id);
  const v=await ask('Abono de '+c.name,[{k:'amount',l:'Debe '+mx(c.balance)+'. ¿Cuánto abona?',t:'number',v:c.balance}],'Registrar abono');if(!v)return;
  const r=await api('/customers/'+id+'/payments',{method:'POST',body:{amount:Number(v.amount)}});toast('Listo. Ahora debe '+mx(r.balance),'ok');vFiado()}

/* ---------- Cuentas por pagar ---------- */
async function vPagar(){
  const L=await api('/bills');S.bills=L;
  $('#main').innerHTML='<h2>Cuentas por pagar</h2><div class="card"><small>Total que debes</small><h2 style="margin:0">'+mx(L.reduce((a,b)=>a+b.balance,0))+'</h2></div><button class="s w" data-a="newbill">+ Agregar cuenta</button>'+(L.length?L.map(b=>'<div class="card row"><div class="f"><b>'+esc(b.supplier)+'</b><br><small>Vence '+b.due_date+'</small> <span class="chip'+(b.days_to_due<=3?' l':'')+'">'+(b.days_to_due<0?'Venció hace '+(-b.days_to_due)+' día(s)':b.days_to_due==0?'Vence hoy':'Faltan '+b.days_to_due+' día(s)')+'</span></div><b>'+mx(b.balance)+'</b><button class="sm" data-a="paybill" data-id="'+b.id+'">Pagar</button></div>').join(''):'<div class="card">No debes nada por ahora. 🎉</div>')}
async function newBill(){
  const sups=await api('/suppliers');
  const v=await ask('Nueva cuenta por pagar',[{k:'supplier_id',l:'Proveedor',t:'select',o:sups.map(s=>[s.id,s.name])},{k:'amount',l:'Monto',t:'number'},{k:'due_date',l:'Fecha de vencimiento',t:'date'},{k:'note',l:'Nota (opcional)'}]);if(!v)return;
  await api('/bills',{method:'POST',body:{...v,amount:Number(v.amount)}});toast('Guardado','ok');vPagar()}
async function payBill(id){
  const b=S.bills.find(x=>x.id==id);
  const v=await ask('Pago a '+b.supplier,[{k:'amount',l:'Falta '+mx(b.balance)+'. ¿Cuánto pagas?',t:'number',v:b.balance}],'Registrar pago');if(!v)return;
  const r=await api('/bills/'+id+'/payments',{method:'POST',body:{amount:Number(v.amount)}});toast('Listo. Falta '+mx(r.balance),'ok');vPagar()}
