// Notificação push (Web Push) sem biblioteca: só com o WebCrypto do Cloudflare.
//
// Cada aviso vai criptografado pro serviço de push do celular (Google, Apple,
// Mozilla...), que entrega pro aparelho. Dois padrões:
//  - RFC 8291 (aes128gcm): só o celular consegue ler o conteúdo.
//  - RFC 8292 (VAPID): o serviço de push sabe que o aviso veio deste servidor.
//
// Chaves: VAPID_PUBLIC (texto base64url, pública) e VAPID_PRIVATE (JWK em JSON, segredo).

const te = new TextEncoder();

export const b64url = (buf) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export function deB64url(s) {
  const b = atob(String(s).replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

function juntar(...partes) {
  const r = new Uint8Array(partes.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of partes) { r.set(p, i); i += p.length; }
  return r;
}

async function hkdf(salt, ikm, info, bytes) {
  const chave = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, chave, bytes * 8));
}

// RFC 8291: criptografa o texto pra chave pública (p256dh) e o segredo (auth) do celular
export async function criptografar(texto, p256dh, auth) {
  const doCelular = deB64url(p256dh);
  const segredo = deB64url(auth);
  const chaveCelular = await crypto.subtle.importKey("raw", doCelular, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const minha = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const minhaPublica = new Uint8Array(await crypto.subtle.exportKey("raw", minha.publicKey));
  const comum = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: chaveCelular }, minha.privateKey, 256));

  const ikm = await hkdf(segredo, comum, juntar(te.encode("WebPush: info\0"), doCelular, minhaPublica), 32);
  const sal = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(sal, ikm, te.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(sal, ikm, te.encode("Content-Encoding: nonce\0"), 12);

  const chave = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const cifrado = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, chave, juntar(te.encode(texto), Uint8Array.of(2))));

  const tamanho = new Uint8Array(4);
  new DataView(tamanho.buffer).setUint32(0, 4096);
  return juntar(sal, tamanho, Uint8Array.of(minhaPublica.length), minhaPublica, cifrado);
}

// RFC 8292: assinatura que prova que o aviso saiu deste servidor
async function vapid(endpoint, env) {
  const jwk = JSON.parse(env.VAPID_PRIVATE);
  const chave = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const cabeca = b64url(te.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const corpo = b64url(te.encode(JSON.stringify({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: "https://lily-cesta.pages.dev",
  })));
  const assinatura = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, chave, te.encode(`${cabeca}.${corpo}`));
  return `vapid t=${cabeca}.${corpo}.${b64url(assinatura)}, k=${env.VAPID_PUBLIC}`;
}

// Manda um aviso. Devolve "sumiu" quando o celular cancelou a inscrição (apagar do banco).
export async function enviar(inscricao, dados, env) {
  const r = await fetch(inscricao.endpoint, {
    method: "POST",
    headers: {
      authorization: await vapid(inscricao.endpoint, env),
      "content-encoding": "aes128gcm",
      "content-type": "application/octet-stream",
      ttl: String(6 * 3600),
      urgency: "normal",
    },
    body: await criptografar(JSON.stringify(dados), inscricao.p256dh, inscricao.auth),
  });
  if (r.status === 404 || r.status === 410) return "sumiu";
  if (!r.ok) console.error("push", r.status, (await r.text()).slice(0, 200));
  return r.ok ? "ok" : "erro";
}
