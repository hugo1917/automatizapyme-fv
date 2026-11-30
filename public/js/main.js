/* ---------- Eventos ---------- */
document.addEventListener('click',e=>{
  const t=e.target.closest('[data-a]');if(!t)return;
  const a=t.dataset.a,id=t.dataset.id;
  run(async()=>{
    if(ACT[a]){await ACT[a](t,id);return}
    if(a=='demo'){$('#lg').value=DEMO[id][0];$('#pn').value=DEMO[id][1]}
    else if(a=='login'){const r=await api('/auth/login',{method:'POST',body:{login:$('#lg').value.trim(),pin:$('#pn').value}});T=r.token;try{sessionStorage.setItem('ap_t',T)}catch(x){}S.tab=null;await boot()}
    else if(a=='goSignup')await loginScreen('signup');
    else if(a=='goLogin')await loginScreen('login');
    else if(a=='signup'){const g=n=>$('#'+n).value.trim();const r=await api('/signup',{method:'POST',body:{business_name:g('sb'),owner_name:g('so'),phone:g('sp'),pin:$('#sk').value}});T=r.token;try{sessionStorage.setItem('ap_t',T)}catch(x){}S.tab=null;await boot();if(r.recovery_code)showRecovery(r.recovery_code);toast('¡Cuenta creada! En Ajustes enciendes lo que necesites.','ok')}
    else if(a=='logout')logout();
    else if(a=='tab')await go(id);
    else if(a=='add'){const p=S.products.find(x=>x.id==id),n=(S.cart[id]||0)+1;if(n>p.stock)return toast('Solo te quedan '+p.stock+' de '+p.name+'.','err');S.cart[id]=n;grid();cartUI()}
    else if(a=='minus'){S.cart[id]--;if(S.cart[id]<1)delete S.cart[id];grid();cartUI()}
    else if(a=='sell')await sell();
    else if(a=='newp')await newP();else if(a=='adj')await adj(id);else if(a=='edit')await edit(id);
    else if(a=='mkorder'){const o=await api('/purchase-orders',{method:'POST',body:{...bb(),supplier_id:id}});S.orders.unshift(o);toast('Pedido creado','ok');vCompras()}
    else if(a=='send'){const r=await api('/purchase-orders/'+id+'/send',{method:'POST'});window.open(r.url,'_blank');const o=S.orders.find(x=>x.id==id);if(o)o.status='sent';vCompras()}
    else if(a=='pdf')await download(await api('/purchase-orders/'+id+'/pdf',{raw:true}),'pedido.pdf');
    else if(a=='recv'){const v=await ask('Recibir pedido',[{k:'due_date',l:'¿Cuándo hay que pagarlo? (opcional)',t:'date'}],'Ya llegó');if(!v)return;await api('/purchase-orders/'+id+'/receive',{method:'POST',body:v.due_date?{due_date:v.due_date}:{}});S.orders=S.orders.filter(x=>x.id!=id);toast('Inventario actualizado','ok');vCompras()}
    else if(a=='newbranch'){const v=await ask('Nueva sucursal',[{k:'name',l:'Nombre de la sucursal'}]);if(!v)return;await api('/branches',{method:'POST',body:{name:v.name}});toast('Sucursal creada','ok');await boot()}
    else if(a=='renbranch'){const v=await ask('Renombrar sucursal',[{k:'name',l:'Nuevo nombre',v:t.dataset.name}]);if(!v)return;await api('/branches/'+id,{method:'PATCH',body:{name:v.name}});toast('Guardado','ok');await boot()}
    else if(a=='offbranch'){const v=await ask('¿Desactivar “'+t.dataset.name+'”?',[],'Desactivar');if(!v)return;await api('/branches/'+id,{method:'PATCH',body:{active:false}});toast('Sucursal desactivada','ok');await boot()}
    else if(a=='newtransfer')await newTransfer();
    else if(a=='matrix')await vMatrix();
    else if(a=='userbranch'){const u=S.users.find(x=>x.id==id);const v=await ask('Sucursales de '+u.name,[{k:'branch_ids',l:'Puede trabajar en',t:'checks',o:S.branches.map(b=>[b.id,b.name]),v:u.branch_ids||[]}]);if(!v)return;await api('/users/'+id+'/branches',{method:'PUT',body:{branch_ids:v.branch_ids}});toast('Guardado','ok');vEquipo()}
    else if(a=='clookup'){S.cinfo=await api('/crm/lookup?phone='+encodeURIComponent(S.cphone||''));cartUI()}
    else if(a=='credeem'){const r=await api('/loyalty/redeem',{method:'POST',body:{customer_id:id}});S.ccode=r.coupon.code;toast('Canje listo: cupón '+r.coupon.code+' de '+mx(r.coupon.value),'ok');S.cinfo=await api('/crm/lookup?phone='+encodeURIComponent(S.cphone||''));cartUI()}
    else if(a=='cseg'){S.cseg=id;await vClientes()}
    else if(a=='cprofile')await cprofile(id);
    else if(a=='cclose'){$('#modal').className='';$('#modal').innerHTML=''}
    else if(a=='cconsent'){const on=t.dataset.v=='1';let note='';if(on){const v=await ask('Registrar permiso de promociones',[{k:'note',l:'¿Cómo lo dio? (ej. lo aceptó en mostrador)'}]);if(!v)return;note=v.note}await api('/crm/customers/'+id+'/consent',{method:'POST',body:{kind:'marketing',value:on,note}});toast('Guardado','ok');await cprofile(id)}
    else if(a=='cexport')await download(await api('/crm/customers/'+id+'/export',{raw:true}),'datos-cliente.json');
    else if(a=='cforget'){const v=await ask('Eliminar los datos de '+t.dataset.name+' (no se puede deshacer)',[],'Eliminar para siempre');if(!v)return;await api('/crm/customers/'+id+'/forget',{method:'POST',body:{confirm:true}});toast('Datos eliminados','ok');$('#modal').className='';$('#modal').innerHTML='';await vClientes()}
    else if(a=='lcfg'){const c=S.lset;const v=await ask('Programa de lealtad',[{k:'mode',l:'¿Cómo se gana?',t:'select',o:[['points','Puntos por lo que compra'],['stamps','Un sello por compra']],v:c.mode},{k:'pesos_per_point',l:'Pesos por cada punto',t:'number',v:c.pesos_per_point},{k:'min_purchase',l:'Compra mínima para un sello',t:'number',v:c.min_purchase},{k:'reward_cost',l:'Puntos o sellos para el premio',t:'number',v:c.reward_cost},{k:'reward_value',l:'Valor del premio ($)',t:'number',v:c.reward_value},{k:'reward_days',l:'Días que vale el cupón',t:'number',v:c.reward_days}]);if(!v)return;await api('/loyalty/settings',{method:'PUT',body:{...v,pesos_per_point:Number(v.pesos_per_point),min_purchase:Number(v.min_purchase),reward_cost:Number(v.reward_cost),reward_value:Number(v.reward_value),reward_days:Number(v.reward_days)}});toast('Guardado','ok');await vLealtad()}
    else if(a=='cpnew'){const v=await ask('Nuevo cupón',[{k:'code',l:'Código (opcional, ej. BIENVENIDA10)'},{k:'kind',l:'Tipo',t:'select',o:[['percent','Porcentaje'],['amount','Monto en pesos']]},{k:'value',l:'Valor',t:'number'},{k:'min_purchase',l:'Compra mínima (opcional)',t:'number'},{k:'valid_to',l:'Vence el (opcional)',t:'date'},{k:'max_uses',l:'Máximo de usos en total (opcional)',t:'number'}]);if(!v)return;await api('/coupons',{method:'POST',body:{code:v.code||undefined,kind:v.kind,value:Number(v.value),min_purchase:Number(v.min_purchase)||0,valid_to:v.valid_to||undefined,max_uses:v.max_uses?Number(v.max_uses):undefined}});toast('Cupón creado','ok');await vLealtad()}
    else if(a=='cptoggle'){await api('/coupons/'+id,{method:'PATCH',body:{active:t.dataset.on!='1'}});await vLealtad()}
    else if(a=='ost'){S.ost=id;await vPedidos()}
    else if(a=='ordnew')await newOrder();
    else if(a=='ostatus'){const to=t.dataset.to;let note;if(to=='cancelled'){const v=await ask('Cancelar el pedido',[{k:'note',l:'Motivo (el cliente lo verá)'}],'Cancelar pedido');if(!v)return;note=v.note}await api('/orders/'+id+'/status',{method:'POST',body:{status:to,note}});toast(to=='confirmed'?'Confirmado: ya se descontó del inventario':'Listo','ok');await vPedidos()}
    else if(a=='shopcfg')await shopCfg();
    else if(a=='copylink'){const u=location.origin+S.shopcfg.path;try{await navigator.clipboard.writeText(u);toast('Enlace copiado','ok')}catch(x){toast(u)}}
    else if(a=='sharelink'){const u=location.origin+S.shopcfg.path;window.open('https://wa.me/?text='+encodeURIComponent('Haz tu pedido en línea y recógelo en la sucursal: '+u),'_blank','noopener')}
    else if(a=='newsup')await newSup();
    else if(a=='newcust')await newCust();else if(a=='abonar')await abonar(id);
    else if(a=='newbill')await newBill();else if(a=='paybill')await payBill(id);
    else if(a=='rep'){S.rep=id;await vRep()}else if(a=='period'){S.period=id;await vRep()}
    else if(a=='dl'){const q=new URLSearchParams({format:id});if(S.rep=='trends'||S.rep=='branches')q.set('period',S.period);await download(await api('/export/'+S.rep+'?'+q,{raw:true}),'reporte-'+S.rep+'.'+id)}
    else if(a=='newuser')await newUser();
    else if(a=='toggleuser'){const u=S.users.find(x=>x.id==id);await api('/users/'+id,{method:'PATCH',body:{active:!u.active}});vEquipo()}
    else if(a=='mod'){await api('/modules/'+id,{method:'PUT',body:{enabled:t.dataset.on!='1'}});const m=await api('/me');S.mods=m.modules;await boot()}
  })});
document.addEventListener('keydown',e=>{if(e.key==='Enter'&&['lg','pn','sb','so','sp','sk'].includes(e.target.id)){const b=document.querySelector('[data-a=login],[data-a=signup]');if(b)b.click()}});
document.addEventListener('input',e=>{const i=e.target.id;
  if(i=='q'){S.q=e.target.value;grid()}
  else if(i=='cph')S.cphone=e.target.value;else if(i=='ccd')S.ccode=e.target.value;
  else if(i=='cq'){S.cq=e.target.value;clearTimeout(S.ct);S.ct=setTimeout(()=>run(async()=>{await vClientes();const x=$('#cq');if(x){x.focus();x.setSelectionRange(x.value.length,x.value.length)}}),350)}});
document.addEventListener('change',e=>{if(e.target.id=='brsel'){S.branch=e.target.value;S.cart={};run(()=>VIEWS[S.tab]())}if(e.target.id=='pay'){S.pay=e.target.value;cartUI()}if(e.target.id=='cust')S.cust=e.target.value});
window.addEventListener('DOMContentLoaded',()=>{if(T)run(boot).then(()=>{if(!$('#main'))loginScreen()});else loginScreen()});
