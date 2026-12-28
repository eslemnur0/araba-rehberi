import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { validateAgainstSchema, countDistinctSources, isValidIsoCalendarDate } from './lib/schema_validator.mjs';
import { loadRepoEngine, TTL_POLICY_DAYS, parseRangeNumbers, sha256File, walkProvenance } from './lib/extract_repo_data.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const STAGING_PATH = path.join(REPO_ROOT, 'data', 'staging', 'dataset.json');
const VERIFIED_MARKET_PATH = path.join(REPO_ROOT, 'data', 'verified', 'market_config.json');
const SCHEMA_PATH = path.join(REPO_ROOT, 'schema', 'vehicle.schema.json');
const AUDIT_DIR = path.join(REPO_ROOT, 'audit');

function daysBetween(isoDateStr, refDate = new Date()) {
  if (!isoDateStr || !isValidIsoCalendarDate(isoDateStr)) return NaN;
  const d = new Date(isoDateStr);
  if (Number.isNaN(d.getTime())) return NaN;
  return Math.floor((refDate.getTime() - d.getTime()) / (1000 * 60 * 60 * 24));
}

function normWords(s) {
  return String(s || '')
    .toLocaleLowerCase('tr')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ı/g, 'i')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function runAudit() {
  fs.mkdirSync(AUDIT_DIR, { recursive: true });
  if (!fs.existsSync(STAGING_PATH)) {
    throw new Error('data/staging/dataset.json bulunamadı. Önce ingest_staging.mjs çalıştırın.');
  }
  const datasetSha256 = sha256File(STAGING_PATH);
  const dataset = JSON.parse(fs.readFileSync(STAGING_PATH, 'utf8'));
  const schema = JSON.parse(fs.readFileSync(SCHEMA_PATH, 'utf8'));
  const { E, V_DATA } = loadRepoEngine(REPO_ROOT);

  // 1. JSON Schema + Semantik Doğrulama
  const schemaRes = validateAgainstSchema(dataset, schema, 250);

  // 2. TÜM Provenance alanlarını özyinelemeli (%100 kapsam) tara
  const provStats = { VERIFIED: 0, SINGLE_SOURCE: 0, CONFLICT: 0, NEEDS_VERIFY: 0 };
  const conflicts = [];
  const needsVerify = [];
  const ttlIssues = [];
  const physicalIssues = [];
  const hygieneIssues = [];
  const priceAnomalies = [];
  const hierarchyIssues = [];
  const criticalErrors = [];

  if (!schemaRes.valid) {
    criticalErrors.push({ type: 'schema_validation_failed', count: schemaRes.errors.length });
  }

  const refNow = new Date();

  walkProvenance(dataset, (p, ctx) => {
    const st = p.status;
    provStats[st] = (provStats[st] || 0) + 1;

    // VERIFIED için en az 2 bağımsız kaynak ve geçerli verified_at kontrolü
    if (st === 'VERIFIED') {
      const distinct = countDistinctSources(p.sources);
      if (distinct < 2 || !p.verified_at) {
        criticalErrors.push({
          type: 'false_verified_provenance',
          entityType: ctx.entityType,
          entityId: ctx.entityId,
          field: ctx.field,
          distinct_sources: distinct,
        });
      }
    }

    if (st === 'CONFLICT') {
      conflicts.push({
        entityType: ctx.entityType,
        entityId: ctx.entityId,
        altId: ctx.altId || null,
        field: ctx.field,
        path: ctx.path,
        note: p.note || 'Çelişki',
        sources: p.sources || [],
      });
    } else if (st === 'NEEDS_VERIFY') {
      needsVerify.push({
        entityType: ctx.entityType,
        entityId: ctx.entityId,
        field: ctx.field,
        path: ctx.path,
        has_unverified_value: ctx.hasValue === true,
        note: p.note || 'Doğrulama bekliyor',
      });
      if (ctx.hasValue === true) {
        criticalErrors.push({
          type: 'unverified_non_null_value',
          entityType: ctx.entityType,
          entityId: ctx.entityId,
          field: ctx.field,
        });
      }
    }

    // TTL ve tarih geçerliliği kontrolü (hem geçmiş süresi dolmuş hem gelecek tarih)
    if (st === 'VERIFIED' || st === 'SINGLE_SOURCE') {
      if (!p.verified_at) {
        ttlIssues.push({ type: 'missing_verified_at', entityType: ctx.entityType, entityId: ctx.entityId, field: ctx.field });
      } else {
        const ageDays = daysBetween(p.verified_at, refNow);
        if (Number.isNaN(ageDays)) {
          ttlIssues.push({ type: 'invalid_date', entityType: ctx.entityType, entityId: ctx.entityId, field: ctx.field, verified_at: p.verified_at });
        } else if (ageDays < -1) {
          ttlIssues.push({ type: 'future_date', entityType: ctx.entityType, entityId: ctx.entityId, field: ctx.field, verified_at: p.verified_at, age_days: ageDays });
        } else if (p.ttl_days && ageDays > p.ttl_days) {
          ttlIssues.push({ type: 'ttl_expired', entityType: ctx.entityType, entityId: ctx.entityId, field: ctx.field, verified_at: p.verified_at, ttl_days: p.ttl_days, age_days: ageDays });
        }
      }
    }

    for (const s of (p.sources || [])) {
      const policyTtl = TTL_POLICY_DAYS[s.source_type] || p.ttl_days;
      const age = daysBetween(s.fetched_at, refNow);
      if (Number.isNaN(age)) {
        ttlIssues.push({ type: 'invalid_source_date', entityType: ctx.entityType, entityId: ctx.entityId, field: ctx.field, source: s.source_name, fetched_at: s.fetched_at });
      } else if (age < -1) {
        ttlIssues.push({ type: 'future_source_date', entityType: ctx.entityType, entityId: ctx.entityId, field: ctx.field, source: s.source_name, fetched_at: s.fetched_at, age_days: age });
      } else if (policyTtl && age > policyTtl) {
        ttlIssues.push({ type: 'source_ttl_expired', entityType: ctx.entityType, entityId: ctx.entityId, field: ctx.field, source: s.source_name, source_type: s.source_type, fetched_at: s.fetched_at, ttl_days: policyTtl, age_days: age });
      }
    }
  });

  // 3. Önceki verified market_config snapshot'ına göre >%25 fiyat/vergi anomali testi
  if (fs.existsSync(VERIFIED_MARKET_PATH)) {
    const prevMarket = JSON.parse(fs.readFileSync(VERIFIED_MARKET_PATH, 'utf8'));
    for (const fk of ['B', 'D', 'L', 'E']) {
      const prevV = prevMarket?.fuel_prices_tl?.[fk];
      const currV = dataset.market_config.fuel_prices_tl[fk];
      if (prevV && currV && Math.abs(currV - prevV) / prevV > 0.25) {
        priceAnomalies.push({
          type: 'market_fuel_jump_gt_25pct',
          entityId: `fuel_${fk}`,
          prev: prevV,
          curr: currV,
          pct: Math.round(((currV - prevV) / prevV) * 100),
        });
      }
    }
    const prevYdo = prevMarket?.mtv_2027_estimate?.ydo_percent;
    const currYdo = dataset.market_config.mtv_2027_estimate.ydo_percent;
    if (prevYdo && currYdo && Math.abs(currYdo - prevYdo) / prevYdo > 0.25) {
      priceAnomalies.push({ type: 'market_mtv_ydo_jump_gt_25pct', entityId: 'mtv_ydo', prev: prevYdo, curr: currYdo, pct: Math.round(((currYdo - prevYdo) / prevYdo) * 100) });
    }
    const prevTnb = prevMarket?.tnb_transfer_fee?.min_fee_tl;
    const currTnb = dataset.market_config.tnb_transfer_fee?.min_fee_tl;
    if (prevTnb && currTnb && Math.abs(currTnb - prevTnb) / prevTnb > 0.25) {
      priceAnomalies.push({ type: 'market_tnb_fee_jump_gt_25pct', entityId: 'tnb_min_fee', prev: prevTnb, curr: currTnb, pct: Math.round(((currTnb - prevTnb) / prevTnb) * 100) });
    }
  }

  // 4. Generations fiziksel ve metin hijyeni kontrolü
  for (const g of dataset.generations) {
    if (!g.fuel_tank_liters.is_ev && g.fuel_tank_liters.min != null) {
      if (g.fuel_tank_liters.min < 35 || (g.fuel_tank_liters.max ?? g.fuel_tank_liters.min) > 85) {
        physicalIssues.push({
          type: 'fuel_tank_out_of_35_85',
          severity: 'INFO',
          entityId: g.generation_id,
          label: `${g.brand} ${g.model} (${g.display_name})`,
          value: g.fuel_tank_liters.raw_text,
          detail: 'Standart binek 35-85 lt aralığı dışında (mini şehir aracı veya büyük SUV/lüks sedan olabilir).',
        });
      }
    }
    const proSet = new Set(g.pros.map(normWords));
    const conSet = new Set(g.cons.map(normWords));
    if (proSet.size < g.pros.length || conSet.size < g.cons.length) {
      hygieneIssues.push({ type: 'duplicate_pros_cons', entityId: g.generation_id, label: `${g.brand} ${g.model} (${g.display_name})` });
    }
    for (const p of proSet) {
      if (conSet.has(p)) {
        hygieneIssues.push({ type: 'pro_equals_con', entityId: g.generation_id, label: `${g.brand} ${g.model} (${g.display_name})`, text: p });
      }
    }
  }

  // 5. Çift Kaynak Çatışma Kontrolü (%5+ fark): M (bayi sıfır) vs K_ (kasa) — model/gövde/motor bağlamıyla!
  const MO_MAP = {
    'Skoda Enyaq': 'Enyaq', 'Volkswagen Passat Variant': 'Passat', 'Renault Megane Sedan': 'Megane',
    'Renault R5 E-Tech': 'R5 E-Tech', 'Renault Scenic E-Tech': 'Scenic', 'Dacia Sandero Stepway': 'Sandero',
    'Citroën ë-C3': 'C3', 'Citroën ë-C4': 'C4', 'Citroën ë-C4 X': 'C4 X',
    'Toyota Corolla Sedan': 'Corolla', 'Toyota Corolla Hatchback': 'Corolla', 'Kia Niro EV': 'Niro',
  };
  for (const m of E.M) {
    const mo = MO_MAP[`${m.b} ${m.n}`] || m.n;
    const ks = E.kasaBul(m.b, mo, 2026);
    if (!ks.length) {
      needsVerify.push({
        entityType: 'generation',
        entityId: `${m.b}|${mo}|2026`,
        field: 'missing_kasa_2026',
        note: `Sıfır bayi listesinde (M) bulunan ${m.b} ${m.n} için 2026 kasa satırı K_ tablosunda yok.`,
      });
      continue;
    }
    const k = ks[0];
    const firstPkg = (m.p[0] || '').split('|');
    const motorHint = firstPkg[1] || '';
    const fuelHint = firstPkg[4] || '';
    const bodyHint = /Hatchback/i.test(m.n) ? 'HATCHBACK' : /Variant|Combi/i.test(m.n) ? 'VARIANT' : /Sedan/i.test(m.n) ? 'SEDAN' : '';
    const ctxAd = `${m.n} ${bodyHint}`.trim();
    const o = E.olcu(k, { b: m.b, mo, y: 2026, ad: ctxAd, ham: ctxAd, motor: motorHint, f: fuelHint });
    const kLenMm = o.L ? o.L * 10 : null;
    if (m.L && kLenMm) {
      const diffPct = Math.abs(m.L - kLenMm) / kLenMm;
      if (diffPct >= 0.05) {
        conflicts.push({
          entityType: 'generation',
          entityId: E.kAnah(k),
          field: 'dimensions_mm.length',
          note: `M (${m.L} mm) ile K_ (${kLenMm} mm) arasında %${(diffPct * 100).toFixed(1)} fark (>= %5).`,
          values: { M_mm: m.L, K_mm: kLenMm },
        });
      }
    }
    const [kVmin, kVmax] = parseRangeNumbers(o.V);
    if (m.V && kVmin != null) {
      const hi = kVmax ?? kVmin;
      const inRange = m.V >= kVmin && m.V <= hi;
      if (!inRange) {
        const nearest = Math.abs(m.V - kVmin) < Math.abs(m.V - hi) ? kVmin : hi;
        const diffPct = Math.abs(m.V - nearest) / nearest;
        if (diffPct >= 0.05) {
          conflicts.push({
            entityType: 'generation',
            entityId: E.kAnah(k),
            field: 'trunk_liters.standard',
            note: `M (${m.V} lt) ile K_ (${o.V} lt) arasında %${(diffPct * 100).toFixed(1)} bagaj farkı (>= %5).`,
            values: { M_lt: m.V, K_lt: o.V },
          });
        }
      }
    }
  }

  // 6. MHEV / HEV / PHEV / 4x4 bagaj override eksikliği kontrolü (KESME YOK — tamamı!)
  const hibModels = new Set();
  for (const b of Object.keys(V_DATA)) {
    for (const mo of Object.keys(V_DATA[b])) {
      let hasIce = false, hasHyb = false;
      for (const r of V_DATA[b][mo]) {
        const y2 = r[1] + r[2].length - 1;
        if (y2 < 2020) continue;
        const f = E.yakit(b, mo, r[0]);
        if (f === 'B' || f === 'D') hasIce = true;
        if (f === 'H' || f === 'M') hasHyb = true;
      }
      if (hasIce && hasHyb) {
        const ks = E.kasaBul(b, mo, 2024);
        if (ks.length && !E.YOLCU[E.kAnah(ks[0])]) {
          hibModels.add(`${b}|${mo}|${ks[0].ad}`);
        }
      }
    }
  }
  for (const hm of [...hibModels].sort()) {
    physicalIssues.push({
      type: 'hybrid_trunk_override_missing',
      severity: 'WARN',
      entityId: hm,
      label: hm.replace(/\|/g, ' '),
      detail: 'Aynı kasada hem içten yanmalı hem hibrit/MHEV versiyon satılmış; hibrit batarya bagaj farkı (YOLCU override) doğrulanmalı.',
    });
  }

  // 7. Powertrains fiziksel & ifade tutarlılığı
  for (const pt of dataset.powertrains) {
    if (pt.power.hp && pt.curb_weight_kg.min && pt.zero_to_hundred_s.min && pt.fuel_subtype !== 'Elektrik' && pt.fuel_subtype !== 'Tam hibrit' && pt.fuel_subtype !== 'Şarjlı hibrit') {
      const avgKg = (pt.curb_weight_kg.min + (pt.curb_weight_kg.max ?? pt.curb_weight_kg.min)) / 2;
      const avgSec = (pt.zero_to_hundred_s.min + (pt.zero_to_hundred_s.max ?? pt.zero_to_hundred_s.min)) / 2;
      const hpPerTon = (pt.power.hp / avgKg) * 1000;
      const product = hpPerTon * avgSec;
      if (product < 520 || product > 2250 || (hpPerTon >= 130 && avgSec >= 13.5) || (hpPerTon <= 60 && avgSec <= 9.0)) {
        physicalIssues.push({
          type: 'hp_ton_vs_accel_mismatch',
          severity: 'WARN',
          entityId: pt.powertrain_id,
          label: `${pt.brand} ${pt.model} ${pt.display_name}`,
          detail: `${pt.power.hp} bg / ${Math.round(avgKg)} kg (${hpPerTon.toFixed(1)} bg/ton) ile 0-100 ${avgSec.toFixed(1)} sn fiziksel bandın dışında (çarpım=${Math.round(product)}).`,
        });
      }
    }

    // Tüketim sıralaması: EV ve Tam/Şarjlı hibritte otoyol > şehir içi normaldir; yalnız ICE ve MHEV için uygula!
    const rc = pt.real_consumption;
    const isIceOrder = !['Elektrik', 'Tam hibrit', 'Şarjlı hibrit'].includes(pt.fuel_subtype);
    if (isIceOrder && rc.city != null && rc.combined != null && rc.highway != null) {
      if (!(rc.city >= rc.combined && rc.combined >= rc.highway)) {
        physicalIssues.push({
          type: 'consumption_order_invalid',
          severity: 'ERROR',
          entityId: pt.powertrain_id,
          label: `${pt.brand} ${pt.model} ${pt.display_name}`,
          detail: `şehir içi (${rc.city}) >= karma (${rc.combined}) >= uzun yol (${rc.highway}) koşulu bozuluyor.`,
        });
        criticalErrors.push({ type: 'consumption_order_invalid', entityId: pt.powertrain_id });
      }
    }
  }

  // 8. Paket donanım hiyerarşi çelişkisi kontrolü
  const trimGroups = new Map();
  for (const tr of dataset.trims) {
    if (tr.standard_features.length || tr.missing_key_features.length) {
      const gk = `${tr.brand}|${tr.model}|${tr.model_year}`;
      if (!trimGroups.has(gk)) trimGroups.set(gk, []);
      trimGroups.get(gk).push(tr);
    }
  }
  for (const [gk, list] of trimGroups.entries()) {
    list.sort((a, b) => (a.rank || 99) - (b.rank || 99));
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const low = list[i], high = list[j];
        const lowStd = low.standard_features.map(normWords);
        for (const miss of high.missing_key_features) {
          const mn = normWords(miss);
          if (lowStd.some(s => s === mn || (mn.length > 6 && s.includes(mn)))) {
            hierarchyIssues.push({ group: gk, lowTrim: low.trim_name, highTrim: high.trim_name, feature: miss });
            conflicts.push({
              entityType: 'trim',
              entityId: high.trim_id,
              field: 'missing_key_features',
              note: `Hiyerarşi çelişkisi: Alt paket (${low.trim_name}) standart donanımı "${miss}", üst pakette (${high.trim_name}) eksik görünüyor.`,
            });
          }
        }
      }
    }
  }

  // 9. Canlı Motor Üzerinde İfade Hijyeni + Tarihsel Fiyat Anomali Taraması (TÜM 12.721 TSB + 337 BAYI, ilk+son yıl)
  const hygieneCounters = {
    slash_in_motor_display: 0,
    slash_in_trans_display: 0,
    wrong_brand_stronic_or_dsg: 0,
    invalid_gear_count_display: 0,
    uncertain_trans_label: 0,
    bare_mild_hybrid_label: 0,
    raw_family_id_leak: 0,
    dup_card_pros_cons: 0,
  };
  const hygieneSamples = {
    slash_in_motor_display: [],
    slash_in_trans_display: [],
    wrong_brand_stronic_or_dsg: [],
    invalid_gear_count_display: [],
    uncertain_trans_label: [],
    bare_mild_hybrid_label: [],
    raw_family_id_leak: [],
    dup_card_pros_cons: [],
  };

  function inspectVehicleHygiene(x) {
    E.tamTsb(x);
    const motDisp = x.e && x.e.t ? E.motTek(x, x.e.t) : '';
    const vitDisp = E.vitAd(x) || '';
    const vitRendered = E.vtYaz ? E.vtYaz(vitDisp) : vitDisp;
    const yakDisp = E.yakAd ? E.yakAd(x) : (E.YAK[x.f] || '');

    if (motDisp.includes('/')) {
      hygieneCounters.slash_in_motor_display++;
      if (hygieneSamples.slash_in_motor_display.length < 15) hygieneSamples.slash_in_motor_display.push(`${x.y} ${x.b} ${x.mo}: "${motDisp}"`);
    }
    if (vitDisp.includes('/')) {
      hygieneCounters.slash_in_trans_display++;
      if (hygieneSamples.slash_in_trans_display.length < 15) hygieneSamples.slash_in_trans_display.push(`${x.y} ${x.b} ${x.mo}: "${vitDisp}"`);
    }
    if ((x.b !== 'Audi' && /S tronic/i.test(vitDisp)) || (x.b === 'Audi' && /\bDSG\b/i.test(vitDisp))) {
      hygieneCounters.wrong_brand_stronic_or_dsg++;
      if (hygieneSamples.wrong_brand_stronic_or_dsg.length < 15) hygieneSamples.wrong_brand_stronic_or_dsg.push(`${x.y} ${x.b} ${x.mo}: "${vitDisp}"`);
    }
    const gMatch = vitDisp.match(/\((\d+) ileri\)/);
    if (gMatch && (+gMatch[1] < 4 || +gMatch[1] > 10)) {
      hygieneCounters.invalid_gear_count_display++;
      if (hygieneSamples.invalid_gear_count_display.length < 15) hygieneSamples.invalid_gear_count_display.push(`${x.y} ${x.b} ${x.mo}: "${vitDisp}"`);
    }
    if (/büyük olasılıkla|türü listede yazmıyor|Kesin değil/i.test(vitRendered)) {
      hygieneCounters.uncertain_trans_label++;
      if (hygieneSamples.uncertain_trans_label.length < 15) hygieneSamples.uncertain_trans_label.push(`${x.y} ${x.b} ${x.mo} (${x.ad}): "${vitDisp}"`);
    }
    if (/^hafif hibrit$/i.test(yakDisp.trim()) || (x.motor && /^mild hybrid/i.test(x.motor.trim()))) {
      hygieneCounters.bare_mild_hybrid_label++;
      if (hygieneSamples.bare_mild_hybrid_label.length < 15) hygieneSamples.bare_mild_hybrid_label.push(`${x.y} ${x.b} ${x.mo}: motor="${x.motor || ''}", yak="${yakDisp}"`);
    }
    // Ham family_id sızıntısı (ör. "ea211-evo", "tce_13", alt çizgi veya tireli küçük harf kod)
    if (/_/.test(motDisp) || /^[a-z0-9]+-[a-z0-9-]+$/.test(motDisp.trim())) {
      hygieneCounters.raw_family_id_leak++;
      if (hygieneSamples.raw_family_id_leak.length < 15) hygieneSamples.raw_family_id_leak.push(`${x.y} ${x.b} ${x.mo}: "${motDisp}"`);
    }
    const k = x.ks[0];
    if (k && x.e) {
      const arRaw = [...(x.e.arti || []), ...(k.arti || [])];
      const ekRaw = [...(x.e.eksi || []), ...(k.eksi || [])];
      const arDedup = E.dedupTxt ? E.dedupTxt(arRaw) : arRaw;
      const ekDedup = E.dedupTxt ? E.dedupTxt(ekRaw) : ekRaw;
      const arNorm = arDedup.map(normWords);
      const ekNorm = ekDedup.map(normWords);
      if (new Set(arNorm).size < arNorm.length || new Set(ekNorm).size < ekNorm.length) {
        hygieneCounters.dup_card_pros_cons++;
        if (hygieneSamples.dup_card_pros_cons.length < 10) hygieneSamples.dup_card_pros_cons.push(`${x.y} ${x.b} ${x.mo}`);
      }
    }
  }

  for (const x of E.BAYI) inspectVehicleHygiene(x);

  let checkedTsbRows = 0;
  let checkedTsbYearInstances = 0;
  for (const b of Object.keys(V_DATA)) {
    for (const mo of Object.keys(V_DATA[b])) {
      for (const r of V_DATA[b][mo]) {
        checkedTsbRows++;
        // Her paketin en eski ve en yeni dolu yıllarını tara (geçiş dönemleri kaçmasın)
        let yFirst = -1, yLast = -1;
        for (let i = 0; i < r[2].length; i++) {
          if (r[2][i]) {
            if (yFirst < 0) yFirst = r[1] + i;
            yLast = r[1] + i;
          }
        }
        if (yLast >= 0) {
          inspectVehicleHygiene(E.tsb(b, mo, r, yLast));
          checkedTsbYearInstances++;
          if (yFirst >= 0 && yFirst !== yLast) {
            inspectVehicleHygiene(E.tsb(b, mo, r, yFirst));
            checkedTsbYearInstances++;
          }
        }

        // Tarihsel fiyat anomali testi: arada 0 (boş yıl) olsa bile son dolu yılla karşılaştır!
        let prevIdx = -1;
        for (let i = 0; i < r[2].length; i++) {
          const curr = r[2][i];
          if (!curr) continue;
          if (prevIdx >= 0) {
            const prev = r[2][prevIdx];
            const yearGap = i - prevIdx;
            if (prev > curr * 1.25) {
              priceAnomalies.push({
                type: 'older_year_gt_25pct_pricier',
                b, mo, ad: r[0],
                yPrev: r[1] + prevIdx, prevTL: prev * 1000,
                yCurr: r[1] + i, currTL: curr * 1000,
              });
            } else if (yearGap === 1 && curr > prev * 1.65) {
              priceAnomalies.push({
                type: 'single_year_jump_gt_65pct',
                b, mo, ad: r[0],
                yPrev: r[1] + prevIdx, prevTL: prev * 1000,
                yCurr: r[1] + i, currTL: curr * 1000,
              });
            }
          }
          prevIdx = i;
        }
      }
    }
  }

  const totalTracked = Object.values(provStats).reduce((a, b) => a + b, 0);
  const verifiedPct = totalTracked ? Number(((provStats.VERIFIED / totalTracked) * 100).toFixed(1)) : 0;
  const sourcedPct = totalTracked ? Number((((provStats.VERIFIED + provStats.SINGLE_SOURCE) / totalTracked) * 100).toFixed(1)) : 0;

  const result = {
    audited_at: new Date().toISOString(),
    staging_dataset_sha256: datasetSha256,
    schema_validation: {
      valid: schemaRes.valid,
      error_count: schemaRes.errors.length,
      errors: schemaRes.errors.slice(0, 50),
    },
    counts: {
      generations: dataset.generations.length,
      powertrains: dataset.powertrains.length,
      trims: dataset.trims.length,
      issues: dataset.issues.length,
      tsb_packages_audited: checkedTsbRows,
      tsb_year_instances_audited: checkedTsbYearInstances,
      bayi_packages_audited: E.BAYI.length,
      total_tracked_fields: totalTracked,
    },
    provenance_summary: {
      ...provStats,
      verified_pct: verifiedPct,
      sourced_pct: sourcedPct,
    },
    critical_errors: criticalErrors,
    conflicts,
    needs_verify: needsVerify,
    ttl_issues: ttlIssues,
    physical_issues: physicalIssues,
    hierarchy_issues: hierarchyIssues,
    hygiene: {
      counters: hygieneCounters,
      samples: hygieneSamples,
      detail_issues: hygieneIssues,
    },
    price_anomalies: priceAnomalies,
  };

  fs.writeFileSync(path.join(AUDIT_DIR, 'audit_result.json'), JSON.stringify(result, null, 2), 'utf8');
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const res = runAudit();
  console.log(JSON.stringify({
    schema_valid: res.schema_validation.valid,
    schema_errors: res.schema_validation.error_count,
    total_tracked_fields: res.counts.total_tracked_fields,
    provenance_summary: res.provenance_summary,
    critical_errors: res.critical_errors.length,
    conflicts: res.conflicts.length,
    needs_verify: res.needs_verify.length,
    ttl_issues: res.ttl_issues.length,
    physical_issues: res.physical_issues.length,
    hierarchy_issues: res.hierarchy_issues.length,
    hygiene_counters: res.hygiene.counters,
    price_anomalies: res.price_anomalies.length,
  }, null, 2));
}
