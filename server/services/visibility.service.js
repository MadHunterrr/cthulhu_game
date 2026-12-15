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
    const visibleSubScenes = subScenes
      .filter((subscene) =>
        subscene && (isTrue(subscene.isSelected) || (sceneVisible && isTrue(subscene.isAvailable)))
      )
      .map((subscene) => (subscene.fog === undefined ? subscene : { ...subscene, fog: sanitizeFog(subscene.fog) }));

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

export const MAX_FOG_AREAS = 500;

const fraction = (value) => (Number.isFinite(value) ? Math.min(Math.max(value, 0), 1) : null);

// Fog of war on a map: the host reveals rectangles of the picture, given as fractions of its
// width and height. Only well-formed areas are passed on.
export const sanitizeFog = (fog) => {
  if (!fog || typeof fog !== 'object' || fog.enabled !== true) return { enabled: false, revealed: [] };

  const revealed = [];
  for (const area of Array.isArray(fog.revealed) ? fog.revealed : []) {
    if (revealed.length >= MAX_FOG_AREAS) break;
    const x = fraction(area?.x);
    const y = fraction(area?.y);
    const w = fraction(area?.w);
    const h = fraction(area?.h);
    if (x === null || y === null || w === null || h === null || w === 0 || h === 0) continue;
    revealed.push({ x, y, w: Math.min(w, 1 - x), h: Math.min(h, 1 - y) });
  }
  return { enabled: true, revealed };
};

// What players see of the scenes (images are addresses of files, see image.service.js)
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
      resource: typeof subscene.resource === 'string' ? subscene.resource : '',
      fog: sanitizeFog(subscene.fog),
      ...(withPositions ? { playerPositions: subscene.playerPositions || [] } : {})
    }))
  }));

const dicesOf = (config) => (Array.isArray(config?.dices) ? config.dices : []);

// After the host saved the room config: what players need to know, or null if
// nothing they can see changed. Token positions alone don't count (they travel
// as player:positionUpdate), nor does the background (room:backgroundUpdate).
export const playerScenesUpdate = (previousConfig, config) => {
  const before = JSON.stringify([summarizeScenesForPlayer(previousConfig, { withPositions: false }), dicesOf(previousConfig)]);
  const after = JSON.stringify([summarizeScenesForPlayer(config, { withPositions: false }), dicesOf(config)]);

  if (before === after) return null;

  return {
    scenes: summarizeScenesForPlayer(config, { withPositions: true }),
    dices: dicesOf(config)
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
