import express from 'express';
import multer from 'multer';
import mammoth from 'mammoth';
import TurndownService from 'turndown';
import gfmPkg from 'turndown-plugin-gfm';
import matter from 'gray-matter';
import MarkdownIt from 'markdown-it';
import simpleGit from 'simple-git';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const PORT_VIEW = process.env.PORT_VIEW === undefined ? 3001 : Number(process.env.PORT_VIEW);
const SENHA = process.env.SENHA || '';
const SENHA_VIEW = process.env.SENHA_VIEW || '';
const ROOT = path.resolve(process.env.NOTAS_DIR || path.join(DIR, 'notas'));
const MIDIA = path.join(ROOT, '_midia');
fs.mkdirSync(ROOT, { recursive: true });

const TIPOS = ['tutorial', 'erro-solucao', 'script', 'ideia', 'anotacao'];
const MODELOS = {
  tutorial: '// Objetivo\n\n// Pré-requisitos\n\n// Passos\n\n# comando aqui\n\n// Validação\n\n// Problemas comuns\n',
  'erro-solucao': '// Sintoma\n\n// Causa\n\n// Solução\n\n# comando aqui\n\n// Como verificar\n',
  script: '// O que faz\n\n// Requisitos\n\n// Como executar\n\n# ./script.sh\n\n// Código do script\n\n# comando aqui\n',
  ideia: '// Ideia\n\n// Por que vale a pena\n\n// Próximos passos\n',
  anotacao: ''
};

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const slug = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
const dia = d => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d || ''));
const limpaTags = t => [...new Set((Array.isArray(t) ? t : String(t || '').split(',')).map(slug).filter(Boolean))];

// Git: histórico de cada nota
const git = simpleGit(ROOT, { config: ['user.name=NEXUM', 'user.email=cerebro@local'] });
async function commit(msg) {
  try {
    if (!fs.existsSync(path.join(ROOT, '.git'))) await git.init();
    await git.add('-A');
    await git.commit(msg);
  } catch (e) { console.error('git:', e.message); }
}

// Leitura dos arquivos e índice de busca (reconstruído a partir dos .md)
function lerTodas() {
  const out = [];
  for (const t of fs.readdirSync(ROOT, { withFileTypes: true })) {
    if (!t.isDirectory() || /^[._]/.test(t.name)) continue;
    for (const f of fs.readdirSync(path.join(ROOT, t.name))) {
      if (!f.endsWith('.md')) continue;
      const { data, content } = matter(fs.readFileSync(path.join(ROOT, t.name, f), 'utf8'));
      const nome = f.slice(0, -3);
      out.push({
        id: `${t.name}/${nome}`, tema: t.name, titulo: data.titulo || nome,
        tipo: TIPOS.includes(data.tipo) ? data.tipo : 'anotacao',
        tags: [].concat(data.tags || []).map(String), liga: [].concat(data.liga || []).map(String), sub: slug(data.sub || ''),
        criado: dia(data.criado), atualizado: dia(data.atualizado), corpo: content,
        _t: norm(data.titulo || nome), _g: norm([].concat(data.tags || [], data.sub || '').join(' ')), _c: norm(content),
        resumo: content.replace(/```[\s\S]*?```/g, '').replace(/[#>*`_\[\]!]/g, '').replace(/\s+/g, ' ').trim().slice(0, 140)
      });
    }
  }
  const ids = new Set(out.map(n => n.id));
  out.forEach(n => { n.liga = n.liga.filter(x => ids.has(x) && x !== n.id); });
  return out;
}
let cache = [];
const reindexar = () => { cache = lerTodas(); };
// <<ligas
// Ligações ficam gravadas nas duas notas (campo "liga" no cabeçalho) e são mantidas em par
const lerFm = id => { const f = matter(fs.readFileSync(path.join(ROOT, id + '.md'), 'utf8')); return { data: { ...f.data }, content: f.content }; };
function gravarLiga(id, lista) {
  const f = lerFm(id);
  if (lista.length) f.data.liga = lista; else delete f.data.liga;
  fs.writeFileSync(path.join(ROOT, id + '.md'), matter.stringify(f.content, f.data));
}
function definirLigas(id, nova, antiga) {
  antiga = antiga ?? [].concat(lerFm(id).data.liga || []);
  gravarLiga(id, nova);
  for (const x of nova.filter(y => !antiga.includes(y))) { const l = [].concat(lerFm(x).data.liga || []); if (!l.includes(id)) gravarLiga(x, [...l, id]); }
  for (const x of antiga.filter(y => !nova.includes(y))) { if (fs.existsSync(path.join(ROOT, x + '.md'))) gravarLiga(x, [].concat(lerFm(x).data.liga || []).filter(y => y !== id)); }
}
// ligas>>
function trecho(n, termos) {
  const pos = termos.map(t => n._c.indexOf(t)).filter(x => x >= 0).sort((x, y) => x - y);
  const ini = Math.max(0, (pos[0] ?? 0) - 50);
  const seg = n.corpo.slice(ini, ini + 160).replace(/\s/g, ' ');
  const ns = norm(seg);
  let out = '';
  if (ns.length !== seg.length) out = esc(seg);
  else {
    const m = new Array(seg.length).fill(false);
    for (const t of termos) for (let p = ns.indexOf(t); p >= 0; p = ns.indexOf(t, p + 1)) for (let k = p; k < p + t.length; k++) m[k] = true;
    for (let k = 0; k < seg.length; k++) out += (m[k] && !m[k - 1] ? '<mark>' : '') + esc(seg[k]) + (m[k] && !m[k + 1] ? '</mark>' : '');
  }
  return (ini > 0 ? '…' : '') + out + '…';
}
function buscar({ q, tema, sub, tipo, tag }) {
  let lista = [...cache].sort((a, b) => b.atualizado.localeCompare(a.atualizado));
  const termos = norm(q || '').match(/[\p{L}\p{N}]+/gu) || [];
  if (termos.length) {
    lista = lista.map(n => {
      if (!termos.every(t => n._t.includes(t) || n._g.includes(t) || n._c.includes(t))) return null;
      const pts = termos.reduce((s, t) => s + (n._t.includes(t) ? 10 : 0) + (n._g.includes(t) ? 5 : 0) + Math.min(n._c.split(t).length - 1, 5), 0);
      return { ...n, pts, trecho: trecho(n, termos) };
    }).filter(Boolean).sort((a, b) => b.pts - a.pts);
  }
  return lista.filter(n => (!tema || n.tema === tema) && (!sub || n.sub === sub) && (!tipo || n.tipo === tipo) && (!tag || n.tags.includes(tag)))
    .map(({ corpo, _t, _g, _c, pts, ...r }) => r);
}
const conta = arr => Object.entries(arr.reduce((m, k) => ((m[k] = (m[k] || 0) + 1), m), {}))
  .map(([nome, qtd]) => ({ nome, qtd })).sort((a, b) => b.qtd - a.qtd || a.nome.localeCompare(b.nome));
const md = new MarkdownIt({ html: false, linkify: true });

// ---------- Renderização própria: caixas de código, títulos com âncora, passos e avisos ----------
const PROMPT = { bash: '$', sh: '$', shell: '$', console: '$', powershell: 'PS>', ps1: 'PS>' };
md.renderer.rules.fence = (tokens, i) => {
  const t = tokens[i], lang = (t.info || '').trim().split(/\s+/)[0].toLowerCase(), p = PROMPT[lang] || '';
  const txt = t.content.replace(/\n$/, '');
  const linhas = txt.split('\n').map(l => `<span class="ln" data-p="${p}">${esc(l)}</span>`).join('');
  return `<div class="codigo${p ? ' prompt' : ''}" data-raw="${esc(txt)}"><button type="button" class="copiar" title="Copiar">Copiar</button><pre><code>${linhas}</code></pre></div>\n`;
};
const criaIds = () => { const v = {}; return b => ((v[b] = (v[b] || 0) + 1) > 1 ? `${b}-${v[b]}` : b); };
md.renderer.rules.heading_open = (tokens, i, o, e, self) => {
  if (['h2', 'h3'].includes(tokens[i].tag)) { e.ids ??= criaIds(); tokens[i].attrSet('id', e.ids(slug(tokens[i + 1].content) || 'secao')); }
  return self.renderToken(tokens, i, o);
};
md.renderer.rules.table_open = () => '<div class="tabela"><table>\n';
md.renderer.rules.table_close = () => '</table></div>\n';
md.renderer.rules.ordered_list_open = (tokens, i, o, e, self) => {
  const st = tokens[i].attrGet('start');
  if (st) tokens[i].attrSet('style', `counter-reset:p ${Number(st) - 1}`);
  return self.renderToken(tokens, i, o);
};
const callouts = h => h
  .replace(/<blockquote>(\s*<p><strong>(?:aten[çc][ãa]o|ponto de aten[çc][ãa]o|cuidado|aviso|importante|perigo))/gi, '<blockquote class="aviso">$1')
  .replace(/<blockquote>(\s*<p><strong>(?:dica|obs|nota|observa[çc][ãa]o))/gi, '<blockquote class="nota">$1');
const renderMd = s => callouts(md.render(paraMarkdown(s), {})).replace(/‹br›/g, '<br>');
const estatisticas = corpo => {
  const pilha = []; let passos = 0, blocos = 0;
  for (const k of md.parse(paraMarkdown(corpo), {})) {
    if (k.type === 'fence') blocos++;
    else if (k.type === 'ordered_list_open' || k.type === 'bullet_list_open') pilha.push(k.type);
    else if (k.type === 'ordered_list_close' || k.type === 'bullet_list_close') pilha.pop();
    else if (k.type === 'list_item_open' && pilha.length === 1 && pilha[0] === 'ordered_list_open') passos++;
  }
  return { passos, blocos, minutos: Math.max(1, Math.round(String(corpo || '').split(/\s+/).length / 200)) };
};
const sumario = corpo => {
  const t = md.parse(paraMarkdown(corpo), {}), ids = criaIds(), itens = [];
  t.forEach((k, i) => { if (k.type === 'heading_open' && ['h2', 'h3'].includes(k.tag)) { const texto = t[i + 1].content.replace(/[*`]/g, ''), id = ids(slug(texto) || 'secao'); if (k.tag === 'h2') itens.push({ id, texto }); } });
  const cont = {}; itens.forEach(x => { const k = norm(x.texto); cont[k] = (cont[k] || 0) + 1; });
  return itens.filter(x => cont[norm(x.texto)] === 1);
};

// ---------- Normalização na importação: dá o padrão do sistema ao texto vindo do Word ----------
// <<normalizar
const FORTE = /^(\$ |sudo |apt(-get)? |dpkg |systemctl |journalctl |service |cd |ls |cat |nano |vim? |chmod |chown |mkdir |rm |cp |mv |tar |curl |wget |ssh |scp |rsync |ip |ping |nft |iptables |ufw |mount |umount |fdisk |lsblk |blkid |df |du |free |kill |grep |sed |awk |echo |export |source |docker |git |npm |node |python3? |pip3? |qm |pct |pvesm |pvecm |pveam |zfs |zpool |proxmox-\S+ |wg |wg-quick |openssl |hostnamectl |timedatectl |crontab |\.\/|(Get|Set|New|Remove|Import|Start|Stop|Restart|Invoke|Test|Enable|Disable|Add|Install)-\w+|ipconfig|netsh |gpupdate|nslookup|tracert|robocopy|winget |choco |msiexec |wsl )/;
const FRACO = /^(\[[\w .-]+\]|[A-Za-z][\w.-]*\s*=\s*\S.*|\/[\w.\-]+(\/[\w.\-]*)+|[A-Z]:\\\S.*)$/;
const negritos = s => s.replace(/\\\*\\\*\s*((?:[^*\\]|\\[^*])+?)\s*\\\*\\\*/g, '**$1**').replace(/\*{4}([^*]+?)\*{4}/g, '**$1**').replace(/(^|[\s(\[])\*\*\s+([^*]+?)\s+\*\*(?=$|[\s.,;:!?)\]])/g, '$1**$2**');
const desesc = s => s.replace(/\\([\\`*_{}\[\]()#+\-.!>~|<])/g, '$1');
function tipoLinha(l, editor) {
  const r = desesc(l).trim();
  if (!r) return 'b';
  if (/^\s*\\#/.test(l) || (editor && /^\s*#(\s|$)/.test(l))) return 'm';
  const mk = l.match(/^\s*#\s+(.+)$/);
  if (mk && (FORTE.test(mk[1]) || FRACO.test(mk[1]))) return 'm';
  if (/^([-*+]|\d+[.)])\s/.test(l.trim())) return 'p';
  const n = r.split(/\s+/).length;
  if (FORTE.test(r) && n <= 30 && !(n > 12 && /[a-zà-ú]\.$/i.test(r))) return 'f';
  return FRACO.test(r) ? 'w' : 'p';
}
const PS = /(^|\n)\s*((Get|Set|New|Remove|Import|Start|Stop|Restart|Invoke|Test|Enable|Disable|Add|Install)-\w+|\$[A-Za-z_]\w*\s*=(?!=))|[A-Z]:\\|ipconfig|netsh /;
const linguagem = t => {
  if (PS.test(t)) return 'powershell';
  const ls = t.split('\n').filter(x => x.trim());
  if (/^#!\//m.test(t) || ls.length > 6) return 'script';
  if (ls.some(x => FORTE.test(x.trim()))) return 'bash';
  if (ls.every(x => FRACO.test(x.trim()))) return 'ini';
  return ls.every(x => /^\s*([\w.-]+:(\s|$)|-\s|[{}\[\]])/.test(x)) ? 'yaml' : 'bash';
};
function normalizar(texto, titulo, editor = false) {
  let linhas = String(texto || '').replace(/\r/g, '').split('\n').map(l => l.replace(/\s+$/, ''));
  const i0 = linhas.findIndex(l => l.trim());
  if (!editor && i0 >= 0) {
    const h1 = linhas[i0].match(/^#\s+(.+)$/), qtdH1 = linhas.filter(l => /^#\s/.test(l)).length;
    const barra = /^\s*(?:\*\*)?\/\/\s/.test(linhas[i0]) && linhas.filter(l => /^\s*(?:\*\*)?\/\/\s/.test(l)).length >= 3;
    const txt = desesc(negritos(h1 ? h1[1] : linhas[i0]).replace(/\*\*/g, '').replace(/^(#+|\/\/+)\s*/, '')).trim();
    const ehTitulo = (h1 && qtdH1 === 1) || barra;
    if (ehTitulo || norm(txt) === norm(titulo || '')) { if (ehTitulo) titulo = txt; linhas.splice(i0, 1); }
  }
  if (!editor) {
    const ini = linhas.findIndex(l => l.trim());
    if (ini >= 0 && /^>/.test(linhas[ini])) {
      let fimQ = ini; while (fimQ < linhas.length && (/^>/.test(linhas[fimQ]) || !linhas[fimQ].trim())) fimQ++;
      const q = linhas.slice(ini, fimQ).map(l => l.replace(/^>\s?/, '')).filter(l => l.trim()), k = q.findIndex(l => /^\s*(?:\*\*)?\/\/\s+/.test(l));
      if (k >= 0) {
        titulo = desesc(negritos(q[k]).replace(/\*\*/g, '').replace(/^\s*\/\/+\s*/, '')).trim();
        linhas.splice(ini, fimQ - ini, ...q.filter((l, j) => j !== k && !(j < k && /^[^a-zà-ú]+$/.test(l.replace(/\*\*/g, '')) && l.length < 90)).flatMap(l => [l, '']));
      }
    }
  }
  let fence = false;
  const marca = linhas.map(l => { if (/^\s*```/.test(l)) { fence = !fence; return 'x'; } return fence ? 'x' : tipoLinha(l, editor); });
  const cod = m => m === 'f' || m === 'w' || m === 'm';
  const out = [];
  for (let i = 0; i < linhas.length;) {
    if (cod(marca[i])) {
      let j = i, ult = i;
      while (j < linhas.length && (cod(marca[j]) || (!editor && marca[j] === 'b' && marca[j + 1] === marca[ult]))) { if (marca[j] !== 'b') ult = j; j++; }
      const ms = marca.slice(i, ult + 1), nf = ms.filter(x => x === 'f' || x === 'm').length, nw = ms.filter(x => x === 'w').length;
      if (nf >= 1 || nw >= 2) {
        const ind = (linhas[i].match(/^ +/) || [''])[0];
        const txt = linhas.slice(i, ult + 1).map((l, k) => { const d = desesc(l.startsWith(ind) ? l.slice(ind.length) : l); return ms[k] === 'm' ? d.replace(/^\s*#\s?/, '') : d; }).join('\n');
        out.push('', ind + '```' + linguagem(txt), ...txt.split('\n').map(x => ind + x), ind + '```', '');
        i = ult + 1; continue;
      }
    }
    out.push(linhas[i]); i++;
  }
  fence = false;
  const niveis = [];
  out.forEach(l => { if (/^\s*```/.test(l)) fence = !fence; else if (!fence) { const m = l.match(/^(#{1,6})\s/); if (m) niveis.push(m[1].length); } });
  const desloc = niveis.length ? 2 - Math.min(...niveis) : 0, nivelNegrito = niveis.length ? 3 : 2;
  fence = false;
  const fim = out.map(l => {
    if (/^\s*```/.test(l)) { fence = !fence; return l; }
    if (fence) return l;
    let m;
    l = negritos(l);
    if ((m = l.match(/^\s*(?:\*\*)?(\/{2,4})\s+(.+?)\s*(?:\*\*)?$/))) return '#'.repeat(m[1].length) + ' ' + desesc(m[2]).replace(/\*\*/g, '');
    if ((m = l.match(/^(#{1,6})\s+(.*)$/))) return '#'.repeat(Math.min(4, Math.max(2, m[1].length + desloc))) + ' ' + desesc(m[2]).replace(/^\*\*(.*)\*\*$/, '$1');
    if ((m = l.match(/^\*\*([^*]{3,80}?)\*\*:?$/)) && !/[.!?]$/.test(m[1])) return '#'.repeat(nivelNegrito) + ' ' + desesc(m[1]).replace(/:$/, '');
    l = l.replace(/^(\s*)(\d+)\\\.\s/, '$1$2. ').replace(/^(\s*)\\([-*+])\s/, '$1$2 ');
    if ((m = l.match(/^(?:\*\*)?(Obs\.?|Observação|Nota|Atenção|Cuidado|Aviso|Importante|Dica|Perigo)(?:\*\*)?\s*[:\-–]\s*(?:\*\*)?(.+)$/i))) return `> **${m[1].replace(/\.$/, '')}:** ${m[2]}`;
    return l;
  });
  return { titulo, corpo: paraNotacao(fim.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n') };
}
// Notação do sistema: "// Título" (2 a 4 barras) e "# código" (linhas seguidas formam uma caixa)
function paraMarkdown(texto) {
  const ls = String(texto || '').replace(/\r/g, '').split('\n'), out = [], marca = /^(\s*)#(?: (.*))?$/;
  let fence = false;
  for (let i = 0; i < ls.length; i++) {
    const l = ls[i];
    if (/^\s*```/.test(l)) { fence = !fence; out.push(l); continue; }
    if (fence) { out.push(l); continue; }
    let m = l.match(/^\s*(\/{2,4})\s+(.+)$/);
    if (m) { out.push('#'.repeat(m[1].length) + ' ' + negritos(m[2])); continue; }
    if ((m = l.match(marca))) {
      const ind = m[1], bloco = [m[2] ?? ''];
      for (let n; i + 1 < ls.length && (n = ls[i + 1].match(marca)) && n[1] === ind; i++) bloco.push(n[2] ?? '');
      out.push(ind + '```' + linguagem(bloco.join('\n')), ...bloco.map(x => ind + x), ind + '```');
      continue;
    }
    out.push(negritos(l));
  }
  return out.join('\n');
}
function paraNotacao(texto) {
  let fence = false, ind = '';
  const out = [];
  for (const l of String(texto || '').split('\n')) {
    const f = l.match(/^(\s*)```/);
    if (f) { fence = !fence; if (fence) ind = f[1]; continue; }
    if (fence) { const c = l.startsWith(ind) ? l.slice(ind.length) : l; out.push(ind + (c.trim() ? '# ' + c : '#')); continue; }
    const h = l.match(/^(#{2,6})\s+(.*)$/);
    out.push(h ? '/'.repeat(Math.min(4, h[1].length)) + ' ' + h[2] : l);
  }
  return out.join('\n');
}
// normalizar>>

// <<planilhas
// Tabelas (de docx, xlsx ou csv) viram tabelas Markdown, que o sistema exibe sempre no mesmo estilo
const limpaCel = s => String(s ?? '').replace(/\r/g, '').replace(/\s*\n+\s*/g, ' ‹br› ').replace(/\|/g, '\\|').trim();
function tabelaMd(linhas, maxLinhas = 500) {
  let L = linhas.map(r => r.map(limpaCel));
  L = L.filter(r => r.some(c => c));
  if (!L.length) return '';
  const w = Math.max(...L.map(r => r.length)), cols = [...Array(w).keys()].filter(j => L.some(r => r[j]));
  L = L.map(r => cols.map(j => r[j] ?? ''));
  const extra = L.length > maxLinhas + 1 ? L.length - 1 - maxLinhas : 0;
  if (extra) L = L.slice(0, maxLinhas + 1);
  const lin = r => '| ' + r.map(c => c || ' ').join(' | ') + ' |';
  return [lin(L[0]), '| ' + cols.map(() => '---').join(' | ') + ' |', ...L.slice(1).map(lin)].join('\n') + (extra ? `\n\n_Mostrando as primeiras ${maxLinhas} linhas; a planilha tem mais ${extra}._` : '');
}
function extrairTabelas(html, conv) {
  const tabelas = [];
  const out = html.replace(/<table[^>]*>([\s\S]*?)<\/table>/g, (m, corpo) => {
    const linhas = [...corpo.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map(r => [...r[1].matchAll(/<t[dh]([^>]*)>([\s\S]*?)<\/t[dh]>/g)].flatMap(c => {
      const span = Number((c[1].match(/colspan="(\d+)"/) || [])[1] || 1);
      return [conv(c[2].replace(/<\/p>\s*<p[^>]*>/g, '<br>')), ...Array(span - 1).fill('')];
    }));
    const md = tabelaMd(linhas);
    if (!md) return '';
    tabelas.push(md);
    return `<p>@@TAB${tabelas.length - 1}@@</p>`;
  });
  return { html: out, tabelas };
}
function lerZip(buf) {
  const e = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (e < 0) throw new Error('Arquivo de planilha inválido.');
  const n = buf.readUInt16LE(e + 10), arq = {};
  for (let i = 0, p = buf.readUInt32LE(e + 16); i < n; i++) {
    const met = buf.readUInt16LE(p + 10), tam = buf.readUInt32LE(p + 20), nl = buf.readUInt16LE(p + 28), el = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), lh = buf.readUInt32LE(p + 42);
    const nome = buf.toString('utf8', p + 46, p + 46 + nl), ini = lh + 30 + buf.readUInt16LE(lh + 26) + buf.readUInt16LE(lh + 28), dados = buf.subarray(ini, ini + tam);
    arq[nome] = () => (met === 8 ? zlib.inflateRawSync(dados) : dados).toString('utf8');
    p += 46 + nl + el + cl;
  }
  return arq;
}
const xmlTxt = s => s.replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(+d)).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const atr = s => Object.fromEntries([...s.matchAll(/([\w:]+)="([^"]*)"/g)].map(m => [m[1], xmlTxt(m[2])]));
const textosXml = s => [...s.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(m => xmlTxt(m[1])).join('');
const FMT_DATA = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
const colIdx = ref => [...String(ref || 'A').replace(/\d+/g, '')].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
function lerXlsx(buf) {
  const z = lerZip(buf), get = n => (z[n] ? z[n]() : '');
  const ss = [...get('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => textosXml(m[1]));
  const est = get('xl/styles.xml'), custom = {};
  for (const m of est.matchAll(/<numFmt\b([^>]*)\/?>/g)) { const a = atr(m[1]); custom[a.numFmtId] = a.formatCode || ''; }
  const bloco = (est.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/) || [, ''])[1];
  const estilos = [...bloco.matchAll(/<xf\b([^>]*?)\/?>/g)].map(m => {
    const id = Number(atr(m[1]).numFmtId || 0), c = (custom[id] || '').replace(/"[^"]*"|\[[^\]]*\]|\\./g, '');
    return { data: FMT_DATA.has(id) || (!!c && /[dmyhs]/i.test(c) && !/[#0?]/.test(c)), pct: id === 9 || id === 10 || c.includes('%') };
  });
  const wb = get('xl/workbook.xml'), base1904 = /date1904="(1|true)"/.test(wb), alvo = {};
  for (const m of get('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\b([^>]*)\/?>/g)) { const a = atr(m[1]); alvo[a.Id] = a.Target; }
  const fmt = (n, st = {}) => {
    if (st.data) {
      const d = new Date(Math.round((n - (base1904 ? 24107 : 25569)) * 864e5)), p = x => String(x).padStart(2, '0');
      return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}` + (n % 1 ? ` ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}` : '');
    }
    return st.pct ? `${+(n * 100).toFixed(2)}%` : String(+n.toPrecision(12));
  };
  return [...wb.matchAll(/<sheet\b([^>]*)\/?>/g)].map(m => atr(m[1])).filter(a => a.state !== 'hidden' && a.state !== 'veryHidden').map(a => {
    const t = alvo[a['r:id']] || '', xml = get(t.startsWith('/') ? t.slice(1) : 'xl/' + t), linhas = [];
    for (const rm of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const r = [];
      for (const cm of rm[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const c = atr(cm[1]), corpo = cm[2] || '', v = (corpo.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
        let val = '';
        if (c.t === 's') val = ss[+v] ?? '';
        else if (c.t === 'inlineStr') val = textosXml(corpo);
        else if (c.t === 'str' || c.t === 'e') val = xmlTxt(v ?? '');
        else if (c.t === 'b') val = v === '1' ? 'Sim' : 'Não';
        else if (v !== undefined && v !== '') val = fmt(+v, estilos[+c.s]);
        r[colIdx(c.r)] = val;
      }
      linhas.push(Array.from(r, x => x ?? ''));
    }
    return { nome: a.name, linhas };
  });
}
function lerCsv(buf, ext) {
  let txt;
  try { txt = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { txt = new TextDecoder('windows-1252').decode(buf); }
  txt = txt.replace(/^\uFEFF/, '');
  const prim = txt.split(/\r?\n/, 1)[0], sep = ext === '.tsv' ? '\t' : [';', '\t', ','].map(s => [s, prim.split(s).length]).sort((a, b) => b[1] - a[1])[0][0];
  const linhas = []; let r = [], c = '', q = false;
  for (let i = 0; i < txt.length; i++) {
    const ch = txt[i];
    if (q) { if (ch === '"') { if (txt[i + 1] === '"') { c += '"'; i++; } else q = false; } else c += ch; }
    else if (ch === '"' && c === '') q = true;
    else if (ch === sep) { r.push(c); c = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && txt[i + 1] === '\n') i++; r.push(c); linhas.push(r); r = []; c = ''; }
    else c += ch;
  }
  if (c !== '' || r.length) { r.push(c); linhas.push(r); }
  return [{ nome: '', linhas }];
}
function planilhaParaNotacao(abas) {
  const ok = abas.map(a => ({ nome: a.nome, md: tabelaMd(a.linhas) })).filter(a => a.md);
  if (!ok.length) throw new Error('A planilha está vazia.');
  return ok.map(a => (ok.length > 1 && a.nome ? `// ${a.nome}\n\n` : '') + a.md).join('\n\n') + '\n';
}
// planilhas>>

// ---------- Leitura do docx: códigos em fonte monoespaçada e caixas de uma célula ----------
const MONO = /consolas|courier|lucida console|mono|menlo|cascadia|source code|fira code/i;
const marcaCodigo = mammoth.transforms?.paragraph?.(p => {
  const runs = (p.children || []).filter(r => r.type === 'run' && (r.children || []).some(c => c.type === 'text' && c.value.trim()));
  return runs.length && runs.every(r => MONO.test(r.font || '')) ? { ...p, styleId: 'Codigo', styleName: 'Codigo' } : p;
});
const des = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
function prepararHtml(html) {
  html = html.replace(/<table[^>]*>([\s\S]*?)<\/table>/g, (m, corpo) => {
    if ((corpo.match(/<t[dh][\s>]/g) || []).length !== 1) return m;
    const inner = corpo.match(/<t[dh][^>]*>([\s\S]*)<\/t[dh]>/)[1];
    const txt = inner.replace(/<\/p>\s*<p[^>]*>/g, '\n').replace(/<br\s*\/?>/g, '\n').replace(/<[^>]+>/g, '');
    if (!des(txt).split('\n').some(l => /^#\s/.test(l) || FORTE.test(l.trim()))) return `<blockquote>${inner}</blockquote>`;
    const bruto = txt.split('\n'), saida = [];
    bruto.forEach((l, i) => {
      if (!l.trim()) { const ant = bruto.slice(0, i).reverse().find(x => x.trim()), prox = bruto.slice(i + 1).find(x => x.trim()); if (!ant || !prox || (/^#\s/.test(ant) && /^#\s/.test(prox))) return; }
      saida.push(l.replace(/^#\s/, ''));
    });
    return `<pre><code>${saida.join('\n')}</code></pre>`;
  });
  return html.replace(/<pre><code>[\s\S]*?<\/code><\/pre>/g, m => m.replace(/<br\s*\/?>/g, '\n'));
}
const achar = (t, s) => cache.find(n => n.id === `${t}/${s}`);

const app = express();
// Dois modos no mesmo processo: a porta PORT edita; a porta PORT_VIEW só lê
app.use((req, res, next) => {
  req.modo = PORT_VIEW && req.socket.localPort === PORT_VIEW ? 'leitura' : 'editor';
  const senha = req.modo === 'leitura' ? SENHA_VIEW : SENHA;
  if (senha) {
    const h = req.headers.authorization || '';
    const cred = h.startsWith('Basic ') ? Buffer.from(h.slice(6), 'base64').toString() : '';
    const a = Buffer.from(cred.slice(cred.indexOf(':') + 1)), b = Buffer.from(senha);
    if (!(a.length === b.length && crypto.timingSafeEqual(a, b))) return res.set('WWW-Authenticate', 'Basic realm="NEXUM"').status(401).send('Autenticação necessária');
  }
  if (req.modo === 'leitura' && req.method !== 'GET' && req.method !== 'HEAD') return res.status(403).json({ erro: 'Esta porta é somente leitura.' });
  next();
});
app.use(express.json({ limit: '5mb' }));
app.use('/midia', express.static(MIDIA));
app.use(express.static(path.join(DIR, 'public')));

app.get('/api/meta', (req, res) => res.json({
  modo: req.modo, subs: Object.values(cache.filter(n => n.sub).reduce((m, n) => { const k = n.tema + '/' + n.sub; (m[k] ??= { tema: n.tema, nome: n.sub, qtd: 0 }).qtd++; return m; }, {})),
  tipos: TIPOS, modelos: MODELOS, temas: conta(cache.map(n => n.tema)), tags: conta(cache.flatMap(n => n.tags))
}));
app.get('/api/notas', (req, res) => res.json(buscar(req.query)));
app.get('/api/notas/:tema/:slug', (req, res) => {
  const n = achar(req.params.tema, req.params.slug);
  if (!n) return res.status(404).json({ erro: 'Nota não encontrada.' });
  const { _t, _g, _c, ...r } = n;
  res.json({ ...r, ligadas: n.liga.map(i => cache.find(x => x.id === i)).filter(Boolean).map(({ id, titulo, tipo, tema }) => ({ id, titulo, tipo, tema })), html: renderMd(n.corpo), toc: sumario(n.corpo), stats: estatisticas(n.corpo), notacao: paraNotacao(n.corpo) });
});
app.post('/api/preview', (req, res) => res.json({ html: renderMd(req.body.corpo) }));
app.post('/api/normalizar', (req, res) => res.json(normalizar(req.body.corpo, '', true)));

app.put('/api/notas', async (req, res) => {
  const { id, titulo, tema, sub, tipo, tags, corpo, liga } = req.body;
  if (!String(titulo || '').trim()) return res.status(400).json({ erro: 'Informe um título.' });
  const t = slug(tema) || 'geral';
  const antigo = id ? cache.find(n => n.id === id) : null;
  let nome = antigo ? antigo.id.split('/')[1] : slug(titulo) || 'sem-titulo';
  if (!antigo) { const base = nome; let i = 2; while (fs.existsSync(path.join(ROOT, t, nome + '.md'))) nome = `${base}-${i++}`; }
  const idFinal = `${t}/${nome}`, existentes = new Set(cache.map(n => n.id));
  const nova = [...new Set([].concat(liga ?? antigo?.liga ?? []))].filter(x => x !== idFinal && x !== antigo?.id && existentes.has(x));
  const hoje = new Date().toISOString().slice(0, 10);
  fs.mkdirSync(path.join(ROOT, t), { recursive: true });
  const meta = { titulo: titulo.trim(), tipo: TIPOS.includes(tipo) ? tipo : 'anotacao', tema: t, tags: limpaTags(tags), criado: antigo?.criado || hoje, atualizado: hoje };
  if (nova.length) meta.liga = nova;
  if (slug(sub)) meta.sub = slug(sub);
  fs.writeFileSync(path.join(ROOT, t, nome + '.md'), matter.stringify(String(corpo || ''), meta));
  if (antigo && antigo.id !== idFinal) {
    fs.rmSync(path.join(ROOT, antigo.id + '.md'));
    for (const o of cache.filter(n => n.liga.includes(antigo.id))) gravarLiga(o.id, o.liga.map(y => y === antigo.id ? idFinal : y));
  }
  definirLigas(idFinal, nova, antigo ? antigo.liga : []);
  reindexar();
  await commit(`${antigo ? 'Atualiza' : 'Cria'}: ${meta.titulo}`);
  res.json({ id: idFinal });
});
app.delete('/api/notas/:tema/:slug', async (req, res) => {
  const n = achar(req.params.tema, req.params.slug);
  if (!n) return res.status(404).json({ erro: 'Nota não encontrada.' });
  fs.rmSync(path.join(ROOT, n.id + '.md'));
  for (const o of cache.filter(x => x.liga.includes(n.id))) gravarLiga(o.id, o.liga.filter(y => y !== n.id));
  reindexar();
  await commit(`Remove: ${n.titulo}`);
  res.json({ ok: true });
});
const ligacao = (adiciona) => async (req, res) => {
  const a = cache.find(n => n.id === req.body.a), b = cache.find(n => n.id === req.body.b);
  if (!a || !b || a === b) return res.status(400).json({ erro: 'Notas inválidas.' });
  definirLigas(a.id, adiciona ? [...new Set([...a.liga, b.id])] : a.liga.filter(y => y !== b.id));
  reindexar();
  await commit(`${adiciona ? 'Liga' : 'Desliga'}: ${a.titulo} e ${b.titulo}`);
  res.json({ ok: true });
};
app.post('/api/ligar', ligacao(true));
app.post('/api/desligar', ligacao(false));
app.get('/api/historico/:tema/:slug', async (req, res) => {
  const n = achar(req.params.tema, req.params.slug);
  if (!n) return res.json([]);
  try { res.json((await git.log({ file: n.id + '.md', maxCount: 30 })).all.map(c => ({ hash: c.hash.slice(0, 7), data: c.date.slice(0, 10), msg: c.message }))); }
  catch { res.json([]); }
});

// Upload: converte para Markdown e devolve o rascunho (nada é salvo aqui)
const up = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });
const td = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-' });
td.use(gfmPkg.gfm);
const imagens = mammoth.images.imgElement(async img => {
  const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }[img.contentType];
  if (!ext) return { src: '' };
  const buf = await img.readAsBuffer();
  const nome = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16) + '.' + ext;
  fs.mkdirSync(MIDIA, { recursive: true });
  fs.writeFileSync(path.join(MIDIA, nome), buf);
  return { src: '/midia/' + nome };
});
app.post('/api/upload', up.single('arquivo'), async (req, res) => {
  if (!req.file) return res.status(400).json({ erro: 'Nenhum arquivo enviado.' });
  const original = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
  const ext = path.extname(original).toLowerCase();
  try {
    let corpo;
    const nomeArq = path.basename(original, ext).replace(/_+/g, ' ');
    if (ext === '.xlsx' || ext === '.xlsm') return res.json({ titulo: nomeArq, corpo: planilhaParaNotacao(lerXlsx(req.file.buffer)) });
    if (ext === '.csv' || ext === '.tsv') return res.json({ titulo: nomeArq, corpo: planilhaParaNotacao(lerCsv(req.file.buffer, ext)) });
    if (ext === '.xls') return res.status(400).json({ erro: 'O formato .xls antigo não é suportado. Salve a planilha como .xlsx ou .csv.' });
    if (ext === '.docx') {
      const html = (await mammoth.convertToHtml({ buffer: req.file.buffer }, { convertImage: imagens, transformDocument: marcaCodigo, styleMap: ["p[style-name='Codigo'] => pre > code:separator('\\n')"] })).value;
      const { html: semTabelas, tabelas } = extrairTabelas(prepararHtml(html), h => td.turndown(h));
      corpo = td.turndown(semTabelas);
      tabelas.forEach((t, i) => { corpo = corpo.replace(`@@TAB${i}@@`, () => '\n\n' + t + '\n\n'); });
    }
    else if (ext === '.md') corpo = req.file.buffer.toString('utf8');
    else if (ext === '.txt') corpo = req.file.buffer.toString('utf8').replace(/^(\s*)#/gm, '$1\\#');
    else return res.status(400).json({ erro: 'Formato não suportado. Envie .docx, .xlsx, .csv, .md ou .txt.' });
    res.json(normalizar(corpo, path.basename(original, ext)));
  } catch (e) { res.status(500).json({ erro: 'Não foi possível converter o arquivo: ' + e.message }); }
});

reindexar();
await commit('Início');
app.listen(PORT, '0.0.0.0', () => console.log(`NEXUM (editor) em http://localhost:${PORT}  (${cache.length} notas)`));
if (PORT_VIEW && PORT_VIEW !== PORT) app.listen(PORT_VIEW, '0.0.0.0', () => console.log(`NEXUM (somente leitura) em http://localhost:${PORT_VIEW}`));
