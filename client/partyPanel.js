// The party (sidebar, the host's): every character's hit points, Sanity, magic points, Luck and
// conditions at a glance, kept up to date as sheets change. A name opens the character's sheet.
// "New day" starts a new day of play (Sanity lost counts afresh towards indefinite insanity).
import { socket } from './socket.js';
import { i18n } from './i18n.js';
import { confirmDialog } from './dialogs.js';
import { roomState } from './roomState.js';
import { characterSheet } from './characterSheet.js';

const CONDITIONS = ['dead', 'dying', 'unconscious', 'majorWound', 'permanentInsanity', 'indefiniteInsanity', 'temporaryInsanity'];

const pair = (value) => `${value?.current ?? '–'}/${value?.maximum ?? '–'}`;

function statCell(label, text, low) {
  const cell = document.createElement('span');
  cell.className = `party-stat${low ? ' low' : ''}`;
  const name = document.createElement('abbr');
  name.textContent = label;
  name.title = label;
  cell.append(name, ` ${text}`);
  return cell;
}

const isLow = (value) => {
  const current = parseInt(value?.current, 10);
  const maximum = parseInt(value?.maximum, 10);
  return Number.isFinite(current) && Number.isFinite(maximum) && maximum > 0 && current * 5 <= maximum;
};

export function renderPartyPanel() {
  const panel = document.getElementById('party-panel');
  if (!panel) return;
  const visible = Boolean(roomState.room && roomState.isHost);
  panel.classList.toggle('hidden', !visible);
  const list = document.getElementById('party-list');
  if (!list) return;
  list.innerHTML = '';
  if (!visible) return;

  const characters = [...characterSheet.characters.values()];
  if (characters.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty-message';
    empty.textContent = i18n.t('room.noCharactersYet');
    list.appendChild(empty);
    return;
  }

  for (const character of characters) {
    const data = character.character_data || {};
    const derived = data.derivedAttributes || {};
    const row = document.createElement('div');
    row.className = `party-row${character.character_type === 'npc' ? ' npc' : ''}`;

    const name = document.createElement('button');
    name.type = 'button';
    name.className = 'party-name';
    name.textContent = data.investigatorInfo?.name || i18n.t('room.unnamedCharacter');
    name.title = i18n.t('party.openSheet');
    name.addEventListener('click', () => {
      document.getElementById('characters-tab')?.click();
      characterSheet.selectCharacter(character.id);
    });

    const stats = document.createElement('div');
    stats.className = 'party-stats';
    stats.append(
      statCell(i18n.t('party.hp'), pair(derived.hitPoints), isLow(derived.hitPoints)),
      statCell(i18n.t('party.sanity'), pair(derived.sanityPoints), isLow(derived.sanityPoints)),
      statCell(i18n.t('party.mp'), pair(derived.magicPoints), false),
      statCell(i18n.t('party.luck'), String(derived.luck?.current ?? '–'), false)
    );

    row.append(name, stats);

    const marked = CONDITIONS.filter((condition) => data.conditions?.[condition] === true);
    if (marked.length) {
      const badges = document.createElement('div');
      badges.className = 'party-conditions';
      for (const condition of marked) {
        const badge = document.createElement('span');
        badge.className = `condition-badge condition-${condition}`;
        badge.textContent = i18n.t(`conditions.${condition}`);
        badges.appendChild(badge);
      }
      row.appendChild(badges);
    }
    list.appendChild(row);
  }
}

let pageBound = false;

export function bindPartyControls() {
  if (pageBound) return;
  pageBound = true;
  document.getElementById('new-day-btn')?.addEventListener('click', async () => {
    if (!roomState.room || !(await confirmDialog(i18n.t('party.newDayConfirm')))) return;
    if (roomState.room) socket.startNewDay(roomState.room.id);
  });
}
