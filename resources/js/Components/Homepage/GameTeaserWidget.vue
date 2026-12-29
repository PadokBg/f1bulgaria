<script setup>
import { formatGameMs } from '@/utils/gameTime';
import { Link, usePage } from '@inertiajs/vue3';
import { computed } from 'vue';

// Shape: App\Services\Game\GameWeekPromo::current() (kind: 'race' | 'rotation').
const props = defineProps({
    teaser: { type: Object, required: true },
});

const isGuest = computed(() => !usePage().props.auth?.user);
const soloTop = computed(() => props.teaser.solo_top ?? []);

const MEDALS = ['🥇', '🥈', '🥉'];
</script>

<template>
    <!-- The weekend track, the target and the top 3: „Иван П. drove 2:51,
         I can beat that" works better than any banner. -->
    <section class="mt-10 rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <div class="flex flex-wrap items-center justify-between gap-4">
            <div class="min-w-0">
                <div class="text-[11px] font-bold uppercase tracking-widest text-[#ff5a55]">
                    {{ teaser.kind === 'rotation' ? 'Игра · Зимна купа' : 'Игра' }}
                </div>
                <h2 class="mt-1 font-display text-xl font-black text-white sm:text-2xl">
                    {{ teaser.kind === 'rotation' ? 'Пистата на седмицата' : teaser.this_week ? 'Пистата на уикенда' : 'Следващата писта' }}: {{ teaser.name }}
                </h2>
                <p class="mt-1 text-sm text-zinc-400">
                    <template v-if="teaser.kind === 'rotation'">
                        Ф1 е в пауза, но при нас всяка седмица има нова писта.
                    </template>
                    <template v-if="teaser.first_time_free">
                        Първото валидно време на {{ teaser.name }} още е свободно.
                    </template>
                    <template v-else>
                        Карай в браузъра, без инсталация.
                    </template>
                    <template v-if="teaser.target_ms">
                        Цел: <span class="font-mono tabular-nums text-zinc-200">{{ formatGameMs(teaser.target_ms) }}</span>.
                    </template>
                </p>
            </div>
            <Link
                :href="teaser.url"
                class="shrink-0 rounded-lg bg-[#e10600] px-4 py-2.5 text-sm font-bold uppercase tracking-wider text-white transition hover:bg-[#ff0800]"
            >
                Карай {{ teaser.name }} →
            </Link>
        </div>

        <template v-if="soloTop.length">
            <div class="mt-4 text-[11px] font-semibold uppercase tracking-widest text-zinc-500">
                {{ teaser.solo_scope === 'week' ? 'Тази седмица' : 'Най-добрите времена досега' }}
            </div>
            <ol class="mt-2 grid gap-2 sm:grid-cols-3">
                <li
                    v-for="(row, i) in soloTop"
                    :key="row.user_id"
                    class="flex items-baseline justify-between gap-3 rounded-lg bg-black/30 px-3 py-2 text-sm"
                >
                    <span class="truncate text-zinc-300">{{ MEDALS[i] }} {{ row.name }}</span>
                    <span class="font-mono tabular-nums text-zinc-400">{{ formatGameMs(row.lap_ms) }}</span>
                </li>
            </ol>
        </template>

        <!-- A separate line, never inside the top 3: a race is a total from
             the grid and cannot be compared with a single lap. Races are
             ranked per level and format; the server picks the hardest board
             with a race and names it (`board_label`). The fallback only
             covers a promo cached before W3.4 (10 minutes). -->
        <p v-if="teaser.race_winner" class="mt-3 text-sm text-zinc-400">
            🏁 Състезание ({{ teaser.race_winner.board_label ?? 'Шампион, 3 обиколки' }})<span v-if="!teaser.race_winner.weekly">, рекорд</span>:
            <span class="text-zinc-200">{{ teaser.race_winner.name }}</span>
            · <span class="font-mono tabular-nums">{{ formatGameMs(teaser.race_winner.total_ms) }}</span>
        </p>

        <!-- The guest flow already exists: the lap waits in the browser until
             registration (usePendingGameRun) and is submitted right after. -->
        <p v-if="teaser.first_time_free && isGuest" class="mt-3 text-sm text-zinc-500">
            Карай като гост. Ако направиш първото време, регистрирай се и то остава твое.
        </p>

        <p v-if="teaser.desktop_hint" class="mt-3 text-xs text-zinc-500 md:hidden">
            Най-добре на компютър.
        </p>
    </section>
</template>
