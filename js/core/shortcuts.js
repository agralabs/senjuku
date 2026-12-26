// @ts-check
/**
 * Global keyboard shortcuts for reading display toggles (M = Romaji, T = Arti).
 */

/**
 * Attach global keydown listener for M (Romaji) and T (Translation/Arti) toggles.
 * Automatically ignores keystrokes while focused in form controls or when toggles are disallowed.
 * @param {{
 *   isAllowed: () => boolean,
 *   onToggleRomaji: () => void,
 *   onToggleTranslation: () => void
 * }} handlers
 * @returns {() => void} cleanup function
 */
export function bindGlobalDisplayShortcuts(handlers) {
  /** @param {KeyboardEvent} e */
  const onKeyDown = (e) => {
    if (!handlers.isAllowed()) return;
    const activeTag = document.activeElement?.tagName?.toLowerCase();
    if (activeTag === 'input' || activeTag === 'textarea' || activeTag === 'select') return;

    if (e.key === 'm' || e.key === 'M') {
      handlers.onToggleRomaji();
    } else if (e.key === 't' || e.key === 'T') {
      handlers.onToggleTranslation();
    }
  };

  window.addEventListener('keydown', onKeyDown);
  return () => window.removeEventListener('keydown', onKeyDown);
}
