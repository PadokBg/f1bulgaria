/**
 * The skies of the volume clouds, as data: one record per kind of day.
 * circuits.js names one in look.clouds.volume; the field's numbers are
 * described in cloudField.js (CloudMood), the light's here:
 *
 *   sun, ambient   linear light on the clouds, from the sun's side and from the sky (scene units, before exposure)
 *   cover          (cloudField.js) may pass 1: then the ceiling closes and only the weather map's lowest places stay open
 *   under          share of the sky's light that reaches a flat underside
 *   phase          two lobes of the scattering: forward, backward, share of the backward one
 *   scatter        light and opacity kept per order of repeated scattering
 *   haze           metres of air after which a cloud has faded by 63 % into the horizon
 *   horizon,zenith the clear air behind the clouds: at the edge of the land and overhead
 *   rise           how fast the one turns into the other upwards
 *   clear          share of the photographed sky that this air replaces, 0..1
 *   glow, disc     the brightness of the air around the sun, and of the sun itself
 *   streaks        [share of the high streaks, metres of one repeat, height, turn in rad]
 *   deck           [share, metres of one repeat, height] of a second, flat grey layer above: darker and lighter fields
 *   drift          m/s along look.wind
 *   tv             how far the clouds pale towards the air behind them while a television camera is on, 0..1 (left out: 0.8)
 *   shade          the clouds' share in the soft shade on the land, 0..1
 */
export const CLOUD_MOODS = Object.freeze({
    // The Ardennes under a broken grey ceiling: lighter gaps, dark bellies.
    ceiling: {
        base: 720, thick: 600, cover: 1.2, soft: 0.75, tall: [0.55, 1], rim: 0.35, foot: 0.12, tile: [2600, 560, 190, 15000],
        mid: 0.6, erode: [0.31, 0.16], density: 0.02, fill: 0.22, seedShift: 0.61,
        sun: [0.62, 0.61, 0.59], ambient: [0.6, 0.66, 0.76], under: 0.4, phase: [0.6, -0.15, 0.5], scatter: [0.6, 0.4],
        haze: 10000, horizon: [0.6, 0.65, 0.72], zenith: [0.86, 0.92, 1.04], rise: 4.5, clear: 1, glow: 0.02, disc: 0,
        streaks: [0, 42000, 7000, 0], deck: [0.35, 24000, 3000], drift: 9, shade: 1,
    },
    // A sunny afternoon: fair-weather cumulus, blue between them, a few high streaks.
    cumulus: {
        base: 1050, thick: 1500, cover: 0.55, soft: 0.42, tall: [0.35, 1], rim: 0.1, foot: 0.06, tile: [2900, 560, 180, 15000],
        mid: 0.53, erode: [0.27, 0.18], density: 0.06, fill: 0, seedShift: 0.42,
        sun: [1.9, 1.72, 1.45], ambient: [0.55, 0.66, 0.86], under: 0.32, phase: [0.75, -0.25, 0.5], scatter: [0.6, 0.4],
        haze: 16000, horizon: [0.62, 0.72, 0.86], zenith: [0.12, 0.3, 0.7], rise: 4.5, clear: 1, glow: 0.035, disc: 9,
        streaks: [0.5, 42000, 7000, 0.6], deck: [0, 24000, 3000], drift: 5, shade: 1,
    },
});
