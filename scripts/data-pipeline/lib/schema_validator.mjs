// Sıfır bağımlılıklı, sertleştirilmiş JSON Schema Draft 2020-12 + semantik tutarlılık doğrulayıcısı

export function isValidIsoCalendarDate(str) {
  if (typeof str !== 'string') return false;
  const m = str.match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/);
  if (!m) return false;
  const y = +m[1], mo = +m[2], d = +m[3];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return false;
  if (m[4] !== undefined) {
    const hh = +m[4], mm = +m[5], ss = +m[6];
    if (hh > 23 || mm > 59 || ss > 59) return false;
  }
  return true;
}

export function countDistinctSources(sources) {
  if (!Array.isArray(sources)) return 0;
  const keys = new Set();
  for (const s of sources) {
    if (!s || typeof s !== 'object') continue;
    const refNorm = String(s.ref || '').trim().toLowerCase();
    const nameNorm = String(s.source_name || '').trim().toLowerCase();
    // Aynı ref veya aynı kaynak adı iki kez yazılırsa tek kaynak sayılır
    keys.add(`${nameNorm}||${refNorm}`);
  }
  return keys.size;
}

export function validateAgainstSchema(data, rootSchema, maxErrors = 200) {
  const errors = [];

  function pushErr(pathStr, message) {
    if (errors.length < maxErrors) errors.push({ path: pathStr, message });
  }

  function resolveRef(ref) {
    if (!ref.startsWith('#/')) throw new Error(`Desteklenmeyen $ref: ${ref}`);
    const parts = ref.slice(2).split('/');
    let cur = rootSchema;
    for (const p of parts) {
      cur = cur && Object.hasOwn(cur, p) ? cur[p] : undefined;
      if (!cur) throw new Error(`$ref bulunamadı: ${ref}`);
    }
    return cur;
  }

  function typeOf(val) {
    if (val === null) return 'null';
    if (Array.isArray(val)) return 'array';
    if (typeof val === 'number') {
      if (!Number.isFinite(val)) return 'non-finite';
      return Number.isInteger(val) ? 'integer' : 'number';
    }
    return typeof val;
  }

  function matchesType(val, expected) {
    const t = typeOf(val);
    if (t === 'non-finite') return false;
    if (Array.isArray(expected)) return expected.some(e => matchesType(val, e));
    if (expected === 'number') return t === 'number' || t === 'integer';
    return t === expected;
  }

  function checkProvenanceSemantics(val, pathStr) {
    const st = val.status;
    const sources = Array.isArray(val.sources) ? val.sources : [];
    const distinctCount = countDistinctSources(sources);
    if (st === 'VERIFIED') {
      if (distinctCount < 2) {
        pushErr(`${pathStr}.sources`, `VERIFIED durumu en az 2 bağımsız kaynak gerektirir (mevcut: ${distinctCount}).`);
      }
      if (!val.verified_at) {
        pushErr(`${pathStr}.verified_at`, 'VERIFIED durumunda verified_at null olamaz.');
      }
    } else if (st === 'SINGLE_SOURCE') {
      if (distinctCount < 1) {
        pushErr(`${pathStr}.sources`, 'SINGLE_SOURCE durumu en az 1 kaynak gerektirir.');
      }
      if (!val.verified_at) {
        pushErr(`${pathStr}.verified_at`, 'SINGLE_SOURCE durumunda verified_at null olamaz.');
      }
    } else if (st === 'NEEDS_VERIFY') {
      if (val.verified_at !== null) {
        pushErr(`${pathStr}.verified_at`, 'NEEDS_VERIFY durumunda verified_at null olmalıdır.');
      }
    }
    if (typeof val.verified_at === 'string' && !isValidIsoCalendarDate(val.verified_at)) {
      pushErr(`${pathStr}.verified_at`, `Geçersiz takvim tarihi: "${val.verified_at}"`);
    }
  }

  function checkRangePair(a, b, pathStr, label) {
    if (typeof a === 'number' && typeof b === 'number' && a > b) {
      pushErr(pathStr, `Ters aralık (${label}): alt sınır (${a}) üst sınırdan (${b}) büyük olamaz.`);
    }
  }

  function check(val, schema, pathStr, refName = '') {
    if (errors.length >= maxErrors) return;
    if (!schema || typeof schema !== 'object') return;
    if (schema.$ref) {
      check(val, resolveRef(schema.$ref), pathStr, schema.$ref);
      return;
    }

    if (schema.type !== undefined && !matchesType(val, schema.type)) {
      pushErr(pathStr, `Tip uyumsuzluğu: beklenen ${JSON.stringify(schema.type)}, gelen ${typeOf(val)}`);
      return;
    }

    if (schema.const !== undefined && val !== schema.const) {
      pushErr(pathStr, `Sabit değer uyumsuz: beklenen ${JSON.stringify(schema.const)}, gelen ${JSON.stringify(val)}`);
      return;
    }

    if (schema.enum !== undefined && !schema.enum.includes(val)) {
      pushErr(pathStr, `Enum dışı değer: ${JSON.stringify(val)}`);
      return;
    }

    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (schema.minLength !== undefined && trimmed.length < schema.minLength) {
        pushErr(pathStr, `minLength (${schema.minLength}) ihlali (boşluk hariç): "${val}"`);
      }
      if (schema.pattern !== undefined) {
        const re = new RegExp(schema.pattern);
        if (!re.test(val)) {
          pushErr(pathStr, `Pattern (${schema.pattern}) ihlali: "${val}"`);
        }
      }
      if (refName === '#/$defs/isoDate' && !isValidIsoCalendarDate(val)) {
        pushErr(pathStr, `Geçersiz ISO takvim tarihi: "${val}"`);
      }
    }

    if (typeof val === 'number') {
      if (!Number.isFinite(val)) {
        pushErr(pathStr, `Geçersiz sayısal değer: ${val}`);
        return;
      }
      if (schema.minimum !== undefined && val < schema.minimum) {
        pushErr(pathStr, `minimum (${schema.minimum}) ihlali: ${val}`);
      }
      if (schema.maximum !== undefined && val > schema.maximum) {
        pushErr(pathStr, `maximum (${schema.maximum}) ihlali: ${val}`);
      }
    }

    if (Array.isArray(val)) {
      if (schema.minItems !== undefined && val.length < schema.minItems) {
        pushErr(pathStr, `minItems (${schema.minItems}) ihlali: uzunluk ${val.length}`);
      }
      if (schema.maxItems !== undefined && val.length > schema.maxItems) {
        pushErr(pathStr, `maxItems (${schema.maxItems}) ihlali: uzunluk ${val.length}`);
      }
      if (schema.items) {
        for (let i = 0; i < val.length; i++) {
          check(val[i], schema.items, `${pathStr}[${i}]`);
          if (errors.length >= maxErrors) return;
        }
      }
    }

    if (val && typeof val === 'object' && !Array.isArray(val)) {
      if (Array.isArray(schema.required)) {
        for (const key of schema.required) {
          if (!Object.hasOwn(val, key)) {
            pushErr(`${pathStr}.${key}`, `Zorunlu alan eksik: ${key}`);
          }
        }
      }
      const props = schema.properties || {};
      for (const [k, v] of Object.entries(val)) {
        if (Object.hasOwn(props, k)) {
          check(v, props[k], `${pathStr}.${k}`);
        } else if (schema.additionalProperties === false) {
          pushErr(`${pathStr}.${k}`, `Şemada tanımlı olmayan alan: ${k}`);
        } else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
          check(v, schema.additionalProperties, `${pathStr}.${k}`);
        }
        if (errors.length >= maxErrors) return;
      }

      if (refName === '#/$defs/provenance') {
        checkProvenanceSemantics(val, pathStr);
      }
      if (refName === '#/$defs/generation') {
        if (Array.isArray(val.tr_sale_years)) checkRangePair(val.tr_sale_years[0], val.tr_sale_years[1], `${pathStr}.tr_sale_years`, 'tr_sale_years');
        if (val.trunk_liters) {
          checkRangePair(val.trunk_liters.standard, val.trunk_liters.standard_max, `${pathStr}.trunk_liters`, 'standard..standard_max');
          for (let i = 0; i < (val.trunk_liters.powertrain_overrides || []).length; i++) {
            const ov = val.trunk_liters.powertrain_overrides[i];
            if (Array.isArray(ov?.years)) checkRangePair(ov.years[0], ov.years[1], `${pathStr}.trunk_liters.powertrain_overrides[${i}].years`, 'years');
          }
        }
        if (val.fuel_tank_liters) checkRangePair(val.fuel_tank_liters.min, val.fuel_tank_liters.max, `${pathStr}.fuel_tank_liters`, 'min..max');
        for (let i = 0; i < (val.photo_map || []).length; i++) {
          const pm = val.photo_map[i];
          if (Array.isArray(pm?.years)) checkRangePair(pm.years[0], pm.years[1], `${pathStr}.photo_map[${i}].years`, 'years');
        }
      }
      if (refName === '#/$defs/powertrain') {
        if (Array.isArray(val.years)) checkRangePair(val.years[0], val.years[1], `${pathStr}.years`, 'years');
        if (val.curb_weight_kg) checkRangePair(val.curb_weight_kg.min, val.curb_weight_kg.max, `${pathStr}.curb_weight_kg`, 'min..max');
        if (val.zero_to_hundred_s) checkRangePair(val.zero_to_hundred_s.min, val.zero_to_hundred_s.max, `${pathStr}.zero_to_hundred_s`, 'min..max');
      }
      if (refName === '#/$defs/issueItem') {
        if (Array.isArray(val.km_range)) checkRangePair(val.km_range[0], val.km_range[1], `${pathStr}.km_range`, 'km_range');
        if (Array.isArray(val.age_range)) checkRangePair(val.age_range[0], val.age_range[1], `${pathStr}.age_range`, 'age_range');
        if (Array.isArray(val.cost_special_tl)) checkRangePair(val.cost_special_tl[0], val.cost_special_tl[1], `${pathStr}.cost_special_tl`, 'cost_special_tl');
        if (Array.isArray(val.cost_dealer_tl)) checkRangePair(val.cost_dealer_tl[0], val.cost_dealer_tl[1], `${pathStr}.cost_dealer_tl`, 'cost_dealer_tl');
      }
      if (refName === '#/$defs/issueCatalogEntry') {
        if (Array.isArray(val.years)) checkRangePair(val.years[0], val.years[1], `${pathStr}.years`, 'years');
        const seenItemIds = new Set();
        for (const tierName of ['severe_chronic', 'known_weakness', 'mandatory_maintenance']) {
          const list = Array.isArray(val[tierName]) ? val[tierName] : [];
          for (let i = 0; i < list.length; i++) {
            const it = list[i];
            if (it?.tier && it.tier !== tierName) {
              pushErr(`${pathStr}.${tierName}[${i}].tier`, `Tier uyumsuzluğu: "${tierName}" dizisinde "${it.tier}" yer alamaz.`);
            }
            if (it?.id) {
              if (seenItemIds.has(it.id)) {
                pushErr(`${pathStr}.${tierName}[${i}].id`, `Yinelenen issueItem id: "${it.id}"`);
              }
              seenItemIds.add(it.id);
            }
          }
        }
      }
    }
  }

  check(data, rootSchema, '$');

  // Üst düzey koleksiyonlarda tekil ID kontrolü
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const idChecks = [
      ['generations', 'generation_id'],
      ['powertrains', 'powertrain_id'],
      ['trims', 'trim_id'],
      ['issues', 'entry_id'],
    ];
    for (const [col, idField] of idChecks) {
      const arr = Array.isArray(data[col]) ? data[col] : [];
      const seen = new Set();
      for (let i = 0; i < arr.length; i++) {
        const id = arr[i]?.[idField];
        if (typeof id === 'string') {
          if (seen.has(id)) {
            pushErr(`$.${col}[${i}].${idField}`, `Yinelenen ${idField}: "${id}"`);
          }
          seen.add(id);
        }
      }
    }
  }

  return { valid: errors.length === 0, errors };
}
