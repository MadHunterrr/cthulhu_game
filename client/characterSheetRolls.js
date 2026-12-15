// Rolls from the character sheet: a characteristic, skill or value checked, and weapon damage.
// Mixed into CharacterSheet: `this` is the sheet.
import { i18n } from './i18n.js';
import { socket as socketClient } from './socket.js';
import { escapeHtml as esc } from './utils.js';
import { showMessage, openDialog } from './dialogs.js';
import { checkLabel, hiddenRollChosen } from './rolls.js';
import { expandDamageBonus } from './characterRules.js';

export const characterSheetRolls = {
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

    // A skill of a list (Fighting, Firearms...): which one, for its improvement tick
    const skillIndex = kind === 'skill' && index !== null ? { skillIndex: index } : {};
    socketClient.rollDice(this.currentRoom.id, { check: { ...check, ...skillIndex, characterId } }, { hidden: hiddenRollChosen() });
  },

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
  },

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
};
