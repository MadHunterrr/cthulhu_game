// Character Sheet Module - Handles player character cards
import { api } from './api.js';
import { i18n } from './i18n.js';
import { socket as socketClient } from './socket.js';
import { escapeHtml as esc, safeImageUrl, ROOM_IMAGE_TYPES, isRoomImageType, uploadErrorMessage } from './utils.js';
import { showMessage, confirmDialog, promptDialog, noticeDialog, openDialog } from './dialogs.js';
import { sheetTerm, skillKey } from './sheetTerms.js';
import { checkLabel, hiddenRollChosen, localizeDice } from './rolls.js';
import { derivedValues, normalizeDamageBonus, expandDamageBonus } from './characterRules.js';

const MAX_NPC_NAME_LENGTH = 100;

// A label that rolls a check when the sheet's reader may roll for the character, plain text
// otherwise. data-roll-*: what to check (see rollFromSheet)
const rollLabel = (canRoll, text, attributes, tag = 'label') => canRoll
  ? `<button type="button" class="roll-btn" ${attributes} title="${esc(i18n.t('dice.rollCheckTitle'))}">${text}</button>`
  : `<${tag}>${text}</${tag}>`;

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
    }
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
              <span class="collapse-icon">▼</span>
              ${i18n.t('room.characteristics')}
            </h3>
            <div class="characteristics-grid collapseable-content">
              ${this.renderCharacteristics(data.characteristics, canEdit)}
            </div>
          </div>

          <div class="derived-section collapseable-section">
            <h3 class="collapseable-header">
              <span class="collapse-icon">▼</span>
              ${i18n.t('room.derivedAttributes')}
            </h3>
            <div class="derived-grid collapseable-content">
              ${this.renderDerivedAttributes(data.derivedAttributes, canEdit)}
            </div>
          </div>

          <div class="skills-section collapseable-section">
            <h3 class="collapseable-header">
              <span class="collapse-icon">▼</span>
              ${i18n.t('room.skills')}
            </h3>
            <div class="skills-list collapseable-content">
              ${this.renderSkills(data.skills, canEdit)}
            </div>
          </div>

          <div class="combat-section collapseable-section">
            <h3 class="collapseable-header">
              <span class="collapse-icon">▼</span>
              ${i18n.t('room.combat')}
            </h3>
            <div class="combat-content collapseable-content">
              ${this.renderCombat(data.combat, canEdit)}
            </div>
          </div>

          <div class="backstory-section collapseable-section">
            <h3 class="collapseable-header">
              <span class="collapse-icon">▼</span>
              ${i18n.t('room.backstory')}
            </h3>
            <div class="backstory-content collapseable-content">
              ${this.renderBackstory(data.backstory, canEdit)}
            </div>
          </div>

          <div class="possessions-section collapseable-section">
            <h3 class="collapseable-header">
              <span class="collapse-icon">▼</span>
              ${i18n.t('room.possessions')}
            </h3>
            <div class="possessions-content collapseable-content">
              ${this.renderPossessions(data.possessionsEquipment, canEdit)}
            </div>
          </div>

          <div class="investigators-section collapseable-section">
            <h3 class="collapseable-header">
              <span class="collapse-icon">▼</span>
              ${i18n.t('room.fellowInvestigators')}
            </h3>
            <div class="investigators-content collapseable-content">
              ${this.renderFellowInvestigators(data.fellowInvestigators, canEdit)}
            </div>
          </div>

          <div class="encounters-section collapseable-section">
            <h3 class="collapseable-header">
              <span class="collapse-icon">▼</span>
              ${i18n.t('room.encounters')}
            </h3>
            <div class="encounters-content collapseable-content">
              ${this.renderEncounters(data.encounters, canEdit)}
            </div>
          </div>

          <div class="phobias-section collapseable-section">
            <h3 class="collapseable-header">
              <span class="collapse-icon">▼</span>
              ${i18n.t('room.phobiasManias')}
            </h3>
            <div class="phobias-content collapseable-content">
              ${this.renderPhobias(data.phobiasManias, canEdit)}
            </div>
          </div>

          <div class="notes-section collapseable-section">
            <h3 class="collapseable-header">
              <span class="collapse-icon">▼</span>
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

    if (canEdit) {
      this.setupCharacterSheetListeners(characterId);
      this.bindRemoteChangeNotice();
    }

    container.scrollTop = keepScroll ? scrollTop : 0;
  }

  // canEdit: the reader may also roll checks for the character (its owner, or the host)
  renderCharacteristics(characteristics = {}, canEdit) {
    const chars = ['strength', 'constitution', 'size', 'dexterity', 'appearance', 'intelligence', 'power', 'education'];
    return chars.map(char => {
      const charData = characteristics[char] || { value: 50, half: 25, fifth: 10 };
      const half = charData.half || Math.floor((charData.value || 50) / 2);
      const fifth = charData.fifth || Math.floor((charData.value || 50) / 5);
      return `
        <div class="characteristic-item">
          ${rollLabel(canEdit, esc(i18n.t(`room.char_${char}`)), `data-roll-kind="characteristic" data-roll-label="${char}"`)}
          <input type="number" data-char="${char}" data-field="value" value="${esc(charData.value || 50)}" ${canEdit ? '' : 'readonly'} />
          <input type="number" data-char="${char}" data-field="half" value="${esc(half)}" readonly />
          <input type="number" data-char="${char}" data-field="fifth" value="${esc(fifth)}" readonly />
        </div>
      `;
    }).join('');
  }

  renderDerivedAttributes(derived = {}, canEdit) {
    const hp = derived.hitPoints || { current: 10, maximum: 10 };
    const sanity = derived.sanityPoints || { current: 50, maximum: 99, startingValue: 50 };
    const mp = derived.magicPoints || { current: 10, maximum: 10 };
    const luck = derived.luck || { current: 50, maximum: 50 };

    return `
      <div class="derived-item">
        <label>${i18n.t('room.hitPoints')}</label>
        <input type="number" data-derived="hp-current" value="${esc(hp.current)}" ${canEdit ? '' : 'readonly'} />
        <span>/</span>
        <input type="number" data-derived="hp-max" value="${esc(hp.maximum)}" ${canEdit ? '' : 'readonly'} />
      </div>
      <div class="derived-item">
        ${rollLabel(canEdit, esc(i18n.t('room.sanity')), 'data-roll-kind="sanity"')}
        <input type="number" data-derived="sanity-current" value="${esc(sanity.current)}" ${canEdit ? '' : 'readonly'} />
        <span>/</span>
        <input type="number" data-derived="sanity-max" value="${esc(sanity.maximum)}" ${canEdit ? '' : 'readonly'} />
        <span class="derived-note" data-derived-note="starting-sanity">${esc(i18n.t('room.startingSanity', { value: sanity.startingValue }))}</span>
      </div>
      <div class="derived-item">
        <label>${i18n.t('room.magic')}</label>
        <input type="number" data-derived="mp-current" value="${esc(mp.current)}" ${canEdit ? '' : 'readonly'} />
        <span>/</span>
        <input type="number" data-derived="mp-max" value="${esc(mp.maximum)}" ${canEdit ? '' : 'readonly'} />
      </div>
      <div class="derived-item">
        ${rollLabel(canEdit, esc(i18n.t('room.luck')), 'data-roll-kind="luck"')}
        <input type="number" data-derived="luck-current" value="${esc(luck.current)}" ${canEdit ? '' : 'readonly'} />
        <span>/</span>
        <input type="number" data-derived="luck-max" value="${esc(luck.maximum)}" ${canEdit ? '' : 'readonly'} />
      </div>
      <div class="derived-item">
        <label>${i18n.t('room.movementRate')}</label>
        <input type="number" data-derived="movement" value="${esc(derived.movementRate || 8)}" ${canEdit ? '' : 'readonly'} />
      </div>
      <div class="derived-item">
        <label>${i18n.t('room.build')}</label>
        <input type="number" data-derived="build" value="${esc(derived.build || 0)}" ${canEdit ? '' : 'readonly'} />
      </div>
      <div class="derived-item">
        <label>${i18n.t('room.damageBonus')}</label>
        <input type="text" data-derived="damage-bonus" value="${esc(derived.damageBonus || '0')}" ${canEdit ? '' : 'readonly'} />
      </div>
      ${canEdit ? `<p class="derived-hint">${esc(i18n.t('room.derivedHint'))}</p>` : ''}
    `;
  }

  renderSkills(skills = {}, canEdit) {
    // Skills read in the interface's language (see sheetTerms.js), sorted as they read
    const skillEntries = Object.entries(skills)
      .map(([rawSkillName, skillData]) => ({ rawSkillName, skillData, shownName: sheetTerm('skill', rawSkillName) }));
    skillEntries.sort((a, b) => a.shownName.localeCompare(b.shownName));

    return skillEntries.map(({ rawSkillName, skillData, shownName }) => {
      // Skill names are object keys from the character data, so escape them too
      const skillName = esc(rawSkillName);
      const label = esc(shownName);

      // Handle array skills (like artCraft, fighting, firearms, etc.)
      if (Array.isArray(skillData)) {
        const skillsHtml = skillData.map((skill, index) => {
          const specialty = skill.specialty || skill.language || '';
          const half = skill.half || Math.floor(skill.value / 2);
          const fifth = skill.fifth || Math.floor(skill.value / 5);
          return `
            <div class="skill-item skill-array-item" data-skill-array="${skillName}" data-index="${index}">
              <div class="skill-checkbox-group">
                <input type="checkbox" data-skill="${skillName}" data-index="${index}" data-field="checked"
                  ${skill.checked ? 'checked' : ''} ${canEdit ? '' : 'disabled'} />
                ${canEdit ? `<button class="remove-skill-btn" data-skill="${skillName}" data-index="${index}">−</button>` : ''}
              </div>
              ${rollLabel(canEdit, `${label}:`, `data-roll-kind="skill" data-roll-label="${skillName}" data-roll-index="${index}"`)}
              <input type="text" class="skill-specialty" data-skill="${skillName}" data-index="${index}" data-field="specialty"
                value="${esc(sheetTerm('specialty', specialty))}" placeholder="${i18n.t('room.specialtyName')}" ${canEdit ? '' : 'readonly'} />
              <div class="skill-values">
                <input type="number" data-skill="${skillName}" data-index="${index}" data-field="value"
                  value="${esc(skill.value || 0)}" ${canEdit ? '' : 'readonly'} />
                <input type="number" data-skill="${skillName}" data-index="${index}" data-field="half"
                  value="${esc(half)}" readonly />
                <input type="number" data-skill="${skillName}" data-index="${index}" data-field="fifth"
                  value="${esc(fifth)}" readonly />
              </div>
            </div>
          `;
        }).join('');

        return `
          <div class="skill-array-group">
            ${skillsHtml}
            ${canEdit ? `<button class="add-skill-btn" data-skill="${skillName}">+ ${i18n.t('room.addSkill')} ${label}</button>` : ''}
          </div>
        `;
      }

      // Handle simple skills
      const half = skillData.half || Math.floor(skillData.value / 2);
      const fifth = skillData.fifth || Math.floor(skillData.value / 5);
      return `
        <div class="skill-item">
          <input type="checkbox" data-skill="${skillName}" data-field="checked"
            ${skillData.checked ? 'checked' : ''} ${canEdit ? '' : 'disabled'} />
          ${rollLabel(canEdit, label, `data-roll-kind="skill" data-roll-label="${skillName}"`)}
          <div class="skill-values">
            <input type="number" data-skill="${skillName}" data-field="value"
              value="${esc(skillData.value || 0)}" ${canEdit ? '' : 'readonly'} />
            <input type="number" data-skill="${skillName}" data-field="half"
              value="${esc(half)}" readonly />
            <input type="number" data-skill="${skillName}" data-field="fifth"
              value="${esc(fifth)}" readonly />
          </div>
        </div>
      `;
    }).join('');
  }

  renderCombat(combat = {}, canEdit) {
    const weapons = combat.weapons || [];
    return `
      <div class="combat-weapons">
        <h4>${i18n.t('room.weapons')}</h4>
        <div class="weapon-table">
        <div class="weapon-header">
          <span>${i18n.t('room.weaponName')}</span>
          <span>${i18n.t('room.weaponSkill')}</span>
          <span>${i18n.t('room.weaponDamage')}</span>
          <span>${i18n.t('room.weaponRange')}</span>
          <span>${i18n.t('room.weaponAttacks')}</span>
          <span>${i18n.t('room.weaponAmmo')}</span>
          <span>${i18n.t('room.weaponMalfunction')}</span>
          ${canEdit ? '<span></span>' : ''}
        </div>
        ${weapons.map((weapon, index) => `
          <div class="weapon-item">
            <input type="text" data-combat="weapon-name" data-index="${index}" value="${esc(sheetTerm('weapon', weapon.name || ''))}" placeholder="${i18n.t('room.weaponPlaceholder')}" ${canEdit ? '' : 'readonly'} />
            <input type="text" data-combat="weapon-skill" data-index="${index}" value="${esc(sheetTerm('weaponSkill', weapon.skill || ''))}" placeholder="${i18n.t('room.skillPlaceholder')}" ${canEdit ? '' : 'readonly'} />
            <div class="weapon-damage">
              <input type="text" data-combat="weapon-damage" data-index="${index}" value="${esc(sheetTerm('damage', weapon.damage || ''))}" placeholder="${i18n.t('room.damagePlaceholder')}" ${canEdit ? '' : 'readonly'} />
              ${canEdit ? `<button type="button" class="roll-damage-btn" data-index="${index}" title="${esc(i18n.t('dice.rollDamageTitle'))}" aria-label="${esc(i18n.t('dice.rollDamageTitle'))}">🎲</button>` : ''}
            </div>
            <input type="text" data-combat="weapon-range" data-index="${index}" value="${esc(weapon.range || '')}" placeholder="${i18n.t('room.rangePlaceholder')}" ${canEdit ? '' : 'readonly'} />
            <input type="number" data-combat="weapon-attacks" data-index="${index}" value="${esc(weapon.attacks || 1)}" placeholder="${i18n.t('room.attacksPlaceholder')}" ${canEdit ? '' : 'readonly'} />
            <input type="text" data-combat="weapon-ammo" data-index="${index}" value="${esc(weapon.ammo || '')}" placeholder="${i18n.t('room.ammoPlaceholder')}" ${canEdit ? '' : 'readonly'} />
            <input type="text" data-combat="weapon-malfunction" data-index="${index}" value="${esc(weapon.malfunction || '')}" placeholder="${i18n.t('room.malfunctionPlaceholder')}" ${canEdit ? '' : 'readonly'} />
            ${canEdit ? `<button class="remove-weapon-btn" data-index="${index}">−</button>` : ''}
          </div>
        `).join('')}
        </div>
        ${canEdit ? '<button class="add-weapon-btn primary-btn">' + i18n.t('room.addWeapon') + '</button>' : ''}
      </div>
      <div class="combat-armor">
        <label>${i18n.t('room.armorRating')}:</label>
        <input type="number" data-combat="armor-rating" value="${esc(combat.armorRating || 0)}" ${canEdit ? '' : 'readonly'} />
        <label>${i18n.t('room.armorDescription')}:</label>
        <input type="text" data-combat="armor-desc" value="${esc(sheetTerm('armor', combat.armorDescription || i18n.t('messages.armorNone')))}" ${canEdit ? '' : 'readonly'} />
      </div>
    `;
  }

  renderBackstory(backstory = {}, canEdit) {
    const personal = backstory.personalDescription || {};
    const injuries = backstory.injuriesScars || {};
    
    return `
      <div class="backstory-field">
        <label>${i18n.t('room.personalDescription')}:</label>
        <textarea data-backstory="personal-desc" ${canEdit ? '' : 'readonly'}>${esc(personal.description || '')}</textarea>
        <label>${i18n.t('room.traitsIdeology')}:</label>
        <textarea data-backstory="personal-traits" ${canEdit ? '' : 'readonly'}>${esc(personal.traitsIdeology || '')}</textarea>
      </div>
      <div class="backstory-field">
        <label>${i18n.t('room.significantPeople')}:</label>
        <textarea data-backstory="significant-people" ${canEdit ? '' : 'readonly'}>${esc(backstory.significantPeople || '')}</textarea>
      </div>
      <div class="backstory-field">
        <label>${i18n.t('room.meaningfulLocations')}:</label>
        <textarea data-backstory="meaningful-locations" ${canEdit ? '' : 'readonly'}>${esc(backstory.meaningfulLocations || '')}</textarea>
      </div>
      <div class="backstory-field">
        <label>${i18n.t('room.treasuredPossessions')}:</label>
        <textarea data-backstory="treasured-possessions" ${canEdit ? '' : 'readonly'}>${esc(backstory.treasuredPossessions || '')}</textarea>
      </div>
      <div class="backstory-field">
        <label>${i18n.t('room.physicalInjuries')}:</label>
        <textarea data-backstory="injuries-physical" ${canEdit ? '' : 'readonly'}>${esc(injuries.physical || '')}</textarea>
        <label>${i18n.t('room.mentalScars')}:</label>
        <textarea data-backstory="injuries-mental" ${canEdit ? '' : 'readonly'}>${esc(injuries.mental || '')}</textarea>
      </div>
    `;
  }

  renderPossessions(possessions = {}, canEdit) {
    const gear = possessions.gear || [];
    
    return `
      <div class="possessions-gear">
        <h4>${i18n.t('room.gearEquipment')}</h4>
        <div class="gear-header">
          <span>${i18n.t('room.item')}</span>
          <span>${i18n.t('room.quantity')}</span>
          <span>${i18n.t('room.notes')}</span>
          ${canEdit ? '<span></span>' : ''}
        </div>
        ${gear.map((item, index) => `
          <div class="gear-item">
            <input type="text" data-gear="item" data-index="${index}" value="${esc(item.item || '')}" placeholder="${i18n.t('room.itemName')}" ${canEdit ? '' : 'readonly'} />
            <input type="number" data-gear="quantity" data-index="${index}" value="${esc(item.quantity || 1)}" min="1" ${canEdit ? '' : 'readonly'} />
            <input type="text" data-gear="notes" data-index="${index}" value="${esc(item.notes || '')}" placeholder="${i18n.t('room.notes')}" ${canEdit ? '' : 'readonly'} />
            ${canEdit ? `<button class="remove-gear-btn" data-index="${index}">−</button>` : ''}
          </div>
        `).join('')}
        ${canEdit ? `<button class="add-gear-btn primary-btn">+ ${i18n.t('room.addGear')}</button>` : ''}
      </div>
      <div class="possessions-field">
        <div class="possessions-money">
          <div class="possession-input-group">
            <label>${i18n.t('room.spendingLevel')}:</label>
            <input type="text" data-possessions="spending" value="${esc(possessions.spendingLevel || '')}" ${canEdit ? '' : 'readonly'} />
          </div>
          <div class="possession-input-group">
            <label>${i18n.t('room.cash')}:</label>
            <input type="number" data-possessions="cash" value="${esc(possessions.cash || 0)}" ${canEdit ? '' : 'readonly'} />
          </div>
        </div>
      </div>
      <div class="possessions-assets">
        <h4>${i18n.t('room.assetsProperty')}</h4>
        <textarea data-possessions="assets" placeholder="${i18n.t('room.assetsPlaceholder')}" ${canEdit ? '' : 'readonly'}>${esc(possessions.assets || '')}</textarea>
      </div>
    `;
  }

  renderFellowInvestigators(investigators = [], canEdit) {
    const investigatorsHtml = investigators.map((inv, index) => `
      <div class="investigator-item">
        <input type="text" data-investigator="name" data-index="${index}" value="${esc(inv.name || '')}" placeholder="${i18n.t('room.name')}" ${canEdit ? '' : 'readonly'} />
        <input type="text" data-investigator="relationship" data-index="${index}" value="${esc(inv.relationship || '')}" placeholder="${i18n.t('room.relationship')}" ${canEdit ? '' : 'readonly'} />
        <textarea data-investigator="notes" data-index="${index}" placeholder="${i18n.t('room.notes')}" ${canEdit ? '' : 'readonly'}>${esc(inv.notes || '')}</textarea>
        ${canEdit ? `<button class="remove-investigator-btn" data-index="${index}">−</button>` : ''}
      </div>
    `).join('');
    
    return `
      ${investigators.length === 0 ? '<p class="empty-message">' + i18n.t('room.noInvestigatorsRecorded') + '</p>' : investigatorsHtml}
      ${canEdit ? '<button class="add-investigator-btn primary-btn">+ ' + i18n.t('room.addInvestigator') + '</button>' : ''}
    `;
  }

  renderEncounters(encounters = [], canEdit) {
    const encountersHtml = encounters.map((enc, index) => `
      <div class="encounter-item">
        <input type="text" data-encounter="name" data-index="${index}" value="${esc(enc.name || '')}" placeholder="${i18n.t('room.name')}" ${canEdit ? '' : 'readonly'} />
        <input type="text" data-encounter="date" data-index="${index}" value="${esc(enc.date || '')}" placeholder="${i18n.t('room.date')}" ${canEdit ? '' : 'readonly'} />
        <input type="text" data-encounter="location" data-index="${index}" value="${esc(enc.location || '')}" placeholder="${i18n.t('room.location')}" ${canEdit ? '' : 'readonly'} />
        <input type="text" data-encounter="outcome" data-index="${index}" value="${esc(enc.outcome || '')}" placeholder="${i18n.t('room.outcome')}" ${canEdit ? '' : 'readonly'} />
        <textarea data-encounter="notes" data-index="${index}" placeholder="${i18n.t('room.notes')}" ${canEdit ? '' : 'readonly'}>${esc(enc.notes || '')}</textarea>
        ${canEdit ? `<button class="remove-encounter-btn" data-index="${index}">−</button>` : ''}
      </div>
    `).join('');
    
    return `
      ${encounters.length === 0 ? '<p class="empty-message">' + i18n.t('room.noEncountersRecorded') + '</p>' : encountersHtml}
      ${canEdit ? '<button class="add-encounter-btn primary-btn">+ ' + i18n.t('room.addEncounter') + '</button>' : ''}
    `;
  }

  renderPhobias(phobias = '', canEdit) {
    // Handle phobias as a string (textarea)
    return `
      <div class="backstory-field">
        <textarea 
          data-phobia="text" 
          placeholder="${i18n.t('room.phobiaPlaceholder')}" 
          rows="4"
          ${canEdit ? '' : 'readonly'}
        >${esc(phobias || '')}</textarea>
      </div>
    `;
  }

  renderNotes(notes = {}, canEdit, isHost) {
    return `
      <div class="notes-field">
        <label>${i18n.t('room.investigatorNotes')}:</label>
        <textarea data-notes="investigator" placeholder="${i18n.t('room.investigatorNotesPlaceholder')}" ${canEdit ? '' : 'readonly'}>${esc(notes.investigatorNotes || '')}</textarea>
        ${isHost ? `
          <label>${i18n.t('room.keeperNotes')}:</label>
          <textarea data-notes="keeper" placeholder="${i18n.t('room.keeperNotesPlaceholder')}" ${canEdit ? '' : 'readonly'}>${esc(notes.keeperNotes || '')}</textarea>
        ` : ''}
      </div>
    `;
  }

  renderExperience(experience = {}, canEdit) {
    const improvements = experience.improvements || [];
    return `
      <div class="experience-field">
        <label>Total Experience:</label>
        <input type="number" data-experience="total" value="${esc(experience.totalExperience || 0)}" ${canEdit ? '' : 'readonly'} />
        <label>Improvements:</label>
        <textarea data-experience="improvements" ${canEdit ? '' : 'readonly'}>${esc(improvements.join('\n'))}</textarea>
      </div>
    `;
  }

  setupCollapseListeners() {
    const collapseHeaders = document.querySelectorAll('.collapseable-header');
    collapseHeaders.forEach(header => {
      header.addEventListener('click', () => {
        const section = header.closest('.collapseable-section');
        const content = section.querySelector('.collapseable-content');
        const icon = header.querySelector('.collapse-icon');
        
        // Get section name from class
        const sectionName = section.className.split(' ').find(cls => cls.endsWith('-section'));
        
        if (content.style.display === 'none') {
          content.style.display = '';
          icon.textContent = '▼';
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

  // A check from the sheet: the reader picks bonus or penalty dice (and for Sanity, the loss),
  // and d100 is rolled against the value the sheet shows now, saved or not
  async rollFromSheet(characterId, button) {
    const container = document.getElementById('character-sheet-container');
    const kind = button.dataset.rollKind;
    const rawLabel = button.dataset.rollLabel;
    const index = button.dataset.rollIndex === undefined ? null : Number(button.dataset.rollIndex);

    let valueInput = null;
    let label = null;
    if (kind === 'characteristic') {
      valueInput = container.querySelector(`input[data-char="${CSS.escape(rawLabel)}"][data-field="value"]`);
      label = rawLabel;
    } else if (kind === 'skill') {
      valueInput = this.skillValueInput(rawLabel, index);
      const specialty = index === null ? '' : valueInput?.closest('.skill-array-item')?.querySelector('.skill-specialty')?.value.trim();
      label = specialty ? `${rawLabel}: ${specialty}` : rawLabel;
    } else if (kind === 'sanity') {
      valueInput = container.querySelector('[data-derived="sanity-current"]');
    } else if (kind === 'luck') {
      valueInput = container.querySelector('[data-derived="luck-current"]');
    }
    if (!valueInput) return;

    const check = await this.askCheck({ kind, label, value: parseInt(valueInput.value) || 0 });
    if (!check || !this.currentRoom || this.sheet?.characterId !== characterId) return;

    socketClient.rollDice(this.currentRoom.id, { check: { ...check, characterId } }, { hidden: hiddenRollChosen() });
  }

  // The check's dialog: the value (to roll against half of it, say), bonus or penalty dice,
  // and for Sanity the loss on success/failure. Returns the check, or null if cancelled.
  async askCheck({ kind, label, value }) {
    const form = document.createElement('div');
    form.className = 'roll-dialog-form';

    const extraOptions = [
      [2, 'dice.bonus2'], [1, 'dice.bonus1'], [0, 'dice.noExtraDice'], [-1, 'dice.penalty1'], [-2, 'dice.penalty2']
    ].map(([extra, key]) => `<option value="${extra}"${extra === 0 ? ' selected' : ''}>${esc(i18n.t(key))}</option>`).join('');

    form.innerHTML = `
      <label class="roll-dialog-field">
        <span>${esc(i18n.t('dice.checkValue'))}</span>
        <input type="number" class="roll-value" min="0" max="200" value="${esc(value)}" />
      </label>
      <label class="roll-dialog-field">
        <span>${esc(i18n.t('dice.extraDice'))}</span>
        <select class="roll-extra">${extraOptions}</select>
      </label>
      ${kind === 'sanity' ? `
      <label class="roll-dialog-field">
        <span>${esc(i18n.t('dice.sanityLoss'))}</span>
        <input type="text" class="roll-loss" maxlength="40" placeholder="${esc(i18n.t('dice.sanityLossPlaceholder'))}" />
      </label>` : ''}
    `;

    const title = i18n.t('dice.checkTitle', { label: checkLabel({ kind, label }) });
    const confirmed = await openDialog({ kind: 'custom', title, content: form, okLabel: i18n.t('dice.rollButton') });
    if (!confirmed) return null;

    const checkValue = parseInt(form.querySelector('.roll-value').value);
    if (!Number.isInteger(checkValue) || checkValue < 0 || checkValue > 200) {
      showMessage(i18n.t('dice.invalidCheckValue'), 'error');
      return null;
    }
    const extra = Number(form.querySelector('.roll-extra').value) || 0;
    const loss = form.querySelector('.roll-loss')?.value.trim();

    return {
      kind,
      ...(label ? { label } : {}),
      value: checkValue,
      bonus: Math.max(0, extra),
      penalty: Math.max(0, -extra),
      ...(loss ? { sanityLoss: loss } : {})
    };
  }

  // A weapon's damage as the sheet shows it, "DB" (БП) being the character's damage bonus
  rollDamage(button) {
    const container = document.getElementById('character-sheet-container');
    const damage = container.querySelector(`[data-combat="weapon-damage"][data-index="${CSS.escape(button.dataset.index)}"]`)?.value;
    const damageBonus = container.querySelector('[data-derived="damage-bonus"]')?.value;
    const expression = expandDamageBonus(damage, damageBonus);
    if (!expression || !this.currentRoom) {
      showMessage(i18n.t('dice.noDamage'), 'error');
      return;
    }
    socketClient.rollDice(this.currentRoom.id, { expression }, { hidden: hiddenRollChosen() });
  }

  addSkillToArray(characterId, skillName) {
    const data = this.editDraft(characterId);
    if (!data || !data.skills) return;

    const skills = data.skills;
    if (!Array.isArray(skills[skillName])) return;

    // Add new skill with default values
    const newSkill = {
      specialty: '',
      language: '',
      base: skills[skillName][0]?.base || 1,
      value: skills[skillName][0]?.base || 1,
      checked: false
    };

    skills[skillName].push(newSkill);
    this.renderSheet();
  }

  removeSkillFromArray(characterId, skillName, index) {
    const skills = this.sheet?.characterId === characterId ? this.sheet.draft.skills : null;
    if (!skills) return;

    if (!Array.isArray(skills[skillName]) || skills[skillName].length <= 1) {
      showMessage(i18n.t('messages.cannotRemoveLastSkill'), 'error');
      return;
    }

    const data = this.editDraft(characterId);
    if (!data) return;
    data.skills[skillName].splice(index, 1);
    this.renderSheet();
  }

  addWeapon(characterId) {
    const data = this.editDraft(characterId);
    if (!data) return;

    if (!data.combat) data.combat = { weapons: [] };
    if (!data.combat.weapons) data.combat.weapons = [];

    // Add new empty weapon
    const newWeapon = {
      name: '',
      skill: '',
      damage: '',
      range: '',
      attacks: 1,
      ammo: '',
      malfunction: ''
    };

    data.combat.weapons.push(newWeapon);
    this.renderSheet();
  }

  removeWeapon(characterId, index) {
    const weapons = this.sheet?.characterId === characterId ? this.sheet.draft.combat?.weapons : null;
    if (!Array.isArray(weapons) || weapons.length <= 1) {
      showMessage(i18n.t('messages.cannotRemoveLastWeapon'), 'error');
      return;
    }

    const data = this.editDraft(characterId);
    if (!data) return;
    data.combat.weapons.splice(index, 1);
    this.renderSheet();
  }

  addGear(characterId) {
    const data = this.editDraft(characterId);
    if (!data) return;

    if (!data.possessionsEquipment) data.possessionsEquipment = { gear: [] };
    if (!data.possessionsEquipment.gear) data.possessionsEquipment.gear = [];

    // Add new empty gear item
    const newGear = {
      item: '',
      quantity: 1,
      notes: ''
    };

    data.possessionsEquipment.gear.push(newGear);
    this.renderSheet();
  }

  removeGear(characterId, index) {
    const data = this.editDraft(characterId);
    if (!data || !Array.isArray(data.possessionsEquipment?.gear)) return;

    data.possessionsEquipment.gear.splice(index, 1);
    this.renderSheet();
  }

  addInvestigator(characterId) {
    const data = this.editDraft(characterId);
    if (!data) return;

    if (!data.fellowInvestigators) data.fellowInvestigators = [];

    const newInvestigator = {
      name: '',
      relationship: '',
      notes: ''
    };

    data.fellowInvestigators.push(newInvestigator);
    this.renderSheet();
  }

  removeInvestigator(characterId, index) {
    const data = this.editDraft(characterId);
    if (!data || !Array.isArray(data.fellowInvestigators)) return;

    data.fellowInvestigators.splice(index, 1);
    this.renderSheet();
  }

  addEncounter(characterId) {
    const data = this.editDraft(characterId);
    if (!data) return;

    if (!data.encounters) data.encounters = [];

    const newEncounter = {
      name: '',
      date: '',
      location: '',
      outcome: '',
      notes: ''
    };

    data.encounters.push(newEncounter);
    this.renderSheet();
  }

  removeEncounter(characterId, index) {
    const data = this.editDraft(characterId);
    if (!data || !Array.isArray(data.encounters)) return;

    data.encounters.splice(index, 1);
    this.renderSheet();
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

  // Copies the form's values into data (the sheet's data object) and returns it.
  // Fields that aren't on the form are left as they are.
  collectFormInto(data) {
    const container = document.getElementById('character-sheet-container');
    // Same shape the old save code used: character.character_data
    const character = { character_data: data };

    // Update basic info
    if (!character.character_data.investigatorInfo) character.character_data.investigatorInfo = {};

    // Only the host can rename characters (the server enforces this too)
    if (this.isHost) {
      character.character_data.investigatorInfo.name = container.querySelector('.char-name-input')?.value || '';
    }
    
    const infoInputs = container.querySelectorAll('.char-info-grid input[data-info]');
    infoInputs.forEach(input => {
      const field = input.dataset.info;
      if (field === 'occupation') character.character_data.investigatorInfo.occupation = input.value;
      if (field === 'age') character.character_data.investigatorInfo.age = parseInt(input.value) || 0;
      if (field === 'sex') character.character_data.investigatorInfo.sex = input.value;
      if (field === 'residence') character.character_data.investigatorInfo.residence = input.value;
      if (field === 'birthplace') character.character_data.investigatorInfo.birthplace = input.value;
      if (field === 'status') character.character_data.investigatorInfo.status = input.value;
    });

    // Update characteristics
    if (!character.character_data.characteristics) character.character_data.characteristics = {};
    container.querySelectorAll('[data-char][data-field="value"]').forEach(input => {
      const char = input.dataset.char;
      const value = parseInt(input.value) || 0;
      if (!character.character_data.characteristics[char]) character.character_data.characteristics[char] = {};
      character.character_data.characteristics[char].value = value;
      character.character_data.characteristics[char].half = Math.floor(value / 2);
      character.character_data.characteristics[char].fifth = Math.floor(value / 5);
    });

    // Update derived attributes
    if (!character.character_data.derivedAttributes) character.character_data.derivedAttributes = {};
    container.querySelectorAll('[data-derived]').forEach(input => {
      const field = input.dataset.derived;
      if (field === 'hp-current') {
        if (!character.character_data.derivedAttributes.hitPoints) character.character_data.derivedAttributes.hitPoints = {};
        character.character_data.derivedAttributes.hitPoints.current = parseInt(input.value) || 0;
      } else if (field === 'hp-max') {
        if (!character.character_data.derivedAttributes.hitPoints) character.character_data.derivedAttributes.hitPoints = {};
        character.character_data.derivedAttributes.hitPoints.maximum = parseInt(input.value) || 0;
      } else if (field === 'sanity-current') {
        if (!character.character_data.derivedAttributes.sanityPoints) character.character_data.derivedAttributes.sanityPoints = {};
        character.character_data.derivedAttributes.sanityPoints.current = parseInt(input.value) || 0;
      } else if (field === 'sanity-max') {
        if (!character.character_data.derivedAttributes.sanityPoints) character.character_data.derivedAttributes.sanityPoints = {};
        character.character_data.derivedAttributes.sanityPoints.maximum = parseInt(input.value) || 0;
      } else if (field === 'mp-current') {
        if (!character.character_data.derivedAttributes.magicPoints) character.character_data.derivedAttributes.magicPoints = {};
        character.character_data.derivedAttributes.magicPoints.current = parseInt(input.value) || 0;
      } else if (field === 'mp-max') {
        if (!character.character_data.derivedAttributes.magicPoints) character.character_data.derivedAttributes.magicPoints = {};
        character.character_data.derivedAttributes.magicPoints.maximum = parseInt(input.value) || 0;
      } else if (field === 'luck-current') {
        if (!character.character_data.derivedAttributes.luck) character.character_data.derivedAttributes.luck = {};
        character.character_data.derivedAttributes.luck.current = parseInt(input.value) || 0;
      } else if (field === 'luck-max') {
        if (!character.character_data.derivedAttributes.luck) character.character_data.derivedAttributes.luck = {};
        character.character_data.derivedAttributes.luck.maximum = parseInt(input.value) || 0;
      } else if (field === 'movement') {
        character.character_data.derivedAttributes.movementRate = parseInt(input.value) || 8;
      } else if (field === 'build') {
        character.character_data.derivedAttributes.build = parseInt(input.value) || 0;
      } else if (field === 'damage-bonus') {
        character.character_data.derivedAttributes.damageBonus = input.value || '0';
      }
    });

    // Update skills
    if (!character.character_data.skills) character.character_data.skills = {};
    
    // Update simple skills
    container.querySelectorAll('.skill-item:not(.skill-array-item)').forEach(item => {
      const checkbox = item.querySelector('[data-skill][data-field="checked"]');
      const valueInput = item.querySelector('[data-skill][data-field="value"]');
      if (checkbox && valueInput) {
        const skillName = checkbox.dataset.skill;
        if (!character.character_data.skills[skillName]) {
          character.character_data.skills[skillName] = { base: 0, value: 0, checked: false };
        }
        const value = parseInt(valueInput.value) || 0;
        character.character_data.skills[skillName].checked = checkbox.checked;
        character.character_data.skills[skillName].value = value;
        character.character_data.skills[skillName].half = Math.floor(value / 2);
        character.character_data.skills[skillName].fifth = Math.floor(value / 5);
      }
    });

    // Update array skills (artCraft, fighting, firearms, etc.)
    const arraySkillGroups = {};
    container.querySelectorAll('.skill-array-item').forEach(item => {
      const specialtyInput = item.querySelector('.skill-specialty');
      const valueInput = item.querySelector('[data-field="value"]');
      const checkbox = item.querySelector('[data-field="checked"]');
      
      if (specialtyInput && valueInput && checkbox) {
        const skillName = specialtyInput.dataset.skill;
        const index = parseInt(specialtyInput.dataset.index);
        
        if (!arraySkillGroups[skillName]) arraySkillGroups[skillName] = [];
        
        const value = parseInt(valueInput.value) || 0;
        arraySkillGroups[skillName][index] = {
          specialty: specialtyInput.value || '',
          language: specialtyInput.value || '', // For language skills
          base: parseInt(item.querySelector('[data-field="base"]')?.value) || 1,
          value: value,
          half: Math.floor(value / 2),
          fifth: Math.floor(value / 5),
          checked: checkbox.checked
        };
      }
    });
    
    // Merge array skills into character data
    Object.keys(arraySkillGroups).forEach(skillName => {
      character.character_data.skills[skillName] = arraySkillGroups[skillName].filter(s => s != null);
    });

    // Update combat/weapons
    if (!character.character_data.combat) character.character_data.combat = { weapons: [] };
    
    const weaponItems = container.querySelectorAll('.weapon-item');
    const weapons = [];
    weaponItems.forEach(item => {
      const index = item.querySelector('[data-combat][data-index]')?.dataset.index;
      if (index !== undefined) {
        const weapon = {
          name: item.querySelector('[data-combat="weapon-name"]')?.value || '',
          skill: item.querySelector('[data-combat="weapon-skill"]')?.value || '',
          damage: item.querySelector('[data-combat="weapon-damage"]')?.value || '',
          range: item.querySelector('[data-combat="weapon-range"]')?.value || '',
          attacks: parseInt(item.querySelector('[data-combat="weapon-attacks"]')?.value) || 1,
          ammo: item.querySelector('[data-combat="weapon-ammo"]')?.value || '',
          malfunction: item.querySelector('[data-combat="weapon-malfunction"]')?.value || ''
        };
        weapons.push(weapon);
      }
    });
    character.character_data.combat.weapons = weapons;
    
    // Update armor
    const armorRating = container.querySelector('[data-combat="armor-rating"]')?.value;
    const armorDesc = container.querySelector('[data-combat="armor-desc"]')?.value;
    if (armorRating !== undefined) character.character_data.combat.armorRating = parseInt(armorRating) || 0;
    if (armorDesc !== undefined) character.character_data.combat.armorDescription = armorDesc || i18n.t('messages.armorNone');

    // Update possessions/equipment
    if (!character.character_data.possessionsEquipment) character.character_data.possessionsEquipment = {};
    
    // Update spending level and cash
    const spendingLevel = container.querySelector('[data-possessions="spending"]')?.value;
    const cash = container.querySelector('[data-possessions="cash"]')?.value;
    if (spendingLevel !== undefined) character.character_data.possessionsEquipment.spendingLevel = spendingLevel || '';
    if (cash !== undefined) character.character_data.possessionsEquipment.cash = parseInt(cash) || 0;
    
    // Update gear
    const gearItems = container.querySelectorAll('.gear-item');
    const gear = [];
    gearItems.forEach(item => {
      const index = item.querySelector('[data-gear][data-index]')?.dataset.index;
      if (index !== undefined) {
        const gearItem = {
          item: item.querySelector('[data-gear="item"]')?.value || '',
          quantity: parseInt(item.querySelector('[data-gear="quantity"]')?.value) || 1,
          notes: item.querySelector('[data-gear="notes"]')?.value || ''
        };
        gear.push(gearItem);
      }
    });
    character.character_data.possessionsEquipment.gear = gear;
    
    // Update assets
    const assets = container.querySelector('[data-possessions="assets"]')?.value;
    if (assets !== undefined) character.character_data.possessionsEquipment.assets = assets || '';

    // Update backstory
    if (!character.character_data.backstory) character.character_data.backstory = {};
    
    // Personal description
    if (!character.character_data.backstory.personalDescription) character.character_data.backstory.personalDescription = {};
    const personalDesc = container.querySelector('[data-backstory="personal-desc"]')?.value;
    const personalTraits = container.querySelector('[data-backstory="personal-traits"]')?.value;
    if (personalDesc !== undefined) character.character_data.backstory.personalDescription.description = personalDesc || '';
    if (personalTraits !== undefined) character.character_data.backstory.personalDescription.traitsIdeology = personalTraits || '';
    
    // Significant people (now just a string)
    const significantPeople = container.querySelector('[data-backstory="significant-people"]')?.value;
    if (significantPeople !== undefined) character.character_data.backstory.significantPeople = significantPeople || '';
    
    // Meaningful locations (now just a string)
    const meaningfulLocations = container.querySelector('[data-backstory="meaningful-locations"]')?.value;
    if (meaningfulLocations !== undefined) character.character_data.backstory.meaningfulLocations = meaningfulLocations || '';
    
    // Treasured possessions (now just a string)
    const treasuredPossessions = container.querySelector('[data-backstory="treasured-possessions"]')?.value;
    if (treasuredPossessions !== undefined) character.character_data.backstory.treasuredPossessions = treasuredPossessions || '';
    
    // Injuries and scars
    if (!character.character_data.backstory.injuriesScars) character.character_data.backstory.injuriesScars = {};
    const injuriesPhysical = container.querySelector('[data-backstory="injuries-physical"]')?.value;
    const injuriesMental = container.querySelector('[data-backstory="injuries-mental"]')?.value;
    if (injuriesPhysical !== undefined) character.character_data.backstory.injuriesScars.physical = injuriesPhysical || '';
    if (injuriesMental !== undefined) character.character_data.backstory.injuriesScars.mental = injuriesMental || '';

    // Update fellow investigators
    if (!character.character_data.fellowInvestigators) character.character_data.fellowInvestigators = [];
    const investigatorItems = container.querySelectorAll('.investigator-item');
    const investigators = [];
    investigatorItems.forEach(item => {
      const index = item.querySelector('[data-investigator][data-index]')?.dataset.index;
      if (index !== undefined) {
        const investigator = {
          name: item.querySelector('[data-investigator="name"]')?.value || '',
          relationship: item.querySelector('[data-investigator="relationship"]')?.value || '',
          notes: item.querySelector('[data-investigator="notes"]')?.value || ''
        };
        investigators.push(investigator);
      }
    });
    character.character_data.fellowInvestigators = investigators;

    // Update encounters
    if (!character.character_data.encounters) character.character_data.encounters = [];
    const encounterItems = container.querySelectorAll('.encounter-item');
    const encounters = [];
    encounterItems.forEach(item => {
      const index = item.querySelector('[data-encounter][data-index]')?.dataset.index;
      if (index !== undefined) {
        const encounter = {
          name: item.querySelector('[data-encounter="name"]')?.value || '',
          date: item.querySelector('[data-encounter="date"]')?.value || '',
          location: item.querySelector('[data-encounter="location"]')?.value || '',
          outcome: item.querySelector('[data-encounter="outcome"]')?.value || '',
          notes: item.querySelector('[data-encounter="notes"]')?.value || ''
        };
        encounters.push(encounter);
      }
    });
    character.character_data.encounters = encounters;

    // Update phobias/manias (now a string, not array)
    const phobiaTextarea = container.querySelector('textarea[data-phobia="text"]');
    if (phobiaTextarea !== null) {
      character.character_data.phobiasManias = phobiaTextarea.value || '';
    }

    // Update notes
    if (!character.character_data.notes) character.character_data.notes = {};
    const investigatorNotes = container.querySelector('[data-notes="investigator"]')?.value;
    if (investigatorNotes !== undefined) character.character_data.notes.investigatorNotes = investigatorNotes || '';
    
    // Only save keeper notes if user is host
    if (this.isHost) {
      const keeperNotes = container.querySelector('[data-notes="keeper"]')?.value;
      if (keeperNotes !== undefined) character.character_data.notes.keeperNotes = keeperNotes || '';
    }

    return data;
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
    document.querySelector('.scene-area')?.classList.add('hidden');
    document.getElementById('characters-area')?.classList.remove('hidden');
    document.getElementById('scenes-tab')?.classList.remove('active');
    document.getElementById('characters-tab')?.classList.add('active');
  }

  hideCharacters() {
    document.querySelector('.scene-area')?.classList.remove('hidden');
    document.getElementById('characters-area')?.classList.add('hidden');
    document.getElementById('scenes-tab')?.classList.add('active');
    document.getElementById('characters-tab')?.classList.remove('active');
  }

  cleanup() {
    this.currentRoom = null;
    this.characters.clear();
    this.selectedCharacterId = null;
    this.sheet = null;
  }
}

export const characterSheet = new CharacterSheet();
