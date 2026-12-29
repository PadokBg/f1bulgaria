<script setup>
/**
 * The prediction league's line in the lobby (step 7 W5.11), in the home
 * page's words: a user with no prediction for the next round sees the race
 * and its lock time, a guest the league and the way in. A plain <a>, as the
 * game page links elsewhere (it imports no Inertia Link). Nothing without
 * a CTA or a link: a line that leads nowhere is worse than none.
 */
import { lockTimeText } from '@/game/lapTargets.js';
import { computed } from 'vue';

const props = defineProps({
    // nextPredictionCta: {raceNameBg, lockAtUtc, guest, url}, or null.
    cta: Object,
});

const text = computed(() => {
    if (!props.cta?.url) {
        return null;
    }
    if (props.cta.guest) {
        return 'Лигата на прогнозите · Регистрирай се и прогнозирай';
    }
    const lock = lockTimeText(props.cta.lockAtUtc);
    return `Не си прогнозирал: ${props.cta.raceNameBg}${lock ? ` · Заключва се ${lock}` : ''}`;
});
</script>

<template>
    <a
        v-if="text"
        :href="cta.url"
        class="inline-flex min-h-11 items-center gap-2 text-xs font-semibold text-red-300 transition-colors hover:text-white hover:underline"
    >{{ text }}<span aria-hidden="true">→</span></a>
</template>
