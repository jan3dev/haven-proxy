// One "something changed" signal. The modules that own state (proxy, balance,
// OpenCode sync) fire it, and the tray and the Settings window redraw from the
// current state. It carries no payload, so a listener can never show stale data.
const listeners = new Set();

export const onChange = (listener) => listeners.add(listener);

export function notifyChange() {
  for (const listener of listeners) listener();
}
