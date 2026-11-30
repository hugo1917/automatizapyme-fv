/* Gráficas SVG sin dependencias (Entrega C). Cada una lleva su descripción para lectores de pantalla. */
const CH={
  nice(max){if(max<=0)return 1;const p=Math.pow(10,Math.floor(Math.log10(max))),n=max/p;return(n<=1?1:n<=2?2:n<=5?5:10)*p},
  short(v){return v>=1e6?(v/1e6).toFixed(1)+' M':v>=1e3?(v/1e3).toFixed(v>=1e4?0:1)+' mil':String(Math.round(v))},
  /* línea (o área) con serie opcional de banda [{lo,hi}] */
  line(pts,{w=640,h=200,label='Gráfica',band=null,fmt=v=>CH.short(v)}={}){
    if(!pts.length)return'<p class="mu">Sin datos en este periodo.</p>';
    const L=44,B=26,T=10,R=10,max=CH.nice(Math.max(...pts.map(p=>p.v),...(band||[]).map(b=>b.hi),1)),iw=w-L-R,ih=h-T-B,
      x=i=>L+(pts.length==1?iw/2:i*iw/(pts.length-1)),y=v=>T+ih-(v/max)*ih;
    const grid=[0,.5,1].map(f=>{const yy=T+ih-f*ih;return'<line x1="'+L+'" x2="'+(w-R)+'" y1="'+yy+'" y2="'+yy+'" stroke="var(--bd)"/><text x="'+(L-6)+'" y="'+(yy+4)+'" text-anchor="end" font-size="11" fill="var(--mu)">'+fmt(max*f)+'</text>'}).join('');
    const step=Math.ceil(pts.length/6),xl=pts.map((p,i)=>i%step==0?'<text x="'+x(i)+'" y="'+(h-6)+'" text-anchor="middle" font-size="11" fill="var(--mu)">'+esc(p.l)+'</text>':'').join('');
    const bd=band?'<path d="M'+band.map((b,i)=>x(i)+' '+y(b.hi)).join(' L')+' L'+band.slice().reverse().map((b,i)=>x(band.length-1-i)+' '+y(b.lo)).join(' L')+' Z" fill="var(--prs)"/>':'';
    const d=pts.map((p,i)=>(i?'L':'M')+x(i)+' '+y(p.v)).join(' ');
    return'<svg viewBox="0 0 '+w+' '+h+'" width="100%" role="img" aria-label="'+esc(label)+'">'+grid+xl+bd+'<path d="'+d+'" fill="none" stroke="var(--pr)" stroke-width="2.5" stroke-linejoin="round"/>'+pts.map((p,i)=>'<circle cx="'+x(i)+'" cy="'+y(p.v)+'" r="3.5" fill="var(--pr)"><title>'+esc(p.l)+': '+fmt(p.v)+'</title></circle>').join('')+'</svg>'},
  /* barras verticales */
  bars(items,{w=640,h=180,label='Gráfica',fmt=v=>CH.short(v)}={}){
    if(!items.length||!items.some(i=>i.v>0))return'<p class="mu">Sin datos en este periodo.</p>';
    const L=44,B=26,T=10,R=6,max=CH.nice(Math.max(...items.map(i=>i.v))),iw=w-L-R,ih=h-T-B,bw=iw/items.length;
    return'<svg viewBox="0 0 '+w+' '+h+'" width="100%" role="img" aria-label="'+esc(label)+'">'+[0,.5,1].map(f=>{const yy=T+ih-f*ih;return'<line x1="'+L+'" x2="'+(w-R)+'" y1="'+yy+'" y2="'+yy+'" stroke="var(--bd)"/><text x="'+(L-6)+'" y="'+(yy+4)+'" text-anchor="end" font-size="11" fill="var(--mu)">'+fmt(max*f)+'</text>'}).join('')
     +items.map((it,i)=>{const bh=(it.v/max)*ih;return'<rect x="'+(L+i*bw+bw*.15)+'" y="'+(T+ih-bh)+'" width="'+bw*.7+'" height="'+Math.max(bh,0)+'" rx="3" fill="var(--pr)"><title>'+esc(it.l)+': '+fmt(it.v)+'</title></rect>'+((items.length<=12||i%2==0)?'<text x="'+(L+i*bw+bw/2)+'" y="'+(h-8)+'" text-anchor="middle" font-size="11" fill="var(--mu)">'+esc(it.l)+'</text>':'')}).join('')+'</svg>'},
  /* barra de avance (meta) */
  progress(pct,label){const p=Math.max(0,Math.min(100,pct||0));return'<div role="progressbar" aria-valuenow="'+Math.round(p)+'" aria-valuemin="0" aria-valuemax="100" aria-label="'+esc(label||'Avance')+'" style="background:var(--prs);border-radius:99px;height:12px;overflow:hidden"><div style="width:'+p+'%;height:100%;background:'+(pct>=100?'var(--ok)':'var(--pr)')+'"></div></div>'},
  /* barras horizontales con etiqueta */
  hbars(items,{fmt=v=>CH.short(v)}={}){const max=Math.max(...items.map(i=>i.v),1);return items.map(i=>'<div style="margin:6px 0"><div class="row"><span class="f">'+esc(i.l)+'</span><b>'+fmt(i.v)+'</b></div><div style="background:var(--prs);border-radius:6px;height:8px"><div style="width:'+(Math.max(i.v,0)/max*100)+'%;height:100%;background:var(--pr);border-radius:6px"></div></div></div>').join('')}
};
