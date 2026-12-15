// What a Call of Cthulhu (7th edition) character's characteristics give: hit points, magic
// points, Sanity, movement rate, build, damage bonus, and the starting values of Dodge and the
// own language. Plain numbers in, plain values out (dice as "+1d4"), so that it runs anywhere.

// Movement rate: 7 if both STR and DEX are below SIZ, 9 if both are above it, otherwise 8;
// one less for each decade of age from 40 (at most 5 less)
export function movementRate({ str, dex, siz, age = 0 }) {
  const base = str < siz && dex < siz ? 7 : str > siz && dex > siz ? 9 : 8;
  const agePenalty = age >= 40 ? Math.min(5, Math.floor((age - 30) / 10)) : 0;
  return Math.max(0, base - agePenalty);
}

// Build and damage bonus from STR + SIZ: up to 64 gives -2, up to 84 -1, up to 124 nothing,
// up to 164 +1d4, up to 204 +1d6, up to 284 +2d6, and one more d6 (and build) for every 80 more
export function buildAndDamageBonus(strPlusSiz) {
  if (strPlusSiz <= 64) return { build: -2, damageBonus: '-2' };
  if (strPlusSiz <= 84) return { build: -1, damageBonus: '-1' };
  if (strPlusSiz <= 124) return { build: 0, damageBonus: '0' };
  if (strPlusSiz <= 164) return { build: 1, damageBonus: '+1d4' };
  if (strPlusSiz <= 204) return { build: 2, damageBonus: '+1d6' };
  const steps = Math.floor((strPlusSiz - 205) / 80);
  return { build: 3 + steps, damageBonus: `+${2 + steps}d6` };
}

// Every derived value at once. mythos: the Cthulhu Mythos skill (it lowers the most Sanity)
export function derivedValues({ str = 0, con = 0, siz = 0, dex = 0, pow = 0, edu = 0, age = 0, mythos = 0 }) {
  return {
    hitPoints: Math.floor((con + siz) / 10),
    magicPoints: Math.floor(pow / 5),
    startingSanity: pow,
    maxSanity: Math.max(0, 99 - mythos),
    movementRate: movementRate({ str, dex, siz, age }),
    ...buildAndDamageBonus(str + siz),
    dodge: Math.floor(dex / 2),
    languageOwn: edu
  };
}

// A damage bonus as written on a sheet ("+1к4", "+1D4", "0", "Немає"…) in one form, to tell
// whether two are the same: "+1d4", "-1", "0"
export function normalizeDamageBonus(text) {
  const compact = String(text ?? '').toLowerCase().replace(/\s+/g, '').replace(/[кд]/g, 'd');
  if (!/\d/.test(compact)) return '0';
  if (/^[+-]?0$/.test(compact)) return '0';
  return /^[+-]/.test(compact) ? compact : `+${compact}`;
}

// A weapon's damage with the character's damage bonus in place of "DB" (or the Ukrainian
// "БП"): "1d3 + DB" with "+1d4" gives "1d3+1d4", with "-1" "1d3-1", with none "1d3"
export function expandDamageBonus(damage, damageBonus) {
  const bonus = normalizeDamageBonus(damageBonus);
  return String(damage ?? '').replace(/\s*[+]?\s*(?:БП|DB)(?![\p{L}\d])/giu, bonus === '0' ? '' : bonus).trim();
}
