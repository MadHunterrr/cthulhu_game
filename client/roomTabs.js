// The room's main tabs: scenes, character cards and handouts. One area shows at a time.
const TABS = {
  scenes: { tab: 'scenes-tab', area: '.scene-area' },
  characters: { tab: 'characters-tab', area: '#characters-area' },
  handouts: { tab: 'handouts-tab', area: '#handouts-area' }
};

export function showRoomTab(name) {
  for (const [key, { tab, area }] of Object.entries(TABS)) {
    const active = key === name;
    document.querySelector(area)?.classList.toggle('hidden', !active);
    const button = document.getElementById(tab);
    button?.classList.toggle('active', active);
    button?.setAttribute('aria-selected', String(active));
    button?.setAttribute('tabindex', active ? '0' : '-1');
  }
  document.dispatchEvent(new CustomEvent('roomTabShown', { detail: { name } }));
}

let bound = false;

// Arrow keys move between the tabs (the tab list's keyboard pattern)
export function bindRoomTabKeys() {
  if (bound) return;
  bound = true;
  const list = document.querySelector('.main-tabs');
  list?.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const tabs = [...list.querySelectorAll('[role="tab"]')].filter((tab) => tab.offsetParent !== null);
    const index = tabs.indexOf(document.activeElement);
    if (index < 0) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0
      : event.key === 'End' ? tabs.length - 1
        : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    tabs[next].focus();
    tabs[next].click();
  });
}
