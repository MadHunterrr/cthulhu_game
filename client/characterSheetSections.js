// The character sheet's sections as HTML: characteristics, derived values and conditions, skills,
// combat, backstory, possessions and the rest. Mixed into CharacterSheet: `this` is the sheet.
import { i18n } from './i18n.js';
import { escapeHtml as esc } from './utils.js';
import { sheetTerm } from './sheetTerms.js';

// What can become of a character (character_data.conditions; see server/utils/sheetRules.js)
const CONDITIONS = ['majorWound', 'unconscious', 'dying', 'dead', 'temporaryInsanity', 'indefiniteInsanity', 'permanentInsanity'];

// A label that rolls a check when the sheet's reader may roll for the character, plain text
// otherwise. data-roll-*: what to check (see rollFromSheet)
const rollLabel = (canRoll, text, attributes, tag = 'label') => canRoll
  ? `<button type="button" class="roll-btn" ${attributes} title="${esc(i18n.t('dice.rollCheckTitle'))}">${text}</button>`
  : `<${tag}>${text}</${tag}>`;

export const characterSheetSections = {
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
  },

  renderDerivedAttributes(derived = {}, canEdit, conditions = {}) {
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
      ${this.renderConditions(conditions, canEdit)}
    `;
  },

  // What has become of the character: wounds and insanity (the server marks them when damage or
  // a Sanity loss is applied from the dice results; the sheet's reader may change them)
  renderConditions(conditions = {}, canEdit) {
    return `
      <fieldset class="conditions-row">
        <legend>${esc(i18n.t('conditions.title'))}</legend>
        ${CONDITIONS.map((name) => `
          <label class="condition-toggle condition-${name}">
            <input type="checkbox" data-condition="${name}" ${conditions?.[name] === true ? 'checked' : ''} ${canEdit ? '' : 'disabled'} />
            <span>${esc(i18n.t(`conditions.${name}`))}</span>
          </label>`).join('')}
      </fieldset>
    `;
  },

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
  },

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
  },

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
  },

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
  },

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
  },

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
  },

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
  },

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
  },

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
};
