-- Banco do lily.cesta (Cloudflare D1, que é um SQLite)
CREATE TABLE IF NOT EXISTS listas (
  id            TEXT PRIMARY KEY,
  nome          TEXT NOT NULL,
  convite       TEXT NOT NULL,
  rev           INTEGER NOT NULL DEFAULT 0,
  criada        INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS membros (
  id          TEXT PRIMARY KEY,
  lista_id    TEXT NOT NULL,
  nome        TEXT NOT NULL,
  token_hash  TEXT NOT NULL UNIQUE,
  entrou      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS membros_lista ON membros(lista_id);

-- Tudo o que a família vê (itens, produtos conhecidos, compras feitas)
-- fica aqui como "linhas". Cada mudança ganha um número (rev) crescente,
-- e cada celular pergunta "o que mudou depois do número X?".
CREATE TABLE IF NOT EXISTS linhas (
  lista_id    TEXT NOT NULL,
  tipo        TEXT NOT NULL,
  id          TEXT NOT NULL,
  dados       TEXT NOT NULL,
  atualizado  INTEGER NOT NULL,
  apagado     INTEGER NOT NULL DEFAULT 0,
  rev         INTEGER NOT NULL,
  PRIMARY KEY (lista_id, tipo, id)
);
CREATE INDEX IF NOT EXISTS linhas_rev ON linhas(lista_id, rev);

-- Celulares que querem aviso quando alguém mexe na lista (Web Push)
CREATE TABLE IF NOT EXISTS inscricoes (
  endpoint    TEXT PRIMARY KEY,
  membro_id   TEXT NOT NULL,
  lista_id    TEXT NOT NULL,
  p256dh      TEXT NOT NULL,
  auth        TEXT NOT NULL,
  criada      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS inscricoes_lista ON inscricoes(lista_id);
