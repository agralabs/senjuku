// @ts-check
/**
 * Deterministic rule-based AI Study Advisor fallback (used when GEMINI_API_KEY is absent or upstream fails).
 */
import { validateAndSanitizeAdvice, countAdviceWords } from './guardrails.js';

/**
 * Build data-grounded coaching bullets deterministically from learner analytics context.
 * @param {any} ctx
 * @param {string} [locale]
 */
export function buildRuleBasedAdvice(ctx, locale = 'id') {
  const isEn = locale === 'en';
  const { overview, strengths, weaknesses, timing } = ctx;

  let bestStudyWindow;
  if (timing.hasEnoughTimingData && timing.bestAccuracyWindow) {
    bestStudyWindow = timing.bestAccuracyWindow;
  } else if (timing.peakAccessWindow) {
    bestStudyWindow = timing.peakAccessWindow;
  } else {
    bestStudyWindow = isEn ? 'Morning (05:00–11:59)' : 'Pagi (05:00–11:59)';
  }

  const bullets = [];

  // 1. Strength bullet
  const topCat = strengths.topCategories[0];
  const topLesson = strengths.topLessons[0];
  if (topCat) {
    bullets.push({
      category: 'strength',
      text: isEn
        ? `Your strongest momentum right now is in ${topCat.label}, where you have practiced ${topCat.cards} cards at ${topCat.accuracyPct}% accuracy while reaching Level ${overview.level} (${overview.masteryBreakdown.mastered} cards fully mastered). Keep building on this foundation so these readings turn into effortless reflexes.`
        : `Kemajuan terbaik Anda saat ini ada di kategori ${topCat.label}, dengan ${topCat.cards} kartu yang sudah dilatih pada akurasi ${topCat.accuracyPct}% hingga mencapai Level ${overview.level} (${overview.masteryBreakdown.mastered} kartu dikuasai penuh). Pertahankan ritme ini agar pengenalan bacaannya makin otomatis.`
    });
  } else if (topLesson) {
    bullets.push({
      category: 'strength',
      text: isEn
        ? `You are building solid traction in Lesson ${topLesson.lesson} with ${topLesson.accuracyPct}% accuracy across ${overview.totalCardsPracticed} practiced cards, supported by a ${overview.streakDays}-day streak. Steady daily exposure like this is what locks kana and kanji into long-term memory.`
        : `Anda mulai membangun pondasi yang kuat di Bab ${topLesson.lesson} dengan akurasi ${topLesson.accuracyPct}% dari ${overview.totalCardsPracticed} kartu terlatih, didukung streak ${overview.streakDays} hari. Latihan singkat yang konsisten seperti ini sangat efektif untuk memori jangka panjang.`
    });
  } else {
    const accStr = overview.overallAccuracyPct !== null ? `${overview.overallAccuracyPct}%` : '0%';
    bullets.push({
      category: 'strength',
      text: isEn
        ? `You have already laid an active study base with ${overview.totalCardsPracticed} practiced cards (${accStr} overall accuracy) and ${overview.xp} XP at Level ${overview.level}. Every review session from here will sharpen recognition speed noticeably.`
        : `Anda sudah membangun fondasi belajar yang aktif lewat ${overview.totalCardsPracticed} kartu terlatih (akurasi total ${accStr}) dan ${overview.xp} XP di Level ${overview.level}. Setiap sesi ulasan berikutnya akan membuat refleks membaca Anda terasa jauh lebih lancar.`
    });
  }

  // 2. Weakness bullet
  const topWeakItem = weaknesses.topStrugglingItems[0];
  const lowCat = weaknesses.lowestCategory;
  if (topWeakItem) {
    const secondWeak = weaknesses.topStrugglingItems[1];
    const itemsList = secondWeak
      ? `${topWeakItem.term} (${topWeakItem.wrong}×) and ${secondWeak.term} (${secondWeak.wrong}×)`
      : `${topWeakItem.term} (${topWeakItem.wrong}×, ${topWeakItem.accuracyPct}%)`;
    const itemsListId = secondWeak
      ? `${topWeakItem.term} (${topWeakItem.wrong}×) dan ${secondWeak.term} (${secondWeak.wrong}×)`
      : `${topWeakItem.term} (${topWeakItem.wrong}×, akurasi ${topWeakItem.accuracyPct}%)`;
    bullets.push({
      category: 'weakness',
      text: isEn
        ? `Your biggest opportunity for quick score gains is ${lowCat ? `${lowCat.label} (${lowCat.accuracyPct}% accuracy)` : 'your frequently missed cards'}, especially terms like ${itemsList}. Spending a few focused minutes on these in Weakness Focus will quickly turn repeated slips into reliable wins.`
        : `Peluang tercepat untuk menaikkan skor Anda ada di ${lowCat ? `${lowCat.label} (akurasi ${lowCat.accuracyPct}%)` : 'kartu yang masih sering keliru'}, terutama kosakata seperti ${itemsListId}. Melatihnya secara terfokus di tab Perbaiki Skor Saya akan cepat mengubah kesalahan berulang menjadi hafalan yang mantap.`
    });
  } else if (weaknesses.activeBlockBottleneck) {
    const bn = weaknesses.activeBlockBottleneck;
    bullets.push({
      category: 'weakness',
      text: isEn
        ? `In ${bn.blockRange}, you still have ${bn.remainingCloze} Cloze Sentence items left (${bn.clozePracticed} of ${bn.clozeTotal} completed). Clearing these contextual sentences is the final step to unlocking full mastery for this block.`
        : `Pada blok ${bn.blockRange}, masih ada ${bn.remainingCloze} soal Kalimat Rumpang yang belum tuntas (${bn.clozePracticed} dari ${bn.clozeTotal} selesai). Menuntaskan soal konteks kalimat ini adalah kunci terakhir untuk meraih penguasaan penuh di blok tersebut.`
    });
  } else {
    bullets.push({
      category: 'weakness',
      text: isEn
        ? `You currently have ${overview.dueCardsCount} SRS cards waiting for review, with ${overview.weeklyMinutes} minutes logged this week (${overview.daysMet15mGoalLast7d}/7 days meeting your 20-minute goal). Clearing overdue reviews promptly prevents memory fade.`
        : `Saat ini ada ${overview.dueCardsCount} kartu SRS yang sudah jatuh tempo untuk diulas, dengan total ${overview.weeklyMinutes} menit belajar minggu ini (${overview.daysMet15mGoalLast7d}/7 hari memenuhi target 20 menit). Mengulas kartu jatuh tempo tepat waktu menjaga ingatan tetap tajam.`
    });
  }

  // 3. Timing bullet
  if (timing.hasEnoughTimingData && timing.peakAccessWindow && timing.bestAccuracyWindow) {
    bullets.push({
      category: 'timing',
      text: isEn
        ? `Your study logs show you open the app most often during ${timing.peakAccessWindow}, while your sharpest accuracy (${timing.bestAccuracyPct}%) consistently happens in ${timing.bestAccuracyWindow}. Try reserving ${timing.bestAccuracyWindow} for tougher quizzes and using other windows for light flashcard reviews.`
        : `Log belajar Anda menunjukkan frekuensi akses tertinggi terjadi pada ${timing.peakAccessWindow}, sementara akurasi paling tajam (${timing.bestAccuracyPct}%) muncul di ${timing.bestAccuracyWindow}. Manfaatkan jam ${timing.bestAccuracyWindow} untuk kuis yang lebih menantang, dan gunakan waktu lain untuk flashcard santai.`
    });
  } else if (timing.loggedEventsCount > 0 && timing.peakAccessWindow) {
    bullets.push({
      category: 'timing',
      text: isEn
        ? `So far you have logged ${timing.loggedSessionsCount} completed drill sessions, with most activity taking place in ${timing.peakAccessWindow}. Once you finish 3 or more sessions across different times of day, we can pinpoint the exact window where your reading accuracy peaks.`
        : `Sejauh ini tercatat ${timing.loggedSessionsCount} sesi drill selesai dengan aktivitas terbanyak pada ${timing.peakAccessWindow}. Setelah Anda menyelesaikan minimal 3 sesi di beberapa waktu berbeda, pola jam belajar dengan akurasi terbaik akan terlihat jauh lebih jelas.`
    });
  } else {
    bullets.push({
      category: 'timing',
      text: isEn
        ? `Because only ${timing.loggedSessionsCount} timed drill sessions are recorded so far, there is not yet enough data to compare hourly accuracy. Anchoring a simple 20-minute routine during ${bestStudyWindow} is a great way to build natural consistency.`
        : `Karena baru tercatat ${timing.loggedSessionsCount} sesi drill, data waktu belum cukup untuk membandingkan akurasi per jam. Mengunci jadwal santai selama 20 menit pada ${bestStudyWindow} adalah cara terbaik untuk mulai membentuk kebiasaan belajar.`
    });
  }

  // 4. Action bullet
  bullets.push({
    category: 'action',
    text: isEn
      ? `For your next session, jump into a 20-minute Daily Drill to clear ${Math.min(overview.dueCardsCount || 10, 15)} due cards and warm up with audio playback before switching to quiz mode (${overview.daysMet15mGoalLast7d}/7 daily goals met this week).`
      : `Untuk sesi berikutnya, buka Daily Drill selama 20 menit guna menuntaskan ${Math.min(overview.dueCardsCount || 10, 15)} kartu jatuh tempo, lalu manfaatkan pemutaran audio sebagai pemanasan sebelum masuk ke mode kuis (${overview.daysMet15mGoalLast7d}/7 target harian tercapai minggu ini).`
  });

  const validated = validateAndSanitizeAdvice({ bestStudyWindow, bullets }, locale);
  if (validated.valid) {
    return validated.advice;
  }
  return {
    bestStudyWindow,
    bullets: bullets.slice(0, 3),
    wordCount: countAdviceWords({ bestStudyWindow, bullets: bullets.slice(0, 3) }),
    locale: isEn ? 'en' : 'id'
  };
}
