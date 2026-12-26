// @ts-check
/**
 * Auth & Profile modal DOM templates and UI state helpers.
 */

export const AVATAR_OPTIONS = ['🌸', '🦊', '🐱', '🐼', '🗻', '⛩️', '🎎', '🍙', '🍡', '🥷', '🏯', '🎌'];

/**
 * Inject Login/Register/Forgot-Password and Profile/Membership modals into document.body once.
 * @returns {boolean} true if modals were newly injected
 */
export function ensureAuthModalsMounted() {
  if (document.getElementById('authModalBackdrop')) return false;

  const wrapper = document.createElement('div');
  wrapper.innerHTML = `
    <!-- Login & Register Modal -->
    <div class="auth-modal-backdrop" id="authModalBackdrop" hidden role="dialog" aria-modal="true" aria-labelledby="authModalTitle">
      <div class="auth-modal-card">
        <button type="button" class="auth-modal-close" id="btnCloseAuthModal" aria-label="Tutup">&times;</button>
        <h2 id="authModalTitle" style="margin:0;font-size:1.25rem;">🌸 Akun Senjuku Nihongo</h2>
        <p style="margin:0.3rem 0 0;font-size:0.84rem;color:var(--text-muted);">Simpan progres SRS Anda &amp; ikut Papan Peringkat.</p>

        <div id="authCustomNotice" class="auth-custom-notice" hidden></div>

        <div class="auth-modal-tabs">
          <button type="button" class="auth-tab-btn active" id="authTabLogin">Masuk</button>
          <button type="button" class="auth-tab-btn" id="authTabRegister">Daftar Baru</button>
        </div>

        <form id="loginForm" class="auth-form">
          <label class="auth-field">
            <span>Email atau Nickname</span>
            <input type="text" id="loginIdentifier" required autocomplete="username" placeholder="contoh: sakura@email.com atau Kenji" />
          </label>
          <label class="auth-field">
            <span>Kata Sandi</span>
            <input type="password" id="loginPassword" required autocomplete="current-password" placeholder="Masukkan kata sandi..." />
          </label>
          <div class="auth-forgot-row">
            <button type="button" class="auth-link-btn" id="btnShowForgotForm">Lupa kata sandi?</button>
          </div>
          <div id="loginFeedback" class="auth-feedback" hidden></div>
          <button type="submit" class="btn btn-primary btn-full" id="btnSubmitLogin">Masuk</button>
        </form>

        <form id="forgotPasswordForm" class="auth-form" hidden>
          <p style="margin:0;font-size:0.84rem;color:var(--text-muted);line-height:1.5;">
            🔑 Masukkan <strong>Email</strong> atau <strong>Nickname</strong> akun Anda. Kami akan mengirimkan tautan verifikasi ke email Anda untuk menyetel ulang kata sandi.
          </p>
          <label class="auth-field">
            <span>Email atau Nickname</span>
            <input type="text" id="forgotIdentifier" required autocomplete="username" placeholder="contoh: sakura@email.com atau Kenji" />
          </label>
          <div id="forgotFeedback" class="auth-feedback" hidden></div>
          <button type="submit" class="btn btn-primary btn-full" id="btnSubmitForgot">Kirim Link Reset Password</button>
          <button type="button" class="auth-link-btn" id="btnBackToLogin" style="align-self:center;">← Kembali ke Masuk</button>
        </form>

        <form id="registerForm" class="auth-form" hidden>
          <label class="auth-field">
            <span>Nickname Publik (tampil di Leaderboard)</span>
            <input type="text" id="regNickname" minlength="2" maxlength="24" required placeholder="contoh: KenjiMaster" />
          </label>
          <label class="auth-field">
            <span>Alamat Email (privat, untuk verifikasi)</span>
            <input type="email" id="regEmail" required autocomplete="email" placeholder="nama@email.com" />
          </label>
          <p style="margin:0;font-size:0.78rem;color:var(--text-muted);line-height:1.45;">
            📧 Kami akan mengirim tautan aktivasi ke email Anda. Anda akan membuat kata sandi saat membuka tautan tersebut.
          </p>
          <div id="registerFeedback" class="auth-feedback" hidden></div>
          <button type="submit" class="btn btn-primary btn-full" id="btnSubmitRegister">Kirim Link Verifikasi</button>
        </form>
      </div>
    </div>

    <!-- Profile, Role & Membership Modal -->
    <div class="auth-modal-backdrop" id="profileModalBackdrop" hidden role="dialog" aria-modal="true" aria-labelledby="profileModalTitle">
      <div class="auth-modal-card">
        <button type="button" class="auth-modal-close" id="btnCloseProfileModal" aria-label="Tutup">&times;</button>
        <h2 id="profileModalTitle" style="margin:0 0 1rem;font-size:1.25rem;">👤 Profil &amp; Membership</h2>

        <div class="profile-header-banner">
          <div class="profile-avatar-lg" id="profAvatarPreview">🌸</div>
          <div>
            <strong id="profDisplayNick" style="font-size:1.05rem;"></strong>
            <div id="profDisplayEmail" style="font-size:0.8rem;color:var(--text-muted);"></div>
            <div class="profile-meta-badges">
              <span class="auth-role-badge" id="profRoleBadge">MEMBER</span>
              <span class="auth-tier-badge free" id="profTierBadge">FREE</span>
            </div>
          </div>
        </div>

        <div id="mustChangePasswordBanner" class="auth-custom-notice" hidden>
          ⚠️ <strong>Peringatan Keamanan:</strong> Anda sedang menggunakan kata sandi default. Demi keamanan server Anda, segera perbarui kata sandi di bagian <strong>Ubah Kata Sandi</strong> di bawah ini.
        </div>

        <form id="profileForm" class="auth-form">
          <label class="auth-field">
            <span>Nickname</span>
            <input type="text" id="profNicknameInput" minlength="2" maxlength="24" required />
          </label>

          <div class="auth-field">
            <span>Pilih Avatar</span>
            <div class="avatar-picker-grid" id="avatarPickerGrid">
              ${AVATAR_OPTIONS.map((em) => `<button type="button" class="avatar-pick-btn" data-emoji="${em}">${em}</button>`).join('')}
            </div>
          </div>

          <label class="auth-field">
            <span>Bio Singkat (opsional)</span>
            <textarea id="profBioInput" rows="2" maxlength="160" placeholder="Target JLPT N5 bulan ini!"></textarea>
          </label>

          <div class="auth-field">
            <span>Paket Membership</span>
            <div class="membership-tier-cards">
              <button type="button" class="tier-option-card" data-tier="free" id="tierBtnFree">
                <strong>🌱 Free</strong>
                <small>Drill harian, SRS, &amp; Leaderboard publik</small>
              </button>
              <button type="button" class="tier-option-card" data-tier="pro" id="tierBtnPro">
                <strong>⭐ Pro</strong>
                <small>Badge Pro, prioritas sinkronisasi &amp; analitik lanjutan</small>
              </button>
            </div>
          </div>

          <div id="profileFeedback" class="auth-feedback" hidden></div>

          <div class="profile-actions-row">
            <button type="submit" class="btn btn-primary" style="flex:1;justify-content:center;" id="btnSaveProfile">Simpan Profil</button>
            <button type="button" class="btn btn-secondary" id="btnLogoutAccount">Keluar</button>
          </div>
        </form>

        <hr style="border:none;border-top:1px solid var(--border-subtle);margin:1.15rem 0;" />

        <form id="changePasswordForm" class="auth-form">
          <h3 style="margin:0;font-size:0.95rem;">🔑 Ubah Kata Sandi</h3>
          <label class="auth-field">
            <span>Kata Sandi Saat Ini</span>
            <input type="password" id="currentPasswordInput" required autocomplete="current-password" placeholder="Masukkan kata sandi saat ini..." />
          </label>
          <label class="auth-field">
            <span>Kata Sandi Baru (minimal 6 karakter)</span>
            <input type="password" id="newPasswordInput" minlength="6" maxlength="128" required autocomplete="new-password" placeholder="Buat kata sandi baru yang kuat..." />
          </label>
          <div id="changePasswordFeedback" class="auth-feedback" hidden></div>
          <button type="submit" class="btn btn-secondary btn-full" id="btnChangePassword">Perbarui Kata Sandi</button>
        </form>
      </div>
    </div>
  `;

  document.body.appendChild(wrapper);
  return true;
}
