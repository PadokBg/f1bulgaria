/** Keys whose action fires once per press; held-key repeats are dropped. */
const ONE_SHOT_KEYS = ['KeyR', 'KeyC', 'KeyM', 'KeyT', 'KeyV'];

/** Keep native controls, dialogs and browser shortcuts independent of driving. */
export function shouldCaptureGameKey(event, started) {
    if (!started || event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) {
        return false;
    }
    const target = event.target;
    if (target?.isContentEditable || target?.closest?.('input, textarea, select, [role="dialog"], [contenteditable=""], [contenteditable="true"]')) {
        return false;
    }
    // One action per press: reset, camera, mute, visor tear-off (T) and the
    // onboard-style toggle (V) must not fire again while the key is held.
    if (event.repeat && ONE_SHOT_KEYS.includes(event.code)) {
        return false;
    }
    return true;
}
