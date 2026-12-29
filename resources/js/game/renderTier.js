/**
 * The one render tier every presentation package keys its variants on.
 *
 * Before this module each package had its own helper (the road's surface tier,
 * the car-ahead presentation tier, the paint probe/detail fields, the
 * cockpit's low-shading flag) and they disagreed at Auto stage 1. Here one
 * pure function maps what Game already knows (device class, the clamped
 * quality object, the Auto stage) onto a letter, and every package reads its
 * row of the feature matrix from that letter.
 *
 *   R rescue   shadows 'off' (SAFE_GRAPHICS): frozen, no new shader code
 *   P phone    lowPower (iPads included)
 *   L low      no composer: the Low preset and Auto stage 2
 *   U ultra    GTAO in the composer (quality.ao)
 *   H high     shadows 'high' at Auto stage 0 or 1, no GTAO (stage 1 is
 *              uniform-only since step 7 W1.9: csm.js 'balanced' keeps
 *              Auto's CSM programs at Medium's sizes)
 *   M medium   everything else: the Medium preset
 *
 * The order of the tests is the contract. U is decided on `ao` alone because
 * U must hold exactly when the GTAO pass exists (Game #setupComposer builds it
 * whenever the composer runs with ao === true): the rival-rigidity alpha code
 * that M and H use would be misread by GTAO's coverage decode.
 *
 * Resolve only where the quality changes (setQuality, which the governor's
 * stage steps already go through), never per frame: governor resolution steps
 * never change the tier. Leaf module: no imports, no side effects.
 */

/** @typedef {'R'|'P'|'L'|'M'|'H'|'U'} RenderTierId */

/**
 * Near-track surface letter. B is the shared desktop base (Low and Medium);
 * R compiles today's surface program for the device with every new define 0.
 *
 * @typedef {'R'|'P'|'B'|'H'|'U'} SurfaceTierId
 */

/**
 * @typedef {object} RenderTier
 * @property {RenderTierId} tier
 * @property {boolean} composer   Whether the EffectComposer path runs (Game #setupComposer)
 * @property {boolean} cockpitLow The cockpit's Gouraud tier (Game #applyCockpitShading)
 * @property {null|'medium'|'balanced'|'auto'|'high'|'ultra'} csm  Active CSM profile; null = no CSM (the 512² sun map, no
 *   shadows, or no controller: Game builds it only when constructed with shadows on)
 * @property {SurfaceTierId} surface
 * @property {Readonly<{probe: 0|1|2, detail: 'basic'|'full'}>} paint  Player paint: probe ceiling (P1 is still gated) and finish detail
 */

/** Human names, for logs and telemetry. */
export const RENDER_TIERS = Object.freeze({
    R: 'rescue',
    P: 'phone',
    L: 'low',
    M: 'medium',
    H: 'high',
    U: 'ultra',
});

const SURFACE = Object.freeze({ R: 'R', P: 'P', L: 'B', M: 'B', H: 'H', U: 'U' });

const BASIC_PAINT = Object.freeze({ probe: 0, detail: 'basic' });
const PAINT = Object.freeze({
    R: BASIC_PAINT,
    P: BASIC_PAINT,
    L: BASIC_PAINT,
    M: BASIC_PAINT,
    H: Object.freeze({ probe: 1, detail: 'full' }),
    U: Object.freeze({ probe: 2, detail: 'full' }),
});

/**
 * csm.js QUALITY_PROFILES keys, and the one whose `enabled` is false. The
 * render-tier selftest reads csm.js to keep this list in step.
 */
const CSM_PROFILES = Object.freeze(['low', 'medium', 'balanced', 'auto', 'high', 'ultra']);
const CSM_DISABLED_PROFILE = 'low';

/**
 * @param {{lowPower?: boolean, quality?: object|null, autoStage?: number, csmBuilt?: boolean}} [input]
 *        The quality object after clampAdaptiveQuality/clampLowPowerQuality,
 *        Game.autoQualityStage, and whether Game has a cascaded-shadow
 *        controller at all (Boolean(game.cascadedShadows)). Game builds that
 *        controller only at construction and only when shadows are on, so a
 *        player who leaves rescue mode mid-session reaches High or Ultra
 *        without one; omitted means built (the road's surface letter does not
 *        depend on it).
 * @returns {RenderTier} A fresh object; never mutates `quality`.
 */
export function resolveRenderTier({ lowPower = false, quality = null, autoStage = 0, csmBuilt = true } = {}) {
    const q = quality ?? {};
    const phone = Boolean(lowPower);
    const stage = Number(autoStage) || 0;
    const noComposer = q.postFx === false;

    let tier;
    if (q.shadows === 'off') {
        tier = 'R';
    } else if (phone) {
        tier = 'P';
    } else if (noComposer) {
        tier = 'L';
    } else if (q.ao === true) {
        tier = 'U';
    } else if (q.shadows === 'high' && stage <= 1) {
        tier = 'H';
    } else {
        tier = 'M';
    }

    return {
        tier,
        composer: !phone && !noComposer,
        cockpitLow: phone || noComposer,
        csm: csmBuilt === false ? null : csmProfile(phone, q),
        surface: SURFACE[tier],
        paint: PAINT[tier],
    };
}

/**
 * Whether a package's options describe the rescue tier (R): the look that is
 * frozen to the pre-wave programs, because it is the last try on a driver
 * that already refused to link one. A resolved tier (a resolveRenderTier
 * result or its letter) wins over the quality it would be resolved from.
 * Packages that add a program (a ShaderMaterial or a shader patch) skip it
 * when this is true; three's renderer.compile() links every material in the
 * scene graph, hidden meshes included, so hiding is not enough.
 *
 * @param {{renderTier?: RenderTier|RenderTierId|null, lowPower?: boolean, quality?: object|null}} [options]
 * @returns {boolean}
 */
export function isRescueTier({ renderTier = null, lowPower = false, quality = null } = {}) {
    if (typeof renderTier === 'string') {
        return renderTier === 'R';
    }
    if (renderTier !== null && typeof renderTier === 'object' && typeof renderTier.tier === 'string') {
        return renderTier.tier === 'R';
    }

    return resolveRenderTier({ lowPower: lowPower === true, quality }).tier === 'R';
}

/**
 * Whether a package's options describe the phone tier (P). Phone R (lowPower
 * with SAFE_GRAPHICS) is R, so a phone-only variant gated on this never
 * reaches R's frozen programs, although both tiers build with lowPower. A
 * resolved tier (a resolveRenderTier result or its letter) wins over the
 * quality, as in isRescueTier.
 *
 * @param {{renderTier?: RenderTier|RenderTierId|null, lowPower?: boolean, quality?: object|null}} [options]
 * @returns {boolean}
 */
export function isPhoneTier({ renderTier = null, lowPower = false, quality = null } = {}) {
    if (typeof renderTier === 'string') {
        return renderTier === 'P';
    }
    if (renderTier !== null && typeof renderTier === 'object' && typeof renderTier.tier === 'string') {
        return renderTier.tier === 'P';
    }

    return resolveRenderTier({ lowPower: lowPower === true, quality }).tier === 'P';
}

/**
 * Whether two resolved tiers differ in anything a package compiles or
 * allocates for. Game warms programs up when this reports a change.
 *
 * @param {RenderTier|null|undefined} a
 * @param {RenderTier|null|undefined} b
 * @returns {boolean}
 */
export function sameRenderTier(a, b) {
    if (!a || !b) {
        return a === b;
    }
    return a.tier === b.tier
        && a.composer === b.composer
        && a.cockpitLow === b.cockpitLow
        && a.csm === b.csm
        && a.surface === b.surface
        && a.paint.probe === b.paint.probe
        && a.paint.detail === b.paint.detail;
}

/**
 * Mirror of what the CSM controller ends up running: Game builds none for
 * shadows 'off', csm.js is inert on lowPower, and its profile name comes from
 * normalizeQualityName (csmQuality first, then the other aliases).
 *
 * @param {boolean} phone
 * @param {object} q
 * @returns {null|'medium'|'balanced'|'auto'|'high'|'ultra'}
 */
function csmProfile(phone, q) {
    if (phone || q.shadows === 'off' || q.csm === false || q.cascadedShadows === false) {
        return null;
    }
    const candidate = q.csmQuality ?? q.preset ?? q.level ?? q.name ?? q.shadows;
    let name = 'auto';
    if (typeof candidate === 'string' && CSM_PROFILES.includes(candidate.toLowerCase())) {
        name = candidate.toLowerCase();
    }

    return name === CSM_DISABLED_PROFILE ? null : name;
}
