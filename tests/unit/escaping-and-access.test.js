// Escaping, image addresses, what players may see and change.
// Run: node tests/unit/escaping-and-access.test.js
import { pathToFileURL } from 'url';
import {
  ROOT, check, finish
} from '../helpers/harness.js';

const root = ROOT;
const { escapeHtml, safeImageUrl, cssImageUrl } = await import(pathToFileURL(`${root}/client/utils.js`));
const vis = await import(pathToFileURL(`${root}/server/services/visibility.service.js`));


// #1 escaping
const payload = '<img src=x onerror=alert(1)>';
check('#1 tags escaped', escapeHtml(payload) === '&lt;img src=x onerror=alert(1)&gt;');
check('#1 attribute break-out escaped', escapeHtml('" autofocus onfocus="alert(1)') === '&quot; autofocus onfocus=&quot;alert(1)');
check('#1 textarea break-out escaped', !escapeHtml('</textarea><script>alert(1)</script>').includes('<'));
check('#1 numbers and null handled', escapeHtml(42) === '42' && escapeHtml(null) === '' && escapeHtml(undefined) === '');

const png = 'data:image/png;base64,iVBORw0KGgo=';
check('#1 data image URL kept', safeImageUrl(png) === png);
check('#1 svg data URL kept', safeImageUrl('data:image/svg+xml;base64,PHN2Zz4=') !== '');
check('#1 javascript: URL dropped', safeImageUrl('javascript:alert(1)') === '');
check('#1 external URL dropped', safeImageUrl('https://evil.example/track.png') === '');
check('#1 CSS break-out dropped', safeImageUrl('data:image/png;base64,AAA") ; } body { background: red') === '');
check('#1 non-string dropped', safeImageUrl({}) === '' && cssImageUrl(null) === '');
check('#1 CSS url quoted', cssImageUrl(png) === `url("${png}")`);

// #6 visibility edge cases
const scenes = [
  { id: 'a', isAvailable: true, subScenes: [{ id: 'a1', isAvailable: true }, { id: 'a2', isAvailable: false }] },
  { id: 'b', isAvailable: false, subScenes: [{ id: 'b1', isAvailable: true }, { id: 'b2', isAvailable: true, isSelected: true }] },
  { id: 'c', subScenes: [{ id: 'c1', isAvailable: true }] },
  { id: 'd', isAvailable: true, subScenes: [{ id: 'd1' }] }
];
const ids = JSON.stringify(vis.filterScenesForPlayer(scenes).map(s => [s.id, s.subScenes.map(x => x.id)]));
check('#6 hidden scene keeps only its current subscene; unset flags count as hidden',
  ids === '[["a",["a1"]],["b",["b2"]],["d",[]]]', ids);
check('#6 bad input -> empty list', vis.filterScenesForPlayer(null).length === 0 && vis.filterScenesForPlayer([null, 5]).length === 0);
const cfg = vis.filterConfigForPlayer({ scenes, currentSceneId: 'c', currentSubsceneId: 'c1' });
check('#6 host editor position replaced with the current subscene', cfg.currentSceneId === 'b' && cfg.currentSubsceneId === 'b2');
const noSel = vis.filterConfigForPlayer({ scenes: [scenes[0]], currentSceneId: 'x', currentSubsceneId: 'y' });
check('#6 no current subscene -> editor position removed', !('currentSceneId' in noSel));

const merged = vis.mergePlayerCharacterUpdate(
  { investigatorInfo: { name: 'Bob' }, notes: {} },
  { investigatorInfo: { name: 'Hacker', status: 'god' }, notes: { keeperNotes: 'x' } }
);
check('#2 player cannot set status or keeper notes the host never set',
  merged.investigatorInfo.name === 'Bob' && !('status' in merged.investigatorInfo) && !('keeperNotes' in merged.notes));

await finish();
