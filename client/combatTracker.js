// The order of a fight (sidebar): who acts now, by DEX (a readied firearm counts 50 more).
// The host starts it, moves the turn on, adds and removes fighters and ends it; players follow
// it. The server keeps it (rooms.combat, see server/socket/combat.handlers.js).
import { socket } from './socket.js';
import { i18n } from './i18n.js';
import { escapeHtml } from './utils.js';
import { openDialog, showMessage } from './dialogs.js';
import { roomState } from './roomState.js';
import { characterSheet } from './characterSheet.js';

const MAX_NAME_LENGTH = 50;

let combat = null;

const panel = () => document.getElementById('combat-panel');
const characterNameOf = (character) => character?.character_data?.investigatorInfo?.name || i18n.t('room.unnamedCharacter');
const dexOf = (character) => parseInt(character?.character_data?.characteristics?.dexterity?.value, 10) || 0;

const update = (action, extra) => {
  if (roomState.room) socket.updateCombat(roomState.room.id, action, extra);
};

function render() {
  const element = panel();
  if (!element) return;
  const isHost = roomState.isHost;
  // Players see the panel only during a fight; the host also to start one
  element.classList.toggle('hidden', !roomState.room || (!combat && !isHost));

  document.getElementById('combat-start-btn')?.classList.toggle('hidden', !isHost || Boolean(combat));
  document.getElementById('combat-controls')?.classList.toggle('hidden', !isHost || !combat);
  const round = document.getElementById('combat-round');
  if (round) round.textContent = combat ? i18n.t('combat.round', { round: combat.round }) : '';

  const order = document.getElementById('combat-order');
  if (!order) return;
  order.innerHTML = '';
  if (!combat) return;

  combat.order.forEach((fighter, index) => {
    const item = document.createElement('li');
    item.className = `combat-fighter${index === combat.turn ? ' current' : ''}`;
    if (index === combat.turn) item.setAttribute('aria-current', 'true');

    const name = document.createElement('span');
    name.className = 'combat-name';
    name.textContent = fighter.name;
    const initiative = document.createElement('span');
    initiative.className = 'combat-dex';
    initiative.textContent = fighter.readied ? `${fighter.dex}+50` : String(fighter.dex);
    initiative.title = i18n.t('combat.dexTitle');
    item.append(name, initiative);

    if (isHost) {
      const readied = document.createElement('button');
      readied.type = 'button';
      readied.className = `icon-btn combat-readied${fighter.readied ? ' active' : ''}`;
      readied.textContent = '🔫';
      readied.title = i18n.t('combat.readiedTitle');
      readied.setAttribute('aria-label', i18n.t('combat.readiedLabel', { name: fighter.name }));
      readied.setAttribute('aria-pressed', String(Boolean(fighter.readied)));
      readied.addEventListener('click', () => update('readied', { entryId: fighter.id, readied: !fighter.readied }));

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'icon-btn combat-remove';
      remove.textContent = '×';
      remove.title = i18n.t('combat.removeTitle');
      remove.setAttribute('aria-label', i18n.t('combat.removeLabel', { name: fighter.name }));
      remove.addEventListener('click', () => update('remove', { entryId: fighter.id }));
      item.append(readied, remove);
    }
    order.appendChild(item);
  });
}

// The host chooses who fights (everyone at first) and whose firearm is readied
async function startFight() {
  const characters = [...characterSheet.characters.values()];
  if (characters.length === 0) {
    showMessage(i18n.t('combat.noCharacters'), 'error');
    return;
  }
  const form = document.createElement('div');
  form.className = 'roll-dialog-form combat-start-form';
  form.innerHTML = `
    <p class="dialog-hint">${escapeHtml(i18n.t('combat.startHint'))}</p>
    ${characters.map((character) => `
      <div class="combat-start-row">
        <label class="roll-dialog-check">
          <input type="checkbox" class="combat-pick" value="${character.id}" checked />
          <span>${escapeHtml(characterNameOf(character))} (${escapeHtml(i18n.t('room.char_dexterity'))} ${dexOf(character)})</span>
        </label>
        <label class="roll-dialog-check">
          <input type="checkbox" class="combat-readied-pick" value="${character.id}" />
          <span>🔫 ${escapeHtml(i18n.t('combat.readiedShort'))}</span>
        </label>
      </div>`).join('')}
  `;
  const accepted = await openDialog({ kind: 'custom', title: i18n.t('combat.startTitle'), content: form, okLabel: i18n.t('combat.start') });
  if (!accepted) return;
  const picked = (selector) => [...form.querySelectorAll(selector)].filter((box) => box.checked).map((box) => Number(box.value));
  const characterIds = picked('.combat-pick');
  if (characterIds.length === 0) {
    showMessage(i18n.t('combat.noneChosen'), 'error');
    return;
  }
  update('start', { characterIds, readied: picked('.combat-readied-pick') });
}

// Adds a character who is not fighting yet, or someone without a sheet (a name and DEX)
async function addFighter() {
  const fighting = new Set((combat?.order || []).map((fighter) => fighter.characterId).filter(Boolean));
  const free = [...characterSheet.characters.values()].filter((character) => !fighting.has(character.id));

  const form = document.createElement('div');
  form.className = 'roll-dialog-form';
  form.innerHTML = `
    <label class="roll-dialog-field">
      <span>${escapeHtml(i18n.t('combat.who'))}</span>
      <select class="combat-add-who">
        ${free.map((character) => `<option value="${character.id}">${escapeHtml(characterNameOf(character))}</option>`).join('')}
        <option value="">${escapeHtml(i18n.t('combat.someoneElse'))}</option>
      </select>
    </label>
    <label class="roll-dialog-field combat-add-name">
      <span>${escapeHtml(i18n.t('combat.name'))}</span>
      <input type="text" class="combat-add-name-input" maxlength="${MAX_NAME_LENGTH}" />
    </label>
    <label class="roll-dialog-field combat-add-name">
      <span>${escapeHtml(i18n.t('room.char_dexterity'))}</span>
      <input type="number" class="combat-add-dex" min="0" max="200" value="50" />
    </label>
  `;
  const who = form.querySelector('.combat-add-who');
  const toggleNameFields = () => form.querySelectorAll('.combat-add-name').forEach((field) => field.classList.toggle('hidden', who.value !== ''));
  who.addEventListener('change', toggleNameFields);
  toggleNameFields();

  const accepted = await openDialog({ kind: 'custom', title: i18n.t('combat.addTitle'), content: form, okLabel: i18n.t('combat.add') });
  if (!accepted) return;
  if (who.value) {
    update('add', { characterId: Number(who.value) });
    return;
  }
  const name = form.querySelector('.combat-add-name-input').value.trim();
  const dex = parseInt(form.querySelector('.combat-add-dex').value, 10);
  if (!name || !Number.isInteger(dex) || dex < 0 || dex > 200) {
    showMessage(i18n.t('combat.invalidFighter'), 'error');
    return;
  }
  update('add', { name, dex });
}

let pageBound = false;

export function bindCombatControls() {
  if (pageBound) return;
  pageBound = true;
  document.getElementById('combat-start-btn')?.addEventListener('click', startFight);
  document.getElementById('combat-next-btn')?.addEventListener('click', () => update('next'));
  document.getElementById('combat-previous-btn')?.addEventListener('click', () => update('previous'));
  document.getElementById('combat-add-btn')?.addEventListener('click', addFighter);
  document.getElementById('combat-end-btn')?.addEventListener('click', () => update('end'));
}

export function setupCombatListeners() {
  socket.listen('combat:state', (data) => {
    if (!roomState.room || data.roomId !== roomState.room.id) return;
    combat = data.combat;
    render();
  });
}

export function showCombat(state) {
  combat = state || null;
  render();
}

export function resetCombat() {
  combat = null;
  render();
}
