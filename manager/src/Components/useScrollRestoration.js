import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';

const STORAGE_PREFIX = 'scrollPosition:';
const WRITE_THROTTLE_MS = 100;
const SETTLE_DELAY_MS = 120;
const RESTORE_ATTEMPTS = 6;
const RESTORE_RETRY_MS = 60;

/**
 * The app scrolls inside <main class="main-content">, not the window, so
 * neither the browser's own scroll restoration nor React Router's
 * <ScrollRestoration> ever sees the movement. This walks up from the calling
 * page to whichever ancestor actually scrolls, and falls back to the known
 * container so it still works before the page's own markup has rendered.
 */
function findScrollContainer(node) {
  let current = node?.parentElement || null;
  while (current && current !== document.body) {
    const { overflowY } = window.getComputedStyle(current);
    if (/auto|scroll|overlay/.test(overflowY) && current.scrollHeight > current.clientHeight) {
      return current;
    }
    current = current.parentElement;
  }
  return document.querySelector('.main-content') || document.scrollingElement;
}

/**
 * Remembers where a long list was scrolled to and puts it back when the user
 * returns to it.
 *
 * Keyed on the history entry rather than the path: going back lands on the
 * same entry and restores, while opening the page fresh from the menu is a new
 * entry and correctly starts at the top.
 *
 * @param {boolean} ready  Whether the rows are on the page yet. Restoring
 *   before then does nothing -- an empty list has nothing to scroll -- so the
 *   caller passes its loaded flag and the position is applied once it flips.
 * @returns {React.RefObject} Attach to the page's outermost element.
 */
export default function useScrollRestoration(ready = true) {
  const { key } = useLocation();
  const anchorRef = useRef(null);
  const restored = useRef(false);
  const canPersist = useRef(false);
  const storageKey = `${STORAGE_PREFIX}${key}`;

  useEffect(() => {
    restored.current = false;
    canPersist.current = false;
  }, [storageKey]);

  // Restore before recording starts, so the stored offset cannot be trampled
  // by the scroll events that firing up a new page produces.
  useEffect(() => {
    if (!ready || restored.current) return undefined;
    restored.current = true;

    let saved = null;
    try {
      saved = sessionStorage.getItem(storageKey);
    } catch (err) {
      // Private browsing: nothing to restore, and nothing worth failing over.
    }

    const target = Number(saved);
    if (!saved || !Number.isFinite(target) || target <= 0) {
      canPersist.current = true;
      return undefined;
    }

    let timer = 0;
    const attempt = (remaining) => {
      const container = findScrollContainer(anchorRef.current);
      if (!container) {
        canPersist.current = true;
        return;
      }

      const max = Math.max(container.scrollHeight - container.clientHeight, 0);
      container.scrollTop = Math.min(target, max);

      // Rows can still be arriving and the container still growing, so keep
      // trying until it is tall enough to hold the offset.
      if (remaining > 0 && max < target) {
        timer = setTimeout(() => attempt(remaining - 1), RESTORE_RETRY_MS);
      } else {
        canPersist.current = true;
      }
    };

    timer = setTimeout(() => attempt(RESTORE_ATTEMPTS), 0);
    return () => clearTimeout(timer);
  }, [ready, storageKey]);

  // Record the position as the user scrolls.
  //
  // Deliberately not recorded on unmount: an effect cleanup runs after React
  // has already swapped in the next page, by which point the container has
  // shrunk and the browser has clamped its scrollTop to 0 -- writing then
  // overwrites the good value with zero, every time.
  useEffect(() => {
    const container = findScrollContainer(anchorRef.current);
    if (!container) return undefined;

    let trailing = 0;
    let lastWrite = 0;

    const write = () => {
      if (!canPersist.current) return;
      try {
        sessionStorage.setItem(storageKey, String(container.scrollTop));
      } catch (err) {
        // Quota or private browsing; losing the position is not worth an error.
      }
    };

    const remember = () => {
      const now = Date.now();
      if (now - lastWrite > WRITE_THROTTLE_MS) {
        lastWrite = now;
        write();
      }
      // And once more after scrolling stops, so the resting position is the
      // one that gets stored.
      clearTimeout(trailing);
      trailing = setTimeout(write, SETTLE_DELAY_MS);
    };

    container.addEventListener('scroll', remember, { passive: true });
    return () => {
      clearTimeout(trailing);
      container.removeEventListener('scroll', remember);
    };
  }, [storageKey]);

  return anchorRef;
}
