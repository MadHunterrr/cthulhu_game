// Files the page saves and reads: character files, room and world archives
import { i18n } from './i18n.js';
import { showMessage } from './dialogs.js';

// A file name from a name: letters, digits and dashes, then the ending (".json")
export const safeFileName = (name, fallback, ending = '.json') =>
  `${String(name || '').trim().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '') || fallback}${ending}`;

// Offers data to the browser as a file to save. pretty: indented (for files people may read)
export function downloadJson(data, fileName, { pretty = true } = {}) {
  const blob = new Blob([JSON.stringify(data, null, pretty ? 2 : 0)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Asks for a file. Resolves to it, or null (nothing chosen, or too large: the user is told).
export function pickFile({ accept = 'application/json,.json', maxBytes }) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => {
      const file = input.files[0];
      if (!file) return resolve(null);
      if (file.size > maxBytes) {
        showMessage(i18n.t('messages.fileTooLarge', { size: Math.round(maxBytes / 1024 / 1024) }), 'error');
        return resolve(null);
      }
      resolve(file);
    };
    input.click();
  });
}

// Asks for a file and reads it as JSON. Resolves to the data, or null (nothing chosen, or not
// readable: the user is told).
export async function pickJsonFile(maxBytes) {
  const file = await pickFile({ maxBytes });
  if (!file) return null;
  try {
    return JSON.parse(await file.text());
  } catch {
    showMessage(i18n.t('messages.unreadableFile'), 'error');
    return null;
  }
}
