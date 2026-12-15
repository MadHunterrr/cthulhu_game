// Zooming and dragging the scene's picture (with its tokens and fog).
// Mixed into RoomEditor: `this` is the room editor.

export const sceneZoom = {
  setupZoomAndDrag(display, transformContainer) {
    // Reset zoom and pan when new resource is loaded
    this.zoomLevel = 1;
    this.panX = 0;
    this.panY = 0;

    this.isDragging = false;

    const img = transformContainer.querySelector('img');
    if (!img) return;

    // Prevent native image drag
    img.addEventListener('dragstart', (e) => {
      e.preventDefault();
    });

    // Zoom and drag act on the latest rendered image
    this.zoomTarget = transformContainer;

    // The display element outlives its contents: bind its listeners only once
    if (this.zoomBoundDisplay !== display) {
      this.zoomBoundDisplay = display;
      this.bindZoomAndDrag(display);
    }

    // Set initial cursor
    display.style.cursor = 'grab';

    // Apply initial transform
    this.applyTransform(transformContainer);
  },

  // Listeners act on this.zoomTarget, and only while it is on screen
  // (a placeholder or an empty scene replaces it)
  bindZoomAndDrag(display) {
    const activeTarget = () => (this.zoomTarget?.isConnected ? this.zoomTarget : null);

    // Wheel event for zoom
    display.addEventListener('wheel', (e) => {
      const transformContainer = activeTarget();
      if (!transformContainer) return;
      e.preventDefault();

      const zoomSpeed = 0.1;
      const oldZoom = this.zoomLevel;
      
      if (e.deltaY > 0) {
        this.zoomLevel = Math.max(0.5, this.zoomLevel - zoomSpeed);
      } else {
        this.zoomLevel = Math.min(5, this.zoomLevel + zoomSpeed);
      }
      
      // Zoom towards cursor position
      const rect = display.getBoundingClientRect();
      const cursorX = e.clientX - rect.left;
      const cursorY = e.clientY - rect.top;
      
      // Adjust pan to zoom towards cursor
      const zoomDiff = this.zoomLevel - oldZoom;
      this.panX -= (cursorX - display.offsetWidth / 2) * (zoomDiff / oldZoom);
      this.panY -= (cursorY - display.offsetHeight / 2) * (zoomDiff / oldZoom);
      
      this.applyTransform(transformContainer);
    });

    // Mouse events for dragging
    display.addEventListener('mousedown', (e) => {
      if (!activeTarget()) return;
      if (e.button !== 0) return; // Only left mouse button
      if (this.fogTool) return; // The host is marking fog (see fogOfWar.js)
      if (e.target.classList.contains('player-icon') || e.target.closest('.player-icon')) return; // Don't drag map when clicking icon
      this.isDragging = true;
      this.dragStartX = e.clientX - this.panX;
      this.dragStartY = e.clientY - this.panY;
      display.style.cursor = 'grabbing';
    });

    display.addEventListener('mousemove', (e) => {
      const transformContainer = activeTarget();
      if (!this.isDragging || !transformContainer) return;

      this.panX = e.clientX - this.dragStartX;
      this.panY = e.clientY - this.dragStartY;

      this.applyTransform(transformContainer);
    });

    const stopDragging = () => {
      this.isDragging = false;
      if (activeTarget()) display.style.cursor = 'grab';
    };

    display.addEventListener('mouseup', stopDragging);
    display.addEventListener('mouseleave', stopDragging);
  },

  applyTransform(transformContainer) {
    transformContainer.style.transform = `translate(${this.panX}px, ${this.panY}px) scale(${this.zoomLevel})`;
    transformContainer.style.transformOrigin = 'center center';
  }
};
