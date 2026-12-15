// An opposed check (the host's, from the dice panel): two sides, each a character's
// characteristic or skill, or someone without a sheet with a value typed in. The server rolls
// both and says who wins (see makeOpposed in server/socket/rolls.handlers.js).
import { socket } from './socket.js';
import { i18n } from './i18n.js';
import { escapeHtml } from './utils.js';
import { openDialog, showMessage } from './dialogs.js';
import { roomState } from './roomState.js';
import { characterSheet } from './characterSheet.js';
import { checkLabel, hiddenRollChosen } from './rolls.js';

const CHARACTERISTICS = ['strength', 'constitution', 'size', 'dexterity', 'appearance', 'intelligence', 'power', 'education'];
const MAX_NAME_LENGTH = 50;
const MAX_CHECK_VALUE = 200;

const characterNameOf = (character) => character?.character_data?.investigatorInfo?.name || i18n.t('room.unnamedCharacter');
const toValue = (value) => Math.max(0, Math.min(MAX_CHECK_VALUE, parseInt(value, 10) || 0));

// What a character can roll: [{ key, text, value, check: { kind, label, skillIndex } }]
function rollableOf(character) {
  const data = character?.character_data || {};
  const options = CHARACTERISTICS.map((name) => ({
    key: `ch:${name}`,
    text: i18n.t(`room.char_${name}`),
    value: toValue(data.characteristics?.[name]?.value),
    check: { kind: 'characteristic', label: name }
  }));

  const skills = [];
  for (const [key, skill] of Object.entries(data.skills || {})) {
    if (Array.isArray(skill)) {
      skill.forEach((entry, index) => {
        const specialty = entry?.specialty || entry?.language || '';
        const label = specialty ? `${key}: ${specialty}` : key;
        skills.push({ key: `sk:${index}:${key}`, value: toValue(entry?.value), check: { kind: 'skill', label, skillIndex: index } });
      });
    } else if (skill && typeof skill === 'object') {
      skills.push({ key: `sk::${key}`, value: toValue(skill.value), check: { kind: 'skill', label: key } });
    }
  }
  skills.forEach((option) => { option.text = checkLabel(option.check); });
  skills.sort((a, b) => a.text.localeCompare(b.text));
  return [...options, ...skills];
}

const EXTRA_OPTIONS = [[2, 'dice.bonus2'], [1, 'dice.bonus1'], [0, 'dice.noExtraDice'], [-1, 'dice.penalty1'], [-2, 'dice.penalty2']];

function sideForm(index, characters) {
  const side = document.createElement('fieldset');
  side.className = 'opposed-side';
  side.innerHTML = `
    <legend>${escapeHtml(i18n.t('dice.opposedSide', { number: index + 1 }))}</legend>
    <label class="roll-dialog-field">
      <span>${escapeHtml(i18n.t('dice.opposedWho'))}</span>
      <select class="opposed-who">
        ${characters.map((character) => `<option value="${character.id}">${escapeHtml(characterNameOf(character))}</option>`).join('')}
        <option value="">${escapeHtml(i18n.t('dice.opposedSomeoneElse'))}</option>
      </select>
    </label>
    <label class="roll-dialog-field opposed-name-field">
      <span>${escapeHtml(i18n.t('dice.opposedName'))}</span>
      <input type="text" class="opposed-name" maxlength="${MAX_NAME_LENGTH}" />
    </label>
    <label class="roll-dialog-field opposed-what-field">
      <span>${escapeHtml(i18n.t('dice.opposedWhat'))}</span>
      <select class="opposed-what"></select>
    </label>
    <label class="roll-dialog-field">
      <span>${escapeHtml(i18n.t('dice.checkValue'))}</span>
      <input type="number" class="opposed-value" min="0" max="${MAX_CHECK_VALUE}" value="50" />
    </label>
    <label class="roll-dialog-field">
      <span>${escapeHtml(i18n.t('dice.extraDice'))}</span>
      <select class="opposed-extra">
        ${EXTRA_OPTIONS.map(([extra, key]) => `<option value="${extra}"${extra === 0 ? ' selected' : ''}>${escapeHtml(i18n.t(key))}</option>`).join('')}
      </select>
    </label>
  `;

  const who = side.querySelector('.opposed-who');
  const what = side.querySelector('.opposed-what');
  const value = side.querySelector('.opposed-value');
  let options = [];

  const fillWhat = () => {
    const character = who.value ? characterSheet.characters.get(Number(who.value)) : null;
    options = character ? rollableOf(character) : [];
    what.innerHTML = options.map((option) => `<option value="${escapeHtml(option.key)}">${escapeHtml(option.text)}</option>`).join('');
    side.querySelector('.opposed-name-field').classList.toggle('hidden', Boolean(character));
    side.querySelector('.opposed-what-field').classList.toggle('hidden', !character);
    if (options.length) value.value = options[0].value;
  };
  who.addEventListener('change', fillWhat);
  what.addEventListener('change', () => {
    const option = options.find((o) => o.key === what.value);
    if (option) value.value = option.value;
  });
  if (index === 1 && characters.length > 1) who.selectedIndex = 1;
  fillWhat();

  // The side as dice:roll takes it, or null if something is missing
  side.readSide = () => {
    const checkValue = parseInt(value.value, 10);
    if (!Number.isInteger(checkValue) || checkValue < 0 || checkValue > MAX_CHECK_VALUE) return null;
    const extra = Number(side.querySelector('.opposed-extra').value) || 0;
    const dice = { value: checkValue, bonus: Math.max(0, extra), penalty: Math.max(0, -extra) };
    if (who.value) {
      const option = options.find((o) => o.key === what.value);
      if (!option) return null;
      return { characterId: Number(who.value), ...option.check, ...dice };
    }
    const name = side.querySelector('.opposed-name').value.trim();
    return name ? { name, kind: 'value', ...dice } : null;
  };
  return side;
}

export async function openOpposedRoll() {
  if (!roomState.room || !roomState.isHost) return;
  const characters = [...characterSheet.characters.values()];
  const form = document.createElement('div');
  form.className = 'roll-dialog-form opposed-form';
  const sides = [sideForm(0, characters), sideForm(1, characters)];
  form.append(...sides);

  const accepted = await openDialog({ kind: 'custom', title: i18n.t('dice.opposedTitle'), content: form, okLabel: i18n.t('dice.rollButton') });
  if (!accepted || !roomState.room) return;
  const read = sides.map((side) => side.readSide());
  if (read.some((side) => !side)) {
    showMessage(i18n.t('dice.opposedIncomplete'), 'error');
    return;
  }
  socket.rollDice(roomState.room.id, { opposed: { sides: read } }, { hidden: hiddenRollChosen() });
}

let pageBound = false;

export function bindOpposedRoll() {
  if (pageBound) return;
  pageBound = true;
  document.getElementById('opposed-roll-btn')?.addEventListener('click', openOpposedRoll);
}

export function showOpposedRollButton() {
  document.getElementById('opposed-roll-btn')?.classList.toggle('hidden', !roomState.isHost);
}
