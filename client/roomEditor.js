// Room Editor Module - Handles scene/subscene management
import { api } from './api.js';
import { i18n } from './i18n.js';
import { socket as socketClient } from './socket.js';

class RoomEditor {
  constructor() {
    this.isEditorMode = false;
    this.currentRoom = null;
    this.roomConfig = null;
    this.currentSceneId = 'default';
    this.currentSubsceneId = 'default';
    this.isHost = false;
    this.currentSceneData = null; // Copy of the scene with selected subscene for clients
    
    // Zoom and pan state (local only)
    this.zoomLevel = 1;
    this.panX = 0;
    this.panY = 0;
    this.isDragging = false;
    this.dragStartX = 0;
    this.dragStartY = 0;
  }

  init(room, isHost, config = null) {
    this.currentRoom = room;
    this.isHost = isHost;
    
    if (isHost) {
      document.getElementById('toggle-editor-btn').classList.remove('hidden');
      document.getElementById('delete-room-btn').classList.remove('hidden');
      document.getElementById('upload-background-btn').classList.remove('hidden');
    }
    
    this.setupEventListeners();
    
    // Use provided config or load from API
    if (config) {
      this.roomConfig = config;
      this.initializeWithConfig();
    } else {
      this.loadRoomConfig();
    }
    
    // Setup socket listeners after config is loaded
    this.setupSocketListeners();
  }

  setupEventListeners() {
    const toggleBtn = document.getElementById('toggle-editor-btn');
    const addSceneBtn = document.getElementById('add-scene-btn');
    const addSubsceneBtn = document.getElementById('add-subscene-btn');
    const uploadBgBtn = document.getElementById('upload-background-btn');

    toggleBtn?.addEventListener('click', () => this.toggleEditorMode());
    addSceneBtn?.addEventListener('click', () => this.addScene());
    addSubsceneBtn?.addEventListener('click', () => this.addSubscene());
    uploadBgBtn?.addEventListener('click', () => this.uploadBackground());
  }

  setupSocketListeners() {
    console.log('Setting up socket listeners for room:', this.currentRoom?.id, 'isHost:', this.isHost);
    console.log('Socket connected:', socketClient.connected);
    
    // Listen for current scene updates (what clients should see in Current tab)
    socketClient.onCurrentSceneUpdate((data) => {
      console.log('Current scene update received:', data);
      const { sceneId, subsceneId } = data;
      
      if (!this.roomConfig) {
        console.error('Cannot update current scene: room config not loaded');
        return;
      }
      
      // Find the selected subscene and update it
      this.roomConfig.scenes.forEach(scene => {
        scene.subScenes.forEach(ss => ss.isSelected = false);
      });
      
      const scene = this.roomConfig.scenes.find(s => s.id === sceneId);
      if (scene) {
        const subscene = scene.subScenes.find(ss => ss.id === subsceneId);
        if (subscene) {
          subscene.isSelected = true;
        }
      }
      
      // Update isCurrent flag
      this.updateCurrentSceneFlag();
      
      // For clients: update Current tab
      if (!this.isHost) {
        this.renderScenes();
        this.renderSubscenes();
        
        // Navigate to the selected scene/subscene
        this.currentSceneId = sceneId;
        this.currentSubsceneId = subsceneId;
        this.displayCurrentResource();
      }
    });
    
    // Listen for scene list updates (availability changes)
    socketClient.onSceneListUpdate((data) => {
      console.log('Scene list update received:', data);
      const { scenes } = data;
      
      if (!this.roomConfig || !scenes) {
        console.error('Cannot update scene list: invalid data');
        return;
      }
      
      // Merge incoming data with existing scenes to preserve resources
      scenes.forEach(incomingScene => {
        const existingScene = this.roomConfig.scenes.find(s => s.id === incomingScene.id);
        if (existingScene) {
          // Update availability
          existingScene.isAvailable = incomingScene.isAvailable;
          
          // Update subscenes
          incomingScene.subScenes.forEach(incomingSub => {
            const existingSub = existingScene.subScenes.find(ss => ss.id === incomingSub.id);
            if (existingSub) {
              existingSub.isAvailable = incomingSub.isAvailable;
              existingSub.isSelected = incomingSub.isSelected;
              // Keep existing resource data
            }
          });
        }
      });
      
      // For clients: update available tabs only
      if (!this.isHost) {
        this.renderScenes();
        this.renderSubscenes();
      }
    });
    
    // Keep old scene:update listener for backward compatibility
    socketClient.onSceneUpdate((data) => {
      console.log('Scene update received (legacy):', data);
      const { sceneId, subsceneId, scenes } = data;
      
      if (!this.roomConfig) {
        console.error('Cannot update scene: room config not loaded');
        return;
      }
      
      // Update scenes if provided
      if (scenes) {
        this.roomConfig.scenes = scenes;
        
        let hasSelectedSubscene = false;
        this.roomConfig.scenes.forEach(scene => {
          if (scene.isAvailable === undefined) scene.isAvailable = true;
          scene.subScenes.forEach(subscene => {
            if (subscene.isAvailable === undefined) subscene.isAvailable = true;
            if (subscene.isSelected === undefined) subscene.isSelected = false;
            if (subscene.isSelected) hasSelectedSubscene = true;
          });
        });
        if (!hasSelectedSubscene && this.roomConfig.scenes.length > 0 && this.roomConfig.scenes[0].subScenes.length > 0) {
          this.roomConfig.scenes[0].subScenes[0].isSelected = true;
        }
      }
      
      this.currentSceneId = sceneId;
      this.currentSubsceneId = subsceneId;
      
      if (!this.isHost) {
        this.checkAndFixAvailability();
      }
      
      this.renderScenes();
      this.renderSubscenes();
      this.displayCurrentResource();
    });
    
    console.log('Socket listeners registered');
  }

  initializeWithConfig() {
    // Ensure default structure
    if (!this.roomConfig.scenes || this.roomConfig.scenes.length === 0) {
      this.roomConfig.scenes = [{
        id: 'default',
        name: 'Default Scene',
        isAvailable: true,
        subScenes: [{
          id: 'default',
          name: 'Main',
          isAvailable: true,
          isSelected: true,
          resource: ''
        }]
      }];
    }
    
    // Load current scene from config or default to first
    if (this.roomConfig.currentSceneId && this.roomConfig.currentSubsceneId) {
      this.currentSceneId = this.roomConfig.currentSceneId;
      this.currentSubsceneId = this.roomConfig.currentSubsceneId;
    } else if (this.roomConfig.scenes.length > 0) {
      this.currentSceneId = this.roomConfig.scenes[0].id;
      this.currentSubsceneId = this.roomConfig.scenes[0].subScenes[0]?.id || 'default';
    }
    
    // Ensure dices array exists
    if (!this.roomConfig.dices || this.roomConfig.dices.length === 0) {
      this.roomConfig.dices = [100, 20, 10, 8, 6, 4];
    }
    
    // Update isCurrent flag for scenes
    this.updateCurrentSceneFlag();
    
    // Render tabs and content for all users
    this.renderScenes();
    this.renderSubscenes();
    this.renderDiceButtons();
    this.displayCurrentResource();
    
    // Apply room background after config is loaded
    this.applyRoomBackground();
  }

  async loadRoomConfig() {
    try {
      const response = await api.getRoomConfig(this.currentRoom.id);
      this.roomConfig = response.config;
      
      // Ensure default structure
      if (!this.roomConfig.scenes || this.roomConfig.scenes.length === 0) {
        this.roomConfig.scenes = [{
          id: 'default',
          name: 'Default Scene',
          subScenes: [{
            id: 'default',
            name: 'Main',
            resource: ''
          }]
        }];
      }
      
      // Ensure all scenes have isAvailable property and subscenes have isSelected
      let hasSelectedSubscene = false;
      this.roomConfig.scenes.forEach(scene => {
        if (scene.isAvailable === undefined) scene.isAvailable = true;
        scene.subScenes.forEach(subscene => {
          if (subscene.isAvailable === undefined) subscene.isAvailable = true;
          if (subscene.isSelected === undefined) subscene.isSelected = false;
          if (subscene.isSelected) hasSelectedSubscene = true;
        });
      });
      // If no subscene is selected, select the first one
      if (!hasSelectedSubscene && this.roomConfig.scenes.length > 0 && this.roomConfig.scenes[0].subScenes.length > 0) {
        this.roomConfig.scenes[0].subScenes[0].isSelected = true;
      }
      
      // Load current scene from config or default to first
      if (this.roomConfig.currentSceneId && this.roomConfig.currentSubsceneId) {
        this.currentSceneId = this.roomConfig.currentSceneId;
        this.currentSubsceneId = this.roomConfig.currentSubsceneId;
      } else if (this.roomConfig.scenes.length > 0) {
        this.currentSceneId = this.roomConfig.scenes[0].id;
        this.currentSubsceneId = this.roomConfig.scenes[0].subScenes[0]?.id || 'default';
      }
      
      // Ensure dices array exists
      if (!this.roomConfig.dices || this.roomConfig.dices.length === 0) {
        this.roomConfig.dices = [100, 20, 10, 8, 6, 4];
      }
      
      // Update isCurrent flag for scenes
      this.updateCurrentSceneFlag();
      
      // Render tabs and content for all users
      this.renderScenes();
      this.renderSubscenes();
      this.renderDiceButtons();
      this.displayCurrentResource();
      
      // Apply room background after config is loaded
      this.applyRoomBackground();
    } catch (error) {
      console.error('Failed to load room config:', error);
      // Use default config
      this.roomConfig = {
        background: '',
        dices: [3, 6, 8, 10, 20, 100],
        scenes: [{
          id: 'default',
          name: 'Default Scene',
          isCurrent: false,
          subScenes: [{
            id: 'default',
            name: 'Main',
            isSelected: false,
            resource: ''
          }]
        }]
      };
      if (this.isHost) {
        this.renderScenes();
        this.renderSubscenes();
      }
      this.renderDiceButtons();
      this.displayCurrentResource();
    }
  }

  toggleEditorMode() {
    if (!this.isHost) return;
    
    this.isEditorMode = !this.isEditorMode;
    const toggleBtn = document.getElementById('toggle-editor-btn');
    const roomView = document.getElementById('room-view');
    
    if (this.isEditorMode) {
      toggleBtn.classList.add('active');
      toggleBtn.textContent = 'View Mode';
      roomView.classList.add('editor-mode');
      
      // Show add buttons and close buttons
      document.getElementById('add-scene-btn').classList.remove('hidden');
      document.getElementById('add-subscene-btn').classList.remove('hidden');
    } else {
      toggleBtn.classList.remove('active');
      toggleBtn.textContent = 'Editor Mode';
      roomView.classList.remove('editor-mode');
      
      // Hide add buttons
      document.getElementById('add-scene-btn').classList.add('hidden');
      document.getElementById('add-subscene-btn').classList.add('hidden');
    }
    
    // Re-render to show/hide editor controls
    this.renderDiceButtons();
  }

  renderScenes() {
    const tabsContainer = document.querySelector('#scene-tabs .tabs-container');
    const addBtn = document.getElementById('add-scene-btn');
    
    // Clear existing tabs except add button
    const existingTabs = tabsContainer.querySelectorAll('.tab-btn:not(.add-btn)');
    existingTabs.forEach(tab => tab.remove());
    
    // Filter scenes based on user role
    let scenesToRender = this.roomConfig.scenes;
    if (!this.isHost) {
      // For clients: add "Current" tab first
      if (this.currentSceneData) {
        const currentTab = document.createElement('button');
        currentTab.className = 'tab-btn current-tab' + (this.currentSceneId === 'current' ? ' active' : '');
        currentTab.dataset.sceneId = 'current';
        
        const span = document.createElement('span');
        span.textContent = i18n.t('room.current') || 'Current';
        span.className = 'tab-name';
        currentTab.appendChild(span);
        
        currentTab.onclick = () => {
          this.currentSceneId = 'current';
          const selectedSubscene = this.currentSceneData.subScenes.find(ss => ss.isSelected);
          if (selectedSubscene) {
            this.currentSubsceneId = selectedSubscene.id;
          }
          this.renderScenes();
          this.renderSubscenes();
        };
        tabsContainer.insertBefore(currentTab, addBtn);
      }
      
      // Show available scenes (excluding scene with selected subscene to avoid duplication)
      scenesToRender = this.roomConfig.scenes.filter(s => 
       ( s.isAvailable || s.subScenes.some(ss => ss.isSelected))
      );
    }
    
    // Render scene tabs
    scenesToRender.forEach((scene, index) => {
      const tab = document.createElement('button');
      tab.className = 'tab-btn' + (scene.id === this.currentSceneId ? ' active' : '');
      tab.dataset.sceneId = scene.id;
      
      const span = document.createElement('span');
      span.textContent = scene.name;
      span.className = 'tab-name';
      tab.appendChild(span);
      
      // Add availability checkbox for host (in view mode)
      if (this.isHost && !this.isEditorMode) {
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = scene.isAvailable;
        checkbox.className = 'availability-checkbox';
        checkbox.title = 'Available for clients';
        checkbox.onclick = (e) => {
          e.stopPropagation();
          this.toggleSceneAvailability(scene.id);
        };
        tab.appendChild(checkbox);
      }
      
      // Add edit and close buttons if in editor mode
      if (this.isEditorMode) {
        const editBtn = document.createElement('button');
        editBtn.className = 'edit-btn';
        editBtn.textContent = '✎';
        editBtn.title = 'Rename scene';
        editBtn.onclick = (e) => {
          e.stopPropagation();
          this.renameScene(scene.id);
        };
        tab.appendChild(editBtn);
        
        if (this.roomConfig.scenes.length > 1) {
          const closeBtn = document.createElement('button');
          closeBtn.className = 'close-btn';
          closeBtn.textContent = '×';
          closeBtn.title = 'Delete scene';
          closeBtn.onclick = (e) => {
            e.stopPropagation();
            this.deleteScene(scene.id);
          };
          tab.appendChild(closeBtn);
        }
      }
      
      // Double-click to rename in editor mode
      tab.ondblclick = (e) => {
        if (this.isEditorMode) {
          e.stopPropagation();
          this.renameScene(scene.id);
        }
      };
      
      tab.onclick = () => this.selectScene(scene.id);
      tabsContainer.insertBefore(tab, addBtn);
    });
  }

  renderSubscenes() {
    // Use currentSceneData for 'current' tab, otherwise find from scenes
    const currentScene = this.currentSceneId === 'current' 
      ? this.currentSceneData 
      : this.roomConfig.scenes.find(s => s.id === this.currentSceneId);
    if (!currentScene) return;
    
    const subsceneTabs = document.getElementById('subscene-tabs');
    const addBtn = document.getElementById('add-subscene-btn');
    
    // Clear existing tabs except add button
    const existingTabs = subsceneTabs.querySelectorAll('.tab-btn:not(.add-btn)');
    existingTabs.forEach(tab => tab.remove());
    
    // Filter subscenes based on user role
    let subscenesToRender = currentScene.subScenes;
    if (!this.isHost) {
        if(currentScene.isCurrent){
            subscenesToRender = currentScene.subScenes.filter(ss => ss.isSelected);
        }
        else {
            subscenesToRender = currentScene.subScenes.filter(ss => ss.isAvailable && !ss.isSelected);
        }
    }
    
    // Render subscene tabs
    subscenesToRender.forEach(subscene => {
      const tab = document.createElement('button');
      tab.className = 'tab-btn vertical' + (subscene.id === this.currentSubsceneId ? ' active' : '');
      tab.dataset.subsceneId = subscene.id;
      
      const span = document.createElement('span');
      span.textContent = subscene.name; 
      span.className = 'tab-name';
      tab.appendChild(span);
      
      // Add select button and availability checkbox for host (in view mode)
      if (this.isHost && !this.isEditorMode) {
        const selectBtn = document.createElement('button');
        selectBtn.className = 'select-btn' + (subscene.isSelected ? ' selected' : '');
        selectBtn.textContent = '\u2713';
        selectBtn.title = 'Mark as selected (shown in Current tab)';
        selectBtn.onclick = (e) => {
          e.stopPropagation();
          this.toggleSubsceneSelection(subscene.id);
        };
        tab.appendChild(selectBtn);
        
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = subscene.isAvailable;
        checkbox.className = 'availability-checkbox';
        checkbox.title = 'Available for clients';
        checkbox.onclick = (e) => {
          e.stopPropagation();
          this.toggleSubsceneAvailability(subscene.id);
        };
        tab.appendChild(checkbox);
      }
      
      // Add edit and close buttons if in editor mode
      if (this.isEditorMode) {
        const editBtn = document.createElement('button');
        editBtn.className = 'edit-btn';
        editBtn.textContent = '✎';
        editBtn.title = 'Rename subscene';
        editBtn.onclick = (e) => {
          e.stopPropagation();
          this.renameSubscene(subscene.id);
        };
        tab.appendChild(editBtn);
        
        if (currentScene.subScenes.length > 1) {
          const closeBtn = document.createElement('button');
          closeBtn.className = 'close-btn';
          closeBtn.textContent = '×';
          closeBtn.title = 'Delete subscene';
          closeBtn.onclick = (e) => {
            e.stopPropagation();
            this.deleteSubscene(subscene.id);
          };
          tab.appendChild(closeBtn);
        }
      }
      
      // Double-click to rename in editor mode
      tab.ondblclick = (e) => {
        if (this.isEditorMode) {
          e.stopPropagation();
          this.renameSubscene(subscene.id);
        }
      };
      
      tab.onclick = () => this.selectSubscene(subscene.id);
      subsceneTabs.insertBefore(tab, addBtn);
    });
    
    this.displayCurrentResource();
  }

  selectScene(sceneId) {
    // For clients: check if scene is available before selecting
    if (!this.isHost) {
      const scene = this.roomConfig.scenes.find(s => s.id === sceneId);
      
      if (!scene) {
        console.warn('Scene not found:', sceneId);
        return;
      }
      
      if (!scene.isAvailable && sceneId !== this.currentSceneId) {
        console.warn('Scene not available for clients:', sceneId);
        return;
      }
    }
    
    this.currentSceneId = sceneId;
    
    // Select subscene based on context
    const selectedScene = this.roomConfig.scenes.find(s => s.id === sceneId);
    if (selectedScene) {
      // For clients on non-current scenes, show first available subscene
      if (!this.isHost && sceneId !== 'current' && !selectedScene.isCurrent) {
        const availableSubscene = selectedScene.subScenes.find(ss => ss.isAvailable);
        this.currentSubsceneId = availableSubscene?.id || selectedScene.subScenes[0]?.id || 'default';
      } else {
        // For host or current scene: prioritize selected subscene
        const selectedSubscene = selectedScene.subScenes.find(ss => ss.isSelected);
        if (selectedSubscene) {
          this.currentSubsceneId = selectedSubscene.id;
        } else {
          const availableSubscene = selectedScene.subScenes.find(ss => ss.isAvailable);
          this.currentSubsceneId = availableSubscene?.id || selectedScene.subScenes[0]?.id || 'default';
        }
      }
    } else {
      this.currentSubsceneId = 'default';
    }
    
    this.renderScenes();
    this.renderSubscenes();
  }

  selectSubscene(subsceneId) {
    this.currentSubsceneId = subsceneId;
    
    // Update active state
    document.querySelectorAll('#subscene-tabs .tab-btn').forEach(tab => {
      tab.classList.toggle('active', tab.dataset.subsceneId === subsceneId);
    });
    
    this.displayCurrentResource();
  }

  displayCurrentResource() {
    // Use currentSceneData for 'current' tab, otherwise find from scenes
    const currentScene = this.currentSceneId === 'current' 
      ? this.currentSceneData 
      : this.roomConfig.scenes.find(s => s.id === this.currentSceneId);
    if (!currentScene) return;
    
    const currentSubscene = currentScene.subScenes.find(ss => ss.id === this.currentSubsceneId);
    if (!currentSubscene) return;
    
    const display = document.getElementById('scene-resource-display');
    
    if (currentSubscene.resource) {
      const img = document.createElement('img');
      img.src = currentSubscene.resource;
      img.alt = currentSubscene.name;
      img.draggable = false; // Disable native image drag
      img.onerror = () => {
        display.innerHTML = `
          <div class="placeholder-content">
            <p class="placeholder" style="color: #ff6666;">${i18n.t('room.failedToLoadImage')}</p>
            ${this.isEditorMode ? `<button id="set-resource-btn" class="primary-btn">${i18n.t('room.uploadImage')}</button>` : ''}
          </div>
        `;
        if (this.isEditorMode) {
          document.getElementById('set-resource-btn')?.addEventListener('click', () => this.setResource());
        }
      };
      
      display.innerHTML = '';
      display.appendChild(img);
      
      // Set zoom/drag hint
      display.setAttribute('data-zoom-hint', i18n.t('room.zoomDragHint'));
      
      // Setup zoom and drag controls
      this.setupZoomAndDrag(display);
      
      // Add remove button in editor mode
      if (this.isEditorMode) {
        const toolbar = document.createElement('div');
        toolbar.className = 'resource-toolbar';
        toolbar.innerHTML = `
          <button id="change-resource-btn" class="secondary-btn">${i18n.t('room.changeImage')}</button>
          <button id="remove-resource-btn" class="secondary-btn">${i18n.t('room.removeImage')}</button>
          ${currentSubscene.resourceName ? `<span class="resource-info">${currentSubscene.resourceName} (${this.formatFileSize(currentSubscene.resourceSize)})</span>` : ''}
        `;
        display.appendChild(toolbar);
        
        document.getElementById('change-resource-btn')?.addEventListener('click', () => this.setResource());
        document.getElementById('remove-resource-btn')?.addEventListener('click', () => this.removeResource());
      }
    } else {
      display.innerHTML = `
        <div class="placeholder-content">
          <p class="placeholder">${this.isEditorMode ? i18n.t('room.noResourceSet') : i18n.t('room.noSceneResource')}</p>
          ${this.isEditorMode ? `<button id="set-resource-btn" class="primary-btn">${i18n.t('room.uploadImage')}</button>` : ''}
        </div>
      `;
      
      if (this.isEditorMode) {
        document.getElementById('set-resource-btn')?.addEventListener('click', () => this.setResource());
      }
    }
  }

  formatFileSize(bytes) {
    if (!bytes) return '';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }

  async removeResource() {
    const currentScene = this.roomConfig.scenes.find(s => s.id === this.currentSceneId);
    if (!currentScene) return;
    
    const currentSubscene = currentScene.subScenes.find(ss => ss.id === this.currentSubsceneId);
    if (!currentSubscene) return;
    
    if (!confirm('Remove this image?')) return;
    
    currentSubscene.resource = '';
    delete currentSubscene.resourceName;
    delete currentSubscene.resourceType;
    delete currentSubscene.resourceSize;
    
    await this.saveConfig();
    this.displayCurrentResource();
  }

  async addScene() {
    const name = prompt('Enter scene name (e.g., "City", "Mansion"):');
    if (!name) return;
    
    const newScene = {
      id: `scene_${Date.now()}`,
      name: name.trim(),
      isAvailable: true,
      subScenes: [{
        id: `subscene_${Date.now()}`,
        name: 'Main',
        isAvailable: true,
        resource: ''
      }]
    };
    
    this.roomConfig.scenes.push(newScene);
    await this.saveConfig();
    this.currentSceneId = newScene.id;
    this.currentSubsceneId = newScene.subScenes[0].id;
    this.renderScenes();
    this.renderSubscenes();
  }

  async renameScene(sceneId) {
    const scene = this.roomConfig.scenes.find(s => s.id === sceneId);
    if (!scene) return;
    
    const newName = prompt('Enter new scene name:', scene.name);
    if (!newName || newName.trim() === '') return;
    
    scene.name = newName.trim();
    await this.saveConfig();
    this.renderScenes();
  }

  async deleteScene(sceneId) {
    if (this.roomConfig.scenes.length <= 1) {
      alert('Cannot delete the last scene');
      return;
    }
    
    if (!confirm('Delete this scene and all its subscenes?')) return;
    
    this.roomConfig.scenes = this.roomConfig.scenes.filter(s => s.id !== sceneId);
    
    // Select first scene if current was deleted
    if (this.currentSceneId === sceneId) {
      this.currentSceneId = this.roomConfig.scenes[0].id;
      this.currentSubsceneId = this.roomConfig.scenes[0].subScenes[0]?.id;
    }
    
    await this.saveConfig();
    this.renderScenes();
    this.renderSubscenes();
  }

  async addSubscene() {
    const currentScene = this.roomConfig.scenes.find(s => s.id === this.currentSceneId);
    if (!currentScene) return;
    
    const name = prompt('Enter subscene name (e.g., "Police Station", "Evidence Room"):');
    if (!name) return;
    
    const newSubscene = {
      id: `subscene_${Date.now()}`,
      name: name.trim(),
      isAvailable: true,
      resource: ''
    };
    
    currentScene.subScenes.push(newSubscene);
    await this.saveConfig();
    this.currentSubsceneId = newSubscene.id;
    this.renderSubscenes();
  }

  async renameSubscene(subsceneId) {
    const currentScene = this.roomConfig.scenes.find(s => s.id === this.currentSceneId);
    if (!currentScene) return;
    
    const subscene = currentScene.subScenes.find(ss => ss.id === subsceneId);
    if (!subscene) return;
    
    const newName = prompt('Enter new subscene name:', subscene.name);
    if (!newName || newName.trim() === '') return;
    
    subscene.name = newName.trim();
    await this.saveConfig();
    this.renderSubscenes();
  }

  async deleteSubscene(subsceneId) {
    const currentScene = this.roomConfig.scenes.find(s => s.id === this.currentSceneId);
    if (!currentScene) return;
    
    if (currentScene.subScenes.length <= 1) {
      alert('Cannot delete the last subscene');
      return;
    }
    
    if (!confirm('Delete this subscene?')) return;
    
    currentScene.subScenes = currentScene.subScenes.filter(ss => ss.id !== subsceneId);
    
    // Select first subscene if current was deleted
    if (this.currentSubsceneId === subsceneId) {
      this.currentSubsceneId = currentScene.subScenes[0].id;
    }
    
    await this.saveConfig();
    this.renderSubscenes();
  }

  async setResource() {
    const currentScene = this.roomConfig.scenes.find(s => s.id === this.currentSceneId);
    if (!currentScene) return;
    
    const currentSubscene = currentScene.subScenes.find(ss => ss.id === this.currentSubsceneId);
    if (!currentSubscene) return;
    
    // Create file input
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    
    input.onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      
      // Validate file size (max 5MB)
      if (file.size > 5 * 1024 * 1024) {
        alert(i18n.t('messages.fileTooLarge'));
        return;
      }
      
      // Validate file type
      if (!file.type.startsWith('image/')) {
        alert(i18n.t('messages.invalidFileType'));
        return;
      }
      
      try {
        // Show loading message
        const display = document.getElementById('scene-resource-display');
        display.innerHTML = `<p class="placeholder">${i18n.t('room.loadingImage')}</p>`;
        
        // Convert to base64
        const base64 = await this.fileToBase64(file);
        
        // Store in config
        currentSubscene.resource = base64;
        currentSubscene.resourceName = file.name;
        currentSubscene.resourceType = file.type;
        currentSubscene.resourceSize = file.size;
        
        await this.saveConfig();
        this.displayCurrentResource();
        
        alert(i18n.t('messages.imageUploadedSuccess'));
      } catch (error) {
        console.error('Failed to upload image:', error);
        alert(i18n.t('messages.failedToUploadImage'));
        this.displayCurrentResource();
      }
    };
    
    input.click();
  }

  fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  async saveConfig() {
    try {
      // Update current scene in config before saving
      this.roomConfig.currentSceneId = this.currentSceneId;
      this.roomConfig.currentSubsceneId = this.currentSubsceneId;
      
      await api.updateRoomConfig(this.currentRoom.id, this.roomConfig);
      console.log('Room config saved successfully');
    } catch (error) {
      console.error('Failed to save room config:', error);
      alert('Failed to save room configuration');
    }
  }

  cleanup() {
    this.isEditorMode = false;
    this.currentRoom = null;
    this.roomConfig = null;
    document.getElementById('toggle-editor-btn').classList.add('hidden');
    document.getElementById('delete-room-btn').classList.add('hidden');
    document.getElementById('upload-background-btn').classList.add('hidden');
    
    // Clean up background
    const body = document.body;
    if (body) {
      body.classList.remove('has-background');
    }
    const oldStyle = document.getElementById('room-bg-style');
    if (oldStyle) oldStyle.remove();
  }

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
      btn.textContent = `d${dice}`;
      
      // Add remove button in editor mode
      if (this.isEditorMode) {
        const removeBtn = document.createElement('button');
        removeBtn.className = 'remove-dice';
        removeBtn.textContent = '×';
        removeBtn.title = i18n.t('room.removeDice');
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
      addBtn.onclick = () => this.addDice();
      container.appendChild(addBtn);
    }
  }

  updateCurrentSceneFlag() {
    // Remove isCurrent flag from all scenes
    this.roomConfig.scenes.forEach(scene => {
      delete scene.isCurrent;
    });
    
    // Find the scene containing the selected subscene
    const sceneWithSelected = this.roomConfig.scenes.find(s => 
      s.subScenes.some(ss => ss.isSelected)
    );
    
    // Create a deep copy of that scene with isCurrent flag
    if (sceneWithSelected) {
      this.currentSceneData = JSON.parse(JSON.stringify(sceneWithSelected));
      this.currentSceneData.isCurrent = true;
    } else {
      this.currentSceneData = null;
    }
  }

  async addDice() {
    const value = prompt(i18n.t('messages.enterDiceValue'));
    if (!value) return;
    
    const diceValue = parseInt(value);
    if (isNaN(diceValue) || diceValue <= 0) {
      alert(i18n.t('messages.invalidDiceValue'));
      return;
    }
    
    if (this.roomConfig.dices.includes(diceValue)) {
      alert(i18n.t('messages.diceAlreadyExists'));
      return;
    }
    
    this.roomConfig.dices.push(diceValue);
    await this.saveConfig();
    this.renderDiceButtons();
  }

  async editDice(oldValue) {
    const value = prompt(i18n.t('messages.enterDiceValue'), oldValue);
    if (!value || value === oldValue.toString()) return;
    
    const diceValue = parseInt(value);
    if (isNaN(diceValue) || diceValue <= 0) {
      alert(i18n.t('messages.invalidDiceValue'));
      return;
    }
    
    if (this.roomConfig.dices.includes(diceValue)) {
      alert(i18n.t('messages.diceAlreadyExists'));
      return;
    }
    
    const index = this.roomConfig.dices.indexOf(oldValue);
    if (index > -1) {
      this.roomConfig.dices[index] = diceValue;
      await this.saveConfig();
      this.renderDiceButtons();
    }
  }

  async removeDice(value) {
    if (this.roomConfig.dices.length <= 1) {
      alert(i18n.t('messages.cannotRemoveLastDice'));
      return;
    }
    
    const index = this.roomConfig.dices.indexOf(value);
    if (index > -1) {
      this.roomConfig.dices.splice(index, 1);
      await this.saveConfig();
      this.renderDiceButtons();
    }
  }

  async toggleSubsceneSelection(subsceneId) {
    // Unselect all subscenes in all scenes first (only one can be selected)
    this.roomConfig.scenes.forEach(scene => {
      scene.subScenes.forEach(ss => ss.isSelected = false);
    });
    
    // Select the clicked subscene and find which scene it belongs to
    let selectedSceneId = null;
    for (const scene of this.roomConfig.scenes) {
      const subscene = scene.subScenes.find(ss => ss.id === subsceneId);
      if (subscene) {
        subscene.isSelected = true;
        selectedSceneId = scene.id;
        break;
      }
    }
    
    await this.saveConfig();
    
    // Update isCurrent flag
    this.updateCurrentSceneFlag();
    
    this.renderScenes();
    this.renderSubscenes();
    
    // Broadcast current scene selection to all users with the selected subscene
    if (this.isHost && selectedSceneId) {
      socketClient.updateCurrentScene(this.currentRoom.id, selectedSceneId, subsceneId);
    }
  }

  async toggleSceneAvailability(sceneId) {
    const scene = this.roomConfig.scenes.find(s => s.id === sceneId);
    if (!scene) return;
    
    scene.isAvailable = !scene.isAvailable;
    await this.saveConfig();
    this.renderScenes();
    
    // Broadcast scene list update to all users (without resource data to reduce size)
    if (this.isHost) {
      const scenesWithoutResources = this.roomConfig.scenes.map(scene => ({
        ...scene,
        subScenes: scene.subScenes.map(ss => ({
          id: ss.id,
          name: ss.name,
          isAvailable: ss.isAvailable,
          isSelected: ss.isSelected
        }))
      }));
      socketClient.updateSceneList(this.currentRoom.id, scenesWithoutResources);
    }
  }

  async toggleSubsceneAvailability(subsceneId) {
    const currentScene = this.roomConfig.scenes.find(s => s.id === this.currentSceneId);
    if (!currentScene) return;
    
    const subscene = currentScene.subScenes.find(ss => ss.id === subsceneId);
    if (!subscene) return;
    
    subscene.isAvailable = !subscene.isAvailable;
    await this.saveConfig();
    this.renderSubscenes();
    
    // Broadcast scene list update to all users (without resources to reduce payload)
    if (this.isHost) {
      // Clone scenes and remove resources to reduce payload size
      const scenesWithoutResources = this.roomConfig.scenes.map(scene => ({
        ...scene,
        subScenes: scene.subScenes.map(ss => ({
          id: ss.id,
          name: ss.name,
          isAvailable: ss.isAvailable,
          isSelected: ss.isSelected
        }))
      }));
      socketClient.updateSceneList(this.currentRoom.id, scenesWithoutResources);
    }
  }

  checkAndFixAvailability() {
    // Check if current scene is still available
    const currentScene = this.roomConfig.scenes.find(s => s.id === this.currentSceneId);
    if (!currentScene || (!currentScene.isAvailable && !this.isHost)) {
      // Move to first available scene
      const availableScene = this.roomConfig.scenes.find(s => s.isAvailable);
      if (availableScene) {
        this.currentSceneId = availableScene.id;
        this.currentSubsceneId = availableScene.subScenes.find(ss => ss.isAvailable)?.id || availableScene.subScenes[0]?.id;
      }
    } else {
      // Check if current subscene is still available
      const currentSubscene = currentScene.subScenes.find(ss => ss.id === this.currentSubsceneId);
      if (!currentSubscene || (!currentSubscene.isAvailable && !this.isHost)) {
        // Move to first available subscene
        const availableSubscene = currentScene.subScenes.find(ss => ss.isAvailable);
        if (availableSubscene) {
          this.currentSubsceneId = availableSubscene.id;
        } else if (currentScene.subScenes.length > 0) {
          this.currentSubsceneId = currentScene.subScenes[0].id;
        }
      }
    }
  }

  async uploadBackground() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    
    input.onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;

      // Check file size (10MB limit)
      if (file.size > 10 * 1024 * 1024) {
        alert('File size must be less than 10MB');
        return;
      }

      try {
        const reader = new FileReader();
        reader.onload = async (event) => {
          const backgroundUrl = event.target.result;
          
          // Update room config with background
          if (!this.roomConfig) this.roomConfig = { scenes: [] };
          this.roomConfig.backgroundImage = backgroundUrl;
          
          await this.saveConfig();
          this.applyRoomBackground();
          
          // Broadcast to all users
          socketClient.broadcastBackground(this.currentRoom.id, backgroundUrl);
        };
        reader.readAsDataURL(file);
      } catch (error) {
        console.error('Failed to upload background:', error);
        alert('Failed to upload background');
      }
    };
    
    input.click();
  }

  applyRoomBackground() {
    const body = document.body;
    if (!body) return;

    if (this.roomConfig?.backgroundImage) {
      body.classList.add('has-background');
      
      // Apply to body::before pseudo-element via CSS
      const style = document.createElement('style');
      style.id = 'room-bg-style';
      style.textContent = `
        body::before {
          background-image: url(${this.roomConfig.backgroundImage}) !important;
        }
      `;
      
      const oldStyle = document.getElementById('room-bg-style');
      if (oldStyle) oldStyle.remove();
      document.head.appendChild(style);
    } else {
      body.classList.remove('has-background');
      const oldStyle = document.getElementById('room-bg-style');
      if (oldStyle) oldStyle.remove();
    }
  }

  setupZoomAndDrag(display) {
    // Reset zoom and pan when new resource is loaded
    this.zoomLevel = 1;
    this.panX = 0;
    this.panY = 0;

    const img = display.querySelector('img');
    if (!img) return;

    // Prevent native image drag
    img.addEventListener('dragstart', (e) => {
      e.preventDefault();
    });

    // Wheel event for zoom
    display.addEventListener('wheel', (e) => {
      e.preventDefault();
      
      const zoomSpeed = 0.1;
      const oldZoom = this.zoomLevel;
      
      if (e.deltaY > 0) {
        this.zoomLevel = Math.max(0.5, this.zoomLevel - zoomSpeed);
      } else {
        this.zoomLevel = Math.min(5, this.zoomLevel + zoomSpeed);
      }
      
      // Zoom towards cursor position
      const rect = display.getBoundingClientRect();
      const cursorX = e.clientX - rect.left;
      const cursorY = e.clientY - rect.top;
      
      // Adjust pan to zoom towards cursor
      const zoomDiff = this.zoomLevel - oldZoom;
      this.panX -= (cursorX - display.offsetWidth / 2) * (zoomDiff / oldZoom);
      this.panY -= (cursorY - display.offsetHeight / 2) * (zoomDiff / oldZoom);
      
      this.applyTransform(img, display);
    });

    // Mouse events for dragging
    display.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return; // Only left mouse button
      this.isDragging = true;
      this.dragStartX = e.clientX - this.panX;
      this.dragStartY = e.clientY - this.panY;
      display.style.cursor = 'grabbing';
    });

    display.addEventListener('mousemove', (e) => {
      if (!this.isDragging) return;
      
      this.panX = e.clientX - this.dragStartX;
      this.panY = e.clientY - this.dragStartY;
      
      this.applyTransform(img, display);
    });

    display.addEventListener('mouseup', () => {
      this.isDragging = false;
      display.style.cursor = 'grab';
    });

    display.addEventListener('mouseleave', () => {
      this.isDragging = false;
      display.style.cursor = 'grab';
    });

    // Set initial cursor
    display.style.cursor = 'grab';
    
    // Apply initial transform
    this.applyTransform(img, display);
  }

  applyTransform(img, display) {
    img.style.transform = `translate(${this.panX}px, ${this.panY}px) scale(${this.zoomLevel})`;
    img.style.transformOrigin = 'center center';
  }
}

export const roomEditor = new RoomEditor();
