/* Campañas de WhatsApp (U1): plantillas, asistente de 4 pasos, medición y ajustes. Solo dueño, módulo "campaigns". */
const SEG={new:'Nuevos',frequent:'Frecuentes',occasional:'Ocasionales',at_risk:'En riesgo de perderse',lost:'Perdidos',prospect:'Sin compras'};
const VARS=[['customer_name','Nombre del cliente'],['shop_name','Nombre de tu negocio'],['coupon_code','Código del cupón'],['coupon_value','Valor del cupón']];
const CST={draft:'Borrador',scheduled:'Programada',sending:'Enviándose',done:'Terminada',cancelled:'Cancelada'};
const TST={draft:['Falta aprobar en Meta','l'],approved:['Aprobada',''],rejected:['Rechazada por Meta','l'],paused:['Pausada por Meta','l']};
const fdt=d=>d?new Date(d).toLocaleString('es-MX',{dateStyle:'medium',timeStyle:'short'}):'';
const W0=()=>({step:1,name:'',template_id:'',coupon_id:'',segments:[],holdout:10,when:'now',at:'',prev:null});
S.cm=S.cm||'camp';S.w=S.w||W0();

async function vCampanas(){
  const sub=[['camp','Campañas'],['new','Nueva campaña'],['tpl','Plantillas'],['set','Ajustes']];
  const bar='<h2>Campañas de WhatsApp</h2><div class="otabs">'+sub.map(x=>'<button class="'+(S.cm==x[0]?'':'s ')+'sm" data-a="cm" data-id="'+x[0]+'">'+x[1]+'</button>').join('')+'</div>';
  $('#main').innerHTML=bar+'<div id="cmb"></div>';
  const f={camp:cList,new:cWizard,tpl:cTpls,set:cSet,det:cDet}[S.cm]||cList;await f()}
const CB=h=>{$('#cmb').innerHTML=h};

/* ---- Lista ---- */
async function cList(){
  const L=S.camps=await api('/campaigns');
  CB((L.length?L.map(c=>'<div class="card"><div class="row"><h3 class="f">'+esc(c.name)+'</h3><span class="chip'+(['cancelled'].includes(c.status)?' l':'')+'">'+CST[c.status]+'</span></div><small>'+esc(c.template)+' · '+c.segments.map(s=>SEG[s]).join(', ')+(c.scheduled_at&&c.status=='scheduled'?' · sale '+fdt(c.scheduled_at):'')+'</small><div class="row" style="margin-top:8px"><small class="f">Enviados '+c.sent+(c.pending?' · faltan '+c.pending:'')+(c.failed?' · fallidos '+c.failed:'')+'</small><button class="s sm" data-a="cdet" data-id="'+c.id+'">Ver detalle</button></div></div>').join(''):'<div class="card"><b>Aún no has enviado campañas.</b><p class="mu">Con una campaña le escribes por WhatsApp a quienes ya aceptaron promociones, por ejemplo a los clientes que llevan tiempo sin venir.</p><button data-a="cm" data-id="new">Crear mi primera campaña</button></div>'))}

/* ---- Detalle y medición ---- */
async function cDet(){
  const d=S.cdet=await api('/campaigns/'+S.cid),s=d.stats,pc=(a,b)=>b?Math.round(a*100/b)+'%':'—';
  const card=(l,v,x)=>'<div class="card" style="margin:0"><small>'+l+'</small><h2 style="margin:0">'+v+'</h2>'+(x?'<small>'+x+'</small>':'')+'</div>';
  let h='<button class="g sm" data-a="cm" data-id="camp">← Volver</button><div class="row"><h2 class="f" style="margin:0">'+esc(d.name)+'</h2><span class="chip">'+CST[d.status]+'</span></div><p class="mu">'+esc(d.template)+' · '+d.segments.map(x=>SEG[x]).join(', ')+(d.started_at?' · empezó '+fdt(d.started_at):'')+'</p>';
  if(d.note)h+='<div class="card al">'+esc(d.note)+'</div>';
  h+='<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:10px;margin-bottom:12px">'+card('Enviados',s.sent)+card('Entregados',s.delivered,pc(s.delivered,s.sent))+card('Leídos',s.read,pc(s.read,s.sent))+card('Respondieron',s.replied,pc(s.replied,s.sent))+card('Pidieron baja',s.opt_outs??0)+card('Fallidos',s.failed)+'</div>';
  if(s.pending)h+='<div class="card">Faltan por enviar <b>'+s.pending+'</b>. Los mensajes salen solo de 9:00 a 20:59 y respetando tu tope diario.</div>';
  if(s.messaged){
    h+='<div class="card"><h3>¿Regresaron?</h3><p>En los '+s.attribution_days+' días después de empezar, compraron <b>'+s.messaged.returned+' de '+s.messaged.n+'</b> ('+s.messaged.rate+'%) de quienes recibieron el mensaje'+(s.control.n?' y <b>'+s.control.returned+' de '+s.control.n+'</b> ('+s.control.rate+'%) del grupo al que no se le escribió':'')+'.</p>';
    if(s.control.n)h+='<p>Diferencia: <b>'+(s.lift_points>0?'+':'')+s.lift_points+' puntos</b>.</p>';
    if(!s.control.n)h+='<p class="mu">Nadie quedó en el grupo de control (el 0% o pocas personas), así que no puedo saber cuántos habrían regresado sin el mensaje.</p>';
    else if(!s.reliable)h+='<div class="card al" style="box-shadow:none">Son pocas personas (se recomiendan al menos 30 en cada grupo): la diferencia puede ser casualidad. Tómala como pista, no como resultado.</div>';
    if(!s.window_closed)h+='<div class="card al" style="box-shadow:none">Medición parcial: todavía no pasan los '+s.attribution_days+' días. Los números pueden subir.</div>';
    if(s.coupon)h+='<p>Cupón usado <b>'+s.coupon.uses+'</b> vez/veces · descuentos por <b>'+mx(s.coupon.discount)+'</b>.</p>';
    h+='<small>Son estimaciones: una compra puede tener otras causas además de este mensaje.</small></div>'}
  if(d.status=='draft')h+='<button class="w" data-a="clanzar" data-id="'+d.id+'">Lanzar ahora</button>';
  if(['draft','scheduled','sending'].includes(d.status))h+='<button class="s w" data-a="ccancel" data-id="'+d.id+'">Cancelar campaña</button>';
  CB(h)}

/* ---- Plantillas ---- */
async function cTpls(){
  const L=S.tpls=await api('/whatsapp/templates');
  CB('<p class="mu">WhatsApp solo permite escribir primero con mensajes que Meta ya aprobó. Crea aquí el texto, envíalo a aprobar en tu cuenta de WhatsApp Business y, cuando Meta lo apruebe, márcalo como aprobado.</p><button class="s w" data-a="tnew">+ Plantilla</button>'+(L.length?L.map(t=>'<div class="card"><div class="row"><h3 class="f">'+esc(t.name)+'</h3><span class="chip'+(TST[t.status][1]?' '+TST[t.status][1]:'')+'">'+TST[t.status][0]+'</span></div><p style="margin:8px 0;white-space:pre-wrap">'+esc(t.body)+'</p>'+(t.reject_reason?'<small>Motivo: '+esc(t.reject_reason)+'</small><br>':'')+'<small>Nombre técnico para Meta: '+esc(t.meta_name)+'</small><div class="obtns">'+(t.status!='approved'?'<button class="sm" data-a="tok" data-id="'+t.id+'">Marcar como aprobada</button>':'')+'<button class="s sm" data-a="ttest" data-id="'+t.id+'">Enviarme una prueba</button><button class="s sm" data-a="tedit" data-id="'+t.id+'">Editar</button></div></div>').join(''):'<div class="card">Todavía no tienes plantillas.</div>'))}
function tplModal(t){
  const m=$('#modal'),cat=t?t.category:'marketing';
  m.innerHTML='<div class="box"><h2>'+(t?'Editar plantilla':'Nueva plantilla')+'</h2><label>Nombre (solo para ti)<input id="tn" value="'+esc(t?t.name:'')+'"></label><label>Tipo<select id="tc"><option value="marketing"'+(cat=='marketing'?' selected':'')+'>Promoción</option><option value="utility"'+(cat=='utility'?' selected':'')+'>Aviso</option></select></label><label>Mensaje (escribe {{1}}, {{2}}… donde va cada dato)<textarea id="tb" rows="5" style="width:100%;padding:10px 14px;border-radius:12px;border:1px solid var(--bd);font:inherit;margin-top:6px">'+esc(t?t.body:'Hola {{1}}, en {{2}} te extrañamos. Responde BAJA para no recibir más mensajes.')+'</textarea></label><div id="tv"></div><b style="font-size:14px;display:block;margin-top:12px">Así lo verá el cliente</b><div class="card" id="tp" style="background:#E8F5E9;white-space:pre-wrap;margin-top:6px"></div><small>Las promociones deben incluir cómo darse de baja (por ejemplo, “Responde BAJA”).</small><div class="two"><button class="s" id="mx">Cancelar</button><button id="mo">Guardar</button></div></div>';
  m.className='on';
  const sample={customer_name:'Lupita',shop_name:S.me?'Tu negocio':'',coupon_code:'EJEMPLO10',coupon_value:'10%'};
  const draw=()=>{
    const body=$('#tb').value,n=Math.min(4,(body.match(/\{\{\d+\}\}/g)||[]).length),cur=[...m.querySelectorAll('[data-v]')].map(x=>x.value);
    $('#tv').innerHTML=Array.from({length:n},(_,i)=>'<label>Dato {{'+(i+1)+'}}<select data-v="'+i+'">'+VARS.map(v=>'<option value="'+v[0]+'"'+((cur[i]||(t&&t.variables[i])||VARS[Math.min(i,3)][0])==v[0]?' selected':'')+'>'+v[1]+'</option>').join('')+'</select></label>').join('');
    const vs=[...m.querySelectorAll('[data-v]')].map(x=>x.value);
    $('#tp').textContent=body.replace(/\{\{(\d+)\}\}/g,(_,k)=>sample[vs[k-1]]||'…')};
  m.oninput=draw;m.onchange=draw;draw();
  return new Promise(res=>{
    const close=v=>{m.className='';m.innerHTML='';m.oninput=m.onchange=null;res(v)};
    $('#mx').onclick=()=>close(null);
    $('#mo').onclick=()=>close({name:$('#tn').value,category:$('#tc').value,body:$('#tb').value,variables:[...m.querySelectorAll('[data-v]')].map(x=>x.value)})})}

/* ---- Asistente ---- */
async function cWizard(){
  const w=S.w;
  if(!S.tplsOk){S.tpls=await api('/whatsapp/templates');try{S.coups=(await api('/coupons')).filter(c=>c.active!==false)}catch(e){S.coups=[]}S.tplsOk=1}
  const ok=S.tpls.filter(t=>t.status=='approved'),tpl=S.tpls.find(t=>t.id==w.template_id),needC=tpl&&tpl.variables.some(v=>v.startsWith('coupon_'));
  const steps=['Qué enviar','A quién','Revisar','Enviar'],head='<div class="row" style="margin-bottom:10px">'+steps.map((x,i)=>'<span class="chip" style="'+(i+1==w.step?'':'background:#EEF1F6;color:#667085')+'">'+(i+1)+'. '+x+'</span>').join('')+'</div>';
  let h='';
  if(w.step==1){
    h=ok.length?'<div class="card"><label>Nombre de la campaña<input data-w="name" value="'+esc(w.name)+'" placeholder="Ej. Te extrañamos de noviembre"></label><label>Plantilla aprobada<select data-w="template_id"><option value="">Elige una</option>'+ok.map(t=>'<option value="'+t.id+'"'+(t.id==w.template_id?' selected':'')+'>'+esc(t.name)+'</option>').join('')+'</select></label>'+(tpl?'<p class="mu" style="white-space:pre-wrap;margin-top:10px">'+esc(tpl.body)+'</p>':'')+(needC?'<label>Cupón que se menciona<select data-w="coupon_id"><option value="">Elige un cupón</option>'+S.coups.map(c=>'<option value="'+c.id+'"'+(c.id==w.coupon_id?' selected':'')+'>'+esc(c.code)+'</option>').join('')+'</select></label>'+(S.coups.length?'':'<small>No tienes cupones: créalos en Lealtad.</small>'):'')+'</div>'
      :'<div class="card al">Primero necesitas una plantilla aprobada por Meta.</div><button data-a="cm" data-id="tpl">Ir a Plantillas</button>';
    if(ok.length)h+='<button class="w" data-a="wnext">Siguiente</button>'}
  else if(w.step==2){
    h='<div class="card"><b>¿A quiénes les escribes?</b><p class="mu">Solo recibirán mensaje quienes aceptaron promociones.</p>'+Object.entries(SEG).map(([k,v])=>'<label class="chk"><input type="checkbox" data-w="seg" value="'+k+'"'+(w.segments.includes(k)?' checked':'')+'>'+v+'</label>').join('')+'<label style="margin-top:16px">Grupo de control: % al que NO se le escribe (0 a 50)<input data-w="holdout" type="number" min="0" max="50" value="'+w.holdout+'"></label><small>Sirve para medir si la campaña de verdad hizo regresar gente. Se recomienda 10%.</small></div><div class="two"><button class="s" data-a="wback">Atrás</button><button data-a="wnext">Siguiente</button></div>'}
  else if(w.step==3){
    const p=w.prev;
    h=p?'<div class="card"><h3>Esto va a pasar</h3><p>Escribirás a <b>'+p.will_send+'</b> persona(s)'+(p.holdout?' y dejarás <b>'+p.holdout+'</b> como grupo de control':'')+'.'+(p.days_needed>1?' Por tu tope de '+p.daily_cap+' mensajes al día tardará <b>'+p.days_needed+' días</b>.':'')+'</p><small>De '+p.in_segments+' en esos grupos: '+p.excluded.no_consent+' no aceptaron promociones, '+p.excluded.no_phone+' sin teléfono, '+p.excluded.recent+' recibieron mensaje hace poco.</small></div><h3>Así se verán 3 mensajes</h3>'+p.samples.map(x=>'<div class="card" style="background:#E8F5E9;white-space:pre-wrap">'+esc(x.text)+'</div>').join('')+'<div class="two"><button class="s" data-a="wback">Atrás</button><button data-a="wnext"'+(p.will_send?'':' disabled')+'>Siguiente</button></div>':'<div class="card">Calculando…</div>'}
  else{
    const p=w.prev;
    h='<div class="card"><h3>Confirmar</h3><p><b>'+esc(w.name)+'</b> · '+p.will_send+' mensaje(s).</p><label class="chk"><input type="radio" name="when" data-w="when" value="now"'+(w.when=='now'?' checked':'')+'>Enviar ahora</label><label class="chk"><input type="radio" name="when" data-w="when" value="later"'+(w.when=='later'?' checked':'')+'>Programar</label>'+(w.when=='later'?'<label>Fecha y hora<input data-w="at" type="datetime-local" value="'+esc(w.at)+'"></label>':'')+'<small style="display:block;margin-top:10px">Los mensajes solo salen de 9:00 a 20:59 (hora de México). Una vez enviados, no se pueden recuperar.</small></div><div class="two"><button class="s" data-a="wback">Atrás</button><button class="ok" data-a="wgo">'+(w.when=='later'?'Programar campaña':'Enviar campaña')+'</button></div>'}
  CB(head+h)}
async function wPrev(){const w=S.w;w.prev=await api('/campaigns/preview',{method:'POST',body:{template_id:w.template_id,coupon_id:w.coupon_id||undefined,segments:w.segments,holdout_pct:Number(w.holdout)}})}

/* ---- Ajustes ---- */
async function cSet(){
  const c=await api('/campaigns/settings');
  CB('<div class="card"><label>Máximo de mensajes por día<input id="cs1" type="number" min="1" value="'+c.daily_cap+'"></label><small>Protege la reputación de tu número de WhatsApp: si es nuevo, empieza con pocos.</small><label>Días mínimos entre mensajes a la misma persona<input id="cs2" type="number" min="0" value="'+c.frequency_days+'"></label><button class="w" style="margin-top:14px" data-a="cssave">Guardar</button></div>')}

Object.assign(ACT,{
  async cm(t,id){S.cm=id;if(id=='new'){S.w=W0();S.tplsOk=0}await vCampanas()},
  async cdet(t,id){S.cid=id;S.cm='det';await vCampanas()},
  async ccancel(t,id){const v=await ask('¿Cancelar esta campaña? Lo que no se haya enviado ya no saldrá.',[],'Sí, cancelar');if(!v)return;const r=await api('/campaigns/'+id+'/cancel',{method:'POST'});toast('Cancelada. '+r.not_sent+' mensaje(s) no se enviarán.','ok');await cDet()},
  async tnew(){const v=await tplModal();if(!v)return;await api('/whatsapp/templates',{method:'POST',body:v});toast('Plantilla guardada. Envíala a aprobar en Meta.','ok');await cTpls()},
  async tedit(t,id){const x=S.tpls.find(y=>y.id==id),v=await tplModal(x);if(!v)return;await api('/whatsapp/templates/'+id,{method:'PATCH',body:v});toast('Guardado'+(x.status!=v.status&&x.body!=v.body?'. Meta tiene que aprobarla de nuevo.':''),'ok');await cTpls()},
  async tok(t,id){const v=await ask('¿Meta ya aprobó esta plantilla?',[],'Sí, ya está aprobada');if(!v)return;await api('/whatsapp/templates/'+id,{method:'PATCH',body:{status:'approved'}});toast('Lista para usarse en campañas','ok');await cTpls()},
  async ttest(t,id){const r=await api('/whatsapp/templates/'+id+'/test',{method:'POST'});toast('Te la mandé al '+r.to,'ok')},
  async wnext(){
    const w=S.w;
    if(w.step==1){if(w.name.trim().length<3)return toast('Ponle un nombre a la campaña.','err');if(!w.template_id)return toast('Elige una plantilla.','err');const tp=S.tpls.find(x=>x.id==w.template_id);if(tp.variables.some(v=>v.startsWith('coupon_'))&&!w.coupon_id)return toast('Elige el cupón que menciona la plantilla.','err')}
    if(w.step==2){if(!w.segments.length)return toast('Elige al menos un grupo.','err');if(!(w.holdout>=0&&w.holdout<=50))return toast('El grupo de control va de 0 a 50.','err');w.prev=null;w.step=3;await cWizard();await wPrev();return cWizard()}
    w.step++;await cWizard()},
  async wback(){S.w.step--;await cWizard()},
  async wgo(){
    const w=S.w;let at;
    if(w.when=='later'){if(!w.at)return toast('Elige la fecha y hora.','err');at=new Date(w.at).toISOString()}
    const c=await api('/campaigns',{method:'POST',body:{name:w.name,template_id:w.template_id,coupon_id:w.coupon_id||undefined,segments:w.segments,holdout_pct:Number(w.holdout)}});
    const v=await ask(w.when=='later'?'¿Programar para '+fdt(at)+'?':'¿Enviar ahora a '+w.prev.will_send+' persona(s)?',[],w.when=='later'?'Programar':'Enviar');
    if(!v){S.cid=c.id;S.cm='det';return vCampanas()}   // queda como borrador, se puede lanzar después desde el detalle
    const r=await api('/campaigns/'+c.id+'/launch',{method:'POST',body:at?{schedule_at:at}:{}});
    toast(r.status=='scheduled'?'Campaña programada':'¡Campaña en marcha! Los mensajes salen en el horario permitido.','ok');S.w=W0();S.cid=c.id;S.cm='det';await vCampanas()},
  async cssave(){const r=await api('/campaigns/settings',{method:'PUT',body:{daily_cap:Number($('#cs1').value),frequency_days:Number($('#cs2').value)}});toast('Guardado','ok')},
  async clanzar(t,id){const r=await api('/campaigns/'+id+'/launch',{method:'POST'});toast('Campaña en marcha','ok');await cDet()}});
document.addEventListener('input',e=>{const k=e.target.dataset&&e.target.dataset.w;if(!k||!S.w)return;
  if(k=='seg')S.w.segments=[...document.querySelectorAll('[data-w=seg]:checked')].map(x=>x.value);
  else if(k=='when')S.w.when=e.target.value,run(cWizard);
  else S.w[k]=e.target.value});
document.addEventListener('change',e=>{if(e.target.dataset&&e.target.dataset.w=='template_id')run(cWizard)});
VIEWS.campanas=vCampanas;
