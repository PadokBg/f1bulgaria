<script setup>
/**
 * The hotlap's lap toast (step 7 W5.12): the lap just driven and its delta,
 * green when faster, over a run that goes on. It never blocks: no button, no
 * link, and no pointer events. The page clears the props when its time is up.
 *
 * The live region is always in the DOM and only its content comes and goes
 * (GameCoachHint's pattern): many screen readers stay silent about a region
 * inserted already filled.
 */
import { hotlapToastText } from '@/game/lapTargets.js';
import { computed } from 'vue';

const props = defineProps({
    lapMs: Number,
    // Against the player's best on the track before this lap; null without one.
    deltaMs: Number,
});

const text = computed(() => hotlapToastText(props.lapMs, props.deltaMs));
</script>

<template>
    <div role="status" aria-live="polite" class="pointer-events-none">
        <p
            v-if="text"
            class="hud-chip mx-auto w-max rounded-xl border border-white/15 bg-black/80 px-4 py-2.5 font-display text-sm font-bold tabular-nums text-white shadow-xl"
        >
            {{ text.time }}
            <span
                v-if="text.delta"
                :class="deltaMs < 0 ? 'text-emerald-300' : deltaMs > 0 ? 'text-red-300' : 'text-zinc-300'"
            >{{ text.delta }}</span>
        </p>
    </div>
</template>
