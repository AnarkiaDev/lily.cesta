// Corredores do mercado e as palavras que levam cada item pro corredor certo.
// A ordem dos corredores é a ordem em que aparecem na lista
// (mais ou menos o caminho de quem entra num mercado brasileiro).

export const CORREDORES = [
  { id: "hortifruti", nome: "Hortifruti" },
  { id: "padaria", nome: "Padaria" },
  { id: "acougue", nome: "Açougue e peixaria" },
  { id: "frios", nome: "Frios e laticínios" },
  { id: "mercearia", nome: "Mercearia" },
  { id: "matinais", nome: "Café da manhã" },
  { id: "bebidas", nome: "Bebidas" },
  { id: "congelados", nome: "Congelados" },
  { id: "limpeza", nome: "Limpeza" },
  { id: "higiene", nome: "Higiene" },
  { id: "pet", nome: "Pet" },
  { id: "outros", nome: "Outros" },
];

const PALAVRAS = {
  hortifruti: `alface tomate cebola alho batata cenoura beterraba abobrinha abobora chuchu pepino pimentao
    brocolis couve repolho espinafre rucula agriao cheiro-verde salsinha cebolinha coentro hortela manjericao
    banana maca laranja limao mamao manga abacaxi melancia melao uva morango pera abacate kiwi maracuja goiaba
    tangerina mexerica pessego ameixa coco mandioca aipim macaxeira inhame gengibre milho vagem quiabo jilo
    berinjela cogumelo champignon ovo ovos verdura legume fruta salada`,
  padaria: `pao paes bisnaguinha baguete broa bolo rosca croissant torrada sonho pao-de-queijo`,
  acougue: `carne frango peito coxa sobrecoxa asa file alcatra picanha patinho acem musculo costela linguica
    calabresa bacon pernil lombo bisteca carne-moida moida figado peixe tilapia salmao sardinha camarao bacalhau
    hamburguer almondega`,
  frios: `leite queijo mussarela muçarela presunto mortadela salame peito-de-peru iogurte requeijao manteiga
    margarina creme-de-leite nata coalhada ricota parmesao catupiry danone petit-suisse`,
  mercearia: `arroz feijao macarrao espaguete lasanha farinha fuba acucar sal oleo azeite vinagre molho
    extrato catchup ketchup maionese mostarda tempero caldo sazon colorau pimenta oregano cominho lentilha
    grao-de-bico ervilha milho-verde atum sardinha-lata palmito azeitona farofa trigo amido maizena fermento
    gelatina leite-condensado creme chocolate bombom bala biscoito bolacha salgadinho pipoca amendoim
    castanha granola aveia tapioca polvilho miojo pure enlatado conserva`,
  matinais: `cafe capsula achocolatado nescau toddy cha cereal sucrilhos mel geleia adocante`,
  bebidas: `agua refrigerante coca guarana suco cerveja vinho cachaca vodka whisky energetico isotonico
    agua-de-coco refri`,
  congelados: `sorvete pizza lasanha-congelada nuggets empanado batata-frita polpa gelo picole`,
  limpeza: `detergente sabao lava-roupa amaciante agua-sanitaria cloro desinfetante alcool esponja palha-de-aco
    bombril vassoura rodo pano saco-de-lixo lixo multiuso limpa-vidro tira-manchas veja pinho lustra-moveis
    inseticida papel-toalha guardanapo papel-aluminio filme-pvc filtro-de-cafe vela fosforo pilha lampada`,
  higiene: `papel-higienico shampoo xampu condicionador sabonete creme-dental pasta-de-dente escova-de-dente
    fio-dental desodorante absorvente fralda lenco cotonete algodao barbeador gilete protetor-solar
    hidratante enxaguante curativo band-aid`,
  pet: `racao areia-de-gato petisco-pet sache`,
};

export function normalizar(texto) {
  return String(texto)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// "pão de queijo" e "pao-de-queijo" viram a mesma chave
const chave = (t) => normalizar(t).replace(/[\s-]+/g, "-");
const singular = (p) => p.replace(/(oes|aes)$/, "ao").replace(/s$/, "");

const INDICE = new Map();
for (const [corredor, lista] of Object.entries(PALAVRAS)) {
  for (const p of lista.split(/\s+/).filter(Boolean)) {
    const k = chave(p);
    if (!INDICE.has(k)) INDICE.set(k, corredor);
    if (!INDICE.has(singular(k))) INDICE.set(singular(k), corredor);
  }
}

// Procura primeiro a frase inteira ("leite condensado"), depois pedaços
// de duas palavras e por fim palavra por palavra (da primeira pra última,
// porque em português o que importa vem antes: "molho de tomate" é mercearia).
export function adivinharCorredor(nome) {
  const inteiro = chave(nome);
  const todas = inteiro.split("-").filter(Boolean);
  const tentativas = [inteiro, singular(inteiro)];
  for (const n of [3, 2]) {
    for (let i = 0; i + n <= todas.length; i++) {
      const g = todas.slice(i, i + n).join("-");
      tentativas.push(g, singular(g));
    }
  }
  for (const p of todas) if (!["de", "da", "do", "com", "sem", "e"].includes(p)) tentativas.push(p, singular(p));
  for (const t of tentativas) if (INDICE.has(t)) return INDICE.get(t);
  return "outros";
}

// Entende o jeito que a gente escreve rápido:
//   "2 leite", "leite 2", "3x sabão", "arroz 5kg", "1,5 kg de carne", "1 dz ovos"
const UNIDADE = "(?:kg|g|gr|l|lt|ml|un|und|pct|pcte|cx|dz|duzia|lata|latas|garrafa|garrafas|pacote|pacotes|caixa|caixas|x)";
const QTD = `\\d+(?:[.,]\\d+)?\\s*${UNIDADE}?`;
const ANTES = new RegExp(`^(${QTD})\\s+(?:de\\s+)?(.+)$`, "i");
const DEPOIS = new RegExp(`^(.+?)\\s+(${QTD})$`, "i");

export function lerEntrada(texto) {
  const t = String(texto).replace(/\s+/g, " ").trim();
  if (!t) return null;
  let nome = t;
  let qtd = "";
  let m = ANTES.exec(t);
  if (m) { qtd = m[1]; nome = m[2]; }
  else if ((m = DEPOIS.exec(t))) { nome = m[1]; qtd = m[2]; }
  qtd = qtd.replace(/\s+/g, " ").replace(/(\d) (kg|g|gr|l|lt|ml|un|und|pct|pcte|cx|dz)$/i, "$1$2").replace(/^(\d+(?:[.,]\d+)?) ?x$/i, "$1").toLowerCase();
  if (qtd === "1") qtd = "";
  nome = nome.charAt(0).toUpperCase() + nome.slice(1);
  return { nome, qtd };
}
