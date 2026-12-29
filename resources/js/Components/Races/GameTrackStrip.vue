<script setup>
import { formatGameMs } from '@/utils/gameTime';
import { Link } from '@inertiajs/vue3';

// `track` shape: App\Services\Game\GameWeekPromo::forTrack(). The default
// slot carries the page's own sentence; target, free-slot line and CTA are
// the same everywhere.
defineProps({
    track: { type: Object, required: true },
    href: { type: String, required: true },
});
</script>

<template>
    <section class="flex flex-col gap-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-5 sm:flex-row sm:items-center sm:justify-between">
        <div class="min-w-0 text-sm text-zinc-300">
            <p><slot /></p>
            <p v-if="track.target_ms || track.first_time_free" class="mt-1 text-zinc-500">
                <template v-if="track.first_time_free">Първото валидно време още е свободно.</template>
                <template v-if="track.target_ms">
                    Цел: <span class="font-mono tabular-nums text-zinc-300">{{ formatGameMs(track.target_ms) }}</span>.
                </template>
            </p>
            <p v-if="track.desktop_hint" class="mt-1 text-xs text-zinc-500 md:hidden">Най-добре на компютър.</p>
        </div>
        <Link
            :href="href"
            class="shrink-0 rounded-lg bg-red-600 px-4 py-2.5 text-center text-sm font-semibold text-white transition hover:bg-red-500"
        >
            Карай {{ track.name }} →
        </Link>
    </section>
</template>
