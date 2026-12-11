# lily.cesta

A lista de compras da casa, compartilhada com a família. Quem está em casa anota, quem está no mercado já vê, mesmo sem sinal.

Faz parte do ecossistema Lily: https://lily-ecosystem.pages.dev

## O que faz

- **Separa por corredor sozinho.** Escreva `2 leite`, `arroz 5kg` ou `1,5 kg de carne moída` e cada item vai pro corredor certo. Se você mudar o corredor de um item, o app lembra da próxima vez.
- **Funciona sem internet.** A lista fica guardada no celular. As mudanças esperam numa fila e vão sozinhas quando o sinal volta.
- **Compartilha sem conta.** "Chamar a família" mostra um link e um QR code. Quem abrir entra na lista, sem e-mail nem senha. Dá pra tirar alguém e gerar um link novo.
- **Soma a lista.** Cada item tem um botão **+ preço** (em `2 leite`, o preço é de cada um). O total da lista fica sempre à vista em cima do campo de digitar.
- **Lembra o preço.** Na próxima compra, o preço da última vez aparece numa etiqueta ao lado do item. É só tocar nela pra confirmar.
- **Avisa no celular.** Quem ligar os avisos recebe uma notificação quando alguém da família põe, tira, muda ou pega um item, ou termina a compra. Os avisos da mesma lista se juntam numa notificação só. No iPhone, só com o app instalado na tela de início.
- **Guarda o gasto do mês.** "Terminei a compra" limpa o carrinho e guarda quanto deu no caixa.
- **Instala como app** pela tela inicial (PWA).
- **Quatro temas:** Mercado (padrão), NeoBank, Papelaria e Executive. Mercado e NeoBank têm claro e escuro.

## Como é feito

- `public/`: o app, em HTML, CSS e JavaScript puros, sem etapa de build. Fontes Barlow, Manrope, Patrick Hand e Cormorant Garamond (OFL) e [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) (MIT) vêm junto, pra funcionar offline.
- `functions/api/`: a API, uma Cloudflare Pages Function.
- `lib/push.js`: envio das notificações (Web Push, RFC 8291 e 8292) só com WebCrypto, sem biblioteca.
- `schema.sql`: o banco (Cloudflare D1).

Cada mudança no banco recebe um número crescente. Cada celular manda a sua fila e pergunta "o que mudou depois do número X?". Quando duas pessoas mexem no mesmo item, vale a mudança mais recente. O servidor guarda só o hash do token de cada pessoa.

## Rodar no PC

```sh
npx wrangler d1 execute lily-cesta --local --file schema.sql
npx wrangler pages dev --port 8788
```

Depois abra http://127.0.0.1:8788.

Pros avisos, gere um par de chaves VAPID (P-256) e ponha no arquivo `.dev.vars` (fica fora do Git):

```
VAPID_PUBLIC=<chave pública em base64url>
VAPID_PRIVATE='<chave privada em JWK>'
```

## Publicar no Cloudflare

1. Crie o banco: `npx wrangler d1 create lily-cesta` e ponha o `database_id` no `wrangler.toml`.
2. Crie as tabelas: `npx wrangler d1 execute lily-cesta --remote --file schema.sql`.
3. Guarde as chaves dos avisos: `npx wrangler pages secret put VAPID_PUBLIC` e `npx wrangler pages secret put VAPID_PRIVATE`.
4. No Cloudflare Pages, ligue o projeto a este repositório (sem comando de build, pasta `public`).

Autor: Anarkia
