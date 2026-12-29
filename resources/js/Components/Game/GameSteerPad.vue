<script setup>
/**
 * The phone's steering zone under the left thumb (step 7, W1.10). It looks
 * like the two arrow buttons it replaces, but it is one element: it captures
 * the thumb on pointerdown and reports which half the thumb sits on as it
 * moves (touchControls.js steerOnPad: −1, 0 in the centre band, +1). A thumb
 * rolled from the left half onto the right one steers right at once; two
 * separately captured buttons kept the first one held under capture.
 *
 * It only reports. The page owns the held state (createTouchControls) and its
 * safety net, which finds this zone by data-touch-control="steer", and it
 * passes back the steer the game gets, which lights a half. So a press the
 * safety net released never stays lit.
 */
import GameIcon from '@/Components/Game/icons/GameIcon.vue';
import { steerOnPad } from '@/game/touchControls.js';

const props = defineProps({
    /** The steer the game gets from this zone now (−1, 0, 1). */
    value: { type: Number, default: 0 },
    /**
     * The stage is turned 90° clockwise (the page's forced landscape on a
     * portrait viewport): the zone's own horizontal axis runs down the screen.
     */
    rotated: { type: Boolean, default: false },
});

/**
 * press (pointerId, pointerType, steer): a finger landed.
 * move (pointerId, steer): a held finger crossed to another side.
 * release (pointerId): a finger left.
 */
const emit = defineEmits(['press', 'move', 'release']);

/**
 * pointerId → the zone's extent on its axis, measured once per press, and the
 * side last reported: a move is reported only when the side changes.
 *
 * @type {Map<number, {start: number, length: number, steer: number}>}
 */
const gestures = new Map();

const along = (event) => (props.rotated ? event.clientY : event.clientX);

const onPointerDown = (event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) {
        return;
    }
    // getBoundingClientRect is axis-aligned, so on the turned stage the
    // zone's own width is the box's height.
    const box = event.currentTarget.getBoundingClientRect();
    const start = props.rotated ? box.top : box.left;
    const length = props.rotated ? box.height : box.width;
    const steer = steerOnPad(along(event), start, length);
    gestures.set(event.pointerId, { start, length, steer });
    try {
        event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
        // Some embedded browsers have no pointer capture; touches stay
        // implicitly captured to the zone anyway.
    }
    emit('press', event.pointerId, event.pointerType, steer);
};

const onPointerMove = (event) => {
    const gesture = gestures.get(event.pointerId);
    if (gesture === undefined) {
        return;
    }
    const steer = steerOnPad(along(event), gesture.start, gesture.length);
    if (steer !== gesture.steer) {
        gesture.steer = steer;
        emit('move', event.pointerId, steer);
    }
};

const onPointerEnd = (event) => {
    if (!gestures.delete(event.pointerId)) {
        return;
    }
    if (event.type !== 'lostpointercapture') {
        try {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                event.currentTarget.releasePointerCapture(event.pointerId);
            }
        } catch {
            // The browser has already released it.
        }
    }
    emit('release', event.pointerId);
};
</script>

<template>
    <div
        class="steer-pad pointer-events-auto flex touch-none select-none gap-2"
        :class="{ 'steer-pad-rotated': rotated }"
        role="group"
        aria-label="Завиване"
        data-touch-control="steer"
        @pointerdown.prevent="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerEnd"
        @pointercancel="onPointerEnd"
        @lostpointercapture="onPointerEnd"
        @dragstart.prevent
        @contextmenu.prevent
    >
        <span
            v-for="side in [-1, 1]"
            :key="side"
            class="steer-half flex items-center justify-center rounded-2xl border text-white"
            :class="value === side ? 'border-white/50 bg-white/25' : 'border-white/20 bg-black/65'"
        >
            <GameIcon :name="side < 0 ? 'chevron-left' : 'chevron-right'" class="h-8 w-8" stroke-width="2.5" />
        </span>
    </div>
</template>

<style scoped>
/* The old arrow buttons' size (Index.vue .mobile-control-button), so the
   layout under the thumb is unchanged; vw/vh swap on the turned stage. */
.steer-half {
    width: clamp(4rem, 12vw, 6rem);
    height: clamp(3.75rem, 20dvh, 5rem);
}

.steer-pad-rotated .steer-half {
    width: clamp(4rem, 12vh, 6rem);
    width: clamp(4rem, 12dvh, 6rem);
    height: clamp(3.75rem, 20vw, 5rem);
    height: clamp(3.75rem, 20dvw, 5rem);
}

@media (orientation: landscape) and (max-height: 360px) {
    .steer-half {
        height: 3.5rem;
    }
}

@media (max-width: 360px) {
    .steer-pad-rotated .steer-half {
        height: 3.5rem;
    }
}
</style>
