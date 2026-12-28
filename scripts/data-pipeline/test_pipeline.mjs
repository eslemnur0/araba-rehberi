import fs from 'fs';
import path from 'path';
import assert from 'assert';
import { fileURLToPath } from 'url';
import { validateAgainstSchema, isValidIsoCalendarDate, countDistinctSources } from './lib/schema_validator.mjs';
import { parseCsvSimple, walkProvenance } from './lib/extract_repo_data.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const SCHEMA = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'schema', 'vehicle.schema.json'), 'utf8'));
const DATASET = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data', 'staging', 'dataset.json'), 'utf8'));
const AUDIT = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'audit', 'audit_result.json'), 'utf8'));
const VERIFIED_PROV = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data', 'verified', 'provenance_index.json'), 'utf8'));
const VERIFIED_ISSUES = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data', 'verified', 'issues.json'), 'utf8'));

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  [GEÇTİ] ${name}`);
  } catch (err) {
    console.error(`  [BAŞARISIZ] ${name}: ${err.message}`);
    process.exitCode = 1;
  }
}

function cloneMinimal() {
  return {
    schema_version: '1.1.0',
    generated_at: '2026-12-28T12:00:00.000Z',
    ttl_policy_days: structuredClone(DATASET.ttl_policy_days),
    market_config: structuredClone(DATASET.market_config),
    generations: [structuredClone(DATASET.generations[0])],
    powertrains: [structuredClone(DATASET.powertrains[0])],
    trims: [structuredClone(DATASET.trims[0])],
    issues: [structuredClone(DATASET.issues[0])],
  };
}

console.log('=== Bölüm A Sertleştirme Doğrulama Testleri ===');

test('1. Temel staging dataset şemadan sıfır hatayla geçer', () => {
  const r = validateAgainstSchema(DATASET, SCHEMA, 20);
  assert.strictEqual(r.valid, true, JSON.stringify(r.errors.slice(0, 3)));
});

test('2. NaN ve Infinity sayısal değerleri şema reddeder', () => {
  const d = cloneMinimal();
  d.market_config.fuel_prices_tl.B = NaN;
  assert.strictEqual(validateAgainstSchema(d, SCHEMA).valid, false);
  d.market_config.fuel_prices_tl.B = Infinity;
  assert.strictEqual(validateAgainstSchema(d, SCHEMA).valid, false);
});

test('3. Prototype anahtarları (toString/constructor) additionalProperties:false ile reddedilir', () => {
  const d = cloneMinimal();
  d.toString = 'hack';
  const r = validateAgainstSchema(d, SCHEMA);
  assert.strictEqual(r.valid, false);
});

test('4. Sahte VERIFIED (tek kaynak veya null verified_at) reddedilir', () => {
  const d = cloneMinimal();
  d.generations[0].provenance = {
    status: 'VERIFIED',
    sources: [{ source_name: 'Tek', source_type: 'TSB', ref: 'https://a.com', fetched_at: '2026-12-28' }],
    verified_at: '2026-12-28',
    ttl_days: 35,
  };
  assert.strictEqual(validateAgainstSchema(d, SCHEMA).valid, false);

  const d2 = cloneMinimal();
  d2.generations[0].provenance = {
    status: 'VERIFIED',
    sources: [
      { source_name: 'A', source_type: 'TSB', ref: 'https://a.com', fetched_at: '2026-12-28' },
      { source_name: 'A', source_type: 'TSB', ref: 'https://a.com', fetched_at: '2026-12-28' },
    ],
    verified_at: '2026-12-28',
    ttl_days: 35,
  };
  assert.strictEqual(countDistinctSources(d2.generations[0].provenance.sources), 1);
  assert.strictEqual(validateAgainstSchema(d2, SCHEMA).valid, false);
});

test('5. NEEDS_VERIFY + dolu verified_at reddedilir', () => {
  const d = cloneMinimal();
  d.generations[0].dimensions_mm.width.provenance.verified_at = '2026-12-28';
  assert.strictEqual(validateAgainstSchema(d, SCHEMA).valid, false);
});

test('6. Geçersiz takvim tarihleri (2026-02-30, 2026-99-99) reddedilir', () => {
  assert.strictEqual(isValidIsoCalendarDate('2026-02-30'), false);
  assert.strictEqual(isValidIsoCalendarDate('2026-99-99'), false);
  assert.strictEqual(isValidIsoCalendarDate('2026-12-28'), true);
  const d = cloneMinimal();
  d.generated_at = '2026-02-30T10:00:00Z';
  assert.strictEqual(validateAgainstSchema(d, SCHEMA).valid, false);
});

test('7. Ters aralıklar (y1 > y2, min > max) reddedilir', () => {
  const d = cloneMinimal();
  d.generations[0].tr_sale_years = [2025, 2020];
  assert.strictEqual(validateAgainstSchema(d, SCHEMA).valid, false);
});

test('8. Yinelenen generation_id reddedilir', () => {
  const d = cloneMinimal();
  d.generations.push(structuredClone(d.generations[0]));
  assert.strictEqual(validateAgainstSchema(d, SCHEMA).valid, false);
});

test('9. issueItem.tier ile dizi adı uyumsuzluğu reddedilir', () => {
  const d = cloneMinimal();
  const it = {
    id: 'bad-tier',
    title: 'Yanlış kademe',
    tier: 'mandatory_maintenance',
    km_range: [60000, 120000],
    age_range: null,
    symptom: 'test',
    inspection_step: 'test',
    cost_special_tl: [1000, 2000],
    cost_dealer_tl: null,
    provenance: {
      status: 'SINGLE_SOURCE',
      sources: [{ source_name: 'S', source_type: 'SERVICE_TR', ref: 'ref:1', fetched_at: '2026-12-28' }],
      verified_at: '2026-12-28',
      ttl_days: 180,
    },
  };
  d.issues[0].severe_chronic = [it];
  assert.strictEqual(validateAgainstSchema(d, SCHEMA).valid, false);
});

test('10. trackedNumber negatif değer ve boşluk-dolu string reddedilir', () => {
  const d = cloneMinimal();
  d.generations[0].dimensions_mm.length.value = -4500;
  assert.strictEqual(validateAgainstSchema(d, SCHEMA).valid, false);
  const d2 = cloneMinimal();
  d2.generations[0].brand = '   ';
  assert.strictEqual(validateAgainstSchema(d2, SCHEMA).valid, false);
});

test('11. parseCsvSimple BOM ve tırnak içi virgülü doğru ayrıştırır', () => {
  const csv = '\uFEFFbrand,model,trim_name,value_tl\n"Skoda","Octavia","1.5 TSI, Style","2500000"\n';
  const rows = parseCsvSimple(csv);
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].brand, 'Skoda');
  assert.strictEqual(rows[0].trim_name, '1.5 TSI, Style');
});

test('12. Özyinelemeli walkProvenance tüm 61.500+ provenance alanını eksiksiz sayar', () => {
  let count = 0;
  walkProvenance(DATASET, () => { count++; });
  assert.strictEqual(count, AUDIT.counts.total_tracked_fields);
  assert.ok(count > 60000, `Beklenen >60000, gelen ${count}`);
});

test('13. Uydurma timing.change_km/change_years ve yanlış DL382 oil_change_km yok', () => {
  const hasFakeTiming = DATASET.powertrains.some(p => p.timing.change_km !== null || p.timing.change_years !== null);
  assert.strictEqual(hasFakeTiming, false, 'Genel uydurma triger aralığı tespit edildi');
  const dl382 = DATASET.powertrains.filter(p => p.transmission.code === 'DL382');
  assert.ok(dl382.every(p => p.transmission.oil_change_km === 60000), 'DL382 60.000 km olmalı');
});

test('14. 3 saf elektrikli kasa (Q4 e-tron, Taycan, Model S) is_ev=true işaretli', () => {
  for (const mo of ['Q4 e-tron', 'Taycan', 'Model S']) {
    const g = DATASET.generations.find(x => x.model === mo);
    assert.ok(g, `${mo} kasası bulunamadı`);
    assert.strictEqual(g.fuel_tank_liters.is_ev, true, `${mo} is_ev true olmalı`);
  }
});

test('15. Karantina sızıntısız: rule-yeni verified/issues.json içinde yok ve TNB market_config mevcut', () => {
  assert.strictEqual(VERIFIED_ISSUES.some(i => i.entry_id === 'rule-yeni'), false);
  assert.strictEqual(VERIFIED_PROV.market.tnb.min_fee_tl, 1000);
  assert.strictEqual(VERIFIED_PROV.market.tnb.rate_per_thousand, 2);
  assert.strictEqual(AUDIT.conflicts.length, 0);
  assert.strictEqual(AUDIT.hygiene.counters.slash_in_motor_display, 0);
  assert.strictEqual(AUDIT.hygiene.counters.invalid_gear_count_display, 0);
  assert.strictEqual(AUDIT.hygiene.counters.bare_mild_hybrid_label, 0);
  assert.strictEqual(AUDIT.hygiene.counters.dup_card_pros_cons, 0);
});

test('16. NEEDS_VERIFY + dolu non-value alt alan (real_consumption.combined / power.hp) walkProvenance ile yakalanır', () => {
  const d = cloneMinimal();
  d.powertrains[0].real_consumption = {
    city: null,
    combined: 6.5,
    highway: null,
    unit: 'lt/100km',
    sample_n: null,
    provenance: { status: 'NEEDS_VERIFY', sources: [], verified_at: null, ttl_days: 180 },
  };
  let caught = false;
  walkProvenance(d, (p, ctx) => {
    if (ctx.field === 'real_consumption' && p.status === 'NEEDS_VERIFY' && ctx.hasValue === true) caught = true;
  });
  assert.strictEqual(caught, true, 'real_consumption dolu NEEDS_VERIFY yakalanamadı');
});

test('17. Forum/şikâyet ikilisi (rule-edc, rule-mgdct, rule-togg) yapay VERIFIED değil SINGLE_SOURCE', () => {
  for (const id of ['rule-edc', 'rule-mgdct', 'rule-togg', 'rule-gdi16']) {
    const rec = DATASET.issues.find(i => i.entry_id === id);
    assert.ok(rec, `${id} bulunamadı`);
    assert.strictEqual(rec.provenance.status, 'SINGLE_SOURCE', `${id} SINGLE_SOURCE olmalı, gelen: ${rec.provenance.status}`);
  }
});

console.log(`=== Sonuç: ${passed}/17 test geçti ===`);
