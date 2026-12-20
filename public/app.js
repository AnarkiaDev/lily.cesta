// lily.cesta — lista de compras da casa, compartilhada e offline-first.
//
// Como funciona a sincronização:
//  - Tudo fica guardado no próprio celular (localStorage), então o app abre
//    e funciona sem internet.
//  - Cada mudança vai pra uma fila ("pendentes"). Quando há internet, a fila
//    é mandada pro servidor junto com a pergunta "o que mudou desde a última vez?".
//  - Se duas pessoas mexem no mesmo item, vale a mudança mais recente.

import { CORREDORES, adivinharCorredor, lerEntrada, normalizar } from "./corredores.js";

const CHAVE = "lily.cesta";
const INTERVALO = 4000;        // de quanto em quanto tempo pergunta novidades (app aberto)
const INTERVALO_MAX = 30000;   // sem internet, vai espaçando até isto

const $ = (s) => document.querySelector(s);
const ordemCorredor = Object.fromEntries(CORREDORES.map((c, i) => [c.id, i]));
const nomeCorredor = Object.fromEntries(CORREDORES.map((c) => [c.id, c.nome]));
const reais = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const mesAno = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric" });

// ---------------------------------------------------------------- estado

let E = carregar();

function vazio() {
  return { conta: null, nomeLista: "", convite: "", membros: [], cursor: 0, linhas: {}, pendentes: [], tema: "sistema", estilo: "mercado", avisos: false, avisosDispensado: false };
}

function carregar() {
  try { return { ...vazio(), ...JSON.parse(localStorage.getItem(CHAVE)) }; } catch { return vazio(); }
}

function salvar() {
  localStorage.setItem(CHAVE, JSON.stringify(E));
}

const k = (tipo, id) => `${tipo}:${id}`;
const novoId = () => crypto.randomUUID().replace(/-/g, "").slice(0, 16);

function todos(tipo) {
  const r = [];
  for (const l of Object.values(E.linhas)) if (l.tipo === tipo && !l.apagado) r.push({ id: l.id, ...l.dados });
  return r;
}
const um = (tipo, id) => {
  const l = E.linhas[k(tipo, id)];
  return l && !l.apagado ? { id, ...l.dados } : null;
};

// Toda mudança passa por aqui
function mudar(tipo, id, dados, apagado = false) {
  const chave = k(tipo, id);
  const antes = E.linhas[chave];
  const atualizado = Math.max(Date.now(), (antes?.atualizado ?? 0) + 1);
  E.linhas[chave] = { tipo, id, dados, atualizado, apagado };
  if (!E.pendentes.includes(chave)) E.pendentes.push(chave);
}

function confirmarMudancas() {
  salvar();
  desenhar();
  agendarSync(250);
}

// ---------------------------------------------------------------- servidor

class SemAcesso extends Error {}

async function api(caminho, corpo, metodo = "POST") {
  const headers = { "content-type": "application/json" };
  if (E.conta?.token) headers.authorization = `Bearer ${E.conta.token}`;
  const r = await fetch(`/api/${caminho}`, { method: metodo, headers, body: corpo ? JSON.stringify(corpo) : undefined });
  const dados = await r.json().catch(() => ({}));
  if (r.status === 401) throw new SemAcesso(dados.erro || "Sem acesso.");
  if (!r.ok) throw new Error(dados.erro || `Erro ${r.status}`);
  return dados;
}

let sincronizando = false;
let timerSync = 0;
let espera = INTERVALO;
let estadoRede = "ok";

function agendarSync(ms = espera) {
  clearTimeout(timerSync);
  if (!E.conta) return;
  timerSync = setTimeout(sincronizar, ms);
}

async function sincronizar() {
  if (!E.conta) return;
  if (sincronizando) return agendarSync(500);
  sincronizando = true;
  const enviadas = E.pendentes.map((c) => E.linhas[c]).filter(Boolean).map((l) => ({ ...l }));
  if (enviadas.length) mostrarStatus("enviando");
  try {
    const r = await api("sync", { desde: E.cursor, mudancas: enviadas });
    // tira da fila o que foi aceito (se mudou de novo enquanto enviava, fica)
    for (const l of enviadas) {
      const c = k(l.tipo, l.id);
      if (E.linhas[c]?.atualizado === l.atualizado) E.pendentes = E.pendentes.filter((p) => p !== c);
    }
    let mudouAlgo = false;
    for (const l of r.linhas) {
      const c = k(l.tipo, l.id);
      const local = E.linhas[c];
      if (local && local.atualizado > l.atualizado) continue;
      if (local && local.atualizado === l.atualizado) continue;
      E.linhas[c] = l;
      mudouAlgo = true;
      if (l.tipo === "item" && !l.apagado && !local) chegaram.add(l.id);
    }
    const infoMudou = r.nomeLista !== E.nomeLista || r.convite !== E.convite || JSON.stringify(r.membros) !== JSON.stringify(E.membros);
    E.cursor = r.cursor;
    E.nomeLista = r.nomeLista;
    E.convite = r.convite;
    E.membros = r.membros;
    salvar();
    if (mudouAlgo || infoMudou) desenhar();
    if (infoMudou && $("#dlg-familia").open) desenharFamilia();
    espera = INTERVALO;
    mostrarStatus("ok");
  } catch (e) {
    if (e instanceof SemAcesso) return perdeuAcesso(e.message);
    espera = Math.min(espera * 2, INTERVALO_MAX);
    mostrarStatus(navigator.onLine === false || e instanceof TypeError ? "offline" : "erro");
  } finally {
    sincronizando = false;
  }
  if (document.visibilityState === "visible" || E.pendentes.length) agendarSync();
}

function mostrarStatus(estado) {
  estadoRede = estado;
  const n = E.pendentes.length;
  const textos = {
    ok: "Em dia",
    enviando: "Enviando…",
    offline: n ? `Sem internet, ${n} na fila` : "Sem internet",
    erro: n ? `Servidor fora, ${n} na fila` : "Servidor fora do ar",
  };
  $("#status").dataset.estado = estado;
  $("#status-texto").textContent = textos[estado];
}

function perdeuAcesso(msg) {
  const nome = E.conta?.nome;
  if (E.avisos) desligarAvisos(false);
  E = { ...vazio(), tema: E.tema, estilo: E.estilo };
  salvar();
  iniciar();
  mostrarErroInicio(`${msg} Peça um link novo pra quem está na lista, ou crie uma lista sua.`);
  if (nome) document.querySelectorAll('.inicio-form input[name="nome"]').forEach((i) => (i.value = nome));
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") { espera = INTERVALO; agendarSync(0); limparNotificacoes(); }
});

// Abriu o app: os avisos da lista já estão vistos
async function limparNotificacoes() {
  if (!E.conta || !("serviceWorker" in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    (await reg?.getNotifications({ tag: `lista-${E.conta.listaId}` }))?.forEach((n) => n.close());
  } catch { /* sem suporte */ }
}
addEventListener("online", () => { espera = INTERVALO; agendarSync(0); });
addEventListener("offline", () => mostrarStatus("offline"));

// ---------------------------------------------------------------- itens

function produtoDe(nome) {
  return um("produto", normalizar(nome));
}

function adicionar(texto) {
  const e = lerEntrada(texto);
  if (!e) return null;
  const chaveNome = normalizar(e.nome);
  const ja = todos("item").find((i) => !i.feito && normalizar(i.nome) === chaveNome);
  if (ja) {
    if (e.qtd && e.qtd !== ja.qtd) {
      mudar("item", ja.id, { ...semId(ja), qtd: e.qtd, ...comQtd(ja, e.qtd) });
      avisar(`${ja.nome} já estava na lista. Mudei a quantidade pra ${e.qtd}.`);
    } else {
      avisar(`${ja.nome} já está na lista.`);
    }
    chegaram.add(ja.id);
    confirmarMudancas();
    return ja.id;
  }
  const prod = produtoDe(e.nome);
  const corredor = prod?.corredor || adivinharCorredor(e.nome);
  const id = novoId();
  mudar("item", id, {
    nome: prod?.nome || e.nome, qtd: e.qtd, corredor, feito: false, preco: null,
    por: E.conta.membroId, criado: Date.now(),
  });
  mudar("produto", chaveNome, {
    nome: prod?.nome || e.nome, corredor, ultimoPreco: prod?.ultimoPreco ?? null, vezes: (prod?.vezes || 0) + 1,
  });
  chegaram.add(id);
  confirmarMudancas();
  return id;
}

const semId = ({ id, ...resto }) => resto;

// "2 leite" → 2 (o preço é de cada um). "arroz 5kg", "1,5 kg" → 1 (o preço é do pacote/peso).
const fator = (qtd) => (/^\d+$/.test(qtd || "") ? Math.max(1, parseInt(qtd, 10)) : 1);
// preço da linha = preço de cada × quantidade
const comQtd = (it, qtd) => (it.precoUn != null ? { precoUn: it.precoUn, preco: Math.round(it.precoUn * fator(qtd) * 100) / 100 } : {});

function marcar(id) {
  const it = um("item", id);
  if (!it) return;
  const feito = !it.feito;
  const aplicar = () => {
    mudar("item", id, { ...semId(it), feito, feitoEm: feito ? Date.now() : null });
    confirmarMudancas();
  };
  const li = document.querySelector(`.item[data-id="${id}"]`);
  if (li && matchMedia("(prefers-reduced-motion: no-preference)").matches) {
    li.classList.add("saindo");
    setTimeout(aplicar, 260);
  } else {
    aplicar();
  }
}

function apagar(id) {
  const it = um("item", id);
  if (!it) return;
  mudar("item", id, semId(it), true);
  confirmarMudancas();
  avisar(`${it.nome} saiu da lista.`, () => {
    mudar("item", id, semId(it), false);
    confirmarMudancas();
  });
}

// ---------------------------------------------------------------- desenho

const chegaram = new Set();
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const nomeDe = (membroId) => E.membros.find((m) => m.id === membroId)?.nome;
const real = (v) => reais.format(v);

function desenhar() {
  aplicarTema();
  if (!E.conta) return;
  $("#nome-lista").textContent = E.nomeLista || "Lista";
  document.title = `${E.nomeLista || "Lista"} · lily.cesta`;

  const itens = todos("item");
  const faltam = itens.filter((i) => !i.feito);
  const pegos = itens.filter((i) => i.feito).sort((a, b) => (b.feitoEm || 0) - (a.feitoEm || 0));
  const variasPessoas = E.membros.length > 1;

  const linha = (i) => {
    const prod = produtoDe(i.nome);
    const quem = variasPessoas && i.por && i.por !== E.conta.membroId ? nomeDe(i.por) : "";
    let etiqueta;
    if (i.preco != null) {
      const vezes = i.precoUn != null && fator(i.qtd) > 1 ? `<small>${fator(i.qtd)} × ${real(i.precoUn)}</small>` : "";
      etiqueta = `<button class="etiqueta" data-acao="preco" aria-label="Preço: ${real(i.preco)}. Mudar">${real(i.preco)}${vezes}</button>`;
    } else if (!i.feito && prod?.ultimoPreco != null) {
      etiqueta = `<button class="etiqueta etiqueta-antiga" data-acao="preco" aria-label="Da última vez custou ${real(prod.ultimoPreco)}. Pôr o preço de hoje">${real(prod.ultimoPreco)}<small>da última vez</small></button>`;
    } else {
      etiqueta = `<button class="etiqueta etiqueta-vazia" data-acao="preco">+ preço</button>`;
    }
    const classes = ["item", i.feito ? "pego" : "", chegaram.has(i.id) ? "chegou" : ""].join(" ");
    return `<li class="${classes}" data-id="${esc(i.id)}" style="--c: var(--c-${esc(i.corredor)})">
      <button class="marcar" data-acao="marcar" aria-label="${i.feito ? "Devolver pra lista" : "Peguei"}: ${esc(i.nome)}"></button>
      <button class="item-corpo" data-acao="editar">
        <span class="item-nome">${i.qtd ? `<span class="item-qtd">${esc(i.qtd)}</span>` : ""}${esc(i.nome)}</span>
        ${quem ? `<span class="item-quem">${esc(quem)} pediu</span>` : ""}
      </button>
      ${etiqueta}
    </li>`;
  };

  let html = "";
  if (!itens.length) {
    html = `<div class="vazia"><h2>Nada faltando por enquanto.</h2>
      <p>Escreva embaixo o que acabou em casa, tipo <b>2 leite</b> ou <b>arroz 5kg</b>. O app põe cada coisa no corredor certo.</p></div>`;
  } else if (!faltam.length) {
    html = `<div class="vazia"><h2>Tudo no carrinho.</h2><p>Quando passar no caixa, toque em <b>Terminei a compra</b>.</p></div>`;
  }

  const grupos = new Map();
  for (const i of faltam) {
    if (!grupos.has(i.corredor)) grupos.set(i.corredor, []);
    grupos.get(i.corredor).push(i);
  }
  const ordem = [...grupos.keys()].sort((a, b) => (ordemCorredor[a] ?? 99) - (ordemCorredor[b] ?? 99));
  for (const c of ordem) {
    const lista = grupos.get(c).sort((a, b) => a.criado - b.criado);
    html += `<section class="corredor" style="--c: var(--c-${esc(c)})">
      <h2 class="placa">${esc(nomeCorredor[c] || "Outros")}<small>${lista.length}</small></h2>
      <ul class="itens">${lista.map(linha).join("")}</ul></section>`;
  }

  if (pegos.length) {
    const soma = pegos.reduce((s, i) => s + (i.preco || 0), 0);
    html += `<section class="corredor carrinho">
      <h2 class="placa">No carrinho<small>${pegos.length}</small></h2>
      <ul class="itens">${pegos.map(linha).join("")}</ul>
      <div class="terminar">
        <div class="terminar-total">${soma ? real(soma) : ""}<small>${soma ? "somando os preços anotados" : "Anote os preços pra ver a soma"}</small></div>
        <button class="botao botao-cheio" data-acao="terminar">Terminei a compra</button>
      </div></section>`;
  }

  $("#lista").innerHTML = html;
  chegaram.clear();
  desenharTotal(itens);
  mostrarCartaoAvisos();
  desenharSugestoes();
  mostrarStatus(estadoRede);
}

function desenharTotal(itens) {
  const comPreco = itens.filter((i) => i.preco != null);
  const caixa = $("#total");
  caixa.hidden = !comPreco.length;
  if (!comPreco.length) return;
  const soma = comPreco.reduce((s, i) => s + i.preco, 0);
  const sem = itens.length - comPreco.length;
  $("#total-valor").textContent = real(soma);
  $("#total-nota").textContent = sem ? `${sem === 1 ? "1 item" : `${sem} itens`} sem preço` : "todos com preço";
}

function desenharSugestoes() {
  const texto = normalizar($("#entrada").value.replace(/^\d+([.,]\d+)?\s*\w{0,3}\s+/, ""));
  const naLista = new Set(todos("item").filter((i) => !i.feito).map((i) => normalizar(i.nome)));
  let prods = todos("produto").filter((p) => !naLista.has(p.id));
  if (texto) {
    prods = prods.filter((p) => p.id.includes(texto) && p.id !== texto)
      .sort((a, b) => (b.id.startsWith(texto) - a.id.startsWith(texto)) || b.vezes - a.vezes);
  } else if (document.activeElement === $("#entrada")) {
    prods.sort((a, b) => b.vezes - a.vezes);
  } else {
    prods = [];
  }
  $("#sugestoes").innerHTML = prods.slice(0, 6).map((p) =>
    `<button type="button" class="sugestao" data-nome="${esc(p.nome)}" style="--c: var(--c-${esc(p.corredor)})">${esc(p.nome)}</button>`
  ).join("");
}

// Papelaria só existe clara e Executive só escuro; os outros seguem a escolha.
const MODO_FIXO = { papelaria: "claro", executive: "escuro" };

function modoAtual() {
  if (MODO_FIXO[E.estilo]) return MODO_FIXO[E.estilo];
  if (E.tema === "claro" || E.tema === "escuro") return E.tema;
  return matchMedia("(prefers-color-scheme: dark)").matches ? "escuro" : "claro";
}

function aplicarTema() {
  const raiz = document.documentElement;
  raiz.dataset.estilo = E.estilo || "mercado";
  raiz.dataset.modo = modoAtual();
  const fundo = getComputedStyle(raiz).getPropertyValue("--piso").trim();
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => (m.content = fundo));
}
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", aplicarTema);

// ---------------------------------------------------------------- aviso com desfazer

let timerAviso = 0;
let acaoAviso = null;
function avisar(texto, desfazer, rotulo = "Desfazer") {
  $("#aviso-texto").textContent = texto;
  acaoAviso = desfazer || null;
  $("#aviso-acao").hidden = !desfazer;
  $("#aviso-acao").textContent = rotulo;
  $("#aviso").hidden = false;
  clearTimeout(timerAviso);
  timerAviso = setTimeout(() => ($("#aviso").hidden = true), desfazer ? 5000 : 2600);
}
$("#aviso-acao").addEventListener("click", () => {
  $("#aviso").hidden = true;
  acaoAviso?.();
  acaoAviso = null;
});

// ---------------------------------------------------------------- eventos da lista

$("#form-add").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const inp = $("#entrada");
  if (!inp.value.trim()) return inp.focus();
  adicionar(inp.value);
  inp.value = "";
  desenharSugestoes();
});
$("#entrada").addEventListener("input", desenharSugestoes);
$("#entrada").addEventListener("focus", desenharSugestoes);
$("#entrada").addEventListener("blur", () => setTimeout(desenharSugestoes, 150));
$("#sugestoes").addEventListener("pointerdown", (ev) => ev.preventDefault()); // não fecha o teclado
$("#sugestoes").addEventListener("click", (ev) => {
  const b = ev.target.closest(".sugestao");
  if (!b) return;
  const inp = $("#entrada");
  const qtd = /^(\d+([.,]\d+)?\s*\w{0,3})\s+/.exec(inp.value)?.[1];
  adicionar(qtd ? `${qtd} ${b.dataset.nome}` : b.dataset.nome);
  inp.value = "";
  desenharSugestoes();
});

$("#lista").addEventListener("click", (ev) => {
  const alvo = ev.target.closest("[data-acao]");
  if (!alvo) return;
  const id = alvo.closest(".item")?.dataset.id;
  const acao = alvo.dataset.acao;
  if (acao === "marcar") marcar(id);
  else if (acao === "editar") abrirItem(id);
  else if (acao === "preco") abrirPreco(id);
  else if (acao === "terminar") abrirTerminar();
});

// ---------------------------------------------------------------- editar item

let editando = null;
function abrirItem(id) {
  const it = um("item", id);
  if (!it) return;
  editando = id;
  const f = $("#form-item");
  f.nome.value = it.nome;
  f.qtd.value = it.qtd || "";
  $("#opcoes-corredor").innerHTML = CORREDORES.map((c) =>
    `<label style="--c: var(--c-${c.id})"><input type="radio" name="corredor" value="${c.id}" ${c.id === it.corredor ? "checked" : ""}><span>${c.nome}</span></label>`
  ).join("");
  $("#dlg-item").showModal();
}
$("#dlg-item").addEventListener("close", () => {
  const d = $("#dlg-item");
  const it = editando && um("item", editando);
  if (d.returnValue !== "guardar" || !it) return;
  d.returnValue = "";
  const f = $("#form-item");
  const nome = f.nome.value.trim() || it.nome;
  const corredor = f.corredor.value || it.corredor;
  const qtd = f.qtd.value.trim();
  mudar("item", it.id, { ...semId(it), nome, qtd, corredor, ...comQtd(it, qtd) });
  // aprende: da próxima vez esse produto já vai pro corredor escolhido
  const prod = produtoDe(nome);
  if (!prod || prod.corredor !== corredor || prod.nome !== nome) {
    mudar("produto", normalizar(nome), { nome, corredor, ultimoPreco: prod?.ultimoPreco ?? null, vezes: prod?.vezes || 1 });
  }
  confirmarMudancas();
});
$("#btn-apagar").addEventListener("click", () => {
  $("#dlg-item").close();
  apagar(editando);
});

// ---------------------------------------------------------------- preço

const lerReais = (t) => {
  const v = parseFloat(String(t).replace(/[^\d,.-]/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", "."));
  return Number.isFinite(v) && v >= 0 ? Math.round(v * 100) / 100 : null;
};
const mostrarReais = (v) => (v == null ? "" : v.toFixed(2).replace(".", ","));

function abrirPreco(id) {
  const it = um("item", id);
  if (!it) return;
  editando = id;
  const n = fator(it.qtd);
  const verbo = it.feito ? "custou" : "custa";
  $("#preco-titulo").textContent = n > 1 ? `Quanto ${verbo} cada ${it.nome}?` : `Quanto ${verbo} ${it.qtd ? `${it.qtd} ` : ""}${it.nome}?`;
  const ultimo = produtoDe(it.nome)?.ultimoPreco;
  const atual = it.precoUn ?? (it.preco != null ? it.preco / n : null);
  $("#form-preco").preco.value = mostrarReais(atual ?? ultimo ?? null);
  $("#preco-nota").textContent = atual == null && ultimo != null
    ? "Esse é o preço da última vez. Mude se estiver diferente."
    : "Entra na soma da lista e aparece do lado do item na próxima compra.";
  mostrarContaPreco();
  $("#dlg-preco").showModal();
  const inp = $("#form-preco").preco;
  inp.focus();
  inp.select();
}
function mostrarContaPreco() {
  const it = editando && um("item", editando);
  const n = it ? fator(it.qtd) : 1;
  const v = lerReais($("#form-preco").preco.value);
  const p = $("#preco-conta");
  p.hidden = n <= 1;
  p.textContent = n > 1 ? `${n} × ${v != null ? real(v) : "R$ 0,00"} = ${real(Math.round((v || 0) * n * 100) / 100)}` : "";
}
$("#form-preco").preco.addEventListener("input", mostrarContaPreco);
// Enter / "concluído" no teclado guarda (sem isso o form usaria o primeiro botão, "Agora não")
const enterFecha = (inp, dlg, valor) => inp.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") { ev.preventDefault(); dlg.close(valor); }
});
enterFecha($("#form-preco").preco, $("#dlg-preco"), "guardar");
enterFecha($("#form-terminar").total, $("#dlg-terminar"), "terminar");
$("#dlg-preco").addEventListener("close", () => {
  const d = $("#dlg-preco");
  const it = editando && um("item", editando);
  if (d.returnValue !== "guardar" || !it) return;
  d.returnValue = "";
  const precoUn = lerReais($("#form-preco").preco.value);
  const preco = precoUn == null ? null : Math.round(precoUn * fator(it.qtd) * 100) / 100;
  mudar("item", it.id, { ...semId(it), preco, precoUn });
  if (precoUn != null) {
    const prod = produtoDe(it.nome);
    mudar("produto", normalizar(it.nome), {
      nome: prod?.nome || it.nome, corredor: prod?.corredor || it.corredor, vezes: prod?.vezes || 1, ultimoPreco: precoUn,
    });
  }
  confirmarMudancas();
});

// ---------------------------------------------------------------- terminar a compra

function abrirTerminar() {
  const pegos = todos("item").filter((i) => i.feito);
  const soma = pegos.reduce((s, i) => s + (i.preco || 0), 0);
  $("#terminar-nota").textContent = `${pegos.length === 1 ? "O item do carrinho sai" : `Os ${pegos.length} itens do carrinho saem`} da lista. O valor fica guardado em Gastos.`;
  $("#form-terminar").total.value = soma ? mostrarReais(soma) : "";
  $("#dlg-terminar").showModal();
}
$("#dlg-terminar").addEventListener("close", () => {
  const d = $("#dlg-terminar");
  if (d.returnValue !== "terminar") return;
  d.returnValue = "";
  const pegos = todos("item").filter((i) => i.feito);
  const total = lerReais($("#form-terminar").total.value);
  for (const i of pegos) mudar("item", i.id, semId(i), true);
  mudar("compra", novoId(), { data: Date.now(), total, itens: pegos.length, por: E.conta.membroId });
  confirmarMudancas();
  avisar(total ? `Compra de ${real(total)} guardada.` : "Compra guardada. A lista está limpa.");
});

// ---------------------------------------------------------------- avisos no celular (push)

const temPush = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const iphoneSemInstalar = /iPhone|iPad|iPod/.test(navigator.userAgent) && !navigator.standalone;

const deB64url = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

async function inscricaoAtual() {
  if (!temPush) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

async function ligarAvisos() {
  if (!temPush) return avisar(iphoneSemInstalar ? "No iPhone, instale o app na tela de início primeiro." : "Este navegador não tem avisos.");
  const permissao = await Notification.requestPermission();
  if (permissao !== "granted") {
    desenharAvisos();
    return avisar("O celular não deixou. Libere as notificações deste site nas configurações do navegador.");
  }
  try {
    await inscrever();
    E.avisos = true;
    salvar();
    avisar("Pronto. Quando alguém mexer na lista, este celular avisa.");
  } catch (e) {
    if (e instanceof SemAcesso) return perdeuAcesso(e.message);
    avisar(e instanceof TypeError ? "Precisa de internet pra ligar os avisos." : "Não deu pra ligar os avisos agora. Tente de novo.");
  }
  desenharAvisos();
  mostrarCartaoAvisos();
}

// Pede a inscrição ao navegador (ou reaproveita a que já existe) e manda pro servidor
async function inscrever() {
  const { chave } = await api("push", null, "GET");
  if (!chave) throw new Error("Servidor sem chave de avisos.");
  const reg = await navigator.serviceWorker.ready;
  let insc = await reg.pushManager.getSubscription();
  const chaveAtual = insc?.options?.applicationServerKey;
  if (insc && chaveAtual && btoa(String.fromCharCode(...new Uint8Array(chaveAtual))) !== btoa(String.fromCharCode(...deB64url(chave)))) {
    await insc.unsubscribe();
    insc = null;
  }
  insc ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: deB64url(chave) });
  await api("push", insc.toJSON());
}

async function desligarAvisos(avisarServidor = true) {
  E.avisos = false;
  salvar();
  try {
    const insc = await inscricaoAtual();
    if (insc) {
      if (avisarServidor) await api("push", { endpoint: insc.endpoint }, "DELETE").catch(() => {});
      await insc.unsubscribe();
    }
  } catch { /* sem service worker: nada pra desligar */ }
  desenharAvisos();
}

// Ao abrir o app, confere se a inscrição continua de pé (o navegador às vezes troca)
async function conferirAvisos() {
  if (!E.avisos || !temPush || !E.conta) return;
  if (Notification.permission !== "granted") return desligarAvisos(false);
  try { await inscrever(); } catch { /* tenta de novo na próxima vez */ }
}

function mostrarCartaoAvisos() {
  $("#cartao-avisos").hidden = !(temPush && E.conta && !E.avisos && !E.avisosDispensado
    && Notification.permission === "default" && E.membros.length > 1);
}

function desenharAvisos() {
  const nota = $("#avisos-nota");
  const botao = $("#btn-avisos");
  botao.hidden = false;
  if (!temPush) {
    botao.hidden = true;
    nota.textContent = iphoneSemInstalar
      ? "No iPhone, os avisos só funcionam com o app instalado: toque em Compartilhar e depois em Adicionar à Tela de Início."
      : "Este navegador não tem avisos. No Chrome ou no Firefox eles funcionam.";
  } else if (Notification.permission === "denied") {
    botao.hidden = true;
    nota.textContent = "As notificações deste site estão bloqueadas. Libere nas configurações do navegador e volte aqui.";
  } else if (E.avisos) {
    nota.textContent = "Ligados. Este celular avisa quando alguém da família mexe na lista.";
    botao.textContent = "Desligar avisos";
  } else {
    nota.textContent = "Desligados. Ligue pra saber quando alguém da família põe, tira ou pega um item.";
    botao.textContent = "Ligar avisos";
  }
}

$("#btn-avisos").addEventListener("click", () => (E.avisos ? desligarAvisos() : ligarAvisos()));
$("#btn-avisos-ligar").addEventListener("click", ligarAvisos);
$("#btn-avisos-depois").addEventListener("click", () => {
  E.avisosDispensado = true;
  salvar();
  mostrarCartaoAvisos();
  avisar("Tudo bem. Dá pra ligar depois nos Ajustes (os três pontinhos).");
});
navigator.serviceWorker?.addEventListener("message", (ev) => {
  if (ev.data?.tipo === "sincronizar") agendarSync(0);
});

// ---------------------------------------------------------------- família

function linkConvite() {
  return `${location.origin}/#entrar=${E.conta.listaId}.${E.convite}`;
}

function desenharFamilia() {
  const qr = $("#qr");
  if (E.convite && window.qrcode) {
    const q = qrcode(0, "M");
    q.addData(linkConvite());
    q.make();
    qr.innerHTML = q.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
  } else {
    qr.textContent = "Abra o app com internet uma vez pra gerar o convite.";
  }
  $("#membros").innerHTML = E.membros.map((m) => m.id === E.conta.membroId
    ? `<li><span>${esc(m.nome)}<small>(você)</small></span></li>`
    : `<li><span>${esc(m.nome)}</span><button class="botao botao-perigo" data-tirar="${esc(m.id)}" data-nome="${esc(m.nome)}">Tirar</button></li>`
  ).join("");
}

$("#btn-familia").addEventListener("click", () => {
  desenharFamilia();
  $("#dlg-familia").showModal();
  agendarSync(0);
});
$("#btn-copiar").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText(linkConvite()); avisar("Link copiado."); }
  catch { prompt("Copie o link:", linkConvite()); }
});
$("#btn-compartilhar").addEventListener("click", async () => {
  const dados = { title: "lily.cesta", text: `Entra na lista de compras "${E.nomeLista}":`, url: linkConvite() };
  if (navigator.share) {
    try { await navigator.share(dados); } catch { /* a pessoa desistiu */ }
  } else {
    $("#btn-copiar").click();
  }
});
$("#btn-novo-convite").addEventListener("click", async () => {
  if (!confirm("Gerar um link novo? O link e o QR code antigos param de funcionar.")) return;
  try {
    const r = await api("convite");
    E.convite = r.convite;
    salvar();
    desenharFamilia();
    avisar("Link novo pronto. O antigo não funciona mais.");
  } catch (e) {
    if (e instanceof SemAcesso) return perdeuAcesso(e.message);
    avisar("Precisa de internet pra gerar um link novo.");
  }
});
$("#membros").addEventListener("click", async (ev) => {
  const b = ev.target.closest("[data-tirar]");
  if (!b || !confirm(`Tirar ${b.dataset.nome} da lista? Pra voltar, a pessoa vai precisar de um link novo.`)) return;
  try {
    await api(`membros/${encodeURIComponent(b.dataset.tirar)}`, null, "DELETE");
    E.membros = E.membros.filter((m) => m.id !== b.dataset.tirar);
    salvar();
    desenharFamilia();
    if (confirm(`${b.dataset.nome} saiu da lista. Gerar um link novo também, pra essa pessoa não voltar pelo link antigo?`)) {
      $("#btn-novo-convite").click();
    }
  } catch (e) {
    if (e instanceof SemAcesso) return perdeuAcesso(e.message);
    avisar(e instanceof TypeError ? "Precisa de internet pra tirar alguém." : e.message);
  }
});

// ---------------------------------------------------------------- ajustes e gastos

$("#btn-menu").addEventListener("click", () => {
  const compras = todos("compra").filter((c) => c.total != null);
  const meses = new Map();
  for (const c of compras) {
    const d = new Date(c.data);
    const chave = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const m = meses.get(chave) || { data: d, total: 0, vezes: 0 };
    m.total += c.total; m.vezes += 1;
    meses.set(chave, m);
  }
  const linhas = [...meses.entries()].sort((a, b) => b[0].localeCompare(a[0])).slice(0, 12);
  $("#gastos").innerHTML = linhas.length
    ? `<ul class="gastos">${linhas.map(([, m]) => {
        const nome = mesAno.format(m.data);
        return `<li><span>${nome.charAt(0).toUpperCase() + nome.slice(1)}<small>${m.vezes === 1 ? "1 compra" : `${m.vezes} compras`}</small></span><b>${real(m.total)}</b></li>`;
      }).join("")}</ul>`
    : `<p class="folha-nota">Quando terminar uma compra e anotar quanto deu no caixa, o total do mês aparece aqui.</p>`;
  document.querySelectorAll('input[name="tema"]').forEach((r) => (r.checked = r.value === E.tema));
  document.querySelectorAll('input[name="estilo"]').forEach((r) => (r.checked = r.value === (E.estilo || "mercado")));
  mostrarCampoModo();
  desenharAvisos();
  $("#ajustes-quem").textContent = `Você está na lista "${E.nomeLista}" como ${E.conta.nome}.`;
  $("#dlg-ajustes").showModal();
});
document.querySelectorAll('input[name="tema"]').forEach((r) => r.addEventListener("change", () => {
  E.tema = r.value;
  salvar();
  aplicarTema();
}));
document.querySelectorAll('input[name="estilo"]').forEach((r) => r.addEventListener("change", () => {
  E.estilo = r.value;
  salvar();
  aplicarTema();
  mostrarCampoModo();
}));
function mostrarCampoModo() {
  const fixo = MODO_FIXO[E.estilo];
  $("#campo-modo").hidden = !!fixo;
  $("#modo-nota").hidden = !fixo;
  $("#modo-nota").textContent = fixo === "claro" ? "A Papelaria é sempre clara, como uma folha de caderno." : fixo === "escuro" ? "O Executive é sempre escuro." : "";
}
$("#btn-sair").addEventListener("click", async () => {
  if (!confirm("Sair desta lista? Ela some deste celular. Pra voltar, você vai precisar de um link de alguém da lista.")) return;
  await desligarAvisos(false);
  try { await api(`membros/${encodeURIComponent(E.conta.membroId)}`, null, "DELETE"); } catch { /* sem internet: sai só daqui */ }
  $("#dlg-ajustes").close();
  E = { ...vazio(), tema: E.tema, estilo: E.estilo };
  salvar();
  iniciar();
});

// fechar folhas tocando fora
document.querySelectorAll("dialog.folha").forEach((d) => d.addEventListener("click", (ev) => {
  if (ev.target === d) d.close();
}));

// ---------------------------------------------------------------- entrada

function convitePeloLink() {
  const m = /^#entrar=([\w-]+)\.([\w-]+)$/.exec(location.hash);
  return m ? { listaId: m[1], convite: m[2] } : null;
}

function mostrarErroInicio(msg) {
  const p = $("#inicio-erro");
  p.textContent = msg || "";
  p.hidden = !msg;
}

async function comecarConta(caminho, corpo, botao) {
  botao.disabled = true;
  mostrarErroInicio("");
  try {
    const r = await api(caminho, corpo);
    E = { ...vazio(), tema: E.tema, estilo: E.estilo, conta: { listaId: r.listaId, membroId: r.membroId, token: r.token, nome: corpo.nome.trim() }, nomeLista: r.nomeLista, convite: r.convite || "" };
    salvar();
    history.replaceState(null, "", location.pathname);
    iniciar();
  } catch (e) {
    mostrarErroInicio(e instanceof TypeError ? "Precisa de internet só agora, pra criar ou entrar na lista. Depois funciona sem." : e.message);
  } finally {
    botao.disabled = false;
  }
}

$("#form-criar").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const f = ev.target;
  comecarConta("listas", { nome: f.nome.value, nomeLista: f.nomeLista.value }, f.querySelector("button[type=submit]"));
});
$("#form-entrar").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const conv = convitePeloLink();
  if (!conv) return iniciar();
  comecarConta("entrar", { nome: ev.target.nome.value, ...conv }, ev.target.querySelector("button[type=submit]"));
});
$("#btn-criar-propria").addEventListener("click", () => {
  history.replaceState(null, "", location.pathname);
  iniciar();
});

function iniciar() {
  aplicarTema();
  const conv = convitePeloLink();
  if (conv && E.conta) {
    if (conv.listaId === E.conta.listaId) {
      history.replaceState(null, "", location.pathname);
    } else if (confirm(`Você abriu o convite de outra lista. Sair da lista "${E.nomeLista}" deste celular e entrar na nova?`)) {
      E = { ...vazio(), tema: E.tema, estilo: E.estilo };
      salvar();
    } else {
      history.replaceState(null, "", location.pathname);
    }
  }
  const temConta = !!E.conta;
  $("#tela-app").hidden = !temConta;
  $("#tela-inicio").hidden = temConta;
  if (!temConta) {
    const entrando = !!convitePeloLink();
    $("#form-entrar").hidden = !entrando;
    $("#form-criar").hidden = entrando;
    mostrarErroInicio("");
    return;
  }
  desenhar();
  agendarSync(0);
  conferirAvisos();
  limparNotificacoes();
}

addEventListener("hashchange", iniciar);
// ---------------------------------------------------------------- apoio
// Depois de umas 15 aberturas, um aviso só, uma única vez, convidando a apoiar.
// Fica fora do estado da lista (E) pra não sumir quando a pessoa sai de uma lista.
const APOIO = "https://lily-ecosystem.pages.dev/apoiar";
function talvezLembrarApoio() {
  try {
    if (localStorage.getItem("lily-apoio-lembrado")) return;
    const n = Number(localStorage.getItem("lily-aberturas") || 0) + 1;
    localStorage.setItem("lily-aberturas", String(n));
    if (n < 15) return;
    localStorage.setItem("lily-apoio-lembrado", "1");
    setTimeout(() => avisar("A cesta é feita por uma pessoa só. Curtiu?", () => open(APOIO, "_blank", "noopener"), "☕ Apoiar"), 4000);
  } catch { /* sem localStorage: deixa quieto */ }
}

iniciar();
if (E.conta) talvezLembrarApoio();

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}
