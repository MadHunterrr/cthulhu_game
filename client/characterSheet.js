// Character Sheet Module - Handles player character cards
import { api } from './api.js';
import { i18n } from './i18n.js';
import { socket as socketClient } from './socket.js';

class CharacterSheet {
  constructor() {
    this.currentRoom = null;
    this.isHost = false;
    this.currentUser = null;
    this.characters = new Map(); // roomId + userId -> character data
    this.selectedCharacterId = null;
    this.collapsedSections = {}; // Track collapsed state per character: {characterId: {sectionName: true/false}}
  }

  init(room, isHost, currentUser, displayName) {
    this.currentRoom = room;
    this.isHost = isHost;
    this.currentUser = currentUser;
    this.displayName = displayName; // For anonymous users
    
    this.setupEventListeners();
    this.loadCharacters();
    
    // Auto-create player character for authenticated non-host users
    if (!isHost && currentUser) {
      this.ensurePlayerCharacter();
    }
    
    // Auto-create character for anonymous users based on display name
    if (!isHost && !currentUser && displayName) {
      this.ensureAnonymousCharacter();
    }
  }

  setupEventListeners() {
    // Tab switching
    document.getElementById('scenes-tab')?.addEventListener('click', () => {
      this.hideCharacters();
    });

    document.getElementById('characters-tab')?.addEventListener('click', () => {
      this.showCharacters();
    });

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
      if (data.character) {
        const oldCharacter = this.characters.get(data.character.id);
        this.characters.set(data.character.id, data.character);
        
        // If this character is currently being viewed, re-render it
        if (this.selectedCharacterId === data.character.id) {
          this.renderCharacterSheet(data.character.id);
        }
        
        // Update the character list in case name changed
        this.renderCharacterList();
        
        // Update roomEditor with updated character list
        const roomEditorInstance = window.__roomEditor || this.__roomEditor;
        if (roomEditorInstance && roomEditorInstance.currentRoom) {
          roomEditorInstance.setCharacters(this.characters);
        }
      }
    });

    socketClient.onCharacterDeleted((data) => {
      if (data.characterId) {
        this.characters.delete(data.characterId);
        
        // Clear selection if deleted character was selected
        if (this.selectedCharacterId === data.characterId) {
          this.selectedCharacterId = null;
          document.getElementById('character-sheet-container').innerHTML = '<p class="placeholder">Select a character to view their card</p>';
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

  async ensureAnonymousCharacter() {
    try {
      const response = await api.getOrCreateAnonymousCharacter(this.currentRoom.id, this.displayName);
      if (response.character) {
        this.characters.set(response.character.id, response.character);
        this.renderCharacterList();
        
        // Auto-select the anonymous user's character
        if (!this.selectedCharacterId) {
          this.selectCharacter(response.character.id);
        }
      }
    } catch (error) {
      console.error('Failed to ensure anonymous character:', error);
    }
  }

  renderCharacterList() {
    const container = document.getElementById('character-list');
    if (!container) return;

    container.innerHTML = '';

    // Filter characters based on permissions
    const charactersToShow = Array.from(this.characters.values()).filter(char => {
      if (this.isHost) return true; // Host sees all (players and NPCs)
      if (this.currentUser) {
        return char.user_id === this.currentUser.id; // Authenticated user sees only their own
      } else {
        // Anonymous user sees only their character (matched by display name)
        return char.character_data?.investigatorInfo?.name === this.displayName;
      }
    });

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
      const typeLabel = char.character_type === 'npc' ? ' (NPC)' : '';

      charItem.innerHTML = `
        <div class="character-avatar">
          ${characterData.investigatorInfo?.portrait 
            ? `<img src="${characterData.investigatorInfo.portrait}" alt="${name}" />` 
            : '<div class="avatar-placeholder">👤</div>'}
        </div>
        <div class="character-info">
          <div class="character-name">${name}${typeLabel}</div>
          ${occupation ? `<div class="character-occupation">${occupation}</div>` : ''}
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
      alert('Failed to create character');
    }
  }

  async createNewNPC() {
    // Prompt for custom NPC name
    const npcName = prompt('Enter NPC/Monster name:', '');
    if (!npcName || !npcName.trim()) {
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
      alert('Failed to create NPC');
    }
  }

  selectCharacter(characterId) {
    this.selectedCharacterId = characterId;
    this.renderCharacterList();
    this.renderCharacterSheet(characterId);
  }

  renderCharacterSheet(characterId) {
    const container = document.getElementById('character-sheet-container');
    if (!container) return;

    const character = Array.from(this.characters.values()).find(c => c.id === characterId);
    if (!character) return;

    const canEdit = this.isHost || character.user_id === this.currentUser?.id || 
                    (!this.currentUser && character.character_data?.investigatorInfo?.name === this.displayName);
    const data = character.character_data || {};
    
    // Host can edit any character name, players cannot edit their own name (it's their nickname)
    const canEditName = this.isHost || (!this.currentUser && character.character_data?.investigatorInfo?.name === this.displayName);

    container.innerHTML = `
      <div class="character-sheet">
        <div class="character-header">
          <div class="portrait-upload">
            ${data.investigatorInfo?.portrait 
              ? `<img src="${data.investigatorInfo.portrait}" alt="Portrait" class="character-portrait" />` 
              : '<div class="portrait-placeholder">📷</div>'}
            ${canEdit ? '<button class="upload-portrait-btn" data-i18n="room.uploadPortrait">Upload Portrait</button>' : ''}
          </div>
          <div class="character-basic-info">
            <input type="text" class="char-name-input" value="${data.investigatorInfo?.name || ''}" 
              placeholder="${i18n.t('room.characterName')}" ${!canEdit ? 'readonly' : (!canEditName ? 'readonly' : '')} />
            <div class="character-actions">
              ${canEdit ? '<button class="save-character-btn primary-btn">' + i18n.t('room.saveCharacter') + '</button>' : ''}
              ${this.isHost ? '<button class="delete-character-btn secondary-btn">Delete Character</button>' : ''}
            </div>
            <div class="char-info-grid">
              <div class="char-field">
                <label>${i18n.t('room.occupation')}</label>
                <input type="text" data-info="occupation" value="${data.investigatorInfo?.occupation || ''}" ${canEdit ? '' : 'readonly'} />
              </div>
              <div class="char-field">
                <label>${i18n.t('room.age')}</label>
                <input type="number" data-info="age" value="${data.investigatorInfo?.age || 0}" ${canEdit ? '' : 'readonly'} />
              </div>
              <div class="char-field">
                <label>${i18n.t('room.sex')}</label>
                <input type="text" data-info="sex" value="${data.investigatorInfo?.sex || ''}" ${canEdit ? '' : 'readonly'} />
              </div>
              <div class="char-field">
                <label>Residence</label>
                <input type="text" data-info="residence" value="${data.investigatorInfo?.residence || ''}" ${canEdit ? '' : 'readonly'} />
              </div>
              <div class="char-field">
                <label>${i18n.t('room.birthplace')}</label>
                <input type="text" data-info="birthplace" value="${data.investigatorInfo?.birthplace || ''}" ${canEdit ? '' : 'readonly'} />
              </div>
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
    }
  }

  renderCharacteristics(characteristics = {}, canEdit) {
    const chars = ['strength', 'constitution', 'size', 'dexterity', 'appearance', 'intelligence', 'power', 'education'];
    return chars.map(char => {
      const charData = characteristics[char] || { value: 50, half: 25, fifth: 10 };
      const half = charData.half || Math.floor((charData.value || 50) / 2);
      const fifth = charData.fifth || Math.floor((charData.value || 50) / 5);
      return `
        <div class="characteristic-item">
          <label>${i18n.t(`room.char_${char}`)}</label>
          <input type="number" data-char="${char}" data-field="value" value="${charData.value || 50}" ${canEdit ? '' : 'readonly'} />
          <input type="number" data-char="${char}" data-field="half" value="${half}" readonly />
          <input type="number" data-char="${char}" data-field="fifth" value="${fifth}" readonly />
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
        <input type="number" data-derived="hp-current" value="${hp.current}" ${canEdit ? '' : 'readonly'} />
        <span>/</span>
        <input type="number" data-derived="hp-max" value="${hp.maximum}" ${canEdit ? '' : 'readonly'} />
      </div>
      <div class="derived-item">
        <label>${i18n.t('room.sanity')}</label>
        <input type="number" data-derived="sanity-current" value="${sanity.current}" ${canEdit ? '' : 'readonly'} />
        <span>/</span>
        <input type="number" data-derived="sanity-max" value="${sanity.maximum}" ${canEdit ? '' : 'readonly'} />
        <span class="derived-note">(Start: ${sanity.startingValue})</span>
      </div>
      <div class="derived-item">
        <label>${i18n.t('room.magic')}</label>
        <input type="number" data-derived="mp-current" value="${mp.current}" ${canEdit ? '' : 'readonly'} />
        <span>/</span>
        <input type="number" data-derived="mp-max" value="${mp.maximum}" ${canEdit ? '' : 'readonly'} />
      </div>
      <div class="derived-item">
        <label>${i18n.t('room.luck')}</label>
        <input type="number" data-derived="luck-current" value="${luck.current}" ${canEdit ? '' : 'readonly'} />
        <span>/</span>
        <input type="number" data-derived="luck-max" value="${luck.maximum}" ${canEdit ? '' : 'readonly'} />
      </div>
      <div class="derived-item">
        <label>${i18n.t('room.movementRate')}</label>
        <input type="number" data-derived="movement" value="${derived.movementRate || 8}" ${canEdit ? '' : 'readonly'} />
      </div>
      <div class="derived-item">
        <label>${i18n.t('room.build')}</label>
        <input type="number" data-derived="build" value="${derived.build || 0}" ${canEdit ? '' : 'readonly'} />
      </div>
      <div class="derived-item">
        <label>${i18n.t('room.damageBonus')}</label>
        <input type="text" data-derived="damage-bonus" value="${derived.damageBonus || '0'}" ${canEdit ? '' : 'readonly'} />
      </div>
    `;
  }

  renderSkills(skills = {}, canEdit) {
    const skillEntries = Object.entries(skills);
    
    // Sort skills alphabetically by skill name
    skillEntries.sort((a, b) => a[0].localeCompare(b[0]));
    
    return skillEntries.map(([skillName, skillData]) => {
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
              <label>${skillName}:</label>
              <input type="text" class="skill-specialty" data-skill="${skillName}" data-index="${index}" data-field="specialty" 
                value="${specialty}" placeholder="Specialty name" ${canEdit ? '' : 'readonly'} />
              <div class="skill-values">
                <input type="number" data-skill="${skillName}" data-index="${index}" data-field="value" 
                  value="${skill.value || 0}" ${canEdit ? '' : 'readonly'} />
                <input type="number" data-skill="${skillName}" data-index="${index}" data-field="half" 
                  value="${half}" readonly />
                <input type="number" data-skill="${skillName}" data-index="${index}" data-field="fifth" 
                  value="${fifth}" readonly />
              </div>
            </div>
          `;
        }).join('');
        
        return `
          <div class="skill-array-group">
            ${skillsHtml}
            ${canEdit ? `<button class="add-skill-btn" data-skill="${skillName}">+ Add ${skillName}</button>` : ''}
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
          <label>${skillName}</label>
          <div class="skill-values">
            <input type="number" data-skill="${skillName}" data-field="value" 
              value="${skillData.value || 0}" ${canEdit ? '' : 'readonly'} />
            <input type="number" data-skill="${skillName}" data-field="half" 
              value="${half}" readonly />
            <input type="number" data-skill="${skillName}" data-field="fifth" 
              value="${fifth}" readonly />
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
            <input type="text" data-combat="weapon-name" data-index="${index}" value="${weapon.name || ''}" placeholder="Weapon" ${canEdit ? '' : 'readonly'} />
            <input type="text" data-combat="weapon-skill" data-index="${index}" value="${weapon.skill || ''}" placeholder="Skill" ${canEdit ? '' : 'readonly'} />
            <input type="text" data-combat="weapon-damage" data-index="${index}" value="${weapon.damage || ''}" placeholder="Damage" ${canEdit ? '' : 'readonly'} />
            <input type="text" data-combat="weapon-range" data-index="${index}" value="${weapon.range || ''}" placeholder="Range" ${canEdit ? '' : 'readonly'} />
            <input type="number" data-combat="weapon-attacks" data-index="${index}" value="${weapon.attacks || 1}" placeholder="Attacks" ${canEdit ? '' : 'readonly'} />
            <input type="text" data-combat="weapon-ammo" data-index="${index}" value="${weapon.ammo || ''}" placeholder="Ammo" ${canEdit ? '' : 'readonly'} />
            <input type="text" data-combat="weapon-malfunction" data-index="${index}" value="${weapon.malfunction || ''}" placeholder="Malfunction" ${canEdit ? '' : 'readonly'} />
            ${canEdit ? `<button class="remove-weapon-btn" data-index="${index}">−</button>` : ''}
          </div>
        `).join('')}
        ${canEdit ? '<button class="add-weapon-btn primary-btn">+ Add Weapon</button>' : ''}
      </div>
      <div class="combat-armor">
        <label>${i18n.t('room.armorRating')}:</label>
        <input type="number" data-combat="armor-rating" value="${combat.armorRating || 0}" ${canEdit ? '' : 'readonly'} />
        <label>${i18n.t('room.armorDescription')}:</label>
        <input type="text" data-combat="armor-desc" value="${combat.armorDescription || 'None'}" ${canEdit ? '' : 'readonly'} />
      </div>
    `;
  }

  renderBackstory(backstory = {}, canEdit) {
    const personal = backstory.personalDescription || {};
    const injuries = backstory.injuriesScars || {};
    
    return `
      <div class="backstory-field">
        <label>${i18n.t('room.personalDescription')}:</label>
        <textarea data-backstory="personal-desc" ${canEdit ? '' : 'readonly'}>${personal.description || ''}</textarea>
        <label>${i18n.t('room.traitsIdeology')}:</label>
        <textarea data-backstory="personal-traits" ${canEdit ? '' : 'readonly'}>${personal.traitsIdeology || ''}</textarea>
      </div>
      <div class="backstory-field">
        <label>${i18n.t('room.significantPeople')}:</label>
        <textarea data-backstory="significant-people" ${canEdit ? '' : 'readonly'}>${backstory.significantPeople || ''}</textarea>
      </div>
      <div class="backstory-field">
        <label>${i18n.t('room.meaningfulLocations')}:</label>
        <textarea data-backstory="meaningful-locations" ${canEdit ? '' : 'readonly'}>${backstory.meaningfulLocations || ''}</textarea>
      </div>
      <div class="backstory-field">
        <label>${i18n.t('room.treasuredPossessions')}:</label>
        <textarea data-backstory="treasured-possessions" ${canEdit ? '' : 'readonly'}>${backstory.treasuredPossessions || ''}</textarea>
      </div>
      <div class="backstory-field">
        <label>${i18n.t('room.physicalInjuries')}:</label>
        <textarea data-backstory="injuries-physical" ${canEdit ? '' : 'readonly'}>${injuries.physical || ''}</textarea>
        <label>${i18n.t('room.mentalScars')}:</label>
        <textarea data-backstory="injuries-mental" ${canEdit ? '' : 'readonly'}>${injuries.mental || ''}</textarea>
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
            <input type="text" data-gear="item" data-index="${index}" value="${item.item || ''}" placeholder="${i18n.t('room.itemName')}" ${canEdit ? '' : 'readonly'} />
            <input type="number" data-gear="quantity" data-index="${index}" value="${item.quantity || 1}" min="1" ${canEdit ? '' : 'readonly'} />
            <input type="text" data-gear="notes" data-index="${index}" value="${item.notes || ''}" placeholder="${i18n.t('room.notes')}" ${canEdit ? '' : 'readonly'} />
            ${canEdit ? `<button class="remove-gear-btn" data-index="${index}">−</button>` : ''}
          </div>
        `).join('')}
        ${canEdit ? `<button class="add-gear-btn primary-btn">+ ${i18n.t('room.addGear')}</button>` : ''}
      </div>
      <div class="possessions-field">
        <div class="possessions-money">
          <div class="possession-input-group">
            <label>${i18n.t('room.spendingLevel')}:</label>
            <input type="text" data-possessions="spending" value="${possessions.spendingLevel || ''}" ${canEdit ? '' : 'readonly'} />
          </div>
          <div class="possession-input-group">
            <label>${i18n.t('room.cash')}:</label>
            <input type="number" data-possessions="cash" value="${possessions.cash || 0}" ${canEdit ? '' : 'readonly'} />
          </div>
        </div>
      </div>
      <div class="possessions-assets">
        <h4>${i18n.t('room.assetsProperty')}</h4>
        <textarea data-possessions="assets" placeholder="${i18n.t('room.assetsPlaceholder')}" ${canEdit ? '' : 'readonly'}>${possessions.assets || ''}</textarea>
      </div>
    `;
  }

  renderFellowInvestigators(investigators = [], canEdit) {
    const investigatorsHtml = investigators.map((inv, index) => `
      <div class="investigator-item">
        <input type="text" data-investigator="name" data-index="${index}" value="${inv.name || ''}" placeholder="${i18n.t('room.name')}" ${canEdit ? '' : 'readonly'} />
        <input type="text" data-investigator="relationship" data-index="${index}" value="${inv.relationship || ''}" placeholder="${i18n.t('room.relationship')}" ${canEdit ? '' : 'readonly'} />
        <textarea data-investigator="notes" data-index="${index}" placeholder="${i18n.t('room.notes')}" ${canEdit ? '' : 'readonly'}>${inv.notes || ''}</textarea>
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
        <input type="text" data-encounter="name" data-index="${index}" value="${enc.name || ''}" placeholder="${i18n.t('room.name')}" ${canEdit ? '' : 'readonly'} />
        <input type="text" data-encounter="date" data-index="${index}" value="${enc.date || ''}" placeholder="${i18n.t('room.date')}" ${canEdit ? '' : 'readonly'} />
        <input type="text" data-encounter="location" data-index="${index}" value="${enc.location || ''}" placeholder="${i18n.t('room.location')}" ${canEdit ? '' : 'readonly'} />
        <input type="text" data-encounter="outcome" data-index="${index}" value="${enc.outcome || ''}" placeholder="${i18n.t('room.outcome')}" ${canEdit ? '' : 'readonly'} />
        <textarea data-encounter="notes" data-index="${index}" placeholder="${i18n.t('room.notes')}" ${canEdit ? '' : 'readonly'}>${enc.notes || ''}</textarea>
        ${canEdit ? `<button class="remove-encounter-btn" data-index="${index}">−</button>` : ''}
      </div>
    `).join('');
    
    return `
      ${encounters.length === 0 ? '<p class="empty-message">' + i18n.t('room.noEncountersRecorded') + '</p>' : encountersHtml}
      ${canEdit ? '<button class="add-encounter-btn primary-btn">+ ' + i18n.t('room.addEncounter') + '</button>' : ''}
    `;
  }

  renderPhobias(phobias = [], canEdit) {
    const phobiasHtml = phobias.map((phobia, index) => `
      <div class="phobia-item">
        <input type="text" data-phobia="text" data-index="${index}" value="${phobia || ''}" placeholder="${i18n.t('room.phobiaPlaceholder')}" ${canEdit ? '' : 'readonly'} />
        ${canEdit ? `<button class="remove-phobia-btn" data-index="${index}">−</button>` : ''}
      </div>
    `).join('');
    
    return `
      ${phobias.length === 0 ? '<p class="empty-message">' + i18n.t('room.noPhobiasRecorded') + '</p>' : phobiasHtml}
      ${canEdit ? '<button class="add-phobia-btn primary-btn">+ ' + i18n.t('room.addPhobia') + '</button>' : ''}
    `;
  }

  renderTomes(tomes = [], canEdit) {
    if (!tomes.length) return '<p>No tomes recorded.</p>';
    return tomes.map((tome, index) => `
      <div class="tome-item">
        <input type="text" data-tome="title" data-index="${index}" value="${tome.title || ''}" placeholder="Title" ${canEdit ? '' : 'readonly'} />
        <input type="text" data-tome="author" data-index="${index}" value="${tome.author || ''}" placeholder="Author" ${canEdit ? '' : 'readonly'} />
        <input type="text" data-tome="language" data-index="${index}" value="${tome.language || ''}" placeholder="Language" ${canEdit ? '' : 'readonly'} />
        <input type="text" data-tome="sanity-loss" data-index="${index}" value="${tome.sanityLoss || ''}" placeholder="Sanity Loss" ${canEdit ? '' : 'readonly'} />
        <input type="number" data-tome="mythos" data-index="${index}" value="${tome.mythos || 0}" placeholder="Mythos" ${canEdit ? '' : 'readonly'} />
        <input type="text" data-tome="study-time" data-index="${index}" value="${tome.studyTime || ''}" placeholder="Study Time" ${canEdit ? '' : 'readonly'} />
        <label>Spells Contained:</label>
        <textarea data-tome="spells-contained" data-index="${index}" placeholder="Spells" ${canEdit ? '' : 'readonly'}>${(tome.spellsContained || []).join('\n')}</textarea>
        <label>Notes:</label>
        <textarea data-tome="notes" data-index="${index}" placeholder="Notes" ${canEdit ? '' : 'readonly'}>${tome.notes || ''}</textarea>
      </div>
    `).join('');
  }

  renderSpells(spells = [], canEdit) {
    if (!spells.length) return '<p>No spells recorded.</p>';
    return spells.map((spell, index) => `
      <div class="spell-item">
        <input type="text" data-spell="name" data-index="${index}" value="${spell.name || ''}" placeholder="Name" ${canEdit ? '' : 'readonly'} />
        <input type="text" data-spell="cost" data-index="${index}" value="${spell.cost || ''}" placeholder="Cost" ${canEdit ? '' : 'readonly'} />
        <input type="text" data-spell="casting-time" data-index="${index}" value="${spell.castingTime || ''}" placeholder="Casting Time" ${canEdit ? '' : 'readonly'} />
        <textarea data-spell="description" data-index="${index}" placeholder="Description" ${canEdit ? '' : 'readonly'}>${spell.description || ''}</textarea>
      </div>
    `).join('');
  }

  renderArtifacts(artifacts = [], canEdit) {
    if (!artifacts.length) return '<p>No artifacts recorded.</p>';
    return artifacts.map((artifact, index) => `
      <div class="artifact-item">
        <input type="text" data-artifact="name" data-index="${index}" value="${artifact.name || ''}" placeholder="Name" ${canEdit ? '' : 'readonly'} />
        <textarea data-artifact="description" data-index="${index}" placeholder="Description" ${canEdit ? '' : 'readonly'}>${artifact.description || ''}</textarea>
        <textarea data-artifact="powers" data-index="${index}" placeholder="Powers" ${canEdit ? '' : 'readonly'}>${artifact.powers || ''}</textarea>
        <input type="text" data-artifact="sanity-loss" data-index="${index}" value="${artifact.sanityLoss || ''}" placeholder="Sanity Loss" ${canEdit ? '' : 'readonly'} />
      </div>
    `).join('');
  }

  renderNotes(notes = {}, canEdit, isHost) {
    return `
      <div class="notes-field">
        <label>${i18n.t('room.investigatorNotes')}:</label>
        <textarea data-notes="investigator" placeholder="${i18n.t('room.investigatorNotesPlaceholder')}" ${canEdit ? '' : 'readonly'}>${notes.investigatorNotes || ''}</textarea>
        ${isHost ? `
          <label>${i18n.t('room.keeperNotes')}:</label>
          <textarea data-notes="keeper" placeholder="${i18n.t('room.keeperNotesPlaceholder')}" ${canEdit ? '' : 'readonly'}>${notes.keeperNotes || ''}</textarea>
        ` : ''}
      </div>
    `;
  }

  renderExperience(experience = {}, canEdit) {
    const improvements = experience.improvements || [];
    return `
      <div class="experience-field">
        <label>Total Experience:</label>
        <input type="number" data-experience="total" value="${experience.totalExperience || 0}" ${canEdit ? '' : 'readonly'} />
        <label>Improvements:</label>
        <textarea data-experience="improvements" ${canEdit ? '' : 'readonly'}>${improvements.join('\n')}</textarea>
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

    // Add phobia button
    const addPhobiaBtn = document.querySelector('.add-phobia-btn');
    if (addPhobiaBtn) {
      addPhobiaBtn.onclick = () => this.addPhobia(characterId);
    }

    // Remove phobia buttons
    const removePhobiaBtns = document.querySelectorAll('.remove-phobia-btn');
    removePhobiaBtns.forEach(btn => {
      btn.onclick = (e) => {
        const index = parseInt(e.target.dataset.index);
        this.removePhobia(characterId, index);
      };
    });
  }

  addSkillToArray(characterId, skillName) {
    const character = Array.from(this.characters.values()).find(c => c.id === characterId);
    if (!character || !character.character_data || !character.character_data.skills) return;

    const skills = character.character_data.skills;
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
    this.renderCharacterSheet(characterId);
  }

  removeSkillFromArray(characterId, skillName, index) {
    const character = Array.from(this.characters.values()).find(c => c.id === characterId);
    if (!character || !character.character_data || !character.character_data.skills) return;

    const skills = character.character_data.skills;
    if (!Array.isArray(skills[skillName]) || skills[skillName].length <= 1) {
      alert('Cannot remove the last skill in this category');
      return;
    }

    skills[skillName].splice(index, 1);
    this.renderCharacterSheet(characterId);
  }

  addWeapon(characterId) {
    const character = Array.from(this.characters.values()).find(c => c.id === characterId);
    if (!character || !character.character_data) return;

    if (!character.character_data.combat) character.character_data.combat = { weapons: [] };
    if (!character.character_data.combat.weapons) character.character_data.combat.weapons = [];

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

    character.character_data.combat.weapons.push(newWeapon);
    this.renderCharacterSheet(characterId);
  }

  removeWeapon(characterId, index) {
    const character = Array.from(this.characters.values()).find(c => c.id === characterId);
    if (!character || !character.character_data || !character.character_data.combat) return;

    const weapons = character.character_data.combat.weapons;
    if (!Array.isArray(weapons) || weapons.length <= 1) {
      alert('Cannot remove the last weapon');
      return;
    }

    weapons.splice(index, 1);
    this.renderCharacterSheet(characterId);
  }

  addGear(characterId) {
    const character = Array.from(this.characters.values()).find(c => c.id === characterId);
    if (!character || !character.character_data) return;

    if (!character.character_data.possessionsEquipment) character.character_data.possessionsEquipment = { gear: [] };
    if (!character.character_data.possessionsEquipment.gear) character.character_data.possessionsEquipment.gear = [];

    // Add new empty gear item
    const newGear = {
      item: '',
      quantity: 1,
      notes: ''
    };

    character.character_data.possessionsEquipment.gear.push(newGear);
    this.renderCharacterSheet(characterId);
  }

  removeGear(characterId, index) {
    const character = Array.from(this.characters.values()).find(c => c.id === characterId);
    if (!character || !character.character_data || !character.character_data.possessionsEquipment) return;

    const gear = character.character_data.possessionsEquipment.gear;
    if (!Array.isArray(gear)) return;

    gear.splice(index, 1);
    this.renderCharacterSheet(characterId);
  }

  addInvestigator(characterId) {
    const character = Array.from(this.characters.values()).find(c => c.id === characterId);
    if (!character || !character.character_data) return;

    if (!character.character_data.fellowInvestigators) character.character_data.fellowInvestigators = [];

    const newInvestigator = {
      name: '',
      relationship: '',
      notes: ''
    };

    character.character_data.fellowInvestigators.push(newInvestigator);
    this.renderCharacterSheet(characterId);
  }

  removeInvestigator(characterId, index) {
    const character = Array.from(this.characters.values()).find(c => c.id === characterId);
    if (!character || !character.character_data || !character.character_data.fellowInvestigators) return;

    character.character_data.fellowInvestigators.splice(index, 1);
    this.renderCharacterSheet(characterId);
  }

  addEncounter(characterId) {
    const character = Array.from(this.characters.values()).find(c => c.id === characterId);
    if (!character || !character.character_data) return;

    if (!character.character_data.encounters) character.character_data.encounters = [];

    const newEncounter = {
      name: '',
      date: '',
      location: '',
      outcome: '',
      notes: ''
    };

    character.character_data.encounters.push(newEncounter);
    this.renderCharacterSheet(characterId);
  }

  removeEncounter(characterId, index) {
    const character = Array.from(this.characters.values()).find(c => c.id === characterId);
    if (!character || !character.character_data || !character.character_data.encounters) return;

    character.character_data.encounters.splice(index, 1);
    this.renderCharacterSheet(characterId);
  }

  addPhobia(characterId) {
    const character = Array.from(this.characters.values()).find(c => c.id === characterId);
    if (!character || !character.character_data) return;

    if (!character.character_data.phobiasManias) character.character_data.phobiasManias = [];

    character.character_data.phobiasManias.push('');
    this.renderCharacterSheet(characterId);
  }

  removePhobia(characterId, index) {
    const character = Array.from(this.characters.values()).find(c => c.id === characterId);
    if (!character || !character.character_data || !character.character_data.phobiasManias) return;

    character.character_data.phobiasManias.splice(index, 1);
    this.renderCharacterSheet(characterId);
  }

  async uploadPortrait(characterId) {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    
    input.onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;

      if (file.size > 5 * 1024 * 1024) {
        alert('Image must be less than 5MB');
        return;
      }

      const reader = new FileReader();
      reader.onload = async (event) => {
        try {
          const character = Array.from(this.characters.values()).find(c => c.id === characterId);
          if (!character.character_data) character.character_data = {};
          if (!character.character_data.investigatorInfo) character.character_data.investigatorInfo = {};
          
          character.character_data.investigatorInfo.portrait = event.target.result;
          this.renderCharacterSheet(characterId);
        } catch (error) {
          console.error('Failed to upload portrait:', error);
        }
      };
      reader.readAsDataURL(file);
    };
    
    input.click();
  }

  async deleteCharacter(characterId) {
    const character = Array.from(this.characters.values()).find(c => c.id === characterId);
    if (!character) return;

    const characterName = character.character_data?.investigatorInfo?.name || 'Unnamed Character';
    if (!confirm(`Are you sure you want to delete ${characterName}? This action cannot be undone.`)) {
      return;
    }

    try {
      await api.deleteCharacter(this.currentRoom.id, characterId);
      
      // Remove from local state
      this.characters.delete(characterId);
      
      // Clear selection if deleted character was selected
      if (this.selectedCharacterId === characterId) {
        this.selectedCharacterId = null;
        document.getElementById('character-sheet-container').innerHTML = '<p class="placeholder">Select a character to view their card</p>';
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
      alert('Failed to delete character');
    }
  }

  async saveCharacter(characterId) {
    const character = Array.from(this.characters.values()).find(c => c.id === characterId);
    if (!character) return;

    // Collect data from form
    const container = document.getElementById('character-sheet-container');
    
    // Update basic info
    if (!character.character_data) character.character_data = { investigatorInfo: {} };
    if (!character.character_data.investigatorInfo) character.character_data.investigatorInfo = {};
    
    // Determine if this is the current user's own character
    const isOwnCharacter = this.currentUser 
      ? character.user_id === this.currentUser.id 
      : character.display_name === this.displayName;
    
    // Host can edit any character name, players cannot edit their own name
    if (this.isHost) {
      // Host can change any character name
      character.character_data.investigatorInfo.name = container.querySelector('.char-name-input')?.value || '';
    } else if (isOwnCharacter) {
      // Own character: enforce display name/username (players cannot change their character name)
      character.character_data.investigatorInfo.name = this.currentUser ? this.currentUser.username : this.displayName;
    } else {
      // Non-host editing someone else's character (shouldn't happen, but fallback)
      character.character_data.investigatorInfo.name = this.currentUser ? this.currentUser.username : this.displayName;
    }
    
    const infoInputs = container.querySelectorAll('.char-info-grid input');
    infoInputs.forEach(input => {
      const label = input.previousElementSibling?.textContent;
      if (label?.includes('Occupation')) character.character_data.investigatorInfo.occupation = input.value;
      if (label?.includes('Age')) character.character_data.investigatorInfo.age = parseInt(input.value) || 0;
      if (label?.includes('Sex')) character.character_data.investigatorInfo.sex = input.value;
      if (label?.includes('Birthplace')) character.character_data.investigatorInfo.birthplace = input.value;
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
    if (armorDesc !== undefined) character.character_data.combat.armorDescription = armorDesc || 'None';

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

    // Update phobias/manias
    if (!character.character_data.phobiasManias) character.character_data.phobiasManias = [];
    const phobiaItems = container.querySelectorAll('.phobia-item input[data-phobia="text"]');
    const phobias = [];
    phobiaItems.forEach(input => {
      const value = input.value?.trim();
      if (value) phobias.push(value);
    });
    character.character_data.phobiasManias = phobias;

    // Update notes
    if (!character.character_data.notes) character.character_data.notes = {};
    const investigatorNotes = container.querySelector('[data-notes="investigator"]')?.value;
    if (investigatorNotes !== undefined) character.character_data.notes.investigatorNotes = investigatorNotes || '';
    
    // Only save keeper notes if user is host
    if (this.isHost) {
      const keeperNotes = container.querySelector('[data-notes="keeper"]')?.value;
      if (keeperNotes !== undefined) character.character_data.notes.keeperNotes = keeperNotes || '';
    }

    try {
      let updatedCharacter;
      if (this.currentUser) {
        // Authenticated user
        const response = await api.updateCharacter(this.currentRoom.id, characterId, character.character_data);
        updatedCharacter = response.character;
      } else {
        // Anonymous user
        const response = await api.updateAnonymousCharacter(this.currentRoom.id, characterId, character.character_data, this.displayName);
        updatedCharacter = response.character;
      }
      
      // Update local state
      if (updatedCharacter) {
        this.characters.set(updatedCharacter.id, updatedCharacter);
        this.renderCharacterList();
      }
      
      // The server will broadcast character:updated event to all other users in the room
    } catch (error) {
      console.error('Failed to save character:', error);
      alert('Failed to save character');
    }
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
  }
}

export const characterSheet = new CharacterSheet();
