// What a player (anyone but the room's host) is allowed to see.
// Hosts always get the unfiltered data.

const isTrue = (flag) => flag === true;

// Keeps scenes and subscenes the host marked as available, plus the
// subscene the host marked as current (players see it in the "Current" tab).
export const filterScenesForPlayer = (scenes) => {
  if (!Array.isArray(scenes)) return [];

  return scenes.flatMap((scene) => {
    if (!scene || typeof scene !== 'object') return [];

    const sceneVisible = isTrue(scene.isAvailable);
    const subScenes = Array.isArray(scene.subScenes) ? scene.subScenes : [];
    const visibleSubScenes = subScenes.filter((subscene) =>
      subscene && (isTrue(subscene.isSelected) || (sceneVisible && isTrue(subscene.isAvailable)))
    );

    if (!sceneVisible && visibleSubScenes.length === 0) return [];
    return [{ ...scene, subScenes: visibleSubScenes }];
  });
};

export const filterConfigForPlayer = (config) => {
  if (!config || typeof config !== 'object') return config;

  const scenes = filterScenesForPlayer(config.scenes);
  const filtered = { ...config, scenes };

  // currentSceneId/currentSubsceneId hold the host's own editor position,
  // which may point at a hidden scene. Point players at the current subscene instead.
  delete filtered.currentSceneId;
  delete filtered.currentSubsceneId;
  for (const scene of scenes) {
    const selected = scene.subScenes.find((subscene) => isTrue(subscene.isSelected));
    if (selected) {
      filtered.currentSceneId = scene.id;
      filtered.currentSubsceneId = selected.id;
      break;
    }
  }

  return filtered;
};

// What players see of the scenes, without the images themselves
const summarizeScenesForPlayer = (config, { withPositions }) =>
  filterScenesForPlayer(config?.scenes).map((scene) => ({
    id: scene.id,
    name: scene.name,
    isAvailable: scene.isAvailable,
    subScenes: scene.subScenes.map((subscene) => ({
      id: subscene.id,
      name: subscene.name,
      isAvailable: subscene.isAvailable,
      isSelected: subscene.isSelected,
      isMap: subscene.isMap,
      hasResource: Boolean(subscene.resource),
      ...(withPositions ? { playerPositions: subscene.playerPositions || [] } : {})
    }))
  }));

const visibleResources = (config) => {
  const resources = new Map();
  for (const scene of filterScenesForPlayer(config?.scenes)) {
    for (const subscene of scene.subScenes) {
      resources.set(`${scene.id}\u0000${subscene.id}`, subscene.resource || '');
    }
  }
  return resources;
};

const dicesOf = (config) => (Array.isArray(config?.dices) ? config.dices : []);

// After the host saved the room config: what players need to know, or null if
// nothing they can see changed. Token positions alone don't count (they travel
// as player:positionUpdate). The payload carries no images, only whether some
// image players can see is new or different (then they fetch their config).
export const playerScenesUpdate = (previousConfig, config) => {
  const before = JSON.stringify([summarizeScenesForPlayer(previousConfig, { withPositions: false }), dicesOf(previousConfig)]);
  const after = JSON.stringify([summarizeScenesForPlayer(config, { withPositions: false }), dicesOf(config)]);

  const previousResources = visibleResources(previousConfig);
  const resourcesChanged = [...visibleResources(config)].some(
    ([key, resource]) => resource !== '' && previousResources.get(key) !== resource
  );

  if (before === after && !resourcesChanged) return null;

  return {
    scenes: summarizeScenesForPlayer(config, { withPositions: true }),
    dices: dicesOf(config),
    resourcesChanged
  };
};

export const filterRoomForViewer = (room, isHost) => {
  if (!room || isHost) return room;
  return { ...room, config: filterConfigForPlayer(room.config) };
};

const isCharacterOwner = (character, viewer) =>
  (character.user_id != null && viewer.userId != null && character.user_id === viewer.userId) ||
  (viewer.characterId != null && character.id === viewer.characterId);

// viewer: { isHost, userId, characterId }
// - host: full character
// - owner: full character without the Keeper's notes
// - others: name and portrait only (needed for map tokens)
export const characterViewFor = (character, viewer) => {
  if (!character || viewer.isHost) return character;

  const data = character.character_data || {};

  if (isCharacterOwner(character, viewer)) {
    const notes = { ...(data.notes || {}) };
    delete notes.keeperNotes;
    return { ...character, character_data: { ...data, notes } };
  }

  const info = data.investigatorInfo || {};
  return {
    id: character.id,
    room_id: character.room_id,
    user_id: character.user_id,
    character_type: character.character_type,
    created_at: character.created_at,
    updated_at: character.updated_at,
    character_data: {
      investigatorInfo: {
        name: info.name || '',
        portrait: info.portrait || ''
      }
    }
  };
};

// Fields a player may not change on their own sheet: the name (it is their
// identity in the room), the status, and the Keeper's notes.
export const mergePlayerCharacterUpdate = (storedData, incomingData) => {
  const stored = storedData || {};
  const storedInfo = stored.investigatorInfo || {};
  const incomingInfo = incomingData.investigatorInfo || {};
  const incomingNotes = { ...(incomingData.notes || {}) };

  delete incomingNotes.keeperNotes;
  if (stored.notes?.keeperNotes !== undefined) {
    incomingNotes.keeperNotes = stored.notes.keeperNotes;
  }

  const investigatorInfo = { ...incomingInfo, name: storedInfo.name };
  if (storedInfo.status !== undefined) {
    investigatorInfo.status = storedInfo.status;
  } else {
    delete investigatorInfo.status;
  }

  return { ...incomingData, investigatorInfo, notes: incomingNotes };
};
