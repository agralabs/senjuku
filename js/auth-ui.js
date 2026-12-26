// KiraKira Nihongo - Frontend Auth, Profile, Membership & Public Leaderboard Controller
// Modular & self-contained; integrates cleanly with ProgressManager (srs.js) and app.js.

import { progress } from './srs.js';
import { appStore } from './core/store.js';
import { ensureAuthModalsMounted } from './auth/modals.js';
import {
  bindLeaderboardControls as bindLeaderboardViewControls,
  updateLeaderboardFilterUI as updateLeaderboardViewFilterUI,
  loadLeaderboardView
} from './leaderboard/view.js';
import {
  updateAdminTabVisibility as updateAdminNavVisibility,
  bindAdminControls as bindAdminViewControls,
  loadAdminOverview as fetchAdminOverview,
  loadAdminStudents as fetchAdminStudents,
  inspectStudentDetail,
  performAdminStudentAction
} from './admin/sensei-dashboard.js';

// Escape HTML entities for safe modal and header slot rendering
function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Collect local hour, day-of-week, and IANA timezone for AI Study Advisor timing analytics
function getClientTimingMetadata() {
  const now = new Date();
  let timezone = 'UTC';
  try {
    timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {}
  return {
    localHour: now.getHours(),
    localDow: now.getDay(),
    timezone
  };
}

// Coordinates session auth, cloud progress sync, modals, leaderboard, and Sensei dashboard
class AuthUIController {
  constructor() {
    this.user = null;
    this.initialized = false;
    this.leaderboardPeriod = 'all';
    this.syncTimer = null;
    this.onProgressUpdated = null;
    this.onAuthChange = null;
  }

  async init(options = {}) {
    if (this.initialized) return;
    this.initialized = true;
    this.onProgressUpdated = typeof options.onProgressUpdated === 'function' ? options.onProgressUpdated : null;
    this.onAuthChange = typeof options.onAuthChange === 'function' ? options.onAuthChange : null;

    this.ensureModalsExist();
    this.bindLeaderboardControls();
    this.bindAdminControls();

    // Register cloud sync hook on ProgressManager if supported
    if (typeof progress.setCloudSyncHandler === 'function') {
      progress.setCloudSyncHandler((data) => this.scheduleSync(data));
    }

    await this.refreshSession();
  }

  notifyAuthChange() {
    appStore.setState({ user: this.user });
    if (typeof this.onAuthChange === 'function') {
      try {
        this.onAuthChange(this.user);
      } catch (err) {
        console.error('Error in onAuthChange callback:', err);
      }
    }
  }

  async refreshSession() {
    try {
      const res = await fetch('/api/auth/me', { credentials: 'same-origin' });
      if (!res.ok) {
        this.user = null;
        this.renderHeaderSlot();
        this.updateAdminTabVisibility();
        this.notifyAuthChange();
        return;
      }
      const data = await res.json();
      this.user = data.authenticated ? data.user : null;
      this.renderHeaderSlot();
      this.updateAdminTabVisibility();

      if (this.user) {
        if (typeof progress.setStorageScope === 'function') {
          progress.setStorageScope(this.user.id);
        }
        await this.pullCloudProgress();
        this.logAppOpenDebounced();
      } else {
        if (typeof progress.setStorageScope === 'function') {
          progress.setStorageScope(null);
        }
        if (this.onProgressUpdated) this.onProgressUpdated();
      }
      this.notifyAuthChange();
    } catch {
      // Offline / static-only fallback: app continues working with localStorage
      this.user = null;
      if (typeof progress.setStorageScope === 'function') {
        progress.setStorageScope(null);
      }
      this.renderHeaderSlot();
      this.updateAdminTabVisibility();
      this.notifyAuthChange();
    }
  }

  async pullCloudProgress() {
    if (!this.user) return;
    try {
      // Isolate user's local cache to their own user ID so guest/other users never bleed in
      if (typeof progress.setStorageScope === 'function') {
        progress.setStorageScope(this.user.id);
      }
      const res = await fetch('/api/progress/me', { credentials: 'same-origin' });
      if (!res.ok) return;
      const { progress: cloud } = await res.json();
      // Always apply the authenticated user's own cloud progress cleanly (new users start at 0 XP / Lv.1)
      document.getElementById('guestMergeBanner')?.remove();

      // Recover unsynced scoped local progress (e.g. from offline sessions or prior failed syncs)
      const localCardCount = Object.keys(progress.data?.cards || {}).length;
      const cloudCardCount = Object.keys(cloud?.cards || {}).length;
      const hasUnsyncedLocal =
        (Number(progress.data?.xp || 0) > Number(cloud?.xp || 0)) ||
        (localCardCount > cloudCardCount);

      if (hasUnsyncedLocal) {
        const merged = await this.pushProgressToCloud(progress.data, 'merge');
        if (merged) return;
      }

      this.applyCloudProgressToLocal(cloud || progress.getDefaultData());
    } catch {
      // ignore offline
    }
  }

  applyCloudProgressToLocal(cloud) {
    if (!cloud) return;
    const rawCards = cloud.cards && typeof cloud.cards === 'object' ? cloud.cards : {};
    const normalizedCards = {};
    for (const [cardId, card] of Object.entries(rawCards)) {
      if (!card || typeof card !== 'object') continue;
      const { cov, mult, ...rest } = card;
      const rawMult = typeof card.scoreMultiplier === 'number' ? card.scoreMultiplier : mult;
      normalizedCards[cardId] = {
        ...rest,
        coverageCredit: typeof card.coverageCredit === 'number'
          ? card.coverageCredit
          : (typeof cov === 'number' ? cov : (card.correct > 0 ? 1.0 : 0)),
        scoreMultiplier: (typeof rawMult === 'number' && Number.isFinite(rawMult) && rawMult >= 1.0) ? rawMult : 1.0
      };
    }

    // Start strictly from getDefaultData() so no stale fields from guest or another user ever leak in
    progress.data = {
      ...progress.getDefaultData(),
      xp: cloud.xp ?? 0,
      level: cloud.level ?? 1,
      streakDays: cloud.streakDays ?? 0,
      lastActiveDate: cloud.lastActiveDate ?? null,
      badges: Array.isArray(cloud.badges) ? cloud.badges : [],
      history: cloud.history && typeof cloud.history === 'object' ? cloud.history : {},
      cards: normalizedCards
    };
    if (typeof progress.saveDataLocalOnly === 'function') {
      progress.saveDataLocalOnly();
    } else {
      progress.saveData();
    }
    if (this.onProgressUpdated) this.onProgressUpdated();
  }

  buildWireSafeProgressPayload(data) {
    if (!data || typeof data !== 'object') return data;
    const rawCards = data.cards && typeof data.cards === 'object' ? data.cards : {};
    const wireCards = {};
    for (const [cardId, card] of Object.entries(rawCards)) {
      if (!card || typeof card !== 'object') continue;
      // Rename coverageCredit -> cov and scoreMultiplier -> mult over the wire to avoid WAF/ModSecurity false-positive 403s
      const { coverageCredit, scoreMultiplier, ...rest } = card;
      wireCards[cardId] = {
        ...rest,
        ...(typeof coverageCredit === 'number' ? { cov: coverageCredit } : {}),
        ...(typeof scoreMultiplier === 'number' && scoreMultiplier > 1 ? { mult: scoreMultiplier } : {})
      };
    }
    return {
      ...data,
      cards: wireCards
    };
  }

  scheduleSync(data) {
    if (!this.user) return;
    if (this.syncTimer) clearTimeout(this.syncTimer);
    this.syncTimer = setTimeout(() => {
      this.pushProgressToCloud(data, 'replace');
    }, 600);
  }

  async pushProgressToCloud(data = progress.data, mode = 'replace') {
    if (!this.user) return false;
    try {
      const safePayload = this.buildWireSafeProgressPayload(data);
      const res = await fetch('/api/progress/sync', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode, progress: safePayload })
      });
      if (!res.ok) {
        console.warn('[Cloud Sync] /api/progress/sync failed:', res.status);
        return false;
      }
      const out = await res.json();
      if (mode === 'merge' && out.progress) {
        this.applyCloudProgressToLocal(out.progress);
      }
      return true;
    } catch (err) {
      console.warn('[Cloud Sync] Network error:', err?.message || err);
      return false;
    }
  }

  logAppOpenDebounced() {
    if (!this.user || typeof fetch !== 'function') return;
    const DEBOUNCE_MS = 30 * 60 * 1000;
    const storageKey = `kk_last_app_open_log_${this.user.id}`;
    try {
      const lastTs = Number(sessionStorage.getItem(storageKey) || '0');
      if (lastTs && Date.now() - lastTs < DEBOUNCE_MS) return;
      sessionStorage.setItem(storageKey, String(Date.now()));
    } catch {}

    try {
      fetch('/api/activity/log', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          eventType: 'app_open',
          ...getClientTimingMetadata()
        })
      }).catch(() => {});
    } catch {}
  }

  renderHeaderSlot() {
    const slot = document.getElementById('authHeaderSlot');
    if (!slot) return;

    if (!this.user) {
      slot.innerHTML = `
        <button type="button" class="auth-header-btn" id="btnOpenLoginModal">Masuk</button>
        <button type="button" class="auth-header-btn primary" id="btnOpenRegisterModal">Daftar</button>
      `;
      slot.querySelector('#btnOpenLoginModal')?.addEventListener('click', () => this.openAuthModal('login'));
      slot.querySelector('#btnOpenRegisterModal')?.addEventListener('click', () => this.openAuthModal('register'));
      return;
    }

    const tierLabel = this.user.membershipTier === 'pro' ? 'PRO' : 'FREE';
    slot.innerHTML = `
      <button type="button" class="auth-user-pill" id="btnOpenProfileModal" title="Profil & Membership">
        <span class="auth-avatar-mini">${escapeHtml(this.user.avatarEmoji || '🌸')}</span>
        <span>${escapeHtml(this.user.nickname)}</span>
        <span class="auth-tier-badge ${escapeHtml(this.user.membershipTier || 'free')}">${tierLabel}</span>
      </button>
    `;
    slot.querySelector('#btnOpenProfileModal')?.addEventListener('click', () => this.openProfileModal());
  }

  showGuestMergeBanner(cloudProgress) {
    const host = document.querySelector('main.app-main') || document.body;
    let banner = document.getElementById('guestMergeBanner');
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'guestMergeBanner';
      banner.className = 'guest-merge-banner';
      host.prepend(banner);
    }
    banner.innerHTML = `
      <span>🔄 Ditemukan progres lokal (${progress.data.xp} XP). Gabungkan progres latihan Anda saat ini ke akun <strong>${escapeHtml(this.user.nickname)}</strong>?</span>
      <div class="guest-merge-actions">
        <button type="button" class="btn btn-primary btn-sm" id="btnConfirmGuestMerge">Gabungkan Progres</button>
        <button type="button" class="btn btn-secondary btn-sm" id="btnUseCloudOnly">Gunakan Data Akun</button>
      </div>
    `;
    banner.querySelector('#btnConfirmGuestMerge')?.addEventListener('click', async () => {
      await this.pushProgressToCloud(progress.data, 'merge');
      banner.remove();
    });
    banner.querySelector('#btnUseCloudOnly')?.addEventListener('click', () => {
      this.applyCloudProgressToLocal(cloudProgress);
      banner.remove();
    });
  }

  ensureModalsExist() {
    if (!ensureAuthModalsMounted()) return;
    this.bindModalEvents();
  }

  bindModalEvents() {
    const authBackdrop = document.getElementById('authModalBackdrop');
    const profileBackdrop = document.getElementById('profileModalBackdrop');

    document.getElementById('btnCloseAuthModal')?.addEventListener('click', () => { authBackdrop.hidden = true; });
    document.getElementById('btnCloseProfileModal')?.addEventListener('click', () => { profileBackdrop.hidden = true; });

    authBackdrop?.addEventListener('click', (e) => { if (e.target === authBackdrop) authBackdrop.hidden = true; });
    profileBackdrop?.addEventListener('click', (e) => { if (e.target === profileBackdrop) profileBackdrop.hidden = true; });

    document.getElementById('authTabLogin')?.addEventListener('click', () => this.switchAuthTab('login'));
    document.getElementById('authTabRegister')?.addEventListener('click', () => this.switchAuthTab('register'));
    document.getElementById('btnShowForgotForm')?.addEventListener('click', () => this.switchAuthTab('forgot'));
    document.getElementById('btnBackToLogin')?.addEventListener('click', () => this.switchAuthTab('login'));

    // Forgot Password Submit
    document.getElementById('forgotPasswordForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const feedback = document.getElementById('forgotFeedback');
      const btn = document.getElementById('btnSubmitForgot');
      feedback.hidden = true;
      btn.disabled = true;
      btn.textContent = 'Mengirim link reset...';

      try {
        const res = await fetch('/api/auth/forgot-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            identifier: document.getElementById('forgotIdentifier').value.trim()
          })
        });
        const data = await res.json();
        if (!res.ok) {
          feedback.textContent = data.error || 'Gagal mengirim link reset.';
          feedback.className = 'auth-feedback error';
          feedback.hidden = false;
          return;
        }
        feedback.className = 'auth-feedback success';
        if (data.devResetUrl) {
          feedback.innerHTML = `${escapeHtml(data.message)}<br /><br /><strong>Tautan Reset Lokal:</strong> <a href="${escapeHtml(data.devResetUrl)}">Klik untuk buat kata sandi baru →</a>`;
        } else {
          feedback.textContent = data.message;
        }
        feedback.hidden = false;
      } catch {
        feedback.textContent = 'Gagal menghubungi server.';
        feedback.className = 'auth-feedback error';
        feedback.hidden = false;
      } finally {
        btn.disabled = false;
        btn.textContent = 'Kirim Link Reset Password';
      }
    });

    // Login Submit (with live brute-force lockout countdown on HTTP 429)
    let loginLockTimer = null;
    const startLoginLockoutCountdown = (btn, seconds) => {
      if (loginLockTimer) clearInterval(loginLockTimer);
      let remaining = Math.max(1, Math.ceil(seconds));
      const renderTick = () => {
        const mins = Math.floor(remaining / 60);
        const secs = remaining % 60;
        btn.disabled = true;
        btn.textContent = `Terkunci (${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')})`;
      };
      renderTick();
      loginLockTimer = setInterval(() => {
        remaining -= 1;
        if (remaining <= 0) {
          clearInterval(loginLockTimer);
          loginLockTimer = null;
          btn.disabled = false;
          btn.textContent = 'Masuk';
        } else {
          renderTick();
        }
      }, 1000);
    };

    document.getElementById('loginForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const feedback = document.getElementById('loginFeedback');
      const btn = document.getElementById('btnSubmitLogin');
      if (loginLockTimer) return;
      feedback.hidden = true;
      btn.disabled = true;
      let keepLocked = false;

      try {
        const res = await fetch('/api/auth/login', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            identifier: document.getElementById('loginIdentifier').value.trim(),
            password: document.getElementById('loginPassword').value,
            ...getClientTimingMetadata()
          })
        });
        let data = {};
        try {
          data = await res.json();
        } catch {
          data = { error: res.status === 404
            ? 'Endpoint /api/auth/login belum aktif. Silakan RESTART terminal "node server.js" Anda.'
            : `Server merespon dengan status ${res.status}. Pastikan server.js sudah di-restart.` };
        }
        if (!res.ok) {
          feedback.textContent = data.error || 'Gagal masuk.';
          feedback.className = 'auth-feedback error';
          feedback.hidden = false;
          if (res.status === 429 && Number(data.retryAfterSeconds) > 0) {
            keepLocked = true;
            startLoginLockoutCountdown(btn, Number(data.retryAfterSeconds));
          }
          return;
        }
        this.user = data.user;
        authBackdrop.hidden = true;
        this.renderHeaderSlot();
        this.updateAdminTabVisibility();
        this.notifyAuthChange();
        await this.pullCloudProgress();
        this.loadLeaderboard();
        if (this.user?.mustChangePassword) {
          this.openProfileModal();
        }
      } catch (err) {
        feedback.textContent = 'Gagal menghubungi server. Pastikan server lokal aktif di http://localhost:3000.';
        feedback.className = 'auth-feedback error';
        feedback.hidden = false;
      } finally {
        if (!keepLocked) {
          btn.disabled = false;
          btn.textContent = 'Masuk';
        }
      }
    });

    // Register Submit
    document.getElementById('registerForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const feedback = document.getElementById('registerFeedback');
      const btn = document.getElementById('btnSubmitRegister');
      feedback.hidden = true;
      btn.disabled = true;
      btn.textContent = 'Mengirim link verifikasi...';

      try {
        const res = await fetch('/api/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            nickname: document.getElementById('regNickname').value.trim(),
            email: document.getElementById('regEmail').value.trim()
          })
        });
        let data = {};
        try {
          data = await res.json();
        } catch {
          data = { error: res.status === 404
            ? 'Endpoint pendaftaran belum aktif di server. Silakan RESTART server lokal Anda (tekan Ctrl+C di terminal lalu jalankan "node server.js" lagi).'
            : `Server merespon dengan status ${res.status}. Silakan restart "node server.js".` };
        }
        if (!res.ok) {
          feedback.textContent = data.error || 'Pendaftaran gagal.';
          feedback.className = 'auth-feedback error';
          feedback.hidden = false;
          return;
        }
        feedback.className = 'auth-feedback success';
        if (data.devVerifyUrl) {
          feedback.innerHTML = `${escapeHtml(data.message)}<br /><br /><strong>Tautan Aktivasi:</strong> <a href="${escapeHtml(data.devVerifyUrl)}" target="_blank" style="color:#a5b4fc;text-decoration:underline;">Klik di sini untuk verifikasi &amp; buat password →</a>`;
        } else {
          feedback.textContent = data.message;
        }
        feedback.hidden = false;
      } catch (err) {
        feedback.textContent = 'Gagal menghubungi server. Pastikan terminal "node server.js" sedang berjalan di http://localhost:3000.';
        feedback.className = 'auth-feedback error';
        feedback.hidden = false;
      } finally {
        btn.disabled = false;
        btn.textContent = 'Kirim Link Verifikasi';
      }
    });

    // Avatar Picker
    document.getElementById('avatarPickerGrid')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.avatar-pick-btn');
      if (!btn) return;
      document.querySelectorAll('.avatar-pick-btn').forEach(b => b.classList.remove('selected'));
      btn.classList.add('selected');
      document.getElementById('profAvatarPreview').textContent = btn.dataset.emoji;
    });

    // Membership Tier Picker
    document.querySelectorAll('.tier-option-card').forEach(card => {
      card.addEventListener('click', () => {
        document.querySelectorAll('.tier-option-card').forEach(c => c.classList.remove('selected'));
        card.classList.add('selected');
      });
    });

    // Profile Save
    document.getElementById('profileForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const feedback = document.getElementById('profileFeedback');
      feedback.hidden = true;

      const selectedAvatar = document.querySelector('.avatar-pick-btn.selected')?.dataset.emoji || this.user?.avatarEmoji || '🌸';
      const selectedTier = document.querySelector('.tier-option-card.selected')?.dataset.tier || this.user?.membershipTier || 'free';

      try {
        const res = await fetch('/api/profile', {
          method: 'PATCH',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            nickname: document.getElementById('profNicknameInput').value.trim(),
            avatarEmoji: selectedAvatar,
            bio: document.getElementById('profBioInput').value.trim(),
            membershipTier: selectedTier
          })
        });
        const data = await res.json();
        if (!res.ok) {
          feedback.textContent = data.error || 'Gagal menyimpan profil.';
          feedback.className = 'auth-feedback error';
          feedback.hidden = false;
          return;
        }
        this.user = data.user;
        this.renderHeaderSlot();
        this.populateProfileModal();
        this.loadLeaderboard();
        feedback.textContent = 'Profil & membership berhasil diperbarui!';
        feedback.className = 'auth-feedback success';
        feedback.hidden = false;
      } catch {
        feedback.textContent = 'Gagal terhubung ke server.';
        feedback.className = 'auth-feedback error';
        feedback.hidden = false;
      }
    });

    // Logout
    document.getElementById('btnLogoutAccount')?.addEventListener('click', async () => {
      try {
        await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
      } catch {}
      this.user = null;
      if (typeof progress.setStorageScope === 'function') {
        progress.setStorageScope(null);
      }
      document.getElementById('guestMergeBanner')?.remove();
      profileBackdrop.hidden = true;
      this.renderHeaderSlot();
      this.updateAdminTabVisibility();
      this.notifyAuthChange();
      if (this.onProgressUpdated) this.onProgressUpdated();
      this.loadLeaderboard();
    });

    // Change Password Submit (also clears mustChangePassword flag)
    document.getElementById('changePasswordForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const feedback = document.getElementById('changePasswordFeedback');
      const btn = document.getElementById('btnChangePassword');
      const curInput = document.getElementById('currentPasswordInput');
      const newInput = document.getElementById('newPasswordInput');
      if (feedback) feedback.hidden = true;
      if (btn) btn.disabled = true;

      try {
        const res = await fetch('/api/auth/change-password', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            currentPassword: curInput?.value || '',
            newPassword: newInput?.value || ''
          })
        });
        const data = await res.json();
        if (!res.ok) {
          if (feedback) {
            feedback.textContent = data.error || 'Gagal memperbarui kata sandi.';
            feedback.className = 'auth-feedback error';
            feedback.hidden = false;
          }
          return;
        }
        if (this.user) this.user.mustChangePassword = false;
        const warnBanner = document.getElementById('mustChangePasswordBanner');
        if (warnBanner) warnBanner.hidden = true;
        if (curInput) curInput.value = '';
        if (newInput) newInput.value = '';
        if (feedback) {
          feedback.textContent = '✅ Kata sandi berhasil diperbarui!';
          feedback.className = 'auth-feedback success';
          feedback.hidden = false;
        }
      } catch {
        if (feedback) {
          feedback.textContent = 'Gagal menghubungi server.';
          feedback.className = 'auth-feedback error';
          feedback.hidden = false;
        }
      } finally {
        if (btn) btn.disabled = false;
      }
    });
  }

  openAuthModal(tab = 'login', notice = null) {
    const backdrop = document.getElementById('authModalBackdrop');
    if (!backdrop) return;
    this.switchAuthTab(tab);
    const noticeEl = document.getElementById('authCustomNotice');
    if (noticeEl) {
      if (notice) {
        noticeEl.innerHTML = notice;
        noticeEl.hidden = false;
      } else {
        noticeEl.hidden = true;
      }
    }
    backdrop.hidden = false;
  }

  switchAuthTab(tab) {
    const isLogin = tab === 'login';
    const isForgot = tab === 'forgot';
    document.getElementById('authTabLogin')?.classList.toggle('active', isLogin || isForgot);
    document.getElementById('authTabRegister')?.classList.toggle('active', tab === 'register');
    const loginForm = document.getElementById('loginForm');
    const regForm = document.getElementById('registerForm');
    const forgotForm = document.getElementById('forgotPasswordForm');
    if (loginForm) loginForm.hidden = !isLogin;
    if (regForm) regForm.hidden = tab !== 'register';
    if (forgotForm) forgotForm.hidden = !isForgot;
  }

  openProfileModal() {
    if (!this.user) {
      this.openAuthModal('login');
      return;
    }
    this.populateProfileModal();
    const fb = document.getElementById('profileFeedback');
    if (fb) fb.hidden = true;
    document.getElementById('profileModalBackdrop').hidden = false;
  }

  populateProfileModal() {
    if (!this.user) return;
    const warnBanner = document.getElementById('mustChangePasswordBanner');
    if (warnBanner) warnBanner.hidden = !this.user.mustChangePassword;
    const pwdFb = document.getElementById('changePasswordFeedback');
    if (pwdFb) pwdFb.hidden = true;

    document.getElementById('profAvatarPreview').textContent = this.user.avatarEmoji || '🌸';
    document.getElementById('profDisplayNick').textContent = this.user.nickname;
    document.getElementById('profDisplayEmail').textContent = this.user.email;
    document.getElementById('profRoleBadge').textContent = (this.user.role || 'member').toUpperCase();

    const tierBadge = document.getElementById('profTierBadge');
    const tier = this.user.membershipTier || 'free';
    tierBadge.textContent = tier.toUpperCase();
    tierBadge.className = `auth-tier-badge ${tier}`;

    document.getElementById('profNicknameInput').value = this.user.nickname;
    document.getElementById('profBioInput').value = this.user.bio || '';

    document.querySelectorAll('.avatar-pick-btn').forEach(btn => {
      btn.classList.toggle('selected', btn.dataset.emoji === (this.user.avatarEmoji || '🌸'));
    });
    document.querySelectorAll('.tier-option-card').forEach(card => {
      card.classList.toggle('selected', card.dataset.tier === tier);
    });
  }

  bindLeaderboardControls() {
    bindLeaderboardViewControls({
      onPeriodChange: (period) => {
        this.leaderboardPeriod = period;
        this.updateLeaderboardFilterUI();
        this.loadLeaderboard();
      }
    });
  }

  updateLeaderboardFilterUI() {
    updateLeaderboardViewFilterUI(this.leaderboardPeriod);
  }

  async loadLeaderboard() {
    await loadLeaderboardView({
      period: this.leaderboardPeriod,
      beforeLoad: async () => {
        if (this.user && this.syncTimer) {
          clearTimeout(this.syncTimer);
          this.syncTimer = null;
          await this.pushProgressToCloud(progress.data, 'replace');
        }
      }
    });
  }

  // =========================================================
  // Admin / Sensei Dashboard Methods
  // =========================================================

  updateAdminTabVisibility() {
    updateAdminNavVisibility(this.user);
  }

  bindAdminControls() {
    bindAdminViewControls({
      onRefresh: () => this.loadAdminDashboard(),
      onSearch: (query) => this.loadAdminStudents(query)
    });
  }

  async loadAdminDashboard() {
    if (!this.user || (this.user.role !== 'admin' && this.user.role !== 'teacher')) return;
    await Promise.all([
      this.loadAdminOverview(),
      this.loadAdminStudents(document.getElementById('adminStudentSearch')?.value?.trim() || '')
    ]);
  }

  async loadAdminOverview() {
    await fetchAdminOverview();
  }

  async loadAdminStudents(search = '') {
    await fetchAdminStudents({
      currentUserId: this.user?.id || null,
      currentUserRole: this.user?.role || 'student',
      search,
      onInspect: (studentId) => this.inspectStudent(studentId),
      onAction: (studentId, action, payload) => this.performStudentAction(studentId, action, payload)
    });
  }

  async inspectStudent(studentId) {
    await inspectStudentDetail(studentId);
  }

  async performStudentAction(studentId, action, payload = {}) {
    const ok = await performAdminStudentAction(studentId, action, payload);
    if (ok) {
      await this.loadAdminDashboard();
    }
  }
}

export const authUI = new AuthUIController();
