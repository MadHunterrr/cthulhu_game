// Room Editor Module - Handles scene/subscene management
import { api } from './api.js';
import { i18n } from './i18n.js';
import { socket as socketClient } from './socket.js';
import { escapeHtml, cssImageUrl, safeImageUrl, ROOM_IMAGE_TYPES, isRoomImageType, uploadErrorMessage, debugLog } from './utils.js';
import { showMessage, confirmDialog, promptDialog } from './dialogs.js';
import { fogOfWar, fogKey } from './fogOfWar.js';
import { mapTokens } from './mapTokens.js';
import { sceneZoom } from './sceneZoom.js';
import { roomDice } from './roomDice.js';

const MAX_SCENE_NAME_LENGTH = 100;

class RoomEditor {
  constructor() {
    this.isEditorMode = false;
    this.currentRoom = null;
    this.roomConfig = null;
    this.currentSceneId = 'default';
    this.currentSubsceneId = 'default';
    this.isHost = false;
    this.currentSceneData = null; // Copy of the scene with selected subscene for clients
    this.scenesUpdatedAt = 0; // Players: time of the last host save applied
    this.reloadingConfig = null; // Players: config fetch in flight (see reloadPlayerConfig)
    // Host: the config revision this page's copy came from (see saveConfig), and its saves
    this.configRevision = null;
    this.savingConfig = null;
    this.reloadAgain = false;

    // Zoom and pan state (local only)
    this.zoomLevel = 1;
    this.panX = 0;
    this.panY = 0;
    this.isDragging = false;
    this.dragStartX = 0;
    this.dragStartY = 0;
    
    // Player tracking
    this.participants = [];
    this.characters = new Map(); // Map of characterId -> character data
    this.currentUsername = null; // Store current user's username
  }

  init(room, isHost, config = null) {
    this.currentRoom = room;
    this.isHost = isHost;
    
    if (isHost) {
      document.getElementById('toggle-editor-btn').classList.remove('hidden');
      document.getElementById('delete-room-btn').classList.remove('hidden');
      document.getElementById('upload-background-btn').classList.remove('hidden');
    }
    
    // init runs on every room:state (each join and each reconnect), listeners must not pile up
    if (!this.domListenersBound) {
      this.domListenersBound = true;
      this.setupEventListeners();
    }

    // Time of the last host save applied (see applyPlayerScenesUpdate)
    this.scenesUpdatedAt = 0;
    this.configRevision = Number.isInteger(room?.config_revision) ? room.config_revision : null;

    // Use provided config or load from API
    if (config) {
      this.roomConfig = config;
      this.initializeWithConfig();
    } else {
      this.loadRoomConfig();
    }

    // Setup socket listeners after config is loaded: once per socket (guests get a new one per join)
    if (this.listenersSocket !== socketClient.socket) {
      this.listenersSocket = socketClient.socket;
      this.setupSocketListeners();
    }
  }

  // The page's buttons exist for the app's whole life: bind them once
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
    debugLog('Setting up socket listeners for room:', this.currentRoom?.id, 'isHost:', this.isHost);
    debugLog('Socket connected:', socketClient.connected);
    
    // Listen for current scene updates (what clients should see in Current tab)
    socketClient.onCurrentSceneUpdate(async (data) => {
      debugLog('Current scene update received:', data);
      const { sceneId, subsceneId } = data;

      if (!this.roomConfig) {
        console.error('Cannot update current scene: room config not loaded');
        return;
      }

      // Players hold only the scenes they may see; the host may have made
      // a subscene current that this player doesn't have yet
      if (!this.isHost && !this.hasSubscene(sceneId, subsceneId)) {
        await this.reloadPlayerConfig();
        if (!this.roomConfig) return;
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

      // For clients: navigate to the selected scene/subscene
      // (or to the Current tab, if its scene isn't open to them)
      if (!this.isHost) {
        this.currentSceneId = sceneId;
        this.currentSubsceneId = subsceneId;
        this.ensureVisibleView();
        this.renderScenes();
        this.renderSubscenes();
      }
    });

    // Players: the host saved the room's scenes or dice
    socketClient.onScenesUpdate((data) => this.applyPlayerScenesUpdate(data));

    // The host's pages: the host saved the config, on this page or another
    socketClient.onRoomConfigChanged(async ({ roomId, revision } = {}) => {
      if (!this.isHost || this.currentRoom?.id !== roomId || !Number.isInteger(revision)) return;
      // A save of this page's own brings the same revision in its answer: wait for it
      await this.savingConfig;
      if (!this.isHost || this.currentRoom?.id !== roomId) return;
      if (this.configRevision === null || revision > this.configRevision) {
        await this.reloadHostConfig();
      }
    });
    
    // Listen for scene list updates (availability changes)
    socketClient.onSceneListUpdate(async (data) => {
      debugLog('Scene list update received:', data);
      const { scenes } = data;

      if (!this.roomConfig || !scenes) {
        console.error('Cannot update scene list: invalid data');
        return;
      }

      const viewBefore = this.viewSnapshot();

      // Players receive only the scenes they may see, without images.
      // New ones (just revealed by the host) need a fresh config with images;
      // ones missing from the list were hidden and are dropped.
      if (!this.isHost) {
        const hasNewScenes = scenes.some(incoming =>
          !this.roomConfig.scenes.some(scene => scene.id === incoming.id) ||
          !(incoming.subScenes || []).every(subscene => this.hasSubscene(incoming.id, subscene.id))
        );

        if (hasNewScenes) {
          await this.reloadPlayerConfig();
          return;
        }

        this.removeHiddenScenes(scenes);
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
              if (incomingSub.isMap !== undefined) existingSub.isMap = incomingSub.isMap;
              // Update playerPositions from broadcast
              if (incomingSub.playerPositions !== undefined) {
                existingSub.playerPositions = incomingSub.playerPositions;
                debugLog(`Updated playerPositions for ${existingScene.id}/${existingSub.id}:`, existingSub.playerPositions);
              }
              // Keep existing resource data
            }
          });
        }
      });
      
      // For clients: update available tabs only
      if (!this.isHost) {
        this.updateCurrentSceneFlag();
        this.ensureVisibleView();
        this.renderScenes();
        this.renderSubscenes({ display: false });
      }

      // Re-render if the view changed, or to show updated icons on a map
      const currentSubscene = this.getShownSubscene();

      if (currentSubscene?.isMap || !this.sameView(viewBefore, this.viewSnapshot())) {
        debugLog('Re-rendering map after scene list update');
        this.displayCurrentResource();
      }
    });
    
    // Listen for player position updates
    socketClient.onPlayerPositionUpdate((data) => {
      debugLog('Player position update received:', data);
      const { sceneId, subsceneId, username, x, y } = data;
      
      if (!this.roomConfig) return;
      
      // Find the scene and subscene
      const scene = this.roomConfig.scenes.find(s => s.id === sceneId);
      if (!scene) {
        console.warn('Scene not found for position update:', sceneId);
        return;
      }
      
      const subscene = scene.subScenes.find(ss => ss.id === subsceneId);
      if (!subscene) {
        console.warn('Subscene not found for position update:', subsceneId, 'in scene:', sceneId);
        return;
      }
      
      // Update position in local config so it persists when switching scenes
      if (!subscene.playerPositions) subscene.playerPositions = [];
      const existingPos = subscene.playerPositions.find(p => p.username === username);
      
      if (existingPos) {
        debugLog(`Updating existing position for ${username}: (${existingPos.x}, ${existingPos.y}) -> (${x}, ${y})`);
        existingPos.x = x;
        existingPos.y = y;
      } else {
        debugLog(`Adding new position for ${username}: (${x}, ${y})`);
        subscene.playerPositions.push({ username, x, y });
      }
      
      // The server has saved the move: nobody saves the config for it

      // Also update currentSceneData if this update is for the selected scene
      if (this.currentSceneId === 'current' && this.currentSceneData) {
        // Check if the updated scene is the one that's currently selected/displayed
        const updatedScene = this.roomConfig.scenes.find(s => s.id === sceneId);
        const selectedScene = this.roomConfig.scenes.find(s => s.subScenes.some(ss => ss.isSelected));
        
        if (updatedScene && selectedScene && updatedScene.id === selectedScene.id) {
          const currentSubscene = this.currentSceneData.subScenes.find(ss => ss.id === subsceneId);
          if (currentSubscene) {
            if (!currentSubscene.playerPositions) currentSubscene.playerPositions = [];
            const currentPos = currentSubscene.playerPositions.find(p => p.username === username);
            if (currentPos) {
              currentPos.x = x;
              currentPos.y = y;
            } else {
              currentSubscene.playerPositions.push({ username, x, y });
            }
            debugLog('Also updated currentSceneData for selected scene:', currentSubscene.playerPositions);
          }
        }
      }
      
      // Update icon position directly if we're currently viewing this subscene
      // Check both direct scene match AND if viewing 'current' scene for a selected scene update
      let isViewingThisScene = (this.currentSceneId === sceneId && this.currentSubsceneId === subsceneId);
      
      // Also check if viewing 'current' scene and this update is for the selected scene
      if (this.currentSceneId === 'current' && this.currentSubsceneId === subsceneId) {
        const updatedScene = this.roomConfig.scenes.find(s => s.id === sceneId);
        const selectedScene = this.roomConfig.scenes.find(s => s.subScenes.some(ss => ss.isSelected));
        if (updatedScene && selectedScene && updatedScene.id === selectedScene.id) {
          isViewingThisScene = true;
        }
      }
      
      if (isViewingThisScene) {
        debugLog('Currently viewing this scene, updating icon visually...');
        const transformContainer = document.querySelector('.resource-transform-container');
        if (transformContainer) {
          // Find the icon for this user (escape special characters in username)
          const icon = Array.from(transformContainer.querySelectorAll('.player-icon'))
            .find(el => el.dataset.username === username);
          const img = transformContainer.querySelector('img');
          
          if (icon && img && img.naturalWidth && img.naturalHeight) {
            // Calculate scaled position
            const scaleX = img.width / img.naturalWidth;
            const scaleY = img.height / img.naturalHeight;
            const newLeft = x * scaleX;
            const newTop = y * scaleY;
            
            debugLog(`Updating icon for ${username}: natural(${x}, ${y}) -> rendered(${newLeft}, ${newTop}), scale(${scaleX}, ${scaleY})`);
            
            icon.style.left = `${newLeft}px`;
            icon.style.top = `${newTop}px`;
          } else if (!icon) {
            // Icon doesn't exist, need to re-render all icons
            debugLog(`Icon not found for ${username}, re-rendering all icons`);
            this.displayCurrentResource();
          }
        }
      } else {
        debugLog('Not currently viewing this scene, skipping visual update');
      }
    });
    
    // Keep old scene:update listener for backward compatibility
    socketClient.onSceneUpdate((data) => {
      debugLog('Scene update received (legacy):', data);
      const { sceneId, subsceneId, scenes } = data;
      
      if (!this.roomConfig) {
        console.error('Cannot update scene: room config not loaded');
        return;
      }
      
      // Update scenes if provided - merge carefully to preserve runtime state
      if (scenes) {
        // Build a map of existing playerPositions by scene+subscene ID
        const positionsCache = new Map();
        this.roomConfig.scenes.forEach(scene => {
          scene.subScenes.forEach(subscene => {
            if (subscene.playerPositions && subscene.playerPositions.length > 0) {
              positionsCache.set(`${scene.id}-${subscene.id}`, subscene.playerPositions);
            }
          });
        });
        
        debugLog('Cached positions before merge:', Array.from(positionsCache.entries()));
        
        // Replace scenes with new data
        this.roomConfig.scenes = scenes;
        
        // Restore cached playerPositions
        this.roomConfig.scenes.forEach(scene => {
          scene.subScenes.forEach(subscene => {
            const cacheKey = `${scene.id}-${subscene.id}`;
            if (positionsCache.has(cacheKey)) {
              subscene.playerPositions = positionsCache.get(cacheKey);
              debugLog(`Restored positions for ${cacheKey}:`, subscene.playerPositions);
            }
          });
        });
        
        // Initialize undefined properties
        this.roomConfig.scenes.forEach(scene => {
          if (scene.isAvailable === undefined) scene.isAvailable = true;
          scene.subScenes.forEach(subscene => {
            if (subscene.isAvailable === undefined) subscene.isAvailable = true;
            if (subscene.isSelected === undefined) subscene.isSelected = false;
            if (subscene.isMap === undefined) subscene.isMap = false;
            if (!subscene.playerPositions) subscene.playerPositions = [];
          });
        });
        
        // Ensure at least one subscene is selected
        let hasSelectedSubscene = this.roomConfig.scenes.some(scene => 
          scene.subScenes.some(subscene => subscene.isSelected)
        );
        if (!hasSelectedSubscene && this.roomConfig.scenes.length > 0 && this.roomConfig.scenes[0].subScenes.length > 0) {
          this.roomConfig.scenes[0].subScenes[0].isSelected = true;
        }
      }
      
      this.currentSceneId = sceneId;
      this.currentSubsceneId = subsceneId;
      
      debugLog('After scene merge, current subscene isMap:', 
        this.roomConfig.scenes.find(s => s.id === sceneId)?.subScenes.find(ss => ss.id === subsceneId)?.isMap);
      
      if (!this.isHost) {
        this.checkAndFixAvailability();
      }
      
      this.renderScenes();
      this.renderSubscenes(); // This updates currentSceneData
      
      // If we're viewing the 'current' scene, make sure currentSceneData is synced
      if (this.currentSceneId === 'current') {
        const sceneWithSelected = this.roomConfig.scenes.find(s => 
          s.subScenes.some(ss => ss.isSelected)
        );
        if (sceneWithSelected) {
          this.currentSceneData = JSON.parse(JSON.stringify(sceneWithSelected));
          this.currentSceneData.isCurrent = true;
          debugLog('Synced currentSceneData with selected scene:', sceneWithSelected.id);
        }
      }
      
      this.displayCurrentResource();
    });
    
    debugLog('Socket listeners registered');
  }

  hasSubscene(sceneId, subsceneId) {
    const scene = this.roomConfig?.scenes?.find(s => s.id === sceneId);
    return Boolean(scene && scene.subScenes.some(ss => ss.id === subsceneId));
  }

  // The subscene on screen: from the Current tab's copy or from the scenes
  getShownSubscene() {
    const scene = this.currentSceneId === 'current'
      ? this.currentSceneData
      : this.roomConfig?.scenes.find(s => s.id === this.currentSceneId);
    return scene?.subScenes.find(ss => ss.id === this.currentSubsceneId) || null;
  }

  // What is on screen, to redraw it (and lose the player's zoom) only when it changed
  viewSnapshot() {
    const subscene = this.getShownSubscene();
    return {
      sceneId: this.currentSceneId,
      subsceneId: this.currentSubsceneId,
      shown: Boolean(subscene),
      resource: subscene?.resource || '',
      isMap: Boolean(subscene?.isMap),
      fog: fogKey(subscene)
    };
  }

  sameView(a, b) {
    return a.sceneId === b.sceneId && a.subsceneId === b.subsceneId && a.shown === b.shown &&
      a.resource === b.resource && a.isMap === b.isMap;
  }

  // Players: after the scenes changed, keep their view if they can still see it and redraw
  // the tabs. The picture is redrawn only if what they look at changed.
  refreshPlayerView(viewBefore) {
    this.updateCurrentSceneFlag();
    this.ensureVisibleView();
    this.renderScenes();
    this.renderSubscenes({ display: false });
    this.renderDiceButtons();

    const viewAfter = this.viewSnapshot();
    if (!this.sameView(viewBefore, viewAfter)) {
      this.displayCurrentResource();
    } else if (viewBefore.fog !== viewAfter.fog) {
      this.refreshFog();
    }
  }

  // Players: the host saved the room config. The server sends the scenes this player may
  // see (images as addresses of files) and the dice.
  applyPlayerScenesUpdate({ scenes, dices, updatedAt } = {}) {
    if (this.isHost || !this.roomConfig || !Array.isArray(scenes)) return;

    // Updates of two saves can arrive in either order: keep the newest
    const savedAt = Date.parse(updatedAt);
    if (Number.isFinite(savedAt)) {
      if (savedAt < this.scenesUpdatedAt) return;
      this.scenesUpdatedAt = savedAt;
    }

    // A config already being fetched may predate this save: fetch it again
    if (this.reloadingConfig) this.reloadAgain = true;

    const viewBefore = this.viewSnapshot();
    const knownScenes = new Map(this.roomConfig.scenes.map(scene => [scene.id, scene]));

    this.roomConfig.scenes = scenes.map(({ subScenes, ...scene }) => {
      const knownScene = knownScenes.get(scene.id);

      return {
        ...scene,
        subScenes: (subScenes || []).map(({ playerPositions, ...subscene }) => {
          const known = knownScene?.subScenes.find(ss => ss.id === subscene.id);

          return {
            ...known,
            ...subscene,
            // Tokens move by player:positionUpdate, which may be newer than this save
            playerPositions: known?.playerPositions || playerPositions || []
          };
        })
      };
    });

    if (Array.isArray(dices) && dices.length > 0) {
      this.roomConfig.dices = dices;
    }

    this.refreshPlayerView(viewBefore);
  }

  // Players: fetch the config again (the server sends only what they may see).
  // Calls made while a fetch is running share it, and it runs once more after.
  reloadPlayerConfig() {
    if (this.isHost || !this.currentRoom) return Promise.resolve();

    if (this.reloadingConfig) {
      this.reloadAgain = true;
      return this.reloadingConfig;
    }

    this.reloadingConfig = (async () => {
      try {
        do {
          this.reloadAgain = false;
          await this.fetchPlayerConfig();
        } while (this.reloadAgain && !this.isHost && this.currentRoom);
      } finally {
        this.reloadingConfig = null;
      }
    })();

    return this.reloadingConfig;
  }

  async fetchPlayerConfig() {
    const roomId = this.currentRoom.id;

    try {
      const { config } = await api.getRoomConfig(roomId);
      // The player may have left the room while the request was in flight,
      // and a newer save means this config is already stale: the loop fetches again
      if (!this.currentRoom || this.currentRoom.id !== roomId || this.isHost || this.reloadAgain) return;

      const viewBefore = this.viewSnapshot();

      this.roomConfig = config && typeof config === 'object' ? config : {};
      if (!Array.isArray(this.roomConfig.scenes)) this.roomConfig.scenes = [];
      if (!this.roomConfig.dices || this.roomConfig.dices.length === 0) {
        this.roomConfig.dices = [100, 20, 10, 8, 6, 4];
      }

      this.refreshPlayerView(viewBefore);
    } catch (error) {
      console.error('Failed to reload room config:', error);
    }
  }

  // Players: drop scenes and subscenes missing from the host's latest list
  removeHiddenScenes(visibleScenes) {
    const visibleById = new Map(visibleScenes.map(scene => [scene.id, scene]));

    this.roomConfig.scenes = this.roomConfig.scenes
      .filter(scene => visibleById.has(scene.id))
      .map(scene => {
        const visibleSubscenes = visibleById.get(scene.id).subScenes || [];
        return {
          ...scene,
          subScenes: scene.subScenes.filter(subscene =>
            visibleSubscenes.some(visible => visible.id === subscene.id)
          )
        };
      });
  }

  // Players see a scene's tab only if it is available, and its subscene tabs only if those are
  canViewSubscene(sceneId, subsceneId) {
    const scene = this.roomConfig?.scenes?.find(s => s.id === sceneId);
    const subscene = scene?.subScenes.find(ss => ss.id === subsceneId);
    return Boolean(scene?.isAvailable && subscene?.isAvailable);
  }

  // Players: if the scene they were looking at was hidden, move them to one they can see
  ensureVisibleView() {
    const selectedSubscene = this.currentSceneData?.subScenes.find(ss => ss.isSelected);

    // The Current tab follows whatever the host marked as current
    if (this.currentSceneId === 'current' && selectedSubscene) {
      this.currentSubsceneId = selectedSubscene.id;
      return;
    }
    if (this.canViewSubscene(this.currentSceneId, this.currentSubsceneId)) return;

    const firstVisibleScene = this.roomConfig.scenes.find(scene =>
      scene.isAvailable && scene.subScenes.some(ss => ss.isAvailable)
    );

    if (selectedSubscene) {
      this.currentSceneId = 'current';
      this.currentSubsceneId = selectedSubscene.id;
    } else if (firstVisibleScene) {
      this.currentSceneId = firstVisibleScene.id;
      this.currentSubsceneId = firstVisibleScene.subScenes.find(ss => ss.isAvailable).id;
    } else {
      this.currentSceneId = null;
      this.currentSubsceneId = null;
      this.showNoScene();
    }
  }

  // No scene to show: a player whose host has hidden every scene
  showNoScene() {
    const display = document.getElementById('scene-resource-display');
    if (display) {
      display.removeAttribute('data-zoom-hint');
      display.innerHTML = `<p class="placeholder">${escapeHtml(i18n.t('room.noSceneResource'))}</p>`;
    }
  }

  // keepView: stay on the scene shown, if the config still has it (a reload of the host's page)
  initializeWithConfig({ keepView = false } = {}) {
    const viewBefore = { sceneId: this.currentSceneId, subsceneId: this.currentSubsceneId };
    // Players get only the scenes they may see; an empty list stays empty
    if (!this.isHost && !Array.isArray(this.roomConfig.scenes)) {
      this.roomConfig.scenes = [];
    }

    // Ensure default structure
    if (this.isHost && (!this.roomConfig.scenes || this.roomConfig.scenes.length === 0)) {
      this.roomConfig.scenes = [{
        id: 'default',
        name: i18n.t('room.defaultSceneName'),
        isAvailable: true,
        subScenes: [{
          id: 'default',
          name: i18n.t('room.defaultSubsceneName'),
          isAvailable: true,
          isSelected: true,
          isMap: false,
          playerPositions: [],
          resource: ''
        }]
      }];
    }
    
    // Load current scene from config or default to first
    if (keepView && (viewBefore.sceneId === 'current' || this.hasSubscene(viewBefore.sceneId, viewBefore.subsceneId))) {
      this.currentSceneId = viewBefore.sceneId;
      this.currentSubsceneId = viewBefore.subsceneId;
    } else if (this.roomConfig.currentSceneId && this.roomConfig.currentSubsceneId) {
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
    if (keepView && this.currentSceneId === 'current' && this.currentSceneData) {
      const selected = this.currentSceneData.subScenes.find(ss => ss.isSelected);
      if (selected) this.currentSubsceneId = selected.id;
    }
    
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
      if (Number.isInteger(response.revision)) this.configRevision = response.revision;
      
      // Ensure default structure
      if (!this.roomConfig.scenes || this.roomConfig.scenes.length === 0) {
        this.roomConfig.scenes = [{
          id: 'default',
          name: i18n.t('room.defaultSceneName'),
          subScenes: [{
            id: 'default',
            name: i18n.t('room.defaultSubsceneName'),
            isMap: false,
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
          if (subscene.isMap === undefined) subscene.isMap = false;
          if (!subscene.playerPositions) subscene.playerPositions = [];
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
          name: i18n.t('room.defaultSceneName'),
          isCurrent: false,
          subScenes: [{
            id: 'default',
            name: i18n.t('room.defaultSubsceneName'),
            isSelected: false,
            isMap: false,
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
      toggleBtn.textContent = i18n.t('room.viewMode');
      roomView.classList.add('editor-mode');
      
      // Show add buttons and close buttons
      document.getElementById('add-scene-btn').classList.remove('hidden');
      document.getElementById('add-subscene-btn').classList.remove('hidden');
    } else {
      toggleBtn.classList.remove('active');
      toggleBtn.textContent = i18n.t('room.editorMode');
      roomView.classList.remove('editor-mode');
      
      // Hide add buttons
      document.getElementById('add-scene-btn').classList.add('hidden');
      document.getElementById('add-subscene-btn').classList.add('hidden');
    }
    
    // Re-render to show/hide editor controls (tabs: edit/delete buttons or
    // availability checkboxes; picture: its editor toolbar). Before the room's
    // state has arrived there is nothing to redraw: it is drawn in this mode then.
    if (this.roomConfig) {
      this.renderScenes();
      this.renderSubscenes();
    }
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
        if (this.currentSceneId === 'current') currentTab.setAttribute('aria-current', 'true');
        currentTab.dataset.sceneId = 'current';
        
        const span = document.createElement('span');
        span.textContent = i18n.t('room.current');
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
       ( s.isAvailable )
      );
    }
    
    // Render scene tabs
    scenesToRender.forEach((scene, index) => {
      const tab = document.createElement('button');
      tab.className = 'tab-btn' + (scene.id === this.currentSceneId ? ' active' : '');
      if (scene.id === this.currentSceneId) tab.setAttribute('aria-current', 'true');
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
        checkbox.title = i18n.t('room.availableForPlayers');
        checkbox.setAttribute('aria-label', checkbox.title);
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
        editBtn.title = i18n.t('room.renameScene');
        editBtn.setAttribute('aria-label', editBtn.title);
        editBtn.onclick = (e) => {
          e.stopPropagation();
          this.renameScene(scene.id);
        };
        tab.appendChild(editBtn);
        
        if (this.roomConfig.scenes.length > 1) {
          const closeBtn = document.createElement('button');
          closeBtn.className = 'close-btn';
          closeBtn.textContent = '×';
          closeBtn.title = i18n.t('room.deleteScene');
          closeBtn.setAttribute('aria-label', closeBtn.title);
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

  // display: false redraws only the tabs, leaving the picture (and its zoom) as it is
  renderSubscenes({ display = true } = {}) {
    const subsceneTabs = document.getElementById('subscene-tabs');
    const addBtn = document.getElementById('add-subscene-btn');

    // Clear existing tabs except add button
    const existingTabs = subsceneTabs.querySelectorAll('.tab-btn:not(.add-btn)');
    existingTabs.forEach(tab => tab.remove());

    // Use currentSceneData for 'current' tab, otherwise find from scenes
    const currentScene = this.currentSceneId === 'current'
      ? this.currentSceneData
      : this.roomConfig.scenes.find(s => s.id === this.currentSceneId);
    if (!currentScene) return;

    // Filter subscenes based on user role
    let subscenesToRender = currentScene.subScenes;
    if (!this.isHost) {
        if(currentScene.isCurrent){
            // subscenesToRender = currentScene.subScenes.filter(ss => ss.isSelected);
            subscenesToRender = currentScene.subScenes.filter(ss => false);
        }
        else {
            subscenesToRender = currentScene.subScenes.filter(ss => ss.isAvailable);
        }
    }
    
    // Render subscene tabs
    subscenesToRender.forEach(subscene => {
      const tab = document.createElement('button');
      tab.className = 'tab-btn vertical' + (subscene.id === this.currentSubsceneId ? ' active' : '');
      if (subscene.id === this.currentSubsceneId) tab.setAttribute('aria-current', 'true');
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
        selectBtn.title = i18n.t('room.markSelected');
        selectBtn.setAttribute('aria-label', selectBtn.title);
        selectBtn.onclick = (e) => {
          e.stopPropagation();
          this.toggleSubsceneSelection(subscene.id);
        };
        tab.appendChild(selectBtn);
        
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = subscene.isAvailable;
        checkbox.className = 'availability-checkbox';
        checkbox.title = i18n.t('room.availableForPlayers');
        checkbox.setAttribute('aria-label', checkbox.title);
        checkbox.onclick = (e) => {
          e.stopPropagation();
          this.toggleSubsceneAvailability(subscene.id);
        };
        tab.appendChild(checkbox);

        const mapCheckbox = document.createElement('input');
        mapCheckbox.type = 'checkbox';
        mapCheckbox.checked = !!subscene.isMap;
        mapCheckbox.className = 'availability-checkbox';
        mapCheckbox.title = i18n.t('room.treatAsMap');
        mapCheckbox.setAttribute('aria-label', mapCheckbox.title);
        mapCheckbox.onclick = (e) => {
          e.stopPropagation();
          this.toggleSubsceneIsMap(subscene.id);
        };
        const mapLabel = document.createElement('span');
        mapLabel.className = 'map-label';
        mapLabel.textContent = i18n.t('room.mapLabel');
        tab.appendChild(mapCheckbox);
        tab.appendChild(mapLabel);
      }
      
      // Add edit and close buttons if in editor mode
      if (this.isEditorMode) {
        const editBtn = document.createElement('button');
        editBtn.className = 'edit-btn';
        editBtn.textContent = '✎';
        editBtn.title = i18n.t('room.renameSubscene');
        editBtn.setAttribute('aria-label', editBtn.title);
        editBtn.onclick = (e) => {
          e.stopPropagation();
          this.renameSubscene(subscene.id);
        };
        tab.appendChild(editBtn);

        const mapCheckbox = document.createElement('input');
        mapCheckbox.type = 'checkbox';
        mapCheckbox.checked = !!subscene.isMap;
        mapCheckbox.className = 'availability-checkbox';
        mapCheckbox.title = i18n.t('room.treatAsMap');
        mapCheckbox.setAttribute('aria-label', mapCheckbox.title);
        mapCheckbox.onclick = (e) => {
          e.stopPropagation();
          this.toggleSubsceneIsMap(subscene.id);
        };
        const mapLabel = document.createElement('span');
        mapLabel.className = 'map-label';
        mapLabel.textContent = i18n.t('room.mapLabel');
        tab.appendChild(mapCheckbox);
        tab.appendChild(mapLabel);
        
        if (currentScene.subScenes.length > 1) {
          const closeBtn = document.createElement('button');
          closeBtn.className = 'close-btn';
          closeBtn.textContent = '×';
          closeBtn.title = i18n.t('room.deleteSubscene');
          closeBtn.setAttribute('aria-label', closeBtn.title);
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

    if (display) {
      this.displayCurrentResource();
    }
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
    
    // If switching to 'current' scene, sync currentSceneData with the selected scene
    if (sceneId === 'current') {
      debugLog('Switching to current scene, looking for selected scene...');
      const sceneWithSelected = this.roomConfig.scenes.find(s => 
        s.subScenes.some(ss => ss.isSelected)
      );
      debugLog('Found scene with selected:', sceneWithSelected?.id, sceneWithSelected?.name);
      if (sceneWithSelected) {
        const selectedSubscene = sceneWithSelected.subScenes.find(ss => ss.isSelected);
        debugLog('Selected subscene positions BEFORE sync:', selectedSubscene?.playerPositions);
        this.currentSceneData = JSON.parse(JSON.stringify(sceneWithSelected));
        this.currentSceneData.isCurrent = true;
        debugLog('Synced currentSceneData when switching to current scene:', sceneWithSelected.id, 'playerPositions:', this.currentSceneData.subScenes.find(ss => ss.isSelected)?.playerPositions);
      } else {
        console.warn('No scene with selected subscene found!');
      }
    }
    
    this.displayCurrentResource();
  }

  selectSubscene(subsceneId) {
    this.currentSubsceneId = subsceneId;
    
    // Update active state
    document.querySelectorAll('#subscene-tabs .tab-btn').forEach(tab => {
      tab.classList.toggle('active', tab.dataset.subsceneId === subsceneId);
    });
    
    // If viewing 'current' scene, sync currentSceneData before displaying
    if (this.currentSceneId === 'current') {
      const sceneWithSelected = this.roomConfig.scenes.find(s => 
        s.subScenes.some(ss => ss.isSelected)
      );
      if (sceneWithSelected) {
        this.currentSceneData = JSON.parse(JSON.stringify(sceneWithSelected));
        this.currentSceneData.isCurrent = true;
        debugLog('Synced currentSceneData in selectSubscene:', this.currentSceneData.subScenes.find(ss => ss.isSelected)?.playerPositions);
      }
    }
    
    this.displayCurrentResource();
  }

  displayCurrentResource() {
    // If displaying 'current' scene, sync currentSceneData with the selected scene first
    if (this.currentSceneId === 'current') {
      debugLog('Displaying current scene, syncing with selected scene...');
      const sceneWithSelected = this.roomConfig.scenes.find(s => 
        s.subScenes.some(ss => ss.isSelected)
      );
      debugLog('Found scene with selected:', sceneWithSelected?.id, sceneWithSelected?.name);
      if (sceneWithSelected) {
        const selectedSubscene = sceneWithSelected.subScenes.find(ss => ss.isSelected);
        debugLog('Selected subscene positions BEFORE sync:', selectedSubscene?.playerPositions);
        this.currentSceneData = JSON.parse(JSON.stringify(sceneWithSelected));
        this.currentSceneData.isCurrent = true;
        debugLog('Synced currentSceneData:', this.currentSceneData.subScenes.find(ss => ss.isSelected)?.playerPositions);
      } else {
        console.warn('No scene with selected subscene found!');
      }
    }
    
    // Use currentSceneData for 'current' tab, otherwise find from scenes
    const currentScene = this.currentSceneId === 'current' 
      ? this.currentSceneData 
      : this.roomConfig.scenes.find(s => s.id === this.currentSceneId);
    if (!currentScene) {
      console.warn('displayCurrentResource: Scene not found:', this.currentSceneId);
      this.showNoScene();
      return;
    }
    
    const currentSubscene = currentScene.subScenes.find(ss => ss.id === this.currentSubsceneId);
    if (!currentSubscene) {
      console.warn('displayCurrentResource: Subscene not found:', this.currentSubsceneId, 'in scene:', this.currentSceneId);
      this.showNoScene();
      return;
    }
    
    debugLog(`displayCurrentResource: Scene ${this.currentSceneId}, Subscene ${this.currentSubsceneId} (${currentSubscene.name}), playerPositions:`, currentSubscene.playerPositions);
    
    const display = document.getElementById('scene-resource-display');
    let transformContainer = null; // Declare at function scope
    
    // Only room images uploaded to the server (or old inline ones)
    const imageUrl = safeImageUrl(currentSubscene.resource);
    
    if (imageUrl) {
      const img = document.createElement('img');
      img.src = imageUrl;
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
      
      // Create a container that will be transformed (image + icons together)
      transformContainer = document.createElement('div');
      transformContainer.className = 'resource-transform-container';
      transformContainer.appendChild(img);
      display.appendChild(transformContainer);
      this.renderFog(transformContainer, currentSubscene);
      
      // Function to render icons after image is ready (call only once)
      let iconsRendered = false;
      const renderIconsIfMap = () => {
        if (iconsRendered) {
          debugLog('Icons already rendered, skipping duplicate call');
          return;
        }
        iconsRendered = true;
        
        debugLog('renderIconsIfMap called - isMap:', currentSubscene.isMap, 'hasContainer:', !!transformContainer);
        if (currentSubscene.isMap && transformContainer) {
          debugLog('Rendering player icons, positions:', currentSubscene.playerPositions);
          this.renderPlayerIcons(transformContainer, currentSubscene);
          
          // Add double-click to move all icons (host only)
          if (this.isHost) {
            transformContainer.addEventListener('dblclick', (e) => {
              // Don't trigger if clicking on an icon
              if (e.target.classList.contains('player-icon') || e.target.closest('.player-icon')) {
                return;
              }
              
              this.moveAllIconsToPosition(e, transformContainer, currentSubscene);
            });
          }
        } else {
          debugLog('Not rendering icons - isMap:', currentSubscene.isMap);
        }
      };
      
      // Wait for image to load before rendering icons
      img.onload = renderIconsIfMap;
      
      // If image is already cached and loaded, onload won't fire, so check immediately
      if (img.complete && img.naturalWidth > 0) {
        renderIconsIfMap();
      }
      
      // Set zoom/drag hint
      display.setAttribute('data-zoom-hint', i18n.t('room.zoomDragHint'));
      
      // Setup zoom and drag controls
      this.setupZoomAndDrag(display, transformContainer);
      
      // Add remove button in editor mode
      if (this.isEditorMode) {
        const toolbar = document.createElement('div');
        toolbar.className = 'resource-toolbar';
        toolbar.innerHTML = `
          <button id="change-resource-btn" class="secondary-btn">${i18n.t('room.changeImage')}</button>
          <button id="remove-resource-btn" class="secondary-btn">${i18n.t('room.removeImage')}</button>
          ${currentSubscene.isMap ? `<button id="reset-icons-btn" class="secondary-btn">${i18n.t('room.resetIcons')}</button>` : ''}
          ${currentSubscene.resourceName ? `<span class="resource-info">${escapeHtml(currentSubscene.resourceName)} (${escapeHtml(this.formatFileSize(currentSubscene.resourceSize))})</span>` : ''}
        `;
        display.appendChild(toolbar);
        
        document.getElementById('change-resource-btn')?.addEventListener('click', () => this.setResource());
        document.getElementById('remove-resource-btn')?.addEventListener('click', () => this.removeResource());
        if (currentSubscene.isMap) {
          document.getElementById('reset-icons-btn')?.addEventListener('click', () => this.resetPlayerIcons(currentSubscene));
        }
      }

      this.renderFogTools(display, transformContainer);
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
    if (bytes < 1024) return i18n.t('room.sizeBytes', { size: bytes });
    if (bytes < 1024 * 1024) return i18n.t('room.sizeKB', { size: (bytes / 1024).toFixed(1) });
    return i18n.t('room.sizeMB', { size: (bytes / (1024 * 1024)).toFixed(1) });
  }

  // The scene and subscene with these ids in the config as it is now (a dialog may have been
  // open while the config was reloaded), or nulls
  findSceneAndSubscene(sceneId, subsceneId) {
    const scene = this.roomConfig?.scenes.find(s => s.id === sceneId) || null;
    const subscene = scene?.subScenes.find(ss => ss.id === subsceneId) || null;
    return { scene, subscene };
  }

  async removeResource() {
    const sceneId = this.currentSceneId;
    const subsceneId = this.currentSubsceneId;
    if (!this.findSceneAndSubscene(sceneId, subsceneId).subscene) return;

    if (!(await confirmDialog(i18n.t('messages.confirmRemoveImage'), { danger: true }))) return;

    const { subscene: currentSubscene } = this.findSceneAndSubscene(sceneId, subsceneId);
    if (!currentSubscene) return;

    currentSubscene.resource = '';
    delete currentSubscene.resourceName;
    delete currentSubscene.resourceType;
    delete currentSubscene.resourceSize;

    await this.saveConfig();
    this.displayCurrentResource();
  }

  async addScene() {
    const name = (await promptDialog(i18n.t('messages.enterSceneName'), '', { maxLength: MAX_SCENE_NAME_LENGTH }))?.trim();
    if (!name || !this.roomConfig) return;

    const newScene = {
      id: `scene_${Date.now()}`,
      name,
      isAvailable: true,
      subScenes: [{
        id: `subscene_${Date.now()}`,
        name: i18n.t('room.defaultSubsceneName'),
        isAvailable: true,
        resource: ''
      }]
    };

    this.roomConfig.scenes.push(newScene);
    await this.saveConfig();
    // The save may have found the config changed elsewhere and reloaded it without this scene
    if (!this.roomConfig?.scenes.some(s => s.id === newScene.id)) return;
    this.currentSceneId = newScene.id;
    this.currentSubsceneId = newScene.subScenes[0].id;
    this.renderScenes();
    this.renderSubscenes();
  }

  async renameScene(sceneId) {
    const scene = this.roomConfig.scenes.find(s => s.id === sceneId);
    if (!scene) return;

    const newName = (await promptDialog(i18n.t('messages.enterNewSceneName'), scene.name, { maxLength: MAX_SCENE_NAME_LENGTH }))?.trim();
    const current = this.roomConfig?.scenes.find(s => s.id === sceneId);
    if (!newName || !current) return;

    current.name = newName;
    await this.saveConfig();
    this.renderScenes();
  }

  async deleteScene(sceneId) {
    if (this.roomConfig.scenes.length <= 1) {
      showMessage(i18n.t('messages.cannotDeleteLastScene'), 'error');
      return;
    }

    if (!(await confirmDialog(i18n.t('messages.confirmDeleteScene'), { danger: true }))) return;
    if (!this.roomConfig?.scenes.some(s => s.id === sceneId) || this.roomConfig.scenes.length <= 1) return;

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
    const sceneId = this.currentSceneId;
    if (!this.roomConfig.scenes.some(s => s.id === sceneId)) return;

    const name = (await promptDialog(i18n.t('messages.enterSubsceneName'), '', { maxLength: MAX_SCENE_NAME_LENGTH }))?.trim();
    const currentScene = this.roomConfig?.scenes.find(s => s.id === sceneId);
    if (!name || !currentScene) return;

    const newSubscene = {
      id: `subscene_${Date.now()}`,
      name,
      isAvailable: true,
      isMap: false,
      playerPositions: [],
      resource: ''
    };

    currentScene.subScenes.push(newSubscene);
    await this.saveConfig();
    if (!this.findSceneAndSubscene(sceneId, newSubscene.id).subscene) return;
    this.currentSubsceneId = newSubscene.id;
    this.renderSubscenes();
  }

  async renameSubscene(subsceneId) {
    const sceneId = this.currentSceneId;
    const { subscene } = this.findSceneAndSubscene(sceneId, subsceneId);
    if (!subscene) return;

    const newName = (await promptDialog(i18n.t('messages.enterNewSubsceneName'), subscene.name, { maxLength: MAX_SCENE_NAME_LENGTH }))?.trim();
    const current = this.findSceneAndSubscene(sceneId, subsceneId).subscene;
    if (!newName || !current) return;

    current.name = newName;
    await this.saveConfig();
    this.renderSubscenes();
  }

  async deleteSubscene(subsceneId) {
    const sceneId = this.currentSceneId;
    const currentScene = this.roomConfig.scenes.find(s => s.id === sceneId);
    if (!currentScene) return;

    if (currentScene.subScenes.length <= 1) {
      showMessage(i18n.t('messages.cannotDeleteLastSubscene'), 'error');
      return;
    }

    if (!(await confirmDialog(i18n.t('messages.confirmDeleteSubscene'), { danger: true }))) return;
    const scene = this.roomConfig?.scenes.find(s => s.id === sceneId);
    if (!scene || scene.subScenes.length <= 1 || !scene.subScenes.some(ss => ss.id === subsceneId)) return;

    scene.subScenes = scene.subScenes.filter(ss => ss.id !== subsceneId);

    // Select first subscene if current was deleted
    if (this.currentSubsceneId === subsceneId) {
      this.currentSubsceneId = scene.subScenes[0].id;
    }

    await this.saveConfig();
    this.renderSubscenes();
  }

  async setResource() {
    const sceneId = this.currentSceneId;
    const subsceneId = this.currentSubsceneId;
    if (!this.findSceneAndSubscene(sceneId, subsceneId).subscene) return;

    // Create file input
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = ROOM_IMAGE_TYPES;

    input.onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;

      // Validate file size (max 5MB)
      if (file.size > 5 * 1024 * 1024) {
        showMessage(i18n.t('messages.fileTooLarge', { size: 5 }), 'error');
        return;
      }

      // Validate file type (the server checks the content too)
      if (!isRoomImageType(file)) {
        showMessage(i18n.t('messages.invalidFileType'), 'error');
        return;
      }

      const roomId = this.currentRoom?.id;
      try {
        // Show loading message
        const display = document.getElementById('scene-resource-display');
        display.innerHTML = `<p class="placeholder">${i18n.t('room.loadingImage')}</p>`;

        // The file goes to the server; the config keeps its address
        const { url } = await api.uploadRoomImage(roomId, file);

        // The subscene as it is now: the config may have been reloaded meanwhile
        const { subscene: currentSubscene } = this.findSceneAndSubscene(sceneId, subsceneId);
        if (!currentSubscene || this.currentRoom?.id !== roomId) return;

        // Store in config
        currentSubscene.resource = url;
        currentSubscene.resourceName = file.name;
        currentSubscene.resourceType = file.type;
        currentSubscene.resourceSize = file.size;

        await this.saveConfig();
        this.displayCurrentResource();

        showMessage(i18n.t('messages.imageUploadedSuccess'), 'success');
      } catch (error) {
        console.error('Failed to upload image:', error);
        showMessage(uploadErrorMessage(error), 'error');
        this.displayCurrentResource();
      }
    };

    input.click();
  }

  // Saves go one after another, each on top of the revision the one before left: two quick
  // changes on this page must not look to the server like a save from another page
  saveConfig() {
    const send = () => this.sendConfig();
    this.savingConfig = (this.savingConfig || Promise.resolve()).then(send, send);
    return this.savingConfig;
  }

  async sendConfig() {
    if (!this.isHost || !this.currentRoom || !this.roomConfig) return;
    const roomId = this.currentRoom.id;

    try {
      // Update current scene in config before saving
      this.roomConfig.currentSceneId = this.currentSceneId;
      this.roomConfig.currentSubsceneId = this.currentSubsceneId;

      const response = await api.updateRoomConfig(roomId, this.roomConfig, this.configRevision ?? undefined);
      if (this.currentRoom?.id === roomId && Number.isInteger(response?.revision)) {
        this.configRevision = response.revision;
      }
      debugLog('Room config saved successfully, revision', response?.revision);
    } catch (error) {
      if (error.code === 'CONFIG_CONFLICT' && this.currentRoom?.id === roomId) {
        // Another of the host's pages saved first: show what it saved; this change is not kept
        showMessage(i18n.t('messages.configChangedElsewhere'), 'error');
        await this.reloadHostConfig();
        return;
      }
      console.error('Failed to save room config:', error);
      showMessage(i18n.t('messages.failedToSaveConfig'), 'error');
    }
  }

  // The host's page: the config was saved on another of the host's pages (a second device, a
  // tab left open). It is fetched and shown; the host stays on the scene they were looking at,
  // if it is still there.
  async reloadHostConfig() {
    if (!this.isHost || !this.currentRoom) return;
    const roomId = this.currentRoom.id;

    try {
      const { config, revision } = await api.getRoomConfig(roomId);
      if (!this.isHost || this.currentRoom?.id !== roomId) return;

      this.roomConfig = config && typeof config === 'object' ? config : {};
      if (Number.isInteger(revision)) this.configRevision = revision;
      this.initializeWithConfig({ keepView: true });
    } catch (error) {
      console.error('Failed to reload room config:', error);
    }
  }

  // Entering a room, before its state arrives (see main.js): no tabs, dice or picture
  // of a previous room, which would act on a room the page has not loaded
  showLoading() {
    document.querySelectorAll('#scene-tabs .tab-btn:not(.add-btn), #subscene-tabs .tab-btn:not(.add-btn)')
      .forEach(tab => tab.remove());

    const diceButtons = document.getElementById('dice-buttons');
    if (diceButtons) diceButtons.innerHTML = '';

    const display = document.getElementById('scene-resource-display');
    if (display) {
      display.removeAttribute('data-zoom-hint');
      display.innerHTML = `<p class="placeholder">${escapeHtml(i18n.t('room.loadingRoom'))}</p>`;
    }
  }

  cleanup() {
    // Leave editor mode, so the next room starts in view mode
    if (this.isEditorMode) {
      this.toggleEditorMode();
    }
    this.isEditorMode = false;
    this.currentRoom = null;
    this.roomConfig = null;
    this.zoomTarget = null;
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
  }

  async toggleSubsceneAvailability(subsceneId) {
    const currentScene = this.roomConfig.scenes.find(s => s.id === this.currentSceneId);
    if (!currentScene) return;
    
    const subscene = currentScene.subScenes.find(ss => ss.id === subsceneId);
    if (!subscene) return;
    
    subscene.isAvailable = !subscene.isAvailable;
    await this.saveConfig();
    this.renderSubscenes();
  }

  async toggleSubsceneIsMap(subsceneId) {
    const currentScene = this.roomConfig.scenes.find(s => s.id === this.currentSceneId);
    if (!currentScene) return;

    const subscene = currentScene.subScenes.find(ss => ss.id === subsceneId);
    if (!subscene) return;

    subscene.isMap = !subscene.isMap;
    await this.saveConfig();
    this.renderSubscenes();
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
    input.accept = ROOM_IMAGE_TYPES;
    
    input.onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;

      // Check file size (10MB limit)
      if (file.size > 10 * 1024 * 1024) {
        showMessage(i18n.t('messages.fileTooLarge', { size: 10 }), 'error');
        return;
      }

      if (!isRoomImageType(file)) {
        showMessage(i18n.t('messages.invalidFileType'), 'error');
        return;
      }

      try {
        // The file goes to the server; the config keeps its address
        const { url: backgroundUrl } = await api.uploadRoomImage(this.currentRoom.id, file);
          
        // Update room config with background
        if (!this.roomConfig) this.roomConfig = { scenes: [] };
        this.roomConfig.backgroundImage = backgroundUrl;
          
        await this.saveConfig();
        this.applyRoomBackground();
          
        // Broadcast to all users
        socketClient.broadcastBackground(this.currentRoom.id, backgroundUrl);
      } catch (error) {
        console.error('Failed to upload background:', error);
        showMessage(uploadErrorMessage(error), 'error');
      }
    };
    
    input.click();
  }

  applyRoomBackground() {
    const body = document.body;
    if (!body) return;

    const background = cssImageUrl(this.roomConfig?.backgroundImage);

    if (background) {
      body.classList.add('has-background');

      // Apply to body::before pseudo-element via CSS
      const style = document.createElement('style');
      style.id = 'room-bg-style';
      style.textContent = `
        body::before {
          background-image: ${background} !important;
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


}

// Parts of the editor kept in their own files
Object.assign(RoomEditor.prototype, mapTokens, sceneZoom, roomDice, fogOfWar);

export const roomEditor = new RoomEditor();
window.__roomEditor = roomEditor;
