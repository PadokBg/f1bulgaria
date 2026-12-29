<script setup>
import LivePredictionsPanel from '@/Components/Predictions/LivePredictionsPanel.vue';
import PredictionBreakdown from '@/Components/Predictions/PredictionBreakdown.vue';
import ScoringRules from '@/Components/Predictions/ScoringRules.vue';
import SharePredictionButton from '@/Components/Predictions/SharePredictionButton.vue';
import PredictionForm from '@/Components/PredictionForm.vue';
import OtherPredictions from '@/Components/Races/OtherPredictions.vue';
import GameTrackStrip from '@/Components/Races/GameTrackStrip.vue';
import RacePreview from '@/Components/Races/RacePreview.vue';
import TableShell from '@/Components/UI/TableShell.vue';
import PublicLayout from '@/Layouts/PublicLayout.vue';
import { formatGameMs } from '@/utils/gameTime';
import { hasRoute } from '@/utils/routes';
import { Link, usePage } from '@inertiajs/vue3';
import { computed, ref } from 'vue';

const canOpenDriver = computed(() => hasRoute('drivers.show'));

const props = defineProps({
    race: Object,
    // „Лас Вегас, САЩ“; race.circuit and race.country are the English names.
    place: { type: String, default: null },
    locked: Boolean,
    lockDeadline: String,
    userPrediction: Object,
    drivers: Array,
    // Класациите от всички сесии на уикенда, в реда на провеждането им.
    classifications: { type: Array, default: () => [] },
    // История на пистата — само докато няма класация от този уикенд.
    preview: { type: Object, default: null },
    neighbours: { type: Object, default: () => ({ prev: null, next: null }) },
    otherPredictions: { type: Array, default: () => [] },
    // { rank, total } в рамките на кръга; null преди точкуване.
    userRaceRank: { type: Object, default: null },
    // Има ли готов анализ на данните за този кръг (страницата му е /danni/{race}).
    hasDataRecap: { type: Boolean, default: false },
    // The circuit is in the game (GameWeekPromo::forTrack + prediction_url); null otherwise.
    gameTrack: { type: Object, default: null },
    // „Иван П." for the share image (it leaves the site); null for a guest.
    sharerName: { type: String, default: null },
});

const user = computed(() => usePage().props.auth?.user);
const features = computed(() => usePage().props.features ?? {});

// After the deadline there is nothing a guest could still sign up for in this round.
const closedForGuest = computed(() => !user.value && (props.locked || props.race.finished));

// По подразбиране последната проведена сесия — състезанието, ако го има,
// иначе квалификацията. Тя е причината човек да отвори страницата.
const selected = ref(props.classifications[props.classifications.length - 1]?.type ?? null);

const active = computed(
    () => props.classifications.find((c) => c.type === selected.value) ?? null,
);

const showsPoints = computed(() => ['race', 'sprint'].includes(active.value?.type));
const showsTime = computed(() => active.value?.rows.some((r) => r.time));
</script>

<template>

    <PublicLayout>
        <div class="mb-6">
            <Link :href="route('calendar')" class="text-sm text-zinc-500 transition hover:text-zinc-300">← Календар</Link>
            <h1 class="mt-2 font-display text-2xl font-black sm:text-3xl">
                <span class="text-red-600">Кръг {{ race.round }}</span> — {{ race.name_bg ?? race.name }}
            </h1>
            <p v-if="place" class="text-zinc-500">{{ place }}</p>
        </div>

        <div class="grid gap-6 lg:grid-cols-3">
            <div class="min-w-0 space-y-6 lg:col-span-2">
                <section class="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
                    <h2 class="mb-3 font-display text-lg font-bold text-white">Разписание <span class="text-xs font-normal text-zinc-500">(софийско време)</span></h2>
                    <ul class="divide-y divide-zinc-800 text-sm">
                        <li v-for="s in race.sessions" :key="s.type" class="flex justify-between gap-3 py-2">
                            <span class="text-zinc-400">{{ s.label }}</span>
                            <span class="whitespace-nowrap font-medium tabular-nums text-zinc-200">{{ s.scheduled_at_sofia ?? 'TBC' }}</span>
                        </li>
                    </ul>
                </section>

                <!-- The circuit is in the game: an internal link from the page
                     that gets the most views in a race week (src=race). -->
                <GameTrackStrip v-if="gameTrack" :track="gameTrack" :href="gameTrack.url">
                    🎮 Тази писта я има в играта, построена по карта, с истинските ѝ завои.
                    Карай {{ gameTrack.name }} в браузъра, без инсталация.
                </GameTrackStrip>

                <RacePreview v-if="preview" :preview="preview" :circuit="race.circuit" />

                <!-- „Падок на живо": докато тече състезанието, прогнозите се
                     точкуват по текущите позиции. Панелът сам се крие извън ефир. -->
                <LivePredictionsPanel v-if="features.live_predictions" :race-id="race.id" />

                <OtherPredictions :predictions="otherPredictions" />

                <TableShell v-if="active" class="bg-zinc-900/60">
                    <div class="flex flex-wrap items-center gap-2 border-b border-zinc-800 px-4 py-3">
                        <h2 class="mr-2 font-display text-lg font-bold text-white">Класация</h2>
                        <button v-for="c in classifications" :key="c.type" type="button"
                            class="rounded-lg px-2.5 py-1 text-xs font-medium transition"
                            :class="c.type === selected ? 'bg-red-600 text-white' : 'bg-zinc-900 text-zinc-400 hover:text-white'"
                            @click="selected = c.type">{{ c.label }}</button>
                    </div>

                    <!-- Класация от бързия източник: показваме я веднага след
                         финала, но казваме, че точките още не са официални. -->
                    <p v-if="active.provisional" class="border-b border-zinc-800 bg-amber-500/5 px-4 py-2 text-xs text-amber-400">
                        Временна класация — официалните резултати и точките предстоят.
                    </p>

                    <table class="w-full whitespace-nowrap text-sm">
                        <thead class="bg-zinc-900/80 text-left text-xs uppercase tracking-wide text-zinc-500">
                            <tr>
                                <th scope="col" class="w-10 px-2 py-2.5 sm:w-14 sm:px-4">Поз.</th>
                                <th scope="col" class="px-2 py-2.5 sm:px-4">Пилот</th>
                                <th v-if="showsTime" scope="col" class="px-2 py-2.5 text-right sm:px-4">Време</th>
                                <th v-if="showsPoints" scope="col" class="px-2 py-2.5 text-right sm:px-4">Точки</th>
                            </tr>
                        </thead>
                        <tbody class="divide-y divide-zinc-800/60">
                            <tr v-for="(r, i) in active.rows" :key="`${active.type}-${r.slug ?? i}`" class="transition hover:bg-zinc-800/40">
                                <td class="px-2 py-2.5 font-bold tabular-nums sm:px-4" :class="r.position ? 'text-zinc-200' : 'text-red-500'">
                                    {{ r.position ?? (r.dnf ? 'DNF' : '—') }}
                                </td>
                                <td class="px-2 py-2.5 text-zinc-200 sm:px-4">
                                    <!-- Slug-ът вече идва с реда (ползва се и за :key) —
                                         дотук се харчеше само за него вместо за линк. -->
                                    <Link
                                        v-if="canOpenDriver && r.slug"
                                        :href="route('drivers.show', r.slug)"
                                        class="transition hover:text-red-400"
                                    >
                                        {{ r.driver }}
                                    </Link>
                                    <span v-else>{{ r.driver }}</span>
                                    <!-- On a phone the team goes under the name, or the points stand off screen. -->
                                    <span v-if="r.fastest_lap" title="Най-бърза обиколка">🔥</span>
                                    <span v-if="r.team" class="block text-xs text-zinc-500 sm:ml-1 sm:inline">{{ r.team }}</span>
                                </td>
                                <td v-if="showsTime" class="px-2 py-2.5 text-right tabular-nums text-zinc-300 sm:px-4">{{ r.time ?? '—' }}</td>
                                <td v-if="showsPoints" class="px-2 py-2.5 text-right font-medium tabular-nums text-white sm:px-4">{{ r.points || '' }}</td>
                            </tr>
                        </tbody>
                    </table>
                </TableShell>

                <!-- Класацията казва КОЙ е спечелил; анализът казва защо.
                     Линк, не втора секция: графиките искат цялата ширина. -->
                <Link
                    v-if="hasDataRecap && hasRoute('racedata.show')"
                    :href="route('racedata.show', race.id)"
                    class="flex items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-900/60 px-4 py-3 transition duration-200 hover:border-red-600/50 hover:bg-zinc-900"
                >
                    <span>
                        <span class="block font-medium text-white">Какво казват данните</span>
                        <span class="block text-sm text-zinc-500">Стратегии, темпо по обиколки и спечелени позиции</span>
                    </span>
                    <span class="shrink-0 text-red-500" aria-hidden="true">→</span>
                </Link>
            </div>

            <aside class="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
                <h2 class="mb-1 font-display text-lg font-bold text-white">{{ closedForGuest ? 'Прогнози' : 'Твоята прогноза' }}</h2>

                <p v-if="lockDeadline" class="mb-4 text-xs text-zinc-500">
                    Заключване: {{ lockDeadline }}
                </p>

                <p v-if="closedForGuest" class="text-sm text-zinc-400">
                    Прогнозите за този кръг са заключени.
                    <Link
                        v-if="hasRoute('leaderboard')"
                        :href="route('leaderboard')"
                        class="font-medium text-red-500 transition hover:text-red-400"
                    >
                        Виж класирането в лигата →
                    </Link>
                </p>

                <!-- Гостът вижда самата форма в заключен вид, вместо един ред
                     текст: „влез за да подадеш прогноза“ не обяснява какво е
                     лигата, а формата го показва за секунда. -->
                <template v-else-if="!user">
                    <p class="mb-3 text-sm text-zinc-400">
                        Познай подиума, pole позицията и най-бързата обиколка. Точките се
                        трупат през целия сезон.
                    </p>

                    <div class="pointer-events-none select-none opacity-60" aria-hidden="true">
                        <PredictionForm
                            :race-id="race.id"
                            :drivers="drivers"
                            :prediction="null"
                            :locked="true"
                        />
                    </div>

                    <Link
                        :href="route('register')"
                        class="mt-3 block rounded-lg bg-red-600 px-4 py-2.5 text-center font-semibold text-white transition hover:bg-red-500"
                    >
                        Регистрирай се и подай прогноза
                    </Link>
                    <p class="mt-2 text-center text-xs text-zinc-500">
                        Вече имаш акаунт?
                        <Link :href="route('login')" class="font-medium text-red-500 hover:text-red-400">Влез</Link>
                    </p>
                </template>

                <!-- `race.finished`, а не голо `finished`: последното не е проп и
                     Vue го резолвваше до undefined, така че блокът с точките
                     никога не се рендираше и играчът виждаше „заключени“. -->
                <template v-else-if="race.finished && userPrediction">
                    <div class="rounded-lg border border-zinc-800 bg-black/40 p-4 text-center">
                        <div class="font-display text-3xl font-black text-red-600">{{ userPrediction.points ?? 0 }}</div>
                        <div class="text-xs uppercase tracking-wide text-zinc-500">точки за това състезание</div>
                    </div>

                    <!-- Разбивката пътуваше до браузъра и не се рендираше никъде.
                         Тя е наградата: показва кое си познал, не само сбора. -->
                    <PredictionBreakdown
                        class="mt-3"
                        :breakdown="userPrediction.breakdown"
                        :total="userPrediction.points ?? 0"
                    />

                    <!-- При 78 регистрирани единственият реален канал за растеж
                         е някой да сподели резултата си някъде. -->
                    <SharePredictionButton
                        v-if="user"
                        :race-name="race.name_bg ?? race.name"
                        :user-name="sharerName ?? user.name"
                        :points="userPrediction.points ?? 0"
                        :breakdown="userPrediction.breakdown"
                        :rank="userRaceRank"
                    />

                    <Link
                        v-if="hasRoute('leaderboard')"
                        :href="route('leaderboard')"
                        class="mt-3 block text-center text-sm font-medium text-red-500 transition hover:text-red-400"
                    >
                        Виж класирането →
                    </Link>
                </template>

                <template v-else-if="locked">
                    <p class="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-300">
                        Прогнозите са заключени.
                    </p>
                </template>

                <template v-else>
                    <PredictionForm
                        :race-id="race.id"
                        :drivers="drivers"
                        :prediction="userPrediction"
                        :locked="locked"
                    />

                    <!-- After a saved prediction, while the round is still open:
                         the bridge between predictors and game players, two
                         groups that barely overlap (src=prediction). -->
                    <div
                        v-if="userPrediction && gameTrack"
                        class="mt-5 rounded-lg border border-zinc-800 bg-black/40 p-4 text-sm"
                    >
                        <p class="font-semibold text-white">✓ Прогнозата ти е записана.</p>
                        <p class="mt-1 text-zinc-400">
                            Докато чакаш квалификацията: колко бързо минаваш {{ gameTrack.name }}?
                            <template v-if="gameTrack.target_ms">
                                Цел: <span class="font-mono tabular-nums text-zinc-200">{{ formatGameMs(gameTrack.target_ms) }}</span>.
                            </template>
                        </p>
                        <p v-if="gameTrack.desktop_hint" class="mt-1 text-xs text-zinc-500 md:hidden">Най-добре на компютър.</p>
                        <Link
                            :href="gameTrack.prediction_url"
                            class="mt-3 block rounded-lg border border-red-600/60 px-4 py-2 text-center font-semibold text-red-400 transition hover:bg-red-600 hover:text-white"
                        >
                            Карай {{ gameTrack.name }} →
                        </Link>
                    </div>
                </template>

                <!-- Правилата стоят до формата и до разбивката: точно там човек
                     се чуди колко носи всеки избор. -->
                <ScoringRules class="mt-4" />
            </aside>
        </div>

        <nav
            v-if="neighbours.prev || neighbours.next"
            class="mt-8 flex flex-wrap items-stretch gap-3"
            aria-label="Съседни кръгове"
        >
            <Link
                v-if="neighbours.prev"
                :href="route('races.show', neighbours.prev.id)"
                class="min-w-0 flex-1 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 transition hover:border-red-600/50"
            >
                <div class="text-xs uppercase tracking-wide text-zinc-500">← Кръг {{ neighbours.prev.round }}</div>
                <div class="mt-0.5 truncate font-semibold text-white">{{ neighbours.prev.name }}</div>
            </Link>
            <Link
                v-if="neighbours.next"
                :href="route('races.show', neighbours.next.id)"
                class="min-w-0 flex-1 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 text-right transition hover:border-red-600/50"
            >
                <div class="text-xs uppercase tracking-wide text-zinc-500">Кръг {{ neighbours.next.round }} →</div>
                <div class="mt-0.5 truncate font-semibold text-white">{{ neighbours.next.name }}</div>
            </Link>
        </nav>
    </PublicLayout>
</template>
