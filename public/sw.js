const CACHE='wengao-v2';
const ASSETS=[
    './',
    'manifest.webmanifest',
    'sw.js',
    'logo.svg',
    'logo-mark.svg',
    'icon-192.png',
    'icon-512.png',
    'icon-maskable-512.png',
    'apple-touch-icon.png',
    'favicon.ico'
];
const ASSET_PATHS=new Set(ASSETS.map(a=>a==='./'?'/':'/'+a));

function networkFirst(request){
    return fetch(request).then(resp=>{
        if(resp.ok){const cp=resp.clone();caches.open(CACHE).then(c=>c.put(request,cp));}
        return resp;
    }).catch(async()=>await caches.match(request)||await caches.match('/')||Response.error());
}

function cacheFirst(request){
    return caches.match(request).then(r=>r||fetch(request).then(resp=>{
        if(resp.ok){const cp=resp.clone();caches.open(CACHE).then(c=>c.put(request,cp));}
        return resp;
    }).catch(()=>r||Response.error()));
}

self.addEventListener('install',e=>{e.waitUntil(caches.open(CACHE).then(c=>c.addAll(ASSETS)).then(()=>self.skipWaiting()));});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));});
self.addEventListener('fetch',e=>{
    const request=e.request;
    if(request.method!=='GET')return;
    const url=new URL(request.url);
    if(url.origin!==self.location.origin)return;
    // Next 构建产物与页面导航必须网络优先，避免重启/部署后旧 chunk 与新 RSC 错配。
    if(request.mode==='navigate'||url.pathname.startsWith('/_next/')){
        e.respondWith(networkFirst(request));
        return;
    }
    // 只缓存品牌静态资产；API / RSC 一律走网络，不写缓存。
    if(ASSET_PATHS.has(url.pathname)){
        e.respondWith(cacheFirst(request));
        return;
    }
    e.respondWith(fetch(request).catch(()=>Response.error()));
});
