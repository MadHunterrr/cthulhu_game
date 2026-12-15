// The room's dice buttons, and the host's changes to them.
// Mixed into RoomEditor: `this` is the room editor.
import { i18n } from './i18n.js';
import { showMessage, promptDialog } from './dialogs.js';

// The largest die a room may have (MAX_DICE_SIDES in server/utils/diceRules.js)
const MAX_DICE_SIDES = 1000;

export const roomDice = {
  renderDiceButtons() {
    const container = document.getElementById('dice-buttons');
    if (!container) return;
    
    container.innerHTML = '';
    
    if (!this.roomConfig || !this.roomConfig.dices) return;
    
    // Sort dices in descending order
    const sortedDices = [...this.roomConfig.dices].sort((a, b) => b - a);
    
    sortedDices.forEach(dice => {
      const btn = document.createElement('button');
      btn.className = 'dice-btn';
      if (this.isEditorMode) {
        btn.classList.add('editor-mode');
      }
      btn.dataset.diceValue = dice;
      btn.textContent = `${i18n.t('room.dicePrefix')}${dice}`;
      
      // Add remove button in editor mode
      if (this.isEditorMode) {
        const removeBtn = document.createElement('button');
        removeBtn.className = 'remove-dice';
        removeBtn.textContent = '×';
        removeBtn.title = i18n.t('room.removeDice');
        removeBtn.setAttribute('aria-label', removeBtn.title);
        removeBtn.onclick = (e) => {
          e.stopPropagation();
          this.removeDice(dice);
        };
        btn.appendChild(removeBtn);
        
        // Double-click to edit
        btn.ondblclick = (e) => {
          e.stopPropagation();
          this.editDice(dice);
        };
      }
      
      // Click to select (handled in main.js)
      container.appendChild(btn);
    });
    
    // Add "Add Dice" button in editor mode
    if (this.isEditorMode && this.isHost) {
      const addBtn = document.createElement('button');
      addBtn.className = 'add-dice-btn';
      addBtn.textContent = '+';
      addBtn.title = i18n.t('room.addDice');
      addBtn.setAttribute('aria-label', addBtn.title);
      addBtn.onclick = () => this.addDice();
      container.appendChild(addBtn);
    }
  },

  // A die's number of sides, as the host typed it: 2 to MAX_DICE_SIDES (the server rolls no
  // others), or null after telling the host what is wrong
  readDiceValue(value) {
    const text = String(value ?? '').trim();
    const diceValue = /^\d+$/.test(text) ? Number(text) : NaN;
    if (!Number.isInteger(diceValue) || diceValue < 2 || diceValue > MAX_DICE_SIDES) {
      showMessage(i18n.t('messages.invalidDiceValue', { max: MAX_DICE_SIDES }), 'error');
      return null;
    }
    if (this.roomConfig.dices.includes(diceValue)) {
      showMessage(i18n.t('messages.diceAlreadyExists'), 'error');
      return null;
    }
    return diceValue;
  },

  async addDice() {
    const value = await promptDialog(i18n.t('messages.enterDiceValue', { max: MAX_DICE_SIDES }), '', { maxLength: 4 });
    if (!value || !this.roomConfig) return;

    const diceValue = this.readDiceValue(value);
    if (diceValue === null) return;

    this.roomConfig.dices.push(diceValue);
    await this.saveConfig();
    this.renderDiceButtons();
  },

  async editDice(oldValue) {
    const value = await promptDialog(i18n.t('messages.enterDiceValue', { max: MAX_DICE_SIDES }), String(oldValue), { maxLength: 4 });
    if (!value || value.trim() === oldValue.toString() || !this.roomConfig) return;

    const diceValue = this.readDiceValue(value);
    if (diceValue === null) return;

    const index = this.roomConfig.dices.indexOf(oldValue);
    if (index > -1) {
      this.roomConfig.dices[index] = diceValue;
      await this.saveConfig();
      this.renderDiceButtons();
    }
  },

  async removeDice(value) {
    if (this.roomConfig.dices.length <= 1) {
      showMessage(i18n.t('messages.cannotRemoveLastDice'), 'error');
      return;
    }

    const index = this.roomConfig.dices.indexOf(value);
    if (index > -1) {
      this.roomConfig.dices.splice(index, 1);
      await this.saveConfig();
      this.renderDiceButtons();
    }
  }
};
