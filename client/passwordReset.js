// Forgotten passwords on the login page: the "Forgot your password?" form (shown when the
// server can send mail) and the new password form a reset link opens (#reset=<token>, made by
// the server's operator with npm run user:reset-link, or mailed by the server).
import { api } from './api.js';
import { i18n } from './i18n.js';
import { showMessage } from './dialogs.js';
import { tooManyAttemptsMessage } from './utils.js';

const RESET_HASH = /^#reset=([A-Za-z0-9_-]+)$/;
const AUTH_FORMS = ['login-form', 'register-form', 'forgot-form', 'reset-form'];

let resetToken = null;

const showForm = (id) => {
  for (const formId of AUTH_FORMS) {
    document.getElementById(formId)?.classList.toggle('hidden', formId !== id);
  }
  const form = document.getElementById(id);
  form?.querySelector('input')?.focus();
};

async function sendResetLetter() {
  const input = document.getElementById('forgot-login');
  const login = input.value.trim();
  if (!login) {
    showMessage(i18n.t('auth.forgot.loginRequired'), 'error');
    input.focus();
    return;
  }

  const button = document.getElementById('forgot-btn');
  button.disabled = true;
  try {
    await api.requestPasswordReset(login);
    showMessage(i18n.t('auth.forgot.sent'), 'success');
    showForm('login-form');
  } catch (error) {
    showMessage(tooManyAttemptsMessage(error) || error.message || i18n.t('messages.requestFailed'), 'error');
  } finally {
    button.disabled = false;
  }
}

async function saveNewPassword() {
  const password = document.getElementById('reset-password').value;
  const repeat = document.getElementById('reset-password-repeat').value;
  if (!password) {
    showMessage(i18n.t('auth.reset.passwordRequired'), 'error');
    return;
  }
  if (password !== repeat) {
    showMessage(i18n.t('account.passwordsDiffer'), 'error');
    return;
  }

  const button = document.getElementById('reset-btn');
  button.disabled = true;
  try {
    const response = await api.resetPassword(resetToken, password);
    resetToken = null;
    document.getElementById('reset-password').value = '';
    document.getElementById('reset-password-repeat').value = '';
    if (response?.username) document.getElementById('login-username').value = response.username;
    showForm('login-form');
    document.getElementById('login-password').focus();
    showMessage(i18n.t('auth.reset.done'), 'success');
  } catch (error) {
    const message = error.code === 'RESET_LINK_INVALID'
      ? i18n.t('auth.reset.linkInvalid')
      : (tooManyAttemptsMessage(error) || error.message || i18n.t('messages.requestFailed'));
    showMessage(message, 'error');
  } finally {
    button.disabled = false;
  }
}

// Opens the new password form if the page was opened with a reset link. The token leaves the
// address bar at once, so it is not kept in the history or sent on as a referrer.
function readResetLink(showAuthSection) {
  const match = RESET_HASH.exec(window.location.hash);
  if (!match) return false;

  resetToken = match[1];
  history.replaceState(null, '', window.location.pathname + window.location.search);
  showAuthSection();
  showForm('reset-form');
  return true;
}

// showAuthSection: shows the login page; isSignedIn: whether the page has a session (see main.js).
// Returns whether the page was opened with a reset link.
export function setupPasswordReset({ showAuthSection, isSignedIn }) {
  document.getElementById('show-forgot').addEventListener('click', (event) => {
    event.preventDefault();
    const login = document.getElementById('login-username').value.trim();
    if (login) document.getElementById('forgot-login').value = login;
    showForm('forgot-form');
  });

  for (const link of document.querySelectorAll('.back-to-login')) {
    link.addEventListener('click', (event) => {
      event.preventDefault();
      resetToken = null;
      showForm('login-form');
    });
  }

  document.getElementById('forgot-btn').addEventListener('click', sendResetLetter);
  document.getElementById('forgot-login').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') sendResetLetter();
  });
  document.getElementById('reset-btn').addEventListener('click', saveNewPassword);
  document.getElementById('reset-password-repeat').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') saveNewPassword();
  });

  // A reset link opened in a tab that is already open
  window.addEventListener('hashchange', () => {
    if (!isSignedIn()) readResetLink(showAuthSection);
  });

  // The "Forgot your password?" link only where the server can mail one
  api.getAuthOptions()
    .then((options) => {
      document.getElementById('forgot-password-line').classList.toggle('hidden', options?.resetByEmail !== true);
    })
    .catch(() => {});

  return readResetLink(showAuthSection);
}
