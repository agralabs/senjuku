// @ts-check
/**
 * Privacy-safe Papan Peringkat (Leaderboard) view module.
 */
import { apiGet } from '../core/api.js';
import { renderBadgeIconsHtml, renderScoreGuideCardHtml, bindScoreGuideToggle } from '../progression.js';

/**
 * Escape HTML special characters safely.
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
 * Bind period filter buttons and interactive score guide toggle.
 * @param {{ onPeriodChange: (period: 'all' | 'week') => void }} opts
 */
export function bindLeaderboardControls({ onPeriodChange }) {
  document.getElementById('lbFilterAll')?.addEventListener('click', () => {
    onPeriodChange('all');
  });
  document.getElementById('lbFilterWeek')?.addEventListener('click', () => {
    onPeriodChange('week');
  });

  const guideSlot = document.getElementById('lbScoreGuideSlot');
  if (guideSlot && !guideSlot.dataset.rendered) {
    guideSlot.dataset.rendered = '1';
    guideSlot.innerHTML = renderScoreGuideCardHtml('lbScoreGuideCard');
    bindScoreGuideToggle(
      document.getElementById('btnLbScoreGuide'),
      document.getElementById('lbScoreGuideCard')
    );
  }
}

/**
 * Update active state on period filter buttons.
 * @param {'all' | 'week'} period
 */
export function updateLeaderboardFilterUI(period) {
  document.getElementById('lbFilterAll')?.classList.toggle('active', period === 'all');
  document.getElementById('lbFilterWeek')?.classList.toggle('active', period === 'week');
}

/**
 * Fetch and render the leaderboard table.
 * @param {{
 *   period: 'all' | 'week',
 *   beforeLoad?: () => Promise<void>
 * }} opts
 */
export async function loadLeaderboardView({ period, beforeLoad }) {
  const tbody = document.getElementById('leaderboardTableBody');
  if (!tbody) return;

  tbody.innerHTML = `<tr><td colspan="7" class="lb-empty-state">Memuat papan peringkat...</td></tr>`;

  if (beforeLoad) {
    await beforeLoad();
  }

  const res = await apiGet(`/api/leaderboard?period=${encodeURIComponent(period)}`);
  if (!res.ok || !res.data) {
    tbody.innerHTML = `
      <tr>
        <td colspan="7" class="lb-empty-state">
          Papan peringkat membutuhkan server lokal aktif (<code>node server.js</code>).
        </td>
      </tr>
    `;
    return;
  }

  const entries = res.data.entries || [];
  if (entries.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="7" class="lb-empty-state">
          Belum ada peserta terdaftar di papan peringkat. Daftar sekarang untuk menjadi #1! 🏆
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = entries.map((entry) => {
    const medal = entry.rank === 1 ? '🥇' : entry.rank === 2 ? '🥈' : entry.rank === 3 ? '🥉' : `#${entry.rank}`;
    const tierBadge = entry.membershipTier === 'pro' ? `<span class="auth-tier-badge pro">PRO</span>` : '';
    const meTag = entry.isCurrentUser ? `<span class="auth-role-badge">ANDA</span>` : '';
    const badgesHtml = renderBadgeIconsHtml(entry.badges || []);
    const totalScore = Number(entry.totalScore || 0);
    const maxTotalScore = Number(entry.maxTotalScore || 2500);
    return `
      <tr class="${entry.isCurrentUser ? 'is-me' : ''}">
        <td class="lb-rank-cell">${medal}</td>
        <td>
          <div class="lb-user-cell">
            <span>${escapeHtml(entry.avatarEmoji || '🌸')}</span>
            <span>${escapeHtml(entry.nickname)}</span>
            ${tierBadge}
            ${meTag}
          </div>
          ${badgesHtml}
        </td>
        <td class="lb-score-cell">
          <strong>🏆 ${totalScore.toLocaleString('id-ID')}</strong>
          <span class="lb-score-max">/ ${maxTotalScore.toLocaleString('id-ID')}</span>
        </td>
        <td>Lv. ${entry.level}</td>
        <td><strong>${entry.xp.toLocaleString('id-ID')} XP</strong></td>
        <td>🔥 ${entry.streakDays} hr</td>
        <td>${entry.masteredCardsCount} kartu • ${entry.weeklyMinutes} mnt</td>
      </tr>
    `;
  }).join('');
}
