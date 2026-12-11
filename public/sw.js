// Guarda o app no celular pra abrir sem internet.
// Ao mudar qualquer arquivo do app, aumente a VERSAO pra todo mundo receber a novidade.
const VERSAO = "cesta-6";
const ARQUIVOS = [
  "/", "/app.css", "/app.js", "/corredores.js", "/vendor/qrcode.js", "/manifest.webmanifest",
  "/icons/icone.svg", "/icons/icone-192.png", "/icons/selo-96.png",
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

// ---------------------------------------------------------------- avisos (push)
// O servidor manda: { lista, nomeLista, quem, pos: [], tirou: [], mudou: [], pegou: [], compra }
// Avisos da mesma lista se juntam numa notificação só, e o celular só toca na primeira.

const ACOES = [["pos", "pôs"], ["tirou", "tirou"], ["mudou", "mudou"], ["pegou", "pegou"]];

function emLista(nomes) {
  const n = [...new Set(nomes)];
  if (n.length <= 3) return n.length > 1 ? `${n.slice(0, -1).join(", ")} e ${n.at(-1)}` : n[0];
  return `${n.slice(0, 3).join(", ")} e mais ${n.length - 3}`;
}

function textoDe(pessoas) {
  return Object.entries(pessoas).map(([quem, p]) => {
    const partes = [];
    for (const [chave, verbo] of ACOES) if (p[chave]?.length) partes.push(`${verbo} ${emLista(p[chave])}`);
    if (p.compra) partes.push(p.compra.total != null ? `terminou a compra (${p.compra.total.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })})` : "terminou a compra");
    return `${quem} ${partes.join(", ")}`;
  }).join("\n");
}

// Um aviso de cada vez, pra dois avisos seguidos não se atropelarem ao juntar o texto.
let fila = Promise.resolve();

self.addEventListener("push", (ev) => {
  let d;
  try { d = ev.data.json(); } catch { return; }
  fila = fila.then(() => mostrarAviso(d)).catch(() => {});
  ev.waitUntil(fila);
});

async function mostrarAviso(d) {
  // Com o app aberto na tela, ele já mostra a mudança: avisa só pra sincronizar.
  const janelas = await self.clients.matchAll({ type: "window" });
  const aberta = janelas.find((j) => j.visibilityState === "visible" && j.focused);
  if (aberta) return janelas.forEach((j) => j.postMessage({ tipo: "sincronizar" }));

  const tag = `lista-${d.lista}`;
  const antigas = await self.registration.getNotifications({ tag });
  const pessoas = antigas[0]?.data?.pessoas || {};
  const p = pessoas[d.quem] || {};
  for (const [chave] of ACOES) if (d[chave]?.length) p[chave] = [...(p[chave] || []), ...d[chave]];
  if (d.compra) { p.compra = d.compra; delete p.pegou; }
  pessoas[d.quem] = p;

  await self.registration.showNotification(d.nomeLista || "lily.cesta", {
    body: textoDe(pessoas),
    tag,
    renotify: false,
    icon: "/icons/icone-192.png",
    badge: "/icons/selo-96.png",
    lang: "pt-BR",
    data: { pessoas },
  });
}

self.addEventListener("notificationclick", (ev) => {
  ev.notification.close();
  ev.waitUntil((async () => {
    const janelas = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (janelas[0]) return janelas[0].focus();
    return self.clients.openWindow("/");
  })());
});
