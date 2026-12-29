<script setup>
/**
 * A lobby track's place in the season (step 7 W5.9): „Кръг 18 · 25 окт“,
 * the race day in Europe/Sofia (lapTargets.js seasonChipText). Nothing for
 * a track without a round: the classics and the off-season rotation's track.
 * The next round is accented, a past one muted; a past round of the previous
 * season shows no year either.
 */
import { seasonChipText } from '@/game/lapTargets.js';
import { computed } from 'vue';

const props = defineProps({
    // The track's seasonTracks entry ({slug, round, dateUtc, status}), or null.
    season: Object,
});

const text = computed(() => seasonChipText(props.season));
</script>

<template>
    <span
        v-if="text"
        class="inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[10px] font-bold tabular-nums"
        :class="season.status === 'next'
            ? 'border-[#e10600]/60 text-zinc-100'
            : season.status === 'past' ? 'border-white/10 text-zinc-500' : 'border-white/10 text-zinc-300'"
    >{{ text }}</span>
</template>
