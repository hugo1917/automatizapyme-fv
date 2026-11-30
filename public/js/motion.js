/* Movimiento (v3.6): indicador deslizante del menú, ondas en botones, números que suben, gráficas que se dibujan y confeti al vender. */
(()=>{
const reduce=matchMedia('(prefers-reduced-motion:reduce)').matches;
let prev=null;
function placeNav(){}
function count(el){
  const txt=el.textContent.trim(),m=/^(\$)?(-?[\d,]+(?:\.\d+)?)(%)?$/.exec(txt);if(!m||reduce)return;
  const target=parseFloat(m[2].replace(/,/g,'')),dec=(m[2].split('.')[1]||'').length,fmt=new Intl.NumberFormat('es-MX',{minimumFractionDigits:dec,maximumFractionDigits:dec});
  const t0=performance.now(),D=700;
  (function f(t){const k=Math.min(1,(t-t0)/D),e=1-Math.pow(1-k,3);el.textContent=(m[1]||'')+fmt.format(target*e)+(m[3]||'');if(k<1)requestAnimationFrame(f);else el.textContent=txt})(t0)}
let pend=false;
function scan(){
  pend=false;placeNav();
  document.querySelectorAll('.kpiv:not([data-m])').forEach(e=>{e.dataset.m='1';count(e)});
  document.querySelectorAll('svg[role=img] path[fill=none]:not([pathLength])').forEach(p=>p.setAttribute('pathLength','1'))}
new MutationObserver(()=>{if(!pend){pend=true;requestAnimationFrame(scan)}}).observe(document.getElementById('app'),{childList:true,subtree:true});
document.addEventListener('pointerdown',e=>{
  if(reduce)return;const b=e.target.closest('button');if(!b||b.disabled)return;
  const r=b.getBoundingClientRect(),s=Math.max(r.width,r.height),x=document.createElement('span');
  x.className='ripple';x.setAttribute('aria-hidden','true');x.style.cssText='width:'+s+'px;height:'+s+'px;left:'+(e.clientX-r.left-s/2)+'px;top:'+(e.clientY-r.top-s/2)+'px';
  b.appendChild(x);setTimeout(()=>x.remove(),650)},{passive:true});
function burst(){
  if(reduce)return;const t=document.getElementById('toast').getBoundingClientRect(),cx=innerWidth/2,cy=t.bottom,cols=['#3B6CF6','#12B5A6','#F5B83D','#E8590C','#12805C'];
  for(let i=0;i<22;i++){const c=document.createElement('i');c.className='confetti';const a=Math.PI*(.15+Math.random()*.7),v=90+Math.random()*170;
    c.style.cssText='left:'+cx+'px;top:'+cy+'px;background:'+cols[i%5]+';--dx:'+Math.cos(a)*v*(Math.random()<.5?-1:1)+'px;--dy:'+(Math.sin(a)*v+40)+'px;--rot:'+(Math.random()*540-270)+'deg';
    c.setAttribute('aria-hidden','true');document.body.appendChild(c);setTimeout(()=>c.remove(),1000)}}
let last='';
new MutationObserver(()=>{const t=document.getElementById('toast');if(t.classList.contains('show')&&/Vendiste/.test(t.textContent)&&!/Sin internet/.test(t.textContent)){burst()}last=t.classList.contains('show')?t.textContent:''}).observe(document.getElementById('toast'),{attributes:true,attributeFilter:['class']});
})();
