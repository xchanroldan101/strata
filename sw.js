/* Strata service worker: keeps the app itself on the phone so it opens offline.
   It never touches price requests (other websites) and never stores your portfolios. */
var CACHE='strata-6695e764fd';
var SHELL=['./','index.html','privacy.html','manifest.webmanifest','icons/icon-192-v4.png','icons/icon-512-v4.png','icons/icon-maskable-512-v4.png','icons/apple-touch-icon-v4.png'];
self.addEventListener('install',function(e){
  e.waitUntil(caches.open(CACHE).then(function(c){return c.addAll(SHELL.map(function(u){return new Request(u,{cache:'reload'})}))}).then(function(){return self.skipWaiting()}));
});
self.addEventListener('activate',function(e){
  e.waitUntil(caches.keys().then(function(ks){
    return Promise.all(ks.filter(function(k){return k!==CACHE&&k.indexOf('strata-')===0}).map(function(k){return caches.delete(k)}));
  }).then(function(){return self.clients.claim()}));
});
self.addEventListener('fetch',function(e){
  var r=e.request;
  if(r.method!=='GET')return;
  var u=new URL(r.url);
  if(u.origin!==self.location.origin)return;
  var base=new URL('./',self.location).pathname;
  /* the app's name and icon list: fresh first, so a new icon reaches the phone sooner */
  if(/manifest\.webmanifest$/.test(u.pathname)){
    e.respondWith(fetch(r.url,{cache:'no-store'}).then(function(res){if(res&&res.ok){var k=res.clone();e.waitUntil(caches.open(CACHE).then(function(c){return c.put(r,k)}))}return res}).catch(function(){return caches.match(r,{ignoreSearch:true}).then(function(h){return h||new Response('',{status:503})})}));
    return;
  }
  var nav=r.mode==='navigate'&&(u.pathname===base||u.pathname===base+'index.html');
  e.respondWith(caches.open(CACHE).then(function(c){
    return c.match(nav?'index.html':r,{ignoreSearch:true}).then(function(hit){
      var net=fetch(r).then(function(res){
        if(res&&res.ok&&res.type==='basic'&&!res.redirected)c.put(nav?'index.html':r,res.clone());
        return res;
      }).catch(function(){return null});
      if(hit){e.waitUntil(net);return hit}
      return net.then(function(res){return res||new Response('Offline',{status:503,statusText:'Offline'})});
    });
  }));
});
