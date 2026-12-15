// The account panel under the room list: a new password, signing out everywhere, deleting the
// account. Changing the password or deleting the account needs the current password (a
// forgotten one is reset with a link: see passwordReset.js).
import { api } from './api.js';
import { socket } from './socket.js';
import { i18n } from './i18n.js';
import { tooManyAttemptsMessage } from './utils.js';
import { showMessage, confirmDialog } from './dialogs.js';

let hooks = { onNewToken: () => {}, onSignedOut: () => {} };

export function clearAccountForm() {
  for (const id of ['current-password', 'new-password', 'new-password-repeat', 'delete-account-password']) {
    const input = document.getElementById(id);
    if (input) input.value = '';
  }
}

// A new password ends every session of the account; this page goes on with the new token
async function handleChangePassword() {
  const currentPassword = document.getElementById('current-password').value;
  const newPassword = document.getElementById('new-password').value;
  const repeated = document.getElementById('new-password-repeat').value;

  if (!currentPassword || !newPassword) {
    showMessage(i18n.t('account.fillPasswords'), 'error');
    return;
  }
  if (newPassword !== repeated) {
    showMessage(i18n.t('account.passwordsDiffer'), 'error');
    return;
  }

  // The server ends this page's connection too, along with the old session
  socket.endingSession = true;
  try {
    const response = await api.changePassword(currentPassword, newPassword);
    hooks.onNewToken(response.token);
    clearAccountForm();
    showMessage(i18n.t('account.passwordChanged'), 'success');
  } catch (error) {
    showMessage(tooManyAttemptsMessage(error) || error.message || i18n.t('account.failedToChangePassword'), 'error');
  } finally {
    socket.endingSession = false;
  }
}

async function handleDeleteAccount() {
  const password = document.getElementById('delete-account-password').value;
  if (!password) {
    showMessage(i18n.t('account.enterPassword'), 'error');
    return;
  }
  if (!(await confirmDialog(i18n.t('account.deleteConfirm'), { danger: true }))) return;

  socket.endingSession = true;
  try {
    await api.deleteAccount(password);
    hooks.onSignedOut({ showLogin: false });
    showMessage(i18n.t('account.deleted'), 'success');
  } catch (error) {
    showMessage(tooManyAttemptsMessage(error) || error.message || i18n.t('account.failedToDelete'), 'error');
  } finally {
    socket.endingSession = false;
  }
}

// Ends every session of the account, on every device: this page signs out too
async function handleSignOutEverywhere() {
  if (!(await confirmDialog(i18n.t('account.signOutEverywhereConfirm')))) return;

  socket.endingSession = true;
  try {
    await api.signOutEverywhere();
    hooks.onSignedOut({ showLogin: true });
    showMessage(i18n.t('account.signedOutEverywhere'), 'success');
  } catch (error) {
    showMessage(error.message || i18n.t('account.failedToSignOutEverywhere'), 'error');
  } finally {
    socket.endingSession = false;
  }
}

// onNewToken(token): the page goes on with this session's new token.
// onSignedOut({ showLogin }): the session ended; the page forgets it (see main.js).
export function setupAccountPanel({ onNewToken, onSignedOut }) {
  hooks = { onNewToken, onSignedOut };
  document.getElementById('change-password-btn').addEventListener('click', handleChangePassword);
  document.getElementById('delete-account-btn').addEventListener('click', handleDeleteAccount);
  document.getElementById('sign-out-everywhere-btn').addEventListener('click', handleSignOutEverywhere);
}
