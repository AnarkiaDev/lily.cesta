// Guarda o app no celular pra abrir sem internet.
// Ao mudar qualquer arquivo do app, aumente a VERSAO pra todo mundo receber a novidade.
const VERSAO = "cesta-4";
const ARQUIVOS = [
  "/", "/app.css", "/app.js", "/corredores.js", "/vendor/qrcode.js", "/manifest.webmanifest",
  "/icons/icone.svg", "/icons/icone-192.png",
  "/fonts/barlow-latin-400-normal.woff2", "/fonts/barlow-latin-500-normal.woff2", "/fonts/barlow-latin-600-normal.woff2",
  "/fonts/barlow-condensed-latin-600-normal.woff2", "/fonts/barlow-condensed-latin-700-normal.woff2",
  "/fonts/manrope-latin-500-normal.woff2", "/fonts/manrope-latin-700-normal.woff2", "/fonts/patrick-hand-latin-400-normal.woff2",
  "/fonts/cormorant-garamond-latin-600-normal.woff2", "/fonts/cormorant-garamond-latin-700-normal.woff2",
];

self.addEventListener("install", (ev) => {
  ev.waitUntil(caches.open(VERSAO).then((c) => c.addAll(ARQUIVOS)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (ev) => {
  ev.waitUntil(
    caches.keys()
      .then((nomes) => Promise.all(nomes.filter((n) => n !== VERSAO).map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (ev) => {
  const url = new URL(ev.request.url);
  if (ev.request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
  // Página: tenta a rede (pra pegar versão nova), cai pro guardado se não tiver sinal.
  if (ev.request.mode === "navigate") {
    ev.respondWith(
      fetch(ev.request).catch(() => caches.match("/", { ignoreSearch: true }))
    );
    return;
  }
  // Resto: usa o guardado (rápido no mercado) e atualiza por trás.
  ev.respondWith(
    caches.open(VERSAO).then(async (cache) => {
      const guardado = await cache.match(ev.request);
      const daRede = fetch(ev.request).then((r) => {
        if (r.ok) cache.put(ev.request, r.clone());
        return r;
      }).catch(() => guardado);
      return guardado || daRede;
    })
  );
});
