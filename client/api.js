// API configuration
const API_URL = 'http://localhost:3000/api';

class API {
  constructor() {
    this.token = null;
  }

  setToken(token) {
    this.token = token;
  }

  async request(endpoint, options = {}) {
    const headers = {
      'Content-Type': 'application/json',
      ...options.headers
    };

    if (this.token) {
      headers['Authorization'] = `Bearer ${this.token}`;
    }

    const response = await fetch(`${API_URL}${endpoint}`, {
      ...options,
      headers
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || 'Request failed');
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
    return this.request('/rooms', {
      method: 'POST',
      body: JSON.stringify({ name, worldId })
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

  async joinRoom(roomId) {
    return this.request(`/rooms/${roomId}/join`, {
      method: 'POST'
    });
  }

  async leaveRoom(roomId) {
    return this.request(`/rooms/${roomId}/leave`, {
      method: 'POST'
    });
  }

  async updateRoomScene(roomId, sceneData) {
    return this.request(`/rooms/${roomId}/scene`, {
      method: 'PUT',
      body: JSON.stringify({ sceneData })
    });
  }

  async getRoomConfig(roomId) {
    return this.request(`/rooms/${roomId}/config`);
  }

  async updateRoomConfig(roomId, config) {
    return this.request(`/rooms/${roomId}/config`, {
      method: 'PUT',
      body: JSON.stringify({ config })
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

  async getOrCreateAnonymousCharacter(roomId, displayName) {
    return this.request(`/rooms/${roomId}/characters/anonymous`, {
      method: 'POST',
      body: JSON.stringify({ displayName })
    });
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

  async updateAnonymousCharacter(roomId, characterId, characterData, displayName) {
    return this.request(`/rooms/${roomId}/characters/${characterId}/anonymous`, {
      method: 'PUT',
      body: JSON.stringify({ characterData, displayName })
    });
  }

  async deleteCharacter(roomId, characterId) {
    return this.request(`/rooms/${roomId}/characters/${characterId}`, {
      method: 'DELETE'
    });
  }
}

export const api = new API();
