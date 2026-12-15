// Room and world archives: one file with the rooms' scenes, characters and handouts, pictures
// included (see server/services/archive.service.js). The host keeps it as a copy, or imports it
// on another server.
import { api } from './api.js';
import { i18n } from './i18n.js';
import { showMessage } from './dialogs.js';
import { downloadJson, pickFile, safeFileName } from './files.js';

// MAX_ARCHIVE_SIZE in server/services/archive.service.js
const MAX_ARCHIVE_BYTES = 100 * 1024 * 1024;
const ARCHIVE_FORMAT = 'cthulhu-vtt-archive';

const exportFailed = (error) => showMessage(error?.message || i18n.t('archives.exportFailed'), 'error');

export async function exportWorldArchive(world) {
  showMessage(i18n.t('archives.exporting'), 'info');
  try {
    const archive = await api.exportWorld(world.id);
    downloadJson(archive, safeFileName(world.name, 'world', '.world.json'), { pretty: false });
  } catch (error) {
    exportFailed(error);
  }
}

export async function exportRoomArchive(room) {
  showMessage(i18n.t('archives.exporting'), 'info');
  try {
    const archive = await api.exportRoom(room.id);
    downloadJson(archive, safeFileName(room.name, 'room', '.room.json'), { pretty: false });
  } catch (error) {
    exportFailed(error);
  }
}

// Asks for an archive file and imports it: its rooms into the world worldId, or else as the
// archive is (a world archive as a new world, a room archive as a room of no world). Resolves to
// the server's answer ({ world, rooms }), or null.
export async function importArchiveFile(worldId = null) {
  const file = await pickFile({ maxBytes: MAX_ARCHIVE_BYTES });
  if (!file) return null;

  const text = await file.text().catch(() => '');
  // The format comes first in the file: a large file of another kind is not sent
  if (!text.slice(0, 2000).includes(`"${ARCHIVE_FORMAT}"`)) {
    showMessage(i18n.t('archives.notAnArchive'), 'error');
    return null;
  }

  showMessage(i18n.t('archives.importing'), 'info');
  try {
    const result = await api.importArchive(text, worldId);
    showMessage(result.world
      ? i18n.t('archives.importedWorld', { name: result.world.name, count: result.rooms.length })
      : i18n.t('archives.importedRooms', { count: result.rooms.length }), 'success');
    return result;
  } catch (error) {
    showMessage(error?.message || i18n.t('archives.importFailed'), 'error');
    return null;
  }
}
