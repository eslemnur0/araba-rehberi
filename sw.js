// Önce internet, yoksa telefondaki kopya
const A='araba';
addEventListener('install',e=>{skipWaiting();e.waitUntil(caches.open(A).then(c=>c.addAll(['./','v.json','foto.json','ariza.json','y-b500.woff2','y-b500x.woff2','y-b700.woff2','y-b700x.woff2','y-d600.woff2','y-d600x.woff2','y-d700.woff2','y-d700x.woff2'])))});
addEventListener('activate',e=>e.waitUntil(clients.claim()));
addEventListener('fetch',e=>{if(e.request.method!=='GET'||new URL(e.request.url).origin!==location.origin)return;e.respondWith(fetch(e.request).then(r=>{if(r.ok){const k=r.clone();e.waitUntil(caches.open(A).then(c=>c.put(e.request,k)))}return r}).catch(()=>caches.match(e.request,{ignoreSearch:true})))});
