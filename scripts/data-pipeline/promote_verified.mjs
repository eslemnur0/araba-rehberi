import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { validateAgainstSchema } from './lib/schema_validator.mjs';
import { sha256File, walkProvenance } from './lib/extract_repo_data.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const STAGING_PATH = path.join(REPO_ROOT, 'data', 'staging', 'dataset.json');
const AUDIT_PATH = path.join(REPO_ROOT, 'audit', 'audit_result.json');
const SCHEMA_PATH = path.join(REPO_ROOT, 'schema', 'vehicle.schema.json');
const VERIFIED_DIR = path.join(REPO_ROOT, 'data', 'verified');

function hasRecursiveConflictOrUnverifiedValue(rec) {
  let bad = false;
  walkProvenance(rec, (p, ctx) => {
    if (p.status === 'CONFLICT') bad = true;
    // Değeri dolu olup doğrulanmamış (NEEDS_VERIFY) alan ASLA üretime geçemez!
    if (p.status === 'NEEDS_VERIFY' && ctx.hasValue === true) bad = true;
  });
  return bad;
}

export function runPromote({ strict = false } = {}) {
  if (!fs.existsSync(STAGING_PATH) || !fs.existsSync(AUDIT_PATH)) {
    throw new Error('Staging veya audit çıktısı eksik. Önce ingest ve audit çalıştırın.');
  }

  const currentSha = sha256File(STAGING_PATH);
  const dataset = JSON.parse(fs.readFileSync(STAGING_PATH, 'utf8'));
  const audit = JSON.parse(fs.readFileSync(AUDIT_PATH, 'utf8'));
  const schema = JSON.parse(fs.readFileSync(SCHEMA_PATH, 'utf8'));

  // 0. Bayat audit koruması (SHA-256 eşleşmesi zorunlu!)
  if (!audit.staging_dataset_sha256 || audit.staging_dataset_sha256 !== currentSha) {
    console.error('[promote_verified] BLOKLANDI: audit_result.json güncel data/staging/dataset.json ile eşleşmiyor (bayat denetim). Önce audit çalıştırın.');
    process.exit(1);
  }

  // 1. Şema doğrulaması — tek bir şema hatası bile build'i bloklar!
  const schemaRes = validateAgainstSchema(dataset, schema, 50);
  if (!schemaRes.valid) {
    console.error(`[promote_verified] BLOKLANDI: Şema doğrulaması başarısız (${schemaRes.errors.length} hata).`);
    for (const err of schemaRes.errors.slice(0, 10)) console.error(`  - ${err.path}: ${err.message}`);
    process.exit(1);
  }

  // 2. Kritik hata kontrolü — kritik hata varsa build bloklanır!
  if (audit.critical_errors.length > 0) {
    console.error(`[promote_verified] BLOKLANDI: ${audit.critical_errors.length} kritik hata mevcut.`);
    for (const err of audit.critical_errors.slice(0, 10)) console.error(`  - ${JSON.stringify(err)}`);
    process.exit(1);
  }

  // 3. market_config içinde herhangi bir CONFLICT, NEEDS_VERIFY veya TTL ihlali varsa build HER MODDA bloklanır!
  if (hasRecursiveConflictOrUnverifiedValue(dataset.market_config)) {
    console.error('[promote_verified] BLOKLANDI: market_config içinde çözülmemiş CONFLICT veya doğrulanmamış değer mevcut.');
    process.exit(1);
  }
  const marketHasNonSourced = Object.values(dataset.market_config).some(sec => {
    const st = sec?.provenance?.status;
    return st === 'CONFLICT' || st === 'NEEDS_VERIFY';
  });
  if (marketHasNonSourced) {
    console.error('[promote_verified] BLOKLANDI: market_config tarifelerinden biri doğrulanmamış veya çelişkili.');
    process.exit(1);
  }
  const marketTtlIssues = (audit.ttl_issues || []).filter(t => t.entityType === 'market_config');
  if (marketTtlIssues.length > 0) {
    console.error(`[promote_verified] BLOKLANDI: market_config tarifelerinde ${marketTtlIssues.length} adet TTL / tarih ihlali mevcut.`);
    process.exit(1);
  }

  // 4. Strict modda çözülmemiş CONFLICT veya süresi dolmuş/geçersiz TTL varsa build bloklanır!
  if (strict && audit.conflicts.length > 0) {
    console.error(`[promote_verified] BLOKLANDI (--strict): ${audit.conflicts.length} adet çözülmemiş CONFLICT mevcut.`);
    process.exit(1);
  }
  if (strict && audit.ttl_issues.length > 0) {
    console.error(`[promote_verified] BLOKLANDI (--strict): ${audit.ttl_issues.length} adet TTL / tarih sorunu mevcut.`);
    process.exit(1);
  }

  // 5. Özyinelemeli karantina filtresi: CONFLICT, NEEDS_VERIFY, dolu-ama-doğrulanmamış alan veya TTL ihlalli kayıtlar ASLA data/verified/'a geçmez!
  const conflictIds = new Set();
  for (const c of audit.conflicts) {
    if (c.entityId) conflictIds.add(c.entityId);
    if (c.altId) conflictIds.add(c.altId);
  }
  const ttlBadIds = new Set((audit.ttl_issues || []).map(t => t.entityId).filter(Boolean));
  const isClean = (rec, altKey) => {
    const st = rec?.provenance?.status;
    if (st === 'CONFLICT' || st === 'NEEDS_VERIFY') return false;
    const ids = [rec.generation_id, rec.powertrain_id, rec.trim_id, rec.entry_id, altKey].filter(Boolean);
    if (ids.some(id => conflictIds.has(id) || ttlBadIds.has(id))) return false;
    if (hasRecursiveConflictOrUnverifiedValue(rec)) return false;
    return true;
  };

  const verifiedGenerations = dataset.generations.filter(g => isClean(g, `${g.brand}|${g.model}|${g.display_name}`));
  const verifiedPowertrains = dataset.powertrains.filter(p => isClean(p));
  const verifiedTrims = dataset.trims.filter(t => isClean(t));
  const verifiedIssues = dataset.issues.filter(i => isClean(i));

  const quarantined = {
    generations: dataset.generations.length - verifiedGenerations.length,
    powertrains: dataset.powertrains.length - verifiedPowertrains.length,
    trims: dataset.trims.length - verifiedTrims.length,
    issues: dataset.issues.length - verifiedIssues.length,
  };

  // Üretilen verified setini de son kez şemadan geçir!
  const verifiedDataset = {
    schema_version: dataset.schema_version,
    generated_at: new Date().toISOString(),
    ttl_policy_days: dataset.ttl_policy_days,
    market_config: dataset.market_config,
    generations: verifiedGenerations,
    powertrains: verifiedPowertrains,
    trims: verifiedTrims,
    issues: verifiedIssues,
  };
  const postSchema = validateAgainstSchema(verifiedDataset, schema, 20);
  if (!postSchema.valid) {
    console.error('[promote_verified] BLOKLANDI: Üretim seti son şema doğrulamasından geçemedi.');
    for (const err of postSchema.errors.slice(0, 10)) console.error(`  - ${err.path}: ${err.message}`);
    process.exit(1);
  }

  fs.mkdirSync(VERIFIED_DIR, { recursive: true });
  fs.writeFileSync(path.join(VERIFIED_DIR, 'generations.json'), JSON.stringify(verifiedGenerations), 'utf8');
  fs.writeFileSync(path.join(VERIFIED_DIR, 'powertrains.json'), JSON.stringify(verifiedPowertrains), 'utf8');
  fs.writeFileSync(path.join(VERIFIED_DIR, 'trims.json'), JSON.stringify(verifiedTrims), 'utf8');
  fs.writeFileSync(path.join(VERIFIED_DIR, 'issues.json'), JSON.stringify(verifiedIssues), 'utf8');
  fs.writeFileSync(path.join(VERIFIED_DIR, 'market_config.json'), JSON.stringify(dataset.market_config, null, 2), 'utf8');

  // Arayüzdeki "Güven Mührü" için YALNIZCA terfi etmiş (verified) kayıtları içeren hafif provenance indeksi
  const genProvMap = {};
  for (const g of verifiedGenerations) {
    const k = `${g.brand}|${g.model}|${g.display_name}`;
    const srcTypes = [...new Set([
      ...(g.provenance.sources || []).map(s => s.source_type),
      ...(g.dimensions_mm.length.provenance.sources || []).map(s => s.source_type),
      ...(g.trunk_liters.provenance.sources || []).map(s => s.source_type),
      ...(g.euro_ncap?.provenance?.sources || []).map(s => s.source_type),
    ])];
    genProvMap[k] = {
      st: g.provenance.status,
      u: g.dimensions_mm.length.provenance.status,
      b: g.trunk_liters.provenance.status,
      d: g.fuel_tank_liters.provenance.status,
      nc: g.euro_ncap ? g.euro_ncap.test_year : 0,
      et: g.entry_type,
      va: g.provenance.verified_at,
      sr: srcTypes,
    };
  }

  const verifiedDate = dataset.market_config.fuel_prices_tl.provenance.verified_at || dataset.generated_at.slice(0, 10);
  const provenanceIndex = {
    verified_at: verifiedDate,
    promoted_at: verifiedDataset.generated_at,
    schema_version: dataset.schema_version,
    ttl_policy_days: dataset.ttl_policy_days,
    market: {
      tsb: {
        period: dataset.market_config.tsb_snapshot.period_label,
        status: dataset.market_config.tsb_snapshot.provenance.status,
        ttl: dataset.ttl_policy_days.TSB,
        verified_at: dataset.market_config.tsb_snapshot.provenance.verified_at,
      },
      mtv: {
        ydo: dataset.market_config.mtv_2027_estimate.ydo_percent,
        status: dataset.market_config.mtv_2027_estimate.provenance.status,
        ttl: dataset.ttl_policy_days.GIB,
        verified_at: dataset.market_config.mtv_2027_estimate.provenance.verified_at,
      },
      fuel: {
        city: dataset.market_config.fuel_prices_tl.city,
        status: dataset.market_config.fuel_prices_tl.provenance.status,
        ttl: dataset.ttl_policy_days.EPDK,
        verified_at: dataset.market_config.fuel_prices_tl.provenance.verified_at,
      },
      tnb: {
        rate_per_thousand: dataset.market_config.tnb_transfer_fee.proportional_rate_per_thousand,
        min_fee_tl: dataset.market_config.tnb_transfer_fee.min_fee_tl,
        law_ref: dataset.market_config.tnb_transfer_fee.law_ref,
        status: dataset.market_config.tnb_transfer_fee.provenance.status,
        ttl: dataset.ttl_policy_days.TNB,
        verified_at: dataset.market_config.tnb_transfer_fee.provenance.verified_at,
      },
    },
    stats: audit.provenance_summary,
    quarantined,
    generations: genProvMap,
  };
  fs.writeFileSync(path.join(VERIFIED_DIR, 'provenance_index.json'), JSON.stringify(provenanceIndex), 'utf8');

  const manifest = {
    stage: 'VERIFIED',
    promoted_at: verifiedDataset.generated_at,
    staging_dataset_sha256: currentSha,
    schema_version: dataset.schema_version,
    strict_mode: strict,
    promoted_counts: {
      generations: verifiedGenerations.length,
      powertrains: verifiedPowertrains.length,
      trims: verifiedTrims.length,
      issues: verifiedIssues.length,
    },
    quarantined_counts: quarantined,
    audit_verified_pct: audit.provenance_summary.verified_pct,
    audit_sourced_pct: audit.provenance_summary.sourced_pct,
  };
  fs.writeFileSync(path.join(VERIFIED_DIR, 'build_manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  return manifest;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const strict = process.argv.includes('--strict');
  const m = runPromote({ strict });
  console.log(`[promote_verified] BAŞARILI -> data/verified/ | promoted=${JSON.stringify(m.promoted_counts)} | quarantined=${JSON.stringify(m.quarantined_counts)}`);
}
