// The page's toasts and dialogs. The dialogs stand in for the browser's alert, confirm and
// prompt: those stop the whole page while open, show their buttons in the browser's language,
// not the interface's, and look nothing like the page.
import { i18n } from './i18n.js';

// ---------------------------------------------------------------------------
// Toasts
// ---------------------------------------------------------------------------

const MAX_MESSAGES = 3;
const MESSAGE_TIME = 5000;

// Toasts, top right, over the page's buttons: they must never stand in their way (see the
// #message-container styles). At most three at a time; a message shown again replaces its copy.
export function showMessage(message, type = 'info') {
  const container = document.getElementById('message-container');
  if (!container) return;

  for (const shown of container.querySelectorAll('.message')) {
    if (shown.textContent === message && shown.classList.contains(type)) removeMessage(shown);
  }
  while (container.children.length >= MAX_MESSAGES) {
    removeMessage(container.firstElementChild);
  }

  const messageEl = document.createElement('div');
  messageEl.className = `message ${type}`;
  messageEl.textContent = message;
  if (type === 'error') messageEl.setAttribute('role', 'alert');
  // On a touch screen a tap closes it (with a mouse, clicks go through it)
  messageEl.addEventListener('click', () => removeMessage(messageEl));
  messageEl.hideTimer = setTimeout(() => removeMessage(messageEl), MESSAGE_TIME);

  container.appendChild(messageEl);
}

function removeMessage(messageEl) {
  clearTimeout(messageEl.hideTimer);
  messageEl.remove();
}

// With a mouse, a toast under the pointer turns see-through, to show the button under it
export function setupMessageSeeThrough() {
  document.addEventListener('pointermove', (event) => {
    if (event.pointerType !== 'mouse') return;
    for (const messageEl of document.querySelectorAll('#message-container .message')) {
      const box = messageEl.getBoundingClientRect();
      const over = event.clientX >= box.left && event.clientX <= box.right &&
        event.clientY >= box.top && event.clientY <= box.bottom;
      messageEl.classList.toggle('see-through', over);
    }
  }, { passive: true });
}

// ---------------------------------------------------------------------------
// Dialogs
// ---------------------------------------------------------------------------

let dialogCount = 0;
// Open dialogs, the newest last: only the newest answers the keyboard
const openDialogs = [];

const FOCUSABLE = 'button, input, select, textarea, [tabindex]:not([tabindex="-1"])';

// Opens a dialog over the page and resolves once it is closed.
//   kind: 'alert' (one button), 'confirm', 'prompt' (a text field) or 'custom' (content given)
//   title, message: its text; content: an element of the caller's (its fields stay readable
//   after the dialog resolves); value, maxLength: the prompt's field
//   okLabel, cancelLabel; danger: OK does something that cannot be undone
// Resolves to: alert, confirm, custom: true for OK, false otherwise; prompt: the text, or null.
// data-dialog-kind on the dialog tells what it is (the tests answer dialogs by it).
export function openDialog({
  kind = 'custom', title = '', message = '', content = null,
  value = '', maxLength = null, okLabel = null, cancelLabel = null, danger = false
} = {}) {
  return new Promise((resolve) => {
    const id = `app-dialog-${++dialogCount}`;
    const previousFocus = document.activeElement;

    const backdrop = document.createElement('div');
    backdrop.className = 'app-dialog-backdrop';

    const dialog = document.createElement('div');
    dialog.className = 'app-dialog';
    dialog.dataset.dialogKind = kind;
    dialog.setAttribute('role', kind === 'alert' || danger ? 'alertdialog' : 'dialog');
    dialog.setAttribute('aria-modal', 'true');

    if (title) {
      const heading = document.createElement('h3');
      heading.className = 'app-dialog-title';
      heading.id = `${id}-title`;
      heading.textContent = title;
      dialog.appendChild(heading);
      dialog.setAttribute('aria-labelledby', heading.id);
    }

    if (message) {
      const text = document.createElement('p');
      text.className = 'app-dialog-message';
      text.id = `${id}-message`;
      text.textContent = message;
      dialog.appendChild(text);
      dialog.setAttribute(title ? 'aria-describedby' : 'aria-labelledby', text.id);
    }

    if (content) dialog.appendChild(content);

    let field = null;
    if (kind === 'prompt') {
      field = document.createElement('input');
      field.type = 'text';
      field.className = 'app-dialog-input';
      field.value = value ?? '';
      if (maxLength) field.maxLength = maxLength;
      if (message) field.setAttribute('aria-labelledby', `${id}-message`);
      dialog.appendChild(field);
    }

    const buttons = document.createElement('div');
    buttons.className = 'app-dialog-buttons';

    let cancelButton = null;
    if (kind !== 'alert') {
      cancelButton = document.createElement('button');
      cancelButton.type = 'button';
      cancelButton.className = 'btn-small app-dialog-cancel';
      cancelButton.textContent = cancelLabel || i18n.t('dialog.cancel');
      buttons.appendChild(cancelButton);
    }

    const okButton = document.createElement('button');
    okButton.type = 'button';
    okButton.className = `btn-small app-dialog-ok${danger ? ' btn-danger' : ' app-dialog-primary'}`;
    okButton.textContent = okLabel || i18n.t('dialog.ok');
    buttons.appendChild(okButton);
    dialog.appendChild(buttons);

    backdrop.appendChild(dialog);

    let closed = false;
    const close = (accepted) => {
      if (closed) return;
      closed = true;
      document.removeEventListener('keydown', onKey, true);
      openDialogs.splice(openDialogs.indexOf(backdrop), 1);
      backdrop.remove();
      if (previousFocus && previousFocus.isConnected && typeof previousFocus.focus === 'function') {
        previousFocus.focus();
      }
      if (kind === 'prompt') resolve(accepted ? field.value : null);
      else resolve(kind === 'alert' ? true : accepted);
    };

    // Escape cancels; Enter in a text field means OK; Tab stays inside the dialog
    const onKey = (event) => {
      if (openDialogs[openDialogs.length - 1] !== backdrop) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close(false);
      } else if (event.key === 'Enter' && event.target.matches?.('input:not([type="checkbox"]), select')) {
        event.preventDefault();
        event.stopPropagation();
        close(true);
      } else if (event.key === 'Tab') {
        const focusable = [...dialog.querySelectorAll(FOCUSABLE)].filter((el) => !el.disabled);
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    okButton.addEventListener('click', () => close(true));
    cancelButton?.addEventListener('click', () => close(false));
    // A click beside the dialog cancels it (closes an alert)
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) close(false);
    });
    document.addEventListener('keydown', onKey, true);

    openDialogs.push(backdrop);
    document.body.appendChild(backdrop);

    const firstField = field || content?.querySelector('input, select, textarea');
    if (firstField) {
      firstField.focus();
      if (field) field.select();
    } else {
      (danger && cancelButton ? cancelButton : okButton).focus();
    }
  });
}

// The page's alert: a message to read before going on
export const noticeDialog = (message, options = {}) => openDialog({ ...options, kind: 'alert', message });

// The page's confirm: true if the user agreed
export const confirmDialog = (message, options = {}) => openDialog({ ...options, kind: 'confirm', message });

// The page's prompt: the text typed, or null if cancelled
export const promptDialog = (message, value = '', options = {}) =>
  openDialog({ ...options, kind: 'prompt', message, value });
