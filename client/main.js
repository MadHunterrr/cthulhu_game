import { api } from './api.js';
import { socket } from './socket.js';
import { i18n } from './i18n.js';
import { roomEditor } from './roomEditor.js';
import { characterSheet } from './characterSheet.js';
import { worldManager } from './worldManager.js';
import { escapeHtml, isTokenExpired, tokenPayload, debugLog } from './utils.js';
import { showMessage, setupMessageSeeThrough, confirmDialog } from './dialogs.js';
import { describeRoll, hiddenRollChosen } from './rolls.js';

// State
let currentUser = null;
let currentRoom = null;
let token = null;
let isAnonymous = false;
let anonymousNickname = null;
let guestCharacterId = null;
let guestTokenKey = null; // localStorage key of the current guest token
let deletingRoomId = null; // the room this page is deleting (see handleDeleteRoom)
// The name this page's user goes by in the room: the host may take another one there
// (kept by the server with the room), a player goes by the account's or the nickname
let nameInRoom = null;

// Room list: all of the host's rooms, and the world filter set by "View rooms"
let myRooms = [];
let roomFilter = null; // null: all rooms; { worldId, worldName }: one world (worldId null: no world)

// DOM Elements
const quickJoinSection = document.getElementById('quick-join-section');
const authSection = document.getElementById('auth-section');
const mainSection = document.getElementById('main-section');
const loginForm = document.getElementById('login-form');
const registerForm = document.getElementById('register-form');
const roomSelection = document.getElementById('room-selection');
const roomView = document.getElementById('room-view');

// Initialize app
function init() {
  // Initialize i18n
  i18n.init();
  
  setupQuickJoinListeners();
  setupAuthListeners();
  setupRoomListeners();
  setupSessionHandlers();
  setupMessageSeeThrough();
  // The room's Scenes / Player Cards tabs work from the start, not only once a room has loaded
  characterSheet.bindPageListeners();
  // Don't call setupSocketListeners here - it will be called after socket connects

  // Check for stored token
  const storedToken = localStorage.getItem('token');
  const storedUser = localStorage.getItem('user');

  if (storedToken && isTokenExpired(storedToken)) {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    showAuthSection();
    showMessage(i18n.t('messages.sessionExpired'), 'error');
  } else if (storedToken && storedUser) {
    token = storedToken;
    currentUser = JSON.parse(storedUser);
    api.setToken(token);
    showMainSection();
    socket.connect(token);
    // Set up socket listeners after connection
    setupSocketListeners();
    renewSessionIfDue();
  }

  // The session is renewed while the page is open, and when it comes back after a sleep
  setInterval(renewSessionIfDue, RENEW_CHECK_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') renewSessionIfDue();
  });
}

// A session's token lasts 30 days (server/utils/tokens.js). While the page is used, it renews
// the token once a day, so that someone who keeps playing is never signed out in the middle
// of a game; a password change or "sign out everywhere" still ends it at once.
const RENEW_AFTER_MS = 24 * 60 * 60 * 1000;
const RENEW_CHECK_MS = 60 * 60 * 1000;
let renewingSession = false;

async function renewSessionIfDue() {
  if (!token || isAnonymous || renewingSession) return;
  const issuedAt = (tokenPayload(token)?.iat ?? 0) * 1000;
  if (Date.now() - issuedAt < RENEW_AFTER_MS) return;

  const renewedToken = token;
  renewingSession = true;
  try {
    const response = await api.renewToken();
    // Signed out, or another token came meanwhile (a password change)
    if (token !== renewedToken || !response?.token) return;
    token = response.token;
    localStorage.setItem('token', token);
    api.setToken(token);
    socket.updateToken(token);
  } catch (error) {
    // An ended session signs the page out (api.onSessionExpired); other errors try again later
    debugLog('Session renewal failed:', error);
  } finally {
    renewingSession = false;
  }
}

// Quick join listeners
function setupQuickJoinListeners() {
  document.getElementById('show-auth-btn').addEventListener('click', () => {
    quickJoinSection.classList.add('hidden');
    authSection.classList.remove('hidden');
  });

  document.getElementById('back-to-quick-btn').addEventListener('click', () => {
    authSection.classList.add('hidden');
    quickJoinSection.classList.remove('hidden');
  });

  document.getElementById('quick-join-btn').addEventListener('click', handleQuickJoin);
  
  // Allow Enter key to submit
  document.getElementById('quick-room-key').addEventListener('keypress', (e) => {
    if (e.key === 'Enter') handleQuickJoin();
  });
}

// After too many wrong passwords or room keys, the server says how long to wait
// (see server/utils/rateLimit.js). Null for other errors.
function tooManyAttemptsMessage(error) {
  if (error?.code !== 'TOO_MANY_ATTEMPTS') return null;
  const minutes = Math.max(1, Math.ceil((Number(error.retryAfter) || 60) / 60));
  return i18n.t('messages.tooManyAttempts', { minutes });
}

async function handleQuickJoin() {
  const nickname = document.getElementById('quick-nickname').value.trim();
  const roomKey = document.getElementById('quick-room-key').value.trim().toUpperCase();

  if (!nickname) {
    showMessage(i18n.t('messages.enterNickname'), 'error');
    return;
  }

  if (!roomKey) {
    showMessage(i18n.t('messages.enterRoomKey'), 'error');
    return;
  }

  // Validate room key format (8 alphanumeric characters)
  if (!/^[A-Z0-9]{8}$/.test(roomKey)) {
    showMessage(i18n.t('messages.invalidRoomKey'), 'error');
    return;
  }

  // The guest token proves this browser owns the character with this nickname
  const tokenKey = guestTokenStorageKey(roomKey, nickname);
  const keptTokens = keptGuestTokens(nickname);

  try {
    const response = await api.joinAsGuest(roomKey, nickname, keptTokens.map((kept) => kept.token));

    if (!response.room || !response.room.unique_key || !response.guestToken) {
      showMessage(i18n.t('messages.invalidRoomData'), 'error');
      return;
    }

    // The new token replaces the ones kept for this room under this nickname (from earlier
    // keys too); tokens for other rooms stay
    for (const kept of keptTokens) {
      if (tokenPayload(kept.token)?.roomId === response.room.id) localStorage.removeItem(kept.storageKey);
    }
    localStorage.setItem(tokenKey, response.guestToken);
    guestTokenKey = tokenKey;
    api.setToken(response.guestToken);

    isAnonymous = true;
    anonymousNickname = nickname;
    guestCharacterId = response.character?.id ?? null;
    currentRoom = response.room;

    // Show room view first with initial data
    showRoomViewAnonymous();

    // Listeners go on the new socket before it connects, so room:state is not missed.
    // The join is sent as soon as the socket connects, and again after every reconnect.
    socket.connectGuest(response.guestToken);
    setupSocketListeners();
    socket.joinRoom(null, roomKey);
    showMessage(i18n.t('messages.joinedRoom', { name: response.room.name }), 'success');

  } catch (error) {
    const message = error.code === 'NICKNAME_TAKEN'
      ? i18n.t('messages.nicknameTaken')
      : (tooManyAttemptsMessage(error) || error.message || i18n.t('messages.failedToJoinRoom'));
    showMessage(message, 'error');
  }
}

// Guest tokens are kept in localStorage under guestToken:<room key>:<nickname>. A room's key
// may change: a token kept under an old key still proves which character is the guest's
// (see the server's findOwnGuestCharacter), so a join sends all of the nickname's tokens.
const GUEST_TOKEN_PREFIX = 'guestToken:';
const MAX_GUEST_TOKENS_SENT = 20;

function guestTokenStorageKey(roomKey, nickname) {
  return `${GUEST_TOKEN_PREFIX}${roomKey}:${nickname}`;
}

// [{ storageKey, token }]: the tokens this browser keeps for the nickname, in any room.
// Expired ones are dropped on the way.
function keptGuestTokens(nickname) {
  const storageKeys = [];
  for (let i = 0; i < localStorage.length; i++) {
    const storageKey = localStorage.key(i);
    if (!storageKey?.startsWith(GUEST_TOKEN_PREFIX)) continue;
    // A room key has no colon; a nickname may
    const rest = storageKey.slice(GUEST_TOKEN_PREFIX.length);
    const colon = rest.indexOf(':');
    if (colon > 0 && rest.slice(colon + 1) === nickname) storageKeys.push(storageKey);
  }

  const kept = [];
  for (const storageKey of storageKeys) {
    const token = localStorage.getItem(storageKey);
    if (!token || isTokenExpired(token)) {
      localStorage.removeItem(storageKey);
    } else {
      kept.push({ storageKey, token });
    }
  }
  return kept.slice(-MAX_GUEST_TOKENS_SENT);
}

// Auth listeners
function setupAuthListeners() {
  document.getElementById('show-register').addEventListener('click', (e) => {
    e.preventDefault();
    loginForm.classList.add('hidden');
    registerForm.classList.remove('hidden');
  });

  document.getElementById('show-login').addEventListener('click', (e) => {
    e.preventDefault();
    registerForm.classList.add('hidden');
    loginForm.classList.remove('hidden');
  });

  document.getElementById('login-btn').addEventListener('click', handleLogin);
  document.getElementById('register-btn').addEventListener('click', handleRegister);
  document.getElementById('logout-btn').addEventListener('click', handleLogout);
}

async function handleLogin() {
  const username = document.getElementById('login-username').value;
  const password = document.getElementById('login-password').value;

  try {
    const response = await api.login(username, password);
    token = response.token;
    currentUser = response.user;

    localStorage.setItem('token', token);
    localStorage.setItem('user', JSON.stringify(currentUser));

    api.setToken(token);
    showMainSection();
    socket.connect(token);
    // Set up socket listeners after connection
    setupSocketListeners();
    showMessage(i18n.t('messages.loginSuccessful'), 'success');
  } catch (error) {
    showMessage(tooManyAttemptsMessage(error) || error.message || i18n.t('messages.loginFailed'), 'error');
  }
}

async function handleRegister() {
  const username = document.getElementById('register-username').value;
  const email = document.getElementById('register-email').value;
  const password = document.getElementById('register-password').value;

  try {
    await api.register(username, email, password);
    showMessage(i18n.t('messages.registerSuccessful'), 'success');

    registerForm.classList.add('hidden');
    loginForm.classList.remove('hidden');
  } catch (error) {
    showMessage(tooManyAttemptsMessage(error) || error.message || i18n.t('messages.registerFailed'), 'error');
  }
}

// Leaving the room drops the open character sheet
async function confirmDiscardUnsavedSheet() {
  return !characterSheet.hasUnsavedChanges() || confirmDialog(i18n.t('room.unsavedChangesLeave'));
}

async function handleLogout() {
  if (!(await confirmDiscardUnsavedSheet())) return;

  localStorage.removeItem('token');
  localStorage.removeItem('user');
  if (currentRoom) {
    socket.leaveRoom(currentRoom.id);
  }
  resetToSignedOut();
}

// Leaves the room (if any), closes the socket, forgets the session and shows the start screen
function resetToSignedOut() {
  if (currentRoom) {
    roomEditor.cleanup();
    characterSheet.cleanup();
    currentRoom = null;
  }

  socket.disconnect();
  api.setToken(null);
  token = null;
  currentUser = null;
  isAnonymous = false;
  anonymousNickname = null;
  guestCharacterId = null;
  guestTokenKey = null;
  nameInRoom = null;
  myRooms = [];
  roomFilter = null;
  clearAccountForm();

  // Guests' room view hides the header
  document.querySelector('header').style.display = 'flex';
  roomView.classList.add('hidden');
  roomView.classList.remove('host-view');
  roomSelection.classList.remove('hidden');
  mainSection.classList.add('hidden');
  authSection.classList.add('hidden');
  quickJoinSection.classList.remove('hidden');
}

// The server rejected our token: a user's after 24 hours or once the password changed;
// a guest's after 30 days, or once the room's key changed or the character went to another
// device. A guest's stays kept: after a new key it still proves which character is theirs.
function handleSessionExpired() {
  const wasGuest = isAnonymous;

  if (!wasGuest) {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
  }

  resetToSignedOut();
  if (!wasGuest) {
    showAuthSection();
  }
  showMessage(i18n.t('messages.sessionExpired'), 'error');
}

function setupSessionHandlers() {
  api.onSessionExpired = handleSessionExpired;

  socket.setLifecycleHandlers({
    onConnectionLost: () => showMessage(i18n.t('messages.connectionLost'), 'error'),
    onConnectionRestored: () => showMessage(i18n.t('messages.connectionRestored'), 'success'),
    onAuthError: handleSessionExpired
  });
}

// Room listeners
function setupRoomListeners() {
  document.getElementById('create-world-btn').addEventListener('click', () => {
    worldManager.createWorld();
  });
  document.getElementById('create-room-btn').addEventListener('click', handleCreateRoom);
  document.getElementById('leave-room-btn').addEventListener('click', handleLeaveRoom);
  document.getElementById('delete-room-btn').addEventListener('click', handleDeleteRoom);
  document.getElementById('new-room-key-btn').addEventListener('click', handleNewRoomKey);
  document.getElementById('change-password-btn').addEventListener('click', handleChangePassword);
  document.getElementById('delete-account-btn').addEventListener('click', handleDeleteAccount);
  document.getElementById('sign-out-everywhere-btn').addEventListener('click', handleSignOutEverywhere);
  document.getElementById('dice-expression-btn').addEventListener('click', handleRollExpression);
  document.getElementById('dice-expression-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') handleRollExpression();
  });

  // "View rooms" on a world filters the room list
  document.addEventListener('worldSelected', (e) => {
    const { worldId, worldName } = e.detail;
    roomFilter = { worldId, worldName };

    // New rooms go to the world being viewed
    const worldSelect = document.getElementById('room-world-select');
    if (worldSelect) worldSelect.value = String(worldId);

    renderRooms();
    document.getElementById('rooms-list').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });

  // A world was renamed or deleted (deleting a world deletes its rooms)
  document.addEventListener('worldsChanged', () => {
    if (mainSection.classList.contains('hidden') || isAnonymous) return;
    loadRooms();
  });

  document.getElementById('rooms-filter-clear').addEventListener('click', () => {
    roomFilter = null;
    renderRooms();
  });
  document.getElementById('clear-dice-results-btn').addEventListener('click', () => {
    if (currentRoom) {
      socket.clearDiceResults(currentRoom.id);
    }
  });

  document.getElementById('toggle-dice-permission-btn').addEventListener('click', () => {
    if (currentRoom) {
      socket.toggleDicePermission(currentRoom.id);
    }
  });
  
  // Setup dice button direct roll (using event delegation)
  document.addEventListener('click', (e) => {
    if (e.target.classList.contains('dice-btn') && !e.target.classList.contains('add-dice-btn') && !e.target.classList.contains('editor-mode')) {
      const diceValue = e.target.dataset.diceValue;
      handleRollDice(diceValue);
    }
  });
}

async function handleCreateRoom() {
  const name = document.getElementById('new-room-name').value;

  if (!name) {
    showMessage(i18n.t('messages.enterRoomName'), 'error');
    return;
  }

  // Get world selection if world selector exists
  let worldId = null;
  const worldSelect = document.getElementById('room-world-select');
  if (worldSelect && worldSelect.value !== 'null') {
    worldId = parseInt(worldSelect.value);
  }

  try {
    const response = await api.createRoom(name, worldId);
    showMessage(`${i18n.t('messages.roomCreated')} ${response.room.unique_key}`, 'success');
    document.getElementById('new-room-name').value = '';
    loadRooms();
  } catch (error) {
    showMessage(error.message || i18n.t('messages.failedToCreateRoom'), 'error');
  }
}

async function loadRooms() {
  try {
    const response = await api.getMyRooms();
    myRooms = response.rooms || [];

    // The world being viewed may have been renamed or deleted
    if (roomFilter && roomFilter.worldId !== null) {
      const world = worldManager.worlds.find(w => w.id === roomFilter.worldId);
      roomFilter = world ? { worldId: world.id, worldName: world.name } : null;
    }

    renderRooms();
  } catch (error) {
    showMessage(error.message || i18n.t('messages.failedToLoadRooms'), 'error');
  }
}

function renderRooms() {
  const roomsList = document.getElementById('rooms-list');
  roomsList.innerHTML = '';

  const rooms = roomFilter
    ? myRooms.filter(room => (room.world_id ?? null) === roomFilter.worldId)
    : myRooms;

  updateRoomFilterBar();

  if (roomFilter && rooms.length === 0) {
    const emptyMsg = document.createElement('p');
    emptyMsg.className = 'empty-message';
    emptyMsg.textContent = i18n.t('rooms.noRoomsInFilter');
    roomsList.appendChild(emptyMsg);
    return;
  }

  rooms.forEach(room => {
    const roomEl = document.createElement('div');
    roomEl.className = 'room-item';
    roomEl.innerHTML = `
      <span>${escapeHtml(room.name)}</span>
      <button class="join-room-btn" data-room-id="${escapeHtml(room.id)}">${escapeHtml(i18n.t('rooms.joinButton'))}</button>
    `;

    // Add listener directly to avoid memory leaks
    const joinBtn = roomEl.querySelector('.join-room-btn');
    joinBtn.onclick = () => handleJoinRoom(room.id);

    roomsList.appendChild(roomEl);
  });
}

function updateRoomFilterBar() {
  const bar = document.getElementById('rooms-filter');
  const label = document.getElementById('rooms-filter-label');
  if (!bar || !label) return;

  if (!roomFilter) {
    bar.classList.add('hidden');
    return;
  }

  label.textContent = roomFilter.worldId === null
    ? i18n.t('rooms.filteredStandalone')
    : i18n.t('rooms.filteredByWorld', { name: roomFilter.worldName });
  bar.classList.remove('hidden');
}

async function handleJoinRoom(roomId) {
  try {
    await api.joinRoom(roomId);
    const response = await api.getRoomById(roomId);
    currentRoom = response.room;
    
    // Check if user is host for UI setup
    const isHost = currentUser && currentRoom.host_id === currentUser.id;
    showRoomView(isHost);
    
    // Join socket room - onRoomState will initialize editor
    socket.joinRoom(roomId);
  } catch (error) {
    showMessage(error.message || i18n.t('messages.failedToJoinRoom'), 'error');
  }
}

async function handleLeaveRoom() {
  if (!currentRoom) return;
  if (!(await confirmDiscardUnsavedSheet()) || !currentRoom) return;

  socket.leaveRoom(currentRoom.id);

  // A guest exists only inside the room: leaving ends the guest session
  if (isAnonymous) {
    resetToSignedOut();
    return;
  }

  roomEditor.cleanup();
  characterSheet.cleanup();
  currentRoom = null;
  showRoomSelection();
}

async function handleDeleteRoom() {
  if (!currentRoom) return;

  const roomId = currentRoom.id;
  if (!(await confirmDialog(i18n.t('messages.deleteRoomConfirm'), { danger: true }))) return;
  // The page may have left the room while the dialog was open
  if (!currentRoom || currentRoom.id !== roomId) return;
  // The server tells everyone in the room it is gone (room:deleted), this page too
  deletingRoomId = roomId;

  try {
    // Delete the room via API
    await api.deleteRoom(roomId);

    // Unless the page has already left it meanwhile
    if (currentRoom && currentRoom.id === roomId) {
      socket.leaveRoom(roomId);
      roomEditor.cleanup();
      characterSheet.cleanup();
      currentRoom = null;
      showRoomSelection();
    }

    showMessage(i18n.t('messages.roomDeleted'), 'success');

    // The room list, without the deleted room
    loadRooms();
  } catch (error) {
    showMessage(error.message || i18n.t('messages.failedToDeleteRoom'), 'error');
  } finally {
    deletingRoomId = null;
  }
}

// The page is out of the room it shows (the room was deleted, or is no longer open to it):
// back to the room list, or for a guest, whose session was for this room only, to the start screen
function exitRoom(message) {
  if (isAnonymous) {
    resetToSignedOut();
  } else {
    // Not to be joined again after a reconnect
    socket.leaveRoom(currentRoom.id);
    roomEditor.cleanup();
    characterSheet.cleanup();
    currentRoom = null;
    showRoomSelection();
    loadRooms();
  }
  showMessage(message, 'error');
}

// The host deleted the room this page is in (or its world)
function leaveDeletedRoom() {
  if (isAnonymous && guestTokenKey) localStorage.removeItem(guestTokenKey);
  exitRoom(i18n.t('messages.roomDeletedByHost'));
}

// The server took this page out of the room: the host gave it a new key (a guest's token is
// kept, to come back to the same character with the new key), or the guest's character was
// taken on another device (the token no longer proves it is this browser's)
function leaveRemovedRoom(reason) {
  if (reason === 'characterTaken') {
    if (isAnonymous && guestTokenKey) localStorage.removeItem(guestTokenKey);
    exitRoom(i18n.t('messages.characterTakenElsewhere'));
  } else {
    exitRoom(i18n.t('messages.removedByNewKey'));
  }
}

// Host: a new key for the room. Whoever came in with the old one is out; players come back
// with the new key to their own characters.
async function handleNewRoomKey() {
  if (!currentRoom) return;
  const roomId = currentRoom.id;
  if (!(await confirmDialog(i18n.t('messages.confirmNewRoomKey')))) return;
  if (!currentRoom || currentRoom.id !== roomId) return;
  try {
    const { roomKey } = await api.changeRoomKey(roomId);
    if (currentRoom && currentRoom.id === roomId) showRoomKey(roomKey);
    showMessage(i18n.t('messages.roomKeyChanged', { key: roomKey }), 'success');
  } catch (error) {
    showMessage(error.message || i18n.t('messages.failedToChangeRoomKey'), 'error');
  }
}

function showRoomKey(roomKey) {
  currentRoom.unique_key = roomKey;
  const roomKeyEl = document.getElementById('room-key-value');
  if (roomKeyEl) roomKeyEl.textContent = roomKey;
  setupCopyButton(roomKey);
}

// ---- Account ----

function clearAccountForm() {
  for (const id of ['current-password', 'new-password', 'new-password-repeat', 'delete-account-password']) {
    const input = document.getElementById(id);
    if (input) input.value = '';
  }
}

// A new password ends every session of the account; this page goes on with the new token
async function handleChangePassword() {
  const currentPassword = document.getElementById('current-password').value;
  const newPassword = document.getElementById('new-password').value;
  const repeated = document.getElementById('new-password-repeat').value;

  if (!currentPassword || !newPassword) {
    showMessage(i18n.t('account.fillPasswords'), 'error');
    return;
  }
  if (newPassword !== repeated) {
    showMessage(i18n.t('account.passwordsDiffer'), 'error');
    return;
  }

  // The server ends this page's connection too, along with the old session
  socket.endingSession = true;
  try {
    const response = await api.changePassword(currentPassword, newPassword);
    token = response.token;
    localStorage.setItem('token', token);
    api.setToken(token);
    socket.connect(token);
    setupSocketListeners();
    clearAccountForm();
    showMessage(i18n.t('account.passwordChanged'), 'success');
  } catch (error) {
    showMessage(tooManyAttemptsMessage(error) || error.message || i18n.t('account.failedToChangePassword'), 'error');
  } finally {
    socket.endingSession = false;
  }
}

async function handleDeleteAccount() {
  const password = document.getElementById('delete-account-password').value;
  if (!password) {
    showMessage(i18n.t('account.enterPassword'), 'error');
    return;
  }
  if (!(await confirmDialog(i18n.t('account.deleteConfirm'), { danger: true }))) return;

  socket.endingSession = true;
  try {
    await api.deleteAccount(password);
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    resetToSignedOut();
    showMessage(i18n.t('account.deleted'), 'success');
  } catch (error) {
    showMessage(tooManyAttemptsMessage(error) || error.message || i18n.t('account.failedToDelete'), 'error');
  } finally {
    socket.endingSession = false;
  }
}

// Ends every session of the account, on every device: this page signs out too
async function handleSignOutEverywhere() {
  if (!(await confirmDialog(i18n.t('account.signOutEverywhereConfirm')))) return;

  socket.endingSession = true;
  try {
    await api.signOutEverywhere();
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    resetToSignedOut();
    showAuthSection();
    showMessage(i18n.t('account.signedOutEverywhere'), 'success');
  } catch (error) {
    showMessage(error.message || i18n.t('account.failedToSignOutEverywhere'), 'error');
  } finally {
    socket.endingSession = false;
  }
}

function handleRollDice(diceValue) {
  if (!currentRoom) return;

  if (!diceValue) {
    showMessage(i18n.t('messages.selectDiceFirst'), 'error');
    return;
  }

  // Server expects 'd' prefix format
  socket.rollDice(currentRoom.id, { diceType: `d${diceValue}` }, { hidden: hiddenRollChosen() });
}

// The dice written in the field: 3к6×5, 2к6+6, 1к3+1к4… (the server reads and rolls them)
function handleRollExpression() {
  if (!currentRoom) return;
  const input = document.getElementById('dice-expression-input');
  const expression = input.value.trim();
  if (!expression) {
    showMessage(i18n.t('dice.enterExpression'), 'error');
    return;
  }
  socket.rollDice(currentRoom.id, { expression }, { hidden: hiddenRollChosen() });
}

// Socket listeners
function setupSocketListeners() {
  debugLog('Setting up main socket listeners...');
  
  socket.onRoomState((data) => {
    debugLog('Room state received:', data);
    debugLog('Room unique_key:', data.room?.unique_key);
    debugLog('Is anonymous:', isAnonymous, 'currentUser:', currentUser);
    
    // Update current room data
    currentRoom = data.room;
    
    // Update UI elements
    const roomNameEl = document.getElementById('room-name');
    const roomKeyEl = document.getElementById('room-key-value');
    
    debugLog('Room key element found:', !!roomKeyEl);
    
    if (roomNameEl) {
      roomNameEl.textContent = data.room.name;
      debugLog('Set room name to:', data.room.name);
    }
    
    if (roomKeyEl) {
      const keyValue = data.room.unique_key || '—';
      roomKeyEl.textContent = keyValue;
      debugLog('Set room key to:', keyValue);
    } else {
      console.error('Room key element not found!');
      showMessage(i18n.t('messages.roomKeyElementNotFound'), 'error');
    }

    updateParticipants(data.participants);
    showDiceHistory(data.diceHistory);

    // Setup copy button with error handling
    setupCopyButton(data.room.unique_key);
    
    // Initialize room editor for all users with config
    const isHost = !isAnonymous && currentUser && data.room.host_id === currentUser.id;
    debugLog('Initializing roomEditor - isHost:', isHost, 'hasConfig:', !!data.config);
    
    // Show clear dice button for host
    const clearDiceBtn = document.getElementById('clear-dice-results-btn');
    if (clearDiceBtn) {
      clearDiceBtn.style.display = isHost ? 'block' : 'none';
    }
    
    // Show toggle dice permission button for host
    const togglePermBtn = document.getElementById('toggle-dice-permission-btn');
    if (togglePermBtn) {
      togglePermBtn.style.display = isHost ? 'block' : 'none';
    }
    
    // Initialize dice permission UI
    if (data.config) {
      const allowClientDiceRolls = data.config.allowClientDiceRolls !== false; // Default to true
      updateDicePermissionUI(allowClientDiceRolls);
    }
    
    // The new key button and hidden rolls, for the host
    document.getElementById('new-room-key-btn').classList.toggle('hidden', !isHost);
    showHiddenRollControl(isHost);

    // The name tokens and rolls go by: the host's may be one taken in this room
    nameInRoom = isAnonymous
      ? anonymousNickname
      : (isHost && data.room.host_display_name) || currentUser.username;

    // Setup display name control for host
    setupDisplayNameControl(isHost);
    
    // Get display name for anonymous users (use the nickname they entered when joining)
    const displayName = isAnonymous ? anonymousNickname : null;
    
    // Initialize character sheet for all users (including anonymous)
    const charactersTab = document.getElementById('characters-tab');
    if (isAnonymous) {
      debugLog('Initializing for anonymous user with display name:', displayName);
      roomEditor.init(data.room, false, data.config);
      roomEditor.setParticipants(data.participants);
      roomEditor.setCurrentUsername(displayName);
      characterSheet.init(data.room, false, null, displayName, guestCharacterId);
      if (charactersTab) charactersTab.style.display = 'block';
    } else if (currentUser && data.room.host_id === currentUser.id) {
      // Authenticated host
      debugLog('Initializing roomEditor for authenticated host');
      roomEditor.init(data.room, true, data.config);
      roomEditor.setParticipants(data.participants);
      roomEditor.setCurrentUsername(nameInRoom);
      characterSheet.init(data.room, true, currentUser, null);
      if (charactersTab) charactersTab.style.display = 'block';
    } else {
      // Authenticated non-host
      debugLog('Initializing roomEditor for authenticated non-host');
      roomEditor.init(data.room, false, data.config);
      roomEditor.setParticipants(data.participants);
      roomEditor.setCurrentUsername(currentUser.username);
      characterSheet.init(data.room, false, currentUser, null);
      if (charactersTab) charactersTab.style.display = 'block';
    }
  });

  socket.onRollResult((data) => {
    displayRollResult(data);
  });

  socket.onClearDiceResults(() => {
    debugLog('Clear dice results received');
    const resultsDiv = document.getElementById('dice-results');
    if (resultsDiv) {
      resultsDiv.innerHTML = '';
    }
  });

  socket.onDicePermissionChanged((data) => {
    updateDicePermissionUI(data.allowClientDiceRolls);
    // The editor's copy of the config, which the host's page saves
    if (roomEditor.roomConfig) roomEditor.roomConfig.allowClientDiceRolls = data.allowClientDiceRolls;
  });

  socket.onUserJoined((data) => {
    showMessage(`${data.username} ${i18n.t('messages.userJoined')}`, 'info');
  });

  socket.onUserLeft((data) => {
    showMessage(`${data.username} ${i18n.t('messages.userLeft')}`, 'info');
  });

  socket.onParticipantsUpdate((data) => {
    updateParticipants(data.participants);
    if (roomEditor && roomEditor.currentRoom) {
      roomEditor.setParticipants(data.participants);
    }
  });

  socket.onNameChanged((data) => {
    // Our own new name in this room (the account keeps its own): tokens and rolls go by it
    if (!isAnonymous && currentUser && data.userId === currentUser.id) {
      nameInRoom = data.newName;
      roomEditor.setCurrentUsername(data.newName);
      const input = document.getElementById('display-name-input');
      if (input) input.value = data.newName;
    }
    showMessage(`${data.oldName} ${i18n.t('messages.nameChanged')} ${data.newName}`, 'info');
  });

  socket.onRoomDeleted((data) => {
    // The host who deleted it from this page is already leaving (handleDeleteRoom)
    if (!currentRoom || currentRoom.id !== data.roomId || deletingRoomId === data.roomId) return;
    leaveDeletedRoom();
  });

  socket.onRoomRemoved((data) => {
    if (!currentRoom || currentRoom.id !== data.roomId) return;
    leaveRemovedRoom(data.reason);
  });

  // The host's page: the key changed (here, or on another of the host's pages)
  socket.onRoomKeyChanged((data) => {
    if (!currentRoom || currentRoom.id !== data.roomId) return;
    showRoomKey(data.roomKey);
  });

  socket.onCharacterCreated((data) => {
    // Reload characters when a new one is created
    if (characterSheet && characterSheet.currentRoom) {
      characterSheet.loadCharacters();
    }
    if (roomEditor && roomEditor.currentRoom) {
      // Add player to current map if it's a map
      setTimeout(() => {
        if (characterSheet.characters) {
          roomEditor.setCharacters(characterSheet.characters);
        }
      }, 100);
    }
  });

  // character:updated is handled by characterSheet (it also updates the map tokens)

  socket.onBackgroundUpdate((data) => {
    // Update room background when changed by host
    if (roomEditor && roomEditor.roomConfig) {
      roomEditor.roomConfig.backgroundImage = data.backgroundImage;
      roomEditor.applyRoomBackground();
    }
  });

  socket.onError((data) => {
    // An ended session is told by handleSessionExpired
    if (data?.code === 'TOKEN_INVALID') return;
    showMessage(tooManyAttemptsMessage(data) || i18n.serverMessage(data?.message) || i18n.t('messages.requestFailed'), 'error');
  });
}

// UI functions
function showAuthSection() {
  quickJoinSection.classList.add('hidden');
  authSection.classList.remove('hidden');
  mainSection.classList.add('hidden');
}

function showMainSection() {
  quickJoinSection.classList.add('hidden');
  authSection.classList.add('hidden');
  mainSection.classList.remove('hidden');
  document.getElementById('current-user').textContent = currentUser.username;
  worldManager.initialize();
  loadRooms();
  showRoomSelection();
}

function showRoomSelection() {
  roomSelection.classList.remove('hidden');
  roomView.classList.add('hidden');
}

// Entering a room: nothing of the previous room stays on screen (its tabs and dice would act
// on a room the page has not loaded). The room's own content comes with its state (room:state).
function resetRoomView() {
  roomEditor.showLoading();
  characterSheet.showLoading();
  document.getElementById('participants-list').innerHTML = '';
  document.getElementById('dice-results').innerHTML = '';
  showHiddenRollControl(false);
}

function showRoomView(isHost = false) {
  resetRoomView();
  roomSelection.classList.add('hidden');
  roomView.classList.remove('hidden');
  
  // Add host-view class if user is host
  if (isHost) {
    roomView.classList.add('host-view');
    
    // Show clear dice button for host
    const clearDiceBtn = document.getElementById('clear-dice-results-btn');
    if (clearDiceBtn) clearDiceBtn.style.display = 'block';
    
    // Show toggle dice permission button for host
    const togglePermBtn = document.getElementById('toggle-dice-permission-btn');
    if (togglePermBtn) togglePermBtn.style.display = 'block';
  } else {
    roomView.classList.remove('host-view');
  }
   
  setupRoomKeyInfo();
}

function showRoomViewAnonymous() {
  debugLog('showRoomViewAnonymous called with currentRoom:', currentRoom);
  resetRoomView();
  
  quickJoinSection.classList.add('hidden');
  mainSection.classList.remove('hidden');
  roomSelection.classList.add('hidden');
  roomView.classList.remove('hidden');
  
  // Anonymous users are never hosts
  roomView.classList.remove('host-view');
  document.getElementById('new-room-key-btn').classList.add('hidden');
  
  // Hide authenticated-only elements
  const header = document.querySelector('header');
  if (header) header.style.display = 'none';
  
  setupRoomKeyInfo();
}

function setupRoomKeyInfo()
{
  // Update room display with current room data
  const roomNameEl = document.getElementById('room-name');
  const roomKeyEl = document.getElementById('room-key-value');
  
  debugLog('Found elements - name:', !!roomNameEl, 'key:', !!roomKeyEl);
  
  if (roomNameEl && currentRoom) {
    roomNameEl.textContent = currentRoom.name;
    debugLog('Set initial room name to:', currentRoom.name);
  }
  
  if (roomKeyEl && currentRoom && currentRoom.unique_key) {
    roomKeyEl.textContent = currentRoom.unique_key;
    debugLog('Set initial room key to:', currentRoom.unique_key);
  } else {
    debugLog('Cannot set room key - element:', !!roomKeyEl, 'currentRoom:', !!currentRoom, 'unique_key:', currentRoom?.unique_key);
  }
  
  // Setup copy button
  if (currentRoom && currentRoom.unique_key) {
    setupCopyButton(currentRoom.unique_key);
  }
}

function updateDicePermissionUI(allowClientDiceRolls) {
  const isHost = currentUser && currentRoom && currentRoom.host_id === currentUser.id;
  const toggleBtn = document.getElementById('toggle-dice-permission-btn');
  const diceButtons = document.getElementById('dice-buttons');
  
  // Update toggle button text for host
  if (isHost && toggleBtn) {
    if (allowClientDiceRolls) {
      toggleBtn.textContent = i18n.t('room.disableClientDiceRolls');
      toggleBtn.classList.add('active');
    } else {
      toggleBtn.textContent = i18n.t('room.allowClientDiceRolls');
      toggleBtn.classList.remove('active');
    }
  }
  
  // Enable/disable dice buttons for non-host users
  if (!isHost && diceButtons) {
    if (allowClientDiceRolls) {
      diceButtons.classList.remove('disabled');
      diceButtons.style.pointerEvents = 'auto';
      diceButtons.style.opacity = '1';
    } else {
      diceButtons.classList.add('disabled');
      diceButtons.style.pointerEvents = 'none';
      diceButtons.style.opacity = '0.5';
    }
  }

  // The dice field too (the server refuses players' rolls anyway)
  const expressionRow = document.getElementById('dice-expression');
  const canRoll = isHost || allowClientDiceRolls;
  expressionRow?.classList.toggle('disabled', !canRoll);
  expressionRow?.querySelectorAll('input, button').forEach((el) => { el.disabled = !canRoll; });
}

// The host may roll so that only they see the result; nobody else has the choice
function showHiddenRollControl(isHost) {
  const control = document.getElementById('hidden-roll-control');
  if (!control) return;
  control.classList.toggle('hidden', !isHost);
  if (!isHost) document.getElementById('hidden-roll-checkbox').checked = false;
}

function updateParticipants(participants) {
  const list = document.getElementById('participants-list');
  list.innerHTML = '';

  participants.forEach(participant => {
    const li = document.createElement('li');
    li.className = 'participant-item';
    
    const roleClass = participant.role === 'host' ? 'role-host' : 
                      participant.role === 'player' ? 'role-player' : 'role-guest';
    const roleLabel = participant.role === 'host' ? '👑' : 
                      participant.role === 'player' ? '🎮' : '👤';
    
    li.innerHTML = `
      <span class="participant-name">${escapeHtml(participant.username)}</span>
      <span class="participant-role ${roleClass}">${roleLabel}</span>
    `;
    list.appendChild(li);
  });
}

// The list shows the latest rolls, newest first: as many as the server sends on entering a room
// (DICE_HISTORY_SIZE in server/services/dice.service.js)
const DICE_RESULTS_SHOWN = 10;

function addRollToList(data) {
  const resultsDiv = document.getElementById('dice-results');
  const resultEl = document.createElement('div');
  resultEl.className = `roll-result ${data.resultType || ''}${data.hidden ? ' hidden-roll' : ''}`;
  resultEl.textContent = describeRoll(data).text;
  resultsDiv.prepend(resultEl);

  while (resultsDiv.children.length > DICE_RESULTS_SHOWN) {
    resultsDiv.removeChild(resultsDiv.lastChild);
  }
}

function displayRollResult(data) {
  addRollToList(data);
  showDiceAnimation(data);
}

// The room's latest rolls (room:state, oldest first), listed without the animation
function showDiceHistory(history) {
  document.getElementById('dice-results').innerHTML = '';
  (Array.isArray(history) ? history : []).forEach(addRollToList);
}

// Dice animation queue
const diceAnimationQueue = [];
let isShowingDiceAnimation = false;

function showDiceAnimation(data) {
  // Check if queue is full (max 4)
  if (diceAnimationQueue.length >= 4) {
    return; // Don't add to queue if already 4 waiting
  }
  
  // Add to queue
  diceAnimationQueue.push(data);
  
  // Start processing queue if not already showing animation
  if (!isShowingDiceAnimation) {
    processNextDiceAnimation();
  }
}

function processNextDiceAnimation() {
  // Check if queue is empty
  if (diceAnimationQueue.length === 0) {
    isShowingDiceAnimation = false;
    return;
  }
  
  isShowingDiceAnimation = true;
  const data = diceAnimationQueue.shift(); // Get first item from queue
  
  const overlay = document.getElementById('dice-roll-overlay');
  const resultText = overlay.querySelector('.dice-result-text');
  
  if (!overlay || !resultText) {
    processNextDiceAnimation(); // Try next in queue
    return;
  }
  
  resultText.textContent = describeRoll(data).short;
  overlay.dataset.level = data.resultType || '';
  
  // Reset animation by removing classes and forcing reflow
  overlay.classList.remove('show');
  overlay.classList.add('hidden');
  
  // Force reflow to reset all animations
  void overlay.offsetHeight;
  
  // Show overlay with animation
  overlay.classList.remove('hidden');
  // Use setTimeout to ensure class is removed before adding
  setTimeout(() => {
    overlay.classList.add('show');
  }, 10);
  
  // Hide after 1 second and process next
  setTimeout(() => {
    overlay.classList.remove('show');
    setTimeout(() => {
      overlay.classList.add('hidden');
      // Process next animation in queue
      processNextDiceAnimation();
    }, 200); // Wait for fade out animation
  }, 1000);
}

function setupCopyButton(roomKey) {
  const copyBtn = document.getElementById('copy-room-key-btn');
  if (!copyBtn || !roomKey) return;
  
  // Use onclick to prevent duplicate listeners
  copyBtn.onclick = async () => {
    try {
      await navigator.clipboard.writeText(roomKey);
      showMessage(i18n.t('messages.roomKeyCopied'), 'success');
    } catch (error) {
      // Fallback for browsers without clipboard API
      const textArea = document.createElement('textarea');
      textArea.value = roomKey;
      textArea.style.position = 'fixed';
      textArea.style.opacity = '0';
      document.body.appendChild(textArea);
      textArea.select();
      try {
        document.execCommand('copy');
        showMessage(i18n.t('messages.roomKeyCopied'), 'success');
      } catch (err) {
        showMessage(i18n.t('messages.failedToCopyRoomKey'), 'error');
      }
      document.body.removeChild(textArea);
    }
  };
}

function setupDisplayNameControl(isHost) {
  const control = document.getElementById('display-name-control');
  const input = document.getElementById('display-name-input');
  const updateBtn = document.getElementById('update-name-btn');

  if (!control || !input || !updateBtn) return;

  if (isHost) {
    control.classList.remove('hidden');
    
    // Set current name
    input.value = nameInRoom || '';

    // Use onclick to prevent duplicate listeners
    updateBtn.onclick = handleUpdateDisplayName;
    
    // Handle enter key
    input.onkeypress = (e) => {
      if (e.key === 'Enter') {
        handleUpdateDisplayName();
      }
    };
  } else {
    control.classList.add('hidden');
  }
}

function handleUpdateDisplayName() {
  if (!currentRoom) return;

  const input = document.getElementById('display-name-input');
  const newName = input.value.trim();

  if (!newName) {
    showMessage(i18n.t('messages.enterDisplayName'), 'error');
    return;
  }

  if (newName.length > 30) {
    showMessage(i18n.t('messages.nameTooLong'), 'error');
    return;
  }

  // The page takes the name once the server agrees (user:nameChanged): it may be taken
  socket.updateDisplayName(currentRoom.id, newName);
}

// Start the app
init();
