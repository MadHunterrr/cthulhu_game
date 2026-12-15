// Who this page is in the room it shows, for the parts of the page that act on it (the dice
// results' buttons, the chat, the fight, the party, handouts). main.js fills it in on each
// room:state and leaves it empty outside a room.
//   room: the room (id, host_id, ...), or null
//   isHost: this page is the room's host's
//   userId: the account's id (null for a guest)
//   guestCharacterId: a guest's own character (null for an account)
//   participants: the room's participants (participants:update)
export const roomState = {
  room: null,
  isHost: false,
  userId: null,
  guestCharacterId: null,
  participants: []
};

export function setRoomState(changes) {
  Object.assign(roomState, changes);
  document.dispatchEvent(new CustomEvent('roomStateChanged'));
}

export function clearRoomState() {
  setRoomState({ room: null, isHost: false, userId: null, guestCharacterId: null, participants: [] });
}

// Whether this page plays the character: the account's own, or the guest's
export function playsCharacter(character) {
  if (!character) return false;
  if (roomState.userId !== null) return character.user_id === roomState.userId;
  return roomState.guestCharacterId !== null && character.id === roomState.guestCharacterId;
}

// Whether this page made a roll (as dice:result or the history gives it): an account by its
// id, a guest by its character (a guest's live rolls carry its session's id instead)
export function rolledHere(roll) {
  if (roomState.userId !== null) return roll.userId === roomState.userId;
  return roomState.guestCharacterId !== null && roll.characterId === roomState.guestCharacterId;
}
