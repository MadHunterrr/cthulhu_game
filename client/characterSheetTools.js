// What the character sheet does beyond showing and saving a sheet: the development phase, a
// character file (export and import), printing, and copying or moving a character to another
// room of its world. Mixed into CharacterSheet (see characterSheet.js): `this` is the sheet.
import { api } from './api.js';
import { i18n } from './i18n.js';
import { socket as socketClient } from './socket.js';
import { escapeHtml as esc } from './utils.js';
import { showMessage, confirmDialog, openDialog } from './dialogs.js';
import { downloadJson, pickJsonFile, safeFileName } from './files.js';

const CHARACTER_FILE_FORMAT = 'cthulhu-vtt-character';
const CHARACTER_FILE_VERSION = 1;
const MAX_CHARACTER_FILE_BYTES = 20 * 1024 * 1024;

const characterNameOf = (character) => character?.character_data?.investigatorInfo?.name || i18n.t('room.unnamedCharacter');

const fileNameOf = (name) => safeFileName(name, 'character');

// An image address of this server as a data: URL, to travel inside a file (or '' if it cannot)
async function imageAsDataUrl(url) {
  if (!url || typeof url !== 'string' || !url.startsWith('/uploads/')) return '';
  try {
    const blob = await (await fetch(url)).blob();
    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  } catch {
    return '';
  }
}

async function dataUrlToBlob(dataUrl) {
  return (await fetch(dataUrl)).blob();
}

export const characterSheetTools = {
  // The development phase: each ticked skill may improve (see server/utils/sheetRules.js). The
  // server works on the saved sheet, so unsaved edits are saved first.
  async developCharacter(characterId) {
    const character = this.characters.get(characterId);
    if (!character || !this.currentRoom) return;
    if (this.sheet?.characterId === characterId && this.hasUnsavedChanges()) {
      showMessage(i18n.t('room.saveBeforeDevelop'), 'error');
      return;
    }

    const ticked = Object.values(character.character_data?.skills || {})
      .flatMap((skill) => (Array.isArray(skill) ? skill : [skill]))
      .filter((skill) => skill?.checked === true).length;

    const form = document.createElement('div');
    form.className = 'roll-dialog-form';
    form.innerHTML = `
      <p class="dialog-hint">${esc(i18n.t('room.developExplain', { count: ticked }))}</p>
      <label class="roll-dialog-check">
        <input type="checkbox" class="develop-luck" />
        <span>${esc(i18n.t('room.developLuck'))}</span>
      </label>
    `;
    const accepted = await openDialog({
      kind: 'custom',
      title: i18n.t('room.developDialog', { name: characterNameOf(character) }),
      content: form,
      okLabel: i18n.t('room.develop')
    });
    if (!accepted || !this.currentRoom) return;
    socketClient.developCharacter(this.currentRoom.id, characterId, { recoverLuck: form.querySelector('.develop-luck').checked });
  },

  // The character as a file: the saved sheet, with its portrait inside
  async exportCharacter(characterId) {
    const character = this.characters.get(characterId);
    if (!character) return;
    const characterData = structuredClone(character.character_data || {});
    const portrait = await imageAsDataUrl(characterData.investigatorInfo?.portrait);
    if (characterData.investigatorInfo) characterData.investigatorInfo.portrait = '';

    downloadJson({
      format: CHARACTER_FILE_FORMAT,
      version: CHARACTER_FILE_VERSION,
      exportedAt: new Date().toISOString(),
      characterType: character.character_type,
      characterData,
      ...(portrait ? { portrait } : {})
    }, fileNameOf(characterNameOf(character)));
  },

  // A character file read in: into this sheet (characterId; a player keeps their name), or for
  // the host as a new NPC (characterId null)
  async importCharacterFile(characterId) {
    if (!this.currentRoom) return;
    if (characterId && this.sheet?.characterId === characterId && this.hasUnsavedChanges()) {
      if (!(await confirmDialog(i18n.t('room.unsavedChangesConfirm')))) return;
    }

    const file = await pickJsonFile(MAX_CHARACTER_FILE_BYTES);
    if (!file) return;
    const characterData = file.format === CHARACTER_FILE_FORMAT ? file.characterData : null;
    if (!characterData || typeof characterData !== 'object' || Array.isArray(characterData)) {
      showMessage(i18n.t('room.notACharacterFile'), 'error');
      return;
    }
    const roomId = this.currentRoom.id;
    const data = structuredClone(characterData);
    if (!data.investigatorInfo || typeof data.investigatorInfo !== 'object') data.investigatorInfo = {};

    try {
      if (characterId) {
        const character = this.characters.get(characterId);
        if (!character) return;
        const name = characterNameOf(character);
        if (!(await confirmDialog(i18n.t('room.importReplaceConfirm', { name }), { danger: true }))) return;
        // The sheet keeps its portrait unless the file brings one
        data.investigatorInfo.portrait = character.character_data?.investigatorInfo?.portrait || '';
        if (file.portrait) {
          data.investigatorInfo.portrait = (await api.uploadPortrait(roomId, characterId, await dataUrlToBlob(file.portrait))).url;
        }
        const response = await api.updateCharacter(roomId, characterId, data);
        this.characters.set(characterId, response.character);
        if (this.sheet?.characterId === characterId) this.openSheet(characterId);
        this.renderCharacterList();
      } else {
        data.investigatorInfo.portrait = '';
        const created = (await api.createCharacter(roomId, data, 'npc')).character;
        this.characters.set(created.id, created);
        if (file.portrait) {
          const { url } = await api.uploadPortrait(roomId, created.id, await dataUrlToBlob(file.portrait));
          const updated = await api.updateCharacterChanges(roomId, created.id, [{ path: ['investigatorInfo', 'portrait'], value: url }]);
          this.characters.set(created.id, updated.character);
        }
        this.renderCharacterList();
        this.selectCharacter(created.id);
      }
      showMessage(i18n.t('room.characterImported'), 'success');
    } catch (error) {
      console.error('Failed to import a character:', error);
      showMessage(error.message || i18n.t('messages.requestFailed'), 'error');
    }
  },

  // The open sheet on paper: the page prints only the sheet, every section open
  printCharacter() {
    document.body.classList.add('printing-sheet');
    const done = () => {
      document.body.classList.remove('printing-sheet');
      window.removeEventListener('afterprint', done);
    };
    window.addEventListener('afterprint', done);
    window.print();
    // Browsers that print without afterprint
    setTimeout(done, 1000);
  },

  // The host's: a copy of the character as an NPC (in this room or another room of the world),
  // or the character itself moved to another room of the world
  async copyOrMoveCharacter(characterId) {
    const character = this.characters.get(characterId);
    const room = this.currentRoom;
    if (!character || !room) return;

    let rooms = [room];
    if (room.world_id) {
      try {
        rooms = (await api.getWorldRooms(room.world_id)).rooms || rooms;
      } catch (error) {
        console.error('Failed to load the world\'s rooms:', error);
      }
    }
    const others = rooms.filter((r) => r.id !== room.id);
    const isGuest = character.user_id === null && character.character_type !== 'npc';

    const form = document.createElement('div');
    form.className = 'roll-dialog-form';
    form.innerHTML = `
      <fieldset class="handout-audience-field">
        <legend>${esc(i18n.t('room.copyWhat'))}</legend>
        <label class="roll-dialog-check"><input type="radio" name="copy-action" value="copy" checked /><span>${esc(i18n.t('room.copyAsNpc'))}</span></label>
        <label class="roll-dialog-check"><input type="radio" name="copy-action" value="move" ${others.length && !isGuest ? '' : 'disabled'} /><span>${esc(i18n.t('room.moveToRoom'))}</span></label>
      </fieldset>
      <label class="roll-dialog-field">
        <span>${esc(i18n.t('room.copyTarget'))}</span>
        <select class="copy-target">
          ${rooms.map((r) => `<option value="${r.id}"${r.id === room.id ? ' selected' : ''}>${esc(r.name)}${r.id === room.id ? ` (${esc(i18n.t('room.thisRoom'))})` : ''}</option>`).join('')}
        </select>
      </label>
      ${isGuest ? `<p class="dialog-hint">${esc(i18n.t('room.guestCannotMove'))}</p>` : ''}
    `;
    const accepted = await openDialog({
      kind: 'custom',
      title: i18n.t('room.copyDialog', { name: characterNameOf(character) }),
      content: form,
      okLabel: i18n.t('dialog.ok')
    });
    if (!accepted || this.currentRoom?.id !== room.id) return;

    const action = form.querySelector('input[name="copy-action"]:checked')?.value;
    const targetRoomId = Number(form.querySelector('.copy-target').value);
    try {
      if (action === 'move') {
        if (targetRoomId === room.id) {
          showMessage(i18n.t('room.chooseAnotherRoom'), 'error');
          return;
        }
        await api.moveCharacter(room.id, characterId, targetRoomId);
        showMessage(i18n.t('room.characterMoved'), 'success');
      } else {
        // A copy in the same room needs a name of its own
        const name = targetRoomId === room.id ? i18n.t('room.copyName', { name: characterNameOf(character) }) : null;
        await api.copyCharacter(room.id, characterId, targetRoomId, name);
        showMessage(i18n.t('room.characterCopied'), 'success');
      }
    } catch (error) {
      showMessage(error.message || i18n.t('messages.requestFailed'), 'error');
    }
  }
};
