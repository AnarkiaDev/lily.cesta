// API do lily.cesta — roda como Cloudflare Pages Function, com o banco D1 em env.DB.
//
//   POST   /api/listas         cria uma lista nova            (sem login)
//   POST   /api/entrar         entra numa lista pelo convite  (sem login)
//   POST   /api/sync           manda mudanças e recebe as dos outros
//   POST   /api/convite        gera um convite novo (o antigo para de valer)
//   DELETE /api/membros/:id    tira alguém da lista (ou a própria pessoa sai)
//   GET    /api/push           chave pública pros avisos no celular
//   POST   /api/push           liga os avisos neste celular
//   DELETE /api/push           desliga os avisos neste celular
//
// Quem já entrou se identifica com "Authorization: Bearer <token>".
// O servidor guarda só o hash (SHA-256) do token de cada pessoa. O convite fica
// guardado como está, porque todo mundo da lista precisa conseguir mostrá-lo.

import { enviar } from "../../lib/push.js";

const TIPOS = new Set(["item", "produto", "compra"]);
const MAX_CORPO = 256 * 1024;
const MAX_DADOS = 4 * 1024;
const MAX_MUDANCAS = 500;

export async function onRequest({ request, env, params, waitUntil }) {
  const rota = (params.rota || []).join("/");
  try {
    if (request.method === "POST" && rota === "listas") return await criarLista(request, env);
    if (request.method === "POST" && rota === "entrar") return await entrar(request, env);
    if (request.method === "POST" && rota === "sync") return await sync(request, env, waitUntil);
    if (rota === "push") return await push(request, env);
    if (request.method === "POST" && rota === "convite") return await novoConvite(request, env);
    if (request.method === "DELETE" && rota.startsWith("membros/")) return await removerMembro(request, env, rota.slice(8));
    return erro(404, "Endereço da API não existe.");
  } catch (e) {
    if (e instanceof ErroHttp) return erro(e.status, e.message);
    console.error(e);
    return erro(500, "Erro no servidor.");
  }
}

class ErroHttp extends Error {
  constructor(status, msg) { super(msg); this.status = status; }
}

function json(dados, status = 200) {
  return new Response(JSON.stringify(dados), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}
const erro = (status, msg) => json({ erro: msg }, status);

async function lerCorpo(request) {
  const texto = await request.text();
  if (texto.length > MAX_CORPO) throw new ErroHttp(413, "Mudanças demais de uma vez.");
  try { return texto ? JSON.parse(texto) : {}; } catch { throw new ErroHttp(400, "Corpo inválido."); }
}

function aleatorio(bytes) {
  const a = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...a)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// Compara sem vazar pelo tempo quantos caracteres batem
function iguais(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

async function hash(texto) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(texto));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function nomeValido(nome, padrao) {
  const n = String(nome ?? "").trim().slice(0, 40);
  if (n) return n;
  if (padrao) return padrao;
  throw new ErroHttp(400, "Falta o nome.");
}

async function autenticar(request, env) {
  const m = /^Bearer\s+(\S+)$/.exec(request.headers.get("authorization") || "");
  if (!m) throw new ErroHttp(401, "Sem acesso.");
  const membro = await env.DB.prepare("SELECT id, lista_id, nome FROM membros WHERE token_hash = ?")
    .bind(await hash(m[1])).first();
  if (!membro) throw new ErroHttp(401, "Você não está mais nesta lista.");
  return membro;
}

async function criarMembro(env, listaId, nome) {
  const membro = { id: aleatorio(9), token: aleatorio(24), nome };
  return {
    membro,
    stmt: env.DB.prepare("INSERT INTO membros (id, lista_id, nome, token_hash, entrou) VALUES (?, ?, ?, ?, ?)")
      .bind(membro.id, listaId, nome, await hash(membro.token), Date.now()),
  };
}

async function criarLista(request, env) {
  const corpo = await lerCorpo(request);
  const nome = nomeValido(corpo.nome);
  const nomeLista = nomeValido(corpo.nomeLista, "Casa");
  const listaId = aleatorio(9);
  const convite = aleatorio(18);
  const { membro, stmt } = await criarMembro(env, listaId, nome);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO listas (id, nome, convite, rev, criada) VALUES (?, ?, ?, 0, ?)")
      .bind(listaId, nomeLista, convite, Date.now()),
    stmt,
  ]);
  return json({ listaId, nomeLista, convite, membroId: membro.id, token: membro.token });
}

async function entrar(request, env) {
  const corpo = await lerCorpo(request);
  const nome = nomeValido(corpo.nome);
  const lista = await env.DB.prepare("SELECT id, nome, convite FROM listas WHERE id = ?")
    .bind(String(corpo.listaId || "")).first();
  if (!lista || !iguais(lista.convite, String(corpo.convite || ""))) {
    throw new ErroHttp(403, "Este convite não vale mais. Peça um link novo pra quem está na lista.");
  }
  const { membro, stmt } = await criarMembro(env, lista.id, nome);
  await stmt.run();
  return json({ listaId: lista.id, nomeLista: lista.nome, membroId: membro.id, token: membro.token });
}

async function novoConvite(request, env) {
  const eu = await autenticar(request, env);
  const convite = aleatorio(18);
  await env.DB.prepare("UPDATE listas SET convite = ? WHERE id = ?").bind(convite, eu.lista_id).run();
  return json({ convite });
}

async function removerMembro(request, env, id) {
  const eu = await autenticar(request, env);
  const [r] = await env.DB.batch([
    env.DB.prepare("DELETE FROM membros WHERE id = ? AND lista_id = ?").bind(id, eu.lista_id),
    env.DB.prepare("DELETE FROM inscricoes WHERE membro_id = ? AND lista_id = ?").bind(id, eu.lista_id),
  ]);
  if (!r.meta.changes) throw new ErroHttp(404, "Essa pessoa já não está na lista.");
  return json({ ok: true });
}

// ---------------------------------------------------------------- avisos no celular

async function push(request, env) {
  if (request.method === "GET") return json({ chave: env.VAPID_PUBLIC || null });
  const eu = await autenticar(request, env);
  const corpo = await lerCorpo(request);
  const endpoint = String(corpo.endpoint || "");
  if (!/^https:\/\/[^\s]{10,900}$/.test(endpoint) && !(env.PUSH_TESTE && endpoint.startsWith("http://127.0.0.1:"))) {
    throw new ErroHttp(400, "Inscrição inválida.");
  }
  if (request.method === "DELETE") {
    await env.DB.prepare("DELETE FROM inscricoes WHERE endpoint = ? AND membro_id = ?").bind(endpoint, eu.id).run();
    return json({ ok: true });
  }
  if (request.method !== "POST") throw new ErroHttp(405, "Método não aceito.");
  const p256dh = String(corpo.keys?.p256dh || "");
  const auth = String(corpo.keys?.auth || "");
  if (!/^[\w-]{80,100}$/.test(p256dh) || !/^[\w-]{16,32}$/.test(auth)) throw new ErroHttp(400, "Inscrição inválida.");
  await env.DB.prepare(
    `INSERT INTO inscricoes (endpoint, membro_id, lista_id, p256dh, auth, criada) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (endpoint) DO UPDATE SET membro_id = excluded.membro_id, lista_id = excluded.lista_id,
       p256dh = excluded.p256dh, auth = excluded.auth`
  ).bind(endpoint, eu.id, eu.lista_id, p256dh, auth, Date.now()).run();
  return json({ ok: true });
}

// Compara o que chegou com o que estava no banco e diz, em palavras, o que a pessoa fez.
function resumir(mudancas, antes) {
  const r = { pos: [], tirou: [], mudou: [], pegou: [], compra: null };
  for (const m of mudancas) {
    if (m.tipo === "compra" && !m.apagado && !antes.has(`compra:${m.id}`)) {
      r.compra = { total: Number.isFinite(m.dados?.total) ? m.dados.total : null };
      continue;
    }
    if (m.tipo !== "item") continue;
    const a = antes.get(`item:${m.id}`);
    if (a && a.atualizado >= m.atualizado) continue;  // mudança velha, não valeu
    const nome = String(m.dados?.nome || "").slice(0, 40);
    if (!nome) continue;
    const vivoAntes = a && !a.apagado;
    if (!vivoAntes && !m.apagado) r.pos.push(nome);
    else if (vivoAntes && m.apagado) r.tirou.push(nome);
    else if (vivoAntes) {
      const d = a.dados;
      if (!d.feito && m.dados.feito) r.pegou.push(nome);
      else if (["nome", "qtd", "corredor", "preco", "feito"].some((c) => (d[c] ?? null) !== (m.dados[c] ?? null))) r.mudou.push(nome);
    }
  }
  if (r.compra) r.tirou = [];  // os itens do carrinho saem junto com a compra terminada
  const algo = r.compra || r.pos.length || r.tirou.length || r.mudou.length || r.pegou.length;
  return algo ? r : null;
}

async function avisarOutros(env, eu, nomeLista, resumo) {
  const { results } = await env.DB.prepare(
    "SELECT endpoint, p256dh, auth FROM inscricoes WHERE lista_id = ? AND membro_id != ?"
  ).bind(eu.lista_id, eu.id).all();
  if (!results.length || !env.VAPID_PRIVATE) return;
  const dados = { lista: eu.lista_id, nomeLista, quem: eu.nome, ...resumo };
  const sumiram = [];
  await Promise.all(results.map(async (i) => {
    try { if ((await enviar(i, dados, env)) === "sumiu") sumiram.push(i.endpoint); } catch (e) { console.error("push", e); }
  }));
  if (sumiram.length) {
    await env.DB.batch(sumiram.map((e) => env.DB.prepare("DELETE FROM inscricoes WHERE endpoint = ?").bind(e)));
  }
}

// ---------------------------------------------------------------- sincronizar

async function sync(request, env, waitUntil) {
  const eu = await autenticar(request, env);
  const corpo = await lerCorpo(request);
  const desde = Number.isSafeInteger(corpo.desde) && corpo.desde > 0 ? corpo.desde : 0;
  const mudancas = Array.isArray(corpo.mudancas) ? corpo.mudancas : [];
  if (mudancas.length > MAX_MUDANCAS) throw new ErroHttp(413, "Mudanças demais de uma vez.");

  const db = env.DB;
  const lista = eu.lista_id;
  const stmts = [];

  // Como estavam os itens antes, pra saber o que avisar pros outros
  const antes = new Map();
  const ids = mudancas.filter((m) => m?.tipo === "item" || m?.tipo === "compra").map((m) => `${m.tipo}:${m.id}`);
  if (ids.length) {
    const { results } = await db.prepare(
      `SELECT tipo, id, dados, atualizado, apagado FROM linhas
       WHERE lista_id = ? AND tipo || ':' || id IN (SELECT value FROM json_each(?))`
    ).bind(lista, JSON.stringify(ids)).all();
    for (const l of results) antes.set(`${l.tipo}:${l.id}`, { dados: JSON.parse(l.dados), atualizado: l.atualizado, apagado: !!l.apagado });
  }

  if (mudancas.length) {
    stmts.push(db.prepare("UPDATE listas SET rev = rev + 1 WHERE id = ?").bind(lista));
    const gravar = db.prepare(
      `INSERT INTO linhas (lista_id, tipo, id, dados, atualizado, apagado, rev)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, (SELECT rev FROM listas WHERE id = ?1))
       ON CONFLICT (lista_id, tipo, id) DO UPDATE SET
         dados = excluded.dados, atualizado = excluded.atualizado,
         apagado = excluded.apagado, rev = excluded.rev
       WHERE excluded.atualizado > linhas.atualizado`
    );
    for (const m of mudancas) {
      const tipo = String(m?.tipo);
      const id = String(m?.id ?? "");
      const atualizado = Number(m?.atualizado);
      const dados = JSON.stringify(m?.dados ?? {});
      if (!TIPOS.has(tipo) || !id || id.length > 80 || !Number.isFinite(atualizado) || dados.length > MAX_DADOS) {
        throw new ErroHttp(400, "Mudança inválida.");
      }
      stmts.push(gravar.bind(lista, tipo, id, dados, Math.trunc(atualizado), m.apagado ? 1 : 0));
    }
  }

  // Na primeira vez (desde = 0) não precisa mandar o que já foi apagado.
  stmts.push(
    db.prepare(
      `SELECT tipo, id, dados, atualizado, apagado FROM linhas
       WHERE lista_id = ? AND rev > ? ${desde ? "" : "AND apagado = 0"}`
    ).bind(lista, desde),
    db.prepare("SELECT nome, rev, convite FROM listas WHERE id = ?").bind(lista),
    db.prepare("SELECT id, nome FROM membros WHERE lista_id = ? ORDER BY entrou").bind(lista)
  );

  const res = await db.batch(stmts);
  const n = res.length;
  const linhas = res[n - 3].results.map((l) => ({
    tipo: l.tipo, id: l.id, dados: JSON.parse(l.dados), atualizado: l.atualizado, apagado: !!l.apagado,
  }));
  const info = res[n - 2].results[0];
  const resumo = mudancas.length ? resumir(mudancas, antes) : null;
  if (resumo) waitUntil(avisarOutros(env, eu, info.nome, resumo).catch((e) => console.error("push", e)));
  return json({
    cursor: info.rev,
    nomeLista: info.nome,
    convite: info.convite,
    eu: eu.id,
    membros: res[n - 1].results,
    linhas,
  });
}
