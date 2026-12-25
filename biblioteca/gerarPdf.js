// gerarPdf.js — gera o PDF de uma lei a partir do HTML limpo produzido por limparPlanalto().
// Roda no NAVEGADOR (sem APIs de Node). Recebe o construtor jsPDF por parâmetro:
//
//   import { jsPDF } from 'jspdf';
//   import { gerarPdfLei } from './gerarPdf.js';
//   const doc = gerarPdfLei({ titulo, ementa, html, fonteUrl, capturadoEm }, jsPDF);
//   doc.save('lei-8080-1990.pdf');
//
// Usa as fontes padrão do PDF (Times/Helvetica, codificação WinAnsi): acentos do português,
// "§", "º", "ª" e aspas/travessões tipográficos saem corretos sem embutir fonte.
// Caracteres fora do WinAnsi são trocados por equivalentes simples (ver normalizarParaPdf).

const WINANSI_EXTRA = new Set([
  0x20ac, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x017d,
  0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x017e, 0x0178,
]);
const TROCAS = { '\u2212': '-', '\u2010': '-', '\u2011': '-', '\u2012': '-', '\u2015': '—', '\u2032': "'", '\u2033': '"', '\u00a0': ' ', '\u2009': ' ', '\u200a': ' ', '\u2002': ' ', '\u2003': ' ', '\u2264': '<=', '\u2265': '>=', '\u2260': '!=', '\u221a': 'raiz de ' };

/** Mantém só caracteres que as fontes padrão do PDF (WinAnsi) desenham. */
export function normalizarParaPdf(s) {
  let out = '';
  for (const ch of s.normalize('NFC')) {
    const cp = ch.codePointAt(0);
    if ((cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff) || WINANSI_EXTRA.has(cp)) out += ch;
    else if (TROCAS[ch] !== undefined) out += TROCAS[ch];
    else if (cp === 0x09 || cp === 0x0a) out += ' ';
    else {
      const base = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      out += base && base.codePointAt(0) < 0x100 ? base : '?';
    }
  }
  return out;
}

function decodificar(s) {
  return s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}

/** Converte o HTML restrito (p, h2, h3, strong, em, small, br) em blocos com trechos estilizados. */
function lerBlocos(html) {
  const blocos = [];
  const reBloco = /<(p|h2|h3|blockquote|li)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/g;
  let m;
  while ((m = reBloco.exec(html))) {
    const tipo = m[1] === 'h2' || m[1] === 'h3' ? m[1] : 'p';
    const linhas = [[]]; // separadas por <br>
    let negrito = 0, italico = 0, pequeno = 0;
    const reTok = /<(\/?)(strong|b|em|i|small|br)\s*\/?>|<[^>]+>|([^<]+)/g;
    let t;
    while ((t = reTok.exec(m[2]))) {
      if (t[3] !== undefined) {
        const texto = normalizarParaPdf(decodificar(t[3]));
        if (texto) linhas[linhas.length - 1].push({ t: texto, negrito: negrito > 0, italico: italico > 0, pequeno: pequeno > 0 });
        continue;
      }
      const fecha = t[1] === '/';
      switch (t[2]) {
        case 'strong': case 'b': negrito += fecha ? -1 : 1; break;
        case 'em': case 'i': italico += fecha ? -1 : 1; break;
        case 'small': pequeno += fecha ? -1 : 1; break;
        case 'br': linhas.push([]); break;
        default: break;
      }
    }
    blocos.push({ tipo, artigo: /^<p\s+id="(?:[a-z]+-)*art-/.test(m[0]), linhas });
  }
  return blocos;
}

function dataBR(d) {
  const x = d instanceof Date ? d : new Date(d || Date.now());
  if (isNaN(x)) return String(d || '');
  const dd = String(x.getDate()).padStart(2, '0'), mm = String(x.getMonth() + 1).padStart(2, '0');
  return `${dd}/${mm}/${x.getFullYear()}`;
}

/**
 * Gera o PDF. Retorna o objeto jsPDF (chame .save(nome) ou .output('blob')).
 * @param {{titulo:string, ementa?:string, html:string, fonteUrl?:string, capturadoEm?:string|Date}} lei
 * @param {Function} jsPDF construtor (import { jsPDF } from 'jspdf')
 * @param {{fonte?:string, corpo?:number}} [opcoes]
 */
export function gerarPdfLei({ titulo, ementa = '', html, fonteUrl = '', capturadoEm }, jsPDF, opcoes = {}) {
  const FONTE = opcoes.fonte || 'times';
  const CORPO = opcoes.corpo || 10.5;
  const doc = new jsPDF({ unit: 'pt', format: 'a4', compress: opcoes.compress !== false });
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const M = { esq: 62, dir: 56, topo: 60, base: 70 };
  const LARG = W - M.esq - M.dir;
  let y = M.topo;

  doc.setProperties({ title: normalizarParaPdf(titulo || 'Lei'), subject: normalizarParaPdf(ementa || ''), creator: 'Biblioteca' });

  // ---- medição com cache
  const cacheLarg = new Map();
  const estiloFonte = (r) => (r.negrito && r.italico ? 'bolditalic' : r.negrito ? 'bold' : r.italico ? 'italic' : 'normal');
  const tamanho = (r, base) => (r.pequeno ? base * 0.82 : base);
  const setFonte = (r, base) => { doc.setFont(FONTE, estiloFonte(r)); doc.setFontSize(tamanho(r, base)); };
  const largura = (txt, r, base) => {
    const k = estiloFonte(r) + '|' + tamanho(r, base) + '|' + txt;
    let v = cacheLarg.get(k);
    if (v === undefined) { setFonte(r, base); v = doc.getTextWidth(txt); if (cacheLarg.size < 200000) cacheLarg.set(k, v); }
    return v;
  };

  const novaPagina = () => { doc.addPage(); y = M.topo; };

  /** Quebra trechos estilizados em linhas que cabem em `larg`. */
  function quebrar(trechos, base, larg) {
    const palavras = [];
    for (const r of trechos) {
      const partes = r.t.split(/(\s+)/);
      for (const p of partes) {
        if (!p) continue;
        if (/^\s+$/.test(p)) { if (palavras.length) palavras[palavras.length - 1].espaco = true; continue; }
        palavras.push({ t: p, r, espaco: false });
      }
    }
    const linhas = [];
    let atual = [], w = 0;
    for (const pw of palavras) {
      let lw = largura(pw.t, pw.r, base);
      const esp = atual.length && atual[atual.length - 1].espaco ? largura(' ', atual[atual.length - 1].r, base) : 0;
      if (atual.length && w + esp + lw > larg) { linhas.push(atual); atual = []; w = 0; }
      // palavra maior que a linha (URL longa): corta por caracteres
      if (lw > larg) {
        let pedaco = '';
        for (const ch of pw.t) {
          if (largura(pedaco + ch, pw.r, base) > larg) { linhas.push([{ ...pw, t: pedaco, espaco: false }]); pedaco = ''; }
          pedaco += ch;
        }
        pw.t = pedaco; lw = largura(pedaco, pw.r, base);
      }
      const esp2 = atual.length && atual[atual.length - 1].espaco ? largura(' ', atual[atual.length - 1].r, base) : 0;
      atual.push(pw); w += esp2 + lw;
    }
    if (atual.length) linhas.push(atual);
    return linhas;
  }

  /** Desenha linhas; alinhamento 'esq' | 'centro' | 'justif'. */
  function desenhar(linhas, base, { alin = 'esq', recuo = 0, larg = LARG, cor = 0, entrelinha = 1.32 } = {}) {
    linhas.forEach((ln, idx) => {
      const maiorFonte = Math.max(...ln.map((p) => tamanho(p.r, base)));
      const alt = maiorFonte * entrelinha;
      if (y + alt > H - M.base) novaPagina();
      y += maiorFonte;
      // largura natural
      const larguras = ln.map((p) => largura(p.t, p.r, base));
      const espacos = ln.map((p, i) => (i < ln.length - 1 && p.espaco ? largura(' ', p.r, base) : 0));
      const natural = larguras.reduce((a, b) => a + b, 0) + espacos.reduce((a, b) => a + b, 0);
      let x = M.esq + recuo;
      let extra = 0;
      if (alin === 'centro') x += (larg - natural) / 2;
      else if (alin === 'dir') x += larg - natural;
      else if (alin === 'justif' && idx < linhas.length - 1) {
        const nEsp = espacos.filter((e) => e > 0).length;
        if (nEsp > 0 && larg - natural < larg * 0.25) extra = (larg - natural) / nEsp;
      }
      ln.forEach((p, i) => {
        setFonte(p.r, base);
        doc.setTextColor(p.r.pequeno ? 90 : cor);
        doc.text(p.t, x, y);
        x += larguras[i] + (espacos[i] ? espacos[i] + extra : 0);
      });
      y += alt - maiorFonte;
    });
    doc.setTextColor(0);
  }

  // ---- cabeçalho
  const T = normalizarParaPdf(titulo || '');
  desenhar(quebrar([{ t: T, negrito: true }], 14, LARG), 14, { alin: 'centro' });
  y += 8;
  if (ementa) {
    const recuo = LARG * 0.42;
    desenhar(quebrar([{ t: normalizarParaPdf(ementa), italico: true }], 10, LARG - recuo), 10, { recuo, larg: LARG - recuo, alin: 'justif' });
    y += 6;
  }
  if (fonteUrl) {
    desenhar(quebrar([{ t: 'Fonte: ' + normalizarParaPdf(fonteUrl), pequeno: true }], 9, LARG), 9, { alin: 'esq' });
  }
  y += 4;
  doc.setDrawColor(160); doc.setLineWidth(0.5); doc.line(M.esq, y, W - M.dir, y);
  y += 12;

  // ---- corpo
  for (const b of lerBlocos(html || '')) {
    if (b.tipo === 'h2' || b.tipo === 'h3') {
      const base = b.tipo === 'h2' ? 11.5 : 10.8;
      // evita título órfão no pé da página
      if (y + base * 4 > H - M.base) novaPagina();
      y += b.tipo === 'h2' ? 10 : 6;
      for (const linha of b.linhas) {
        const trechos = linha.map((r) => ({ ...r, negrito: !r.pequeno }));
        if (trechos.length) desenhar(quebrar(trechos, base, LARG * 0.9), base, { alin: 'centro' });
      }
      y += 4;
      continue;
    }
    if (b.artigo) y += 3;
    for (const linha of b.linhas) {
      if (!linha.length) continue;
      desenhar(quebrar(linha, CORPO, LARG), CORPO, { alin: 'justif' });
    }
    y += 3.5;
  }

  // ---- rodapé em todas as páginas
  const total = doc.getNumberOfPages();
  const aviso = normalizarParaPdf(`Texto compilado a partir do Planalto (planalto.gov.br), capturado em ${dataBR(capturadoEm)}. Em caso de divergência, prevalece a publicação oficial.`);
  for (let i = 1; i <= total; i++) {
    doc.setPage(i);
    doc.setDrawColor(200); doc.setLineWidth(0.4);
    doc.line(M.esq, H - M.base + 18, W - M.dir, H - M.base + 18);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(110);
    const linhas = doc.splitTextToSize(aviso, LARG - 70);
    doc.text(linhas, M.esq, H - M.base + 30);
    doc.text(`Página ${i} de ${total}`, W - M.dir, H - M.base + 30, { align: 'right' });
  }
  doc.setTextColor(0);
  return doc;
}

export default gerarPdfLei;
