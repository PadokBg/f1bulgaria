<script setup>
/**
 * The race start's reaction time (step 7 W5.12): „Реакция 0,21 s“. The page
 * decides when there is one (race mode, a manual throttle, desktop); this
 * only shows and announces it, in a live region that stays in the DOM
 * (GameCoachHint's pattern).
 */
import { reactionText } from '@/game/lapTargets.js';
import { computed } from 'vue';

const props = defineProps({
    // From the lights going out to the first throttle; null hides it.
    reactionMs: Number,
});

const text = computed(() => reactionText(props.reactionMs));
</script>

<template>
    <div role="status" aria-live="polite" class="pointer-events-none">
        <p v-if="text" class="mx-auto w-max rounded-xl border border-white/15 bg-black/80 px-4 py-2.5 text-sm font-semibold tabular-nums text-white shadow-xl">
            {{ text }}
        </p>
    </div>
</template>
