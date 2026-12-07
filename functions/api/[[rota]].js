// API do lily.cesta — roda como Cloudflare Pages Function, com o banco D1 em env.DB.
//
//   POST   /api/listas         cria uma lista nova            (sem login)
//   POST   /api/entrar         entra numa lista pelo convite  (sem login)
//   POST   /api/sync           manda mudanças e recebe as dos outros
//   POST   /api/convite        gera um convite novo (o antigo para de valer)
//   DELETE /api/membros/:id    tira alguém da lista (ou a própria pessoa sai)
//
// Quem já entrou se identifica com "Authorization: Bearer <token>".
// O servidor guarda só o hash (SHA-256) do token de cada pessoa. O convite fica
// guardado como está, porque todo mundo da lista precisa conseguir mostrá-lo.

const TIPOS = new Set(["item", "produto", "compra"]);
const MAX_CORPO = 256 * 1024;
const MAX_DADOS = 4 * 1024;
const MAX_MUDANCAS = 500;

export async function onRequest({ request, env, params }) {
  const rota = (params.rota || []).join("/");
  try {
    if (request.method === "POST" && rota === "listas") return await criarLista(request, env);
    if (request.method === "POST" && rota === "entrar") return await entrar(request, env);
    if (request.method === "POST" && rota === "sync") return await sync(request, env);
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
  const r = await env.DB.prepare("DELETE FROM membros WHERE id = ? AND lista_id = ?").bind(id, eu.lista_id).run();
  if (!r.meta.changes) throw new ErroHttp(404, "Essa pessoa já não está na lista.");
  return json({ ok: true });
}

async function sync(request, env) {
  const eu = await autenticar(request, env);
  const corpo = await lerCorpo(request);
  const desde = Number.isSafeInteger(corpo.desde) && corpo.desde > 0 ? corpo.desde : 0;
  const mudancas = Array.isArray(corpo.mudancas) ? corpo.mudancas : [];
  if (mudancas.length > MAX_MUDANCAS) throw new ErroHttp(413, "Mudanças demais de uma vez.");

  const db = env.DB;
  const lista = eu.lista_id;
  const stmts = [];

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
  return json({
    cursor: info.rev,
    nomeLista: info.nome,
    convite: info.convite,
    eu: eu.id,
    membros: res[n - 1].results,
    linhas,
  });
}
