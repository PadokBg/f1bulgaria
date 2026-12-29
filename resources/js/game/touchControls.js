/**
 * Phone on-screen controls: which controls are held, by which pointers, and
 * which side of the steering zone each steering thumb sits on.
 *
 * Each control keeps its own set of pointer ids, so lifting one thumb never
 * releases another thumb on the same control. The weak spot of any
 * down/up bookkeeping is a lost "up": iOS can swallow the pointerup (system
 * edge gestures, a capture target that left the DOM), and the id then stays
 * "held" forever — the car keeps steering with no finger on the glass.
 *
 * `reconcile()` closes that hole. Every TouchEvent carries the full list of
 * fingers that are on the screen right now; a touch-held control with no live
 * finger on it is stale and gets released. Mouse pointers are exempt: they
 * never appear in TouchEvent.touches.
 *
 * Steering is one zone, not two buttons (step 7, W1.10). Each arrow used to be
 * its own pointer-captured button, and under capture a thumb rolled from ◀
 * onto ▶ kept steering left until it was lifted: opposite lock at speed.
 * GameSteerPad captures the thumb on the whole zone and reports the half it
 * sits in (`steerOnPad`), so rolling across the centre switches sides at once.
 * For reconcile() the zone is one held control, 'steer'.
 */

export const TOUCH_CONTROLS = Object.freeze(['steer', 'throttle', 'brake']);

/**
 * Half the width of the straight band on the steering zone's centre line, in
 * CSS px. A thumb resting in the middle steers straight, and a switch of sides
 * takes a 16 px roll, so the contact point's jitter at the centre never
 * flickers between full left and full right lock.
 */
export const STEER_DEAD_ZONE_PX = 8;

/**
 * The control a touch belongs to. `touch.target` is the element the finger
 * first landed on (it may be the icon inside a control, or a node Vue has
 * since detached), so the lookup goes through the data attribute.
 *
 * @param {EventTarget|null|undefined} target
 * @returns {string|null}
 */
export function touchControlOf(target) {
    const element = target?.closest?.('[data-touch-control]');
    const control = element?.dataset?.touchControl;

    return TOUCH_CONTROLS.includes(control) ? control : null;
}

/**
 * Controls that have at least one finger on them, from TouchEvent.touches.
 *
 * @param {ArrayLike<{target: EventTarget|null}>} touches
 * @returns {Set<string>}
 */
export function liveTouchControls(touches) {
    const live = new Set();
    for (let i = 0; i < touches.length; i++) {
        const control = touchControlOf(touches[i]?.target);
        if (control !== null) {
            live.add(control);
        }
    }

    return live;
}

/**
 * Digital steering from where a thumb sits on the steering zone, along the
 * zone's own horizontal axis: the left half −1, the right half +1, the centre
 * band 0. The thumb is captured, so it may leave the zone while steering: a
 * position past either end keeps that end's side. Same ±1 domain as the old
 * arrows, so lap traces, boards and the anti-cheat replays see no change.
 *
 * @param {number} position The pointer's coordinate on that axis (CSS px)
 * @param {number} start Where the zone starts on that axis
 * @param {number} length The zone's length on that axis
 * @param {number} [deadZone] Half the centre band, CSS px
 * @returns {-1|0|1}
 */
export function steerOnPad(position, start, length, deadZone = STEER_DEAD_ZONE_PX) {
    const offset = position - (start + length / 2);
    // Written so that a NaN coordinate steers straight.
    if (!(Math.abs(offset) > deadZone)) {
        return 0;
    }

    return offset < 0 ? -1 : 1;
}

export function createTouchControls() {
    /**
     * control → (pointerId → {type, value}). The Map keeps press order, so the
     * newest finger on a control is its last entry.
     *
     * @type {Record<string, Map<number, {type: string, value: number}>>}
     */
    const held = Object.fromEntries(TOUCH_CONTROLS.map((control) => [control, new Map()]));

    return {
        /**
         * A finger lands on a control. It becomes that control's newest
         * finger, the one `value()` reads, even with an older finger still on
         * the same control.
         *
         * @param {string} control
         * @param {number} pointerId
         * @param {string} pointerType
         * @param {number} [value] What this finger asks for: the steering side, 1 on a pedal
         */
        hold(control, pointerId, pointerType, value = 1) {
            const pointers = held[control];
            if (pointers === undefined) {
                return;
            }
            pointers.delete(pointerId);
            pointers.set(pointerId, { type: pointerType, value });
        },

        /**
         * A held finger moved to another side. A pointer that is not held (a
         * thumb the safety net already released) changes nothing: it steers
         * again only after it is lifted and pressed anew.
         *
         * @param {string} control
         * @param {number} pointerId
         * @param {number} value
         * @returns {boolean} Whether anything changed
         */
        move(control, pointerId, value) {
            const pointer = held[control]?.get(pointerId);
            if (pointer === undefined || pointer.value === value) {
                return false;
            }
            pointer.value = value;

            return true;
        },

        /**
         * @param {string} control
         * @param {number} pointerId
         */
        release(control, pointerId) {
            held[control]?.delete(pointerId);
        },

        /**
         * A pointer ended somewhere other than its control (capture lost).
         *
         * @param {number} pointerId
         * @returns {boolean} Whether anything was released
         */
        releasePointer(pointerId) {
            let changed = false;
            for (const pointers of Object.values(held)) {
                changed = pointers.delete(pointerId) || changed;
            }

            return changed;
        },

        /**
         * Drops touch pointers on controls that no live finger is touching.
         *
         * @param {Set<string>} liveControls From liveTouchControls(event.touches)
         * @returns {boolean} Whether anything was released
         */
        reconcile(liveControls) {
            let changed = false;
            for (const [control, pointers] of Object.entries(held)) {
                if (liveControls.has(control)) {
                    continue;
                }
                for (const [pointerId, pointer] of pointers) {
                    if (pointer.type !== 'mouse') {
                        pointers.delete(pointerId);
                        changed = true;
                    }
                }
            }

            return changed;
        },

        releaseAll() {
            for (const pointers of Object.values(held)) {
                pointers.clear();
            }
        },

        /**
         * @param {string} control
         * @returns {boolean}
         */
        isHeld(control) {
            return (held[control]?.size ?? 0) > 0;
        },

        /**
         * What the newest finger on a control asks for, 0 with none on it.
         *
         * @param {string} control
         * @returns {number}
         */
        value(control) {
            let newest = 0;
            for (const pointer of held[control]?.values() ?? []) {
                newest = pointer.value;
            }

            return newest;
        },
    };
}
