<script setup>
import PublicLayout from '@/Layouts/PublicLayout.vue';
import { useOpeningCountdown } from '@/composables/useOpeningCountdown.js';
import { usePage } from '@inertiajs/vue3';
import { computed } from 'vue';

// Shown at /game while the game is locked (App\Services\Game\GameAnnouncement).
const props = defineProps({
    announcement: { type: Object, required: true },
});

const page = usePage();
const hero = computed(() => props.announcement.pictures[0] ?? null);
const second = computed(() => props.announcement.pictures[1] ?? null);

const news = computed(() => [
    `${props.announcement.trackCount} истински писти с нова природа и градове`,
    'Кокпит, дъжд и нощ',
    'Състезания и класации',
    'На телефон и на компютър, без инсталация',
]);

// Read once: usePage() already speaks of the next page while a visit away is under way.
const { component } = page;

// The same address as an Inertia request: a few KB of JSON and no SSR. Another
// component means the game is open, a new moment means the plan has changed,
// and a 409 means a new build is live. Each of them deserves a fresh page.
const needsFreshPage = async () => {
    try {
        const { data } = await window.axios.get(window.location.pathname + window.location.search, {
            headers: { 'X-Inertia': 'true', 'X-Inertia-Version': page.version ?? '' },
        });

        return data?.component !== component || data.props?.announcement?.opensAtMs !== props.announcement.opensAtMs;
    } catch (error) {
        // Anything else (offline, a server busy with the opening): the next check asks again.
        return error.response?.status === 409;
    }
};

const { parts, isOver } = useOpeningCountdown({
    opensAtMs: props.announcement.opensAtMs,
    serverNowMs: props.announcement.serverNowMs,
    needsFreshPage,
});

const twoDigits = (value) => String(value).padStart(2, '0');
const cells = computed(() => [
    { key: 'days', value: String(parts.value.days), label: parts.value.days === 1 ? 'ден' : 'дни' },
    { key: 'hours', value: twoDigits(parts.value.hours), label: parts.value.hours === 1 ? 'час' : 'часа' },
    { key: 'minutes', value: twoDigits(parts.value.minutes), label: 'мин' },
    { key: 'seconds', value: twoDigits(parts.value.seconds), label: 'сек' },
]);
</script>

<template>
    <PublicLayout>
        <!-- The layout's <main> already gives the width and the padding. -->
        <div>
            <section
                class="relative isolate overflow-hidden border border-white/10 bg-[#101114]"
                aria-labelledby="game-announcement-title"
            >
                <div class="absolute inset-y-0 left-0 z-20 w-1 bg-[#e10600]" aria-hidden="true"></div>

                <!-- Phones: the picture above the text. From md up: behind it, darkened on the text's side. -->
                <div v-if="hero" class="relative aspect-video md:absolute md:inset-0 md:aspect-auto">
                    <img
                        :src="hero.src"
                        :srcset="hero.srcset"
                        sizes="(min-width: 1152px) 1120px, 100vw"
                        width="1600"
                        height="900"
                        :alt="hero.alt"
                        class="h-full w-full object-cover"
                        fetchpriority="high"
                    />
                    <div class="absolute inset-0 bg-gradient-to-t from-[#101114] via-transparent to-transparent md:hidden" aria-hidden="true"></div>
                    <div class="absolute inset-0 hidden bg-gradient-to-r from-[#101114] via-[#101114]/85 to-transparent md:block" aria-hidden="true"></div>
                </div>

                <div class="relative z-10 px-6 pb-8 pt-4 sm:px-8 md:w-3/5 md:py-14 lg:px-10 lg:py-20">
                    <div class="flex items-center gap-3 text-[10px] font-bold uppercase tracking-[0.23em]">
                        <span class="flex items-center gap-2 text-zinc-100">
                            Падок<span class="h-1.5 w-1.5 rounded-full bg-[#e10600]" aria-hidden="true"></span>
                        </span>
                        <span class="text-zinc-500" aria-hidden="true">/</span>
                        <span class="text-zinc-300">{{ announcement.name }}</span>
                    </div>

                    <h1
                        id="game-announcement-title"
                        class="mt-5 text-balance font-display text-4xl font-black leading-[1.05] text-zinc-100 sm:text-5xl lg:text-6xl"
                    >
                        На {{ announcement.dayLabel }} пистите <span class="text-[#ff4943]">оживяват.</span>
                    </h1>

                    <p class="mt-5 text-sm text-zinc-300">
                        Новата версия на играта идва на
                        <strong class="whitespace-nowrap font-display text-base font-bold text-white">{{ announcement.dateLabel }}</strong>
                    </p>

                    <!-- Both states share one height, so nothing below moves when the countdown ends. -->
                    <div class="mt-6 flex min-h-[5.5rem] max-w-md items-center">
                        <div v-if="!isOver" role="timer" aria-live="off" class="w-full">
                            <span class="sr-only">Отваряме на {{ announcement.dateLong }}.</span>
                            <div class="grid grid-cols-4 gap-2 sm:gap-3" aria-hidden="true">
                                <div
                                    v-for="cell in cells"
                                    :key="cell.key"
                                    class="flex h-[5.5rem] flex-col items-center justify-center border border-white/10 bg-black/60"
                                >
                                    <span class="font-display text-3xl font-black tabular-nums leading-none text-white sm:text-4xl">{{ cell.value }}</span>
                                    <span class="mt-2 text-[11px] font-semibold text-zinc-400">{{ cell.label }}</span>
                                </div>
                            </div>
                        </div>
                        <div v-else class="w-full border-l-2 border-[#e10600] pl-4">
                            <p class="font-display text-2xl font-black text-white">Отваряме всеки момент</p>
                            <p class="mt-1 text-sm text-zinc-300">Няма нужда да презареждаш. Щом отворим, играта ще се появи тук.</p>
                        </div>
                    </div>
                    <!-- Always in the page: a live region added together with its text is often not read out. -->
                    <p class="sr-only" role="status">{{ isOver ? 'Отваряме всеки момент.' : '' }}</p>

                    <div class="mt-7 flex flex-wrap items-center gap-x-5 gap-y-3 text-sm">
                        <a
                            href="https://t.me/padokbg"
                            target="_blank"
                            rel="noopener noreferrer"
                            class="inline-flex min-h-12 w-full items-center justify-center rounded-md bg-[#e10600] px-6 py-3 font-bold text-white sm:w-auto transition-colors hover:bg-[#c90500] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
                        >
                            Следи ни в Telegram
                        </a>
                        <a
                            href="https://www.facebook.com/padokbg"
                            target="_blank"
                            rel="noopener noreferrer"
                            class="inline-flex min-h-11 items-center font-medium text-zinc-300 underline decoration-zinc-600 underline-offset-4 transition-colors hover:text-white"
                        >
                            Facebook
                        </a>
                        <a
                            href="https://www.instagram.com/padokbg"
                            target="_blank"
                            rel="noopener noreferrer"
                            class="inline-flex min-h-11 items-center font-medium text-zinc-300 underline decoration-zinc-600 underline-offset-4 transition-colors hover:text-white"
                        >
                            Instagram
                        </a>
                    </div>
                </div>
            </section>

            <section class="mt-8 grid items-center gap-8 md:grid-cols-2 lg:gap-12" aria-labelledby="game-announcement-news">
                <div>
                    <h2 id="game-announcement-news" class="font-display text-2xl font-black text-zinc-100">Какво те очаква</h2>
                    <ul class="mt-4 divide-y divide-white/10 border-y border-white/10">
                        <li v-for="line in news" :key="line" class="py-3.5 text-base text-zinc-200">{{ line }}</li>
                    </ul>
                    <!-- The new version counts laps by new rules, on boards of its own (config/game.php sim_version). -->
                    <p class="mt-4 text-sm leading-relaxed text-zinc-400">
                        Карал си вече при нас? Новата версия мери времето по нови правила, затова класациите започват от нула за всички.
                        Значките ти остават и се връщат в профила ти, щом отворим играта.
                    </p>
                </div>
                <img
                    v-if="second"
                    :src="second.src"
                    :srcset="second.srcset"
                    sizes="(min-width: 1152px) 536px, (min-width: 768px) 50vw, 100vw"
                    width="1600"
                    height="900"
                    :alt="second.alt"
                    loading="lazy"
                    decoding="async"
                    class="aspect-video h-auto w-full border border-white/10 object-cover"
                />
            </section>
        </div>
    </PublicLayout>
</template>
