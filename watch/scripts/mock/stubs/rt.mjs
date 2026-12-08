// Shared mock runtime: widget registry, router log, toasts, scroll.
export const rt = globalThis.__mockrt || (globalThis.__mockrt = {
  widgets: [], seq: 0, routes: [], toasts: [], scrollTop: 0, statusBar: true, storage: {},
  reset() { this.widgets = []; this.seq = 0; this.routes = []; this.toasts = []; this.scrollTop = 0; this.statusBar = true; },
});
