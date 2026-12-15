// The dice results list and the overlay that shows each new roll. A roll may carry buttons for
// what can follow it (see server/socket/rolls.handlers.js): pushing a failed check, spending Luck
// on a check, applying a Sanity loss or damage to a sheet. A roll that changed comes back as
// dice:update and takes the old one's place.
import { socket } from './socket.js';
import { i18n } from './i18n.js';
import { escapeHtml } from './utils.js';
import { openDialog } from './dialogs.js';
import { describeRoll } from './rolls.js';
import { roomState, playsCharacter, rolledHere } from './roomState.js';
import { characterSheet } from './characterSheet.js';

// The list shows the latest rolls, newest first: as many as the server sends on entering a room
// (DICE_HISTORY_SIZE in server/services/dice.service.js)
const DICE_RESULTS_SHOWN = 10;

const PUSH_KINDS = ['skill', 'characteristic', 'value'];
const LUCK_KINDS = ['skill', 'characteristic'];
// The levels Luck can bring a check to, and the value each needs
const LUCK_LEVELS = [
  ['success', (value) => value],
  ['hard_success', (value) => Math.floor(value / 2)],
  ['extreme_success', (value) => Math.floor(value / 5)]
];
const DIE_TYPE = /^d\d+$/;

const resultsList = () => document.getElementById('dice-results');

const characterById = (id) => (id ? characterSheet.characters.get(id) : null);

const luckOf = (character) => {
  const luck = parseInt(character?.character_data?.derivedAttributes?.luck?.current, 10);
  return Number.isFinite(luck) ? luck : null;
};

const alreadyApplied = (details, characterId) =>
  Array.isArray(details?.applied) && details.applied.some((entry) => entry.characterId === characterId);

// The buttons a roll offers this page: [{ label, title, action }]
function rollActions(roll) {
  if (!roll.id || !roomState.room) return [];
  const details = roll.details || {};
  const actions = [];
  const mine = rolledHere(roll);
  const followedUp = details.pushed || details.pushedBy || details.luckSpent;

  if (roll.diceType === 'check' && mine && !followedUp && PUSH_KINDS.includes(details.kind) && roll.resultType === 'failure') {
    actions.push({ label: i18n.t('dice.pushButton'), title: i18n.t('dice.pushTitle'), action: () => socket.pushRoll(roomState.room.id, roll.id) });
  }

  if (roll.diceType === 'check' && mine && !followedUp && roll.characterId && LUCK_KINDS.includes(details.kind) &&
      roll.resultType !== 'critical_failure') {
    const luck = luckOf(characterById(roll.characterId));
    for (const [level, target] of LUCK_LEVELS) {
      const cost = roll.result - target(details.value);
      if (cost > 0 && (luck === null || cost <= luck)) {
        actions.push({
          label: i18n.t('dice.luckButton', { cost, level: i18n.t(`dice.levels.${level}`) }),
          title: i18n.t('dice.luckTitle'),
          action: () => socket.spendLuck(roomState.room.id, roll.id, level)
        });
      }
    }
  }

  if (roll.diceType === 'check' && details.loss && roll.characterId && !alreadyApplied(details, roll.characterId) &&
      (roomState.isHost || playsCharacter(characterById(roll.characterId)))) {
    actions.push({
      label: i18n.t('dice.applySanityButton'),
      title: i18n.t('dice.applySanityTitle'),
      action: () => socket.applyRoll(roomState.room.id, roll.id)
    });
  }

  if ((roll.diceType === 'expression' || DIE_TYPE.test(roll.diceType)) && roll.result > 0 &&
      (roomState.isHost || ownCharacter())) {
    actions.push({ label: i18n.t('dice.applyDamageButton'), title: i18n.t('dice.applyDamageTitle'), action: () => applyDamage(roll) });
  }

  return actions;
}

// The character this page plays (a player's or a guest's), or null
function ownCharacter() {
  for (const character of characterSheet.characters.values()) {
    if (playsCharacter(character)) return character;
  }
  return null;
}

const characterNameOf = (character) => character?.character_data?.investigatorInfo?.name || i18n.t('room.unnamedCharacter');

// Damage goes to a character the host picks, or to the player's own one; armor may take its part
async function applyDamage(roll) {
  const candidates = roomState.isHost ? [...characterSheet.characters.values()] : [ownCharacter()].filter(Boolean);
  const choices = candidates.filter((character) => !alreadyApplied(roll.details, character.id));
  if (choices.length === 0) return;

  const form = document.createElement('div');
  form.className = 'roll-dialog-form';
  form.innerHTML = `
    <label class="roll-dialog-field">
      <span>${escapeHtml(i18n.t('dice.damageTarget'))}</span>
      <select class="apply-target">
        ${choices.map((character) => `<option value="${character.id}">${escapeHtml(characterNameOf(character))}</option>`).join('')}
      </select>
    </label>
    <label class="roll-dialog-check">
      <input type="checkbox" class="apply-armor" checked />
      <span>${escapeHtml(i18n.t('dice.damageArmor'))}</span>
    </label>
  `;
  const accepted = await openDialog({
    kind: 'custom',
    title: i18n.t('dice.applyDamageDialog', { amount: roll.result }),
    content: form,
    okLabel: i18n.t('dice.applyDamageButton')
  });
  if (!accepted || !roomState.room) return;
  socket.applyRoll(roomState.room.id, roll.id, {
    characterId: Number(form.querySelector('.apply-target').value),
    armor: form.querySelector('.apply-armor').checked
  });
}

function renderRoll(roll) {
  const element = document.createElement('div');
  element.className = `roll-result ${roll.resultType || ''}${roll.hidden ? ' hidden-roll' : ''}`;
  if (roll.id) element.dataset.rollId = roll.id;
  element.rollData = roll;

  const text = document.createElement('span');
  text.className = 'roll-text';
  text.textContent = describeRoll(roll).text;
  element.appendChild(text);

  const actions = rollActions(roll);
  if (actions.length) {
    const row = document.createElement('div');
    row.className = 'roll-actions';
    for (const { label, title, action } of actions) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'roll-action-btn';
      button.textContent = label;
      button.title = title;
      button.addEventListener('click', () => {
        // One click is enough: the roll comes back changed (dice:update)
        row.querySelectorAll('button').forEach((b) => { b.disabled = true; });
        Promise.resolve(action()).finally(() => {
          if (row.isConnected) row.querySelectorAll('button').forEach((b) => { b.disabled = false; });
        });
      });
      row.appendChild(button);
    }
    element.appendChild(row);
  }
  return element;
}

function addRollToList(roll) {
  const list = resultsList();
  list.prepend(renderRoll(roll));
  while (list.children.length > DICE_RESULTS_SHOWN) {
    list.removeChild(list.lastChild);
  }
}

// A new roll: listed, and shown over the page for a moment
export function displayRollResult(roll) {
  addRollToList(roll);
  showDiceAnimation(roll);
}

// A roll that changed (dice:update) takes the old one's place, if the list still has it
export function updateRollInList(roll) {
  const old = resultsList().querySelector(`[data-roll-id="${CSS.escape(String(roll.id))}"]`);
  if (old) old.replaceWith(renderRoll(roll));
}

// The room's latest rolls (room:state, oldest first), listed without the animation
export function showDiceHistory(history) {
  resultsList().innerHTML = '';
  (Array.isArray(history) ? history : []).forEach(addRollToList);
}

export function clearDiceResults() {
  resultsList().innerHTML = '';
}

// The buttons depend on who this page is and on the characters (Luck left): drawn again when
// those change
export function refreshRollActions() {
  for (const element of resultsList().querySelectorAll('.roll-result')) {
    if (element.rollData) element.replaceWith(renderRoll(element.rollData));
  }
}

// Dice animation queue: at most 4 waiting
const diceAnimationQueue = [];
let isShowingDiceAnimation = false;

function showDiceAnimation(roll) {
  if (diceAnimationQueue.length >= 4) return;
  diceAnimationQueue.push(roll);
  if (!isShowingDiceAnimation) processNextDiceAnimation();
}

function processNextDiceAnimation() {
  if (diceAnimationQueue.length === 0) {
    isShowingDiceAnimation = false;
    return;
  }

  isShowingDiceAnimation = true;
  const roll = diceAnimationQueue.shift();

  const overlay = document.getElementById('dice-roll-overlay');
  const resultText = overlay?.querySelector('.dice-result-text');
  if (!overlay || !resultText) {
    processNextDiceAnimation();
    return;
  }

  resultText.textContent = describeRoll(roll).short;
  overlay.dataset.level = roll.resultType || '';

  // Restart the animation: hidden, a reflow, then shown
  overlay.classList.remove('show');
  overlay.classList.add('hidden');
  void overlay.offsetHeight;
  overlay.classList.remove('hidden');
  setTimeout(() => overlay.classList.add('show'), 10);

  // Hidden after a second, then the next one
  setTimeout(() => {
    overlay.classList.remove('show');
    setTimeout(() => {
      overlay.classList.add('hidden');
      processNextDiceAnimation();
    }, 200);
  }, 1000);
}
