<script setup>
/**
 * One first-run hint (firstRun.js HINTS) over the stage. The page decides
 * which one and when (once per device, one at a time, never in capture mode
 * or under the launch lights); this only shows it and announces it: the HUD
 * around it is aria-hidden.
 *
 * The live region is always in the DOM and only its content comes and goes:
 * many screen readers stay silent about a region inserted already filled.
 * screenReaderOnly: the text is drawn elsewhere (the recover hint inside the
 * recovery overlay) and only announced here.
 * compact: a phone's slot between the steering and the pedals (step 7 W1.13):
 * the box takes the slot's width, never more, and a smaller type, so two
 * lines fit between the thumbs of a small phone.
 */
defineProps({
    text: { type: String, default: '' },
    screenReaderOnly: { type: Boolean, default: false },
    compact: { type: Boolean, default: false },
});
</script>

<template>
    <div role="status" aria-live="polite" class="pointer-events-none">
        <Transition name="coach-hint">
            <p
                v-if="text"
                :class="screenReaderOnly
                    ? 'sr-only'
                    : ['mx-auto rounded-xl border border-white/15 bg-black/80 text-center font-semibold leading-snug text-white shadow-xl', compact
                        ? 'w-fit max-w-full px-3 py-2 text-[13px]'
                        : 'w-max max-w-[min(26rem,calc(100%-2rem))] px-4 py-2.5 text-sm']"
            >
                <span class="mr-1.5 text-[10px] font-bold uppercase tracking-widest text-amber-300">Съвет</span>{{ text }}
            </p>
        </Transition>
    </div>
</template>

<style scoped>
.coach-hint-enter-active,
.coach-hint-leave-active {
    transition: opacity 0.25s ease, transform 0.25s ease;
}

.coach-hint-enter-from,
.coach-hint-leave-to {
    opacity: 0;
    transform: translateY(6px);
}

@media (prefers-reduced-motion: reduce) {
    .coach-hint-enter-active,
    .coach-hint-leave-active {
        transition: none;
    }
}
</style>
