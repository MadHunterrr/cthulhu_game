// Character Sheet Module - Handles player character cards
import { api } from './api.js';
import { i18n } from './i18n.js';
import { socket as socketClient } from './socket.js';
import { escapeHtml as esc, safeImageUrl, ROOM_IMAGE_TYPES, isRoomImageType, uploadErrorMessage } from './utils.js';
import { showMessage, confirmDialog, promptDialog, noticeDialog } from './dialogs.js';
import { sheetTerm, skillKey } from './sheetTerms.js';
import { localizeDice } from './rolls.js';
import { derivedValues, normalizeDamageBonus } from './characterRules.js';
import { showRoomTab } from './roomTabs.js';
import { characterSheetTools } from './characterSheetTools.js';
import { characterSheetSections } from './characterSheetSections.js';
import { characterSheetForm } from './characterSheetForm.js';
import { characterSheetRolls } from './characterSheetRolls.js';

const MAX_NPC_NAME_LENGTH = 100;
// A guest's character: no account behind it, and not an NPC
const isGuestCharacter = (character) => character.user_id === null && character.character_type !== 'npc';

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function deepEqual(a, b) {
  if (a === b) return true;
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((item, i) => deepEqual(item, b[i]));
  }
  if (isPlainObject(a)) {
    if (!isPlainObject(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length &&
      keys.every(key => Object.prototype.hasOwnProperty.call(b, key) && deepEqual(a[key], b[key]));
  }
  return false;
}

// What changed from base to edited, as [{ path, value }] for the server to apply.
// Objects are compared key by key; anything else (arrays included) as a whole.
function diffChanges(base, edited, path = [], changes = []) {
  if (edited === undefined) return changes;
  if (isPlainObject(base) && isPlainObject(edited)) {
    Object.keys(edited).forEach(key => diffChanges(base[key], edited[key], [...path, key], changes));
  } else if (path.length > 0 && !deepEqual(base, edited)) {
    changes.push({ path, value: edited });
  }
  return changes;
}

// Saves can be broadcast out of order: compare by the server's write time
function isOlder(character, than) {
  if (!character?.updated_at || !than?.updated_at) return false;
  return Date.parse(character.updated_at) < Date.parse(than.updated_at);
}

class CharacterSheet {
  constructor() {
    this.currentRoom = null;
    this.isHost = false;
    this.currentUser = null;
    this.characters = new Map(); // roomId + userId -> character data
    this.selectedCharacterId = null;
    this.collapsedSections = {}; // Track collapsed state per character: {characterId: {sectionName: true/false}}

    // The sheet on screen, or null:
    //   characterId
    //   draft: the data the sheet shows, with the user's "+"/"−"/portrait edits
    //          (typed values are copied in from the form when needed)
    //   base: the form's values when the sheet was opened from the saved version;
    //         a save sends only what differs from it
    //   updatedAt: updated_at of that saved version
    //   dirty: the user changed something since; editVersion counts the changes
    //   saving: a save is in flight; remoteChanged: someone else saved meanwhile
    this.sheet = null;
  }

  // ownCharacterId: for guests, the character their guest token owns
  init(room, isHost, currentUser, displayName, ownCharacterId = null) {
    this.currentRoom = room;
    this.isHost = isHost;
    this.currentUser = currentUser;
    this.displayName = displayName; // For anonymous users
    this.ownCharacterId = ownCharacterId;

    this.setupEventListeners();
    const charactersLoaded = this.loadCharacters();

    // Auto-create player character for authenticated non-host users
    if (!isHost && currentUser) {
      this.ensurePlayerCharacter();
    }

    // Guests get their character when they join; select it once loaded
    if (!isHost && !currentUser && ownCharacterId) {
      charactersLoaded.then(() => {
        if (!this.selectedCharacterId && this.characters.has(ownCharacterId)) {
          this.selectCharacter(ownCharacterId);
        }
      });
    }
  }

  isOwnCharacter(character) {
    if (this.currentUser) {
      return character.user_id === this.currentUser.id;
    }
    return this.ownCharacterId !== null && character.id === this.ownCharacterId;
  }

  // The page's own elements (tabs, sheet container) exist for the app's whole life: main.js
  // binds them once at start, so the tabs work before a room's state has arrived
  bindPageListeners() {
    if (!this.domListenersBound) {
      this.domListenersBound = true;

      document.getElementById('scenes-tab')?.addEventListener('click', () => {
        this.hideCharacters();
      });

      document.getElementById('characters-tab')?.addEventListener('click', () => {
        this.showCharacters();
      });

      // Any typing in an editable sheet is an unsaved change (the container outlives the sheets)
      const container = document.getElementById('character-sheet-container');
      const onEdit = (e) => {
        if (!this.sheet?.base) return; // read-only sheet
        if (e.target.matches('input, textarea, select') && !e.target.readOnly) {
          this.markEdited();
        }
      };
      container?.addEventListener('input', onEdit);
      container?.addEventListener('change', onEdit);

      // Closing or reloading the page would lose them
      window.addEventListener('beforeunload', (e) => {
        if (this.hasUnsavedChanges()) {
          e.preventDefault();
          e.returnValue = '';
        }
      });
    }
  }

  // init runs on every room:state (each join and each reconnect), listeners must not pile up
  setupEventListeners() {
    this.bindPageListeners();

    // Socket listeners: once per socket (guests get a new socket per join)
    if (this.listenersSocket === socketClient.socket) return;
    this.listenersSocket = socketClient.socket;

    // Socket event listeners for character updates
    socketClient.onCharacterCreated((data) => {
      if (data.character) {
        this.characters.set(data.character.id, data.character);
        this.renderCharacterList();
        
        // Update roomEditor with new character list
        const roomEditorInstance = window.__roomEditor || this.__roomEditor;
        if (roomEditorInstance && roomEditorInstance.currentRoom) {
          roomEditorInstance.setCharacters(this.characters);
        }
      }
    });

    socketClient.onCharacterUpdated((data) => {
      const incoming = data.character;
      if (!incoming) return;

      // Keep the newest version if broadcasts arrive out of order
      if (isOlder(incoming, this.characters.get(incoming.id))) return;
      this.characters.set(incoming.id, incoming);

      // Update the character list in case name changed
      this.renderCharacterList();

      // Update roomEditor with updated character list
      const roomEditorInstance = window.__roomEditor || this.__roomEditor;
      if (roomEditorInstance && roomEditorInstance.currentRoom) {
        roomEditorInstance.setCharacters(this.characters);
      }

      // The open sheet follows, unless that would throw away the user's edits
      this.refreshOpenSheet(incoming.id);
    });

    socketClient.onCharacterDeleted((data) => {
      if (data.characterId) {
        this.characters.delete(data.characterId);

        // Clear selection if deleted character was selected
        if (this.selectedCharacterId === data.characterId) {
          this.selectedCharacterId = null;
          this.sheet = null;
          document.getElementById('character-sheet-container').innerHTML = `<p class="placeholder">${esc(i18n.t('room.selectCharacter'))}</p>`;
        }
        
        this.renderCharacterList();
        
        // Update roomEditor
        const roomEditorInstance = window.__roomEditor || this.__roomEditor;
        if (roomEditorInstance && roomEditorInstance.currentRoom) {
          roomEditorInstance.setCharacters(this.characters);
        }
      }
    });
  }

  async loadCharacters() {
    try {
      const response = await api.getRoomCharacters(this.currentRoom.id);
      this.characters.clear();
      response.characters.forEach(char => {
        this.characters.set(char.id, char);
      });
      this.renderCharacterList();
      
      // Update roomEditor with characters (use global reference to avoid circular import)
      const roomEditorInstance = window.__roomEditor || this.__roomEditor;
      if (roomEditorInstance && roomEditorInstance.currentRoom) {
        roomEditorInstance.setCharacters(this.characters);
      }

      // After a reconnect the open sheet may have been saved by someone meanwhile
      if (this.sheet) {
        this.refreshOpenSheet(this.sheet.characterId);
      }
    } catch (error) {
      console.error('Failed to load characters:', error);
    }
  }

  async ensurePlayerCharacter() {
    try {
      const response = await api.getOrCreatePlayerCharacter(this.currentRoom.id);
      if (response.character) {
        this.characters.set(response.character.id, response.character);
        this.renderCharacterList();
        
        // Auto-select the player's character
        if (!this.selectedCharacterId) {
          this.selectCharacter(response.character.id);
        }
      }
    } catch (error) {
      console.error('Failed to ensure player character:', error);
    }
  }

  renderCharacterList() {
    // Called on every change to the room's characters: the party panel and the dice results'
    // buttons follow them (see playTools.js)
    document.dispatchEvent(new CustomEvent('charactersChanged'));

    const container = document.getElementById('character-list');
    if (!container) return;

    container.innerHTML = '';

    // Host sees all (players and NPCs); players see only their own
    const charactersToShow = Array.from(this.characters.values()).filter(char =>
      this.isHost || this.isOwnCharacter(char)
    );

    if (charactersToShow.length === 0) {
      const emptyMsg = document.createElement('p');
      emptyMsg.className = 'empty-message';
      emptyMsg.textContent = this.isHost 
        ? i18n.t('room.noCharactersYet') 
        : i18n.t('room.createYourCharacter');
      container.appendChild(emptyMsg);
      
      // Add Create NPC button for host even when no characters
      if (this.isHost) {
        const createNpcBtn = document.createElement('button');
        createNpcBtn.className = 'add-character-btn';
        createNpcBtn.textContent = '+ ' + i18n.t('room.createNPC');
        createNpcBtn.onclick = () => this.createNewNPC();
        container.appendChild(createNpcBtn);
        container.appendChild(this.importNpcButton());
      }
      return;
    }

    charactersToShow.forEach(char => {
      const charItem = document.createElement('div');
      charItem.className = 'character-list-item';
      if (this.selectedCharacterId === char.id) {
        charItem.classList.add('active');
      }

      const characterData = char.character_data || {};
      const name = characterData.investigatorInfo?.name || i18n.t('room.unnamedCharacter');
      const occupation = characterData.investigatorInfo?.occupation || '';
      const portrait = safeImageUrl(characterData.investigatorInfo?.portrait);
      const typeLabel = char.character_type === 'npc' ? ' (NPC)' : '';

      charItem.innerHTML = `
        <div class="character-avatar">
          ${portrait
            ? `<img src="${esc(portrait)}" alt="${esc(name)}" />`
            : '<div class="avatar-placeholder">👤</div>'}
        </div>
        <div class="character-info">
          <div class="character-name">${esc(name)}${typeLabel}</div>
          ${occupation ? `<div class="character-occupation">${esc(occupation)}</div>` : ''}
        </div>
      `;

      charItem.onclick = () => this.selectCharacter(char.id);
      container.appendChild(charItem);
    });

    // Add create NPC button for host
    if (this.isHost) {
      const createNpcBtn = document.createElement('button');
      createNpcBtn.className = 'add-character-btn';
      createNpcBtn.textContent = '+ ' + i18n.t('room.createNPC');
      createNpcBtn.onclick = () => this.createNewNPC();
      container.appendChild(createNpcBtn);
      container.appendChild(this.importNpcButton());
    }
  }

  // The host's: an NPC from a character file (see exportCharacter)
  importNpcButton() {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'add-character-btn import-npc-btn';
    button.textContent = i18n.t('room.importNpc');
    button.onclick = () => this.importCharacterFile(null);
    return button;
  }

  async createNewCharacter() {
    try {
      // Load template
      const template = await fetch('/character-template.json').then(r => r.json());
      
      // Set character name to username
      template.investigatorInfo.name = this.currentUser.username;
      
      const response = await api.createCharacter(this.currentRoom.id, template, 'player');
      this.characters.set(response.character.id, response.character);
      
      this.renderCharacterList();
      this.selectCharacter(response.character.id);
    } catch (error) {
      console.error('Failed to create character:', error);
      showMessage(i18n.t('messages.failedToCreateCharacter'), 'error');
    }
  }

  async createNewNPC() {
    // Prompt for custom NPC name
    const npcName = await promptDialog(i18n.t('messages.enterNPCName'), '', { maxLength: MAX_NPC_NAME_LENGTH });
    if (!npcName || !npcName.trim() || !this.currentRoom) {
      return; // User cancelled or entered empty name
    }

    try {
      // Load template
      const template = await fetch('/character-template.json').then(r => r.json());
      
      // Set custom NPC name
      template.investigatorInfo.name = npcName.trim();
      
      const response = await api.createCharacter(this.currentRoom.id, template, 'npc');
      this.characters.set(response.character.id, response.character);
      
      this.renderCharacterList();
      this.selectCharacter(response.character.id);
    } catch (error) {
      console.error('Failed to create NPC:', error);
      showMessage(i18n.t('messages.failedToCreateNPC'), 'error');
    }
  }

  async selectCharacter(characterId) {
    // Already open: re-opening would throw away the user's edits
    if (this.sheet?.characterId === characterId) return;

    if (this.hasUnsavedChanges()) {
      const sheet = this.sheet;
      if (!(await confirmDialog(i18n.t('room.unsavedChangesConfirm')))) return;
      // Meanwhile the sheet may have been saved, closed or replaced, or the character deleted
      if (this.sheet !== sheet || !this.characters.has(characterId)) return;
    }

    this.selectedCharacterId = characterId;
    this.renderCharacterList();
    this.openSheet(characterId);
  }

  hasUnsavedChanges() {
    return Boolean(this.sheet?.dirty);
  }

  canEditCharacter(character) {
    return this.isHost || this.isOwnCharacter(character);
  }

  // Shows the saved version of a character; any draft is dropped
  openSheet(characterId, { keepScroll = false } = {}) {
    const character = this.characters.get(characterId);
    if (!character) return;

    this.sheet = {
      characterId,
      draft: structuredClone(character.character_data || {}),
      base: null,
      updatedAt: character.updated_at,
      dirty: false,
      editVersion: 0,
      saving: false,
      remoteChanged: false
    };
    this.renderSheet({ keepScroll });

    // The form normalizes what it shows (numbers, half/fifth, defaults), so later
    // edits are compared with the untouched form, not with the raw saved data
    if (this.canEditCharacter(character)) {
      this.sheet.base = this.collectFormInto(structuredClone(this.sheet.draft));
      this.sheet.draft = structuredClone(this.sheet.base);
    }
  }

  markEdited() {
    if (!this.sheet) return;
    this.sheet.dirty = true;
    this.sheet.editVersion++;
  }

  // Before "+", "−" or a new portrait: keep what the user typed, then edit the draft
  editDraft(characterId) {
    const sheet = this.sheet;
    if (!sheet || sheet.characterId !== characterId || !sheet.base) return null;

    this.collectFormInto(sheet.draft);
    this.markEdited();
    return sheet.draft;
  }

  // A newer saved version of a character arrived (someone saved it, or we reconnected)
  refreshOpenSheet(characterId) {
    const sheet = this.sheet;
    if (!sheet || sheet.characterId !== characterId || sheet.saving) return;

    const character = this.characters.get(characterId);
    if (!character || character.updated_at === sheet.updatedAt) return; // already shown

    if (sheet.dirty) {
      // Keep the user's edits on screen; saving merges them with the other changes
      sheet.remoteChanged = true;
      this.showRemoteChangeNotice();
    } else {
      this.openSheet(characterId, { keepScroll: true });
    }
  }

  renderRemoteChangeNotice() {
    return `
      <div class="sheet-remote-notice">
        <span>${esc(i18n.t('room.remoteChangeNotice'))}</span>
        <button type="button" class="btn-small discard-draft-btn">${esc(i18n.t('room.discardMyChanges'))}</button>
      </div>
    `;
  }

  showRemoteChangeNotice() {
    const sheetEl = document.querySelector('#character-sheet-container .character-sheet');
    if (!sheetEl || sheetEl.querySelector('.sheet-remote-notice')) return;

    sheetEl.insertAdjacentHTML('afterbegin', this.renderRemoteChangeNotice());
    this.bindRemoteChangeNotice();
  }

  bindRemoteChangeNotice() {
    const button = document.querySelector('#character-sheet-container .discard-draft-btn');
    if (button && this.sheet) {
      const { characterId } = this.sheet;
      button.onclick = () => this.openSheet(characterId, { keepScroll: true });
    }
  }

  // Draws this.sheet.draft. keepScroll: stay where the user was (re-draws of the same sheet)
  renderSheet({ keepScroll = true } = {}) {
    const container = document.getElementById('character-sheet-container');
    const sheet = this.sheet;
    if (!container || !sheet) return;

    const character = this.characters.get(sheet.characterId);
    if (!character) return;

    const characterId = sheet.characterId;
    const scrollTop = container.scrollTop;
    const canEdit = this.canEditCharacter(character);
    const data = sheet.draft;
    const portrait = safeImageUrl(data.investigatorInfo?.portrait);

    // Only the host can rename characters: a player's name is their identity in the room
    const canEditName = this.isHost;

    container.innerHTML = `
      <div class="character-sheet">
        ${sheet.remoteChanged ? this.renderRemoteChangeNotice() : ''}
        <div class="character-header">
          <div class="portrait-upload">
            ${portrait
              ? `<img src="${esc(portrait)}" alt="${esc(i18n.t('room.portraitAlt'))}" class="character-portrait" />`
              : '<div class="portrait-placeholder">📷</div>'}
            ${canEdit ? `<button class="upload-portrait-btn">${esc(i18n.t('room.uploadPortrait'))}</button>` : ''}
          </div>
          <div class="character-basic-info">
            <input type="text" class="char-name-input" value="${esc(data.investigatorInfo?.name || '')}"
              placeholder="${i18n.t('room.characterName')}" ${!canEdit ? 'readonly' : (!canEditName ? 'readonly' : '')} />
            <div class="character-actions">
              ${canEdit ? '<button class="save-character-btn primary-btn">' + i18n.t('room.saveCharacter') + '</button>' : ''}
              ${this.isHost && isGuestCharacter(character) ? '<button class="release-character-btn secondary-btn" title="' + esc(i18n.t('room.releaseCharacterTitle')) + '">' + esc(i18n.t('room.releaseCharacter')) + '</button>' : ''}
              ${this.isHost ? '<button class="delete-character-btn secondary-btn">' + i18n.t('room.deleteCharacter') + '</button>' : ''}
            </div>
            <div class="character-file-actions">
              ${this.isHost ? `<button type="button" class="btn-small copy-character-btn">${esc(i18n.t('room.copyCharacter'))}</button>` : ''}
              <button type="button" class="btn-small export-character-btn">${esc(i18n.t('room.exportCharacter'))}</button>
              ${canEdit ? `<button type="button" class="btn-small import-character-btn">${esc(i18n.t('room.importCharacter'))}</button>` : ''}
              <button type="button" class="btn-small print-character-btn">${esc(i18n.t('room.printCharacter'))}</button>
            </div>
            <div class="char-info-grid">
              <div class="char-field">
                <label>${i18n.t('room.occupation')}</label>
                <input type="text" data-info="occupation" value="${esc(data.investigatorInfo?.occupation || '')}" ${canEdit ? '' : 'readonly'} />
              </div>
              <div class="char-field">
                <label>${i18n.t('room.age')}</label>
                <input type="number" data-info="age" value="${esc(data.investigatorInfo?.age || 0)}" ${canEdit ? '' : 'readonly'} />
              </div>
              <div class="char-field">
                <label>${i18n.t('room.sex')}</label>
                <input type="text" data-info="sex" value="${esc(data.investigatorInfo?.sex || '')}" ${canEdit ? '' : 'readonly'} />
              </div>
              <div class="char-field">
                <label>${i18n.t('room.residence')}</label>
                <input type="text" data-info="residence" value="${esc(data.investigatorInfo?.residence || '')}" ${canEdit ? '' : 'readonly'} />
              </div>
              <div class="char-field">
                <label>${i18n.t('room.birthplace')}</label>
                <input type="text" data-info="birthplace" value="${esc(data.investigatorInfo?.birthplace || '')}" ${canEdit ? '' : 'readonly'} />
              </div>
              ${this.isHost ? `
              <div class="char-field">
                <label>${i18n.t('room.status')}</label>
                <input type="text" data-info="status" value="${esc(sheetTerm('status', data.investigatorInfo?.status || 'alive'))}" />
              </div>
              ` : ''}
            </div>
          </div>
        </div>
        
        <div class="character-body">
          <div class="characteristics-section collapseable-section">
            <h3 class="collapseable-header">
              <span class="collapse-icon" aria-hidden="true">▼</span>
              ${i18n.t('room.characteristics')}
            </h3>
            <div class="characteristics-grid collapseable-content">
              ${this.renderCharacteristics(data.characteristics, canEdit)}
            </div>
          </div>

          <div class="derived-section collapseable-section">
            <h3 class="collapseable-header">
              <span class="collapse-icon" aria-hidden="true">▼</span>
              ${i18n.t('room.derivedAttributes')}
            </h3>
            <div class="derived-grid collapseable-content">
              ${this.renderDerivedAttributes(data.derivedAttributes, canEdit, data.conditions)}
            </div>
          </div>

          <div class="skills-section collapseable-section">
            <h3 class="collapseable-header">
              <span class="collapse-icon" aria-hidden="true">▼</span>
              ${i18n.t('room.skills')}
            </h3>
            <div class="skills-list collapseable-content">
              ${canEdit ? `
              <div class="skills-toolbar">
                <button type="button" class="btn-small develop-character-btn" title="${esc(i18n.t('room.developTitle'))}">${esc(i18n.t('room.develop'))}</button>
                <span class="skills-hint">${esc(i18n.t('room.developHint'))}</span>
              </div>` : ''}
              ${this.renderSkills(data.skills, canEdit)}
            </div>
          </div>

          <div class="combat-section collapseable-section">
            <h3 class="collapseable-header">
              <span class="collapse-icon" aria-hidden="true">▼</span>
              ${i18n.t('room.combat')}
            </h3>
            <div class="combat-content collapseable-content">
              ${this.renderCombat(data.combat, canEdit)}
            </div>
          </div>

          <div class="backstory-section collapseable-section">
            <h3 class="collapseable-header">
              <span class="collapse-icon" aria-hidden="true">▼</span>
              ${i18n.t('room.backstory')}
            </h3>
            <div class="backstory-content collapseable-content">
              ${this.renderBackstory(data.backstory, canEdit)}
            </div>
          </div>

          <div class="possessions-section collapseable-section">
            <h3 class="collapseable-header">
              <span class="collapse-icon" aria-hidden="true">▼</span>
              ${i18n.t('room.possessions')}
            </h3>
            <div class="possessions-content collapseable-content">
              ${this.renderPossessions(data.possessionsEquipment, canEdit)}
            </div>
          </div>

          <div class="investigators-section collapseable-section">
            <h3 class="collapseable-header">
              <span class="collapse-icon" aria-hidden="true">▼</span>
              ${i18n.t('room.fellowInvestigators')}
            </h3>
            <div class="investigators-content collapseable-content">
              ${this.renderFellowInvestigators(data.fellowInvestigators, canEdit)}
            </div>
          </div>

          <div class="encounters-section collapseable-section">
            <h3 class="collapseable-header">
              <span class="collapse-icon" aria-hidden="true">▼</span>
              ${i18n.t('room.encounters')}
            </h3>
            <div class="encounters-content collapseable-content">
              ${this.renderEncounters(data.encounters, canEdit)}
            </div>
          </div>

          <div class="phobias-section collapseable-section">
            <h3 class="collapseable-header">
              <span class="collapse-icon" aria-hidden="true">▼</span>
              ${i18n.t('room.phobiasManias')}
            </h3>
            <div class="phobias-content collapseable-content">
              ${this.renderPhobias(data.phobiasManias, canEdit)}
            </div>
          </div>

          <div class="notes-section collapseable-section">
            <h3 class="collapseable-header">
              <span class="collapse-icon" aria-hidden="true">▼</span>
              ${i18n.t('room.notes')}
            </h3>
            <div class="notes-content collapseable-content">
              ${this.renderNotes(data.notes, canEdit, this.isHost)}
            </div>
          </div>
        </div>
      </div>
    `;

    this.setupCollapseListeners();

    // A file of the sheet, and the sheet on paper
    container.querySelector('.export-character-btn')?.addEventListener('click', () => this.exportCharacter(characterId));
    container.querySelector('.print-character-btn')?.addEventListener('click', () => this.printCharacter());

    if (canEdit) {
      this.setupCharacterSheetListeners(characterId);
      this.bindRemoteChangeNotice();
      container.querySelector('.import-character-btn')?.addEventListener('click', () => this.importCharacterFile(characterId));
      container.querySelector('.develop-character-btn')?.addEventListener('click', () => this.developCharacter(characterId));
      container.querySelector('.copy-character-btn')?.addEventListener('click', () => this.copyOrMoveCharacter(characterId));
    }

    container.scrollTop = keepScroll ? scrollTop : 0;
  }

  setupCollapseListeners() {
    const collapseHeaders = document.querySelectorAll('.collapseable-header');
    collapseHeaders.forEach(header => {
      // A section's heading folds it, by click and from the keyboard (Enter, Space)
      header.setAttribute('role', 'button');
      header.setAttribute('tabindex', '0');
      header.setAttribute('aria-expanded', 'true');
      header.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          header.click();
        }
      });
      header.addEventListener('click', () => {
        const section = header.closest('.collapseable-section');
        const content = section.querySelector('.collapseable-content');
        const icon = header.querySelector('.collapse-icon');
        
        // Get section name from class
        const sectionName = section.className.split(' ').find(cls => cls.endsWith('-section'));
        
        if (content.style.display === 'none') {
          content.style.display = '';
          icon.textContent = '▼';
          header.setAttribute('aria-expanded', 'true');
          // Save state: section is expanded
          if (this.selectedCharacterId && sectionName) {
            if (!this.collapsedSections[this.selectedCharacterId]) {
              this.collapsedSections[this.selectedCharacterId] = {};
            }
            this.collapsedSections[this.selectedCharacterId][sectionName] = false;
          }
        } else {
          content.style.display = 'none';
          icon.textContent = '▶';
          header.setAttribute('aria-expanded', 'false');
          // Save state: section is collapsed
          if (this.selectedCharacterId && sectionName) {
            if (!this.collapsedSections[this.selectedCharacterId]) {
              this.collapsedSections[this.selectedCharacterId] = {};
            }
            this.collapsedSections[this.selectedCharacterId][sectionName] = true;
          }
        }
      });
    });
    
    // Restore collapsed state after listeners are set up
    this.restoreCollapsedState();
  }

  restoreCollapsedState() {
    if (!this.selectedCharacterId) return;
    
    const savedState = this.collapsedSections[this.selectedCharacterId];
    if (!savedState) return;
    
    // Apply saved collapsed state to each section
    Object.entries(savedState).forEach(([sectionName, isCollapsed]) => {
      const section = document.querySelector(`.${sectionName}`);
      if (!section) return;
      
      const content = section.querySelector('.collapseable-content');
      const icon = section.querySelector('.collapse-icon');
      
      if (content && icon) {
        if (isCollapsed) {
          content.style.display = 'none';
          icon.textContent = '▶';
        } else {
          content.style.display = '';
          icon.textContent = '▼';
        }
        section.querySelector('.collapseable-header')?.setAttribute('aria-expanded', String(!isCollapsed));
      }
    });
  }

  setupCharacterSheetListeners(characterId) {
    // Portrait upload
    const portraitBtn = document.querySelector('.upload-portrait-btn');
    if (portraitBtn) {
      portraitBtn.onclick = () => this.uploadPortrait(characterId);
    }

    // Save button
    const saveBtn = document.querySelector('.save-character-btn');
    if (saveBtn) {
      saveBtn.onclick = () => this.saveCharacter(characterId);
    }

    // Release a guest's character to another device (host only)
    const releaseBtn = document.querySelector('.release-character-btn');
    if (releaseBtn) {
      releaseBtn.onclick = () => this.releaseCharacter(characterId);
    }

    // Delete button (host only)
    const deleteBtn = document.querySelector('.delete-character-btn');
    if (deleteBtn) {
      deleteBtn.onclick = () => this.deleteCharacter(characterId);
    }

    // Auto-update half and fifth values when characteristic value changes
    const charInputs = document.querySelectorAll('input[data-char][data-field="value"]');
    charInputs.forEach(input => {
      input.addEventListener('input', (e) => {
        const value = parseInt(e.target.value) || 0;
        const half = Math.floor(value / 2);
        const fifth = Math.floor(value / 5);
        
        // Find the parent characteristic-item and update the readonly inputs
        const charItem = e.target.closest('.characteristic-item');
        if (charItem) {
          const halfInput = charItem.querySelector('input[data-field="half"]');
          const fifthInput = charItem.querySelector('input[data-field="fifth"]');
          if (halfInput) halfInput.value = half;
          if (fifthInput) fifthInput.value = fifth;
        }
      });
    });

    // Auto-update half and fifth values when skill value changes
    const skillInputs = document.querySelectorAll('input[data-skill][data-field="value"]');
    skillInputs.forEach(input => {
      input.addEventListener('input', (e) => {
        const value = parseInt(e.target.value) || 0;
        const half = Math.floor(value / 2);
        const fifth = Math.floor(value / 5);
        
        // Find the parent skill-item and update the readonly half and fifth inputs
        const skillItem = e.target.closest('.skill-item');
        if (skillItem) {
          const halfInput = skillItem.querySelector('input[data-field="half"]');
          const fifthInput = skillItem.querySelector('input[data-field="fifth"]');
          if (halfInput) halfInput.value = half;
          if (fifthInput) fifthInput.value = fifth;
        }
      });
    });

    // Checks: a characteristic's, a skill's, Sanity's or Luck's name rolls d100 against it
    document.querySelectorAll('#character-sheet-container .roll-btn').forEach(button => {
      button.onclick = () => this.rollFromSheet(characterId, button);
    });

    // A weapon's damage, with the character's damage bonus
    document.querySelectorAll('#character-sheet-container .roll-damage-btn').forEach(button => {
      button.onclick = () => this.rollDamage(button);
    });

    // Derived values follow the characteristics (hit points, magic, Sanity, movement, build,
    // damage bonus, Dodge, own language), as long as they still are what those gave
    this.sheet.derivedBasis = this.currentDerivedValues();
    const followInputs = [
      ...document.querySelectorAll('#character-sheet-container input[data-char][data-field="value"]'),
      document.querySelector('#character-sheet-container input[data-info="age"]'),
      this.skillValueInput(skillKey(this.sheet.draft.skills, 'cthulhuMythos'))
    ].filter(Boolean);
    followInputs.forEach(input => input.addEventListener('input', () => this.followDerivedValues()));

    // Add skill buttons
    const addSkillBtns = document.querySelectorAll('.add-skill-btn');
    addSkillBtns.forEach(btn => {
      btn.onclick = (e) => {
        const skillName = e.target.dataset.skill;
        this.addSkillToArray(characterId, skillName);
      };
    });

    // Remove skill buttons
    const removeSkillBtns = document.querySelectorAll('.remove-skill-btn');
    removeSkillBtns.forEach(btn => {
      btn.onclick = (e) => {
        const skillName = e.target.dataset.skill;
        const index = parseInt(e.target.dataset.index);
        this.removeSkillFromArray(characterId, skillName, index);
      };
    });

    // Add weapon button
    const addWeaponBtn = document.querySelector('.add-weapon-btn');
    if (addWeaponBtn) {
      addWeaponBtn.onclick = () => this.addWeapon(characterId);
    }

    // Remove weapon buttons
    const removeWeaponBtns = document.querySelectorAll('.remove-weapon-btn');
    removeWeaponBtns.forEach(btn => {
      btn.onclick = (e) => {
        const index = parseInt(e.target.dataset.index);
        this.removeWeapon(characterId, index);
      };
    });

    // Add gear button
    const addGearBtn = document.querySelector('.add-gear-btn');
    if (addGearBtn) {
      addGearBtn.onclick = () => this.addGear(characterId);
    }

    // Remove gear buttons
    const removeGearBtns = document.querySelectorAll('.remove-gear-btn');
    removeGearBtns.forEach(btn => {
      btn.onclick = (e) => {
        const index = parseInt(e.target.dataset.index);
        this.removeGear(characterId, index);
      };
    });

    // Add investigator button
    const addInvestigatorBtn = document.querySelector('.add-investigator-btn');
    if (addInvestigatorBtn) {
      addInvestigatorBtn.onclick = () => this.addInvestigator(characterId);
    }

    // Remove investigator buttons
    const removeInvestigatorBtns = document.querySelectorAll('.remove-investigator-btn');
    removeInvestigatorBtns.forEach(btn => {
      btn.onclick = (e) => {
        const index = parseInt(e.target.dataset.index);
        this.removeInvestigator(characterId, index);
      };
    });

    // Add encounter button
    const addEncounterBtn = document.querySelector('.add-encounter-btn');
    if (addEncounterBtn) {
      addEncounterBtn.onclick = () => this.addEncounter(characterId);
    }

    // Remove encounter buttons
    const removeEncounterBtns = document.querySelectorAll('.remove-encounter-btn');
    removeEncounterBtns.forEach(btn => {
      btn.onclick = (e) => {
        const index = parseInt(e.target.dataset.index);
        this.removeEncounter(characterId, index);
      };
    });
  }

  // The value field of a simple skill on the open sheet, or null
  skillValueInput(rawSkillName, index = null) {
    if (!rawSkillName) return null;
    const container = document.getElementById('character-sheet-container');
    const name = CSS.escape(rawSkillName);
    return index === null
      ? container?.querySelector(`.skill-item:not(.skill-array-item) input[data-skill="${name}"][data-field="value"]`) || null
      : container?.querySelector(`.skill-array-item input[data-skill="${name}"][data-index="${index}"][data-field="value"]`) || null;
  }

  // What the characteristics on the form give (see characterRules.js)
  currentDerivedValues() {
    const container = document.getElementById('character-sheet-container');
    const number = (input) => parseInt(input?.value) || 0;
    const char = (name) => number(container.querySelector(`input[data-char="${name}"][data-field="value"]`));
    return derivedValues({
      str: char('strength'),
      con: char('constitution'),
      siz: char('size'),
      dex: char('dexterity'),
      pow: char('power'),
      edu: char('education'),
      age: number(container.querySelector('input[data-info="age"]')),
      mythos: number(this.skillValueInput(skillKey(this.sheet?.draft.skills, 'cthulhuMythos')))
    });
  }

  // A characteristic, the age or Cthulhu Mythos changed: each derived value that still is what
  // the old values gave takes the new one; one changed by hand (wounds, lost Sanity, a Keeper's
  // ruling) stays. Dodge and the own language also follow while they are still 0.
  followDerivedValues() {
    const sheet = this.sheet;
    const container = document.getElementById('character-sheet-container');
    if (!sheet?.base || !container) return;

    const before = sheet.derivedBasis;
    const after = this.currentDerivedValues();
    sheet.derivedBasis = after;
    if (!before) return;

    const follow = (input, oldValue, newValue, { whileZero = false, same = (a, b) => a === b } = {}) => {
      if (!input || String(oldValue) === String(newValue) && !whileZero) return;
      const current = input.value.trim();
      if (same(current, String(oldValue)) || (whileZero && (current === '' || current === '0'))) {
        input.value = newValue;
      }
    };
    const field = (name) => container.querySelector(`[data-derived="${name}"]`);

    follow(field('hp-max'), before.hitPoints, after.hitPoints);
    follow(field('hp-current'), before.hitPoints, after.hitPoints);
    follow(field('mp-max'), before.magicPoints, after.magicPoints);
    follow(field('mp-current'), before.magicPoints, after.magicPoints);
    follow(field('sanity-current'), before.startingSanity, after.startingSanity);
    follow(field('sanity-max'), before.maxSanity, after.maxSanity);
    follow(field('movement'), before.movementRate, after.movementRate);
    follow(field('build'), before.build, after.build);
    follow(field('damage-bonus'), before.damageBonus, localizeDice(after.damageBonus), {
      same: (a, b) => normalizeDamageBonus(a) === normalizeDamageBonus(b)
    });

    // Starting Sanity is not a field: it lives in the sheet's data and its note
    const sanity = sheet.draft.derivedAttributes?.sanityPoints;
    if (sanity && Number(sanity.startingValue) === before.startingSanity && before.startingSanity !== after.startingSanity) {
      sanity.startingValue = after.startingSanity;
      const note = container.querySelector('[data-derived-note="starting-sanity"]');
      if (note) note.textContent = i18n.t('room.startingSanity', { value: after.startingSanity });
    }

    // Skills whose starting value is a characteristic's
    for (const [id, oldValue, newValue] of [['dodge', before.dodge, after.dodge], ['languageOwn', before.languageOwn, after.languageOwn]]) {
      const input = this.skillValueInput(skillKey(sheet.draft.skills, id));
      const valueBefore = input?.value;
      follow(input, oldValue, newValue, { whileZero: true });
      if (input && input.value !== valueBefore) input.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }

  async uploadPortrait(characterId) {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = ROOM_IMAGE_TYPES;

    input.onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;

      if (file.size > 5 * 1024 * 1024) {
        showMessage(i18n.t('messages.fileTooLarge', { size: 5 }), 'error');
        return;
      }

      if (!isRoomImageType(file)) {
        showMessage(i18n.t('messages.invalidFileType'), 'error');
        return;
      }

      if (!this.currentRoom) return;

      try {
        // The file goes to the server; the sheet keeps its address
        const { url } = await api.uploadPortrait(this.currentRoom.id, characterId, file);

        // The portrait is saved with the rest of the sheet (if it is still open)
        const data = this.editDraft(characterId);
        if (!data) return;

        if (!data.investigatorInfo) data.investigatorInfo = {};
        data.investigatorInfo.portrait = url;
        this.renderSheet();
      } catch (error) {
        console.error('Failed to upload portrait:', error);
        showMessage(uploadErrorMessage(error), 'error');
      }
    };

    input.click();
  }

  // A guest's character is theirs on one browser. When the guest asks (a new phone, another
  // computer), the host lets them take it there for an hour, with the room's key and the same
  // nickname; the browser that had it is then out.
  async releaseCharacter(characterId) {
    const character = this.characters.get(characterId);
    if (!character) return;

    const name = character.character_data?.investigatorInfo?.name || i18n.t('room.unnamedCharacter');
    const room = this.currentRoom;
    if (!(await confirmDialog(i18n.t('messages.confirmReleaseCharacter', { name }))) || this.currentRoom !== room) return;

    try {
      const { reclaimUntil } = await api.releaseCharacter(room.id, characterId);
      const time = new Date(reclaimUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      // The host passes this on to the player: it stays until read
      await noticeDialog(i18n.t('messages.characterReleased', { name, time }));
    } catch (error) {
      console.error('Failed to release character:', error);
      showMessage(error.message || i18n.t('messages.failedToReleaseCharacter'), 'error');
    }
  }

  async deleteCharacter(characterId) {
    const character = Array.from(this.characters.values()).find(c => c.id === characterId);
    if (!character) return;

    const characterName = character.character_data?.investigatorInfo?.name || i18n.t('room.unnamedCharacter');
    const room = this.currentRoom;
    if (!(await confirmDialog(i18n.t('messages.confirmDeleteCharacter', { name: characterName }), { danger: true }))) {
      return;
    }
    // Meanwhile the page may have left the room, or the character may be gone
    if (this.currentRoom !== room || !this.characters.has(characterId)) return;

    try {
      await api.deleteCharacter(this.currentRoom.id, characterId);
      
      // Remove from local state
      this.characters.delete(characterId);
      
      // Clear selection if deleted character was selected
      if (this.selectedCharacterId === characterId) {
        this.selectedCharacterId = null;
        this.sheet = null;
        document.getElementById('character-sheet-container').innerHTML = '<p class="placeholder">' + esc(i18n.t('room.selectCharacter')) + '</p>';
      }
      
      this.renderCharacterList();
      
      // Update roomEditor
      const roomEditorInstance = window.__roomEditor || this.__roomEditor;
      if (roomEditorInstance && roomEditorInstance.currentRoom) {
        roomEditorInstance.setCharacters(this.characters);
      }
      
      // Server will broadcast character:deleted event to all users
    } catch (error) {
      console.error('Failed to delete character:', error);
      showMessage(i18n.t('messages.failedToDeleteCharacter'), 'error');
    }
  }

  async saveCharacter(characterId) {
    const sheet = this.sheet;
    if (!sheet || sheet.characterId !== characterId || !sheet.base || sheet.saving) return;

    this.collectFormInto(sheet.draft);
    const changes = diffChanges(sheet.base, sheet.draft);

    if (changes.length === 0) {
      // Nothing of ours to save: show the latest saved version
      this.openSheet(characterId, { keepScroll: true });
      this.flashSaved();
      return;
    }

    const sentDraft = structuredClone(sheet.draft);
    const sentVersion = sheet.editVersion;
    sheet.saving = true;
    this.setSaveButtonBusy(true);

    try {
      // Only our changes go to the server, which applies them to the latest saved sheet
      const response = await api.updateCharacterChanges(this.currentRoom.id, characterId, changes);
      const saved = response.character;

      // A broadcast that arrived during the save may be newer than this response
      if (saved && !isOlder(saved, this.characters.get(saved.id))) {
        this.characters.set(saved.id, saved);
      }
      this.renderCharacterList();
      const roomEditorInstance = window.__roomEditor || this.__roomEditor;
      if (roomEditorInstance && roomEditorInstance.currentRoom) {
        roomEditorInstance.setCharacters(this.characters);
      }

      if (this.sheet !== sheet) return; // the user has moved on
      sheet.saving = false;

      if (sheet.editVersion === sentVersion) {
        // Show the saved sheet: ours and everyone else's changes
        this.openSheet(characterId, { keepScroll: true });
        this.flashSaved();
      } else {
        // The user kept editing during the save: those edits stay on screen for the next save
        sheet.base = sentDraft;
        sheet.updatedAt = saved?.updated_at ?? sheet.updatedAt;
        this.setSaveButtonBusy(false);
      }
    } catch (error) {
      console.error('Failed to save character:', error);
      if (this.sheet === sheet) {
        sheet.saving = false;
        this.setSaveButtonBusy(false);
      }
      showMessage(i18n.t('messages.failedToSaveCharacter'), 'error');
    }
  }

  setSaveButtonBusy(busy) {
    const button = document.querySelector('#character-sheet-container .save-character-btn');
    if (!button) return;
    button.disabled = busy;
    button.textContent = i18n.t(busy ? 'room.savingCharacter' : 'room.saveCharacter');
  }

  flashSaved() {
    const button = document.querySelector('#character-sheet-container .save-character-btn');
    if (!button) return;
    button.textContent = i18n.t('room.sheetSaved');
    setTimeout(() => {
      if (button.isConnected && !button.disabled) button.textContent = i18n.t('room.saveCharacter');
    }, 1500);
  }

  // Entering a room, before its state arrives: it opens on its scenes, and nothing of
  // the previous room's characters is shown
  showLoading() {
    this.hideCharacters();

    const list = document.getElementById('character-list');
    if (list) list.innerHTML = `<p class="placeholder">${esc(i18n.t('room.loadingRoom'))}</p>`;

    const container = document.getElementById('character-sheet-container');
    if (container) container.innerHTML = `<p class="placeholder">${esc(i18n.t('room.selectCharacter'))}</p>`;
  }

  showCharacters() {
    showRoomTab('characters');
  }

  hideCharacters() {
    showRoomTab('scenes');
  }

  cleanup() {
    this.currentRoom = null;
    this.characters.clear();
    this.selectedCharacterId = null;
    this.sheet = null;
  }
}

// Parts of the sheet kept in their own files: its sections as HTML, editing and reading the form,
// rolls, and development, character files, printing, copying and moving
Object.assign(CharacterSheet.prototype, characterSheetSections, characterSheetForm, characterSheetRolls, characterSheetTools);

export const characterSheet = new CharacterSheet();
