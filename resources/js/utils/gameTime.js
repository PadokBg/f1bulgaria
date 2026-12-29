/**
 * A game time in milliseconds as the timing screens show it: „2:43.075".
 * Shared by every place that promotes the game (home teaser, race page,
 * the card after a prediction, the Tsolov page).
 *
 * @param {number} ms
 * @returns {string}
 */
export function formatGameMs(ms) {
    if (!Number.isFinite(ms) || ms < 0) {
        return '—';
    }

    const whole = Math.round(ms);
    const minutes = Math.floor(whole / 60000);
    const seconds = ((whole % 60000) / 1000).toFixed(3).padStart(6, '0');

    return `${minutes}:${seconds}`;
}
