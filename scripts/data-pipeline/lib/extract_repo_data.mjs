import fs from 'fs';
import path from 'path';
import vm from 'vm';
import crypto from 'crypto';

export const TTL_POLICY_DAYS = {
  EPDK: 7,
  TSB: 35,
  GIB: 365,
  TNB: 365,
  OEM_TR_PDF: 45,
  ADAC: 365,
  SPRITMONITOR: 180,
  RAPEX: 30,
  SERVICE_TR: 180,
};

export function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function loadRepoEngine(repoRoot) {
  const html = fs.readFileSync(path.join(repoRoot, 'index.html'), 'utf8').replace(/^\uFEFF/, '');
  const V_DATA = JSON.parse(fs.readFileSync(path.join(repoRoot, 'v.json'), 'utf8').replace(/^\uFEFF/, ''));
  const A_DATA = JSON.parse(fs.readFileSync(path.join(repoRoot, 'ariza.json'), 'utf8').replace(/^\uFEFF/, ''));
  const F_DATA = JSON.parse(fs.readFileSync(path.join(repoRoot, 'foto.json'), 'utf8').replace(/^\uFEFF/, ''));

  const htmlLines = html.split(/\r?\n/);
  const tStartLine = Math.max(1, htmlLines.findIndex(l => l.startsWith('const T_=')) + 1);

  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  if (!scripts.length) throw new Error('index.html içinde <script> bloğu bulunamadı.');
  const mainJs = scripts[0][1];
  const cut = mainJs.indexOf('/* Yönlendirme */');
  if (cut < 0) throw new Error('index.html içinde /* Yönlendirme */ işaretçisi bulunamadı.');
  const core = mainJs.slice(0, cut).replace(/^\s*\{/, '') + `
globalThis.__ENGINE = {
  FIYAT_TARIHI, KAYNAK, C, M, U, AKARYAKIT, WT, N_, E_, K_, S_, T_,
  DZ, PAKETSAY, GOVDE, OLCU, NCAP, YOLCU, EE, SS, KK, UU,
  kasalar, kasaBul, yakit, yakAd, motorBul, hacim, sanzBul, otomatik, govde, olcu, bagaj, beygir,
  kronikBul, SUVR, tuketim, MTVY, MTVE, mtvA, mtv, mtvYaz, BAYI, adblue, tamTsb, tsb,
  kAnah, arizaBul, arizaAile, trg, tek, guc, kavrama, tasir, DONA, motTek, vitAd, vtYaz, dedupTxt, MAK, degerK,
  SON, YAK,
  setData(v, f, a) {
    V = v; F = f; A = a;
    IDX.length = 0;
    for (const b in V) for (const m in V[b]) for (const r of V[b][m]) IDX.push([b, m, r, nrm(b + ' ' + m + ' ' + r[0])]);
  }
};`;

  const sb = {
    console,
    document: { querySelector: () => null, querySelectorAll: () => [], documentElement: { classList: { toggle: () => {} } } },
    window: {},
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    location: { hash: '' },
    navigator: {},
    addEventListener: () => {},
    setTimeout: () => 0,
    clearTimeout: () => {},
    fetch: () => Promise.reject(new Error('offline')),
    URL, Intl, Math, Date, RegExp, Map, Set, Object, Array, String, Number, Boolean, JSON, Error,
    parseInt, parseFloat, isNaN, encodeURIComponent, decodeURIComponent,
  };
  sb.globalThis = sb;
  vm.createContext(sb);
  vm.runInContext(core, sb, { filename: 'index_core.js' });
  const E = sb.__ENGINE;
  E.setData(V_DATA, F_DATA, A_DATA);
  return { E, V_DATA, A_DATA, F_DATA, html, tStartLine };
}

export function slugify(s) {
  return String(s || '')
    .toLocaleLowerCase('tr')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ı/g, 'i')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

export function parseRangeNumbers(str) {
  if (str == null || str === '') return [null, null];
  const nums = String(str).match(/\d+(?:\.\d+)?/g);
  if (!nums || !nums.length) return [null, null];
  const a = Number(nums[0]);
  const b = nums.length > 1 ? Number(nums[1]) : a;
  return a <= b ? [a, b] : [b, a];
}

function parseCsvLine(line, sep) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === sep) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

export function parseCsvSimple(text) {
  const clean = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const lines = clean.split('\n').filter(l => l.trim().length > 0);
  if (lines.length < 2) return [];
  const headerLine = lines[0];
  const semiCount = (headerLine.match(/;/g) || []).length;
  const commaCount = (headerLine.match(/,/g) || []).length;
  const sep = semiCount > commaCount ? ';' : ',';
  const headers = parseCsvLine(headerLine, sep).map(h => h.replace(/^\uFEFF/, '').trim());
  return lines.slice(1).map(line => {
    const cols = parseCsvLine(line, sep);
    const obj = {};
    headers.forEach((h, i) => { obj[h] = cols[i] ?? ''; });
    return obj;
  });
}

const META_KEYS = new Set(['provenance', 'unit', 'is_ev']);
function hasNonNullPayload(node) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return false;
  if (Object.hasOwn(node, 'value')) return node.value !== null && node.value !== undefined && node.value !== '';
  for (const [k, v] of Object.entries(node)) {
    if (META_KEYS.has(k)) continue;
    if (v === null || v === undefined || v === '') continue;
    if (Array.isArray(v)) { if (v.length > 0) return true; continue; }
    if (typeof v === 'object') { if (Object.keys(v).length > 0) return true; continue; }
    return true;
  }
  return false;
}

// Özyinelemeli olarak tüm provenance nesnelerini tarar
export function walkProvenance(node, visitor, pathStr = '$', ctx = { entityType: 'root', entityId: 'root' }) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      const item = node[i];
      let nextCtx = ctx;
      if (pathStr === '$.generations' && item) nextCtx = { entityType: 'generation', entityId: item.generation_id || `gen-${i}`, altId: `${item.brand}|${item.model}|${item.display_name}` };
      else if (pathStr === '$.powertrains' && item) nextCtx = { entityType: 'powertrain', entityId: item.powertrain_id || `pt-${i}` };
      else if (pathStr === '$.trims' && item) nextCtx = { entityType: 'trim', entityId: item.trim_id || `tr-${i}` };
      else if (pathStr === '$.issues' && item) nextCtx = { entityType: 'issue', entityId: item.entry_id || `iss-${i}` };
      walkProvenance(item, visitor, `${pathStr}[${i}]`, nextCtx);
    }
    return;
  }
  if (Object.hasOwn(node, 'provenance') && node.provenance && typeof node.provenance === 'object') {
    const fieldName = pathStr.replace(/^\$\.[a-z_]+(?:\[\d+\])?\.?/, '') || 'record';
    const isSubValueField = fieldName !== 'record' && !/^(severe_chronic|known_weakness|mandatory_maintenance|exempt_issues|recalls)\[\d+\]$/.test(fieldName);
    const hasValue = isSubValueField ? hasNonNullPayload(node) : undefined;
    visitor(node.provenance, { ...ctx, path: `${pathStr}.provenance`, field: fieldName, parent: node, hasValue });
  }
  for (const [k, v] of Object.entries(node)) {
    if (k === 'provenance') continue;
    let nextCtx = ctx;
    if (pathStr === '$.market_config') nextCtx = { entityType: 'market_config', entityId: k };
    walkProvenance(v, visitor, `${pathStr}.${k}`, nextCtx);
  }
}
