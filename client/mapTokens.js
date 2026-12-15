// Tokens on maps: one per player, placed by the host or by the player (see roomEditor.js).
// Mixed into RoomEditor: `this` is the room editor.
import { i18n } from './i18n.js';
import { socket as socketClient } from './socket.js';
import { cssImageUrl, debugLog } from './utils.js';
import { confirmDialog } from './dialogs.js';

export const mapTokens = {
  async resetPlayerIcons(subscene) {
    if (!this.isHost) return;

    const confirmed = await confirmDialog(i18n.t('messages.confirmResetIcons'));
    if (!confirmed || !this.roomConfig) return;

    debugLog('=== RESET ICONS START ===');
    debugLog('Input subscene:', subscene.id, 'playerPositions:', subscene.playerPositions);
    debugLog('Current scene:', this.currentSceneId);
    debugLog('Participants:', this.participants);

    // Find the actual subscene in roomConfig.scenes (not in currentSceneData)
    let actualSubscene = null;
    for (const scene of this.roomConfig.scenes) {
      const found = scene.subScenes.find(ss => ss.id === subscene.id);
      if (found) {
        actualSubscene = found;
        debugLog('Found actualSubscene in scene:', scene.id);
        break;
      }
    }

    if (!actualSubscene) {
      console.error('Could not find subscene in roomConfig.scenes');
      return;
    }

    debugLog('Before clear - actualSubscene.playerPositions:', actualSubscene.playerPositions);

    // Clear all player positions from the actual subscene
    actualSubscene.playerPositions = [];
    actualSubscene._iconsReset = false; // Allow repopulation

    debugLog('After clear - actualSubscene.playerPositions:', actualSubscene.playerPositions);

    // Recreate positions for active participants (excluding host)
    // Skip characters to only add current participants
    // Keep _iconsReset as false temporarily to allow position creation
    actualSubscene._iconsReset = false;
    this.ensurePlayerPositions(actualSubscene, true);
    // Set back to true to prevent auto-adding characters during render
    actualSubscene._iconsReset = true;

    debugLog('After ensurePlayerPositions - actualSubscene.playerPositions:', actualSubscene.playerPositions);

    // Also update currentSceneData if viewing 'current' scene
    if (this.currentSceneId === 'current' && this.currentSceneData) {
      const currentSubscene = this.currentSceneData.subScenes.find(ss => ss.id === subscene.id);
      if (currentSubscene) {
        debugLog('Updating currentSceneData subscene');
        currentSubscene.playerPositions = [];
        currentSubscene._iconsReset = false;
        this.ensurePlayerPositions(currentSubscene, true);
        currentSubscene._iconsReset = true;
        debugLog('currentSceneData subscene playerPositions:', currentSubscene.playerPositions);
      }
    }

    // Manually remove icons from display
    const display = document.getElementById('scene-resource-display');
    if (display) {
      const icons = display.querySelectorAll('.player-icon');
      icons.forEach(icon => icon.remove());
    }

    // Save to database
    await this.saveConfig();

    // Broadcast scene list update to notify clients
    if (this.isHost && this.roomConfig) {
      const scenesWithoutResources = this.roomConfig.scenes.map(scene => ({
        ...scene,
        subScenes: scene.subScenes.map(ss => ({
          id: ss.id,
          name: ss.name,
          isAvailable: ss.isAvailable,
          isSelected: ss.isSelected,
          isMap: ss.isMap,
          playerPositions: ss.playerPositions
        }))
      }));
      socketClient.updateSceneList(this.currentRoom.id, scenesWithoutResources);
    }

    // Re-render to show new icons
    this.displayCurrentResource();
  },

  // Player icon management
  setParticipants(participants) {
    const oldParticipants = this.participants || [];
    this.participants = participants || [];
    
    debugLog('setParticipants called. Old count:', oldParticipants.length, 'New count:', this.participants.length, 'isHost:', this.isHost);
    
    // If host and participants changed, update positions for map subscenes
    if (this.isHost && this.roomConfig && oldParticipants.length !== this.participants.length) {
      debugLog('Participants changed, updating positions...');
      this.updateParticipantPositions();
    }
    
    // For all users: re-render if viewing a map to show new icons
    if (this.roomConfig) {
      const currentScene = this.currentSceneId === 'current' 
        ? this.currentSceneData 
        : this.roomConfig.scenes.find(s => s.id === this.currentSceneId);
      const currentSubscene = currentScene?.subScenes.find(ss => ss.id === this.currentSubsceneId);
      
      if (currentSubscene?.isMap) {
        debugLog('Re-rendering current map view after participant update');
        this.displayCurrentResource();
      }
    }
  },

  async updateParticipantPositions() {
    if (!this.isHost || !this.roomConfig) return;
    
    debugLog('updateParticipantPositions - currentUsername:', this.currentUsername, 'participants:', this.participants);
    
    let positionsUpdated = false;
    
    // Loop through all scenes and subscenes that are maps
    this.roomConfig.scenes.forEach(scene => {
      scene.subScenes.forEach(subscene => {
        if (subscene.isMap) {
          // Initialize playerPositions if needed
          if (!subscene.playerPositions) subscene.playerPositions = [];
          
          // Add positions for new participants (excluding host)
          this.participants.forEach(participant => {
            // Skip if this is the host's username
            const isHostUser = (participant.username === this.currentUsername) || participant.isHost;
            if (isHostUser) {
              debugLog('Skipping host user:', participant.username);
              return;
            }
            
            const existing = subscene.playerPositions.find(p => p.username === participant.username);
            if (!existing) {
              debugLog(`Adding position for new participant ${participant.username} in ${scene.id}/${subscene.id}`);
              subscene.playerPositions.push({
                username: participant.username,
                x: 500 + (Math.random() - 0.5) * 200,
                y: 500 + (Math.random() - 0.5) * 200
              });
              positionsUpdated = true;
            }
          });
          
          // Remove positions for participants who left
          const initialCount = subscene.playerPositions.length;
          subscene.playerPositions = subscene.playerPositions.filter(pos => {
            // Remove if user left
            const stillExists = this.participants.some(p => p.username === pos.username);
            if (!stillExists) {
              debugLog(`Removing position for ${pos.username} (user left)`);
              return false;
            }
            // Also remove if this is the host's position (cleanup)
            const isHostPos = pos.username === this.currentUsername;
            if (isHostPos) {
              debugLog(`Removing host position for ${pos.username}`);
              return false;
            }
            return true;
          });
          if (subscene.playerPositions.length !== initialCount) {
            positionsUpdated = true;
          }
        }
      });
    });
    
    // If positions were updated, save and broadcast
    if (positionsUpdated) {
      await this.saveConfig();
      
      // Broadcast to all clients
      const scenesWithoutResources = this.roomConfig.scenes.map(scene => ({
        ...scene,
        subScenes: scene.subScenes.map(ss => ({
          id: ss.id,
          name: ss.name,
          isAvailable: ss.isAvailable,
          isSelected: ss.isSelected,
          isMap: ss.isMap,
          playerPositions: ss.playerPositions
        }))
      }));
      socketClient.updateSceneList(this.currentRoom.id, scenesWithoutResources);
      
      // Re-render current view
      this.displayCurrentResource();
    }
  },

  setCharacters(characters) {
    this.characters = characters || new Map();
  },

  setCurrentUsername(username) {
    this.currentUsername = username;
  },

  renderPlayerIcons(transformContainer, subscene) {
    debugLog('renderPlayerIcons called, subscene:', subscene.name, 'positions:', subscene.playerPositions);
    // Remove existing icons
    const existingIcons = transformContainer.querySelectorAll('.player-icon');
    debugLog('Removing', existingIcons.length, 'existing icons');
    existingIcons.forEach(icon => icon.remove());

    // Only auto-add positions if the array is empty and not explicitly reset
    if (!subscene.playerPositions || subscene.playerPositions.length === 0) {
      if (!subscene._iconsReset) {
        // First time setup - add participants and characters
        this.ensurePlayerPositions(subscene);
      } else {
        debugLog('No player positions to render (explicitly reset)');
        return;
      }
    }

    if (!subscene.playerPositions || subscene.playerPositions.length === 0) {
      debugLog('No player positions to render');
      return;
    }

    debugLog('Creating', subscene.playerPositions.length, 'player icons');
    subscene.playerPositions.forEach(pos => {
      // Skip host icon - check if this position is for the current user who is the host
      const isHostPosition = this.isHost && (pos.username === this.currentUsername);
      const participant = this.participants.find(p => p.username === pos.username);
      const participantIsHost = participant && participant.isHost;
      
      if (isHostPosition || participantIsHost) {
        debugLog('Skipping host icon:', pos.username);
        return;
      }
      
      const icon = this.createPlayerIcon(pos, subscene, transformContainer);
      if (icon) {
        transformContainer.appendChild(icon);
        debugLog('Added icon for', pos.username, 'at', pos.x, pos.y);
      }
    });
  },

  ensurePlayerPositions(subscene, skipCharacters = false) {
    // Auto-add all participants who don't have positions yet
    if (!subscene.playerPositions) {
      subscene.playerPositions = [];
    }

    // Don't auto-populate if icons were explicitly reset
    if (subscene._iconsReset) {
      return;
    }

    // Add positions for all participants (except host)
    this.participants.forEach(participant => {
      debugLog('Checking participant:', participant.username, 'isHost:', participant.isHost);
      // Skip host - check if this is the current user and we are the host
      const isThisUserHost = this.isHost && (participant.username === this.currentUsername || participant.isHost);
      if (isThisUserHost) {
        debugLog('Skipping host:', participant.username);
        return;
      }
      
      const existing = subscene.playerPositions.find(p => p.username === participant.username);
      if (!existing) {
        debugLog('Adding position for participant:', participant.username);
        // Add with default position (in natural image coordinates - approximate center)
        subscene.playerPositions.push({
          username: participant.username,
          x: 500 + (Math.random() - 0.5) * 200, // Random offset from center
          y: 500 + (Math.random() - 0.5) * 200
        });
      }
    });

    // Also check for characters (skip if requested, e.g., during reset)
    if (!skipCharacters && this.characters && this.characters.size > 0) {
      this.characters.forEach((char) => {
        const charName = char.character_data?.investigatorInfo?.name;
        if (charName && !subscene.playerPositions.find(p => p.username === charName)) {
          // Add character if not already in positions (natural coordinates)
          subscene.playerPositions.push({
            username: charName,
            x: 500 + Math.random() * 200 - 100, // Random offset near center
            y: 500 + Math.random() * 200 - 100
          });
        }
      });
    }
  },

  createPlayerIcon(position, subscene, transformContainer) {
    const icon = document.createElement('div');
    icon.className = 'player-icon';
    icon.dataset.username = position.username;

    // Get character portrait
    const character = Array.from(this.characters.values()).find(c => 
      c.character_data?.investigatorInfo?.name === position.username ||
      c.user_id === position.username
    );

    const portrait = cssImageUrl(character?.character_data?.investigatorInfo?.portrait);

    if (portrait) {
      icon.style.backgroundImage = portrait;
      icon.style.backgroundSize = 'cover';
      icon.style.backgroundPosition = 'center';
    } else {
      icon.textContent = position.username.charAt(0).toUpperCase();
      icon.style.backgroundColor = this.getColorForUsername(position.username);
    }

    // Get the image element to calculate scaled position
    const img = transformContainer.querySelector('img');
    if (img && img.naturalWidth && img.naturalHeight) {
      // Position is stored relative to natural dimensions, scale to rendered size
      const scaleX = img.width / img.naturalWidth;
      const scaleY = img.height / img.naturalHeight;
      const scaledX = position.x * scaleX;
      const scaledY = position.y * scaleY;
      
      debugLog(`Icon ${position.username}: natural(${position.x}, ${position.y}), img(${img.width}x${img.height}), naturalImg(${img.naturalWidth}x${img.naturalHeight}), scale(${scaleX}, ${scaleY}), rendered(${scaledX}, ${scaledY})`);
      
      icon.style.left = `${scaledX}px`;
      icon.style.top = `${scaledY}px`;
    } else {
      console.warn(`Icon ${position.username}: Image not ready for scaling, using direct position`);
      // Fallback to direct positioning
      icon.style.left = `${position.x}px`;
      icon.style.top = `${position.y}px`;
    }

    // Add label
    const label = document.createElement('div');
    label.className = 'player-icon-label';
    label.textContent = position.username;
    icon.appendChild(label);

    // Setup dragging
    this.setupIconDrag(icon, position, subscene);

    return icon;
  },

  setupIconDrag(icon, position, subscene) {
    const canDrag = this.isHost || position.username === this.currentUsername;
    if (!canDrag) {
      icon.style.cursor = 'default';
      return;
    }

    icon.style.cursor = 'move';
    let isDraggingIcon = false;
    let offsetX = 0;
    let offsetY = 0;

    icon.addEventListener('mousedown', (e) => {
      e.stopPropagation(); // Prevent map dragging
      isDraggingIcon = true;
      
      const iconRect = icon.getBoundingClientRect();
      
      // Calculate offset from mouse position to icon's position within the transformed container
      offsetX = e.clientX - iconRect.left;
      offsetY = e.clientY - iconRect.top;

      icon.classList.add('dragging');

      // Listen on the document only while dragging, so re-rendered icons leave nothing behind
      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mouseup', onMouseUp);
    });

    const onMouseMove = (e) => {
      if (!isDraggingIcon) return;
      e.preventDefault();

      const container = icon.parentElement;
      const containerRect = container.getBoundingClientRect();
      const img = container.querySelector('img');
      
      if (!img || !img.naturalWidth || !img.naturalHeight) return;
      
      // Calculate position relative to the transformed container
      const renderedX = (e.clientX - containerRect.left - offsetX) / this.zoomLevel;
      const renderedY = (e.clientY - containerRect.top - offsetY) / this.zoomLevel;

      // Update icon position visually
      icon.style.left = `${renderedX}px`;
      icon.style.top = `${renderedY}px`;

      // Convert to natural image coordinates for storage
      const scaleX = img.width / img.naturalWidth;
      const scaleY = img.height / img.naturalHeight;
      const naturalX = renderedX / scaleX;
      const naturalY = renderedY / scaleY;

      // Store coordinates relative to natural dimensions
      icon.dataset.x = naturalX;
      icon.dataset.y = naturalY;
    };

    const onMouseUp = () => {
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);

      if (!isDraggingIcon) return;
      isDraggingIcon = false;
      icon.classList.remove('dragging');

      // Update position in config
      const x = parseFloat(icon.dataset.x) || position.x;
      const y = parseFloat(icon.dataset.y) || position.y;
      
      position.x = x;
      position.y = y;
      
      // Also update the position in roomConfig.scenes (not just currentSceneData)
      let actualSceneId = this.currentSceneId;
      if (this.currentSceneId === 'current') {
        const selectedScene = this.roomConfig.scenes.find(s => 
          s.subScenes.some(ss => ss.isSelected)
        );
        if (selectedScene) {
          actualSceneId = selectedScene.id;
        }
      }
      
      const actualScene = this.roomConfig.scenes.find(s => s.id === actualSceneId);
      if (actualScene) {
        const actualSubscene = actualScene.subScenes.find(ss => ss.id === this.currentSubsceneId);
        if (actualSubscene && actualSubscene.playerPositions) {
          const actualPos = actualSubscene.playerPositions.find(p => p.username === position.username);
          if (actualPos) {
            actualPos.x = x;
            actualPos.y = y;
            debugLog('Updated position in roomConfig.scenes:', actualSceneId, this.currentSubsceneId, position.username);
          }
        }
      }

      // The server saves the move and passes it on to the others
      socketClient.broadcastPlayerPosition(
        this.currentRoom.id,
        actualSceneId,
        this.currentSubsceneId,
        position.username,
        x,
        y
      );
    };
  },

  moveAllIconsToPosition(event, transformContainer, subscene) {
    const containerRect = transformContainer.getBoundingClientRect();
    const img = transformContainer.querySelector('img');
    
    if (!img || !img.naturalWidth || !img.naturalHeight) return;
    
    // Calculate click position relative to the transformed container
    const renderedX = (event.clientX - containerRect.left) / this.zoomLevel;
    const renderedY = (event.clientY - containerRect.top) / this.zoomLevel;
    
    // Convert to natural image coordinates
    const scaleX = img.width / img.naturalWidth;
    const scaleY = img.height / img.naturalHeight;
    const naturalX = renderedX / scaleX;
    const naturalY = renderedY / scaleY;
    
    // Update all player positions with small random offsets
    if (subscene.playerPositions) {
      subscene.playerPositions.forEach(pos => {
        // Random offset between -20 and +20 pixels (in natural coordinates)
        const offsetX = (Math.random() - 0.5) * 40 / scaleX;
        const offsetY = (Math.random() - 0.5) * 40 / scaleY;
        
        pos.x = naturalX + offsetX;
        pos.y = naturalY + offsetY;
      });
      
      // The "current" tab stands for the scene whose subscene is selected
      let sceneId = this.currentSceneId;
      if (sceneId === 'current') {
        sceneId = this.roomConfig.scenes.find(s => s.subScenes.some(ss => ss.isSelected))?.id || sceneId;
      }

      // The server saves the moves and passes them on to the others
      subscene.playerPositions.forEach(pos => {
        socketClient.broadcastPlayerPosition(
          this.currentRoom.id,
          sceneId,
          this.currentSubsceneId,
          pos.username,
          pos.x,
          pos.y
        );
      });
      
      // Re-render locally
      this.renderPlayerIcons(transformContainer, subscene);
    }
  },

  getColorForUsername(username) {
    // Generate consistent color from username
    let hash = 0;
    for (let i = 0; i < username.length; i++) {
      hash = username.charCodeAt(i) + ((hash << 5) - hash);
    }
    const hue = hash % 360;
    return `hsl(${hue}, 60%, 50%)`;
  },

  addPlayerPosition(username) {
    const currentScene = this.roomConfig.scenes.find(s => s.id === this.currentSceneId);
    if (!currentScene) return;
    
    const currentSubscene = currentScene.subScenes.find(ss => ss.id === this.currentSubsceneId);
    if (!currentSubscene || !currentSubscene.isMap) return;

    // Check if player already has a position
    const existing = currentSubscene.playerPositions.find(p => p.username === username);
    if (existing) return;

    // Add new position (center of view)
    currentSubscene.playerPositions.push({
      username: username,
      x: 250, // Default center position
      y: 250
    });

    this.saveConfig();
    this.displayCurrentResource();
  },

  removePlayerPosition(username) {
    const currentScene = this.roomConfig.scenes.find(s => s.id === this.currentSceneId);
    if (!currentScene) return;
    
    const currentSubscene = currentScene.subScenes.find(ss => ss.id === this.currentSubsceneId);
    if (!currentSubscene) return;

    currentSubscene.playerPositions = currentSubscene.playerPositions.filter(p => p.username !== username);
    
    this.saveConfig();
    this.displayCurrentResource();
  }
};
