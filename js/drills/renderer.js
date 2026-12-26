// @ts-check
/**
 * DOM rendering helpers for the Drill HUD (timer ring, combo/XP/progress stats).
 */

/**
 * Update the countdown clock text and circular SVG ring strokeDashoffset.
 * @param {{ timerDisplay?: HTMLElement | null, timerRing?: SVGCircleElement | HTMLElement | null }} elements
 * @param {number} timerSeconds
 * @param {number} initialSeconds
 */
export function updateTimerDisplay(elements, timerSeconds, initialSeconds) {
  if (!elements.timerDisplay) return;
  const clamped = Math.max(0, timerSeconds);
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  elements.timerDisplay.textContent = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;

  if (elements.timerRing) {
    const percent = initialSeconds > 0 ? (timerSeconds / initialSeconds) : 0;
    const circumference = 2 * Math.PI * 44; // r=44
    elements.timerRing.style.strokeDashoffset = String((1 - percent) * circumference);
  }
}

/**
 * Update the active drill HUD counters (combo, XP, question counter, active lessons label).
 * @param {{
 *   comboDisplay?: HTMLElement | null,
 *   xpDisplay?: HTMLElement | null,
 *   progressCount?: HTMLElement | null
 * }} elements
 * @param {{
 *   sessionType: string,
 *   combo: number,
 *   xpEarned: number,
 *   currentIndex: number,
 *   queueLength: number,
 *   selectedLessons: any[]
 * }} state
 */
export function updateStatsDisplay(elements, state) {
  if (state.sessionType === 'learning') {
    if (elements.comboDisplay) {
      elements.comboDisplay.textContent = '💡 Belajar';
      elements.comboDisplay.classList.remove('active');
      const comboWrap = elements.comboDisplay.closest('.hud-combo-wrap');
      const label = comboWrap?.querySelector('.combo-label');
      if (label) label.textContent = 'Mode:';
    }
    if (elements.xpDisplay) {
      elements.xpDisplay.textContent = `+${state.xpEarned} XP`;
    }
    if (elements.progressCount) {
      elements.progressCount.textContent = `Kartu ${state.currentIndex + 1} / ${state.queueLength}`;
    }
  } else {
    if (elements.comboDisplay) {
      elements.comboDisplay.textContent = `${state.combo}x`;
      elements.comboDisplay.classList.toggle('active', state.combo >= 3);
      const comboWrap = elements.comboDisplay.closest('.hud-combo-wrap');
      const label = comboWrap?.querySelector('.combo-label');
      if (label) label.textContent = 'Combo:';
    }
    if (elements.xpDisplay) {
      elements.xpDisplay.textContent = `+${state.xpEarned} XP`;
    }
    if (elements.progressCount) {
      const displayIdx = Math.min(state.currentIndex + 1, state.queueLength);
      elements.progressCount.textContent = `Soal ${displayIdx} / ${state.queueLength}`;
    }
  }

  if (typeof document !== 'undefined') {
    const lessonInfo = document.getElementById('drillActiveLessonInfo');
    if (lessonInfo) {
      const isAll = state.selectedLessons.includes('all') || state.selectedLessons.length >= 14 || state.selectedLessons.length === 0;
      if (isAll) {
        lessonInfo.textContent = 'Bab 1-14';
      } else if (state.selectedLessons.length === 1) {
        lessonInfo.textContent = `Bab ${state.selectedLessons[0]}`;
      } else {
        lessonInfo.textContent = `Bab ${state.selectedLessons.join(', ')}`;
      }
    }
  }
}
