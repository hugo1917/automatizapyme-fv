/* Integraciones (Entrega D): Cobros con link, Facturación simulada, paquete para el contador e IVA por producto. */
const SIMNOTE='SIMULADO · SIN VALIDEZ FISCAL';
const PST={pending:['Pendiente','l'],paid:['Pagado',''],failed:['Falló','l'],expired:['Vencido','l'],refunded:['Reembolsado','l']};
const copyText=async txt=>{try{await navigator.clipboard.writeText(txt);toast('Copiado.','ok')}catch(e){const i=document.createElement('input');i.value=txt;document.body.appendChild(i);i.select();document.execCommand('copy');i.remove();toast('Copiado.','ok')}};

/* ---------- Cobros ---------- */
async function vCobros(){
  const[L,due]=await Promise.all([api('/payments'),api('/payments/orders-due')]);
  const owner=S.me.role=='owner',rec=owner?await api('/payments/reconcile').catch(()=>null):null;
  const issues=rec?rec.paid_without_order.length+rec.paid_but_order_cancelled.length+rec.orders_paid_without_payment.length+rec.amount_mismatches.length:0;
  $('#main').innerHTML='<h2>Cobros</h2>'+(L.simulated?'<div class="card al"><b>Cobros de prueba.</b> No se mueve dinero real. Para cobrar de verdad hace falta una cuenta con un proveedor de pagos (Mercado Pago, Stripe o Conekta).</div>':'')
   +'<div class="card"><h3>Pedidos por cobrar</h3>'+(due.length?due.map(o=>'<div class="row" style="margin:8px 0"><div class="f"><b>'+esc(o.code)+'</b> · '+esc(o.customer_name)+'<br><small>'+esc(o.branch)+'</small></div><b>'+mx(o.total)+'</b> <button class="sm" data-a="paylink" data-id="'+o.id+'">Cobrar con link</button></div>').join(''):'<p class="mu">No hay pedidos esperando cobro.</p>')+'</div>'
   +'<div class="card"><h3>Cobros</h3>'+(L.items.length?'<div class="tw"><table><tr><th>Pedido</th><th class="num">Monto</th><th>Estado</th><th>Fecha</th><th></th></tr>'+L.items.map(p=>{const s=PST[p.status]||[p.status,''];return'<tr><td>'+esc(p.order_code||p.reference)+'</td><td class="num">'+mx(p.amount)+'</td><td><span class="chip '+s[1]+'">'+s[0]+'</span></td><td>'+fdt2(p.created_at)+'</td><td>'
     +(p.status=='pending'?'<button class="s sm" data-a="paysee" data-id="'+p.id+'" data-u="'+esc(p.url)+'">Ver link</button> <button class="g sm" data-a="paycancel" data-id="'+p.id+'">Cancelar</button>':'')+(owner&&p.status=='paid'?'<button class="s sm" data-a="payrefund" data-id="'+p.id+'">Reembolsar</button>':'')+'</td></tr>'}).join('')+'</table></div>':'<p class="mu">Aún no hay cobros.</p>')+'</div>'
   +(rec?'<div class="card"><h3>Conciliación</h3>'+(issues?'<p><span class="chip l">Hay '+issues+' cosas por revisar</span></p>'
     +rec.paid_but_order_cancelled.map(x=>'<p>• Pedido <b>'+esc(x.code)+'</b> cancelado pero cobrado ('+mx(x.amount)+'): reembólsalo.</p>').join('')
     +rec.paid_without_order.map(x=>'<p>• Cobro sin pedido: '+mx(x.amount)+' ('+esc(x.reference)+').</p>').join('')
     +rec.orders_paid_without_payment.map(x=>'<p>• Pedido '+esc(x.code)+' marcado como pagado sin un cobro registrado.</p>').join('')
     +rec.amount_mismatches.map(x=>'<p>• Aviso con monto distinto: llegaron '+mx(x.received)+' y se esperaban '+mx(x.expected)+'. No se marcó pagado.</p>').join(''):'<p>✅ Todo cuadra: cada cobro tiene su pedido y viceversa.</p>')+'</div>':'')}
function linkModal(p){
  const m=modal('<h2>Link de pago</h2><p class="mu">'+(p.order_code?'Pedido '+esc(p.order_code)+' · ':'')+mx(p.amount)+' · vence '+fdt2(p.expires_at)+'</p><div class="card" style="word-break:break-all">'+esc(p.url)+'</div>'
   +'<div class="two"><button class="s" id="lc">Copiar link</button>'+(p.whatsapp_url?'<button id="lw">Mandar por WhatsApp</button>':'<span></span>')+'</div>'
   +(p.provider=='simulado'?'<p class="mu" style="margin-top:10px">Es el proveedor simulado: abre el link para probar el pago.</p><a href="'+esc(p.url)+'" target="_blank" rel="noopener"><button class="s w">Abrir página de pago</button></a>':'')
   +'<button class="g w" id="lx">Cerrar</button>');
  $('#lx').onclick=closeModal;$('#lc').onclick=()=>copyText(p.url);const w=$('#lw');if(w)w.onclick=()=>window.open(p.whatsapp_url,'_blank','noopener')}

/* ---------- Facturación ---------- */
const INVST={stamped:['Timbrada',''],cancelled:['Cancelada','l'],draft:['Borrador','l'],error:['Con error','l']};
async function vFactura(){
  const[tp,L]=await Promise.all([api('/tax-profile'),api('/invoices')]);
  $('#main').innerHTML='<h2>Facturación</h2><div class="card al"><b>'+SIMNOTE+'.</b> Las facturas de aquí sirven para probar el flujo. Para facturar de verdad se necesita un PAC contratado y que tu contador revise tu configuración fiscal.</div>'
   +'<div class="card"><h3>Datos fiscales de mi negocio</h3>'+(tp?'<p><b>'+esc(tp.legal_name)+'</b><br>RFC '+esc(tp.rfc)+' · Régimen '+esc(tp.regime)+' · CP '+esc(tp.zip)+' · Serie '+esc(tp.series)+' · Siguiente folio '+tp.next_folio+'</p>':'<p class="mu">Aún no los capturas. Sin ellos no se puede facturar.</p>')+'<button class="s" data-a="taxprof">'+(tp?'Editar':'Capturar datos fiscales')+'</button></div>'
   +'<div class="two"><button class="w" data-a="invnew"'+(tp?'':' disabled')+'>Facturar una venta</button>'+(S.mods.includes('crm')?'<button class="s w" data-a="custfisc">Datos fiscales de un cliente</button>':'')+'</div>'
   +'<div class="card"><h3>Facturas</h3>'+(L.length?'<div class="tw"><table><tr><th>Folio</th><th>Cliente</th><th class="num">Total</th><th>Estado</th><th></th></tr>'+L.map(i=>{const s=INVST[i.status]||[i.status,''];return'<tr><td>'+esc((i.serie||'')+(i.folio||''))+'</td><td>'+esc(i.receptor||'')+'<br><small>'+esc(i.rfc||'')+'</small></td><td class="num">'+mx(i.total)+'</td><td><span class="chip '+s[1]+'">'+s[0]+'</span></td><td>'
     +(i.status=='stamped'?'<button class="s sm" data-a="invxml" data-id="'+i.id+'">XML</button> <button class="s sm" data-a="invpdf" data-id="'+i.id+'">PDF</button> <button class="g sm" data-a="invwa" data-id="'+i.id+'">WhatsApp</button> <button class="g sm" data-a="invcancel" data-id="'+i.id+'">Cancelar</button>':'')+'</td></tr>'}).join('')+'</table></div>':'<p class="mu">Todavía no hay facturas.</p>')+'</div>'}
const REG='<option value="601">601 General de ley personas morales</option><option value="603">603 Personas morales sin fines de lucro</option><option value="605">605 Sueldos y salarios</option><option value="606">606 Arrendamiento</option><option value="612">612 Personas físicas con actividad empresarial</option><option value="616">616 Sin obligaciones fiscales</option><option value="621">621 Incorporación fiscal</option><option value="625">625 Plataformas tecnológicas</option><option value="626">626 RESICO</option>';
const regOpts=cur=>REG.replace('value="'+cur+'"','value="'+cur+'" selected');
async function taxProfModal(){
  const tp=await api('/tax-profile'),v=await ask('Datos fiscales de mi negocio',[{k:'rfc',l:'RFC',v:tp?.rfc||''},{k:'legal_name',l:'Razón social',v:tp?.legal_name||''},{k:'regime',l:'Régimen fiscal (3 números)',v:tp?.regime||'626'},{k:'zip',l:'Código postal de expedición',v:tp?.zip||''},{k:'series',l:'Serie',v:tp?.series||'A'}]);if(!v)return;
  try{await api('/tax-profile',{method:'PUT',body:v});toast('Datos fiscales guardados.','ok');await vFactura()}catch(e){toast(e.message,'err')}}
const recFields=(r={})=>[{k:'rfc',l:'RFC del cliente',v:r.rfc||''},{k:'legal_name',l:'Razón social',v:r.legal_name||''},{k:'regime',l:'Régimen fiscal (3 números, ej. 612)',v:r.regime||'612'},{k:'cfdi_use',l:'Uso de CFDI (ej. G03)',v:r.cfdi_use||'G03'},{k:'zip',l:'Código postal fiscal',v:r.zip||''}];
async function invNew(){
  const sales=await api('/invoices/eligible-sales');if(!sales.length)return toast('No hay ventas por facturar.','err');
  const a=await ask('Facturar una venta',[{k:'sale',l:'Venta',t:'select',o:sales.map(s=>[s.id,fdt2(s.created_at)+' · '+mx(s.total)+(s.customer?' · '+s.customer:'')])},{k:'who',l:'¿A quién?',t:'select',o:[['general','Público en general'],['new','Datos fiscales nuevos']]}],'Continuar');if(!a)return;
  let body={sale_id:a.sale};
  if(a.who=='general')body.general=true;else{const r=await ask('Datos del cliente',recFields());if(!r)return;body.receptor=r}
  let pv;try{pv=await api('/invoices/preview',{method:'POST',body})}catch(e){return toast(e.message,'err')}
  const m=modal('<h2>Vista previa</h2><p class="mu">'+SIMNOTE+'</p><p><b>'+esc(pv.receptor.nombre)+'</b> · '+esc(pv.receptor.rfc)+'<br><small>Folio '+esc(pv.serie)+pv.folio+'</small></p>'
    +pv.conceptos.map(k=>'<div class="row"><span class="f">'+k.cantidad+' × '+esc(k.descripcion)+'<br><small>'+(k.tasa===null?'IVA exento':'IVA '+Math.round(k.tasa*100)+'%')+'</small></span><b>'+mx(k.base+k.iva)+'</b></div>').join('')
    +'<div class="card" style="margin-top:10px"><div class="row"><span class="f">Subtotal</span><b>'+mx(pv.subtotal)+'</b></div><div class="row"><span class="f">IVA</span><b>'+mx(pv.tax)+'</b></div><div class="row"><span class="f">Total</span><b>'+mx(pv.total)+'</b></div></div>'
    +'<div class="two"><button class="s" id="ix">Cancelar</button><button id="io">Timbrar (simulado)</button></div>');
  $('#ix').onclick=closeModal;$('#io').onclick=async()=>{try{const r=await api('/invoices',{method:'POST',body});closeModal();toast('Factura '+r.serie+r.folio+' creada (simulada).','ok');await vFactura()}catch(e){toast(e.message,'err')}}}
async function custFiscal(){
  const c=await api('/crm/customers?limit=200');if(!c.customers.length)return toast('Aún no tienes clientes.','err');
  const a=await ask('¿De qué cliente?',[{k:'c',l:'Cliente',t:'select',o:c.customers.map(x=>[x.id,x.name])}],'Continuar');if(!a)return;
  const cur=await api('/customers/'+a.c+'/fiscal'),v=await ask('Datos fiscales del cliente',[...recFields(cur||{}),{k:'email',l:'Correo (opcional)',v:cur?.email||''},{k:'consent',l:'¿El cliente aceptó que guardes sus datos fiscales?',t:'select',o:[['no','No todavía'],['yes','Sí, los entregó y aceptó']],v:'no'}]);if(!v)return;
  try{await api('/customers/'+a.c+'/fiscal',{method:'PUT',body:{...v,consent:v.consent=='yes',email:v.email||undefined}});toast('Datos fiscales guardados.','ok')}catch(e){toast(e.message,'err')}}

/* ---------- Paquete para el contador e IVA por producto ---------- */
const accCard=()=>'<div class="card"><h3>Paquete para el contador</h3><p class="mu">Ventas, compras, notas de crédito, por cobrar y por pagar del mes, con IVA desglosado. Tu contador define el formato exacto: aquí puedes elegir las columnas.</p><label>Mes<input type="month" id="accm" value="'+new Date().toISOString().slice(0,7)+'"></label><div class="two"><button class="s" data-a="accxlsx">Excel (todas las hojas)</button><button class="s" data-a="acccsv">Ventas en CSV</button></div></div>';
async function taxModal(id){
  const ps=await api('/products'),p=ps.find(x=>x.id==id);if(!p)return;
  const v=await ask('IVA y claves del SAT · '+p.name,[{k:'tax_kind',l:'IVA del producto (el precio ya lo incluye)',t:'select',o:[['iva16','16%'],['iva8','8% (frontera)'],['iva0','Tasa 0%'],['exento','Exento']],v:p.tax_kind||'iva16'},{k:'sat_product_key',l:'Clave de producto SAT (8 números, opcional)',v:p.sat_product_key||''},{k:'sat_unit_key',l:'Clave de unidad SAT (ej. H87 pieza, opcional)',v:p.sat_unit_key||''}]);if(!v)return;
  try{await api('/products/'+id+'/tax',{method:'PUT',body:{tax_kind:v.tax_kind,sat_product_key:v.sat_product_key||null,sat_unit_key:v.sat_unit_key||null}});toast('Guardado. Las ventas ya hechas conservan su IVA.','ok');await VIEWS[S.tab]()}catch(e){toast(e.message,'err')}}

Object.assign(ACT,{
  async paylink(t,id){try{const p=await api('/payments/link',{method:'POST',body:{order_id:id}});linkModal(p);await vCobros()}catch(e){toast(e.message,'err')}},
  async paysee(t,id){const p=(await api('/payments')).items.find(x=>x.id==id);if(p){const o=(await api('/payments/orders-due').catch(()=>[]));linkModal({...p,provider:/\/pay\/sim\//.test(p.url)?'simulado':'',whatsapp_url:null})}},
  async paycancel(t,id){if(!confirm('¿Cancelar este cobro? El link dejará de servir.'))return;await api('/payments/'+id+'/cancel',{method:'POST'});toast('Cobro cancelado.','ok');await vCobros()},
  async payrefund(t,id){if(!confirm('¿Reembolsar este cobro?'))return;try{const r=await api('/payments/'+id+'/refund',{method:'POST'});toast('Reembolso de '+mx(r.refunded)+' registrado.','ok');await vCobros()}catch(e){toast(e.message,'err')}},
  async taxprof(){await taxProfModal()},async invnew(){await invNew()},async custfisc(){await custFiscal()},
  async invxml(t,id){await download(await api('/invoices/'+id+'/xml',{raw:true}),'factura.xml')},
  async invpdf(t,id){await download(await api('/invoices/'+id+'/pdf',{raw:true}),'factura.pdf')},
  async invwa(t,id){const i=await api('/invoices/'+id);if(i.whatsapp_url)window.open(i.whatsapp_url,'_blank','noopener');else toast('Esta factura no tiene un cliente con teléfono guardado.','err')},
  async invcancel(t,id){const v=await ask('Cancelar factura',[{k:'reason',l:'Motivo',t:'select',o:[['02','02 Comprobante emitido con errores sin relación'],['03','03 No se llevó a cabo la operación'],['04','04 Operación nominativa en la factura global'],['01','01 Con errores, con relación (pide UUID que la sustituye)']],v:'02'},{k:'substitute_uuid',l:'UUID que la sustituye (solo motivo 01)',v:''}],'Cancelar factura');if(!v)return;
    try{await api('/invoices/'+id+'/cancel',{method:'POST',body:{reason:v.reason,substitute_uuid:v.substitute_uuid||undefined}});toast('Factura cancelada.','ok');await vFactura()}catch(e){toast(e.message,'err')}},
  async accxlsx(){await download(await api('/accounting/export?format=xlsx&month='+$('#accm').value,{raw:true}),'contador-'+$('#accm').value+'.xlsx')},
  async acccsv(){await download(await api('/accounting/export?sheet=sales&month='+$('#accm').value,{raw:true}),'contador-ventas-'+$('#accm').value+'.csv')},
  async ptax(t,id){await taxModal(id)}});
VIEWS.cobros=vCobros;VIEWS.factura=vFactura;
{const f=VIEWS.ajustes;VIEWS.ajustes=async()=>{await f();if(S.mods.includes('reports'))$('#main').insertAdjacentHTML('beforeend',accCard())}}
