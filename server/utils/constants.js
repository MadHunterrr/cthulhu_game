export const HTTP_STATUS = {
  OK: 200,
  CREATED: 201,
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  TOO_MANY_REQUESTS: 429,
  INTERNAL_SERVER_ERROR: 500
};

export const SOCKET_EVENTS = {
  // Connection
  CONNECTION: 'connection',
  DISCONNECT: 'disconnect',

  // Room management
  JOIN_ROOM: 'room:join',
  LEAVE_ROOM: 'room:leave',
  ROOM_STATE: 'room:state',
  // Server → everyone in a room its host deleted (or deleted with its world)
  ROOM_DELETED: 'room:deleted',

  // Scene management
  SCENE_CHANGE: 'scene:change',
  SCENE_UPDATE: 'scene:update',
  CURRENT_SCENE_UPDATE: 'scene:current',
  SCENE_LIST_UPDATE: 'scene:list',
  // Server → players, after the host saved the room config (see playerScenesUpdate)
  SCENES_UPDATE: 'room:scenesUpdate',

  // Dice rolling
  ROLL_DICE: 'dice:roll',
  ROLL_RESULT: 'dice:result',
  CLEAR_DICE_RESULTS: 'dice:clear',
  DICE_PERMISSION_CHANGED: 'dice:permissionChanged',
  TOGGLE_DICE_PERMISSION: 'dice:togglePermission',

  // Errors
  ERROR: 'error'
};

export const DICE_TYPES = {
  D100: 'd100',
  D20: 'd20',
  D10: 'd10',
  D8: 'd8',
  D6: 'd6',
  D4: 'd4'
};

export const ROLL_RESULT_TYPES = {
  CRITICAL_SUCCESS: 'critical_success',
  SUCCESS: 'success',
  FAILURE: 'failure',
  CRITICAL_FAILURE: 'critical_failure'
};

export const USER_ROLES = {
  HOST: 'host',
  PLAYER: 'player'
};
