// The words character sheets are made of, in every language of the interface. Sheets keep
// what they were made with (the template, character-template.json, is Ukrainian, and the keys
// of its skills are the sheet's data), and the page shows the known ones in the interface's
// language: a sheet made in one language reads right in the other. Unknown words (a skill or
// weapon someone added) are shown as written.
import { i18n } from './i18n.js';

// Each entry: { id, ua, en }; ua or en may list other spellings that mean the same
const TERMS = {
  skill: [
    { id: 'accounting', ua: 'Бухгалтерія', en: 'Accounting' },
    { id: 'anthropology', ua: 'Антропологія', en: 'Anthropology' },
    { id: 'appraise', ua: 'Оцінка майна', en: 'Appraise' },
    { id: 'archaeology', ua: 'Археологія', en: 'Archaeology' },
    { id: 'artCraft', ua: 'Мистецтво/Ремесло', en: 'Art/Craft' },
    { id: 'charm', ua: 'Шарм', en: 'Charm' },
    { id: 'climb', ua: 'Лазіння', en: 'Climb' },
    { id: 'creditRating', ua: 'Достаток', en: 'Credit Rating' },
    { id: 'cthulhuMythos', ua: ['Міти Ктулху', 'Міфи Ктулху'], en: 'Cthulhu Mythos' },
    { id: 'disguise', ua: 'Маскування', en: 'Disguise' },
    { id: 'dodge', ua: 'Ухиляння', en: 'Dodge' },
    { id: 'driveAuto', ua: 'Водіння', en: 'Drive Auto' },
    { id: 'electricalRepair', ua: 'Ремонт(електрика)', en: 'Electrical Repair' },
    { id: 'fastTalk', ua: 'Обман', en: 'Fast Talk' },
    { id: 'fighting', ua: 'Бій', en: 'Fighting' },
    { id: 'firearms', ua: 'Стрільба', en: 'Firearms' },
    { id: 'firstAid', ua: 'Перша допомога', en: 'First Aid' },
    { id: 'history', ua: 'Історія', en: 'History' },
    { id: 'intimidate', ua: 'Залякування', en: 'Intimidate' },
    { id: 'jump', ua: 'Стрибок', en: 'Jump' },
    { id: 'languageOwn', ua: 'Мова(рідна)(ОСВ)', en: 'Language (Own) (EDU)' },
    { id: 'languageOther', ua: 'Мова(іноземна)', en: 'Language (Other)' },
    { id: 'law', ua: 'Правознавство', en: 'Law' },
    { id: 'libraryUse', ua: 'Користування бібліотекою', en: 'Library Use' },
    { id: 'listen', ua: 'Слух', en: 'Listen' },
    { id: 'locksmith', ua: 'Слюсарство', en: 'Locksmith' },
    { id: 'mechanicalRepair', ua: 'Ремонт(механіка)', en: 'Mechanical Repair' },
    { id: 'medicine', ua: 'Медицина', en: 'Medicine' },
    { id: 'naturalWorld', ua: 'Природознавство', en: 'Natural World' },
    { id: 'navigate', ua: 'Орієнтування на місцевості', en: 'Navigate' },
    { id: 'occult', ua: 'Окультизм', en: 'Occult' },
    { id: 'persuade', ua: 'Переконливість', en: 'Persuade' },
    { id: 'pilot', ua: 'Пілотування', en: 'Pilot' },
    { id: 'psychology', ua: 'Психологія', en: 'Psychology' },
    { id: 'psychoanalysis', ua: 'Психоаналіз', en: 'Psychoanalysis' },
    { id: 'ride', ua: 'Верхова їзда', en: 'Ride' },
    { id: 'science', ua: 'Наука', en: 'Science' },
    { id: 'sleightOfHand', ua: 'Вправність рук', en: 'Sleight of Hand' },
    { id: 'spotHidden', ua: 'Пошук прихованого', en: 'Spot Hidden' },
    { id: 'stealth', ua: 'Непомітність', en: 'Stealth' },
    { id: 'survival', ua: 'Виживання', en: 'Survival' },
    { id: 'swim', ua: 'Плавання', en: 'Swim' },
    { id: 'throw', ua: 'Кидання', en: 'Throw' },
    { id: 'track', ua: 'Вистежування', en: 'Track' }
  ],
  specialty: [
    { id: 'brawl', ua: 'Рукопашний', en: 'Brawl' },
    { id: 'handgun', ua: 'Пістолет', en: 'Handgun' },
    { id: 'rifleShotgun', ua: 'Гвинтівка/Дробовик', en: 'Rifle/Shotgun' }
  ],
  weapon: [
    { id: 'unarmed', ua: 'Рукопашний', en: 'Unarmed' }
  ],
  weaponSkill: [
    { id: 'fightingBrawl', ua: 'Бій (Рукопашний)', en: 'Fighting (Brawl)' }
  ],
  damage: [
    { id: 'unarmedDamage', ua: '1К3 + БП', en: '1D3 + DB' }
  ],
  armor: [
    { id: 'none', ua: ['Відсутня', 'Немає'], en: 'None' }
  ],
  status: [
    { id: 'alive', ua: 'живий', en: 'alive' },
    { id: 'dead', ua: 'мертвий', en: 'dead' },
    { id: 'insane', ua: 'божевільний', en: 'insane' },
    { id: 'missing', ua: 'зниклий', en: 'missing' }
  ]
};

const spellings = (entry) => ['ua', 'en'].flatMap((language) => [].concat(entry[language]));
const normalize = (text) => text.trim().toLowerCase();

const findEntry = (group, value) => {
  if (typeof value !== 'string' || !value.trim()) return null;
  const wanted = normalize(value);
  return (TERMS[group] || []).find((entry) => spellings(entry).some((s) => normalize(s) === wanted)) || null;
};

// The word in the interface's language, or the value as it is if the word is not a known one
// or already in that language ("Немає" stays "Немає", though "Відсутня" means the same)
export function sheetTerm(group, value) {
  const entry = findEntry(group, value);
  if (!entry) return value;
  const inLanguage = [].concat(entry[i18n.locale] ?? entry.en);
  return inLanguage.some((s) => normalize(s) === normalize(value)) ? value : inLanguage[0];
}

// The id of a known word ('dodge', 'cthulhuMythos'…), or null
export function sheetTermId(group, value) {
  return findEntry(group, value)?.id ?? null;
}

// The key a sheet's skills keep a known skill under (in whichever language it was made), or null
export function skillKey(skills, id) {
  return Object.keys(skills || {}).find((key) => sheetTermId('skill', key) === id) ?? null;
}
