/**
 * In-app back navigation stack.
 *
 * Views register a handler while they are in an internal "drilled-in" state
 * (e.g. a section opened via See All). The Android back gesture/button runs
 * the top-most handler first; if it claims the event (returns true) the app
 * stays exactly where the user is. Only when no handler claims it does the
 * fall-through run (tab → home → exit).
 *
 * The same chain now serves browsers: the app mirrors its "depth" (open
 * layers) into session history, and a `popstate` — the browser Back button,
 * or Back on a TV remote — unwinds one layer exactly like Android does.
 */

import { useEffect } from 'react';

const stack = [];
const listeners = new Set();

function notify() {
  for (const fn of Array.from(listeners)) {
    try { fn(stack.length); } catch (e) {}
  }
}

/** Number of drilled-in views currently registered. */
export function backDepth() {
  return stack.length;
}

/** Subscribe to depth changes (called with the new depth). Returns unsubscribe. */
export function onBackDepthChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useBackHandler(active, handler) {
  useEffect(() => {
    if (!active) return undefined;
    const entry = { handler };
    stack.push(entry);
    notify();
    return () => {
      const i = stack.indexOf(entry);
      if (i >= 0) {
        stack.splice(i, 1);
        notify();
      }
    };
  }, [active, handler]);
}

/** Run the top-most handler. Returns true when the back was consumed. */
export function consumeBack() {
  while (stack.length) {
    const entry = stack[stack.length - 1];
    let handled = false;
    try {
      handled = entry.handler() === true;
    } catch (e) {}
    if (handled) return true;
    stack.pop();
    notify();
  }
  return false;
}
