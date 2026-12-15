// The room's chat (sidebar): messages to everyone, or whispered to one participant. The server
// keeps the latest ones and sends a page those it may read (room:state's chatHistory).
import { socket } from './socket.js';
import { i18n } from './i18n.js';
import { roomState } from './roomState.js';
import { showMessage } from './dialogs.js';

const MAX_MESSAGE_LENGTH = 1000;
// How many messages the list keeps
const MESSAGES_SHOWN = 100;

const list = () => document.getElementById('chat-messages');

// Whether a message was sent from this account or guest
const sentHere = (message) => (roomState.userId !== null
  ? message.from?.userId === roomState.userId
  : roomState.guestCharacterId !== null && message.from?.characterId === roomState.guestCharacterId);

const timeOf = (timestamp) => {
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString(i18n.locale === 'ua' ? 'uk-UA' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
};

function renderMessage(message) {
  const item = document.createElement('div');
  item.className = `chat-message${message.to ? ' whisper' : ''}${sentHere(message) ? ' own' : ''}`;
  item.dataset.messageId = message.id;

  const head = document.createElement('div');
  head.className = 'chat-message-head';
  const author = document.createElement('span');
  author.className = 'chat-author';
  author.textContent = message.to
    ? i18n.t('chat.whisperLine', { from: message.username, to: message.to.name })
    : message.username;
  const time = document.createElement('time');
  time.className = 'chat-time';
  time.dateTime = message.timestamp;
  time.textContent = timeOf(message.timestamp);
  head.append(author, time);

  const body = document.createElement('div');
  body.className = 'chat-body';
  body.textContent = message.body;

  item.append(head, body);
  return item;
}

function addMessage(message) {
  const container = list();
  if (!container) return;
  // Kept at the bottom if the reader was there
  const atBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 30;
  container.appendChild(renderMessage(message));
  while (container.children.length > MESSAGES_SHOWN) container.removeChild(container.firstChild);
  if (atBottom) container.scrollTop = container.scrollHeight;
}

// The people a message may be whispered to: everyone in the room but this page's own person.
// An account by its id, a guest by its character.
function whisperChoices() {
  return (roomState.participants || []).flatMap((participant) => {
    if (participant.isAnonymous) {
      if (!participant.characterId || participant.characterId === roomState.guestCharacterId) return [];
      return [{ value: `c${participant.characterId}`, name: participant.username }];
    }
    if (participant.id === roomState.userId) return [];
    return [{ value: `u${participant.id}`, name: participant.username }];
  });
}

export function updateRecipients() {
  const select = document.getElementById('chat-recipient');
  if (!select) return;
  const chosen = select.value;
  select.innerHTML = '';
  const everyone = document.createElement('option');
  everyone.value = '';
  everyone.textContent = i18n.t('chat.everyone');
  select.appendChild(everyone);
  for (const { value, name } of whisperChoices()) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = i18n.t('chat.whisperTo', { name });
    select.appendChild(option);
  }
  // The one chosen stays chosen while they are in the room
  select.value = [...select.options].some((option) => option.value === chosen) ? chosen : '';
}

function recipientOf(value) {
  if (value.startsWith('u')) return { userId: Number(value.slice(1)) };
  if (value.startsWith('c')) return { characterId: Number(value.slice(1)) };
  return null;
}

function sendMessage(event) {
  event.preventDefault();
  const input = document.getElementById('chat-input');
  const body = input.value.trim();
  if (!body || !roomState.room) return;
  if (body.length > MAX_MESSAGE_LENGTH) {
    showMessage(i18n.t('chat.tooLong', { max: MAX_MESSAGE_LENGTH }), 'error');
    return;
  }
  socket.sendChat(roomState.room.id, body, recipientOf(document.getElementById('chat-recipient').value));
  input.value = '';
}

let pageBound = false;

// The page's own controls, bound once
export function bindChatControls() {
  if (pageBound) return;
  pageBound = true;
  document.getElementById('chat-form')?.addEventListener('submit', sendMessage);
  document.getElementById('clear-chat-btn')?.addEventListener('click', () => {
    if (roomState.room) socket.clearChat(roomState.room.id);
  });
  document.addEventListener('roomStateChanged', updateRecipients);
}

// For each new socket
export function setupChatListeners() {
  socket.listen('chat:message', (message) => {
    if (roomState.room) addMessage(message);
  });
  socket.listen('chat:cleared', () => {
    const container = list();
    if (container) container.innerHTML = '';
  });
}

// Entering a room: its latest messages
export function showChat(history) {
  const container = list();
  if (!container) return;
  container.innerHTML = '';
  (Array.isArray(history) ? history : []).forEach(addMessage);
  container.scrollTop = container.scrollHeight;
  document.getElementById('clear-chat-btn')?.classList.toggle('hidden', !roomState.isHost);
  updateRecipients();
}

export function resetChat() {
  const container = list();
  if (container) container.innerHTML = '';
  const input = document.getElementById('chat-input');
  if (input) input.value = '';
}
