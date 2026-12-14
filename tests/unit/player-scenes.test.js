// playerScenesUpdate: what a save of the room sends to players.
// Run: node tests/unit/player-scenes.test.js
import { pathToFileURL } from 'url';
import {
  ROOT, check, finish
} from '../helpers/harness.js';

const root = ROOT;
const { playerScenesUpdate } = await import(pathToFileURL(`${root}/server/services/visibility.service.js`).href);


const IMG = '/uploads/rooms/1/0123456789abcdef0123456789abcdef.png';
const IMG2 = '/uploads/rooms/1/fedcba9876543210fedcba9876543210.png';
const HIDDEN = '/uploads/rooms/1/00000000000000000000000000000000.png';
const base = () => ({
  currentSceneId: 's1', currentSubsceneId: 'a',
  dices: [20, 6],
  backgroundImage: IMG,
  scenes: [
    { id: 's1', name: 'Open', isAvailable: true, subScenes: [
      { id: 'a', name: 'A', isAvailable: true, isSelected: true, isMap: true, resource: IMG, playerPositions: [{ username: 'x', x: 1, y: 2 }] },
      { id: 'b', name: 'B', isAvailable: false, isSelected: false, isMap: false, resource: HIDDEN }
    ] },
    { id: 's2', name: 'Hidden', isAvailable: false, subScenes: [
      { id: 'c', name: 'C', isAvailable: true, isSelected: false, isMap: false, resource: '' }
    ] }
  ]
});
const edit = (fn) => { const c = base(); fn(c); return c; };

check('U1 same config: nothing to send', playerScenesUpdate(base(), base()) === null);
check('U2 token moves alone: nothing', playerScenesUpdate(base(), edit(c => { c.scenes[0].subScenes[0].playerPositions = [{ username: 'x', x: 9, y: 9 }]; })) === null);
check('U3 host editor position alone: nothing', playerScenesUpdate(base(), edit(c => { c.currentSceneId = 's2'; c.currentSubsceneId = 'c'; })) === null);
check('U4 background alone: nothing (it has its own event)', playerScenesUpdate(base(), edit(c => { c.backgroundImage = IMG2; })) === null);
check('U5 hidden scene renamed: nothing', playerScenesUpdate(base(), edit(c => { c.scenes[1].name = 'Still hidden'; })) === null);
check('U6 hidden subscene gets an image: nothing', playerScenesUpdate(base(), edit(c => { c.scenes[0].subScenes[1].resource = IMG2; })) === null);

let u = playerScenesUpdate(base(), edit(c => { c.scenes[0].name = 'Renamed'; }));
check('U7 visible rename: sent', u && u.scenes[0].name === 'Renamed' && !('resourcesChanged' in u));
check('U8 payload has no hidden image address', u && !JSON.stringify(u).includes(HIDDEN));
check('U9 payload lists only visible subscenes', u && u.scenes.length === 1 && u.scenes[0].subScenes.map(s => s.id).join() === 'a');
check('U10 payload carries positions and the image address', u && u.scenes[0].subScenes[0].resource === IMG && u.scenes[0].subScenes[0].playerPositions[0].x === 1);

u = playerScenesUpdate(base(), edit(c => { c.scenes[0].subScenes[0].resource = IMG2; }));
check('U11 visible image changed: sent with the new address', u && u.scenes[0].subScenes[0].resource === IMG2);
u = playerScenesUpdate(base(), edit(c => { c.scenes[0].subScenes[0].resource = ''; }));
check('U12 visible image removed: sent with no address', u && u.scenes[0].subScenes[0].resource === '');
u = playerScenesUpdate(base(), edit(c => { c.scenes[0].subScenes[1].isAvailable = true; }));
check('U13 subscene with an image revealed: sent with its address', u && u.scenes[0].subScenes.length === 2 && u.scenes[0].subScenes[1].resource === HIDDEN);
u = playerScenesUpdate(base(), edit(c => { c.scenes[1].isAvailable = true; }));
check('U14 scene without images revealed: sent', u && u.scenes.length === 2 && u.scenes[1].subScenes[0].resource === '');
u = playerScenesUpdate(base(), edit(c => { c.dices = [20, 6, 4]; }));
check('U15 dice changed: sent', u && u.dices.join() === '20,6,4');
u = playerScenesUpdate(base(), edit(c => { c.scenes[0].subScenes[0].isMap = false; }));
check('U16 map flag changed: sent', u && u.scenes[0].subScenes[0].isMap === false);
u = playerScenesUpdate(base(), edit(c => { c.scenes[0].subScenes[0].isSelected = false; c.scenes[0].subScenes[1].isSelected = true; }));
check('U17 hidden subscene made current: sent with it and its image', u && u.scenes[0].subScenes.some(s => s.id === 'b' && s.isSelected && s.resource === HIDDEN));
u = playerScenesUpdate(base(), edit(c => { c.scenes.shift(); }));
check('U18 visible scene deleted: sent without it', u && u.scenes.length === 0);
check('U19 empty / odd configs do not throw', playerScenesUpdate(null, {}) === null && playerScenesUpdate({}, { scenes: 'x', dices: 'y' }) === null);
u = playerScenesUpdate({}, base());
check('U20 first save with content: sent', u && u.scenes.length === 1 && u.scenes[0].subScenes[0].resource === IMG);

await finish();
