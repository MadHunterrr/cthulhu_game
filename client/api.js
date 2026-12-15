import { i18n } from './i18n.js';

// API configuration. The server serves this client, so the API is on the page's own origin.
const API_URL = '/api';

// Server's code for a missing, invalid or expired token (see server/utils/tokens.js)
const TOKEN_INVALID = 'TOKEN_INVALID';

class API {
  constructor() {
    this.token = null;
    // Set by main.js: called when the server rejects our token (e.g. it expired)
    this.onSessionExpired = null;
  }

  setToken(token) {
    this.token = token;
  }

  async request(endpoint, options = {}) {
    const headers = {
      'Content-Type': 'application/json',
      ...options.headers
    };

    const sentToken = this.token;
    if (sentToken) {
      headers['Authorization'] = `Bearer ${sentToken}`;
    }

    const response = await fetch(`${API_URL}${endpoint}`, {
      ...options,
      headers
    });

    // Error pages (e.g. a proxy's 502) are not JSON
    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      // The server's text, in the interface's language; serverError keeps it as it came
      const error = new Error(i18n.serverMessage(data.error) || i18n.t('messages.requestFailed'));
      error.serverError = data.error;
      error.status = response.status;
      error.code = data.code;
      error.retryAfter = data.retryAfter;

      // Only if the token is still the current one: an old request must not end a new session
      if (response.status === 401 && data.code === TOKEN_INVALID && sentToken && sentToken === this.token) {
        this.onSessionExpired?.();
      }

      throw error;
    }

    return data;
  }

  // Auth
  async register(username, email, password) {
    return this.request('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username, email, password })
    });
  }

  async login(username, password) {
    return this.request('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password })
    });
  }

  // Account. A new password ends every session of the account; this page gets a new token.
  async changePassword(currentPassword, newPassword) {
    return this.request('/auth/password', {
      method: 'PUT',
      body: JSON.stringify({ currentPassword, newPassword })
    });
  }

  async deleteAccount(password) {
    return this.request('/auth/account', {
      method: 'DELETE',
      body: JSON.stringify({ password })
    });
  }

  // A fresh token for this session (see renewSessionIfDue in main.js): { token }
  async renewToken() {
    return this.request('/auth/renew', { method: 'POST' });
  }

  // Ends every session of the account, this page's too
  async signOutEverywhere() {
    return this.request('/auth/sign-out-everywhere', { method: 'POST' });
  }

  // Worlds
  async createWorld(name) {
    return this.request('/worlds', {
      method: 'POST',
      body: JSON.stringify({ name })
    });
  }

  async getMyWorlds() {
    return this.request('/worlds');
  }

  async getWorldById(worldId) {
    return this.request(`/worlds/${worldId}`);
  }

  async updateWorld(worldId, name) {
    return this.request(`/worlds/${worldId}`, {
      method: 'PUT',
      body: JSON.stringify({ name })
    });
  }

  async deleteWorld(worldId) {
    return this.request(`/worlds/${worldId}`, {
      method: 'DELETE'
    });
  }

  async getWorldRooms(worldId) {
    return this.request(`/worlds/${worldId}/rooms`);
  }

  // Rooms
  async createRoom(name, worldId = null) {
    // The room's first scene is named in the interface's language
    const firstSceneNames = { scene: i18n.t('room.defaultSceneName'), subScene: i18n.t('room.defaultSubsceneName') };
    return this.request('/rooms', {
      method: 'POST',
      body: JSON.stringify({ name, worldId, firstSceneNames })
    });
  }

  async getMyRooms() {
    return this.request('/rooms/my-rooms');
  }

  async getRoomById(roomId) {
    return this.request(`/rooms/${roomId}`);
  }

  async getRoomByKey(roomKey) {
    return this.request(`/rooms/key/${roomKey}`);
  }

  async joinRoom(roomId, roomKey = null) {
    return this.request(`/rooms/${roomId}/join`, {
      method: 'POST',
      body: JSON.stringify({ roomKey })
    });
  }

  // Join as a guest. guestTokens: the tokens this browser keeps for the nickname, which
  // prove the guest's earlier character is theirs (from any key the room had).
  async joinAsGuest(roomKey, nickname, guestTokens = []) {
    return this.request(`/rooms/key/${encodeURIComponent(roomKey)}/guest`, {
      method: 'POST',
      body: JSON.stringify({ nickname, guestTokens })
    });
  }

  async leaveRoom(roomId) {
    return this.request(`/rooms/${roomId}/leave`, {
      method: 'POST'
    });
  }

  // A new key for the room (host only): whoever came in with the old one is out.
  // Returns { roomKey }.
  async changeRoomKey(roomId) {
    return this.request(`/rooms/${roomId}/key`, {
      method: 'POST'
    });
  }

  async getRoomConfig(roomId) {
    return this.request(`/rooms/${roomId}/config`);
  }

  // revision: the config revision the page's copy came from. If another of the host's pages
  // saved in between, the server refuses (409, code CONFIG_CONFLICT). Returns { revision }.
  async updateRoomConfig(roomId, config, revision) {
    return this.request(`/rooms/${roomId}/config`, {
      method: 'PUT',
      body: JSON.stringify({ config, revision })
    });
  }

  // Sends an image file to the room (host only). Returns { url } to put into the config.
  async uploadRoomImage(roomId, file) {
    return this.uploadImage(`/rooms/${roomId}/images`, file);
  }

  // Sends a portrait for a character (the host, or the character's player).
  // Returns { url } to put into the sheet.
  async uploadPortrait(roomId, characterId, file) {
    return this.uploadImage(`/rooms/${roomId}/characters/${characterId}/portrait`, file);
  }

  // The file itself is the request body
  async uploadImage(endpoint, file) {
    return this.request(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
      body: file
    });
  }

  async deleteRoom(roomId) {
    return this.request(`/rooms/${roomId}`, {
      method: 'DELETE'
    });
  }

  // Characters
  async getRoomCharacters(roomId) {
    return this.request(`/rooms/${roomId}/characters`);
  }

  async getOrCreatePlayerCharacter(roomId) {
    return this.request(`/rooms/${roomId}/characters/my-character`);
  }

  async createCharacter(roomId, characterData, characterType = 'player') {
    return this.request(`/rooms/${roomId}/characters`, {
      method: 'POST',
      body: JSON.stringify({ characterData, characterType })
    });
  }

  async updateCharacter(roomId, characterId, characterData) {
    return this.request(`/rooms/${roomId}/characters/${characterId}`, {
      method: 'PUT',
      body: JSON.stringify({ characterData })
    });
  }

  // changes: [{ path: ['combat', 'armorRating'], value: 2 }], applied to the latest saved sheet
  async updateCharacterChanges(roomId, characterId, changes) {
    return this.request(`/rooms/${roomId}/characters/${characterId}`, {
      method: 'PUT',
      body: JSON.stringify({ changes })
    });
  }

  // Lets a guest take their character back on another device for an hour (host only).
  // Returns { reclaimUntil }.
  async releaseCharacter(roomId, characterId) {
    return this.request(`/rooms/${roomId}/characters/${characterId}/release`, {
      method: 'POST'
    });
  }

  async deleteCharacter(roomId, characterId) {
    return this.request(`/rooms/${roomId}/characters/${characterId}`, {
      method: 'DELETE'
    });
  }

  // A copy of a character as an NPC, in this room or another room of its world (host only).
  // Returns { character }.
  async copyCharacter(roomId, characterId, targetRoomId, name = null) {
    return this.request(`/rooms/${roomId}/characters/${characterId}/copy`, {
      method: 'POST',
      body: JSON.stringify({ targetRoomId, ...(name ? { name } : {}) })
    });
  }

  // Moves a character to another room of the same world (host only). Returns { character }.
  async moveCharacter(roomId, characterId, targetRoomId) {
    return this.request(`/rooms/${roomId}/characters/${characterId}/move`, {
      method: 'POST',
      body: JSON.stringify({ targetRoomId })
    });
  }

  // Handouts (see server/routes/handouts.routes.js). handout: { title, body, image, everyone,
  // recipients }
  async getHandouts(roomId) {
    return this.request(`/rooms/${roomId}/handouts`);
  }

  async createHandout(roomId, handout) {
    return this.request(`/rooms/${roomId}/handouts`, {
      method: 'POST',
      body: JSON.stringify(handout)
    });
  }

  async updateHandout(roomId, handoutId, handout) {
    return this.request(`/rooms/${roomId}/handouts/${handoutId}`, {
      method: 'PUT',
      body: JSON.stringify(handout)
    });
  }

  async deleteHandout(roomId, handoutId) {
    return this.request(`/rooms/${roomId}/handouts/${handoutId}`, {
      method: 'DELETE'
    });
  }

  async uploadHandoutImage(roomId, file) {
    return this.uploadImage(`/rooms/${roomId}/handouts/images`, file);
  }

  // A world or a room as one file (pictures inside), and such a file brought back: as a new
  // world, or (worldId) as rooms added to one of the host's worlds. Returns { worldId, rooms }.
  async exportWorld(worldId) {
    return this.request(`/worlds/${worldId}/export`);
  }

  async exportRoom(roomId) {
    return this.request(`/rooms/${roomId}/export`);
  }

  // archiveText: the archive file's text, sent as it is (it can be large)
  async importArchive(archiveText, worldId = null) {
    const query = worldId ? `?worldId=${encodeURIComponent(worldId)}` : '';
    return this.request(`/worlds/import${query}`, {
      method: 'POST',
      body: archiveText
    });
  }

  // A forgotten password: what the server offers ({ resetByEmail }), a link asked for by email,
  // and a new password set with a link's token
  async getAuthOptions() {
    return this.request('/auth/options');
  }

  async requestPasswordReset(login) {
    return this.request('/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ login })
    });
  }

  async resetPassword(token, password) {
    return this.request('/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ token, password })
    });
  }
}

export const api = new API();
