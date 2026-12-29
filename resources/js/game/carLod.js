import { LOD_REF_FOV_V } from './carDescriptors.js';

/**
 * Car LOD selection (ultra U2, lead decision D4; car wave 4): pure, no three.js.
 *
 * The metric is P26's projected effective distance (spec §6.2): a car d m
 * away seen through a vertical FOV fovV covers as many pixels as a car
 * d·tan(fovV/2)/tan(refFovV/2) m away through the reference FOV. It reads
 * no pixel count, so neither the resolution governor's renderScale nor the
 * DPR can move a switch (a governor step would otherwise pop LODs).
 *
 * A table lists the distance each level after the first starts at,
 * ascending (carDescriptors `lods.desktop` / `lods.phone` /
 * `lods.phoneSubject`). Hysteresis as three's THREE.LOD: a level already
 * reached keeps itself until the car is `hysteresis` closer than its
 * threshold, so a car sitting on a switch never flickers. Heroes (raceLife)
 * stay one level finer out to twice the distance: every threshold stretches
 * by 1 + heroWeight.
 *
 * Which table a car uses (car wave 4, plan W4-7, errata E26):
 *   - rivals: `desktop` [15, 80] (LOD0 / LOD1 / LOD2), on phones `phone`
 *     [0, 60] (never LOD0: their level 0 is LOD1);
 *   - the player: desktop draws LOD0 only (no table); on a phone, onboard is
 *     LOD0, the chase view `phone`, and the one car a TV / replay / attract
 *     shot is framed on `phoneSubject` [15, 60] (LOD0 under 15 m, so the
 *     marks and the number, which live on LOD0 only, read in those shots).
 */

const DEG = Math.PI / 180;
const REF_TAN = Math.tan((LOD_REF_FOV_V * DEG) / 2);

/**
 * @param {number} distance  m
 * @param {number} fovV  The camera's vertical FOV (degrees)
 * @param {number} [refFovV]  The table's reference FOV (degrees)
 * @returns {number} The distance at which the car would cover as many pixels through refFovV
 */
export function effectiveDistance(distance, fovV, refFovV = LOD_REF_FOV_V) {
    const reference = refFovV === LOD_REF_FOV_V ? REF_TAN : Math.tan((refFovV * DEG) / 2);
    return (distance * Math.tan((fovV * DEG) / 2)) / reference;
}

/**
 * The level for a car at effective distance `dEff`.
 *
 * @param {number} dEff  m (effectiveDistance, or the plain distance for a 'distance' table)
 * @param {number} current  The level shown now
 * @param {ReadonlyArray<number>} table  Ascending start distances of levels 1…n
 * @param {number} [heroWeight]  0..1: thresholds × (1 + heroWeight)
 * @param {number} [hysteresis]  Share a reached threshold backs off by (THREE.LOD's `hysteresis`)
 * @returns {number} 0…table.length
 */
export function selectLod(dEff, current, table, heroWeight = 0, hysteresis = 0.1) {
    const stretch = 1 + (heroWeight > 0 ? (heroWeight < 1 ? heroWeight : 1) : 0);
    let level = 0;
    for (let k = 0; k < table.length; k++) {
        let threshold = table[k] * stretch;
        if (current > k) {
            threshold -= threshold * hysteresis;
        }
        if (dEff >= threshold) {
            level = k + 1;
        } else {
            break;
        }
    }
    return level;
}

/**
 * The table the player's car switches on outside the cockpit (onboard it is
 * always level 0): on a phone the TV / replay / attract subject's
 * `phoneSubject`, else `phone`; a desktop rig (which normally carries no
 * levels at all) the `desktop` table. A descriptor set without
 * `phoneSubject` (an older export) lends `phone`.
 *
 * @param {{desktop: ReadonlyArray<number>, phone: ReadonlyArray<number>, phoneSubject?: ReadonlyArray<number>}} lods
 * @param {boolean} subject  The car is the subject of a TV / replay / parc-fermé / attract shot
 * @param {boolean} lowPower  The phone tier
 * @returns {ReadonlyArray<number>}
 */
export function playerLodTable(lods, subject, lowPower) {
    if (!lowPower) {
        return lods.desktop;
    }
    if (subject && lods.phoneSubject !== undefined && lods.phoneSubject !== null) {
        return lods.phoneSubject;
    }
    return lods.phone;
}
