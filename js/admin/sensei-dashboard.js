// @ts-check
/**
 * Sensei Admin Dashboard view module (overview analytics, student list, detail modal, role/verify actions).
 */
import { apiGet, apiPost } from '../core/api.js';

/**
 * @param {any} str
 * @returns {string}
 */
function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Show or hide the Sensei Admin navigation tab based on current user role.
 * @param {any} user
 */
export function updateAdminTabVisibility(user) {
  const adminBtn = document.getElementById('navTabAdmin');
  if (!adminBtn) return;
  const isStaff = !!(user && (user.role === 'admin' || user.role === 'teacher'));
  adminBtn.style.display = isStaff ? '' : 'none';
}

/**
 * Bind refresh button, debounced search input, and student detail modal close controls.
 * @param {{ onRefresh: () => void, onSearch: (query: string) => void }} callbacks
 */
export function bindAdminControls({ onRefresh, onSearch }) {
  document.getElementById('btnRefreshAdminData')?.addEventListener('click', () => {
    onRefresh();
  });

  const searchInput = /** @type {HTMLInputElement | null} */ (document.getElementById('adminStudentSearch'));
  /** @type {ReturnType<typeof setTimeout> | null} */
  let searchTimeout = null;
  searchInput?.addEventListener('input', (e) => {
    if (searchTimeout) clearTimeout(searchTimeout);
    const val = /** @type {HTMLInputElement} */ (e.target).value.trim();
    searchTimeout = setTimeout(() => {
      onSearch(val);
    }, 300);
  });

  const detailModal = /** @type {HTMLDialogElement | null} */ (document.getElementById('adminStudentDetailModal'));
  document.getElementById('btnCloseAdminDetailModal')?.addEventListener('click', () => {
    if (detailModal) detailModal.close();
  });
  document.getElementById('btnCloseAdminDetailBtn')?.addEventListener('click', () => {
    if (detailModal) detailModal.close();
  });
}

/**
 * Fetch and populate top-level Sensei overview metrics.
 */
export async function loadAdminOverview() {
  const res = await apiGet('/api/admin/overview');
  if (!res.ok || !res.data?.overview) return;
  const { overview } = res.data;

  /** @param {string} id @param {string} val */
  const setVal = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  };

  setVal('adminStatTotalUsers', (overview.totalUsers || 0).toLocaleString('id-ID'));
  setVal('adminStatVerifiedStudents', (overview.verifiedStudents || 0).toLocaleString('id-ID'));
  setVal('adminStatActiveWeekly', (overview.activeStudentsWeekly || 0).toLocaleString('id-ID'));
  setVal('adminStatTotalDrillMinutes', `${(overview.totalDrillMinutesWeekly || 0).toLocaleString('id-ID')} mnt`);
  setVal('adminStatCardsMastered', (overview.totalCardsMastered || 0).toLocaleString('id-ID'));
}

/**
 * Fetch and render the Sensei student table with row actions.
 * @param {{
 *   currentUserId: string | null,
 *   currentUserRole?: string | null,
 *   search?: string,
 *   onInspect: (studentId: string) => void,
 *   onAction: (studentId: string, action: string, payload?: any) => Promise<void>
 * }} opts
 */
export async function loadAdminStudents({ currentUserId, currentUserRole = 'student', search = '', onInspect, onAction }) {
  const tbody = document.getElementById('adminStudentsTableBody');
  const countLabel = document.getElementById('adminStudentCountLabel');
  if (!tbody) return;

  tbody.innerHTML = `<tr><td colspan="7" class="lb-empty-state">Memuat data siswa...</td></tr>`;

  const url = `/api/admin/students?limit=100${search ? `&search=${encodeURIComponent(search)}` : ''}`;
  const res = await apiGet(url);
  if (!res.ok || !res.data) {
    tbody.innerHTML = `
      <tr>
        <td colspan="7" class="lb-empty-state">
          Gagal memuat data siswa: ${escapeHtml(res.error || 'Error')}
        </td>
      </tr>
    `;
    return;
  }

  const { students = [], total = 0 } = res.data;
  if (countLabel) {
    countLabel.textContent = `Menampilkan ${students.length} dari ${total} pengguna terdaftar`;
  }

  if (students.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="7" class="lb-empty-state">
          ${search ? 'Tidak ada siswa yang cocok dengan pencarian.' : 'Belum ada siswa terdaftar.'}
        </td>
      </tr>
    `;
    return;
  }

  const isViewerAdmin = currentUserRole === 'admin';
  tbody.innerHTML = students.map((s) => {
    const isSelf = s.id === currentUserId;
    const roleBadge = s.role === 'admin'
      ? `<span class="admin-role-badge admin">👑 Admin</span>`
      : s.role === 'teacher'
        ? `<span class="admin-role-badge teacher">🎓 Guru (Sensei)</span>`
        : `<span class="admin-role-badge student">Murid</span>`;

    const verifyPill = s.is_verified
      ? `<span class="admin-status-pill verified">✓ Terverifikasi</span>`
      : `<span class="admin-status-pill unverified">⏳ Belum Aktif</span>`;

    const emailCell = s.email
      ? `<code>${escapeHtml(s.email)}</code>`
      : `<span style="color:var(--text-muted);font-size:0.82rem;">🔒 Privat</span>`;

    const nextRole = s.role === 'student' ? 'teacher' : s.role === 'teacher' ? 'admin' : 'student';
    const nextRoleLabel = nextRole === 'teacher'
      ? 'Jadikan Guru'
      : nextRole === 'admin'
        ? 'Jadikan Admin'
        : 'Jadikan Murid';

    return `
      <tr data-student-id="${escapeHtml(s.id)}">
        <td>
          <div class="lb-user-cell">
            <span>${escapeHtml(s.avatar_emoji || '🌸')}</span>
            <strong>${escapeHtml(s.nickname)}</strong>
            ${isSelf ? '<span class="auth-role-badge">ANDA</span>' : ''}
          </div>
        </td>
        <td>${emailCell}</td>
        <td>${roleBadge}</td>
        <td>${verifyPill}</td>
        <td>Lv. ${s.level || 1} • <strong>${(s.xp || 0).toLocaleString('id-ID')} XP</strong></td>
        <td>${s.mastered_cards || s.mastered_cards_count || 0} kartu • ${s.weekly_minutes || 0} mnt/mgg</td>
        <td>
          <div class="admin-btn-group">
            <button type="button" class="admin-action-btn btn-inspect-student" title="Lihat kartu lemah & progres detail">🔍 Detail</button>
            ${!s.is_verified ? `
              <button type="button" class="admin-action-btn btn-verify-student" title="Verifikasi akun secara manual">✓ Aktifkan</button>
            ` : ''}
            ${isViewerAdmin && !isSelf ? `
              <button type="button" class="admin-action-btn ${s.role === 'admin' ? '' : 'promote'} btn-toggle-role" data-next-role="${nextRole}">
                ${nextRoleLabel}
              </button>
            ` : ''}
          </div>
        </td>
      </tr>
    `;
  }).join('');

  tbody.querySelectorAll('.btn-inspect-student').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      const tr = /** @type {HTMLElement} */ (e.target).closest('tr');
      const studentId = tr?.dataset?.studentId;
      if (studentId) onInspect(studentId);
    });
  });

  tbody.querySelectorAll('.btn-verify-student').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      const tr = /** @type {HTMLElement} */ (e.target).closest('tr');
      const studentId = tr?.dataset?.studentId;
      if (studentId && confirm('Verifikasi & aktifkan akun siswa ini sekarang?')) {
        await onAction(studentId, 'verify_manual');
      }
    });
  });

  tbody.querySelectorAll('.btn-toggle-role').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      const targetBtn = /** @type {HTMLElement} */ (btn);
      const tr = /** @type {HTMLElement} */ (e.target).closest('tr');
      const studentId = tr?.dataset?.studentId;
      const newRole = targetBtn.dataset.nextRole || 'student';
      const roleLabels = { admin: 'Admin', teacher: 'Guru (Sensei)', student: 'Murid' };
      const promptMsg = `Ubah peran pengguna ini menjadi ${roleLabels[newRole] || newRole}?`;
      if (studentId && confirm(promptMsg)) {
        await onAction(studentId, 'change_role', { role: newRole });
      }
    });
  });
}

/**
 * Open the Sensei student detail modal for a given student ID.
 * @param {string} studentId
 */
export async function inspectStudentDetail(studentId) {
  const modal = /** @type {HTMLDialogElement | null} */ (document.getElementById('adminStudentDetailModal'));
  if (!modal) return;

  const res = await apiGet(`/api/admin/students/${encodeURIComponent(studentId)}/detail`);
  if (!res.ok || !res.data?.student) {
    alert('Gagal mengambil detail siswa.');
    return;
  }

  const data = res.data;
  const student = data.student;

  const avatarEl = document.getElementById('adminDetailAvatarBadge');
  const nickEl = document.getElementById('adminDetailNickname');
  const emailEl = document.getElementById('adminDetailEmail');
  if (avatarEl) avatarEl.textContent = student.avatar_emoji || '🌸';
  if (nickEl) nickEl.textContent = `${student.nickname} (${(student.role || 'student').toUpperCase()})`;
  if (emailEl) emailEl.textContent = student.email || '🔒 Email Privat';

  const p = data.progress || {};
  const cardsList = data.cardsList || [];
  const grid = document.getElementById('adminDetailStatsGrid');
  if (grid) {
    grid.innerHTML = `
      <div class="student-detail-box">
        <strong>Level &amp; XP</strong>
        <span style="font-size:1.15rem;font-weight:700;">Lv. ${p.level || 1} • ${(p.xp || 0).toLocaleString('id-ID')} XP</span>
      </div>
      <div class="student-detail-box">
        <strong>Daily Streak</strong>
        <span style="font-size:1.15rem;font-weight:700;">🔥 ${p.streakDays || 0} Hari</span>
      </div>
      <div class="student-detail-box">
        <strong>Total Kartu Aktif</strong>
        <span style="font-size:1.15rem;font-weight:700;">🗂️ ${cardsList.length} Kartu</span>
      </div>
      <div class="student-detail-box">
        <strong>Latihan Minggu Ini</strong>
        <span style="font-size:1.15rem;font-weight:700;">⏱️ ${p.weeklyMinutes || 0} Menit</span>
      </div>
    `;
  }

  const stages = {
    mastered: cardsList.filter((c) => c.stage === 'mastered').length,
    learning: cardsList.filter((c) => c.stage === 'learning').length,
    weak: cardsList.filter((c) => c.stage === 'relearning' || (c.wrong || 0) > 1).length
  };
  const stageRow = document.getElementById('adminDetailStageBreakdown');
  if (stageRow) {
    stageRow.innerHTML = `
      <span class="stage-badge mastered">✓ Dikuasai: ${stages.mastered} kartu</span>
      <span class="stage-badge learning">📖 Sedang Dipelajari: ${stages.learning} kartu</span>
      <span class="stage-badge weak">⚠️ Perlu Latihan: ${stages.weak} kartu</span>
    `;
  }

  const weakList = document.getElementById('adminDetailWeakList');
  if (weakList) {
    const weakItems = cardsList.filter((c) => (c.wrong || 0) > 0).slice(0, 15).map((c) => ({
      cardId: c.card_id,
      lapses: c.wrong,
      accuracy: Math.round(((c.correct || 0) / Math.max(1, (c.correct || 0) + (c.wrong || 0))) * 100)
    }));
    if (weakItems.length === 0) {
      weakList.innerHTML = `<span style="color:var(--text-muted);">Tidak ada kata lemah yang tercatat (semua kartu akurat atau belum pernah salah).</span>`;
    } else {
      weakList.innerHTML = `
        <ul style="margin:0;padding-left:1.2rem;">
          ${weakItems.map((w) => `
            <li><strong>${escapeHtml(w.cardId)}</strong> — Salah: ${w.lapses}x (Akurasi: ${w.accuracy}%)</li>
          `).join('')}
        </ul>
      `;
    }
  }

  modal.showModal();
}

/**
 * Execute an admin student management action (verify_now, change_role, etc.).
 * @param {string} studentId
 * @param {string} action
 * @param {Record<string, any>} [payload]
 * @returns {Promise<boolean>}
 */
export async function performAdminStudentAction(studentId, action, payload = {}) {
  const res = await apiPost(`/api/admin/students/${encodeURIComponent(studentId)}/action`, { action, ...payload });
  if (!res.ok) {
    alert(res.error || 'Aksi gagal.');
    return false;
  }
  return true;
}
