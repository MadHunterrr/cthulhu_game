// Editing a character sheet: rows added to and removed from its lists, and the form read back
// into the sheet's data. Mixed into CharacterSheet: `this` is the sheet.
import { i18n } from './i18n.js';
import { showMessage } from './dialogs.js';

export const characterSheetForm = {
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
  },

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
  },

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
  },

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
  },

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
  },

  removeGear(characterId, index) {
    const data = this.editDraft(characterId);
    if (!data || !Array.isArray(data.possessionsEquipment?.gear)) return;

    data.possessionsEquipment.gear.splice(index, 1);
    this.renderSheet();
  },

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
  },

  removeInvestigator(characterId, index) {
    const data = this.editDraft(characterId);
    if (!data || !Array.isArray(data.fellowInvestigators)) return;

    data.fellowInvestigators.splice(index, 1);
    this.renderSheet();
  },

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
  },

  removeEncounter(characterId, index) {
    const data = this.editDraft(characterId);
    if (!data || !Array.isArray(data.encounters)) return;

    data.encounters.splice(index, 1);
    this.renderSheet();
  },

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

    // Conditions: only those marked are kept
    const conditionInputs = container.querySelectorAll('[data-condition]');
    if (conditionInputs.length) {
      const conditions = {};
      conditionInputs.forEach((input) => {
        if (input.checked) conditions[input.dataset.condition] = true;
      });
      character.character_data.conditions = conditions;
    }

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
};
