/* Mi cuenta, recuperación de PIN y código de recuperación (U9). Se carga después del panel principal. */
const showRecovery=(code,title)=>{
  const m=$('#modal');
  m.innerHTML='<div class="box"><h2>'+esc(title||'Guarda tu código de recuperación')+'</h2><p>Si algún día olvidas tu PIN, este código es la única forma de volver a entrar a tu cuenta de dueño. <b>No se vuelve a mostrar.</b> Anótalo en papel o guárdalo en un lugar seguro.</p><div class="card center"><div class="code" style="font-size:26px;letter-spacing:2px">'+esc(code)+'</div></div><div class="two"><button class="s" id="rcopy">Copiar</button><button id="rok">Ya lo guardé</button></div></div>';
  m.className='on';
  $('#rcopy').onclick=async()=>{try{await navigator.clipboard.writeText(code);toast('Copiado','ok')}catch(x){toast('Cópialo a mano: '+code)}};
  $('#rok').onclick=()=>{m.className='';m.innerHTML=''}};
const passwordField=(id,label,ac)=>'<label>'+label+'<input id="'+id+'" type="password" inputmode="numeric" autocomplete="'+(ac||'off')+'"></label>';
async function vCuenta(){
  const own=S.me.role=='owner',br=S.branches.length?S.branches.map(b=>esc(b.name)).join(', '):'';
  $('#main').innerHTML='<h2>Mi cuenta</h2><div class="card"><b>'+esc(S.me.name)+'</b><br><small>'+ROLE[S.me.role]+(br?' · Sucursales: '+br:'')+'</small></div>'
   +'<div class="card"><h3>Cambiar mi PIN</h3><p class="mu">Usa de 6 a 8 números que no sean obvios. Al cambiarlo se cierran tus sesiones en otros dispositivos.</p>'
   +passwordField('pcur','PIN actual','current-password')+passwordField('pnew','PIN nuevo','new-password')+passwordField('pnew2','Repite el PIN nuevo','new-password')
   +'<button class="w" style="margin-top:14px" data-a="chpin">Cambiar PIN</button></div>'
   +'<div class="card"><h3>Cerrar mis otras sesiones</h3><p class="mu">Si usaste otro celular o computadora y quieres asegurarte de que nadie más tenga tu sesión abierta.</p><button class="s w" data-a="revoke">Cerrar sesión en todos los demás dispositivos</button></div>'
   +(own?'<div class="card"><h3>Código de recuperación</h3><p class="mu">'+(S.me.recovery_set?'Ya tienes uno. Si lo perdiste, genera uno nuevo (el anterior dejará de servir).':'Todavía no tienes uno.')+'</p><button class="s w" data-a="newrec">Generar código nuevo</button></div>':'')}
Object.assign(ACT,{
  async chpin(){
    const c=$('#pcur').value,n=$('#pnew').value;
    if(n!==$('#pnew2').value)return toast('Los dos PIN nuevos no coinciden.','err');
    const r=await api('/me/pin',{method:'POST',body:{current_pin:c,new_pin:n}});
    T=r.token;try{sessionStorage.setItem('ap_t',T)}catch(x){}
    toast('PIN cambiado. Se cerraron tus otras sesiones.','ok');await vCuenta()},
  async revoke(){
    const r=await api('/me/sessions/revoke',{method:'POST'});T=r.token;try{sessionStorage.setItem('ap_t',T)}catch(x){}
    toast('Listo: las demás sesiones se cerraron.','ok')},
  async newrec(){
    const v=await ask('Código de recuperación nuevo',[{k:'pin',l:'Escribe tu PIN para confirmar',t:'password'}],'Generar');if(!v)return;
    const r=await api('/me/recovery-code',{method:'POST',body:{pin:v.pin}});S.me.recovery_set=true;showRecovery(r.recovery_code,'Tu código nuevo')},
  async goRecover(){
    $('#app').innerHTML='<main class="auth"><div class="brand"><span class="logo">A</span>AutomatizaPyme</div><h2>Recuperar mi cuenta</h2><p class="mu">Solo para el dueño. Necesitas el código de recuperación que te dimos al crear tu cuenta.</p><div class="card"><label>Teléfono o correo<input id="rl" autocomplete="username"></label><label>Código de recuperación<input id="rc" placeholder="XXXX-XXXX-XXXX" autocapitalize="characters"></label>'+passwordField('rp','PIN nuevo (6 a 8 números)','new-password')+'<button class="w" style="margin-top:16px" data-a="recover">Cambiar mi PIN</button><button class="g w" data-a="goLogin">Volver</button></div></main>'},
  async recover(){
    const r=await api('/auth/recover',{method:'POST',body:{login:$('#rl').value.trim(),code:$('#rc').value,new_pin:$('#rp').value}});
    T=r.token;try{sessionStorage.setItem('ap_t',T)}catch(x){}S.tab=null;await boot();
    showRecovery(r.recovery_code,'PIN cambiado. Este es tu código nuevo')},
  async resetpin(t,id){
    const u=S.users.find(x=>x.id==id);
    const v=await ask('Nuevo PIN para '+u.name,[{k:'pin',l:'PIN nuevo (6 a 8 números)',t:'password'}],'Restablecer');if(!v)return;
    await api('/users/'+id+'/pin',{method:'PUT',body:{pin:v.pin}});toast('Listo. Dile su PIN nuevo; sus sesiones anteriores se cerraron.','ok')}});
VIEWS.cuenta=vCuenta;
