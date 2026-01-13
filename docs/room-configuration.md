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
          "resource": "https://example.com/map.jpg"
        },
        {
          "id": "subscene_1234567891",
          "name": "Evidence Room",
          "resource": "https://example.com/evidence.jpg"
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
          "resource": "https://example.com/hall.jpg"
        }
      ]
    }
  ]
}
```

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
  }
}
```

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
  }
}
```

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
   - Click "Set Resource URL" to add/change image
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
   Click "Set Resource URL"
   Enter: "https://storage.example.com/crime-scene-map.jpg"
   
   Repeat for each subscene
   ```

4. **Save and Use**:
   ```
   Configuration auto-saves
   Switch to "View Mode"
   Navigate scenes during gameplay
   ```

## Migration

To add room configuration to existing database:

```bash
psql -U admin -d cthulhu_vtt -f server/db/migrations/002_add_room_config.sql
```

Or run the SQL manually:
```sql
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS config JSONB 
DEFAULT '{
  "background": "",
  "dices": [3, 6, 8, 10, 20, 100],
  "scenes": []
}'::jsonb;
```

## Best Practices

1. **Image Hosting**: Use reliable image hosting (Imgur, CloudStorage, etc.)
2. **Image Size**: Optimize images for web (< 2MB recommended)
3. **Scene Organization**: Use logical groupings (Location → Specific Areas)
4. **Resource URLs**: Use HTTPS URLs for security
5. **Testing**: Test scene navigation before game sessions

## Future Enhancements

Planned features:
- Background color/image customization
- Custom dice configurations per room
- Image upload directly in editor
- Scene templates
- Import/Export configurations
- Scene sharing between rooms
