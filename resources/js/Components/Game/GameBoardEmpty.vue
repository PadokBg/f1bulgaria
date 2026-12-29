<script setup>
/**
 * An empty board's call to drive (step 7 W5.10), in place of the line that
 * only said the board was empty: the first valid time takes №1. The page
 * decides which start the button makes (solo, or the race tab's board).
 */
defineProps({
    // The track the board belongs to.
    slug: { type: String, required: true },
});

defineEmits(['start']);
</script>

<template>
    <button
        type="button"
        class="flex min-h-11 w-full items-center justify-center rounded-lg border border-[#e10600]/60 bg-[#e10600]/10 px-4 py-2 text-xs font-bold text-zinc-100 transition-colors hover:border-[#ff4943] hover:bg-[#e10600]/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
        @click="$emit('start', slug)"
    >
        Карай и вземи №1
    </button>
</template>
