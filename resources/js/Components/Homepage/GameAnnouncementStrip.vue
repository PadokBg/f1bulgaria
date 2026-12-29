<script setup>
import { Link } from '@inertiajs/vue3';

// Shape: App\Services\Game\GameAnnouncement::strip(). The day comes in words
// from the server, so SSR and the browser cannot disagree about it.
defineProps({
    announcement: { type: Object, required: true },
});
</script>

<template>
    <section class="mt-10 rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <div class="flex flex-wrap items-center justify-between gap-4">
            <div class="min-w-0">
                <div class="text-[11px] font-bold uppercase tracking-widest text-[#ff5a55]">{{ announcement.name }}</div>
                <h2 class="mt-1 font-display text-xl font-black text-white sm:text-2xl">
                    На {{ announcement.dayLabel }} пистите оживяват
                </h2>
                <p class="mt-1 text-sm text-zinc-400">
                    Новата версия на играта: {{ announcement.trackCount }} истински писти с нова природа и градове, в браузъра.
                </p>
            </div>
            <Link
                :href="announcement.url"
                class="shrink-0 rounded-lg bg-[#e10600] px-4 py-2.5 text-sm font-bold uppercase tracking-wider text-white transition hover:bg-[#ff0800]"
            >
                Виж какво идва →
            </Link>
        </div>
    </section>
</template>
