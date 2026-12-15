# Room Configuration & Scene Editor

## Overview

The Cthulhu VTT now includes a powerful room configuration system that allows game hosts to create rich, multi-layered scenes with custom resources (maps, evidence, images).

## Features

### Room Configuration
Each room has a JSON configuration stored in the database with:
- **Background**: Custom background color/image for the room
- **Dices**: Available dice types for players (d3, d6, d8, d10, d20, d100)
- **Scenes**: Top-level locations (e.g., "City", "Mansion", "Forest")
- **SubScenes**: Specific areas within scenes (e.g., "Police Station", "Evidence Room")
- **Resources**: Image URLs displayed for each subscene (maps, evidence photos, etc.)
- **Fog of war**: Parts of a subscene's picture the players see (see Fog of War below)

### Editor Mode (Host Only)
Game hosts have access to a powerful editor interface:

#### Scene Management (Top Tabs)
- **Add Scene**: Create new top-level locations
- **Delete Scene**: Remove scenes (must keep at least one)
- **Switch Scene**: Click tabs to switch between scenes

#### SubScene Management (Left Tabs)
- **Add SubScene**: Create new areas within the current scene
- **Delete SubScene**: Remove subscenes (must keep at least one)
- **Switch SubScene**: Click tabs to switch between subscenes
- **Set Resource**: Assign image URL to display for each subscene

## Database Schema

```sql
-- rooms table includes config column
CREATE TABLE rooms (
  id SERIAL PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  host_id INTEGER NOT NULL,
  unique_key VARCHAR(12) UNIQUE NOT NULL,
  -- The name the host took in the room (NULL: their account's name)
  host_display_name VARCHAR(30),
  -- When the key last changed: guests' tokens from before then no longer count
  key_changed_at TIMESTAMPTZ,
  config JSONB DEFAULT '{
    "background": "",
    "dices": [3, 6, 8, 10, 20, 100],
    "scenes": []
  }'::jsonb,
  ...
);
```

## Configuration Structure

```json
{
  "background": "",
  "dices": [3, 6, 8, 10, 20, 100],
  "scenes": [
    {
      "id": "scene_1234567890",
      "name": "City",
      "subScenes": [
        {
          "id": "subscene_1234567890",
          "name": "Police Station",
          "resource": "/uploads/rooms/12/3f9a0c1e5b7d4a2c8e6f1b3d5a7c9e0f.jpg"
        },
        {
          "id": "subscene_1234567891",
          "name": "Evidence Room",
          "resource": "/uploads/rooms/12/a1b2c3d4e5f60718293a4b5c6d7e8f90.png"
        }
      ]
    },
    {
      "id": "scene_1234567891",
      "name": "Mansion",
      "subScenes": [
        {
          "id": "subscene_1234567892",
          "name": "Main Hall",
          "resource": ""
        }
      ]
    }
  ]
}
```

### A New Room's First Scene

A room is created with one scene (id `default`) holding one subscene (id `default`), which
players can see and which is current. Players who join before the host has changed anything
see it, and the host renames it or adds more. Rooms created by older versions with no scenes
get the same scene when the server starts.

The page creating the room names them in its language: `POST /api/rooms` takes an optional
`firstSceneNames: { "scene": "...", "subScene": "..." }` (each 1–100 characters). Without it,
and for the older rooms, they are "Default Scene" and "Main".

### Fog of War

A subscene may carry fog over its picture:

```json
"fog": { "enabled": true, "revealed": [{ "x": 0.1, "y": 0.2, "w": 0.3, "h": 0.25 }] }
```

With `enabled`, players see only the `revealed` rectangles of the picture; the host sees the
rest dimmed. `x`, `y`, `w` and `h` are fractions of the picture's width and height (0 to 1),
so the fog fits the picture at any size. The host edits it with the tools above the picture:
fog on and off, reveal or cover by dragging a rectangle, reveal all, cover all. The server keeps
at most 500 rectangles per subscene and sends players only well-formed ones
(`sanitizeFog` in `server/services/visibility.service.js`).

The fog hides the picture on screen only. The picture file is not cut, so a player who opens the
page's code can still find it: a secret map belongs in a scene players cannot see yet.

## Beyond the Config

These belong to the room but are not part of its config:

- **Handouts** (table `handouts`): a title, a text and a picture (`/uploads/rooms/<id>/handouts/`),
  shown to everyone (`everyone`), to the players of some characters (`recipients`, players'
  characters of the room only) or to nobody yet. Players get only those shown to them.
- **Chat** (table `chat_messages`): the latest 200 messages of a room are kept, and a page entering
  gets the latest 50 it may read. A whisper (`to_user_id` or `to_character_id`) is read by its
  sender and the one it is for only, not by the host.
- **The fight** (`rooms.combat`): `{ round, turn, order: [{ id, characterId, name, dex, readied }] }`,
  sorted by DEX (a readied firearm counts 50 more), or `null` when there is no fight.

### Handout Endpoints

All at `/api/rooms/:roomId/handouts`, with a player's, guest's or host's token:

| Request | Who | Does |
| --- | --- | --- |
| `GET /` | anyone in the room | `{ handouts }`: all for the host (with `everyone` and `recipients`), those shown to them for others |
| `POST /images` | host | a picture (the file as the body, at most 10 MB): `201 { url }` |
| `POST /` | host | `{ title, body, image, everyone, recipients }`: `201 { handout }` |
| `PUT /:handoutId` | host | the same fields: `{ handout }` |
| `DELETE /:handoutId` | host | removes it |

Pages in the room hear of each change: a player gets `handout:shown` (`isNew` when it was not
shown to them before) or `handout:hidden`, the host's pages `handouts:changed`.

### Archives

`GET /api/rooms/:roomId/export` (a room) and `GET /api/worlds/:worldId/export` (a world with its
rooms), the host's, answer with one file:

```json
{
  "format": "cthulhu-vtt-archive",
  "version": 1,
  "exportedAt": "2026-12-15T20:00:00.000Z",
  "world": { "name": "Arkham" },
  "rooms": [{
    "name": "Library",
    "config": { "scenes": [ ... pictures as data: URLs, tokens left out ... ] },
    "characters": [{ "ref": 12, "type": "player", "data": { ... portrait as a data: URL ... } }],
    "handouts": [{ "title": "A letter", "body": "...", "image": "data:image/png;base64,...", "everyone": false, "recipients": [12] }]
  }]
}
```

`world` is `null` for a room. `POST /api/worlds/import` takes such a file as its body (at most
100 MB, read only after the token is checked) and answers `201 { world, rooms }`. With
`?worldId=` the rooms go into one of the host's worlds; without it a world archive becomes a new
world, and a room archive a room of no world. Every character comes in as the host's NPC, and a
handout's `recipients` point at the new characters. An import that fails half way leaves nothing
behind.

## API Endpoints

### Get Room Config
```
GET /api/rooms/:roomId/config
Authorization: Bearer <token>
```

**Response:**
```json
{
  "config": {
    "background": "",
    "dices": [3, 6, 8, 10, 20, 100],
    "scenes": [...]
  },
  "revision": 4
}
```

`revision` counts the host's saves of this config (`rooms.config_revision`, see Update Room
Config below). The room in `room:state` carries it too, as `config_revision`.

### Upload a Room Image (Host Only)
```
POST /api/rooms/:roomId/images
Authorization: Bearer <token>
Content-Type: image/png

<the image file itself>
```

**Response (201):**
```json
{ "url": "/uploads/rooms/12/3f9a0c1e5b7d4a2c8e6f1b3d5a7c9e0f.png" }
```

Put the address into a subscene's `resource` or into `backgroundImage`, then save the config.
Images are files on the server (`UPLOADS_DIR`), not database data. PNG, JPEG, GIF, WebP, AVIF
and BMP up to 10 MB are accepted; the server checks the file's content, not its name
(413: too large, 415: not one of these types). Image fields in a saved config may hold only
addresses of this room's images (anything else is cleared); images sent inline as data URLs,
as older versions did, are moved to files. Files the config no longer uses are deleted after
an hour, and all of a room's images when the room (or its world) is deleted.

Character portraits work the same way, with their own address:
```
POST /api/rooms/:roomId/characters/:characterId/portrait   (the host, or the character's player)
→ 201 { "url": "/uploads/rooms/12/portraits/5e0c...a9.png" }
```
The address goes into `investigatorInfo.portrait` and is stored when the sheet is saved; a saved
portrait may only be one of this room's portrait addresses. An uploaded portrait nobody uses is
deleted after 7 days (a sheet may stay open, unsaved, for a long time).

### Update Room Config (Host Only)
```
PUT /api/rooms/:roomId/config
Authorization: Bearer <token>
Content-Type: application/json

{
  "config": {
    "background": "",
    "dices": [3, 6, 8, 10, 20, 100],
    "scenes": [...]
  },
  "revision": 4
}
```

**Response:** `{ "message": "Config updated successfully", "updatedAt": "…", "revision": 5 }`

`revision` is the revision the page's copy came from. The host may have the room open on two
pages (a laptop and a tablet): a save from a copy older than the stored config would undo the
other page's changes, so the server refuses it with **409**
`{ "error": "The room was changed on another page", "code": "CONFIG_CONFLICT", "revision": 5 }`,
and saves nothing. The page then loads the config again and says so; the host makes the change
again. A save that goes through adds one to the revision, and the host's pages (not the
players') hear `room:configChanged` `{ roomId, revision }`: one that has an older revision loads
the config again at once, so it rarely gets to save an old copy. A save without `revision`, from
pages older than this check, is not checked; one with anything but a whole number from 0 gets 400.
Dice in `dices` go from d2 to d1000.

The host's page sends its own copy of the whole config, which may be older than the stored one
in two places, and the server keeps those from the stored config:
- `allowClientDiceRolls`, whether players may roll: only the host's button changes it
  (the `dice:togglePermission` socket event).
- Where tokens stand, the `x` and `y` of each subscene's `playerPositions`: tokens move by the
  `player:positionUpdate` socket event, which the server saves (players move only their own token,
  the host any). The page still decides which tokens a subscene has: a token it adds is saved
  where the page put it, a token it leaves out is removed.

## Frontend Usage

### Initializing the Editor

```javascript
import { roomEditor } from './roomEditor.js';

// When user joins room
const isHost = currentUser.id === room.host_id;
roomEditor.init(room, isHost);

// When user leaves room
roomEditor.cleanup();
```

### Editor Module Methods

```javascript
// Toggle between editor and view mode
roomEditor.toggleEditorMode();

// Scene management
roomEditor.addScene();
roomEditor.deleteScene(sceneId);
roomEditor.selectScene(sceneId);

// SubScene management
roomEditor.addSubscene();
roomEditor.deleteSubscene(subsceneId);
roomEditor.selectSubscene(subsceneId);

// Resource management
roomEditor.setResource();

// Save configuration
await roomEditor.saveConfig();
```

## User Interface

### For Hosts (Editor Mode Enabled)
1. Click "Editor Mode" button in room header
2. **Top Tabs**: Manage scenes
   - Click scene tabs to switch
   - Click "+" to add new scene
   - Click "×" on tab to delete scene
3. **Left Tabs**: Manage subscenes within current scene
   - Click subscene tabs to switch
   - Click "+" to add new subscene
   - Click "×" on tab to delete subscene
4. **Resource Display**: Shows current subscene image
   - Click "Upload Image" to add an image, "Change Image" / "Remove Image" to replace or remove it
5. Click "View Mode" to return to normal view

### For Players
- See scene and subscene tabs (read-only)
- View resources displayed by host
- Cannot modify configuration

## Workflow Example

### Setting Up a Mystery Scene

1. **Create Scene**: "Crime Scene"
   ```
   Host clicks "+" on scene tabs
   Enters "Crime Scene"
   ```

2. **Add SubScenes**:
   - "Overview" → Map of entire area
   - "Body Location" → Close-up of victim
   - "Evidence Table" → Collected evidence photo

3. **Assign Resources**:
   ```
   Select "Overview" subscene
   Click "Upload Image"
   Choose the map file (it is uploaded to the server)
   
   Repeat for each subscene
   ```

4. **Save and Use**:
   ```
   Configuration auto-saves
   Switch to "View Mode"
   Navigate scenes during gameplay
   ```

## Migration

The `config` column comes from `server/db/migrations/002_add_room_config.sql`,
`config_revision` from `009_config_revision_and_rolls.sql`, and `combat`, `handouts` and
`chat_messages` from `010_play_tools.sql`. A database made by an older version
gets them, like every other change to the tables, from `npm run db:setup` (see the README).

## Best Practices

1. **Image Storage**: Images are uploaded to the server; back up `UPLOADS_DIR` with the database
2. **Image Size**: Optimize images for web (< 2MB recommended)
3. **Scene Organization**: Use logical groupings (Location → Specific Areas)
4. **Testing**: Test scene navigation before game sessions

## Future Enhancements

Planned features:
- Background color/image customization
- Scene templates
- Scene sharing between rooms
