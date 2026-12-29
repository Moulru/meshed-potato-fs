import { useSyncExternalStore } from "react";

// createStore keeps a value that several parts of the page show.
export function createStore<T>(value: T) {
  const listeners = new Set<() => void>();
  const listen = (l: () => void) => {
    listeners.add(l);
    return () => listeners.delete(l);
  };
  return {
    get: () => value,
    set: (next: T) => {
      value = next;
      listeners.forEach((l) => l());
    },
    use: () => useSyncExternalStore(listen, () => value),
  };
}

// remembered is a store that this device keeps.
export function remembered<T>(key: string, first: T) {
  let start = first;
  try {
    start = JSON.parse(localStorage.getItem(key) ?? "null") ?? first;
  } catch {
    // Not saved by this version.
  }
  const store = createStore<T>(start);
  return {
    ...store,
    set: (next: T) => {
      store.set(next);
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        // It lasts until the page closes.
      }
    },
  };
}

export const showHidden = remembered("showHidden", false);
