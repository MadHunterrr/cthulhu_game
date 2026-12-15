// The room's tools beside the scenes and sheets: the chat, the fight, the party, opposed rolls,
// handouts. main.js sets their socket listeners for each new socket, shows them with each
// room:state and clears them when the room view resets.
import { socket } from './socket.js';
import { i18n } from './i18n.js';
import { showMessage } from './dialogs.js';
import { bindChatControls, setupChatListeners, showChat, resetChat } from './chat.js';
import { bindCombatControls, setupCombatListeners, showCombat, resetCombat } from './combatTracker.js';
import { bindPartyControls, renderPartyPanel } from './partyPanel.js';
import { bindOpposedRoll, showOpposedRollButton } from './opposedRoll.js';
import { bindHandouts, setupHandoutListeners, showHandouts, resetHandouts } from './handouts.js';
import { refreshRollActions } from './rollLog.js';
import { bindRoomTabKeys } from './roomTabs.js';

let pageBound = false;

function bindPage() {
  if (pageBound) return;
  pageBound = true;
  bindChatControls();
  bindCombatControls();
  bindPartyControls();
  bindOpposedRoll();
  bindHandouts();
  bindRoomTabKeys();
  // Sheets changed (Luck, conditions, a new character): the party and the rolls' buttons follow
  document.addEventListener('charactersChanged', () => {
    renderPartyPanel();
    refreshRollActions();
  });
}

export function setupPlayToolListeners() {
  bindPage();
  setupChatListeners();
  setupCombatListeners();
  setupHandoutListeners();
  socket.listen('party:newDayStarted', () => showMessage(i18n.t('party.newDayStarted'), 'success'));
}

export function showRoomPlayTools(state) {
  bindPage();
  showChat(state.chatHistory);
  showCombat(state.combat);
  renderPartyPanel();
  showOpposedRollButton();
  showHandouts();
}

export function resetPlayTools() {
  resetChat();
  resetCombat();
  renderPartyPanel();
  showOpposedRollButton();
  resetHandouts();
}
