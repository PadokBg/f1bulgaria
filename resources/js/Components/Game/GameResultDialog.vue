<script setup>
/**
 * The solo result: the chequered flag, the time, the sectors, the board and
 * the next step. Its own chunk (step 7 W1, critic C3): the page fetches it
 * after „Карай“, so the lobby every visitor waits for does not carry it. The
 * state and the actions are the page's own (Index.vue provides them under
 * the same names), so this is the page's template, moved.
 */
import GameShareBar from '@/Components/Game/GameShareBar.vue';
import { bgOrdinal, bgSeconds } from '@/game/bgFormat.js';
import { officialTiers, tierResultLine, tierStanding, topTier } from '@/game/lapTiers.js';
import { computed, defineAsyncComponent, inject, onMounted, ref } from 'vue';

// The analysis tab's chart loads only when a lap has an analysis to show.
const LapAnalysis = defineAsyncComponent(() => import('@/Pages/Game/LapAnalysis.vue'));

const {
    activeDialog, analysis, authUser, bests, copiedChallenge, copyChallenge, displayedLapMs, duelFromBoard, duelLinkManual,
    focusDialog, forcedLandscape, formatMs, formatSectorMs, guestPreview, guestSaveKept,
    invalidReason, isFirstPlace, lapState, lapTextClass, leaderboard, newLap, onShared, openGameFeedback, quit, replaying,
    result, resultBoardOthers, resultCta, resultDeltaPb, resultDeltaRecord, resultDialog, resultFirstOnThinBoard,
    resultGuestLead, resultMeta, resultRank, resultSectorStates, resultShareLead, resultTab, resultTarget,
    resultTargetLine, resultThinBoard, resultThinFirst,
    sectorCellClass, sectorTextClass, selectedTrack, shareRivalId, signedOut, startReplay, submitError, submitting, trackNameBg,
    trackOutline, unofficialLine,
    // W3.6 / W3.7: Чичо Падок and the best before this lap; the one-time „Ръчна газ“ question
    answerThrottleQuestion, OFFICIAL_GHOST_NAME, officialTargetHere, resultTierBeforeMs, throttleQuestion,
    // The page's own GameIcon: a static import here would share a module with
    // the page chunk, and Rollup then folds the page out of the Vite manifest.
    GameIcon,
    // W5.11: the prediction league's line (the page's own for the same reason)
    // and the open round it invites to; null when there is nothing to say.
    GamePredictionLine, isMobile, predictionCta,
    // W5.12: „Обиколка след обиколка“
    hotlapAvailable, setHotlap, settings,
} = inject('padok-game-page');
// LB-A38: the question card below marks the question asked once it has rendered.
const { throttleQuestionShown } = inject('padok-game-page');

// Чичо Падок's targets on a valid lap (lapTiers.js, W3.6): which are the
// player's now (the best before the lap, or this lap), the ones just won,
// the next one. A ghost without targets ([Сребро]) shows none: the target
// line („Цел …“) compares with his lap. The share claims the hardest target
// this very lap beat, or, for a ghost without targets, that it beat his lap.
const tiers = computed(() => officialTiers(officialTargetHere.value));
const bestAfterMs = computed(() => {
    const before = resultTierBeforeMs.value;
    const lap = result.value?.valid === true ? result.value.lapMs : null;
    return lap === null || (before !== null && before < lap) ? before : lap;
});
const resultTiers = computed(() => (result.value?.valid === true && tiers.value.length > 1
    ? tierStanding(tiers.value, bestAfterMs.value).rows
    : null));
const resultTierLine = computed(() => (result.value?.valid === true
    ? tierResultLine({ tiers: tiers.value, bestBeforeMs: resultTierBeforeMs.value, bestAfterMs: bestAfterMs.value })
    : null));
const resultShareTier = computed(() => (result.value?.valid === true && tiers.value.length > 1
    ? topTier(tiers.value, result.value.lapMs)
    : null));
const resultBeatOfficial = computed(() => result.value?.valid === true
    && Number.isFinite(officialTargetHere.value?.lapMs) && result.value.lapMs < officialTargetHere.value.lapMs);
const TIER_TEXT_CLASS = { bronze: 'text-amber-600', silver: 'text-zinc-100', gold: 'text-amber-300' };
// A difference's colour by its sign; an even lap („±0,000“) is neither ahead nor behind.
const deltaClass = (delta, ahead = 'text-emerald-400') => (delta.startsWith('−') ? ahead : delta.startsWith('+') ? 'text-red-400' : 'text-zinc-300');

// ← and → on a tab open the other one: there are two.
const openOtherTab = ({ currentTarget }) => {
    const other = currentTarget.nextElementSibling ?? currentTarget.previousElementSibling;
    other.click();
    other.focus();
};

// Step 7 W2.2: the page's startReplay waits for the TV director's chunk; the
// replay buttons are busy (and ignore a second tap) until it resolves.
const replayLoading = ref(false);
const playReplay = async () => {
    if (replayLoading.value) {
        return;
    }
    replayLoading.value = true;
    try {
        await startReplay();
    } finally {
        replayLoading.value = false;
    }
};

// Fetched late (a slow link): the result may already be up when this
// mounts, and the page's focus went to nothing.
onMounted(() => {
    if (activeDialog.value === 'result') {
        focusDialog('result');
    }
});
</script>

<template>
    <!-- ── Резултат: кариран флаг + времена + класация ─────── -->
    <Teleport to="body">
        <Transition name="game-dialog">
            <div
                v-if="result && !replaying"
                class="game-dialog-layer fixed inset-0 z-[100] flex items-center justify-center overflow-hidden bg-black/75 p-2 backdrop-blur-sm sm:p-4"
                :class="{ 'forced-landscape': forcedLandscape }"
            >
                <div
                    ref="resultDialog"
                    tabindex="-1"
                    class="game-dialog-panel flex max-h-[calc(100dvh-1rem)] w-full flex-col overflow-hidden rounded-2xl border border-white/10 bg-zinc-900/95 shadow-2xl outline-none sm:max-h-[calc(100dvh-2rem)]"
                    :class="analysis ? 'max-w-2xl' : 'max-w-md'"
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="result-title"
                >
                    <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-6">
                <!-- Кариран флаг -->
                <div class="mb-4 overflow-hidden rounded" aria-hidden="true">
                    <svg viewBox="0 0 120 8" preserveAspectRatio="none" class="h-2 w-full">
                        <defs>
                            <pattern id="chequer" width="8" height="8" patternUnits="userSpaceOnUse">
                                <rect width="8" height="8" fill="#fafafa" />
                                <rect width="4" height="4" fill="#0a0a0a" />
                                <rect x="4" y="4" width="4" height="4" fill="#0a0a0a" />
                            </pattern>
                        </defs>
                        <rect width="120" height="8" fill="url(#chequer)" />
                    </svg>
                </div>

                <!-- Първо място в класацията на пистата → трофей. Not for the
                     first place of a near-empty board slower than Цел: the
                     line under the time says what it is (W1.13). -->
                <div v-if="isFirstPlace && !resultFirstOnThinBoard" class="mb-4 flex flex-col items-center">
                    <img
                        src="/game-textures/trophy/cup.webp"
                        alt="Трофей за първо място"
                        class="h-28 w-auto drop-shadow-[0_8px_22px_rgba(234,179,8,0.5)]"
                    />
                    <div class="mt-1 font-display text-base font-black uppercase tracking-[0.2em] text-amber-400">
                        Първо място!
                    </div>
                    <div class="text-[11px] text-zinc-400">
                        Най-бързата обиколка на пистата — от всички
                    </div>
                </div>

                <div class="mb-1 flex items-center justify-center gap-2">
                    <span class="text-2xl" aria-hidden="true">🏁</span>
                    <h2 id="result-title" class="font-display text-lg font-black uppercase tracking-wider text-zinc-100">
                        {{ result.valid ? 'Финал' : 'Невалидна обиколка' }}
                    </h2>
                </div>
                <p class="mb-4 text-center text-xs text-zinc-500">
                    {{ trackNameBg(selectedTrack) }} · квалификационна обиколка
                </p>

                <!-- Табове: времена / анализ (само ако Game дава анализ). One
                     panel for both, named by the tab that is open (W6.11). -->
                <div v-if="analysis" class="mb-4 flex justify-center gap-1.5" role="tablist" aria-label="Изглед на резултата">
                    <button
                        v-for="tab in [{ v: 'times', l: 'Времена' }, { v: 'analysis', l: 'Анализ' }]"
                        :id="`result-tab-${tab.v}`"
                        :key="tab.v"
                        type="button"
                        role="tab"
                        aria-controls="result-panel"
                        :tabindex="resultTab === tab.v ? 0 : -1"
                        class="rounded-full px-3 py-1 text-[11px] font-bold uppercase tracking-wider transition"
                        :class="resultTab === tab.v ? 'bg-[#e10600]/20 text-[#ff5a55]' : 'bg-zinc-800/70 text-zinc-400 hover:text-zinc-200'"
                        :aria-selected="String(resultTab === tab.v)"
                        @click="resultTab = tab.v"
                        @keydown.left.right.prevent="openOtherTab"
                    >
                        {{ tab.l }}
                    </button>
                </div>

                <div
                    id="result-panel"
                    :role="analysis ? 'tabpanel' : null"
                    :tabindex="analysis ? 0 : null"
                    :aria-labelledby="analysis ? `result-tab-${resultTab}` : null"
                >
                <LapAnalysis
                    v-if="analysis && resultTab === 'analysis'"
                    :analysis="analysis"
                    :sector-states="resultSectorStates"
                    :outline="trackOutline"
                    :target="resultTarget"
                    :lap-ms="result.lapMs"
                />

                <template v-else>
                    <!-- Невалидна обиколка: защо, неофициалното време и целта. -->
                    <div v-if="!result.valid" class="text-center">
                        <div class="rounded-lg border border-amber-900/50 bg-amber-950/30 px-3 py-2.5">
                            <p class="text-sm font-semibold text-amber-200">{{ invalidReason }}</p>
                            <p class="mt-0.5 text-xs text-amber-300/80">Не влиза в класацията.</p>
                        </div>
                        <p class="mt-3 font-display text-base font-bold tabular-nums text-zinc-100">{{ unofficialLine }}</p>
                    </div>
                    <!-- Време на обиколката (count-up от нула) -->
                    <div v-else class="text-center">
                        <div
                            class="font-display text-4xl font-black tabular-nums sm:text-5xl"
                            :class="lapTextClass"
                        >
                            {{ formatMs(displayedLapMs ?? result.lapMs) }}
                        </div>
                        <div class="mt-1 flex flex-wrap justify-center gap-x-4 gap-y-0.5 font-display text-xs font-bold tabular-nums">
                            <span v-if="resultDeltaPb" class="text-zinc-400">
                                <span class="font-sans font-normal text-zinc-500">спрямо личния</span>
                                <span :class="deltaClass(resultDeltaPb)">{{ resultDeltaPb }}</span>
                            </span>
                            <span v-if="resultDeltaRecord" class="text-zinc-400">
                                <span class="font-sans font-normal text-zinc-500">спрямо рекорда</span>
                                <span :class="deltaClass(resultDeltaRecord, 'text-fuchsia-400')">{{ resultDeltaRecord }}</span>
                            </span>
                            <!-- The lap's target: the ghost the analysis measures against. -->
                            <span v-if="resultTargetLine" class="text-zinc-400">
                                <span class="font-sans font-normal text-zinc-500">{{ resultTargetLine.label }} {{ resultTargetLine.time }}</span>
                                <span class="ml-1" :class="deltaClass(resultTargetLine.delta)">{{ resultTargetLine.delta }}</span>
                            </span>
                        </div>
                        <!-- W3.6: Чичо Падок's targets (lapTargets.js): the ones the
                             player's best has, the ones this lap won, the next one. -->
                        <div
                            v-if="resultTiers"
                            class="mt-1.5 flex flex-wrap items-baseline justify-center gap-x-2.5 gap-y-0.5 font-display text-[11px] font-bold tabular-nums"
                        >
                            <span class="font-sans font-normal text-zinc-500">{{ OFFICIAL_GHOST_NAME }}:</span>
                            <span v-for="tier in resultTiers" :key="tier.key" :class="tier.beaten ? TIER_TEXT_CLASS[tier.key] : 'text-zinc-500'">
                                {{ tier.name }} {{ formatMs(tier.lapMs) }}<template v-if="tier.beaten"><span aria-hidden="true"> ✓</span><span class="sr-only">, имаш го</span></template>
                            </span>
                        </div>
                        <p
                            v-if="resultTierLine"
                            class="mt-1 font-display text-sm font-bold"
                            :class="resultTierLine.earned.length > 0 ? 'text-amber-300' : 'text-zinc-300'"
                        >
                            {{ resultTierLine.text }}
                        </p>
                        <!-- W3.7: the first lap under Сребро asks once about „Ръчна газ“ (a
                             phone). The copy is firstRun.js THROTTLE_QUESTION (first-run-selftest). -->
                        <div
                            v-if="throttleQuestion === 'silver'"
                            @vue:mounted="throttleQuestionShown"
                            class="mx-auto mt-2 max-w-sm rounded-xl border border-[#e10600]/40 bg-[#e10600]/10 p-3 text-left"
                            role="group"
                            aria-labelledby="throttle-question-silver"
                        >
                            <p id="throttle-question-silver" class="text-sm font-bold text-zinc-100">Искаш ли сам да даваш газ?</p>
                            <p class="mt-0.5 text-xs leading-relaxed text-zinc-300">Среброто е твое! С „Ръчна газ“ сам решаваш кога да ускориш.</p>
                            <div class="mt-2 grid grid-cols-2 gap-2">
                                <button
                                    type="button"
                                    class="min-h-11 rounded-lg border border-zinc-600 px-3 py-2 text-sm font-bold text-zinc-100 transition hover:border-zinc-400"
                                    @click="answerThrottleQuestion(true)"
                                >
                                    Ръчна газ
                                </button>
                                <button
                                    type="button"
                                    class="min-h-11 rounded-lg border border-zinc-600 px-3 py-2 text-sm font-bold text-zinc-100 transition hover:border-zinc-400"
                                    @click="answerThrottleQuestion(false)"
                                >
                                    Остави автоматична
                                </button>
                            </div>
                            <p class="mt-1.5 text-[11px] text-zinc-400">Сменя се и в ⚙, и в паузата.</p>
                        </div>
                        <div
                            v-if="bests.lap_ms !== null"
                            class="mt-1 font-display text-xs font-bold tabular-nums text-fuchsia-400/70"
                        >
                            Рекорд на пистата: {{ formatMs(bests.lap_ms) }}
                        </div>
                        <!-- A guest's place on the board, on the first screen (the
                             save box is below the fold on a phone held sideways). -->
                        <template v-if="!authUser && guestPreview">
                            <!-- Until the board holds 3 other times, a first place is
                                 said as it is, purple only under Цел (W1.13): after
                                 the reset every first lap was „the fastest in
                                 Падок“, 2.3 s off the target. The track's first
                                 time only on an empty board; ahead of 1–2 others,
                                 the fastest of them (W1 lens). -->
                            <p
                                v-if="guestPreview.purple_lap && resultThinBoard"
                                class="mt-1.5 font-display text-sm font-bold"
                                :class="resultFirstOnThinBoard ? 'text-zinc-100' : 'text-fuchsia-300'"
                            >
                                {{ resultThinFirst === 'fastest' ? `Най-бързото от ${resultBoardOthers + 1} времена — запази го!` : 'Първото време на пистата — запази го!' }}
                            </p>
                            <p v-else-if="guestPreview.purple_lap" class="mt-1.5 font-display text-sm font-bold text-fuchsia-300">
                                Най-бързото време в Падок!
                            </p>
                            <!-- ranked_users counts the others on the board; with the
                                 guest's time the field is one more („4-то от 4“, never
                                 „4-то от 3“). -->
                            <p v-else class="mt-1.5 font-display text-sm font-bold text-zinc-100">
                                Това е
                                <span class="text-[#e10600]">{{ bgOrdinal(guestPreview.rank) }}</span>
                                време от {{ guestPreview.ranked_users + 1 }} в Падок
                            </p>
                            <p v-if="guestPreview.gap_ms > 0" class="mt-0.5 text-xs text-zinc-400 tabular-nums">
                                На {{ bgSeconds(guestPreview.gap_ms, 3) }} от най-бързия
                            </p>
                        </template>
                    </div>

                    <!-- Сектори (стагер при появяване) -->
                    <div class="mt-4 grid grid-cols-3 gap-2">
                        <div
                            v-for="(sec, i) in result.sectorsMs"
                            :key="i"
                            class="game-sector-in rounded-lg border p-2 text-center"
                            :class="sectorCellClass(i)"
                            :style="{ animationDelay: `${i * 90}ms` }"
                        >
                            <div class="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                                Сектор {{ i + 1 }}
                            </div>
                            <div
                                class="font-display text-base font-bold tabular-nums"
                                :class="sectorTextClass(i)"
                            >
                                {{ formatSectorMs(sec) }}
                            </div>
                            <div
                                v-if="bests.sectors_ms[i] !== null"
                                class="mt-0.5 font-display text-[11px] font-bold tabular-nums text-fuchsia-400/70"
                            >
                                {{ formatSectorMs(bests.sectors_ms[i]) }}
                            </div>
                        </div>
                    </div>

                    <!-- Значки: позиция / рекорд -->
                    <div
                        v-if="resultMeta"
                        class="mt-3 flex flex-wrap items-center justify-center gap-2 text-xs"
                    >
                        <span class="rounded-full bg-zinc-800 px-2.5 py-1 font-semibold text-zinc-200">
                            Позиция №{{ resultMeta.rank }}
                        </span>
                        <!-- On a thin board: the track's first time only when nobody
                             else and no earlier time of the player's own is on it;
                             ahead of 1–2 others it is the record; past only his own
                             earlier time, a personal best. Neutral under Цел. -->
                        <span
                            v-if="resultMeta.purple_lap && resultThinFirst !== 'pb'"
                            class="rounded-full px-2.5 py-1 font-semibold"
                            :class="resultFirstOnThinBoard ? 'bg-zinc-800 text-zinc-100' : 'bg-fuchsia-500/20 text-fuchsia-300'"
                        >
                            {{ resultThinFirst === 'first' ? 'Първото време на пистата!' : 'Рекорд на пистата!' }}
                        </span>
                        <span
                            v-else-if="resultMeta.personal_best"
                            class="rounded-full bg-emerald-500/20 px-2.5 py-1 font-semibold text-emerald-300"
                        >
                            Личен рекорд!
                        </span>
                    </div>

                    <!-- Статус на записа -->
                    <div v-if="submitting" class="mt-3 text-center text-xs text-zinc-400" role="status">
                        Записване…
                    </div>
                    <div v-if="submitError" class="mt-3 text-center text-xs text-red-400" role="alert">
                        {{ submitError }}
                        <a
                            v-if="signedOut"
                            href="/game/save-lap"
                            class="inline-flex min-h-11 items-center px-1 text-sm font-semibold text-red-300 underline decoration-red-400/40 underline-offset-4 hover:text-red-200"
                        >Вход</a>
                    </div>
                    <!--
                        Гост с чисто време: показваме каква позиция е
                        това и му даваме бутон, който ЗАПАЗВА бега —
                        преди тук имаше само покана за вход, а самата
                        обиколка се губеше по пътя към /login.
                    -->
                    <!-- The guest's lead („Регистрирай се и запази времето“) is the
                         footer's primary; here the promise and the way in for
                         someone who already has a profile. /game/save-lap goes
                         through /login and back to /game (the login page's own
                         register link keeps src=game then); register?src=game
                         carries the signup label (users.signup_source) and comes
                         back to /game too (RegisteredUserController::create). The
                         stash is sent on mount, for 24 h. -->
                    <div
                        v-if="result.valid && !authUser"
                        class="mt-3 rounded-xl border border-[#e10600]/40 bg-[#e10600]/10 px-3 py-3 text-center"
                    >
                        <p v-if="guestSaveKept && guestSaveKept < result.lapMs" class="text-xs text-zinc-300">
                            Тук пазим по-бързото ти време на тази писта: {{ formatMs(guestSaveKept) }}. Регистрирай се и то влиза в класацията само.
                        </p>
                        <p v-else-if="guestSaveKept" class="text-xs text-zinc-300">
                            Регистрирай се и те връщаме тук — времето влиза в класацията само. Пазим го 24 часа.
                        </p>
                        <p v-else class="text-xs text-zinc-300">
                            Влез, за да записваш времената си в класацията.
                        </p>
                        <p class="mt-1.5 text-sm text-zinc-300">
                            Вече имаш профил?
                            <a
                                href="/game/save-lap"
                                class="inline-flex min-h-11 items-center font-semibold text-red-300 underline decoration-red-400/40 underline-offset-4 hover:text-red-200"
                            >Вход</a>
                        </p>
                    </div>

                    <!-- W5.12: the next laps without this dialog, for a player with a
                         saved lap here. The pause sheet has the same switch: a hotlap
                         opens no result, so the way back is there. -->
                    <label v-if="hotlapAvailable" class="mt-3 flex cursor-pointer gap-2 rounded-xl border border-zinc-700 px-3 py-2.5 text-xs text-zinc-400">
                        <input
                            type="checkbox"
                            class="mt-0.5 rounded border-zinc-600 bg-zinc-800 text-[#e10600] focus:ring-[#e10600]"
                            :checked="settings.hotlap"
                            @change="setHotlap($event.target.checked)"
                        />
                        <span><span class="block text-sm font-bold text-zinc-100">Обиколка след обиколка</span>Без екрана с резултата: времето излиза горе и следващата обиколка тръгва веднага.</span>
                    </label>
                </template>
                </div>

                <!-- Share the lap, only here (W6-D19): a challenge link (with the
                     ghost where one exists), a Story and the card; text and link
                     only for an invalid lap. -->
                <GameShareBar
                    class="mt-4"
                    kind="lap"
                    :track-slug="selectedTrack.slug"
                    :track-name="trackNameBg(selectedTrack)"
                    :lap-ms="result.lapMs"
                    :sectors-ms="result.sectorsMs"
                    :state="lapState"
                    :rank="resultRank"
                    :unofficial="!result.valid || !authUser"
                    :rival-user-id="shareRivalId"
                    :player-name="authUser?.name ?? null"
                    :outline="trackOutline"
                    :lead="resultShareLead"
                    :images="result.valid"
                    :tier="resultShareTier"
                    :beat-official="resultBeatOfficial"
                    @shared="onShared"
                />

                <!-- Класация -->
                <div v-if="leaderboard.length && !(analysis && resultTab === 'analysis')" class="mt-4 border-t border-zinc-800 pt-3">
                    <div class="mb-1.5 text-[11px] font-semibold uppercase tracking-widest text-zinc-500">
                        Класация
                    </div>
                    <ol class="space-y-1">
                        <li
                            v-for="(row, idx) in leaderboard"
                            :key="idx"
                            class="flex items-center justify-between gap-2 text-sm"
                            :class="row.is_you ? 'text-fuchsia-300' : 'text-zinc-300'"
                        >
                            <span class="min-w-0 truncate">
                                <span class="tabular-nums text-zinc-500">{{ idx + 1 }}.</span>
                                <a
                                    :href="`/profiles/${row.user_id}`"
                                    class="transition hover:text-white hover:underline"
                                >{{ row.name }}</a>
                            </span>
                            <span class="flex shrink-0 items-center gap-1.5">
                                <span class="font-display text-xs font-bold tabular-nums">{{ formatMs(row.lap_ms) }}</span>
                                <button
                                    v-if="row.has_ghost && !row.is_you"
                                    type="button"
                                    class="rounded bg-fuchsia-500/15 px-2 py-1 text-[11px] font-bold text-fuchsia-300 transition hover:bg-fuchsia-500/30"
                                    title="Дуел срещу духа на тази обиколка"
                                    :aria-label="`Дуел срещу ${row.name}`"
                                    @click="duelFromBoard(row)"
                                >
                                    <span aria-hidden="true">👻</span>
                                </button>
                                <button
                                    v-if="row.has_ghost"
                                    type="button"
                                    class="rounded bg-zinc-800 px-2 py-1 text-[11px] font-semibold text-zinc-300 transition hover:bg-zinc-700"
                                    title="Копирай линк-покана към този дуел"
                                    :aria-label="copiedChallenge === `result:${row.user_id}` ? 'Линкът е копиран' : `Копирай линк за дуел срещу ${row.name}`"
                                    @click="copyChallenge(selectedTrack.slug, row.user_id, `result:${row.user_id}`)"
                                >
                                    <span aria-hidden="true">{{ copiedChallenge === `result:${row.user_id}` ? '✓' : '🔗' }}</span>
                                </button>
                            </span>
                        </li>
                    </ol>
                    <label v-if="duelLinkManual?.key.startsWith('result:')" class="mt-2 block">
                        <span class="mb-1 block text-[11px] font-semibold text-zinc-400">Копирай линка за дуела оттук:</span>
                        <input
                            data-duel-link-input
                            type="text"
                            readonly
                            :value="duelLinkManual.url"
                            class="block min-h-11 w-full min-w-0 rounded-lg border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 focus:border-[#e10600] focus:ring-[#e10600]"
                            @focus="$event.target.select()"
                        />
                    </label>
                </div>

                <!-- A phone's pinned actions are one row (W6.10), so „Мнение за
                     играта“ is here, and so is W5.11's line: held sideways, one more
                     row would push the time off the first screen, and the row lies
                     under the thumbs that were steering a moment ago: a tap there
                     would leave the game. -->
                <button v-if="authUser && isMobile" type="button" class="mt-3 min-h-11 w-full rounded-xl px-4 py-2 text-sm text-zinc-300 hover:bg-zinc-800" @click="openGameFeedback">Мнение за играта</button>
                <GamePredictionLine v-if="predictionCta && isMobile" :cta="predictionCta" class="w-full justify-center" />

                <!-- ODbL: the full source line here; while driving a phone
                     shows only the short credit under the minimap (W1.13). -->
                <p class="mt-4 text-center text-[10px] leading-snug text-zinc-500">
                    Трасе © OpenStreetMap contributors · височини OpenTopoData
                </p>
                    </div>

                    <!-- Действията са извън scroll областта: остават достижими и на
                         нисък landscape екран. One row, a phone's too (W6.10): the
                         narrowest is an iPhone SE's turned stage in Safari, 511 px
                         inside, and a guest's four buttons take 498
                         (result-dialog-selftest adds them up). The red button is the
                         next lap, or a guest's „Регистрирай се и запази времето“:
                         signing up keeps the lap (the growth funnel's key step). Its
                         text may take two lines, still 44 px high. The keyboard's
                         first focus (resultCta) is the next lap either way: Enter
                         means „again“. -->
                    <div class="flex shrink-0 flex-wrap gap-2 border-t border-white/10 bg-zinc-950/75 p-3 backdrop-blur sm:p-4">
                    <a
                        v-if="resultGuestLead"
                        :href="route('register', { src: 'game' })"
                        class="inline-flex min-h-11 grow basis-44 items-center justify-center rounded-xl bg-[#e10600] px-3 py-1 text-center text-sm font-bold uppercase leading-tight tracking-wide text-white transition hover:bg-[#ff0800]"
                    >
                        {{ guestSaveKept ? 'Регистрирай се и запази времето' : 'Регистрирай се' }}
                    </a>
                    <button
                        ref="resultCta"
                        type="button"
                        class="min-h-11 whitespace-nowrap rounded-xl text-sm transition"
                        :class="resultGuestLead
                            ? 'border border-zinc-700 px-2.5 font-semibold text-zinc-200 hover:bg-zinc-800'
                            : 'grow bg-[#e10600] px-4 font-bold uppercase tracking-wider text-white hover:bg-[#ff0800]'"
                        @click="newLap"
                    >
                        {{ result.valid ? 'Нова обиколка' : '↻ Опитай пак' }}
                    </button>
                    <!-- Its word is drawn where the row has the room: a player's on a desktop. -->
                    <button
                        type="button"
                        class="inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-zinc-700 px-2.5 text-sm font-semibold text-zinc-300 transition hover:bg-zinc-800 disabled:cursor-wait disabled:opacity-60"
                        title="Повторение"
                        aria-label="Повторение"
                        :disabled="replayLoading"
                        :aria-busy="replayLoading"
                        @click="playReplay"
                    >
                        <GameIcon name="replay" class="h-5 w-5" :class="{ 'motion-safe:animate-pulse': replayLoading }" />
                        <template v-if="analysis && !isMobile && !resultGuestLead">Повторение</template>
                    </button>
                    <button
                        type="button"
                        class="min-h-11 whitespace-nowrap rounded-xl border border-zinc-700 px-2.5 text-sm font-semibold text-zinc-300 transition hover:bg-zinc-800"
                        @click="quit"
                    >
                        Смени пистата
                    </button>
                    <!-- A desktop's second row. A player's „Мнение за играта“: a result
                         always follows an attempt, so it is always due. The prediction
                         line (W5.11) stands beside it, or alone for a guest; `w-px grow`
                         gives it the room that is left. -->
                    <div v-if="!isMobile && (authUser || predictionCta)" class="flex basis-full items-center justify-center gap-2">
                        <GamePredictionLine v-if="predictionCta" :cta="predictionCta" class="w-px grow justify-center" />
                        <button v-if="authUser" type="button" class="min-h-11 shrink-0 rounded-xl px-4 py-2 text-sm text-zinc-300 hover:bg-zinc-800" @click="openGameFeedback">Мнение за играта</button>
                    </div>
                    </div>
                </div>
            </div>
        </Transition>
    </Teleport>
</template>
