import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const AUDIT_DIR = path.join(REPO_ROOT, 'audit');
const AUDIT_JSON = path.join(AUDIT_DIR, 'audit_result.json');
const STAGING_MARKET = path.join(REPO_ROOT, 'data', 'staging', 'market_config.json');

export function runReport() {
  if (!fs.existsSync(AUDIT_JSON)) {
    throw new Error('audit/audit_result.json bulunamadı. Önce audit_existing_and_staging.mjs çalıştırın.');
  }
  const r = JSON.parse(fs.readFileSync(AUDIT_JSON, 'utf8'));
  const market = fs.existsSync(STAGING_MARKET) ? JSON.parse(fs.readFileSync(STAGING_MARKET, 'utf8')) : null;

  // 1. audit/verify_queue.json — TÜM CONFLICT ve NEEDS_VERIFY alanları (sıfır gizleme)
  const queue = [];
  for (const c of r.conflicts) {
    queue.push({
      priority: 'P1_CONFLICT',
      status: 'CONFLICT',
      entity_type: c.entityType,
      entity_id: c.entityId,
      field: c.field,
      reason: c.note,
      values: c.values || null,
      sources: c.sources || [],
      action: 'Resmî Türkiye üretici PDF teknik föyü veya katalogla kontrol edilip tek doğrulanmış değer seçilmeli.',
    });
  }
  for (const nv of r.needs_verify) {
    const prio = nv.field === 'missing_kasa_2026'
      ? 'P2_MISSING_MODEL'
      : nv.has_unverified_value
        ? 'P1_UNVERIFIED_VALUE'
        : nv.field === 'record'
          ? 'P2_UNVERIFIED_RECORD'
          : 'P3_NEEDS_VERIFY';
    queue.push({
      priority: prio,
      status: 'NEEDS_VERIFY',
      entity_type: nv.entityType,
      entity_id: nv.entityId,
      field: nv.field,
      reason: nv.note,
      values: null,
      sources: [],
      action: 'Üretici PDF broşürü / resmî teknik veriden teyit edilip staging üzerinden eklenmeli.',
    });
  }

  const byField = queue.reduce((acc, x) => { acc[x.field] = (acc[x.field] || 0) + 1; return acc; }, {});
  const byEntityType = queue.reduce((acc, x) => { acc[x.entity_type] = (acc[x.entity_type] || 0) + 1; return acc; }, {});
  const byPriority = queue.reduce((acc, x) => { acc[x.priority] = (acc[x.priority] || 0) + 1; return acc; }, {});

  const queueDoc = {
    generated_at: new Date().toISOString(),
    staging_dataset_sha256: r.staging_dataset_sha256,
    summary: {
      total_items: queue.length,
      conflicts: r.conflicts.length,
      needs_verify: r.needs_verify.length,
      by_priority: byPriority,
      by_entity_type: byEntityType,
      by_field: byField,
    },
    items: queue,
  };
  fs.writeFileSync(path.join(AUDIT_DIR, 'verify_queue.json'), JSON.stringify(queueDoc, null, 2), 'utf8');

  // 2. audit/report.md
  const physByType = r.physical_issues.reduce((acc, x) => { acc[x.type] = (acc[x.type] || 0) + 1; return acc; }, {});
  const priceByType = r.price_anomalies.reduce((acc, x) => { acc[x.type] = (acc[x.type] || 0) + 1; return acc; }, {});

  const totalTracked = r.counts.total_tracked_fields || 1;
  const pct = n => ((n / totalTracked) * 100).toFixed(1);

  const hygieneSampleLines = [];
  const sampleLabels = [
    ['slash_in_motor_display', 'Motor `/`'],
    ['slash_in_trans_display', 'Şanzıman `/`'],
    ['wrong_brand_stronic_or_dsg', 'Vites marka uyumsuz'],
    ['invalid_gear_count_display', 'Hatalı vites sayısı'],
    ['uncertain_trans_label', 'Belirsiz vites'],
    ['bare_mild_hybrid_label', 'Çıplak hafif hibrit'],
    ['raw_family_id_leak', 'Ham family_id'],
    ['dup_card_pros_cons', 'Mükerrer artı/eksi'],
  ];
  for (const [key, label] of sampleLabels) {
    const arr = r.hygiene.samples[key] || [];
    for (const s of arr.slice(0, 5)) hygieneSampleLines.push(`- ${label}: ${s}`);
  }

  const marketLines = market
    ? [
        `- **EPDK** (TTL 7g): ${market.fuel_prices_tl.city} — Benzin ${market.fuel_prices_tl.B} TL, Motorin ${market.fuel_prices_tl.D} TL, LPG ${market.fuel_prices_tl.L} TL (\`${market.fuel_prices_tl.provenance.status}\`, tarih: ${market.fuel_prices_tl.provenance.verified_at})`,
        `- **TSB** (TTL 35g): ${market.tsb_snapshot.period_label} — ${market.tsb_snapshot.package_count} paket, ${market.tsb_snapshot.brand_count} marka (\`${market.tsb_snapshot.provenance.status}\`, tarih: ${market.tsb_snapshot.provenance.verified_at})`,
        `- **GİB** (TTL 365g): ${market.mtv_2027_estimate.base_tariff_year} baz tarife × %${market.mtv_2027_estimate.ydo_percent} YDO, EV %${Math.round(market.mtv_2027_estimate.ev_discount_ratio * 100)} (\`${market.mtv_2027_estimate.provenance.status}\`, tarih: ${market.mtv_2027_estimate.provenance.verified_at})`,
        `- **TNB** (TTL 365g): ${market.tnb_transfer_fee.law_ref} — binde ${market.tnb_transfer_fee.proportional_rate_per_thousand} nispi harç, asgari ${market.tnb_transfer_fee.min_fee_tl} TL (\`${market.tnb_transfer_fee.provenance.status}\`, tarih: ${market.tnb_transfer_fee.provenance.verified_at})`,
      ]
    : [];

  const md = [
    `# Veri Denetim ve Doğrulama Raporu`,
    ``,
    `- **Denetim zamanı:** ${r.audited_at}`,
    `- **Staging SHA-256:** \`${r.staging_dataset_sha256.slice(0, 16)}...\``,
    `- **Şema doğrulaması (\`schema/vehicle.schema.json\`):** ${r.schema_validation.valid ? 'GEÇTİ (0 hata)' : `BAŞARISIZ (${r.schema_validation.error_count} hata)`}`,
    `- **Kritik bloklayıcı hata:** ${r.critical_errors.length}`,
    ``,
    `## 1. Kapsam ve Tam Alan Bazlı Doğrulanma Oranı`,
    ``,
    `| Kategori | Kayıt Sayısı |`,
    `|---|---:|`,
    `| Kasa / Nesil (\`generations\`) | ${r.counts.generations} |`,
    `| Motor & Şanzıman Profili (\`powertrains\`) | ${r.counts.powertrains} |`,
    `| Paket & Model Yılı Serisi (\`trims\`) | ${r.counts.trims} |`,
    `| Sorun, Bakım & Geri Çağırma (\`issues\`) | ${r.counts.issues} |`,
    `| Denetlenen TSB Paketi (\`v.json\`) | ${r.counts.tsb_packages_audited} (${r.counts.tsb_year_instances_audited} yıl örneği) |`,
    `| Denetlenen Sıfır Bayi Paketi (\`M\` + \`N_\`) | ${r.counts.bayi_packages_audited} |`,
    `| Özyinelemeli Denetlenen Toplam Provenance Alanı | **${r.counts.total_tracked_fields}** (%100 kapsam) |`,
    ``,
    `### Alan Bazlı Kaynak Durumu (Provenance — Sıfır Kör Nokta)`,
    ``,
    `| Durum | Adet | Oran |`,
    `|---|---:|---:|`,
    `| \`VERIFIED\` (≥2 Bağımsız Dış / Resmî Kaynak) | ${r.provenance_summary.VERIFIED} | %${r.provenance_summary.verified_pct} |`,
    `| \`SINGLE_SOURCE\` (Tek Kaynak — Dürüst İşaretli) | ${r.provenance_summary.SINGLE_SOURCE} | %${pct(r.provenance_summary.SINGLE_SOURCE)} |`,
    `| \`CONFLICT\` (Çelişki ≥ %5 — Karantinada) | ${r.conflicts.length} | %${pct(r.conflicts.length)} |`,
    `| \`NEEDS_VERIFY\` (Kaynak Bekliyor — Uydurulmadı) | ${r.provenance_summary.NEEDS_VERIFY} | %${pct(r.provenance_summary.NEEDS_VERIFY)} |`,
    ``,
    `> Toplam kaynaklı alan oranı (\`VERIFIED + SINGLE_SOURCE\`): **%${r.provenance_summary.sourced_pct}** (hiçbir tek kaynaklı veri yapay olarak \`VERIFIED\` sayılmamıştır).`,
    ``,
    `## 2. Çelişkiler (\`CONFLICT\`) — ${r.conflicts.length} kayıt`,
    ``,
    r.conflicts.length
      ? r.conflicts.map(c => `- **${c.entityId}** (\`${c.field}\`): ${c.note}`).join('\n')
      : `- Kaynaklar arasında %5 ve üzeri çelişki bulunmadı.`,
    ``,
    `## 3. Fiziksel ve Matematiksel Tutarlılık — ${r.physical_issues.length} bulgu`,
    ``,
    ...Object.entries(physByType).map(([k, v]) => `- \`${k}\`: **${v}** kayıt`),
    ``,
    ...(r.physical_issues.filter(x => x.type === 'hp_ton_vs_accel_mismatch').slice(0, 10).map(x => `  - ${x.label}: ${x.detail}`)),
    ``,
    `## 4. İfade Hijyeni (Copy Hygiene — Canlı Çıktılar)`,
    ``,
    `| Kural | Etkilenen Paket-Yıl |`,
    `|---|---:|`,
    `| Motor adında temizlenmemiş \`/\` birleşimi | ${r.hygiene.counters.slash_in_motor_display} |`,
    `| Şanzıman adında temizlenmemiş \`/\` birleşimi | ${r.hygiene.counters.slash_in_trans_display} |`,
    `| Yanlış markada \`S tronic\` veya Audi'de \`DSG\` | ${r.hygiene.counters.wrong_brand_stronic_or_dsg} |`,
    `| Hatalı vites sayısı (\`<4\` veya \`>10 ileri\`) | ${r.hygiene.counters.invalid_gear_count_display} |`,
    `| Belirsiz vites ifadesi ("büyük olasılıkla" / "Kesin değil") | ${r.hygiene.counters.uncertain_trans_label} |`,
    `| Ana yakıtı eksik çıplak "Mild hybrid / Hafif hibrit" | ${r.hygiene.counters.bare_mild_hybrid_label} |`,
    `| Ham \`family_id\` sızıntısı | ${r.hygiene.counters.raw_family_id_leak} |`,
    `| Birleşik kart artı/eksi tekrarı | ${r.hygiene.counters.dup_card_pros_cons} |`,
    ``,
    ...(hygieneSampleLines.length ? [`### İfade Hijyeni Örnekleri`, ...hygieneSampleLines, ``] : []),
    `## 5. Tarihsel Fiyat & Vergi Anomalileri — ${r.price_anomalies.length} bulgu`,
    ``,
    ...(Object.keys(priceByType).length
      ? [
          ...Object.entries(priceByType).map(([k, v]) => `- \`${k}\`: **${v}** kayıt`),
          ...r.price_anomalies.slice(0, 10).map(p => `  - ${p.b || ''} ${p.mo || ''} ${p.ad || p.entityId}: ${p.yPrev ? `${p.yPrev} (${p.prevTL?.toLocaleString('tr-TR')} TL) → ${p.yCurr} (${p.currTL?.toLocaleString('tr-TR')} TL)` : `${p.prev} → ${p.curr}`}`),
        ]
      : [`- Açıklanamayan fiyat/vergi anomalisi bulunmadı.`]),
    ``,
    `## 6. Veri Tazeliği (TTL) ve Resmî Tarife Durumu — ${r.ttl_issues.length} sorun`,
    ``,
    ...marketLines,
    ``,
    r.ttl_issues.length
      ? r.ttl_issues.slice(0, 15).map(t => `- \`${t.type}\` · \`${t.entityType}/${t.entityId}\` (${t.field}): ${t.age_days ?? '?'}g (TTL ${t.ttl_days ?? '?'}g)`).join('\n')
      : `- Tüm EPDK (7g), TSB (35g), GİB (365g), TNB (365g) ve diğer kaynak kayıtları tazelik (TTL) sınırları içinde.`,
    ``,
    `## 7. Doğrulama Kuyruğu Özeti (\`audit/verify_queue.json\`)`,
    ``,
    `- Toplam bekleyen alan/kayıt: **${queueDoc.summary.total_items}** (\`CONFLICT\`: **${queueDoc.summary.conflicts}**, \`NEEDS_VERIFY\`: **${queueDoc.summary.needs_verify}**)`,
    ...Object.entries(queueDoc.summary.by_field).sort((a, b) => b[1] - a[1]).map(([k, v]) => `  - \`${k}\`: ${v}`),
    ``,
  ].join('\n');

  fs.writeFileSync(path.join(AUDIT_DIR, 'report.md'), md, 'utf8');
  return { reportPath: path.join(AUDIT_DIR, 'report.md'), queuePath: path.join(AUDIT_DIR, 'verify_queue.json'), summary: queueDoc.summary };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const res = runReport();
  console.log(`[generate_audit_report] Üretildi: audit/report.md ve audit/verify_queue.json | kuyruk=${JSON.stringify(res.summary)}`);
}
