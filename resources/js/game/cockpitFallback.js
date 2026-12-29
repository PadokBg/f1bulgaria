/**
 * Step 7 W3a D7-7: the page's rules around the lazy cockpit (Index.vue), pure
 * so a node selftest pins them (cockpit-load-selftest; no page runner).
 * No imports: the page's chunk takes only these few lines.
 *
 * The Game reports the camera it draws (telemetry cameraMode) and two cockpit
 * fields: `cockpit` false once the chunk failed for good (#dropCockpit), and
 * `cockpitHold` while chase stands in for an onboard choice (the lazy cockpit
 * still loads, builds or compiles, or waits for its one retry). A chase that
 * stands in is not the player's choice: the saved camera stays onboard, so
 * the next page load starts onboard (and loads the cockpit eagerly).
 */

/**
 * The Game's cockpitLoad for the start camera (LD-8): an onboard start loads
 * the cockpit with the game, as before; a chase start only after „Карай“.
 *
 * @param {unknown} camera The saved camera
 * @returns {'eager'|'lazy'}
 */
export function cockpitLoadFor(camera) {
    return camera === 'onboard' ? 'eager' : 'lazy';
}

/**
 * The camera setting after a telemetry frame: the reported camera (C and
 * the gamepad switch it inside the Game), except a chase that only stands in
 * for a saved onboard.
 *
 * @param {unknown} reported telemetry cameraMode
 * @param {string} saved settings.camera
 * @param {boolean} held telemetry cockpitHold, or the cockpit failed for good on this page
 * @returns {string} The setting to keep
 */
export function syncedCamera(reported, saved, held) {
    if (reported !== 'chase' && reported !== 'onboard') {
        return saved;
    }
    return reported === 'chase' && saved === 'onboard' && held ? saved : reported;
}

/**
 * The camera the page sends to the Game: onboard only while the cockpit is
 * offered (the feature, and not failed on this page). A saved onboard is
 * forgotten only where the feature itself is off (applyCamera), never for a
 * failed load.
 *
 * @param {string} saved settings.camera
 * @param {boolean} allowed The feature, and the cockpit not failed on this page
 * @returns {string}
 */
export function cameraForGame(saved, allowed) {
    return allowed ? saved : 'chase';
}
