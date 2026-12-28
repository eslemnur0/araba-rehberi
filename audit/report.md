# Veri Denetim ve Doğrulama Raporu

- **Denetim zamanı:** 2026-12-28T13:19:32.620Z
- **Staging SHA-256:** `7286d12def6a712b...`
- **Şema doğrulaması (`schema/vehicle.schema.json`):** GEÇTİ (0 hata)
- **Kritik bloklayıcı hata:** 0

## 1. Kapsam ve Tam Alan Bazlı Doğrulanma Oranı

| Kategori | Kayıt Sayısı |
|---|---:|
| Kasa / Nesil (`generations`) | 383 |
| Motor & Şanzıman Profili (`powertrains`) | 5048 |
| Paket & Model Yılı Serisi (`trims`) | 1635 |
| Sorun, Bakım & Geri Çağırma (`issues`) | 443 |
| Denetlenen TSB Paketi (`v.json`) | 12721 (20757 yıl örneği) |
| Denetlenen Sıfır Bayi Paketi (`M` + `N_`) | 337 |
| Özyinelemeli Denetlenen Toplam Provenance Alanı | **61577** (%100 kapsam) |

### Alan Bazlı Kaynak Durumu (Provenance — Sıfır Kör Nokta)

| Durum | Adet | Oran |
|---|---:|---:|
| `VERIFIED` (≥2 Bağımsız Dış / Resmî Kaynak) | 145 | %0.2 |
| `SINGLE_SOURCE` (Tek Kaynak — Dürüst İşaretli) | 40706 | %66.1 |
| `CONFLICT` (Çelişki ≥ %5 — Karantinada) | 0 | %0.0 |
| `NEEDS_VERIFY` (Kaynak Bekliyor — Uydurulmadı) | 20726 | %33.7 |

> Toplam kaynaklı alan oranı (`VERIFIED + SINGLE_SOURCE`): **%66.3** (hiçbir tek kaynaklı veri yapay olarak `VERIFIED` sayılmamıştır).

## 2. Çelişkiler (`CONFLICT`) — 0 kayıt

- Kaynaklar arasında %5 ve üzeri çelişki bulunmadı.

## 3. Fiziksel ve Matematiksel Tutarlılık — 79 bulgu

- `fuel_tank_out_of_35_85`: **6** kayıt
- `hybrid_trunk_override_missing`: **73** kayıt


## 4. İfade Hijyeni (Copy Hygiene — Canlı Çıktılar)

| Kural | Etkilenen Paket-Yıl |
|---|---:|
| Motor adında temizlenmemiş `/` birleşimi | 0 |
| Şanzıman adında temizlenmemiş `/` birleşimi | 0 |
| Yanlış markada `S tronic` veya Audi'de `DSG` | 0 |
| Hatalı vites sayısı (`<4` veya `>10 ileri`) | 0 |
| Belirsiz vites ifadesi ("büyük olasılıkla" / "Kesin değil") | 0 |
| Ana yakıtı eksik çıplak "Mild hybrid / Hafif hibrit" | 0 |
| Ham `family_id` sızıntısı | 0 |
| Birleşik kart artı/eksi tekrarı | 0 |

## 5. Tarihsel Fiyat & Vergi Anomalileri — 23 bulgu

- `single_year_jump_gt_65pct`: **23** kayıt
  - Audi A6 A6 SEDAN E-HYBRID 270KW QUATTRO: 2025 (8.167.000 TL) → 2026 (13.503.000 TL)
  - Audi Q7 Q7 S LINE 55 TFSI 340 QUATTRO TIPTRONIC PI: 2025 (9.132.000 TL) → 2026 (15.175.000 TL)
  - BMW 7 Serisi 750Ld XDRIVE: 2014 (3.653.000 TL) → 2015 (6.586.000 TL)
  - BMW 7 Serisi 730d XDRIVE: 2014 (3.249.000 TL) → 2015 (5.892.000 TL)
  - BMW 2 Serisi 230e ACTIVE TOURER XDRIVE LUXURY LINE: 2025 (2.990.000 TL) → 2026 (5.187.000 TL)
  - BMW 2 Serisi 230e ACTIVE TOURER XDRIVE M SPORT: 2025 (3.187.000 TL) → 2026 (5.538.000 TL)
  - Ford Tourneo Custom TOURNEOCUSTOM 320S EB UPG 136 DELUXE: 2025 (1.617.000 TL) → 2026 (2.750.000 TL)
  - Ford Tourneo Courier TOURNEO COURIER JOURNEY 1.0 P 125 DELUXE: 2025 (1.458.000 TL) → 2026 (2.746.000 TL)
  - Ford Tourneo Courier TOURNEO COURIER KOMBI BEV 100KW TITANIUM: 2025 (1.799.000 TL) → 2026 (3.048.000 TL)
  - Ford Tourneo Courier TOURNEO COURIER JOURNEY 1.0 P 125AT TITANIUM: 2025 (1.620.000 TL) → 2026 (3.270.000 TL)

## 6. Veri Tazeliği (TTL) ve Resmî Tarife Durumu — 0 sorun

- **EPDK** (TTL 7g): İstanbul Avrupa — Benzin 77.4 TL, Motorin 89.2 TL, LPG 46.5 TL (`VERIFIED`, tarih: 2026-12-28)
- **TSB** (TTL 35g): Aralık 2026 — 12721 paket, 65 marka (`SINGLE_SOURCE`, tarih: 2026-12-28)
- **GİB** (TTL 365g): 2026 baz tarife × %27.83 YDO, EV %25 (`VERIFIED`, tarih: 2026-12-28)
- **TNB** (TTL 365g): 7566 s. Kanun (492 s. Harçlar Kanunu) — binde 2 nispi harç, asgari 1000 TL (`VERIFIED`, tarih: 2026-12-28)

- Tüm EPDK (7g), TSB (35g), GİB (365g), TNB (365g) ve diğer kaynak kayıtları tazelik (TTL) sınırları içinde.

## 7. Doğrulama Kuyruğu Özeti (`audit/verify_queue.json`)

- Toplam bekleyen alan/kayıt: **20726** (`CONFLICT`: **0**, `NEEDS_VERIFY`: **20726**)
  - `top_speed_kmh`: 5048
  - `real_consumption`: 5048
  - `timing`: 3111
  - `curb_weight_kg`: 2901
  - `lpg_compatibility`: 1792
  - `power`: 597
  - `dimensions_mm.width`: 383
  - `dimensions_mm.height`: 383
  - `dimensions_mm.wheelbase`: 383
  - `dimensions_mm.ground_clearance`: 383
  - `rear_suspension`: 383
  - `zero_to_hundred_s`: 312
  - `record`: 1
  - `mandatory_maintenance[0]`: 1
