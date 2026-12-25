// Atualiza os textos das leis da Biblioteca a partir do Planalto.
// Roda toda semana no GitHub Actions (.github/workflows/biblioteca.yml) e também à mão:
//   node biblioteca/atualizar.mjs            (todas)
//   node biblioteca/atualizar.mjs lei-8080-1990 cdc-lei-8078-1990
//
// Para cada lei: baixa a página, limpa (tira o texto revogado/riscado), confere que nenhum
// trecho riscado do original ficou no texto limpo e só então grava textos/<slug>.json.
// Se a página não abrir ou a conferência falhar, mantém o texto anterior e registra o erro
// em indice.json (o workflow abre um aviso no GitHub).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodificarPlanalto, limparPlanalto } from './limparPlanalto.js';
import { LISTA, PLANALTO } from './fontes.mjs';

const VERSAO_PARSER = 1;
const PASTA = path.dirname(fileURLToPath(import.meta.url));
const TEXTOS = path.join(PASTA, 'textos');
const INDICE = path.join(PASTA, 'indice.json');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';

async function baixar(url, tentativas = 3) {
  let ultimo;
  for (let t = 1; t <= tentativas; t++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(90000), redirect: 'follow' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return new Uint8Array(await r.arrayBuffer());
    } catch (e) {
      ultimo = e;
      await new Promise((ok) => setTimeout(ok, 3000 * t));
    }
  }
  throw ultimo;
}

// Conferência de segurança: nenhum trecho riscado (revogado) do original pode aparecer no texto limpo,
// a menos que o mesmo texto também exista sem risco no original.
const ENT = { nbsp: ' ', amp: '&', quot: '"', lt: '<', gt: '>', ordm: 'º', ordf: 'ª', sect: '§', ndash: '–', mdash: '—', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', atilde: 'ã', otilde: 'õ', ccedil: 'ç', acirc: 'â', ecirc: 'ê', ocirc: 'ô', agrave: 'à', Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú', Atilde: 'Ã', Otilde: 'Õ', Ccedil: 'Ç', Acirc: 'Â', Ecirc: 'Ê', Ocirc: 'Ô', Agrave: 'À', deg: 'º' };
const CP = { 150: '–', 151: '—', 147: '“', 148: '”', 145: '‘', 146: '’' };
const txt = (s) => s.replace(/<[^>]*>/g, ' ').replace(/&#(\d+);/g, (m, n) => CP[n] || String.fromCharCode(+n)).replace(/&([a-zA-Z]+);/g, (m, e) => ENT[e] ?? m);
const norm = (s) => txt(s).replace(/\([^()]*\)/g, ' ').replace(/[º°o](?=\s)/g, 'º').replace(/[–—-]/g, '-').replace(/[“”"]/g, '"').replace(/\s+/g, ' ').trim().toLowerCase();
const RISCADO = [/<(strike|s|del)(?:\s[^>]*)?>([\s\S]*?)<\/\1\s*>/gi, /<(span|p|font)[^>]*line-through[^>]*>([\s\S]*?)<\/\1\s*>/gi];

function conferirRiscados(original, textoLimpo) {
  const trechos = RISCADO.flatMap((re) => [...original.matchAll(re)].map((m) => m[2]));
  let semRisco = original;
  for (const re of RISCADO) semRisco = semRisco.replace(re, ' ');
  const saida = norm(textoLimpo.replace(/\n/g, ' '));
  const limpo = norm(semRisco);
  const violacoes = [];
  for (const t of trechos.map(norm)) {
    if (t.length < 60 || !saida.includes(t) || limpo.includes(t)) continue;
    violacoes.push(t.slice(0, 160));
  }
  return violacoes;
}

function lerJson(arquivo, padrao) {
  try { return JSON.parse(fs.readFileSync(arquivo, 'utf8')); } catch { return padrao; }
}

async function processar([slug, caminho, obs], anterior) {
  const url = PLANALTO + caminho;
  const agora = new Date().toISOString();
  try {
    const bytes = await baixar(url);
    const original = decodificarPlanalto(bytes);
    const r = await limparPlanalto(original, { url });
    if (!r.html || r.artigos < 1) throw new Error('texto vazio depois da limpeza');
    const violacoes = conferirRiscados(original, r.texto);
    if (violacoes.length) throw new Error(`conferência falhou: ${violacoes.length} trecho(s) revogado(s) apareceriam como vigentes`);
    if (anterior?.artigos && r.artigos < anterior.artigos * 0.8) throw new Error(`queda suspeita no número de artigos (${anterior.artigos} → ${r.artigos})`);

    const mudou = !anterior || anterior.hash !== r.hash || anterior.versao_parser !== VERSAO_PARSER;
    const alterado_em = mudou ? agora : anterior.alterado_em || anterior.capturado_em || agora;
    if (mudou) {
      fs.writeFileSync(path.join(TEXTOS, `${slug}.json`), JSON.stringify({
        slug, url, titulo: r.titulo, ementa: r.ementa, html: r.html, hash: r.hash,
        artigos: r.artigos, capturado_em: agora, alterado_em, versao_parser: VERSAO_PARSER,
      }));
    }
    return { slug, url, titulo: r.titulo, ementa: r.ementa, artigos: r.artigos, hash: r.hash, bytes: Buffer.byteLength(r.html),
      ok: true, erro: null, mudou, verificado_em: agora, alterado_em, versao_parser: VERSAO_PARSER, observacao_versao: obs };
  } catch (e) {
    return { ...(anterior || { slug, url, observacao_versao: obs }), ok: false, erro: String(e?.message || e), mudou: false, tentado_em: agora };
  }
}

fs.mkdirSync(TEXTOS, { recursive: true });
const filtro = process.argv.slice(2);
const alvo = filtro.length ? LISTA.filter((x) => filtro.includes(x[0])) : LISTA;
const antes = new Map(lerJson(INDICE, { leis: [] }).leis.map((x) => [x.slug, x]));
const resultados = [];
const fila = [...alvo];
await Promise.all(Array.from({ length: 4 }, async () => {
  while (fila.length) { const item = fila.shift(); resultados.push(await processar(item, antes.get(item[0]))); }
}));
for (const r of resultados) antes.set(r.slug, r);
const ordem = new Map(LISTA.map((x, i) => [x[0], i]));
const leis = [...antes.values()].filter((x) => ordem.has(x.slug)).sort((a, b) => ordem.get(a.slug) - ordem.get(b.slug));
fs.writeFileSync(INDICE, JSON.stringify({ atualizado_em: new Date().toISOString(), leis }, null, 1) + '\n');

const erros = resultados.filter((r) => !r.ok);
for (const r of resultados) console.log(`${r.ok ? (r.mudou ? 'MUDOU' : 'igual') : 'ERRO '} ${r.slug}${r.ok ? ` (${r.artigos} artigos)` : ` — ${r.erro}`}`);
if (erros.length) {
  fs.writeFileSync(path.join(PASTA, '..', 'biblioteca-erros.txt'), erros.map((r) => `- ${r.slug}: ${r.erro} (${r.url})`).join('\n') + '\n');
}
