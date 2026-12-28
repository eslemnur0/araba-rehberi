import path from 'path';
import { fileURLToPath } from 'url';
import { runIngest } from './ingest_staging.mjs';
import { runAudit } from './audit_existing_and_staging.mjs';
import { runReport } from './generate_audit_report.mjs';
import { runPromote } from './promote_verified.mjs';

const strict = process.argv.includes('--strict');
console.log('=== 1/4 ingest_staging ===');
const ds = runIngest();
console.log(`Staging üretildi: ${ds.generations.length} kasa, ${ds.powertrains.length} motor-şanzıman, ${ds.trims.length} paket, ${ds.issues.length} arıza/kronik kaydı.`);

console.log('=== 2/4 audit_existing_and_staging ===');
const audit = runAudit();
console.log(`Şema: ${audit.schema_validation.valid ? 'GEÇTİ' : 'HATA'} | Doğrulanan alan: %${audit.provenance_summary.verified_pct} | Kaynaklı alan: %${audit.provenance_summary.sourced_pct} | Çelişki: ${audit.conflicts.length} | Kuyruk: ${audit.needs_verify.length}`);

console.log('=== 3/4 generate_audit_report ===');
const rep = runReport();
console.log(`Rapor ve kuyruk yazıldı: audit/report.md, audit/verify_queue.json (${rep.summary.total_items} öğe)`);

console.log('=== 4/4 promote_verified ===');
const man = runPromote({ strict });
console.log(`Üretim terfi tamamlandı: data/verified/ | terfi=${JSON.stringify(man.promoted_counts)} | karantina=${JSON.stringify(man.quarantined_counts)}`);
