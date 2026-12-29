<script setup>
/**
 * The race podium: the place, the total time with its penalties, the
 * classification and the next step. Its own chunk (step 7 W1, critic C3),
 * fetched after „Карай“; the state and the actions are the page's own
 * (Index.vue provides them under the same names).
 */
import GameShareBar from '@/Components/Game/GameShareBar.vue';
import { bgSignedSeconds } from '@/game/bgFormat.js';
import { computed, inject, onMounted, ref } from 'vue';

const {
    activeDialog, authUser, classificationTime, feedbackSaved, focusDialog, forcedLandscape, formatMs, guestSaveKept,
    hasPlayed, isMobile, newRace, onShared, openGameFeedback, podiumCta, podiumDialog, podiumGapLine, quit, RACE_PENALTY_SECONDS,
    raceGuestLead, raceHasTrace, raceMeta, raceResult, raceShareLead, raceSubmitError, raceSubmitting, raceTotalLaps,
    replaying, RIVAL_COUNT, selectedTrack, settings, shareRaceRivalId, signedOut, startReplay, trackNameBg, trackOutline,
    // W3.4: the race's level and length (raceLevels.js)
    raceBoardLabel, raceChoice,
    // The page's own GameIcon: a static import here would share a module with
    // the page chunk, and Rollup then folds the page out of the Vite manifest.
    GameIcon,
} = inject('padok-game-page');

// Kept here: the line stands in the body on a phone, under the actions on a desktop.
const feedbackDue = computed(() => authUser.value && hasPlayed.value && !feedbackSaved.value);

// The race on the podium (W3.4): the outcome's own level and laps (Game's
// race result), else the race the page started.
const podiumRace = computed(() => ({
    level: raceResult.value?.level ?? raceChoice.value.level,
    laps: raceResult.value?.laps ?? raceTotalLaps.value,
}));

// Step 7 W2.2: the page's startReplay waits for the TV director's chunk; the
// replay button is busy (and ignores a second tap) until it resolves.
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

// Fetched late (a slow link): the podium may already be up when this
// mounts, and the page's focus went to nothing.
onMounted(() => {
    if (activeDialog.value === 'podium') {
        focusDialog('podium');
    }
});
</script>

<template>
    <!-- ── Подиум: финалът на състезанието ───────────────────── -->
    <Teleport to="body">
        <Transition name="game-dialog">
            <div
                v-if="raceResult && !replaying"
                class="game-dialog-layer fixed inset-0 z-[100] flex items-center justify-center overflow-hidden bg-black/75 p-2 backdrop-blur-sm sm:p-4"
                :class="{ 'forced-landscape': forcedLandscape }"
            >
                <div
                    ref="podiumDialog"
                    tabindex="-1"
                    class="game-dialog-panel flex max-h-[calc(100dvh-1rem)] w-full max-w-md flex-col overflow-hidden rounded-2xl border border-white/10 bg-zinc-900/95 shadow-2xl outline-none sm:max-h-[calc(100dvh-2rem)]"
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="podium-title"
                >
                    <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-6">
                        <!-- Кариран флаг -->
                        <div class="mb-4 overflow-hidden rounded" aria-hidden="true">
                            <svg viewBox="0 0 120 8" preserveAspectRatio="none" class="h-2 w-full">
                                <defs>
                                    <pattern id="chequer-race" width="8" height="8" patternUnits="userSpaceOnUse">
                                        <rect width="8" height="8" fill="#fafafa" />
                                        <rect width="4" height="4" fill="#0a0a0a" />
                                        <rect x="4" y="4" width="4" height="4" fill="#0a0a0a" />
                                    </pattern>
                                </defs>
                                <rect width="120" height="8" fill="url(#chequer-race)" />
                            </svg>
                        </div>

                        <div class="mb-1 flex items-center justify-center gap-2">
                            <span class="text-2xl" aria-hidden="true">🏁</span>
                            <h2 id="podium-title" class="font-display text-lg font-black uppercase tracking-wider text-zinc-100">
                                Финал на състезанието
                            </h2>
                        </div>
                        <p class="mb-4 text-center text-xs text-zinc-500">
                            {{ trackNameBg(selectedTrack) }} · {{ raceBoardLabel(podiumRace) }}
                        </p>

                        <div class="text-center">
                            <div
                                class="font-display text-5xl font-black tabular-nums"
                                :class="raceResult.position === 1 ? 'text-amber-300' : 'text-white'"
                            >
                                П{{ raceResult.position }}
                            </div>
                            <div v-if="raceResult.position === 1" class="mt-1 text-sm font-bold uppercase tracking-widest text-amber-400">
                                Победа! <span aria-hidden="true">🏆</span>
                            </div>
                            <!-- What the place is worth: the gap to the car ahead (or
                                 behind, for a win) and the best lap (W1.13). -->
                            <p v-if="podiumGapLine" class="mt-1 text-xs tabular-nums text-zinc-300">
                                {{ podiumGapLine }}
                            </p>
                        </div>

                        <!-- Общо време за класацията „Състезание" -->
                        <div class="mt-4 rounded-xl border border-zinc-800 bg-zinc-950/60 px-4 py-3 text-center">
                            <div class="text-[11px] font-semibold uppercase tracking-widest text-zinc-500">Общо време</div>
                            <div class="font-display text-3xl font-black tabular-nums text-zinc-100">
                                {{ formatMs(raceResult.totalMs) }}
                            </div>
                            <div class="mt-0.5 text-xs tabular-nums" :class="raceResult.penalties > 0 ? 'text-red-300' : 'text-zinc-500'">
                                <template v-if="raceResult.penalties > 0">
                                    {{ formatMs(raceResult.raceMs) }} + {{ raceResult.penalties }} × {{ RACE_PENALTY_SECONDS }}&nbsp;с
                                    <span class="text-zinc-400">
                                        ({{ [
                                            raceResult.trackLimits ? `срязвания: ${raceResult.trackLimits}` : null,
                                            raceResult.contactFaults ? `удари: ${raceResult.contactFaults}` : null,
                                        ].filter(Boolean).join(', ') }})
                                    </span>
                                </template>
                                <template v-else>Без наказания</template>
                            </div>

                            <div v-if="raceSubmitting" class="mt-2 text-xs text-zinc-400" role="status">
                                Записване…
                            </div>
                            <div v-else-if="raceSubmitError" class="mt-2 text-xs text-red-400" role="alert">
                                {{ raceSubmitError }}
                                <a
                                    v-if="signedOut"
                                    href="/game/save-lap"
                                    class="inline-flex min-h-11 items-center px-1 text-sm font-semibold text-red-300 underline decoration-red-400/40 underline-offset-4 hover:text-red-200"
                                >Вход</a>
                            </div>
                            <div v-else-if="raceMeta" class="mt-2 flex flex-wrap items-center justify-center gap-2 text-xs">
                                <span
                                    v-if="raceMeta.personal_best"
                                    class="rounded-full bg-emerald-500/20 px-2.5 py-1 font-semibold text-emerald-300"
                                >
                                    Личен рекорд!
                                </span>
                                <span class="text-zinc-300">
                                    №{{ raceMeta.rank }} в класацията „Състезание“ ({{ raceBoardLabel(podiumRace) }})
                                </span>
                            </div>
                            <div v-else-if="!raceHasTrace" class="mt-2 text-xs text-zinc-500">
                                Състезанието е твърде дълго за запис — не влиза в класацията.
                            </div>
                            <!-- A guest's race, as the lap dialog does it (ux-07): the
                                 footer's primary is „Регистрирай се и запази
                                 състезанието“ (register?src=game comes back to /game,
                                 RegisteredUserController::create); here the promise and
                                 the way in for someone who already has a profile
                                 (/game/save-lap goes through /login and back). The
                                 stash is sent on mount, for 24 h. -->
                            <div v-else-if="!authUser" class="mt-2 text-xs text-zinc-300">
                                <p v-if="guestSaveKept && guestSaveKept < raceResult.totalMs" class="text-[11px] text-zinc-400">
                                    Тук пазим по-бързото ти състезание на тази писта: {{ formatMs(guestSaveKept) }}. Регистрирай се и то влиза в класацията само.
                                </p>
                                <p v-else-if="guestSaveKept" class="text-[11px] text-zinc-400">
                                    Регистрирай се и те връщаме тук — времето влиза в класацията само. Пазим го 24 часа.
                                </p>
                                <p class="mt-1 text-sm text-zinc-300">
                                    Вече имаш профил?
                                    <a
                                        href="/game/save-lap"
                                        class="inline-flex min-h-11 items-center font-semibold text-red-300 underline decoration-red-400/40 underline-offset-4 hover:text-red-200"
                                    >Вход</a>
                                </p>
                            </div>
                        </div>

                        <!-- Задочна битка: общото време срещу реалното състезание на съперника -->
                        <div
                            v-if="raceResult.rival"
                            class="mt-3 rounded-xl border border-fuchsia-500/30 bg-fuchsia-500/10 px-4 py-2 text-center text-sm text-zinc-200"
                        >
                            Срещу {{ raceResult.rival.name }}:
                            <span
                                class="font-display font-bold tabular-nums"
                                :class="raceResult.rival.deltaMs <= 0 ? 'text-emerald-300' : 'text-red-300'"
                            >{{ bgSignedSeconds(raceResult.rival.deltaMs, 3) }}</span>
                            <div class="text-xs text-zinc-400">{{ raceResult.rival.deltaMs <= 0 ? 'Би го!' : 'Този път не стигна.' }}</div>
                        </div>

                        <!-- Класирането: време + наказания; ботовете зад теб доизкарват.
                             Above the share bar: the player's own row was three
                             screens down on a phone held sideways (ux-07). -->
                        <ol class="mt-4 space-y-1 border-t border-zinc-800 pt-3">
                            <li
                                v-for="row in raceResult.classification ?? []"
                                :key="row.position"
                                class="flex items-baseline justify-between gap-3 text-sm"
                                :class="row.isPlayer ? 'font-bold text-fuchsia-300' : 'text-zinc-300'"
                            >
                                <span class="min-w-0 truncate">
                                    <span class="tabular-nums text-zinc-500">{{ row.position }}.</span>
                                    {{ row.isPlayer ? 'Ти' : row.name }}
                                    <span
                                        v-if="row.fastestLap"
                                        class="ml-1 rounded bg-fuchsia-600/30 px-1 text-[10px] font-bold text-fuchsia-200"
                                        :title="`Най-бърза обиколка ${formatMs(row.bestLapMs)}`"
                                    >⏱ {{ formatMs(row.bestLapMs) }}</span>
                                    <span v-if="row.penalties > 0" class="ml-1 text-[11px] font-semibold text-red-300">+{{ row.penalties * RACE_PENALTY_SECONDS }}&nbsp;с</span>
                                </span>
                                <span class="shrink-0 font-display text-xs font-bold tabular-nums text-zinc-400">
                                    {{ classificationTime(row) }}
                                </span>
                            </li>
                        </ol>
                        <p v-if="!raceResult.final" class="mt-2 text-center text-[11px] text-zinc-500" role="status">
                            Временно класиране — полето още финишира.
                        </p>

                        <!-- Share the race: the text names the place; the link races
                             against this very race once the server accepted it. -->
                        <GameShareBar
                            class="mt-3"
                            kind="race"
                            :track-slug="selectedTrack.slug"
                            :track-name="trackNameBg(selectedTrack)"
                            :position="raceResult.position"
                            :total-ms="raceResult.totalMs"
                            :penalties="raceResult.penalties ?? null"
                            :track-limits="raceResult.trackLimits ?? null"
                            :contact-faults="raceResult.contactFaults ?? null"
                            :laps="podiumRace.laps"
                            :level="podiumRace.level"
                            :rivals="RIVAL_COUNT"
                            :unofficial="!authUser"
                            :race-rival-user-id="shareRaceRivalId"
                            :player-name="authUser?.name ?? null"
                            :outline="trackOutline"
                            :lead="raceShareLead"
                            @shared="onShared"
                        />

                        <!-- Подиумът: 2-1-3 -->
                        <div class="mt-5 flex items-end justify-center gap-2">
                            <div
                                v-for="slot in [2, 1, 3]"
                                :key="slot"
                                class="flex w-24 flex-col items-center"
                            >
                                <div
                                    class="mb-1 w-full truncate text-center text-[11px] font-semibold"
                                    :class="raceResult.standings[slot - 1]?.isPlayer ? 'text-fuchsia-300' : 'text-zinc-300'"
                                >
                                    {{ raceResult.standings[slot - 1]?.isPlayer ? 'Ти' : raceResult.standings[slot - 1]?.name }}
                                </div>
                                <div
                                    class="flex w-full items-start justify-center rounded-t font-display text-lg font-black tabular-nums"
                                    :class="[
                                        slot === 1 ? 'h-16 bg-amber-400/90 text-zinc-900'
                                            : slot === 2 ? 'h-12 bg-zinc-400/90 text-zinc-900'
                                            : 'h-9 bg-amber-700/90 text-zinc-100',
                                    ]"
                                >
                                    {{ slot }}
                                </div>
                            </div>
                        </div>

                        <!-- On a phone here, so that the pinned actions stay one row. -->
                        <button v-if="feedbackDue && isMobile" type="button" class="mt-3 min-h-11 w-full rounded-xl px-4 py-2 text-sm text-zinc-300 hover:bg-zinc-800" @click="openGameFeedback">Мнение за играта</button>

                        <!-- ODbL: the full source line here; while driving a phone
                             shows only the short credit under the minimap (W1.13). -->
                        <p class="mt-4 text-center text-[10px] leading-snug text-zinc-500">
                            Трасе © OpenStreetMap contributors · височини OpenTopoData<template v-if="settings.radioVoice"> · глас elevenlabs.io</template>
                        </p>
                    </div>

                    <!-- One red button, one row (the result's, W6.10): a player's three
                         take 373 of the panel's 414 px. A guest's race leads with
                         signing up on a row of its own (it keeps the race), and
                         „Ново състезание“ steps back but keeps the first focus, as
                         in the lap dialog. -->
                    <div class="flex shrink-0 flex-wrap gap-2 border-t border-white/10 bg-zinc-950/75 p-3 backdrop-blur sm:p-4">
                        <a
                            v-if="raceGuestLead"
                            :href="route('register', { src: 'game' })"
                            class="inline-flex min-h-11 basis-full items-center justify-center rounded-xl bg-[#e10600] px-4 py-2.5 text-center text-sm font-bold uppercase tracking-wider text-white transition hover:bg-[#ff0800]"
                        >
                            {{ guestSaveKept ? 'Регистрирай се и запази състезанието' : 'Регистрирай се' }}
                        </a>
                        <button
                            ref="podiumCta"
                            type="button"
                            class="min-h-11 grow whitespace-nowrap rounded-xl text-sm transition"
                            :class="raceGuestLead
                                ? 'border border-zinc-700 px-2.5 font-semibold text-zinc-200 hover:bg-zinc-800'
                                : 'bg-[#e10600] px-4 font-bold uppercase tracking-wider text-white hover:bg-[#ff0800]'"
                            @click="newRace"
                        >
                            Ново състезание
                        </button>
                        <!-- The lap from the grid is not kept, so a sprint has nothing to show again. -->
                        <button
                            v-if="podiumRace.laps > 1"
                            type="button"
                            class="inline-flex min-h-11 min-w-11 items-center justify-center whitespace-nowrap rounded-xl border border-zinc-700 px-2.5 text-sm font-semibold text-zinc-300 transition hover:bg-zinc-800 disabled:cursor-wait disabled:opacity-60"
                            aria-label="Повторение"
                            title="Повторение"
                            :disabled="replayLoading"
                            :aria-busy="replayLoading"
                            @click="playReplay"
                        >
                            <GameIcon name="replay" class="h-5 w-5" :class="{ 'motion-safe:animate-pulse': replayLoading }" />
                        </button>
                        <button
                            type="button"
                            class="min-h-11 whitespace-nowrap rounded-xl border border-zinc-700 px-2.5 text-sm font-semibold text-zinc-300 transition hover:bg-zinc-800"
                            @click="quit"
                        >
                            Смени пистата
                        </button>
                        <div v-if="feedbackDue && !isMobile" class="flex basis-full justify-center">
                            <button type="button" class="min-h-11 rounded-xl px-4 py-2 text-sm text-zinc-300 hover:bg-zinc-800" @click="openGameFeedback">Мнение за играта</button>
                        </div>
                    </div>
                </div>
            </div>
        </Transition>
    </Teleport>
</template>
