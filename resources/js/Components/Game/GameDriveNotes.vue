<script setup>
/**
 * What shows over the running car (step 7 W5.5, W5.12): the hotlap's toast,
 * the race start's reaction and the lite-mode offer. A lazy part of the game
 * page, fetched after „Карай“ with the result and the pause sheet, long
 * before any of the three is due; without it the page drives on (Index.vue
 * driveNotes: a finished lap then opens the full result).
 *
 * It sits outside the aria-hidden HUD, so all three are announced, at the
 * end of the page's signals (Index.vue .hud-signals): a desktop's column,
 * on a phone their one line, and the offer beside the road.
 *
 * The toast and the readout take their words from lapTargets.js, which the
 * page's chunk holds: Index.vue's first script exports what they use.
 */
import GameHotlapToast from '@/Components/Game/GameHotlapToast.vue';
import GameLiteOffer from '@/Components/Game/GameLiteOffer.vue';
import GameReactionReadout from '@/Components/Game/GameReactionReadout.vue';
import { computed, inject, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';

const {
    activeDialog, capture, game, hotlapAvailable, isMobile, launchLights, LITE_OFFER_KEY, pauseMenuOpen, replaying, settings, startLiteMode, transmission,
} = inject('padok-game-page');

// ── The toast and the reaction ───────────────────────────────────────────
// { lapMs, deltaMs } of the lap just driven, or { reactionMs }: a hotlap is
// solo, so never both at once.
const SHOWN_MS = 5000;
const readout = shallowRef({});
let readoutTimer = null;
const show = (values) => {
    readout.value = values;
    window.clearTimeout(readoutTimer);
    readoutTimer = window.setTimeout(() => {
        readout.value = {};
    }, SHOWN_MS);
};

// The reaction, on a desktop: from lights out to the first press of a
// throttle key, by the key's own time stamp (the telemetry comes thirty times
// a second). A key held through the lights only repeats, and a press this
// much later is no reaction. A gamepad's trigger shows nothing.
const REACTION_LIMIT_MS = 2000;
let lightsOutAt = null; // performance.now() while a press is awaited
watch(launchLights, (lights, before) => {
    // Lights out is the null after a lit lamp. A game taken away under its
    // lights (a quit, a lost context) leaves a null too, but no start; and a
    // restart's own lights (0 at first) end the wait of the start before it.
    lightsOutAt = lights === null && before > 0 && game.value !== null ? performance.now() : null;
}, { flush: 'sync' });
const onKeydown = (event) => {
    const throttle = event.code === 'ArrowUp' || (event.code === 'KeyW' && transmission.value !== 'manual');
    if (lightsOutAt === null || !throttle) {
        return;
    }
    const reactionMs = event.timeStamp - lightsOutAt;
    lightsOutAt = null;
    if (!event.repeat && reactionMs < REACTION_LIMIT_MS) {
        show({ reactionMs });
    }
};

// ── The lite-mode offer ──────────────────────────────────────────────────
// Once per device: either answer is kept. A yes starts a new game in the
// lighter look (the page's startLiteMode), never a live switch.
const offered = ref(false);
// Not under a dialog or the pause sheet: behind their overlay Shift+Tab would
// still reach its buttons. A replay has a HUD of its own.
const offerShown = computed(() => offered.value && activeDialog.value === null && !pauseMenuOpen.value && !replaying.value);
const answer = (accepted) => {
    offered.value = false;
    try {
        window.localStorage.setItem(LITE_OFFER_KEY, accepted ? 'yes' : 'no');
    } catch {
        // A full storage: this game has asked and asks no more.
    }
    if (accepted) {
        startLiteMode();
    }
};

// Another game (a rebuild, the lite mode itself) starts clean.
watch(game, () => {
    offered.value = false;
    readout.value = {};
});

onMounted(() => window.addEventListener('keydown', onKeydown));
onBeforeUnmount(() => {
    window.removeEventListener('keydown', onKeydown);
    window.clearTimeout(readoutTimer);
});

defineExpose({
    /** @param {{lapMs: number, deltaMs: number}} lap Against the player's best before it */
    showLap: show,
    offerLiteMode: () => {
        offered.value = true;
    },
});
</script>

<template>
    <div
        v-if="!capture"
        class="pointer-events-none hud-notes"
        :class="isMobile ? 'contents' : 'flex w-full flex-col items-center gap-2'"
    >
        <div class="hud-line contents">
            <GameHotlapToast v-if="settings.hotlap && hotlapAvailable" :lap-ms="readout.lapMs" :delta-ms="readout.deltaMs" />
            <GameReactionReadout v-if="!isMobile" :reaction-ms="readout.reactionMs" />
        </div>
        <GameLiteOffer
            v-if="offerShown"
            class="hud-offer pointer-events-auto"
            :compact="isMobile"
            @accept="answer(true)"
            @dismiss="answer(false)"
        />
    </div>
</template>
