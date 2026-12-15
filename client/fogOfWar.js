// Fog of war on a scene picture. The host covers the picture and reveals parts of it; players
// see only the revealed parts. The fog is stored on the subscene as
// fog: { enabled, revealed: [{ x, y, w, h }] }, in fractions of the picture's width and height.
// It hides the picture on screen only: the picture file itself is not cut.
import { i18n } from './i18n.js';
import { showMessage } from './dialogs.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
// The most revealed areas a subscene keeps (MAX_FOG_AREAS in server/services/visibility.service.js)
const MAX_FOG_AREAS = 500;
// Drags smaller than this (a fraction of the picture's side) are taken as clicks and ignored
const MIN_SIDE = 0.01;
let maskCount = 0;

export const fogOf = (subscene) => (subscene?.fog?.enabled === true ? subscene.fog : null);
export const fogKey = (subscene) => JSON.stringify(fogOf(subscene));

const clamp = (value) => Math.min(Math.max(value, 0), 1);

const overlaps = (a, b) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

const contains = (outer, inner) =>
  inner.x >= outer.x && inner.y >= outer.y &&
  inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;

// What is left of area after cutting hole out of it: up to four rectangles
const subtract = (area, hole) => {
  if (!overlaps(area, hole)) return [area];

  const pieces = [];
  const top = hole.y - area.y;
  const bottom = area.y + area.h - (hole.y + hole.h);
  const middleY = Math.max(area.y, hole.y);
  const middleH = Math.min(area.y + area.h, hole.y + hole.h) - middleY;
  const left = hole.x - area.x;
  const right = area.x + area.w - (hole.x + hole.w);

  if (top > 0) pieces.push({ x: area.x, y: area.y, w: area.w, h: top });
  if (bottom > 0) pieces.push({ x: area.x, y: hole.y + hole.h, w: area.w, h: bottom });
  if (left > 0) pieces.push({ x: area.x, y: middleY, w: left, h: middleH });
  if (right > 0) pieces.push({ x: hole.x + hole.w, y: middleY, w: right, h: middleH });
  return pieces;
};

const round = (value) => Math.round(value * 10000) / 10000;
const roundArea = (area) => ({ x: round(area.x), y: round(area.y), w: round(area.w), h: round(area.h) });
const isVisibleArea = (area) => area.w > 0.0001 && area.h > 0.0001;

export const revealArea = (revealed, area) => {
  if (revealed.some((known) => contains(known, area))) return revealed;
  return [...revealed.filter((known) => !contains(area, known)), area].map(roundArea);
};

export const hideArea = (revealed, area) =>
  revealed.flatMap((known) => subtract(known, area)).filter(isVisibleArea).map(roundArea);

export const fogOfWar = {
  // The subscene the host edits: the one in the scenes (the Current tab shows a copy of it)
  fogSubscene() {
    const shown = this.getShownSubscene();
    if (!shown || this.currentSceneId !== 'current') return shown;

    for (const scene of this.roomConfig?.scenes || []) {
      const found = scene.subScenes.find((subscene) => subscene.id === shown.id && subscene.isSelected);
      if (found) return found;
    }
    return shown;
  },

  // Draws the fog over the picture: solid for players, see-through for the host
  renderFog(transformContainer, subscene) {
    transformContainer.querySelector('.fog-layer')?.remove();
    const fog = fogOf(subscene);
    if (!fog) return;

    const maskId = `fog-mask-${++maskCount}`;
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', this.isHost ? 'fog-layer fog-host' : 'fog-layer');
    svg.setAttribute('viewBox', '0 0 1 1');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('aria-hidden', 'true');

    const mask = document.createElementNS(SVG_NS, 'mask');
    mask.setAttribute('id', maskId);
    mask.setAttribute('maskUnits', 'userSpaceOnUse');
    mask.setAttribute('x', '0');
    mask.setAttribute('y', '0');
    mask.setAttribute('width', '1');
    mask.setAttribute('height', '1');

    const rect = (attributes) => {
      const element = document.createElementNS(SVG_NS, 'rect');
      for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value));
      return element;
    };

    mask.appendChild(rect({ x: 0, y: 0, width: 1, height: 1, fill: 'white' }));
    for (const area of Array.isArray(fog.revealed) ? fog.revealed : []) {
      // A hair larger, so that two areas side by side leave no seam
      mask.appendChild(rect({
        x: area.x - 0.0005, y: area.y - 0.0005, width: area.w + 0.001, height: area.h + 0.001, fill: 'black'
      }));
    }

    const defs = document.createElementNS(SVG_NS, 'defs');
    defs.appendChild(mask);
    svg.appendChild(defs);
    svg.appendChild(rect({ x: 0, y: 0, width: 1, height: 1, class: 'fog-cover', mask: `url(#${maskId})` }));

    // Under the tokens, over the picture
    const img = transformContainer.querySelector('img');
    if (img?.nextSibling) {
      transformContainer.insertBefore(svg, img.nextSibling);
    } else {
      transformContainer.appendChild(svg);
    }
  },

  // The fog changed but the picture did not: redraw the fog only (the zoom is kept)
  refreshFog() {
    const container = document.querySelector('#scene-resource-display .resource-transform-container');
    const subscene = this.getShownSubscene();
    if (!container || !subscene) return;
    this.renderFog(container, subscene);
    this.updateFogTools();
  },

  // The host's fog tools, at the picture's top left corner
  renderFogTools(display, transformContainer) {
    display.querySelector('.fog-toolbar')?.remove();
    if (!this.isHost) return;

    const toolbar = document.createElement('div');
    toolbar.className = 'fog-toolbar';
    toolbar.setAttribute('role', 'toolbar');
    toolbar.setAttribute('aria-label', i18n.t('fog.toolbar'));

    const button = (action, label, title) => {
      const element = document.createElement('button');
      element.type = 'button';
      element.className = 'secondary-btn fog-btn';
      element.dataset.fogAction = action;
      element.textContent = label;
      element.title = title;
      toolbar.appendChild(element);
      return element;
    };

    button('toggle', i18n.t('fog.toggle'), i18n.t('fog.toggleTitle'));
    button('reveal', i18n.t('fog.reveal'), i18n.t('fog.revealTitle'));
    button('hide', i18n.t('fog.hide'), i18n.t('fog.hideTitle'));
    button('reveal-all', i18n.t('fog.revealAll'), i18n.t('fog.revealAllTitle'));
    button('cover-all', i18n.t('fog.coverAll'), i18n.t('fog.coverAllTitle'));

    toolbar.addEventListener('click', (event) => {
      const action = event.target.closest('[data-fog-action]')?.dataset.fogAction;
      if (action) this.onFogAction(action);
    });
    // Clicks on the tools are not drags of the picture
    toolbar.addEventListener('mousedown', (event) => event.stopPropagation());
    toolbar.addEventListener('wheel', (event) => event.stopPropagation());

    display.appendChild(toolbar);
    this.bindFogDrawing(transformContainer);
    this.updateFogTools();
  },

  updateFogTools() {
    const toolbar = document.querySelector('#scene-resource-display .fog-toolbar');
    if (!toolbar) return;

    const enabled = Boolean(fogOf(this.fogSubscene()));
    if (!enabled) this.fogTool = null;

    for (const element of toolbar.querySelectorAll('[data-fog-action]')) {
      const action = element.dataset.fogAction;
      if (action === 'toggle') {
        element.setAttribute('aria-pressed', String(enabled));
        element.textContent = enabled ? i18n.t('fog.turnOff') : i18n.t('fog.toggle');
      } else {
        element.hidden = !enabled;
        if (action === 'reveal' || action === 'hide') {
          element.setAttribute('aria-pressed', String(this.fogTool === action));
        }
      }
    }

    document.querySelector('#scene-resource-display .resource-transform-container')
      ?.classList.toggle('fog-drawing', Boolean(this.fogTool));
  },

  onFogAction(action) {
    const subscene = this.fogSubscene();
    if (!subscene) return;
    const fog = fogOf(subscene);

    if (action === 'toggle') {
      this.fogTool = null;
      this.saveFog(fog ? { enabled: false, revealed: fog.revealed } : {
        enabled: true,
        revealed: Array.isArray(subscene.fog?.revealed) ? subscene.fog.revealed : []
      });
      return;
    }
    if (!fog) return;

    if (action === 'reveal' || action === 'hide') {
      this.fogTool = this.fogTool === action ? null : action;
      this.updateFogTools();
    } else if (action === 'reveal-all') {
      this.saveFog({ enabled: true, revealed: [{ x: 0, y: 0, w: 1, h: 1 }] });
    } else if (action === 'cover-all') {
      this.saveFog({ enabled: true, revealed: [] });
    }
  },

  // Keeps the new fog on the subscene (and on the Current tab's copy), redraws it and saves the config
  saveFog(fog) {
    const subscene = this.fogSubscene();
    if (!subscene) return;
    if (fog.revealed.length > MAX_FOG_AREAS) {
      showMessage(i18n.t('fog.tooManyAreas'), 'error');
      return;
    }

    subscene.fog = fog;
    const shown = this.getShownSubscene();
    if (shown && shown !== subscene) shown.fog = JSON.parse(JSON.stringify(fog));

    this.refreshFog();
    this.saveConfig();
  },

  // While the reveal or hide tool is on, a drag on the picture marks an area
  bindFogDrawing(transformContainer) {
    transformContainer.addEventListener('mousedown', (event) => {
      if (!this.fogTool || event.button !== 0) return;
      const img = transformContainer.querySelector('img');
      if (!img) return;
      event.preventDefault();
      event.stopPropagation();

      const tool = this.fogTool;
      const box = img.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) return;
      const pointAt = (e) => ({
        x: clamp((e.clientX - box.left) / box.width),
        y: clamp((e.clientY - box.top) / box.height)
      });
      const start = pointAt(event);
      let area = { x: start.x, y: start.y, w: 0, h: 0 };

      const selection = document.createElement('div');
      selection.className = `fog-selection fog-selection-${tool}`;
      transformContainer.appendChild(selection);

      const draw = () => {
        selection.style.left = `${area.x * 100}%`;
        selection.style.top = `${area.y * 100}%`;
        selection.style.width = `${area.w * 100}%`;
        selection.style.height = `${area.h * 100}%`;
      };

      const onMove = (e) => {
        const point = pointAt(e);
        area = {
          x: Math.min(start.x, point.x),
          y: Math.min(start.y, point.y),
          w: Math.abs(point.x - start.x),
          h: Math.abs(point.y - start.y)
        };
        draw();
      };

      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        selection.remove();
        if (area.w < MIN_SIDE || area.h < MIN_SIDE) return;

        const fog = fogOf(this.fogSubscene());
        if (!fog) return;
        const revealed = Array.isArray(fog.revealed) ? fog.revealed : [];
        this.saveFog({
          enabled: true,
          revealed: tool === 'reveal' ? revealArea(revealed, area) : hideArea(revealed, area)
        });
      };

      draw();
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  }
};
