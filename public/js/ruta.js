/* Ruta en la dirección (#/pestaña): recargar conserva la pantalla y Atrás/Adelante funcionan. */
window.addEventListener('popstate',()=>{const t=location.hash.replace(/^#\//,'');if(S.me&&t&&t!==S.tab){clearInterval(S.poll);S.tab=t;run(boot)}});
Object.assign(ACT,{retry:()=>boot()});
