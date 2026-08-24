import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';

const STORAGE_PREFIX = 'scrollPosition:';

/**
 * The app scrolls inside <main class="main-content">, not the window, so
 * neither the browser's own scroll restoration nor React Router's
 * <ScrollRestoration> ever sees the movement. This walks up from the calling
 * page to whichever ancestor is actually scrolling and falls back to the
 * document, so it keeps working if that layout changes.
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
  const storageKey = `${STORAGE_PREFIX}${key}`;

  // Reset when the history entry changes so a remounted page restores again.
  useEffect(() => {
    restored.current = false;
  }, [storageKey]);

  // Record the position while scrolling, and once more on the way out --
  // navigating into a row unmounts the page without a final scroll event.
  useEffect(() => {
    const container = findScrollContainer(anchorRef.current);
    if (!container) return undefined;

    let frame = 0;
    const remember = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        try {
          sessionStorage.setItem(storageKey, String(container.scrollTop));
        } catch (err) {
          // Private browsing or a full quota: not worth breaking the page over.
        }
      });
    };

    container.addEventListener('scroll', remember, { passive: true });

    return () => {
      cancelAnimationFrame(frame);
      container.removeEventListener('scroll', remember);
      try {
        sessionStorage.setItem(storageKey, String(container.scrollTop));
      } catch (err) {
        // Ignored for the same reason.
      }
    };
  }, [storageKey]);

  useEffect(() => {
    if (!ready || restored.current) return undefined;

    let saved = null;
    try {
      saved = sessionStorage.getItem(storageKey);
    } catch (err) {
      return undefined;
    }

    restored.current = true;
    const target = Number(saved);
    if (!saved || !Number.isFinite(target) || target <= 0) return undefined;

    const container = findScrollContainer(anchorRef.current);
    if (!container) return undefined;

    // The rows exist but have not been laid out yet on this tick, so the
    // container has not grown to its full height and a scrollTop assignment
    // would be clamped. Two frames covers layout plus paint.
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        container.scrollTop = Math.min(target, container.scrollHeight - container.clientHeight);
      });
    });

    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [ready, storageKey]);

  return anchorRef;
}
