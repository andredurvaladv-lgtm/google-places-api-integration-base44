// limparPlanalto.js — extrai o texto vigente de uma página de lei do Planalto
// (planalto.gov.br/ccivil_03), sem dependências e sem DOM.
// Roda em Cloudflare Workers, Node >= 18 e navegadores.
//
// Exporta:
//   decodificarPlanalto(bytes: Uint8Array) -> string
//   limparPlanalto(html: string, { url }) -> Promise<{ titulo, ementa, html, texto, artigos,
//                                               ultimoArtigo, hash, avisos }>
//   sha256Hex(texto: string) -> Promise<string>
//
// Regras principais:
//   * texto riscado (<strike>, <s>, <del>, style "text-decoration: line-through") é descartado;
//   * dispositivo inteiramente revogado vira "rótulo + nota", p.ex. "Art. 5º (Revogado pela Lei nº ...)";
//   * notas "(Redação dada ...)", "(Incluído ...)", "(Vide ...)", "(Revogado ...)" etc. ficam em <small>;
//   * cabeçalho (Presidência da República / Casa Civil / Subchefia...), links do cabeçalho,
//     assinaturas e "Este texto não substitui..." são removidos;
//   * saída HTML só com p, h2, h3, strong, small, br (id="art-N" nos artigos).

/* ------------------------------------------------------------------ */
/* 1. Decodificação                                                    */
/* ------------------------------------------------------------------ */

// Faixa 0x80–0x9F do windows-1252 (o resto coincide com ISO-8859-1).
const CP1252_ALTO = [
  0x20ac, 0x81, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x8d, 0x017d, 0x8f,
  0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x9d, 0x017e, 0x0178,
];

function utf8Valido(bytes) {
  let multibyte = false;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b < 0x80) continue;
    let n;
    if (b >= 0xc2 && b <= 0xdf) n = 1;
    else if (b >= 0xe0 && b <= 0xef) n = 2;
    else if (b >= 0xf0 && b <= 0xf4) n = 3;
    else return false;
    for (let k = 1; k <= n; k++) {
      const c = bytes[i + k];
      if (c === undefined || (c & 0xc0) !== 0x80) return false;
    }
    i += n;
    multibyte = true;
  }
  return multibyte;
}

function decodificarUtf8(bytes) {
  if (typeof TextDecoder !== 'undefined') return new TextDecoder('utf-8').decode(bytes);
  // fallback manual
  let out = '';
  const parts = [];
  for (let i = 0; i < bytes.length; ) {
    const b = bytes[i];
    let cp;
    if (b < 0x80) { cp = b; i += 1; }
    else if (b < 0xe0) { cp = ((b & 0x1f) << 6) | (bytes[i + 1] & 0x3f); i += 2; }
    else if (b < 0xf0) { cp = ((b & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f); i += 3; }
    else { cp = ((b & 0x07) << 18) | ((bytes[i + 1] & 0x3f) << 12) | ((bytes[i + 2] & 0x3f) << 6) | (bytes[i + 3] & 0x3f); i += 4; }
    out += String.fromCodePoint(cp);
    if (out.length > 8192) { parts.push(out); out = ''; }
  }
  parts.push(out);
  return parts.join('');
}

function decodificarCp1252(bytes) {
  const parts = [];
  const CH = 8192;
  for (let i = 0; i < bytes.length; i += CH) {
    const fim = Math.min(bytes.length, i + CH);
    const cps = new Array(fim - i);
    for (let j = i; j < fim; j++) {
      const b = bytes[j];
      cps[j - i] = b >= 0x80 && b <= 0x9f ? CP1252_ALTO[b - 0x80] : b;
    }
    parts.push(String.fromCharCode.apply(null, cps));
  }
  return parts.join('');
}

/** Detecta o charset: BOM, depois <meta charset>, depois heurística de UTF-8 válido. */
export function detectarCharset(bytes) {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'utf-8';
  const n = Math.min(bytes.length, 8192);
  let head = '';
  for (let i = 0; i < n; i++) head += String.fromCharCode(bytes[i]);
  const m = head.match(/<meta[^>]*charset\s*=\s*["']?\s*([\w-]+)/i);
  if (m) {
    const c = m[1].toLowerCase();
    if (c === 'utf-8' || c === 'utf8') return utf8Valido(bytes) || !/[\x80-\xff]/.test(head) ? 'utf-8' : 'windows-1252';
    return 'windows-1252'; // iso-8859-1, latin1, windows-1252: tratados como 1252 (superconjunto prático)
  }
  return utf8Valido(bytes) ? 'utf-8' : 'windows-1252';
}

export function decodificarPlanalto(bytes) {
  if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
  const cs = detectarCharset(bytes);
  let s = cs === 'utf-8' ? decodificarUtf8(bytes) : decodificarCp1252(bytes);
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  return s;
}

/* ------------------------------------------------------------------ */
/* 2. Entidades HTML                                                   */
/* ------------------------------------------------------------------ */

const ENT = {
  nbsp: 160, amp: 38, lt: 60, gt: 62, quot: 34, apos: 39, sect: 167, ordm: 186, ordf: 170, deg: 176, para: 182,
  middot: 183, laquo: 171, raquo: 187, copy: 169, reg: 174, shy: 173, euro: 8364, ndash: 8211, mdash: 8212,
  lsquo: 8216, rsquo: 8217, sbquo: 8218, ldquo: 8220, rdquo: 8221, bdquo: 8222, hellip: 8230, bull: 8226,
  frac12: 189, frac14: 188, frac34: 190, sup1: 185, sup2: 178, sup3: 179, times: 215, divide: 247, plusmn: 177,
  micro: 181, iexcl: 161, iquest: 191, cent: 162, pound: 163, yen: 165, curren: 164, brvbar: 166, uml: 168,
  not: 172, macr: 175, acute: 180, cedil: 184, trade: 8482, dagger: 8224, Dagger: 8225, permil: 8240, ensp: 8194,
  emsp: 8195, thinsp: 8201, zwnj: 8204, zwj: 8205, lrm: 8206, rlm: 8207, minus: 8722, le: 8804, ge: 8805, ne: 8800,
  AElig: 198, aelig: 230, szlig: 223, ETH: 208, eth: 240, THORN: 222, thorn: 254, OElig: 338, oelig: 339,
};
// letras acentuadas latinas
(() => {
  const base = { A: [192, 'grave', 'acute', 'circ', 'tilde', 'uml', 'ring'], E: [200, 'grave', 'acute', 'circ', 'uml'],
    I: [204, 'grave', 'acute', 'circ', 'uml'], O: [210, 'grave', 'acute', 'circ', 'tilde', 'uml'], U: [217, 'grave', 'acute', 'circ', 'uml'] };
  for (const [L, [start, ...nomes]] of Object.entries(base)) {
    nomes.forEach((nm, i) => { ENT[L + nm] = start + i; ENT[L.toLowerCase() + nm] = start + 32 + i; });
  }
  ENT.Ntilde = 209; ENT.ntilde = 241; ENT.Ccedil = 199; ENT.ccedil = 231; ENT.Yacute = 221; ENT.yacute = 253;
  ENT.yuml = 255; ENT.Oslash = 216; ENT.oslash = 248; ENT.Scaron = 352; ENT.scaron = 353;
})();

function decodificarEntidades(s) {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);?/g, (m, e) => {
    let cp;
    if (e[0] === '#') {
      cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (cp >= 0x80 && cp <= 0x9f) cp = CP1252_ALTO[cp - 0x80]; // &#150; etc. (comum em HTML do Word)
    } else {
      cp = ENT[e];
      if (cp === undefined) return m;
    }
    if (!cp || cp > 0x10ffff) return m;
    return String.fromCodePoint(cp);
  });
}

function escaparHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/* ------------------------------------------------------------------ */
/* 3. Tokenização e extração de blocos                                 */
/* ------------------------------------------------------------------ */

const BLOCOS = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'ul', 'ol', 'td', 'th', 'tr', 'table',
  'tbody', 'thead', 'tfoot', 'blockquote', 'br', 'hr', 'center', 'body', 'dd', 'dt', 'dl', 'pre', 'address', 'caption']);
const IGNORAR_CONTEUDO = new Set(['script', 'style', 'noscript', 'select', 'textarea', 'iframe', 'object', 'svg', 'math', 'template']);

function atributo(attrs, nome) {
  const re = new RegExp('(?:^|\\s)' + nome + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i');
  const m = attrs.match(re);
  return m ? (m[1] ?? m[2] ?? m[3] ?? '') : null;
}

function riscadoPorEstilo(style) {
  return !!style && /text-decoration(?:-line)?\s*:[^;"]*line-through/i.test(style);
}
function ocultoPorEstilo(style) {
  return !!style && /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(style);
}

/**
 * Converte o HTML numa lista de blocos { vis, risc, centro, negrito, emTabela, imgs }.
 * vis = texto visível (não riscado); risc = texto riscado do mesmo bloco.
 */
function extrairBlocos(html, avisos) {
  const blocos = [];
  let tituloTag = '';
  let segs = []; // {t, r}  (texto, riscado)
  let centroBloco = false;
  let negritoChars = 0, totalChars = 0;

  let strikeDepth = 0; // <strike>/<s>/<del> abertos
  const estilos = []; // {tag, risc, oculto}
  const pilhaTd = []; // {strikeDepth, estilos}
  let negrito = 0, sup = 0, inHead = false, inTitle = false, tdDepth = 0;
  let imgs = 0;

  const riscadoAgora = () => strikeDepth > 0 || estilos.some((e) => e.risc);
  const ocultoAgora = () => estilos.some((e) => e.oculto);

  const flush = () => {
    if (segs.length) {
      let vis = '', risc = '';
      for (const s of segs) { if (s.r) risc += s.t; else vis += s.t; }
      // ordem relativa: precisamos saber se o riscado vem antes do visível (para o rótulo)
      let primeiroRisc = '';
      for (const s of segs) { if (s.t.trim()) { primeiroRisc = s.r ? s.t : ''; break; } }
      const n = (x) => normalizarEspacos(x);
      const b = { vis: n(vis), risc: n(risc), comecaRiscado: !!primeiroRisc.trim(), centro: centroBloco,
        negrito: totalChars > 0 && negritoChars / totalChars > 0.8, emTabela: tdDepth > 0 };
      if (b.vis || b.risc) blocos.push(b);
    }
    segs = []; centroBloco = false; negritoChars = 0; totalChars = 0;
  };

  const re = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|<\?[^>]*>|<(\/?)([a-zA-Z][\w:.-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|[^<]+|</g;
  let m;
  while ((m = re.exec(html))) {
    const tok = m[0];
    if (m[2] === undefined) {
      // texto (ou comentário/doctype)
      if (tok[0] === '<' && tok.length > 1) continue; // comentário, doctype, <![if ...]>
      if (inTitle) { tituloTag += tok; continue; }
      if (inHead) continue;
      if (ocultoAgora()) continue;
      let t = decodificarEntidades(tok);
      if (sup > 0) {
        const tt = t.trim();
        if (/^[oº°]$/.test(tt)) t = 'º';
        else if (/^[aª]$/.test(tt)) t = 'ª';
      }
      const r = riscadoAgora();
      segs.push({ t, r });
      const len = t.replace(/\s+/g, '').length;
      if (!r) { totalChars += len; if (negrito > 0) negritoChars += len; }
      continue;
    }
    const fecha = m[1] === '/';
    const tag = m[2].toLowerCase();
    const attrs = m[3] || '';

    if (!fecha && IGNORAR_CONTEUDO.has(tag)) {
      // pula até o fechamento
      const fim = html.toLowerCase().indexOf('</' + tag, re.lastIndex);
      if (fim < 0) break;
      const gt = html.indexOf('>', fim);
      re.lastIndex = gt < 0 ? html.length : gt + 1;
      continue;
    }
    if (tag === 'head') { inHead = !fecha; continue; }
    if (tag === 'title') { inTitle = !fecha; continue; }
    if (tag === 'body' && !fecha) inHead = false;
    if (tag === 'img' && !fecha) {
      const src = atributo(attrs, 'src') || '';
      if (!/brastra|brasao|brasão/i.test(src)) imgs++;
      continue;
    }

    if (BLOCOS.has(tag)) {
      flush();
      // fronteira de bloco: spans estilizados (não "formatadores") morrem aqui
      for (let i = estilos.length - 1; i >= 0; i--) {
        const e = estilos[i];
        if (e.tag === 'span' || e.tag === 'a' || e.tag === 'sup' || e.tag === 'sub' || (e.tag === tag)) estilos.splice(i, 1);
      }
      if (tag === 'td' || tag === 'th') {
        if (!fecha) {
          pilhaTd.push({ strikeDepth, estilos: estilos.length });
          tdDepth++;
        } else if (pilhaTd.length) {
          const s = pilhaTd.pop();
          strikeDepth = s.strikeDepth;
          estilos.length = Math.min(estilos.length, s.estilos);
          tdDepth = Math.max(0, tdDepth - 1);
        }
      }
      if (tag === 'table' && fecha) {
        // fecha tds pendentes
        while (pilhaTd.length) { const s = pilhaTd.pop(); strikeDepth = s.strikeDepth; estilos.length = Math.min(estilos.length, s.estilos); }
        tdDepth = 0;
      }
      if (!fecha && tag !== 'br' && tag !== 'hr') {
        const align = (atributo(attrs, 'align') || '').toLowerCase();
        const style = atributo(attrs, 'style') || '';
        if (align === 'center' || /text-align\s*:\s*center/i.test(style) || tag === 'center') centroBloco = true;
        if (riscadoPorEstilo(style) || ocultoPorEstilo(style)) estilos.push({ tag, risc: riscadoPorEstilo(style), oculto: ocultoPorEstilo(style) });
      }
      continue;
    }

    if (tag === 'strike' || tag === 's' || tag === 'del') {
      if (!fecha) strikeDepth++;
      else if (strikeDepth > 0) strikeDepth--;
      continue;
    }
    if (tag === 'b' || tag === 'strong') { negrito = Math.max(0, negrito + (fecha ? -1 : 1)); }
    if (tag === 'sup') { sup = Math.max(0, sup + (fecha ? -1 : 1)); }
    if (tag === 'ins') continue;

    if (!fecha) {
      const style = atributo(attrs, 'style');
      if (style && (riscadoPorEstilo(style) || ocultoPorEstilo(style))) {
        estilos.push({ tag, risc: riscadoPorEstilo(style), oculto: ocultoPorEstilo(style) });
      } else if (style !== null || tag === 'span' || tag === 'font') {
        // marcador neutro para casar o fechamento corretamente
        estilos.push({ tag, risc: false, oculto: false });
      }
      if (/\/\s*$/.test(attrs) && estilos.length && estilos[estilos.length - 1].tag === tag) estilos.pop(); // auto-fechada
    } else {
      for (let i = estilos.length - 1; i >= 0; i--) {
        if (estilos[i].tag === tag) { estilos.splice(i, 1); break; }
      }
    }
  }
  flush();
  if (strikeDepth > 0) avisos.push(`<strike> sem fechamento no fim do documento (profundidade ${strikeDepth})`);
  if (imgs > 0) avisos.push(`${imgs} imagem(ns) no corpo ignorada(s) (anexos/tabelas em imagem não são reproduzidos)`);
  return { blocos, tituloTag: normalizarEspacos(decodificarEntidades(tituloTag)) };
}

function normalizarEspacos(s) {
  return s
    .replace(/\u00ad/g, '')
    .replace(/[\u200b-\u200f\ufeff]/g, '')
    .replace(/[\s\u00a0\u2002-\u200a\u3000]+/g, ' ')
    .trim();
}

/* ------------------------------------------------------------------ */
/* 4. Classificação                                                    */
/* ------------------------------------------------------------------ */

const NOTA_PALAVRAS = '(?:Reda[çc][ãa]o\\s+dada|Reda[çc][ãa]o\\s+original|Inclu[íi]d[oa]s?|Revogad[oa]s?|Vide|Vig[êe]ncia|Renumerad[oa]s?|Acrescid[oa]s?|Acrescentad[oa]s?|Regulamento|Regulamentad[oa]|Regulamenta[çc][ãa]o|Produ[çc][ãa]o\\s+de\\s+efeito|Promulga[çc][ãa]o|Vetad[oa]|VETADO|Suprimid[oa]|Transformad[oa]|Convertid[oa]|Express[ãa]o|Execu[çc][ãa]o\\s+suspensa|Declarad[oa]|Retificad[oa]|Restabelecid[oa]|Em\\s+vigor|Mantid[oa]|Prorrogad[oa]|Alterad[oa]|Revigorad[oa]|Ratificad[oa]|Inconstitucional|Suspens[oa]|Eficácia|Efic[áa]cia|Revoga[çc][ãa]o|Texto\\s+(?:original|compilado)|Partes?\\s+mantid|Nova\\s+reda[çc][ãa]o|Com\\s+reda[çc][ãa]o|Artigo\\s+(?:inclu|revog)|Par[áa]grafo\\s+(?:inclu|revog|renum)|Vig[eê]ncia\\s+encerrada|Medida\\s+Provis[óo]ria|Lei\\s+n|Decreto|Emenda|ADI|ADC|ADPF|Resolu[çc][ãa]o|Norma)';
const NOTA_INICIO = new RegExp('^\\(\\s*' + NOTA_PALAVRAS, 'i');

/** Palavras "soltas" (sem parênteses) que o Planalto usa como links de nota. */
const RE_NOTA_SOLTA = /^(?:Vig[êe]ncia(?:\s+encerrada)?|Regulamento|Regulamenta[çc][ãa]o|Produ[çc][ãa]o\s+de\s+efeitos?|Mensagem\s+de\s+veto|Promulga[çc][ãa]o(?:\s+partes?\s+vetadas?)?|Texto\s+compilado|Partes?\s+(?:vetadas?|mantidas?)|Convers[ãa]o\s+da\s+Medida\s+Provis[óo]ria\s+n[ºo°]\s*[\d.\-]+|Vide\s+(?:Lei|Decreto|Medida|Emenda|ADI|ADC|ADPF|art)[^.;()]{0,80})\s*[.;]?$/i;

/** Divide o texto em pedaços [{t, nota}], identificando notas entre parênteses balanceados. */
function separarNotas(texto) {
  const out = [];
  let i = 0, buf = '';
  while (i < texto.length) {
    const c = texto[i];
    if (c === '(' && NOTA_INICIO.test(texto.slice(i, i + 80))) {
      let prof = 0, j = i;
      for (; j < texto.length; j++) {
        if (texto[j] === '(') prof++;
        else if (texto[j] === ')') { prof--; if (prof === 0) break; }
      }
      if (j >= texto.length) {
        // parêntese não fechado: "(Vigência" / "(Regulamento" soltos viram nota; o resto é texto normal
        const ms = texto.slice(i).match(/^\(\s*(?:Vig[êe]ncia|Regulamento|Produ[çc][ãa]o\s+de\s+efeitos?)\s*/i);
        if (ms) { if (buf) out.push({ t: buf, nota: false }); buf = ''; out.push({ t: ms[0].trim() + ')', nota: true }); i += ms[0].length; continue; }
        buf += texto.slice(i); break;
      }
      if (buf) out.push({ t: buf, nota: false });
      buf = '';
      out.push({ t: texto.slice(i, j + 1), nota: true });
      i = j + 1;
      continue;
    }
    buf += c;
    i++;
  }
  if (buf) out.push({ t: buf, nota: false });
  // nota sem parênteses no fim de um pedaço: "... princípios: Incluído pela Emenda Constitucional nº 71, de 2012"
  for (let k = 0; k < out.length; k++) {
    const p = out[k];
    if (p.nota) continue;
    const m = p.t.match(/^([\s\S]*?)\s*((?:Inclu[íi]d[oa]s?|Reda[çc][ãa]o\s+dada|Revogad[oa]s?|Acrescid[oa]s?)\s+pel[oa]s?\s+(?:Lei|Emenda|Decreto|Medida|LC)[^()]{0,120}?\d{4})\s*\.?\s*$/);
    if (m && /\S/.test(m[1])) {
      let antes = m[1], nota = m[2];
      if (/\(\s*$/.test(antes)) { antes = antes.replace(/\(\s*$/, ''); nota = '(' + nota + ')'; } // "( Revogados pelo ..." sem ")"
      out.splice(k, 1, { t: antes, nota: false }, { t: nota, nota: true }); k++;
    }
    else if (m) p.nota = true;
  }
  // palavras de nota soltas ("Vigência", "Regulamento"...) — o pedaço inteiro precisa casar
  for (const p of out) if (!p.nota && RE_NOTA_SOLTA.test(p.t.trim())) p.nota = true;
  return out;
}

function soNotas(texto) {
  const p = separarNotas(texto);
  return p.length > 0 && p.some((x) => x.nota) && p.every((x) => x.nota || !x.t.replace(/[\s.;,\-–]/g, ''));
}
function semNotas(texto) {
  return separarNotas(texto).filter((x) => !x.nota).map((x) => x.t).join(' ').replace(/\s+/g, ' ').trim();
}
const RE_NOTA_REVOGACAO = /Revogad|Vetad|VETAD|Suprimid|Exclu[íi]d|Declarad[oa]\s+inconstitucional|Execu[çc][ãa]o\s+suspensa|Tornad[oa]\s+sem\s+efeito|Sem\s+efeito|Caducad|Prejudicad|Renumerad|\bADI\b|\bADPF\b|\bADC\b|inconstitucional/i;

// número de artigo: 1, 10, 1.620; ordinal opcional; sufixo -A / " A." (com cuidado: "Art. 373 - A duração" NÃO é sufixo)
const NUM = '(\\d{1,4}(?:\\.\\d{3})?)';
const ORD = '\\s*(?:º|°|o(?=[\\s.\\-–]))?';
const SUF = '(?:-([A-Z]{1,3})(?![A-Za-zÀ-ú])|\\s*[-–]?\\s*([A-Z]{1,3})(?=\\s*(?:[.\\-–(]|$)))?';
const RE_ART = new RegExp('^Art\\.?\\s*' + NUM + ORD + SUF + '\\s*[.\\-–]?');
const RE_ART_FAIXA = /^Art(?:s|igos)?\.?\s*(\d{1,4}(?:\.\d{3})?)\s*[º°]?\s*\.?\s*(?:a|até|ao|e)\s+(?:arts?\.?\s*)?(\d{1,4}(?:\.\d{3})?)/i;
const ROT_ART = 'Art\\.?\\s*\\d{1,4}(?:\\.\\d{3})?\\s*[º°]?' + SUF.replace(/\(([A-Z\[])/g, '(?:$1').replace(/\((?!\?)/g, '(?:') + '\\s*\\.?';
const ROT_PAR = '§\\s*\\d+\\s*[º°]?' + SUF.replace(/\((?!\?)/g, '(?:') + '\\s*\\.?';
const RE_ROTULO = new RegExp('^(?:' + ROT_ART + '|' + ROT_PAR + '|Par[áa]grafo\\s+[úu]nico\\.?(?:\\s*-)?|[IVXLCDM]+(?:\\s*-\\s*[A-Z](?![a-zà-ú]))?\\s*[-–—]|[a-z]\\)|\\d{1,3}\\)|\\d{1,3}\\s*[-–—](?=\\s))');
const RE_ROTULO_NEGRITO = new RegExp('^(\\s*)(' + ROT_ART + '|' + ROT_PAR + '|Par[áa]grafo\\s+[úu]nico\\.?)');

const RE_TITULO_ATO = /^(?:LEI\s+COMPLEMENTAR|LEI|DECRETO-LEI|DECRETO\s+LEGISLATIVO|DECRETO|EMENDA\s+CONSTITUCIONAL|MEDIDA\s+PROVIS[ÓO]RIA|CONSTITUI[ÇC][ÃA]O|ATO\s+INSTITUCIONAL)\b/;
const RE_INICIO_CORPO = /^(?:O\s+PRESIDENTE|A\s+PRESIDENTA|A\s+PRESIDENTE|O\s+VICE[-\s]PRESIDENTE|O\s+Presidente|A\s+Presidenta|O\s+CONGRESSO\s+NACIONAL|AS\s+MESAS|As\s+Mesas|PRE[ÂA]MBULO|N[óo]s,\s+representantes|Art\.?\s*1\s*[º°o]?\b|Art\.?\s*1\s*[º°o]?\.|OS\s+MINISTROS|O\s+CHEFE\s+DO\s+GOVERNO|O\s+PRESIDENTE\s+DA\s+C[ÂA]MARA)/;
const RE_LINK_CABECALHO = /^(?:\(?\s*(?:Mensagem\s+de\s+veto|Texto\s+compilado|Texto\s+original|Vig[êe]ncia|Regulamento|Regulamenta[çc][ãa]o|Convers[ãa]o|Convertid|Vide|Produ[çc][ãa]o\s+de\s+efeitos?|Promulga[çc][ãa]o|Partes?\s+mantid|Retifica|Exposi[çc][ãa]o\s+de\s+motivos|Mensagem|Veto|Vota[çc][ãa]o|[ÍI]ndice|Download|Publica[çc][ãa]o|Republica|Ver\s|Emendas?\s+Constitucionais|Ato\s+das\s+Disposi|ADCT|Revogad|Hist[óo]rico|Atualiza|Estrutura|Dados|Ed\.\s+extra|Edi[çc][ãa]o\s+extra|Anexo|Adequa|Ret\.|Pron[úu]ncia))/i;
const RE_TITULO_ESTRUTURA = /^(LIVRO|T[ÍI]TULO|CAP[ÍI]TULO|SE[ÇC][ÃA]O|Se[çc][ãa]o|SUBSE[ÇC][ÃA]O|Subse[çc][ãa]o|PARTE\s+(?:GERAL|ESPECIAL|PRIMEIRA|SEGUNDA)|LIVRO\s+COMPLEMENTAR|ATO\s+DAS\s+DISPOSI[ÇC][ÕO]ES|ANEXO|PRE[ÂA]MBULO)\b/;
const RE_FIM_ASSINATURA = /^(?:Bras[íi]lia|Rio\s+de\s+Janeiro|Bras[íi]lia\s*-\s*DF)\s*,\s*(?:em\s+)?\d{1,2}/i;
const RE_ESTE_TEXTO = /^(?:\*?\s*)?Este\s+texto\s+n[ãa]o\s+substitui/i;
const RE_ABRE_CITACAO = /^[“"«‘]/;
const RE_FECHA_CITACAO = /[”"»’]\s*(?:\(\s*(?:NR|AC|VETADO|vetado)\s*\))?\s*[.;,]?\s*$/;

function razaoMaiusculas(s) {
  const letras = s.replace(/\([^)]*\)/g, '').replace(/[^A-Za-zÀ-ÿ]/g, '');
  if (!letras) return 0;
  const mai = letras.replace(/[^A-ZÀ-Þ]/g, '').length;
  return mai / letras.length;
}

function corrigirOrdinais(s) {
  return s
    .replace(/^Art\.\s*\.\s*(?=\d)/, 'Art. ')                                   // "Art. . 154"
    .replace(/^(\d{1,2})\s*[º°]\s+(?=[A-ZÁÉÍÓÚÂÊÔÃÕÇ])/, '§ $1º ')                // "1º Nos casos..." (sem o "§" no original)
    .replace(/^Art\.?\s*(\d{1,3})\s+(\d{1,3})(?=\s*[º°.\-–])/, 'Art. $1$2')     // "Art. 5 7." (número partido)
    .replace(/(Art\.?\s*|§\s*)(\d{1,4}(?:\.\d{3})?)\s*(?:o|°|º)(?=[\s.,;:\-–]|$)/g, '$1$2º')
    .replace(/(\d)\s+([ºª])(?=[\s.,;:\-–]|$)/g, '$1$2')
    .replace(/\b(\d{1,2})o(?= de [a-zç]+ de \d{4})/g, '$1º');
}

function idArtigo(m) {
  const suf = m[2] || m[3];
  return m[1].replace(/\./g, '') + (suf ? '-' + suf.toLowerCase() : '');
}

/* ------------------------------------------------------------------ */
/* 5. Hash                                                             */
/* ------------------------------------------------------------------ */

export async function sha256Hex(texto) {
  const dados = new TextEncoder().encode(texto);
  const c = globalThis.crypto;
  if (c && c.subtle && typeof c.subtle.digest === 'function') {
    const buf = await c.subtle.digest('SHA-256', dados);
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  const nodeCrypto = await import('node:crypto');
  return nodeCrypto.createHash('sha256').update(dados).digest('hex');
}

/* ------------------------------------------------------------------ */
/* 6. Função principal                                                 */
/* ------------------------------------------------------------------ */

function renderTexto(texto, { negritarRotulo = true } = {}) {
  const partes = separarNotas(texto);
  let h = '';
  let primeiro = true;
  for (const p of partes) {
    if (p.nota) { h += ' <small>' + escaparHtml(p.t.trim()) + '</small> '; primeiro = false; continue; }
    let t = p.t;
    if (primeiro && negritarRotulo) {
      const m = t.match(RE_ROTULO_NEGRITO);
      if (m) { h += m[1] + '<strong>' + escaparHtml(m[2].trim()) + '</strong> '; t = t.slice(m[0].length).replace(/^\s+/, ''); }
    }
    h += escaparHtml(t);
    primeiro = false;
  }
  return h.replace(/\s+/g, ' ').replace(/<\/small>\s+([.;,:])/g, '</small>$1').trim();
}

function limparTextoPlano(t) {
  return t.replace(/\)\s+([.;,:])(?=\s|$)/g, ')$1').replace(/[ \t]+/g, ' ').trim();
}

function rotuloMaisNotas(texto) {
  const m = texto.match(RE_ROTULO);
  if (!m) return false;
  const resto = texto.slice(m[0].length);
  return !resto.replace(/[\s.;,\-–]/g, '') || soNotas(resto);
}

export async function limparPlanalto(html, { url = '' } = {}) {
  const avisos = [];
  const { blocos, tituloTag } = extrairBlocos(html, avisos);

  // ---- título
  const iTitulo = blocos.findIndex((b, i) => i < 200 && b.vis.length < 260 && RE_TITULO_ATO.test(b.vis) && razaoMaiusculas(b.vis) > 0.6);
  let titulo = iTitulo >= 0 ? blocos[iTitulo].vis : tituloTag;
  if (iTitulo < 0) avisos.push('título do ato não encontrado no corpo; usado <title>');
  titulo = corrigirOrdinais(semNotas(titulo)).replace(/\s*\.$/, '');

  // ---- início do corpo
  let iCorpo = -1;
  for (let i = Math.max(0, iTitulo + 1); i < blocos.length; i++) {
    const v = blocos[i].vis;
    if (RE_INICIO_CORPO.test(v) || (RE_TITULO_ESTRUTURA.test(v) && !/^ANEXO/.test(v) && v.length < 200)) { iCorpo = i; break; }
  }
  if (iCorpo < 0) { iCorpo = iTitulo + 1; avisos.push('início do corpo não identificado'); }

  // ---- ementa (blocos entre o título e o corpo que não são links do cabeçalho)
  const ementaPartes = [];
  for (let i = iTitulo + 1; i < iCorpo; i++) {
    const v = blocos[i].vis;
    if (!v || v.length < 25 || RE_LINK_CABECALHO.test(v) || soNotas(v)) continue;
    if (/Presid[êe]ncia da Rep[úu]blica|Casa Civil|Subchefia|Secretaria[- ]Geral|Secretaria Especial/i.test(v)) continue;
    ementaPartes.push(v);
  }
  const ementa = corrigirOrdinais(ementaPartes.join(' ').trim());

  // ---- corpo
  const saida = []; // {tipo, html, texto, art?, num?, vazio?, faixa?}
  let prefixoId = 'art-';
  let modoAssinatura = false;
  let rotuloPendente = null;
  let prevTodoRiscado = false, rotuloRiscado = null;
  let emCitacao = false, paragrafosCitacao = 0, inicioCitacao = '';
  let notasRevog = 0, notasDescartadas = 0, rotulosSoltos = 0, blocosRiscados = 0, charsRiscados = 0, charsVis = 0, tabelaCelulas = 0;
  let ultimoFoiTituloEstrutura = false;
  const faixas = [];

  for (let i = iCorpo; i < blocos.length; i++) {
    const b = blocos[i];
    charsRiscados += b.risc.length; charsVis += b.vis.length;
    let v = corrigirOrdinais(b.vis);
    const r = corrigirOrdinais(b.risc);

    // rodapé / assinaturas
    if (RE_ESTE_TEXTO.test(v)) { modoAssinatura = false; continue; }
    if (/^\*+\s*$/.test(v)) continue;
    if (RE_FIM_ASSINATURA.test(v) && v.length < 260 && !/^Art/.test(v) && !emCitacao) {
      saida.push({ tipo: 'p', html: '<em>' + escaparHtml(v) + '</em>', texto: v, data: true });
      modoAssinatura = true;
      continue;
    }
    if (modoAssinatura) {
      if (RE_TITULO_ESTRUTURA.test(v) || RE_ART.test(v)) modoAssinatura = false;
      else continue; // signatários, "Publicado no DOU" etc.
    }

    // bloco inteiramente riscado
    if (!v) {
      if (r) { blocosRiscados++; prevTodoRiscado = true; const mr = r.match(RE_ROTULO); rotuloRiscado = mr ? mr[0].trim() : null; }
      continue;
    }
    // sobrou só pontuação/símbolo (ex.: "§") do lado visível
    if (r && !/[A-Za-zÀ-ú0-9]/.test(v)) { prevTodoRiscado = true; continue; }

    // só notas no lado visível
    if (soNotas(v)) {
      const revog = RE_NOTA_REVOGACAO.test(v);
      let rot = null;
      if (r && b.comecaRiscado) { const mr = r.match(RE_ROTULO); if (mr) rot = mr[0].trim(); }
      if (!rot && prevTodoRiscado) rot = rotuloRiscado;
      const referenteAoRiscado = (r && b.comecaRiscado) || prevTodoRiscado;
      if (rot && revog) {
        v = rot.replace(/\s*[-–—]\s*$/, ' –') + ' ' + v.replace(/^[\s.;,\-–]+/, '');
        notasRevog++;
      } else if (referenteAoRiscado) {
        notasDescartadas++; // nota da redação antiga (ex.: "Vigência encerrada", "Redação dada pela MP ...")
        continue;
      } else {
        const ant = saida[saida.length - 1];
        if (ant && ant.tipo === 'p' && !ant.data) {
          ant.html += ' <small>' + escaparHtml(v) + '</small>';
          ant.texto += ' ' + v;
        } else saida.push({ tipo: 'p', html: '<small>' + escaparHtml(v) + '</small>', texto: v });
        continue;
      }
    }
    prevTodoRiscado = false; rotuloRiscado = null;

    // rótulo sem texto visível (o texto vigente vem no bloco seguinte ou foi riscado)
    const mRot = v.match(RE_ROTULO);
    if (mRot && !v.slice(mRot[0].length).replace(/[\s.;,]/g, '') && r) {
      rotuloPendente = mRot[0].trim();
      rotulosSoltos++;
      continue;
    }
    if (rotuloPendente) {
      if (!RE_ROTULO.test(v) && !RE_TITULO_ESTRUTURA.test(v) && !RE_ABRE_CITACAO.test(v)) v = rotuloPendente + ' ' + v;
      rotuloPendente = null;
    }

    // citações (texto de outra lei alterada, entre aspas): não contam como artigos desta lei
    const vs = semNotas(v);
    const abreC = (vs.match(/[“«]/g) || []).length, fechaC = (vs.match(/[”»]/g) || []).length, retas = (vs.match(/"/g) || []).length;
    let citacao = emCitacao;
    if (!emCitacao && RE_ABRE_CITACAO.test(v)) {
      inicioCitacao = v.slice(0, 90);
      citacao = true;
      // abre e fecha no mesmo parágrafo? (aspas equilibradas) -> não continua no próximo
      const equilibrado = abreC <= fechaC && retas % 2 === 0;
      emCitacao = !(equilibrado || RE_FECHA_CITACAO.test(vs));
    } else if (emCitacao) {
      if (RE_FECHA_CITACAO.test(vs) || fechaC > abreC || retas % 2 === 1) emCitacao = false;
    }
    if (citacao) paragrafosCitacao++;
    if (citacao) {
      saida.push({ tipo: 'p', html: renderTexto(v, { negritarRotulo: false }), texto: v, citacao: true });
      ultimoFoiTituloEstrutura = false;
      continue;
    }

    // títulos de estrutura
    if (RE_TITULO_ESTRUTURA.test(v) && v.length < 200 && !RE_ART.test(v)) {
      const nivel = /^(LIVRO|T[ÍI]TULO|PARTE|ATO\s+DAS|ANEXO|PRE[ÂA]MBULO)/i.test(v) ? 'h2' : 'h3';
      if (/^ATO\s+DAS\s+DISPOSI[ÇC][ÕO]ES\s+CONSTITUCIONAIS\s+TRANSIT/i.test(v)) prefixoId = 'adct-art-';
      if (/^ANEXO/.test(v)) prefixoId = 'anexo-art-';
      saida.push({ tipo: nivel, html: renderTexto(v, { negritarRotulo: false }), texto: v });
      ultimoFoiTituloEstrutura = true;
      continue;
    }
    // nome do capítulo/seção logo após o título de estrutura
    const ant = saida[saida.length - 1];
    if (ultimoFoiTituloEstrutura && ant && (ant.tipo === 'h2' || ant.tipo === 'h3') && !ant.temSub &&
        v.length < 220 && !RE_ROTULO.test(v) && (razaoMaiusculas(v) > 0.6 || b.negrito || b.centro)) {
      ant.html += '<br>' + renderTexto(v, { negritarRotulo: false });
      ant.texto += '\n' + v;
      ant.temSub = true;
      continue;
    }
    ultimoFoiTituloEstrutura = false;

    // linha isolada em maiúsculas (ex.: "DISPOSIÇÕES GERAIS") -> h3
    if (v.length < 160 && !RE_ROTULO.test(v) && razaoMaiusculas(v) > 0.85 && /[A-ZÀ-Þ]{3}/.test(v) &&
        !/^(O|A)\s+PRESIDENT|^O\s+CONGRESSO|^AS\s+MESAS/.test(v)) {
      saida.push({ tipo: 'h3', html: renderTexto(v, { negritarRotulo: false }), texto: v });
      ultimoFoiTituloEstrutura = true;
      continue;
    }

    if (b.emTabela && !RE_ROTULO.test(v)) tabelaCelulas++;

    const mFaixa = v.match(RE_ART_FAIXA);
    const mArt = v.match(RE_ART);
    if (mFaixa && !mArt) {
      const a = parseInt(mFaixa[1].replace(/\./g, ''), 10), z = parseInt(mFaixa[2].replace(/\./g, ''), 10);
      if (prefixoId === 'art-') faixas.push([a, z]);
      saida.push({ tipo: 'p', html: renderTexto(v), texto: v, art: prefixoId + a, num: prefixoId === 'art-' ? a : undefined, vazio: true, faixa: true });
      continue;
    }
    if (mArt) {
      const item = { tipo: 'p', html: renderTexto(v), texto: v, art: prefixoId + idArtigo(mArt), vazio: rotuloMaisNotas(v) };
      if (prefixoId === 'art-') item.num = parseInt(mArt[1].replace(/\./g, ''), 10);
      if (mFaixa && prefixoId === 'art-') faixas.push([parseInt(mFaixa[1].replace(/\./g, ''), 10), parseInt(mFaixa[2].replace(/\./g, ''), 10)]);
      saida.push(item);
      continue;
    }
    saida.push({ tipo: 'p', html: renderTexto(v), texto: v });
  }

  // ---- remove versões antigas de artigos repetidos (ex.: "Art. 31 (Revogado)" seguido de "Art. 31 <texto restabelecido>")
  const grupos = new Map();
  saida.forEach((s, i) => { if (s.art) { if (!grupos.has(s.art)) grupos.set(s.art, []); grupos.get(s.art).push(i); } });
  const remover = new Set();
  for (const idxs of grupos.values()) {
    if (idxs.length < 2 || !idxs.some((i) => !saida[i].vazio)) continue;
    for (const i of idxs) {
      if (!saida[i].vazio) continue;
      remover.add(i);
      for (let j = i + 1; j < saida.length && saida[j].tipo === 'p' && !saida[j].art && rotuloMaisNotas(saida[j].texto); j++) remover.add(j);
    }
  }
  const normal = (t) => t.replace(/\s+/g, ' ').trim();
  let repetidos = 0;
  for (let i = 1; i < saida.length; i++) {
    if (saida[i].tipo === 'p' && saida[i - 1].tipo === 'p' && normal(saida[i].texto) === normal(saida[i - 1].texto) && saida[i].texto.length > 3) { remover.add(i); repetidos++; }
  }
  if (repetidos) avisos.push(`${repetidos} parágrafo(s) repetido(s) em sequência no original removido(s)`);
  const final = saida.filter((_, i) => !remover.has(i));
  if (remover.size - repetidos > 0) avisos.push(`${remover.size - repetidos} parágrafo(s) de versão antiga (revogada/vigência encerrada) de artigo repetido removido(s)`);

  // ---- numeração reiniciada: decreto/decreto-lei que aprova uma consolidação ou regulamento
  //      (ex.: DL 5.452 arts. 1º-2º aprovam a CLT, que recomeça no art. 1º). Os artigos do ato
  //      aprovador ganham o prefixo "ato-art-".
  {
    let viuArt1 = false, inicioNovo = -1;
    for (let i = 0; i < final.length; i++) {
      const s = final[i];
      if (s.art === 'art-1') { if (viuArt1) { inicioNovo = i; break; } viuArt1 = true; }
    }
    if (inicioNovo > 0) {
      for (let i = 0; i < inicioNovo; i++) {
        const s = final[i];
        if (s.art && s.art.startsWith('art-')) { s.art = 'ato-' + s.art; delete s.num; }
      }
      avisos.push('numeração de artigos reinicia no corpo (ato aprovador + texto aprovado); artigos iniciais receberam id "ato-art-N"');
    }
  }

  // ---- ids, contagem
  const usados = new Map();
  const duplicados = [];
  const numerosArt = new Set();
  let artigos = 0, ultimoArtigo = 0;
  for (const s of final) {
    if (!s.art) continue;
    artigos++;
    let id = s.art;
    if (usados.has(id)) { const n = usados.get(id) + 1; usados.set(id, n); duplicados.push(id); id += '-' + n; } else usados.set(id, 1);
    s.id = id;
    if (s.num) { numerosArt.add(s.num); if (s.num > ultimoArtigo) ultimoArtigo = s.num; }
  }
  for (const [a, z] of faixas) for (let n = a; n <= z && n - a < 500; n++) numerosArt.add(n);

  // ---- avisos de qualidade
  if (duplicados.length) avisos.push(`rótulos de artigo repetidos (${duplicados.length}): ${duplicados.slice(0, 15).join(', ')}${duplicados.length > 15 ? '…' : ''} — conferir no original`);
  const lacunas = [];
  for (let n = 1; n <= ultimoArtigo; n++) if (!numerosArt.has(n)) lacunas.push(n);
  if (lacunas.length) avisos.push(`artigos ausentes na numeração 1..${ultimoArtigo}: ${lacunas.slice(0, 30).join(', ')}${lacunas.length > 30 ? '…' : ''}`);
  if (rotulosSoltos) avisos.push(`${rotulosSoltos} rótulo(s) cujo texto estava riscado foram reaproveitados no bloco seguinte ou descartados`);
  if (charsVis && charsRiscados / (charsVis + charsRiscados) > 0.6) avisos.push(`proporção alta de texto riscado (${Math.round(100 * charsRiscados / (charsVis + charsRiscados))}%) — conferir`);
  if (tabelaCelulas > 20) avisos.push(`${tabelaCelulas} células de tabela no corpo convertidas em parágrafos (conferir anexos/tabelas)`);
  if (emCitacao) avisos.push(`citação entre aspas aberta e não fechada até o fim do documento (começa em: "${inicioCitacao}")`);
  if (!ementa && !/constitui/i.test(titulo)) avisos.push('ementa não encontrada');
  if (rotuloPendente) avisos.push('rótulo pendente no fim do documento');

  // ---- montagem
  let htmlOut = '';
  const textoPartes = [];
  for (const s of final) {
    const idAttr = s.id ? ` id="${s.id}"` : '';
    htmlOut += `<${s.tipo}${idAttr}>${s.html}</${s.tipo}>\n`;
    textoPartes.push(limparTextoPlano(s.texto));
  }
  const texto = [titulo, ementa, ...textoPartes].filter(Boolean).join('\n\n');
  const hash = await sha256Hex(texto);

  return {
    url,
    titulo,
    ementa,
    html: htmlOut,
    texto,
    artigos,
    ultimoArtigo,
    hash,
    avisos,
    estatisticas: {
      blocos: blocos.length, paragrafos: final.length, blocosRiscadosDescartados: blocosRiscados,
      revogadosComRotulo: notasRevog, notasDaRedacaoAntigaDescartadas: notasDescartadas, paragrafosCitacao,
    },
  };
}

export default limparPlanalto;
