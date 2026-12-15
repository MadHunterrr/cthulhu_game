// Handouts (the room's third tab): letters, photographs, clippings the Keeper gives the players.
// The host writes them, adds a picture, and shows each to everyone, to some characters' players,
// or to nobody yet (a draft). A player sees those shown to them; a new one opens by itself.
import { api } from './api.js';
import { socket } from './socket.js';
import { i18n } from './i18n.js';
import { escapeHtml as esc, safeImageUrl, ROOM_IMAGE_TYPES, isRoomImageType, uploadErrorMessage } from './utils.js';
import { openDialog, confirmDialog, showMessage } from './dialogs.js';
import { roomState } from './roomState.js';
import { characterSheet } from './characterSheet.js';
import { showRoomTab } from './roomTabs.js';

const MAX_TITLE_LENGTH = 200;
const MAX_BODY_LENGTH = 5000;
const MAX_IMAGE_MB = 10;

let handouts = [];
// Handouts shown to this player since they last opened the tab
let unseen = 0;
// Counts loads, so that an older answer does not replace a newer one
let loadCount = 0;

const area = () => document.getElementById('handouts-area');
const playerCharacters = () => [...characterSheet.characters.values()].filter((c) => c.character_type === 'player');
const characterNameOf = (character) => character?.character_data?.investigatorInfo?.name || i18n.t('room.unnamedCharacter');

// For the host: whom a handout is shown to
function audienceText(handout) {
  if (handout.everyone) return i18n.t('handouts.toEveryone');
  if (!handout.recipients?.length) return i18n.t('handouts.toNobody');
  const names = handout.recipients.map((id) => characterNameOf(characterSheet.characters.get(id)));
  return i18n.t('handouts.toSome', { names: names.join(', ') });
}

function updateBadge() {
  const badge = document.getElementById('handouts-badge');
  if (!badge) return;
  badge.textContent = unseen > 0 ? String(unseen) : '';
  badge.classList.toggle('hidden', unseen === 0);
}

function render() {
  const container = document.getElementById('handouts-list');
  if (!container) return;
  document.getElementById('new-handout-btn')?.classList.toggle('hidden', !roomState.isHost);

  container.innerHTML = '';
  if (handouts.length === 0) {
    container.innerHTML = `<p class="placeholder">${esc(i18n.t(roomState.isHost ? 'handouts.noneYetHost' : 'handouts.noneYet'))}</p>`;
    return;
  }

  for (const handout of [...handouts].reverse()) {
    const card = document.createElement('article');
    card.className = 'handout-card';
    card.dataset.handoutId = handout.id;
    const image = safeImageUrl(handout.image);
    card.innerHTML = `
      <button type="button" class="handout-open" aria-label="${esc(i18n.t('handouts.openLabel', { title: handout.title }))}">
        ${image ? `<img src="${esc(image)}" alt="" class="handout-thumb" />` : '<span class="handout-thumb handout-thumb-text" aria-hidden="true">📜</span>'}
        <span class="handout-title">${esc(handout.title)}</span>
      </button>
      ${handout.body ? `<p class="handout-preview">${esc(handout.body.slice(0, 160))}${handout.body.length > 160 ? '…' : ''}</p>` : ''}
      ${roomState.isHost ? `
        <p class="handout-audience">${esc(audienceText(handout))}</p>
        <div class="handout-actions">
          <button type="button" class="btn-small handout-edit">${esc(i18n.t('handouts.edit'))}</button>
          <button type="button" class="btn-small btn-danger handout-delete">${esc(i18n.t('handouts.delete'))}</button>
        </div>` : ''}
    `;
    card.querySelector('.handout-open').addEventListener('click', () => viewHandout(handout));
    card.querySelector('.handout-edit')?.addEventListener('click', () => editHandout(handout));
    card.querySelector('.handout-delete')?.addEventListener('click', () => deleteHandout(handout));
    container.appendChild(card);
  }
}

// The handout itself, over the page
function viewHandout(handout) {
  const content = document.createElement('div');
  content.className = 'handout-view';
  const image = safeImageUrl(handout.image);
  content.innerHTML = `
    ${image ? `<img src="${esc(image)}" alt="${esc(handout.title)}" class="handout-image" />` : ''}
    ${handout.body ? `<div class="handout-body">${esc(handout.body)}</div>` : ''}
  `;
  return openDialog({ kind: 'alert', title: handout.title, content, okLabel: i18n.t('handouts.close') });
}

// The host's form for a new handout or a changed one. Returns the fields, or null if cancelled.
async function handoutForm(handout = null) {
  const players = playerCharacters();
  let image = handout?.image || '';
  const audience = handout?.everyone ? 'everyone' : handout?.recipients?.length ? 'some' : 'nobody';

  const form = document.createElement('div');
  form.className = 'roll-dialog-form handout-form';
  form.innerHTML = `
    <label class="roll-dialog-field">
      <span>${esc(i18n.t('handouts.titleField'))}</span>
      <input type="text" class="handout-title-input" maxlength="${MAX_TITLE_LENGTH}" value="${esc(handout?.title || '')}" />
    </label>
    <label class="roll-dialog-field handout-body-field">
      <span>${esc(i18n.t('handouts.bodyField'))}</span>
      <textarea class="handout-body-input" rows="6" maxlength="${MAX_BODY_LENGTH}">${esc(handout?.body || '')}</textarea>
    </label>
    <div class="handout-image-field">
      <div class="handout-image-preview"></div>
      <button type="button" class="btn-small handout-image-upload">${esc(i18n.t('handouts.addPicture'))}</button>
      <button type="button" class="btn-small handout-image-remove">${esc(i18n.t('handouts.removePicture'))}</button>
    </div>
    <fieldset class="handout-audience-field">
      <legend>${esc(i18n.t('handouts.showTo'))}</legend>
      <label class="roll-dialog-check"><input type="radio" name="handout-audience" value="nobody" ${audience === 'nobody' ? 'checked' : ''} /><span>${esc(i18n.t('handouts.audienceNobody'))}</span></label>
      <label class="roll-dialog-check"><input type="radio" name="handout-audience" value="everyone" ${audience === 'everyone' ? 'checked' : ''} /><span>${esc(i18n.t('handouts.audienceEveryone'))}</span></label>
      <label class="roll-dialog-check"><input type="radio" name="handout-audience" value="some" ${audience === 'some' ? 'checked' : ''} ${players.length ? '' : 'disabled'} /><span>${esc(i18n.t('handouts.audienceSome'))}</span></label>
      <div class="handout-recipients">
        ${players.map((character) => `
          <label class="roll-dialog-check">
            <input type="checkbox" class="handout-recipient" value="${character.id}" ${handout?.recipients?.includes(character.id) ? 'checked' : ''} />
            <span>${esc(characterNameOf(character))}</span>
          </label>`).join('')}
      </div>
    </fieldset>
  `;

  const preview = form.querySelector('.handout-image-preview');
  const removeButton = form.querySelector('.handout-image-remove');
  const showImage = () => {
    const url = safeImageUrl(image);
    preview.innerHTML = url ? `<img src="${esc(url)}" alt="" />` : '';
    removeButton.classList.toggle('hidden', !url);
  };
  showImage();
  removeButton.addEventListener('click', () => {
    image = '';
    showImage();
  });
  form.querySelector('.handout-image-upload').addEventListener('click', () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = ROOM_IMAGE_TYPES;
    input.onchange = async () => {
      const file = input.files[0];
      if (!file || !roomState.room) return;
      if (file.size > MAX_IMAGE_MB * 1024 * 1024) {
        showMessage(i18n.t('messages.fileTooLarge', { size: MAX_IMAGE_MB }), 'error');
        return;
      }
      if (!isRoomImageType(file)) {
        showMessage(i18n.t('messages.invalidFileType'), 'error');
        return;
      }
      try {
        image = (await api.uploadHandoutImage(roomState.room.id, file)).url;
        showImage();
      } catch (error) {
        showMessage(uploadErrorMessage(error), 'error');
      }
    };
    input.click();
  });

  const recipientsBox = form.querySelector('.handout-recipients');
  const audienceInputs = [...form.querySelectorAll('input[name="handout-audience"]')];
  const showRecipients = () => recipientsBox.classList.toggle('hidden', form.querySelector('input[name="handout-audience"]:checked')?.value !== 'some');
  audienceInputs.forEach((input) => input.addEventListener('change', showRecipients));
  showRecipients();

  const accepted = await openDialog({
    kind: 'custom',
    title: i18n.t(handout ? 'handouts.editTitle' : 'handouts.newTitle'),
    content: form,
    okLabel: i18n.t('handouts.save')
  });
  if (!accepted) return null;

  const title = form.querySelector('.handout-title-input').value.trim();
  if (!title) {
    showMessage(i18n.t('handouts.titleRequired'), 'error');
    return null;
  }
  const chosen = form.querySelector('input[name="handout-audience"]:checked')?.value || 'nobody';
  return {
    title,
    body: form.querySelector('.handout-body-input').value,
    image,
    everyone: chosen === 'everyone',
    recipients: chosen === 'some'
      ? [...form.querySelectorAll('.handout-recipient')].filter((box) => box.checked).map((box) => Number(box.value))
      : []
  };
}

async function newHandout() {
  if (!roomState.room) return;
  const fields = await handoutForm();
  if (!fields || !roomState.room) return;
  try {
    await api.createHandout(roomState.room.id, fields);
    showMessage(i18n.t('handouts.saved'), 'success');
    await loadHandouts();
  } catch (error) {
    showMessage(error.message, 'error');
  }
}

async function editHandout(handout) {
  const fields = await handoutForm(handout);
  if (!fields || !roomState.room) return;
  try {
    await api.updateHandout(roomState.room.id, handout.id, fields);
    showMessage(i18n.t('handouts.saved'), 'success');
    await loadHandouts();
  } catch (error) {
    showMessage(error.message, 'error');
  }
}

async function deleteHandout(handout) {
  if (!(await confirmDialog(i18n.t('handouts.deleteConfirm', { title: handout.title }), { danger: true }))) return;
  if (!roomState.room) return;
  try {
    await api.deleteHandout(roomState.room.id, handout.id);
    await loadHandouts();
  } catch (error) {
    showMessage(error.message, 'error');
  }
}

async function loadHandouts() {
  const room = roomState.room;
  if (!room) return;
  const count = ++loadCount;
  try {
    const response = await api.getHandouts(room.id);
    if (count !== loadCount || roomState.room?.id !== room.id) return;
    handouts = response.handouts;
    render();
  } catch (error) {
    console.error('Failed to load handouts:', error);
  }
}

let pageBound = false;

export function bindHandouts() {
  if (pageBound) return;
  pageBound = true;
  document.getElementById('handouts-tab')?.addEventListener('click', () => showRoomTab('handouts'));
  document.getElementById('new-handout-btn')?.addEventListener('click', newHandout);
  document.addEventListener('roomTabShown', (event) => {
    if (event.detail?.name !== 'handouts') return;
    unseen = 0;
    updateBadge();
  });
  // Recipients' names come from the characters
  document.addEventListener('charactersChanged', () => {
    if (roomState.isHost && !area()?.classList.contains('hidden')) render();
  });
}

export function setupHandoutListeners() {
  socket.listen('handout:shown', (data) => {
    if (!roomState.room || data.roomId !== roomState.room.id) return;
    const index = handouts.findIndex((h) => h.id === data.handout.id);
    if (index < 0) handouts.push(data.handout);
    else handouts[index] = data.handout;
    render();
    if (data.isNew) {
      if (area()?.classList.contains('hidden')) {
        unseen++;
        updateBadge();
      }
      showMessage(i18n.t('handouts.received', { title: data.handout.title }), 'info');
      viewHandout(data.handout);
    }
  });
  socket.listen('handout:hidden', (data) => {
    if (!roomState.room || data.roomId !== roomState.room.id) return;
    handouts = handouts.filter((h) => h.id !== data.handoutId);
    render();
  });
  // The host's pages: changed on one of them
  socket.listen('handouts:changed', (data) => {
    if (roomState.room && data.roomId === roomState.room.id) loadHandouts();
  });
}

export function showHandouts() {
  unseen = 0;
  updateBadge();
  loadHandouts();
}

export function resetHandouts() {
  handouts = [];
  unseen = 0;
  loadCount++;
  updateBadge();
  render();
}
