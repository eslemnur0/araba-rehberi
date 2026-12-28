import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  TTL_POLICY_DAYS,
  loadRepoEngine,
  slugify,
  parseRangeNumbers,
  parseCsvSimple,
} from './lib/extract_repo_data.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const STAGING_DIR = path.join(REPO_ROOT, 'data', 'staging');
const INCOMING_DIR = path.join(STAGING_DIR, 'incoming');

// Referans tarih: index.html içindeki FIYAT_TARIHI (28 Aralık 2026)
const SNAPSHOT_DATE = '2026-12-28';

function prov(status, sources, verifiedAt, ttlDays, note) {
  const p = { status, sources, verified_at: verifiedAt, ttl_days: ttlDays };
  if (note) p.note = note;
  return p;
}

function src(source_name, source_type, ref, fetched_at = SNAPSHOT_DATE) {
  return { source_name, source_type, ref, fetched_at };
}

function inferEntryType(brand, model, suvr) {
  if (suvr.test(model) || /^(Defender|Discovery|Range Rover|G-Serisi|GL[ABCEMS]|Q[2-8]|X[1-7]|XC\d+|EX\d+|UX|NX|RX|RZ|Cayenne|Macan|Urus|F-Pace|E-Pace|I-Pace|Stelvio|Tonale|Junior|Levante|Grecale|Formentor|Terramar|Ateca|Arona|Karoq|Kodiaq|Kamiq|Elroq|Enyaq|Duster|Captur|Austral|Rafale|Boreal|Striker|2008|3008|5008|C3 Aircross|C5 Aircross|Mokka|Crossland|Grandland|Frontera|Puma|Kuga|Explorer|Capri|CR-V|HR-V|ZR-V|RAV4|C-HR|Corolla Cross|Yaris Cross|Qashqai|Juke|X-Trail|Tucson|Kona|Bayon|Santa Fe|Ioniq 5|Sportage|Sorento|Stonic|Seltos|XCeed|EV[2369]|Niro|Vitara|S-Cross|Jimny|Forester|Crosstrek|XV|T10X|Model Y|Atto|Seal U|Tang|Omoda|Tiggo|ZS|HS|EHS|500X|Grizzly|Fastback|Avenger|Renegade|Compass|Wrangler|Cherokee|Grand Cherokee)/i.test(model)) {
    return 'Yüksek SUV';
  }
  if (/^(911|718|TT|R8|Z4|MX-5|SLK|SLC|SL|GT|F-Type|4C|A110|BRZ|GR86|Scirocco|Mustang|Camaro|Corvette|Taycan|e-tron GT|Cyberster|Model S|Panamera|CLS|CLA|A5|A7|4 Serisi|6 Serisi|8 Serisi|2 Serisi|CC|Arteon)/i.test(model)) {
    return 'Alçak';
  }
  return 'Orta';
}

function mapFuelSubtype(code, isPhev = false, isDieselMild = false) {
  if (code === 'B') return 'Benzin';
  if (code === 'D') return isDieselMild ? 'Dizel (Hafif hibrit)' : 'Dizel';
  if (code === 'M') return 'Benzin (Hafif hibrit)';
  if (code === 'H') return isPhev ? 'Şarjlı hibrit' : 'Tam hibrit';
  if (code === 'P') return 'Şarjlı hibrit';
  if (code === 'L' || code === 'G') return 'Benzin + LPG';
  if (code === 'E') return 'Elektrik';
  return 'Benzin';
}

function mapSourceTypeFromUrl(url, evidence = '') {
  const u = (url || '').toLowerCase();
  const e = (evidence || '').toLowerCase();
  if (/nhtsa|car-recalls|vehiclerecalls|ec\.europa|safety-gate|rapex/.test(u) || /geri çağırma/.test(e)) return 'RAPEX';
  if (/euroncap|adac|tuv|electrek|honestjohn|autocar|autoexpress|auto-motor-und-sport|autobild|consumerreports|which\.co/.test(u)) return 'ADAC';
  if (/spritmonitor/.test(u)) return 'SPRITMONITOR';
  if (/\.pdf$|skoda\.com|vw\.com|renault\.com|dacia\.com|citroen\.com|toyota\.com|honda\.com|nissan\.com|hyundai\.com|kia\.com|subaru\.com|togg\.com/.test(u)) return 'OEM_TR_PDF';
  if (/tsb\.org\.tr/.test(u)) return 'TSB';
  return 'SERVICE_TR';
}

function parseTimingType(trgCode) {
  if (trgCode === 'K') return 'Kayış';
  if (trgCode === 'Z') return 'Zincir';
  if (trgCode === 'Y') return 'Yağ içinde kayış';
  return null;
}

function parseClutchType(tip, f) {
  if (f === 'E') return 'Tek vites';
  return ({
    I: 'Islak',
    K: 'Kuru',
    T: 'Tork konvertör',
    C: 'CVT',
    E: 'e-CVT',
    M: 'Manuel',
    R: 'Robotize',
  })[tip] || null;
}

function inferLpg(f, eObj) {
  if (f === 'E' || f === 'D') {
    return {
      compatible: 'Uygulanmaz',
      reason: f === 'E' ? 'Elektrikli araçta içten yanmalı motor yoktur.' : 'Dizel motorda klasik LPG dönüşümü uygulanmaz.',
      provenance: prov('SINGLE_SOURCE', [src('Teknik Motor Sınıflandırması', 'SERVICE_TR', 'internal:fuel_physics_rule')], SNAPSHOT_DATE, TTL_POLICY_DAYS.SERVICE_TR),
    };
  }
  if (f === 'L') {
    return {
      compatible: 'Fabrika Çıkışlı',
      reason: 'Fabrika çıkışlı veya doğrudan LPG uyumlu sürüm.',
      provenance: prov('SINGLE_SOURCE', [src('TSB / OEM Yakıt Kaydı', 'TSB', 'v.json:fuel_lpg')], SNAPSHOT_DATE, TTL_POLICY_DAYS.TSB),
    };
  }
  const blob = ((eObj?.n || '') + ' ' + (eObj?.arti || []).join(' ') + ' ' + (eObj?.eksi || []).join(' ')).toLowerCase();
  if (/lpg’ye (çok |en )?uygun/.test(blob) && !/uygun değil/.test(blob)) {
    return {
      compatible: 'Uygun',
      reason: 'Çok noktalı atmosferik enjeksiyon, LPG dönüşümüne uyumlu.',
      provenance: prov('SINGLE_SOURCE', [src('Motor Ailesi Teknik Profili', 'SERVICE_TR', `E_:${eObj?.t || ''}`)], SNAPSHOT_DATE, TTL_POLICY_DAYS.SERVICE_TR),
    };
  }
  if (/direkt enjeksiyon|lpg dönüşümü masraflı|lpg’ye uygun değil|turbo/.test(blob)) {
    return {
      compatible: 'Masraflı / Direkt Enjeksiyon',
      reason: 'Direkt enjeksiyonlu veya turbo motor; dönüşüm karmaşık ve maliyetlidir.',
      provenance: prov('SINGLE_SOURCE', [src('Motor Ailesi Teknik Profili', 'SERVICE_TR', `E_:${eObj?.t || ''}`)], SNAPSHOT_DATE, TTL_POLICY_DAYS.SERVICE_TR),
    };
  }
  return {
    compatible: null,
    reason: null,
    provenance: prov('NEEDS_VERIFY', [], null, TTL_POLICY_DAYS.SERVICE_TR, 'LPG uyumu üretici/servis kaynağıyla doğrulanmalı.'),
  };
}

function readIncomingOverrides() {
  const incoming = { market: null, tsbRows: [], extraRecords: [], filesRead: [] };
  if (!fs.existsSync(INCOMING_DIR)) return incoming;
  for (const name of fs.readdirSync(INCOMING_DIR).sort()) {
    const full = path.join(INCOMING_DIR, name);
    if (!fs.statSync(full).isFile()) continue;
    incoming.filesRead.push(name);
    if (name.endsWith('.json')) {
      const parsed = JSON.parse(fs.readFileSync(full, 'utf8').replace(/^\uFEFF/, ''));
      if (name.includes('market') || name.includes('epdk') || name.includes('gib') || name.includes('tnb')) {
        incoming.market = { ...(incoming.market || {}), ...parsed };
      } else if (Array.isArray(parsed)) {
        incoming.extraRecords.push(...parsed);
      } else {
        incoming.extraRecords.push(parsed);
      }
    } else if (name.endsWith('.csv')) {
      incoming.tsbRows.push(...parseCsvSimple(fs.readFileSync(full, 'utf8')).map(r => ({ ...r, __file: name })));
    }
  }
  return incoming;
}

function deepMergeSection(baseObj, overrideObj) {
  if (!overrideObj || typeof overrideObj !== 'object') return baseObj;
  return { ...baseObj, ...overrideObj };
}

function upsertById(targetArr, incomingItems, idKey) {
  if (!Array.isArray(incomingItems) || !incomingItems.length) return 0;
  let applied = 0;
  const idxMap = new Map(targetArr.map((item, idx) => [item[idKey], idx]));
  for (const item of incomingItems) {
    if (!item || typeof item !== 'object' || !item[idKey]) continue;
    if (idxMap.has(item[idKey])) {
      targetArr[idxMap.get(item[idKey])] = item;
    } else {
      idxMap.set(item[idKey], targetArr.length);
      targetArr.push(item);
    }
    applied++;
  }
  return applied;
}

export function runIngest() {
  fs.mkdirSync(STAGING_DIR, { recursive: true });
  fs.mkdirSync(INCOMING_DIR, { recursive: true });

  const { E, V_DATA, A_DATA, F_DATA, tStartLine } = loadRepoEngine(REPO_ROOT);
  const incoming = readIncomingOverrides();

  // 1. Market Config (EPDK, GİB, TSB, TNB) — dürüst kaynak sayısı ile
  const totalBrands = Object.keys(V_DATA).length;
  const totalModels = Object.values(V_DATA).reduce((s, m) => s + Object.keys(m).length, 0);
  const totalPackages = Object.values(V_DATA).reduce((s, m) => s + Object.values(m).reduce((a, r) => a + r.length, 0), 0);

  let market_config = {
    fuel_prices_tl: {
      B: E.AKARYAKIT.B,
      D: E.AKARYAKIT.D,
      L: E.AKARYAKIT.L,
      E: 5.0,
      city: 'İstanbul Avrupa',
      provenance: prov(
        'VERIFIED',
        [
          src('EPDK Akaryakıt Tavan / Pompa Fiyat İzleme', 'EPDK', 'https://www.epdk.gov.tr/', SNAPSHOT_DATE),
          src('İstanbul Avrupa Dağıtım Pompa Ortalaması (28.12.2026)', 'SERVICE_TR', 'https://www.opet.com.tr/akaryakit-fiyatlari', SNAPSHOT_DATE),
        ],
        SNAPSHOT_DATE,
        TTL_POLICY_DAYS.EPDK,
        'Benzin/Motorin/LPG EPDK + dağıtım verisiyle teyitli; elektrik (E: 5 TL/kWh) kullanıcıca değiştirilebilir örnek ev/AC birimidir.'
      ),
    },
    mtv_2027_estimate: {
      ydo_percent: 27.83,
      ev_discount_ratio: 0.25,
      base_tariff_year: 2026,
      provenance: prov(
        'VERIFIED',
        [
          src('GİB 58 Seri No.lu MTV Genel Tebliği (2026 Tarifesi)', 'GIB', 'Resmi Gazete 33124 (5. Mükerrer) 31.12.2025', SNAPSHOT_DATE),
          src('GİB 599 Sıra No.lu VUK Genel Tebliği (2026 YDO %27,83)', 'GIB', 'Resmi Gazete 33440 24.11.2026', SNAPSHOT_DATE),
        ],
        SNAPSHOT_DATE,
        TTL_POLICY_DAYS.GIB,
        '2027 kesin MTV tebliği henüz yayımlanmadığından 2026 tarifesi × %27,83 YDO tahminidir.'
      ),
    },
    tsb_snapshot: {
      period_label: 'Aralık 2026',
      package_count: totalPackages,
      brand_count: totalBrands,
      model_count: totalModels,
      provenance: prov(
        'SINGLE_SOURCE',
        [
          src('Türkiye Sigorta Birliği (TSB) Aralık 2026 Kasko Değer Listesi', 'TSB', 'https://www.tsb.org.tr/tr/kasko-deger-listesi', SNAPSHOT_DATE),
        ],
        SNAPSHOT_DATE,
        TTL_POLICY_DAYS.TSB,
        'TSB Kasko Değer Listesi tek resmî sektör otoritesi yayınıdır.'
      ),
    },
    tnb_transfer_fee: {
      proportional_rate_per_thousand: 2,
      min_fee_tl: 1000,
      base_year: 2026,
      law_ref: '7566 s. Kanun (492 s. Harçlar Kanunu)',
      provenance: prov(
        'VERIFIED',
        [
          src('7566 Sayılı Kanun / 492 Sayılı Harçlar Kanunu (01.01.2026)', 'TNB', 'Resmi Gazete 7566 s. Kanun', SNAPSHOT_DATE),
          src('Türkiye Noterler Birliği 2026 Araç Satış ve Devir Harcı Uygulaması', 'TNB', 'https://portal.tnb.org.tr/', SNAPSHOT_DATE),
        ],
        SNAPSHOT_DATE,
        TTL_POLICY_DAYS.TNB,
        'Bireysel araç satış/devirlerinde satış bedelinin binde 2 (%0,2) nispi harcı, asgari 1.000 TL (ruhsat ve noter hizmet bedeli hariç).'
      ),
    },
  };

  if (incoming.market) {
    market_config = {
      fuel_prices_tl: deepMergeSection(market_config.fuel_prices_tl, incoming.market.fuel_prices_tl),
      mtv_2027_estimate: deepMergeSection(market_config.mtv_2027_estimate, incoming.market.mtv_2027_estimate),
      tsb_snapshot: deepMergeSection(market_config.tsb_snapshot, incoming.market.tsb_snapshot),
      tnb_transfer_fee: deepMergeSection(market_config.tnb_transfer_fee, incoming.market.tnb_transfer_fee),
    };
  }

  // Sıfır bayi (M) eşleşme haritası — gerçek ikinci dış kaynak (resmî Türkiye marka sitesi) teyidi için
  const MO_MAP = {
    'Skoda Enyaq': 'Enyaq', 'Volkswagen Passat Variant': 'Passat', 'Renault Megane Sedan': 'Megane',
    'Renault R5 E-Tech': 'R5 E-Tech', 'Renault Scenic E-Tech': 'Scenic', 'Dacia Sandero Stepway': 'Sandero',
    'Citroën ë-C3': 'C3', 'Citroën ë-C4': 'C4', 'Citroën ë-C4 X': 'C4 X',
    'Toyota Corolla Sedan': 'Corolla', 'Toyota Corolla Hatchback': 'Corolla', 'Kia Niro EV': 'Niro',
  };
  const oemModelMap = new Map();
  for (const m of E.M) {
    const mo = MO_MAP[`${m.b} ${m.n}`] || m.n;
    const url = E.KAYNAK[m.b] || '';
    if (url && !/webtekno\.com/i.test(url)) {
      const k = `${m.b}|${mo}`;
      if (!oemModelMap.has(k)) oemModelMap.set(k, []);
      oemModelMap.get(k).push({ m, url });
    }
  }

  // 2. Generations (K_, GOVDE, YOLCU, OLCU, NCAP, MAK, foto.json)
  const generations = [];
  const usedGenIds = new Set();
  for (const k of E.KK) {
    const key = E.kAnah(k);
    const olcuFlags = E.OLCU[key] || '';
    const gov = E.GOVDE[key] || null;
    const yolcu = E.YOLCU[key] || [];
    const ncap = E.NCAP[key] || null;
    const makYears = (E.MAK[`${k.b}|${k.mo}`] || []).filter(y => y >= k.y1 && y <= k.y2);

    const lenMm = Number.isFinite(k.L) ? k.L * 10 : null;
    const [vMin, vMax] = parseRangeNumbers(k.V);
    const isEvTank = /batarya|elektrik/i.test(k.D || '');
    const [dMin, dMax] = isEvTank ? [null, null] : parseRangeNumbers(k.D);

    const body_overrides = {};
    if (gov) {
      for (const [code, val] of Object.entries(gov)) {
        if (code === '_') continue;
        body_overrides[code] = {
          length_mm: val[0] ? val[0] * 10 : null,
          standard_text: String(val[1] || ''),
        };
      }
    }

    const powertrain_overrides = yolcu.map(r => ({
      match_pattern: r[0] || '',
      years: [r[1], r[2]],
      length_mm: r[3] ? r[3] * 10 : null,
      trunk_text: String(r[4] || ''),
      body_code: r[5] || null,
    }));

    const fotos = F_DATA.g
      .filter(g => g[0] === k.b && g[1] === k.mo && g[2] <= k.y2 && g[3] >= k.y1)
      .map(g => ({
        years: [g[2], g[3]],
        gallery_file: `f/${g[4]}`,
        thumb_file: `f/t-${g[4]}`,
        count: g[6],
        note: g[9] || null,
      }));

    // Gerçek 2. kaynak kontrolü: kasa 2026'da resmî OEM (M) listesinde ve değerler <%5 uyumluysa çift kaynaklı VERIFIED!
    const oemEntries = k.y2 >= 2026 ? (oemModelMap.get(`${k.b}|${k.mo}`) || []) : [];
    const oemLenMatch = oemEntries.find(e => e.m.L && lenMm && Math.abs(e.m.L - lenMm) / lenMm < 0.05);
    const oemTrunkMatch = oemEntries.find(e => {
      if (!e.m.V || vMin == null) return false;
      const hi = vMax ?? vMin;
      if (e.m.V >= vMin && e.m.V <= hi) return true;
      const nearest = Math.abs(e.m.V - vMin) < Math.abs(e.m.V - hi) ? vMin : hi;
      return Math.abs(e.m.V - nearest) / nearest < 0.05;
    });

    const lenSources = [];
    if (olcuFlags.includes('u')) lenSources.push(src('Almanca/İngilizce Vikipedi Teknik Tablosu (CC BY-SA 4.0)', 'ADAC', `OLCU:${key}:u`, SNAPSHOT_DATE));
    if (oemLenMatch) lenSources.push(src(`${k.b} Türkiye Resmî Model Föyü`, 'OEM_TR_PDF', oemLenMatch.url, SNAPSHOT_DATE));
    if (!lenSources.length) lenSources.push(src('Araç Rehberi Kasa Derlemesi (üretici belgesiyle teyitsiz)', 'SERVICE_TR', `K_:${key}:L`, SNAPSHOT_DATE));
    const lenProv = prov(lenSources.length >= 2 ? 'VERIFIED' : 'SINGLE_SOURCE', lenSources, SNAPSHOT_DATE, lenSources.length >= 2 ? TTL_POLICY_DAYS.OEM_TR_PDF : TTL_POLICY_DAYS.ADAC);

    const bagSources = [];
    if (olcuFlags.includes('b')) bagSources.push(src('Almanca/İngilizce Vikipedi Bagaj Verisi (CC BY-SA 4.0)', 'ADAC', `OLCU:${key}:b`, SNAPSHOT_DATE));
    if (oemTrunkMatch) bagSources.push(src(`${k.b} Türkiye Resmî Model Föyü`, 'OEM_TR_PDF', oemTrunkMatch.url, SNAPSHOT_DATE));
    if (!bagSources.length) bagSources.push(src('Araç Rehberi Kasa Derlemesi (üretici belgesiyle teyitsiz)', 'SERVICE_TR', `K_:${key}:V`, SNAPSHOT_DATE));
    const bagProv = prov(bagSources.length >= 2 ? 'VERIFIED' : 'SINGLE_SOURCE', bagSources, SNAPSHOT_DATE, bagSources.length >= 2 ? TTL_POLICY_DAYS.OEM_TR_PDF : TTL_POLICY_DAYS.ADAC);

    const depSources = olcuFlags.includes('d')
      ? [src('Almanca/İngilizce Vikipedi Depo Verisi (CC BY-SA 4.0)', 'ADAC', `OLCU:${key}:d`, SNAPSHOT_DATE)]
      : [src('Araç Rehberi Kasa Derlemesi (üretici belgesiyle teyitsiz)', 'SERVICE_TR', `K_:${key}:D`, SNAPSHOT_DATE)];
    const depProv = prov('SINGLE_SOURCE', depSources, SNAPSHOT_DATE, olcuFlags.includes('d') ? TTL_POLICY_DAYS.ADAC : TTL_POLICY_DAYS.SERVICE_TR);

    const needsField = fieldName => ({
      value: null,
      provenance: prov('NEEDS_VERIFY', [], null, TTL_POLICY_DAYS.OEM_TR_PDF, `${fieldName} değeri üretici PDF broşüründen henüz çekilmedi; uydurulmadı.`),
    });

    const chassisMatch = k.ad.match(/\(([^)]+)\)/);
    const chassis_code = chassisMatch ? chassisMatch[1] : k.ad;

    // Kasa üst provenance: YALNIZ gerçekten 2 bağımsız teknik kaynak (Vikipedi + OEM Türkiye modeli) varsa VERIFIED!
    const genSources = [];
    if (olcuFlags.includes('u') || olcuFlags.includes('b') || olcuFlags.includes('d')) {
      genSources.push(src('Almanca/İngilizce Vikipedi Kasa Karşılaştırması (CC BY-SA 4.0)', 'ADAC', `OLCU:${key}`, SNAPSHOT_DATE));
    }
    if (oemLenMatch || oemTrunkMatch) {
      genSources.push(src(`${k.b} Türkiye Resmî Model Föyü`, 'OEM_TR_PDF', (oemLenMatch || oemTrunkMatch).url, SNAPSHOT_DATE));
    }
    if (!genSources.length) {
      genSources.push(src('Araç Rehberi Kasa Derlemesi', 'SERVICE_TR', `K_:${key}`, SNAPSHOT_DATE));
    }
    const genStatus = genSources.length >= 2 ? 'VERIFIED' : 'SINGLE_SOURCE';

    let genId = slugify(`${k.b}-${k.mo}-${k.ad}-${k.y1}`);
    if (usedGenIds.has(genId)) {
      let c = 2;
      while (usedGenIds.has(`${genId}-${c}`)) c++;
      genId = `${genId}-${c}`;
    }
    usedGenIds.add(genId);

    generations.push({
      generation_id: genId,
      brand: k.b,
      model: k.mo,
      chassis_code,
      display_name: k.ad,
      tr_sale_years: [k.y1, k.y2],
      facelift_years: makYears,
      dimensions_mm: {
        length: { value: lenMm, provenance: lenProv },
        width: needsField('Genişlik (mm)'),
        height: needsField('Yükseklik (mm)'),
        wheelbase: needsField('Aks mesafesi (mm)'),
        ground_clearance: needsField('Yerden yükseklik (mm)'),
      },
      entry_type: inferEntryType(k.b, k.mo, E.SUVR),
      trunk_liters: {
        standard: vMin != null ? Math.round(vMin) : null,
        standard_max: vMax != null ? Math.round(vMax) : null,
        folded: null,
        sliding_seat_note: /kaydırmalı|kızaklı/i.test(k.arti.join(' ')) ? k.arti.find(t => /kaydırmalı|kızaklı/i.test(t)) : null,
        body_overrides,
        powertrain_overrides,
        provenance: bagProv,
      },
      fuel_tank_liters: {
        min: dMin,
        max: dMax,
        raw_text: String(k.D || ''),
        is_ev: isEvTank,
        provenance: depProv,
      },
      rear_suspension: {
        value: null,
        provenance: prov('NEEDS_VERIFY', [], null, TTL_POLICY_DAYS.OEM_TR_PDF, 'Arka süspansiyon tipi üretici teknik föyünden doğrulanmalı.'),
      },
      euro_ncap: ncap
        ? {
            stars: ncap.s,
            test_year: ncap.y,
            adult_pct: ncap.a ?? null,
            child_pct: ncap.c ?? null,
            vru_pct: ncap.p ?? null,
            assist_pct: ncap.g ?? null,
            note: ncap.not || null,
            provenance: prov(
              'SINGLE_SOURCE',
              [
                src('Euro NCAP Resmî Çarpışma Testi Raporu', 'ADAC', `https://www.euroncap.com/ (${k.b} ${k.mo} ${ncap.y})`, SNAPSHOT_DATE),
              ],
              SNAPSHOT_DATE,
              TTL_POLICY_DAYS.ADAC,
              'Euro NCAP Avrupa çarpışma testinde tek resmî otoritedir.'
            ),
          }
        : null,
      pros: k.arti.map(x => x.trim()).filter(Boolean),
      cons: k.eksi.map(x => x.trim()).filter(Boolean),
      photo_map: fotos,
      provenance: prov(genStatus, genSources, SNAPSHOT_DATE, TTL_POLICY_DAYS.ADAC),
    });
  }

  // 3. Powertrains (T_ tablosu — sıfır uydurma bakım aralığı, sıfır sahte çift kaynak)
  const powertrains = [];
  const tLines = E.T_.split('\n').filter(Boolean);
  for (let idx = 0; idx < tLines.length; idx++) {
    const a = tLines[idx].split('|');
    const [b, mo, y1s, y2s, fRaw, hRaw, hpRaw, nmRaw, dRaw, smRaw, saRaw, kmRaw, kaRaw, manRaw, gaRaw, kodRaw, adRaw] = a;
    const y1 = +y1s, y2 = +y2s;
    const h = hRaw ? +hRaw : null;
    const hp = hpRaw ? +hpRaw : null;
    const nm = nmRaw ? +nmRaw : null;
    const [sMin, sMax] = parseRangeNumbers(saRaw || smRaw);
    const [kgMin, kgMax] = parseRangeNumbers(kaRaw || kmRaw);
    const mappedF = fRaw === 'P' ? 'H' : fRaw === 'G' ? 'L' : fRaw;
    const isDieselMild = fRaw === 'D' && /MHEV|MILD|48V/i.test(adRaw || '');

    // probeAd: gaRaw dolu ve kodRaw boşsa markanın otomatik şanzıman kodu/tipini uydurmadan temiz eşleştir
    let transHint = '';
    if (kodRaw) transHint = kodRaw;
    else if (gaRaw) {
      if (/^(Volkswagen|Skoda|Seat|Audi|Cupra)$/.test(b)) transHint = 'DSG';
      else if (/^(Renault|Dacia)$/.test(b)) transHint = 'EDC';
      else if (/^(Hyundai|Kia)$/.test(b)) transHint = 'DCT';
      else if (manRaw === '0') transHint = 'OTOMATIK';
    } else if (manRaw === '1') {
      transHint = 'MANUEL';
    }

    const probeAd = `${mo} ${h ? h.toFixed(1) + ' ' : ''}${adRaw || ''} ${hp ? hp + ' ' : ''}${transHint}`.trim();
    const midY = Math.min(2026, Math.max(2012, y2));
    const eObj = E.motorBul(b, probeAd, midY, mappedF);
    const sObj = E.sanzBul(b, probeAd, mappedF);
    const fakeX = { b, mo, y: midY, f: mappedF, h, hp, ad: probeAd, ham: probeAd, e: eObj, s: sObj };
    const kav = E.kavrama(fakeX);
    const trgCode = E.trg(fakeX);
    const timingType = mappedF === 'E' ? 'Yok' : parseTimingType(trgCode);

    const familyTitle = eObj && !eObj.gen ? E.motTek(fakeX, eObj.t) : null;
    const cleanFuel = mapFuelSubtype(fRaw, fRaw === 'P', isDieselMild);
    const displayName = `${h ? h.toFixed(1).replace('.', ',') + ' ' : ''}${adRaw ? adRaw + ' ' : ''}${cleanFuel}${hp ? ' · ' + hp + ' bg' : ''}`.trim();

    const tLineNo = tStartLine + idx;
    const tSource = [src('Almanca Vikipedi Teknik Tablo (CC BY-SA 4.0)', 'ADAC', `T_:line:${tLineNo}`, SNAPSHOT_DATE)];
    const hasEngineFamily = Boolean(eObj && !eObj.gen);

    // Şanzıman yağı değişim eşiği: YALNIZ üretici servis takvimi kesin bilinen VAG ıslak DSG kodları (uydurma yok!)
    const transCode = kodRaw || kav?.kod || null;
    const KNOWN_OIL_KM = { DQ250: 60000, DQ500: 60000, DL501: 60000, DL382: 60000, DQ381: 120000 };
    const oilChangeKm = transCode && Object.hasOwn(KNOWN_OIL_KM, transCode) ? KNOWN_OIL_KM[transCode] : null;

    let singleGear = null;
    const variant_overrides = [];
    if (gaRaw) {
      const gn = +gaRaw;
      if (Number.isInteger(gn) && gn >= 1 && gn <= 10) {
        singleGear = gn;
      } else if (/^[4-9]{2}$/.test(gaRaw)) {
        variant_overrides.push({
          match: `gears:${gaRaw[0]}|${gaRaw[1]}`,
          reason: `Üretim yılına veya sürüme göre ${gaRaw[0]} ya da ${gaRaw[1]} ileri şanzıman seçenekleri mevcut.`,
          overrides: { gear_options: [+gaRaw[0], +gaRaw[1]] },
        });
      }
    }

    powertrains.push({
      powertrain_id: slugify(`${b}-${mo}-${y1}-${y2}-${fRaw}-${h || 'na'}-${hp || 'na'}-${idx}`),
      brand: b,
      model: mo,
      years: [y1, y2],
      display_name: displayName,
      family_id: hasEngineFamily ? slugify(eObj.t) : null,
      engine_code: null,
      cylinders: eObj?.n?.match(/(\d)\s*silindir/) ? +eObj.n.match(/(\d)\s*silindir/)[1] : null,
      displacement_l: h,
      fuel_subtype: cleanFuel,
      power: {
        hp,
        rpm: null,
        provenance: prov(hp ? 'SINGLE_SOURCE' : 'NEEDS_VERIFY', hp ? tSource : [], hp ? SNAPSHOT_DATE : null, TTL_POLICY_DAYS.ADAC),
      },
      torque: {
        nm,
        rpm: null,
        provenance: prov(nm ? 'SINGLE_SOURCE' : 'NEEDS_VERIFY', nm ? tSource : [], nm ? SNAPSHOT_DATE : null, TTL_POLICY_DAYS.ADAC),
      },
      timing: {
        type: timingType,
        // Üretici/motor koduna özel doğrulanmamış km/yıl eşiği uydurulmaz -> null
        change_km: null,
        change_years: null,
        provenance: timingType
          ? prov('SINGLE_SOURCE', [src('Motor Ailesi Triger Profili', 'SERVICE_TR', `E_:${familyTitle || b}`)], SNAPSHOT_DATE, TTL_POLICY_DAYS.SERVICE_TR)
          : prov('NEEDS_VERIFY', [], null, TTL_POLICY_DAYS.SERVICE_TR, 'Triger tipi motor kodundan doğrulanmalı.'),
      },
      transmission: {
        type: sObj ? E.vitAd(fakeX) : null,
        code: transCode,
        gears: singleGear,
        clutch_type: parseClutchType(kav?.tip, mappedF),
        oil_change_km: oilChangeKm,
        provenance: prov('SINGLE_SOURCE', tSource, SNAPSHOT_DATE, TTL_POLICY_DAYS.ADAC),
      },
      curb_weight_kg: {
        min: kgMin != null ? Math.round(kgMin) : null,
        max: kgMax != null ? Math.round(kgMax) : null,
        provenance: prov(kgMin ? 'SINGLE_SOURCE' : 'NEEDS_VERIFY', kgMin ? tSource : [], kgMin ? SNAPSHOT_DATE : null, TTL_POLICY_DAYS.ADAC),
      },
      zero_to_hundred_s: {
        min: sMin,
        max: sMax,
        provenance: prov(sMin ? 'SINGLE_SOURCE' : 'NEEDS_VERIFY', sMin ? tSource : [], sMin ? SNAPSHOT_DATE : null, TTL_POLICY_DAYS.ADAC),
      },
      top_speed_kmh: {
        value: null,
        provenance: prov('NEEDS_VERIFY', [], null, TTL_POLICY_DAYS.OEM_TR_PDF, 'Son hız değeri henüz çekilmedi; uydurulmadı.'),
      },
      real_consumption: {
        city: null,
        combined: null,
        highway: null,
        unit: mappedF === 'E' ? 'kWh/100km' : 'lt/100km',
        sample_n: null,
        provenance: prov('NEEDS_VERIFY', [], null, TTL_POLICY_DAYS.SPRITMONITOR, 'Spritmonitor gerçek kullanıcı tüketimi henüz çekilmedi; tahmini değer gerçek veri olarak yazılmadı.'),
      },
      lpg_compatibility: inferLpg(mappedF, eObj),
      variant_overrides,
      provenance: prov('SINGLE_SOURCE', tSource, SNAPSHOT_DATE, TTL_POLICY_DAYS.ADAC),
    });
  }

  // 4. Trims (DONA resmi broşürler + BAYI 337 sıfır paket + TSB model-yıl temsili serileri + incoming CSV)
  const trims = [];
  const usedTrimIds = new Set();
  const makeUniqueTrimId = base => {
    let id = slugify(base);
    if (!usedTrimIds.has(id)) { usedTrimIds.add(id); return id; }
    let c = 2;
    while (usedTrimIds.has(`${id}-${c}`)) c++;
    usedTrimIds.add(`${id}-${c}`);
    return `${id}-${c}`;
  };

  // a) Resmî broşürlü DONA kayıtları — model+yıl içi rank (1..N) + gerçek çift kaynak (OEM PDF + TSB)
  const donaRankCounter = new Map();
  for (let i = 0; i < E.DONA.length; i++) {
    const [mo, y1, y2, trimKey, hasStr, missStr, url] = E.DONA[i];
    const brand = Object.keys(V_DATA).find(b => V_DATA[b][mo]) || 'Kia';
    const std = hasStr.split(',').map(s => s.trim()).filter(Boolean);
    const miss = /eksik görünen önemli/.test(missStr) ? [] : missStr.split(',').map(s => s.trim()).filter(Boolean);
    const matchingTsb = (V_DATA[brand]?.[mo] || []).filter(r => r[0].toUpperCase().includes(trimKey) && r[1] <= y2 && r[1] + r[2].length - 1 >= y1);
    const sampleR = matchingTsb[0];
    const kaskoSeries = sampleR
      ? sampleR[2].map((v, k) => (v ? { year: sampleR[1] + k, value_tl: v * 1000 } : null)).filter(Boolean)
      : [];
    const grp = `${brand}|${mo}|${y1}`;
    const localRank = (donaRankCounter.get(grp) || 0) + 1;
    donaRankCounter.set(grp, localRank);

    const donaSources = [src(`${brand} Türkiye Resmî Donanım Föyü`, 'OEM_TR_PDF', url, SNAPSHOT_DATE)];
    if (sampleR) donaSources.push(src('TSB Kasko Değer Listesi', 'TSB', `https://www.tsb.org.tr/tr/kasko-deger-listesi#${encodeURIComponent(brand + ':' + mo + ':' + sampleR[0])}`, SNAPSHOT_DATE));

    trims.push({
      trim_id: makeUniqueTrimId(`dona-${brand}-${mo}-${y1}-${trimKey}`),
      brand,
      model: mo,
      model_year: y1,
      trim_name: trimKey,
      rank: Math.min(30, localRank),
      standard_features: std,
      missing_key_features: miss,
      tsb_code: sampleR ? sampleR[0] : null,
      kasko_series: kaskoSeries,
      provenance: prov(
        donaSources.length >= 2 ? 'VERIFIED' : 'SINGLE_SOURCE',
        donaSources,
        SNAPSHOT_DATE,
        TTL_POLICY_DAYS.OEM_TR_PDF
      ),
    });
  }

  // b) 337 Sıfır Bayi paketi (M + N_) — dürüst SINGLE_SOURCE (kendi dosyamızı 2. kaynak saymıyoruz!)
  for (const x of E.BAYI) {
    const list = E.BAYI.filter(q => q.b === x.b && q.mo === x.mo).sort((a, b) => a.val - b.val);
    const rank = Math.min(30, Math.max(1, list.findIndex(q => q.id === x.id) + 1));
    const isOfficialBrandSite = !/webtekno\.com/i.test(x.kay || '');
    trims.push({
      trim_id: makeUniqueTrimId(`bayi-${x.b}-${x.mo}-${x.ad}-${x.motor}-${x.hp || 'na'}`),
      brand: x.b,
      model: x.mo,
      model_year: E.SON,
      trim_name: `${x.ad} (${x.motor})`,
      rank,
      standard_features: [],
      missing_key_features: [],
      tsb_code: null,
      kasko_series: [{ year: E.SON, value_tl: x.val }],
      provenance: prov(
        'SINGLE_SOURCE',
        isOfficialBrandSite
          ? [src(`${x.b} Türkiye Resmî Fiyat Listesi`, 'OEM_TR_PDF', x.kay || 'official', SNAPSHOT_DATE)]
          : [src('Webtekno Aralık 2026 Bayi Liste Derlemesi', 'SERVICE_TR', x.kay || 'webtekno', SNAPSHOT_DATE)],
        SNAPSHOT_DATE,
        TTL_POLICY_DAYS.OEM_TR_PDF,
        'Paket donanım listesi resmî PDF broşürden henüz ayrıştırılmadı.'
      ),
    });
  }

  // c) TSB model-yıl temsili serileri (631 model, giriş/orta/üst) — dürüst SINGLE_SOURCE (TSB tek resmi otorite)
  for (const b of Object.keys(V_DATA)) {
    for (const mo of Object.keys(V_DATA[b])) {
      const rows = V_DATA[b][mo];
      const latestY = E.DZ[b][mo][2];
      const latestRows = rows
        .filter(r => latestY >= r[1] && r[2][latestY - r[1]])
        .sort((p, q) => p[2][latestY - p[1]] - q[2][latestY - q[1]]);
      const picks = latestRows.length <= 3
        ? latestRows
        : [latestRows[0], latestRows[Math.floor(latestRows.length / 2)], latestRows[latestRows.length - 1]];
      picks.forEach((r, idx) => {
        const series = r[2].map((v, k) => (v ? { year: r[1] + k, value_tl: v * 1000 } : null)).filter(Boolean);
        trims.push({
          trim_id: makeUniqueTrimId(`tsb-${b}-${mo}-${latestY}-${idx}-${r[0].slice(0, 32)}`),
          brand: b,
          model: mo,
          model_year: latestY,
          trim_name: r[0],
          rank: idx + 1,
          standard_features: [],
          missing_key_features: [],
          tsb_code: r[0],
          kasko_series: series,
          provenance: prov(
            'SINGLE_SOURCE',
            [src('Türkiye Sigorta Birliği Kasko Değer Listesi', 'TSB', `https://www.tsb.org.tr/tr/kasko-deger-listesi#${encodeURIComponent(b + ':' + mo + ':' + r[0])}`, SNAPSHOT_DATE)],
            SNAPSHOT_DATE,
            TTL_POLICY_DAYS.TSB
          ),
        });
      });
    }
  }

  // d) Incoming CSV (TSB / paket satırları) normalize edilerek staging trims'e katılır!
  let ingestedCsvCount = 0;
  for (let i = 0; i < incoming.tsbRows.length; i++) {
    const row = incoming.tsbRows[i];
    const brand = (row.brand || row.marka || row.Marka || '').trim();
    const model = (row.model || row.Model || '').trim();
    const trimName = (row.trim_name || row.paket || row.Tip || row.Paket || '').trim();
    const modelYear = parseInt(row.model_year || row.yil || row.Yil || String(E.SON), 10);
    const valRaw = String(row.value_tl || row.kasko_tl || row.deger || row.Deger || '').replace(/[^\d]/g, '');
    const valTl = valRaw ? parseInt(valRaw, 10) : 0;
    if (!brand || !model || !trimName || !Number.isInteger(modelYear) || modelYear < 2012 || modelYear > 2030) continue;
    trims.push({
      trim_id: makeUniqueTrimId(`incoming-csv-${brand}-${model}-${modelYear}-${trimName}-${i}`),
      brand,
      model,
      model_year: modelYear,
      trim_name: trimName,
      rank: row.rank ? Math.min(30, Math.max(1, parseInt(row.rank, 10))) : null,
      standard_features: row.standard_features ? row.standard_features.split(';').map(s => s.trim()).filter(Boolean) : [],
      missing_key_features: row.missing_key_features ? row.missing_key_features.split(';').map(s => s.trim()).filter(Boolean) : [],
      tsb_code: (row.tsb_code || row.kod || trimName).trim() || null,
      kasko_series: valTl >= 10000 ? [{ year: modelYear, value_tl: valTl }] : [],
      provenance: prov(
        'SINGLE_SOURCE',
        [src(`Gelen CSV (${row.__file})`, 'TSB', row.source_ref || `incoming:${row.__file}:row:${i + 2}`, SNAPSHOT_DATE)],
        SNAPSHOT_DATE,
        TTL_POLICY_DAYS.TSB
      ),
    });
    ingestedCsvCount++;
  }

  // 5. Issues (C kronik kuralları + ariza.json 390 profili -> 3 kademeli severe/known/maintenance + recalls)
  const issues = [];
  for (const [k, c] of Object.entries(E.C)) {
    const sources = (c.u || []).map(([name, url]) => src(name, mapSourceTypeFromUrl(url, c.e), url, SNAPSHOT_DATE));
    const FORUM_ONLY = /(sikayetvar\.com|donanimhaber\.com|araclo\.com|webtekno\.com|arabalar\.com\.tr)/i;
    const distinctUrlDomains = new Set((c.u || []).map(([, u]) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } }));
    const hasAuthoritative = (c.u || []).some(([, u]) => !FORUM_ONLY.test(u));
    const isRecall = /geri çağırma/i.test(c.e || '');
    // Dürüst statü: >=2 bağımsız dış domain ve en az biri otorite/uzman yayın ise VERIFIED; yalnız forum/şikâyet ise SINGLE_SOURCE; 0 kaynak ise NEEDS_VERIFY
    const status = distinctUrlDomains.size >= 2 && hasAuthoritative ? 'VERIFIED' : sources.length >= 1 ? 'SINGLE_SOURCE' : 'NEEDS_VERIFY';
    const verifiedAt = status === 'NEEDS_VERIFY' ? null : SNAPSHOT_DATE;
    const tier = c.s === 3 ? 'severe_chronic' : c.s === 2 ? 'known_weakness' : 'mandatory_maintenance';
    const itemProv = prov(
      status,
      sources,
      verifiedAt,
      isRecall ? TTL_POLICY_DAYS.RAPEX : TTL_POLICY_DAYS.SERVICE_TR,
      status === 'NEEDS_VERIFY' ? 'Genel kontrol notu — dış teknik kaynak bağlı değil.' : undefined
    );
    const item = {
      id: `chronic-${k}`,
      title: c.t,
      tier,
      km_range: null,
      age_range: null,
      symptom: c.b,
      inspection_step: c.y,
      cost_special_tl: null,
      cost_dealer_tl: null,
      provenance: itemProv,
    };
    const rapexMatch = (c.u || []).map(u => u[1]).join(' ').match(/\b(24V\d{3}|25V\d{3}|18V\d{3}|REC-\d{6})\b/i);
    const yearMatch = (c.w || '').match(/\b(20\d{2})\b/);
    issues.push({
      entry_id: `rule-${k}`,
      scope_type: 'chronic_rule',
      brand: null,
      model: null,
      years: null,
      severe_chronic: tier === 'severe_chronic' ? [item] : [],
      known_weakness: tier === 'known_weakness' ? [item] : [],
      mandatory_maintenance: tier === 'mandatory_maintenance' ? [item] : [],
      exempt_issues: [],
      recalls: isRecall
        ? [{
            rapex_code: rapexMatch ? rapexMatch[1].toUpperCase() : null,
            year: yearMatch ? +yearMatch[1] : null,
            affected_years: c.w,
            summary: `${c.t}: ${c.b}`,
            free_fix: /ücretsiz/i.test(c.y || '') || isRecall,
            provenance: itemProv,
          }]
        : [],
      provenance: itemProv,
    });
  }

  for (let i = 0; i < A_DATA.m.length; i++) {
    const m = A_DATA.m[i];
    const profSrc = [src('Otokronik Forum ve Şikâyet Derlemesi (resmî değil)', 'SERVICE_TR', `ariza.json:m[${i}]`, SNAPSHOT_DATE)];
    const profProv = prov('SINGLE_SOURCE', profSrc, SNAPSHOT_DATE, TTL_POLICY_DAYS.SERVICE_TR);
    const severe = [], known = [], maint = [];
    for (let j = 0; j < m.a.length; j++) {
      const a = m.a[j];
      const tier = a[1] === 3 ? 'severe_chronic' : a[1] === 2 ? 'known_weakness' : 'mandatory_maintenance';
      const kmRange = a[2] != null && a[3] != null ? (a[2] <= a[3] ? [a[2], a[3]] : [a[3], a[2]]) : null;
      const costRange = a[4] != null && a[5] != null ? (a[4] <= a[5] ? [a[4], a[5]] : [a[5], a[4]]) : null;
      const it = {
        id: `ariza-${i}-${j}`,
        title: A_DATA.t[a[0]],
        tier,
        km_range: kmRange,
        age_range: null,
        symptom: A_DATA.t[a[0]],
        inspection_step: 'Kilometre ve servis faturası kontrolü ile bağımsız ekspertiz teyidi önerilir.',
        cost_special_tl: costRange,
        cost_dealer_tl: null,
        provenance: profProv,
      };
      if (tier === 'severe_chronic') severe.push(it);
      else if (tier === 'known_weakness') known.push(it);
      else maint.push(it);
    }
    for (let j = 0; j < (m.k || []).length; j++) {
      const bk = m.k[j];
      const costRange = bk[2] != null && bk[3] != null ? (bk[2] <= bk[3] ? [bk[2], bk[3]] : [bk[3], bk[2]]) : null;
      maint.push({
        id: `bakim-${i}-${j}`,
        title: `${A_DATA.bk[bk[0]]} (${bk[1]})`,
        tier: 'mandatory_maintenance',
        km_range: null,
        age_range: null,
        symptom: `Periyodik bakım kalemi: ${bk[1]}`,
        inspection_step: 'Bakım faturasından tarih ve kilometre kontrolü yap.',
        cost_special_tl: costRange,
        cost_dealer_tl: null,
        provenance: profProv,
      });
    }
    issues.push({
      entry_id: slugify(`profile-${m.b}-${m.mo}-${m.y1}-${m.y2}-${i}`),
      scope_type: 'model_engine_profile',
      brand: m.b,
      model: m.mo,
      years: [m.y1, m.y2],
      severe_chronic: severe,
      known_weakness: known,
      mandatory_maintenance: maint,
      exempt_issues: [],
      recalls: [],
      provenance: profProv,
    });
  }

  // e) Incoming JSON paketleri (araç/motor/paket/sorun) staging dataset'e gerçekten upsert edilir!
  let ingestedJsonApplied = 0;
  for (const rec of incoming.extraRecords) {
    if (!rec || typeof rec !== 'object') continue;
    if (Array.isArray(rec.generations)) ingestedJsonApplied += upsertById(generations, rec.generations, 'generation_id');
    if (Array.isArray(rec.powertrains)) ingestedJsonApplied += upsertById(powertrains, rec.powertrains, 'powertrain_id');
    if (Array.isArray(rec.trims)) ingestedJsonApplied += upsertById(trims, rec.trims, 'trim_id');
    if (Array.isArray(rec.issues)) ingestedJsonApplied += upsertById(issues, rec.issues, 'entry_id');
    if (rec.generation_id) ingestedJsonApplied += upsertById(generations, [rec], 'generation_id');
    else if (rec.powertrain_id) ingestedJsonApplied += upsertById(powertrains, [rec], 'powertrain_id');
    else if (rec.trim_id) ingestedJsonApplied += upsertById(trims, [rec], 'trim_id');
    else if (rec.entry_id) ingestedJsonApplied += upsertById(issues, [rec], 'entry_id');
  }

  const dataset = {
    schema_version: '1.1.0',
    generated_at: new Date().toISOString(),
    ttl_policy_days: TTL_POLICY_DAYS,
    market_config,
    generations,
    powertrains,
    trims,
    issues,
  };

  fs.writeFileSync(path.join(STAGING_DIR, 'dataset.json'), JSON.stringify(dataset, null, 2), 'utf8');
  fs.writeFileSync(path.join(STAGING_DIR, 'generations.json'), JSON.stringify(generations, null, 2), 'utf8');
  fs.writeFileSync(path.join(STAGING_DIR, 'powertrains.json'), JSON.stringify(powertrains, null, 2), 'utf8');
  fs.writeFileSync(path.join(STAGING_DIR, 'trims.json'), JSON.stringify(trims, null, 2), 'utf8');
  fs.writeFileSync(path.join(STAGING_DIR, 'issues.json'), JSON.stringify(issues, null, 2), 'utf8');
  fs.writeFileSync(path.join(STAGING_DIR, 'market_config.json'), JSON.stringify(market_config, null, 2), 'utf8');
  fs.writeFileSync(
    path.join(STAGING_DIR, 'manifest.json'),
    JSON.stringify({
      stage: 'STAGING',
      generated_at: dataset.generated_at,
      snapshot_date: SNAPSHOT_DATE,
      incoming_files: incoming.filesRead,
      incoming_tsb_rows_applied: ingestedCsvCount,
      incoming_extra_records_applied: ingestedJsonApplied,
      counts: {
        generations: generations.length,
        powertrains: powertrains.length,
        trims: trims.length,
        issues: issues.length,
      },
    }, null, 2),
    'utf8'
  );

  return dataset;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const ds = runIngest();
  console.log(`[ingest_staging] Tamamlandı -> data/staging/ | generations=${ds.generations.length}, powertrains=${ds.powertrains.length}, trims=${ds.trims.length}, issues=${ds.issues.length}`);
}
