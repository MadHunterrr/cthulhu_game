// Socket.io client wrapper
const SOCKET_URL = 'http://localhost:3000';

class SocketClient {
  constructor() {
    this.socket = null;
    this.connected = false;
  }

  connect(token) {
    if (this.socket) {
      this.socket.disconnect();
    }

    this.socket = io(SOCKET_URL, {
      auth: { token }
    });

    this.socket.on('connect', () => {
      this.connected = true;
      console.log('Socket connected');
    });

    this.socket.on('disconnect', () => {
      this.connected = false;
      console.log('Socket disconnected');
    });

    this.socket.on('connect_error', (error) => {
      console.error('Socket connection error:', error);
    });
  }

  connectAnonymous(nickname) {
    if (this.socket) {
      this.socket.disconnect();
    }

    console.log('Connecting socket anonymously as:', nickname);
    this.socket = io(SOCKET_URL, {
      auth: { nickname }
    });

    this.socket.on('connect', () => {
      this.connected = true;
      console.log('Socket connected anonymously as', nickname);
      console.log('Socket ID:', this.socket.id);
    });

    this.socket.on('disconnect', () => {
      this.connected = false;
      console.log('Socket disconnected');
    });

    this.socket.on('connect_error', (error) => {
      console.error('Socket connection error:', error);
    });
  }

  disconnect() {
    if (this.socket) {
      this.socket.disconnect();
      this.socket = null;
      this.connected = false;
    }
  }

  // Room management
  joinRoom(roomId, roomKey = null) {
    if (!this.socket) {
      console.error('Cannot join room: socket not initialized');
      return;
    }
    console.log('Joining room:', { roomId, roomKey });
    if (roomKey) {
      this.socket.emit('room:join', { roomKey });
    } else if (roomId) {
      this.socket.emit('room:join', { roomId });
    }
  }

  leaveRoom(roomId) {
    if (!this.socket) return;
    this.socket.emit('room:leave', { roomId });
  }

  // Dice rolling
  rollDice(roomId, diceType, skillValue = null) {
    if (!this.socket) return;
    this.socket.emit('dice:roll', {
      roomId,
      diceType,
      skillValue
    });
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
    console.log('Emitting scene:change:', { roomId, sceneId, subsceneId });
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
    console.log('Emitting scene:current:', { roomId, sceneId, subsceneId });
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
    console.log('Emitting scene:list:', { roomId, scenesCount: scenes.length });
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
    console.log('Emitting room:backgroundUpdate:', { roomId });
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
    console.log('Emitting player:positionUpdate:', { roomId, sceneId, subsceneId, username, x, y });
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
    console.log('Registering room:state listener');
    this.socket.on('room:state', (data) => {
      console.log('Socket received room:state event:', data);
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
    console.log('Registering scene:update listener');
    this.socket.on('scene:update', (data) => {
      console.log('Socket received scene:update event:', data);
      callback(data);
    });
  }

  onCurrentSceneUpdate(callback) {
    if (!this.socket) {
      console.error('Cannot register current scene listener: socket not initialized');
      return;
    }
    this.socket.off('scene:current');
    console.log('Registering scene:current listener');
    this.socket.on('scene:current', (data) => {
      console.log('Socket received scene:current event:', data);
      callback(data);
    });
  }

  onSceneListUpdate(callback) {
    if (!this.socket) {
      console.error('Cannot register scene list listener: socket not initialized');
      return;
    }
    this.socket.off('scene:list');
    console.log('Registering scene:list listener');
    this.socket.on('scene:list', (data) => {
      console.log('Socket received scene:list event:', data);
      callback(data);
    });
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
