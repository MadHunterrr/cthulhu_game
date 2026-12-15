import { api } from './api.js';
import { i18n } from './i18n.js';
import { showMessage, confirmDialog, promptDialog } from './dialogs.js';
import { exportWorldArchive, importArchiveFile } from './archives.js';

const MAX_WORLD_NAME_LENGTH = 100;

// What is wrong with the name the server refused (empty, too long), in the page's language
const nameErrorMessage = (error) => (error?.status === 400 ? error.message : null);

export class WorldManager {
  constructor() {
    this.currentWorld = null;
    this.worlds = [];
  }

  async initialize() {
    await this.loadWorlds();
  }

  async loadWorlds() {
    try {
      const data = await api.getMyWorlds();
      this.worlds = data.worlds || [];
      this.renderWorldList();
      this.updateWorldSelector();
    } catch (error) {
      console.error('Failed to load worlds:', error);
    }
  }

  updateWorldSelector() {
    const selector = document.getElementById('room-world-select');
    if (!selector) return;

    // Clear existing options except the first (no world option)
    const firstOption = selector.options[0];
    selector.innerHTML = '';
    selector.appendChild(firstOption);

    // Add world options
    this.worlds.forEach(world => {
      const option = document.createElement('option');
      option.value = world.id;
      option.textContent = world.name;
      selector.appendChild(option);
    });
  }

  renderWorldList() {
    const worldList = document.getElementById('world-list');
    if (!worldList) return;

    worldList.innerHTML = '';

    // Add "No World" option for standalone rooms
    const noWorldItem = document.createElement('div');
    noWorldItem.className = 'world-item';
    noWorldItem.innerHTML = `
      <div class="world-name">${i18n.t('worlds.noWorld')}</div>
      <div class="world-actions">
        <button class="btn-small" data-action="view-rooms" data-world-id="null">
          ${i18n.t('worlds.viewRooms')}
        </button>
      </div>
    `;
    worldList.appendChild(noWorldItem);

    // Add user's worlds
    this.worlds.forEach(world => {
      const worldItem = document.createElement('div');
      worldItem.className = 'world-item';
      worldItem.innerHTML = `
        <div class="world-name">${this.escapeHtml(world.name)}</div>
        <div class="world-actions">
          <button class="btn-small" data-action="view-rooms" data-world-id="${world.id}">
            ${i18n.t('worlds.viewRooms')}
          </button>
          <button class="btn-small" data-action="rename" data-world-id="${world.id}">
            ${i18n.t('worlds.rename')}
          </button>
          <button class="btn-small" data-action="export" data-world-id="${world.id}" title="${this.escapeHtml(i18n.t('archives.exportWorldTitle'))}">
            ${i18n.t('archives.export')}
          </button>
          <button class="btn-small" data-action="import" data-world-id="${world.id}" title="${this.escapeHtml(i18n.t('archives.importIntoWorldTitle'))}">
            ${i18n.t('archives.importHere')}
          </button>
          <button class="btn-small btn-danger" data-action="delete" data-world-id="${world.id}">
            ${i18n.t('worlds.delete')}
          </button>
        </div>
      `;
      worldList.appendChild(worldItem);
    });

    this.attachWorldListeners();
  }

  // The list's contents are re-rendered, the element itself is not: listen once
  attachWorldListeners() {
    const worldList = document.getElementById('world-list');
    if (!worldList || this.listenersAttached) return;
    this.listenersAttached = true;

    worldList.addEventListener('click', async (e) => {
      const button = e.target.closest('button[data-action]');
      if (!button) return;

      const action = button.dataset.action;
      const worldId = button.dataset.worldId === 'null' ? null : parseInt(button.dataset.worldId);

      switch (action) {
        case 'view-rooms':
          await this.viewWorldRooms(worldId);
          break;
        case 'rename':
          await this.renameWorld(worldId);
          break;
        case 'delete':
          await this.deleteWorld(worldId);
          break;
        case 'export': {
          const world = this.worlds.find(w => w.id === worldId);
          if (world) await exportWorldArchive(world);
          break;
        }
        case 'import':
          await this.importArchive(worldId);
          break;
      }
    });
  }

  // An archive file imported into the world worldId, or as it is (null): see archives.js
  async importArchive(worldId = null) {
    const result = await importArchiveFile(worldId);
    if (!result) return;
    await this.loadWorlds();
    document.dispatchEvent(new CustomEvent('worldsChanged'));
  }

  async createWorld() {
    const name = await promptDialog(i18n.t('worlds.enterWorldName'), '', { maxLength: MAX_WORLD_NAME_LENGTH });
    if (!name || !name.trim()) return;

    try {
      await api.createWorld(name.trim());
      await this.loadWorlds(); // This will update both list and selector
    } catch (error) {
      console.error('Failed to create world:', error);
      showMessage(nameErrorMessage(error) || i18n.t('worlds.createError'), 'error');
    }
  }

  async renameWorld(worldId) {
    const world = this.worlds.find(w => w.id === worldId);
    if (!world) return;

    const newName = await promptDialog(i18n.t('worlds.enterNewName'), world.name, { maxLength: MAX_WORLD_NAME_LENGTH });
    if (!newName || !newName.trim() || newName.trim() === world.name) return;

    try {
      await api.updateWorld(worldId, newName.trim());
      await this.loadWorlds();
      document.dispatchEvent(new CustomEvent('worldsChanged'));
    } catch (error) {
      console.error('Failed to rename world:', error);
      showMessage(nameErrorMessage(error) || i18n.t('worlds.renameError'), 'error');
    }
  }

  async deleteWorld(worldId) {
    const world = this.worlds.find(w => w.id === worldId);
    if (!world) return;

    if (!(await confirmDialog(i18n.t('worlds.confirmDelete', { name: world.name }), { danger: true }))) return;

    try {
      await api.deleteWorld(worldId);
      if (this.currentWorld === worldId) this.currentWorld = null;
      await this.loadWorlds();
      // The database deleted the world's rooms too
      document.dispatchEvent(new CustomEvent('worldsChanged'));
    } catch (error) {
      console.error('Failed to delete world:', error);
      showMessage(i18n.t('worlds.deleteError'), 'error');
    }
  }

  // worldId: a world's id, or null for rooms without a world
  async viewWorldRooms(worldId) {
    this.currentWorld = worldId;
    const world = worldId === null ? null : this.worlds.find(w => w.id === worldId);

    // main.js filters the room list
    const event = new CustomEvent('worldSelected', {
      detail: { worldId, worldName: world ? world.name : null }
    });
    document.dispatchEvent(event);
  }

  escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  showWorldSelector() {
    const modal = document.getElementById('world-selector-modal');
    if (modal) {
      modal.style.display = 'flex';
    }
  }

  hideWorldSelector() {
    const modal = document.getElementById('world-selector-modal');
    if (modal) {
      modal.style.display = 'none';
    }
  }
}

export const worldManager = new WorldManager();
