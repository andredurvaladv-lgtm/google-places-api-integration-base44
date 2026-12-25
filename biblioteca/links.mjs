// Confere, toda semana, se os links externos da Biblioteca (CFM, ANS, Senado, STF, SciELO…)
// continuam abrindo. Grava o resultado em links.json; o workflow abre um aviso se algum falhar.
// Para PDFs, confere também se o arquivo começa com "%PDF".
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PASTA = path.dirname(fileURLToPath(import.meta.url));
const lista = JSON.parse(fs.readFileSync(path.join(PASTA, 'links-externos.json'), 'utf8'));
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';

async function conferir({ url, tipo }) {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(60000) });
    const tipoConteudo = r.headers.get('content-type') || '';
    const bytes = new Uint8Array(await r.arrayBuffer());
    const ehPdf = bytes.length > 4 && String.fromCharCode(...bytes.slice(0, 4)) === '%PDF';
    const ok = r.ok && (tipo !== 'pdf' || ehPdf);
    return { url, tipo, ok, status: r.status, final: r.url, tipoConteudo, ehPdf, bytes: bytes.length,
      titulo: ehPdf ? null : (new TextDecoder().decode(bytes.slice(0, 200000)).match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').trim().slice(0, 200) };
  } catch (e) {
    return { url, tipo, ok: false, status: 0, erro: String(e?.message || e) };
  }
}

const resultados = [];
const fila = [...lista];
await Promise.all(Array.from({ length: 4 }, async () => { while (fila.length) resultados.push(await conferir(fila.shift())); }));
const ordem = new Map(lista.map((x, i) => [x.url, i]));
resultados.sort((a, b) => ordem.get(a.url) - ordem.get(b.url));
fs.writeFileSync(path.join(PASTA, 'links.json'), JSON.stringify({ conferido_em: new Date().toISOString(), links: resultados }, null, 1) + '\n');
const falhas = resultados.filter((r) => !r.ok);
for (const r of resultados) console.log(`${r.ok ? 'ok  ' : 'FALHA'} ${r.status} ${r.url}`);
if (falhas.length) {
  fs.appendFileSync(path.join(PASTA, '..', 'biblioteca-erros.txt'), falhas.map((r) => `- link fora do ar: ${r.url} (status ${r.status}${r.erro ? `, ${r.erro}` : ''})`).join('\n') + '\n');
}
