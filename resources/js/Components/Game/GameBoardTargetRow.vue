<script setup>
/**
 * Row 0 of a lap board (step 7 W5.10, W5-D13): Чичо Падок with the track's
 * official target, the „Цел“ tag where a real row has its rank, so the real
 * rows keep their numbers from 1. An <li> for the board's <ol>; nothing
 * without a target (lapTargets.js officialBoardRow).
 */
import { officialBoardRow } from '@/game/lapTargets.js';
import { computed } from 'vue';

const props = defineProps({
    // The board's `official.lap_ms`, or null.
    lapMs: Number,
});

const row = computed(() => officialBoardRow(props.lapMs));
</script>

<template>
    <li v-if="row" class="flex items-center justify-between gap-2 text-sm text-zinc-400">
        <span class="min-w-0 truncate">
            <span class="text-[10px] font-bold uppercase tracking-wider text-amber-300">{{ row.tag }}</span>
            {{ row.name }}
        </span>
        <span class="font-display text-xs font-bold tabular-nums">{{ row.time }}</span>
    </li>
</template>
