// @ts-check
/**
 * Tab navigation router and Mobile "More" bottom sheet controller.
 */
import { appStore } from './store.js';

/** @type {Record<string, string>} */
export const TAB_DISPLAY_NAMES = {
  drill: 'Daily Drill',
  kana: 'Tulis Kana',
  explorer: 'Audio Transcript',
  scorecard: 'My Progress',
  weakness: 'Perbaiki Skor Saya',
  leaderboard: 'Papan Peringkat',
  admin: 'Dashboard Sensei'
};

/**
 * @param {string} tabName
 * @returns {string}
 */
export function getTabDisplayName(tabName) {
  return TAB_DISPLAY_NAMES[tabName] || tabName;
}

/**
 * Open the mobile "More" sheet and sync its profile and toggles.
 * @param {{ refreshMoreSheet: () => void, syncMoreSheetSwitches: () => void }} callbacks
 */
export function openMobileMoreSheet(callbacks) {
  const sheet = document.getElementById('mobileMoreSheet');
  const backdrop = document.getElementById('mobileMoreBackdrop');
  const trigger = document.getElementById('navTabMore');
  if (!sheet || !backdrop) return;
  callbacks.refreshMoreSheet();
  callbacks.syncMoreSheetSwitches();
  backdrop.hidden = false;
  sheet.hidden = false;
  if (trigger) {
    trigger.setAttribute('aria-expanded', 'true');
    trigger.classList.add('active');
  }
}

/**
 * Close the mobile "More" sheet.
 */
export function closeMobileMoreSheet() {
  const sheet = document.getElementById('mobileMoreSheet');
  const backdrop = document.getElementById('mobileMoreBackdrop');
  const trigger = document.getElementById('navTabMore');
  if (sheet) sheet.hidden = true;
  if (backdrop) backdrop.hidden = true;
  if (trigger) {
    trigger.setAttribute('aria-expanded', 'false');
    trigger.classList.remove('active');
  }
}

/**
 * Toggle the mobile "More" sheet open/closed.
 * @param {{ refreshMoreSheet: () => void, syncMoreSheetSwitches: () => void }} callbacks
 */
export function toggleMobileMoreSheet(callbacks) {
  const sheet = document.getElementById('mobileMoreSheet');
  if (!sheet) return;
  if (sheet.hidden) openMobileMoreSheet(callbacks);
  else closeMobileMoreSheet();
}

/**
 * Render the profile header inside the mobile "More" sheet.
 * @param {{ user: any, progress: any, onGuestRegister: () => void, onOpenProfile: () => void }} opts
 */
export function renderMoreSheetProfile({ user, progress, onGuestRegister, onOpenProfile }) {
  const host = document.getElementById('moreSheetProfile');
  if (!host) return;
  if (!user) {
    host.innerHTML = `
      <span class="more-profile-avatar">🌸</span>
      <div class="more-profile-meta">
        <span class="more-profile-name">Mode Demo Tamu</span>
        <span class="more-profile-sub">Daftar gratis untuk fitur lengkap</span>
      </div>
      <button type="button" class="btn btn-primary btn-sm" id="moreSheetGuestBtn">Daftar</button>
    `;
    host.querySelector('#moreSheetGuestBtn')?.addEventListener('click', () => {
      closeMobileMoreSheet();
      onGuestRegister();
    });
    return;
  }
  const tier = (user.membershipTier || user.membership_tier || 'free').toUpperCase();
  const lv = progress?.data?.level || 1;
  const xp = progress?.data?.xp || 0;
  host.innerHTML = `
    <span class="more-profile-avatar">${user.avatarEmoji || user.avatar_emoji || '🌸'}</span>
    <div class="more-profile-meta">
      <span class="more-profile-name"></span>
      <span class="more-profile-sub">Lv. ${lv} · ${xp} XP</span>
    </div>
    <span class="more-profile-tier">${tier}</span>
  `;
  const nameEl = host.querySelector('.more-profile-name');
  if (nameEl) nameEl.textContent = user.nickname || 'Siswa';
  host.style.cursor = 'pointer';
  host.onclick = () => {
    closeMobileMoreSheet();
    onOpenProfile();
  };
}

/**
 * Sync the 4 switches inside the mobile "More" sheet with current app preferences.
 * @param {{ readingPrefs: { showRomaji?: boolean, showTranslation?: boolean } | null, isMuted: boolean }} state
 */
export function syncMoreSheetSwitchInputs({ readingPrefs, isMuted }) {
  const swRomaji = /** @type {HTMLInputElement | null} */ (document.getElementById('moreSwitchRomaji'));
  const swTrans = /** @type {HTMLInputElement | null} */ (document.getElementById('moreSwitchTrans'));
  const swSound = /** @type {HTMLInputElement | null} */ (document.getElementById('moreSwitchSound'));
  const swDark = /** @type {HTMLInputElement | null} */ (document.getElementById('moreSwitchDarkTheme'));
  if (swRomaji) swRomaji.checked = !!readingPrefs?.showRomaji;
  if (swTrans) swTrans.checked = readingPrefs ? !!readingPrefs.showTranslation : true;
  if (swSound) swSound.checked = !isMuted;
  if (swDark) swDark.checked = document.body.classList.contains('dark-theme');
}

/**
 * Switch active navigation tab and panel, invoking the corresponding tab lifecycle hook.
 * @param {string} tabName
 * @param {{
 *   navTabs: NodeListOf<HTMLElement> | HTMLElement[],
 *   tabPanels: NodeListOf<HTMLElement> | HTMLElement[],
 *   isAuthenticated: boolean,
 *   onGuestBlocked: (tabName: string, displayName: string) => void,
 *   onTabActivated: (tabName: string) => void
 * }} opts
 * @returns {boolean} true if tab switch proceeded
 */
export function activateTab(tabName, opts) {
  if (!opts.isAuthenticated && tabName !== 'drill' && tabName !== 'kana') {
    opts.onGuestBlocked(tabName, getTabDisplayName(tabName));
    return false;
  }

  appStore.setState({ activeTab: tabName });

  opts.navTabs.forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });

  opts.tabPanels.forEach((panel) => {
    const isTarget = panel.id === `tab-${tabName}`;
    panel.classList.toggle('active', isTarget);
  });

  opts.onTabActivated(tabName);
  return true;
}
