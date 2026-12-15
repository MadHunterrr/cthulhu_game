import { debugLog } from './utils.js';

// Socket.io client wrapper.
// The server serves this client, so the socket connects to the page's own origin.

// Server's code for a missing, invalid or expired token (see server/utils/tokens.js)
const TOKEN_INVALID = 'TOKEN_INVALID';

class SocketClient {
  constructor() {
    this.socket = null;
    this.connected = false;
    // The room this client is in: re-joined automatically after a reconnect
    this.activeRoom = null;
    // Set once by main.js: { onConnectionLost, onConnectionRestored, onAuthError }
    this.lifecycleHandlers = {};
    // While this page changes the account's password or deletes it: the server ends the
    // account's connections, this page's one too, and this page goes on by itself
    this.endingSession = false;
  }

  setLifecycleHandlers(handlers) {
    this.lifecycleHandlers = handlers || {};
  }

  // token: a registered user's token or a room guest's token
  connect(token) {
    this.disconnect();

    const socket = io({ auth: { token } });
    this.socket = socket;
    let connectionLost = false;

    socket.on('connect', () => {
      if (this.socket !== socket) return;
      this.connected = true;
      debugLog('Socket connected, socket ID:', socket.id);

      // A new connection is a new server-side socket that is in no room yet
      if (this.activeRoom) {
        this.emitJoin();
      }

      if (connectionLost) {
        connectionLost = false;
        this.lifecycleHandlers.onConnectionRestored?.();
      }
    });

    socket.on('disconnect', (reason) => {
      if (this.socket !== socket) return;
      this.connected = false;
      debugLog('Socket disconnected:', reason);

      // Our own disconnect() is not a lost connection; outside a room nobody needs to know
      if (reason !== 'io client disconnect' && this.activeRoom) {
        connectionLost = true;
        this.lifecycleHandlers.onConnectionLost?.();
      }
    });

    socket.on('connect_error', (error) => {
      if (this.socket !== socket) return;
      console.error('Socket connection error:', error.message);

      // The server refused the token: socket.io does not retry, the session is over
      if (error.data?.code === TOKEN_INVALID) {
        this.lifecycleHandlers.onAuthError?.();
      }
    });

    // The token ended while connected: a guest's when the room's key changed or the character
    // moved to another device (on joining the room)...
    socket.on('error', (data) => {
      if (this.socket !== socket) return;
      if (data?.code === TOKEN_INVALID) this.lifecycleHandlers.onAuthError?.();
    });

    // ...a user's when the password changed or the account was deleted elsewhere
    socket.on('session:ended', () => {
      if (this.socket !== socket || this.endingSession) return;
      this.lifecycleHandlers.onAuthError?.();
    });
  }

  // Guests connect with the guest token issued when they joined the room
  connectGuest(guestToken) {
    this.connect(guestToken);
  }

  disconnect() {
    this.activeRoom = null;
    if (this.socket) {
      this.socket.disconnect();
      this.socket = null;
      this.connected = false;
    }
  }

  // Room management. If the socket is still connecting, the join is sent on connect.
  joinRoom(roomId, roomKey = null) {
    if (!this.socket) {
      console.error('Cannot join room: socket not initialized');
      return;
    }
    if (!roomKey && !roomId) return;

    this.activeRoom = roomKey ? { roomKey } : { roomId };
    if (this.socket.connected) {
      this.emitJoin();
    }
  }

  emitJoin() {
    debugLog('Joining room:', this.activeRoom);
    this.socket.emit('room:join', this.activeRoom);
  }

  leaveRoom(roomId) {
    this.activeRoom = null;
    if (!this.socket) return;
    this.socket.emit('room:leave', { roomId });
  }

  // Dice rolling. roll: { diceType: 'd20' }, { expression: '3d6×5' } or { check: { kind, label,
  // value, bonus, penalty, characterId, sanityLoss } }; hidden: the host's roll only the host sees
  rollDice(roomId, roll, { hidden = false } = {}) {
    if (!this.socket) return;
    this.socket.emit('dice:roll', { roomId, ...roll, ...(hidden ? { hidden: true } : {}) });
  }

  // What may follow a roll (see server/socket/rolls.handlers.js): pushing a failed check, Luck
  // spent on a check (level: success, hard_success or extreme_success), a roll applied to a
  // sheet (a Sanity loss to its character, damage to characterId; armor: less its armor)
  pushRoll(roomId, rollId) {
    this.emit('dice:roll', { roomId, push: rollId });
  }

  spendLuck(roomId, rollId, level) {
    this.emit('roll:spendLuck', { roomId, rollId, level });
  }

  applyRoll(roomId, rollId, { characterId = null, armor = false } = {}) {
    this.emit('roll:apply', { roomId, rollId, ...(characterId ? { characterId } : {}), armor });
  }

  // The development phase of a character; a new day of play (the host's)
  developCharacter(roomId, characterId, { recoverLuck = false } = {}) {
    this.emit('character:develop', { roomId, characterId, recoverLuck });
  }

  startNewDay(roomId) {
    this.emit('party:newDay', { roomId });
  }

  // The order of a fight (the host's): action start, next, previous, add, remove, readied, end
  updateCombat(roomId, action, extra = {}) {
    this.emit('combat:update', { roomId, action, ...extra });
  }

  // The chat: to is { userId } or { characterId } for a whisper
  sendChat(roomId, body, to = null) {
    this.emit('chat:send', { roomId, body, ...(to ? { to } : {}) });
  }

  clearChat(roomId) {
    this.emit('chat:clear', { roomId });
  }

  emit(event, data) {
    if (!this.socket) return;
    this.socket.emit(event, data);
  }

  // Listeners for the server's events: one per event and socket (main.js sets them up for each
  // new socket), so a listener set again replaces the one before
  listen(event, callback) {
    if (!this.socket) return;
    this.socket.off(event);
    this.socket.on(event, callback);
  }

  // The token for the next connections (after a reconnect): a renewed session's
  updateToken(token) {
    if (this.socket) this.socket.auth = { token };
  }

  clearDiceResults(roomId) {
    if (!this.socket) return;
    this.socket.emit('dice:clear', { roomId });
  }

  toggleDicePermission(roomId) {
    if (!this.socket) return;
    this.socket.emit('dice:togglePermission', { roomId });
  }

  // Scene management
  changeScene(roomId, sceneId, subsceneId) {
    if (!this.socket) {
      console.error('Cannot change scene: socket not initialized');
      return;
    }
    debugLog('Emitting scene:change:', { roomId, sceneId, subsceneId });
    this.socket.emit('scene:change', {
      roomId,
      sceneId,
      subsceneId
    });
  }

  updateCurrentScene(roomId, sceneId, subsceneId) {
    if (!this.socket) {
      console.error('Cannot update current scene: socket not initialized');
      return;
    }
    debugLog('Emitting scene:current:', { roomId, sceneId, subsceneId });
    this.socket.emit('scene:current', {
      roomId,
      sceneId,
      subsceneId
    });
  }

  updateSceneList(roomId, scenes) {
    if (!this.socket) {
      console.error('Cannot update scene list: socket not initialized');
      return;
    }
    debugLog('Emitting scene:list:', { roomId, scenesCount: scenes.length });
    this.socket.emit('scene:list', {
      roomId,
      scenes
    });
  }

  // Background management
  broadcastBackground(roomId, backgroundImage) {
    if (!this.socket) {
      console.error('Cannot broadcast background: socket not initialized');
      return;
    }
    debugLog('Emitting room:backgroundUpdate:', { roomId });
    this.socket.emit('room:backgroundUpdate', {
      roomId,
      backgroundImage
    });
  }

  // Player position management
  broadcastPlayerPosition(roomId, sceneId, subsceneId, username, x, y) {
    if (!this.socket) {
      console.error('Cannot broadcast player position: socket not initialized');
      return;
    }
    debugLog('Emitting player:positionUpdate:', { roomId, sceneId, subsceneId, username, x, y });
    this.socket.emit('player:positionUpdate', {
      roomId,
      sceneId,
      subsceneId,
      username,
      x,
      y
    });
  }

  // Event listeners
  onRoomState(callback) {
    if (!this.socket) {
      console.error('Cannot register room state listener: socket not initialized');
      return;
    }
    debugLog('Registering room:state listener');
    this.socket.on('room:state', (data) => {
      debugLog('Socket received room:state event:', data);
      callback(data);
    });
  }

  onSceneUpdate(callback) {
    if (!this.socket) {
      console.error('Cannot register scene update listener: socket not initialized');
      return;
    }
    // Remove existing listeners to prevent duplicates
    this.socket.off('scene:update');
    debugLog('Registering scene:update listener');
    this.socket.on('scene:update', (data) => {
      debugLog('Socket received scene:update event:', data);
      callback(data);
    });
  }

  onCurrentSceneUpdate(callback) {
    if (!this.socket) {
      console.error('Cannot register current scene listener: socket not initialized');
      return;
    }
    this.socket.off('scene:current');
    debugLog('Registering scene:current listener');
    this.socket.on('scene:current', (data) => {
      debugLog('Socket received scene:current event:', data);
      callback(data);
    });
  }

  onSceneListUpdate(callback) {
    if (!this.socket) {
      console.error('Cannot register scene list listener: socket not initialized');
      return;
    }
    this.socket.off('scene:list');
    debugLog('Registering scene:list listener');
    this.socket.on('scene:list', (data) => {
      debugLog('Socket received scene:list event:', data);
      callback(data);
    });
  }

  // Players: the host saved scenes or dice (sent by the server, without images)
  onScenesUpdate(callback) {
    if (!this.socket) return;
    this.socket.off('room:scenesUpdate');
    this.socket.on('room:scenesUpdate', callback);
  }

  onRollResult(callback) {
    if (!this.socket) return;
    this.socket.on('dice:result', callback);
  }

  onClearDiceResults(callback) {
    if (!this.socket) return;
    this.socket.on('dice:clear', callback);
  }

  onDicePermissionChanged(callback) {
    if (!this.socket) return;
    this.socket.on('dice:permissionChanged', callback);
  }

  onUserJoined(callback) {
    if (!this.socket) return;
    this.socket.on('user:joined', callback);
  }

  onUserLeft(callback) {
    if (!this.socket) return;
    this.socket.on('user:left', callback);
  }

  onUserDisconnected(callback) {
    if (!this.socket) return;
    this.socket.on('user:disconnected', callback);
  }

  onParticipantsUpdate(callback) {
    if (!this.socket) return;
    this.socket.on('participants:update', callback);
  }

  updateDisplayName(roomId, newName) {
    if (!this.socket) return;
    this.socket.emit('user:updateName', { roomId, newName });
  }

  onNameChanged(callback) {
    if (!this.socket) return;
    this.socket.on('user:nameChanged', callback);
  }

  // The host deleted the room (or its world); the server has already taken this socket out
  onRoomDeleted(callback) {
    if (!this.socket) return;
    this.socket.on('room:deleted', callback);
  }

  // This page is out of the room: { roomId, reason }, reason 'keyChanged' (the host gave the
  // room a new key) or 'characterTaken' (the guest's character went to another device)
  onRoomRemoved(callback) {
    if (!this.socket) return;
    this.socket.on('room:removed', callback);
  }

  // The host's pages: the host saved the room's config ({ roomId, revision })
  onRoomConfigChanged(callback) {
    if (!this.socket) return;
    this.socket.on('room:configChanged', callback);
  }

  // Host: the room's new key, { roomId, roomKey } (changed on this page or another)
  onRoomKeyChanged(callback) {
    if (!this.socket) return;
    this.socket.on('room:keyChanged', callback);
  }

  onCharacterCreated(callback) {
    if (!this.socket) return;
    this.socket.on('character:created', callback);
  }

  onCharacterUpdated(callback) {
    if (!this.socket) return;
    this.socket.on('character:updated', callback);
  }

  onCharacterDeleted(callback) {
    if (!this.socket) return;
    this.socket.on('character:deleted', callback);
  }

  onBackgroundUpdate(callback) {
    if (!this.socket) return;
    this.socket.on('room:backgroundUpdate', callback);
  }

  onPlayerPositionUpdate(callback) {
    if (!this.socket) return;
    this.socket.on('player:positionUpdate', callback);
  }

  onError(callback) {
    if (!this.socket) return;
    this.socket.on('error', callback);
  }
}

export const socket = new SocketClient();
