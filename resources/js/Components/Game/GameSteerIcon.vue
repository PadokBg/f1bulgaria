<script setup>
/**
 * How a lap was steered (step 7 W5.10), beside its time: a d-pad for
 * buttons or keys, a stick for analog steering. Unlike GameIcon (decorative,
 * aria-hidden) it carries its own label, because nothing else on the row
 * says it. Nothing for a lap without a class (not yet validated) or an
 * unknown one. The look follows GameIcon: a 24-unit box, stroke 2, round
 * ends, currentColor.
 */
import { steerLabel } from '@/game/lapTargets.js';
import { computed } from 'vue';

const props = defineProps({
    // A board row's steer_class: 'digital' | 'analog' | null.
    steerClass: String,
});

const label = computed(() => steerLabel(props.steerClass));
</script>

<template>
    <svg
        v-if="label"
        class="inline-block h-3.5 w-3.5 shrink-0"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        role="img"
        :aria-label="`Управление: ${label}`"
    >
        <path :d="steerClass === 'digital' ? 'M9 3h6v6h6v6h-6v6H9v-6H3V9h6z' : 'M12 3.5a3 3 0 1 1 0 6 3 3 0 0 1 0-6zM12 9.5v6M5 15.5h14v5H5z'" />
    </svg>
</template>
