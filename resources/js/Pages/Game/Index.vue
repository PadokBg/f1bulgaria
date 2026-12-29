<script>
/**
 * The Game chunk's import, at module scope on purpose. Vite's preload helper
 * keeps the function it wraps reachable for the rest of the page's life (its
 * load/error listeners stay on a CSS <link> it adds). An arrow created inside
 * startGame would keep that call's scope, and so its Game, alive with it.
 * A desktop's room chunk starts with it: startGame waits for its `roomReady`.
 */
const importGameModule = () => import('@/game/Game.js');

/**
 * What GameDriveNotes.vue's parts take from lapTargets.js, which this chunk
 * holds. A lazy chunk may take from the page's chunk only what this module
 * itself exports: with anything else Rollup makes the page an anonymous
 * `_Index` chunk, it drops out of the Vite manifest and /game answers 500.
 */
export { hotlapToastText, reactionText } from '@/game/lapTargets.js';
</script>

<script setup>
import PublicLayout from '@/Layouts/PublicLayout.vue';
import GameLobbyHero from '@/Components/Game/GameLobbyHero.vue';
import GameLockNotice from '@/Components/Game/GameLockNotice.vue';
import GameBoardEmpty from '@/Components/Game/GameBoardEmpty.vue';
import GameTrackCard from '@/Components/Game/GameTrackCard.vue';
import GameFailurePanel from '@/Components/Game/GameFailurePanel.vue';
import GameBoardTargetRow from '@/Components/Game/GameBoardTargetRow.vue';
import GameCoachHint from '@/Components/Game/GameCoachHint.vue';
import GamePredictionLine from '@/Components/Game/GamePredictionLine.vue';
import GameSteerPad from '@/Components/Game/GameSteerPad.vue';
import GameSteerIcon from '@/Components/Game/GameSteerIcon.vue';
import GameIcon from '@/Components/Game/icons/GameIcon.vue';
import GameStage from '@/Components/Game/GameStage.vue';
import HudCell from '@/Components/Game/GameStage.vue';
import { bgGap, bgKilometres, bgSeconds } from '@/game/bgFormat.js';
import { browserHintsSync, detectBrowserHints } from '@/game/browserHints.js';
import { circuitFor, lookFor } from '@/game/circuits.js';
import { cameraForGame, cockpitLoadFor, syncedCamera } from '@/game/cockpitFallback.js';
import { isLowPowerDevice, isMobileDevice } from '@/game/device.js';
import { failureBeacon, failureContext, sessionErrorData } from '@/game/failureBeacon.js';
import { BLOCK_WAIT_MS, RECOVERY_COPY, classify, isChunkLoadError, tagFailure, technicalDetails } from '@/game/failureCopy.js';
import {
    HINT_DURATION_MS, HINT_ORDER, SAFE_GRAPHICS_MARK, SETTINGS_FORM, autoThrottleFor, hintTriggers, initialMode, isFirstRun,
    landingPlan, loadSeenHints, markFirstRunDone, markHintSeen, markThrottleAsked, nextHint, refitOldSave,
    settingsPredateRelease, throttleAsked, throttleQuestionDue,
} from '@/game/firstRun.js';
import { OFFICIAL_GHOST_NAME, invalidReasonCopy, splitChip, targetLabel, unofficialTimeLine } from '@/game/lapTargets.js';
import {
    RACE_FORMAT_OPTIONS, RACE_LEVEL_OPTIONS, boardKeyOf, isRaceLaps, isRaceLevel, lapsPhrase, prestartRaceLine,
    raceBoardLabel, raceChoiceFor, raceGoalLine, readBoardKey,
} from '@/game/raceLevels.js';
import { createLobbyPrefetcher } from '@/game/lobbyPrefetch.js';
import { createNaturePrefetcher, natureFilesFor, peekQuality } from '@/game/naturePrefetch.js';
import {
    FRAME_STALL_MS, IMPORT_IDLE_TIMEOUT_MS, LOAD_BAR_START, LOAD_IDLE_TIMEOUT_MS, LOW_POWER_FRAME_STALL_MS, WATCHDOG_INTERVAL_MS,
    advanceLoadBar, decideRecovery, initialRecoveryState, isFrameStalled, isLateCheck, isLoadStalled, isRepeatLoss,
    rebuildDuration, rebuildResume, stalledLoad,
} from '@/game/recoveryPolicy.js';
import { createSessionTracker, firstMinuteData, loadNumbers, sendGameVisit, sendSessionEvents, sessionDeviceContext } from '@/game/sessionTracker.js';
import { probeWebGL, watchContextCreation, withCreationResult } from '@/game/webglProbe.js';
import { formatDelta, formatGap, formatLapTime, formatSeconds, splitDurations, timingState } from '@/game/format.js';
import { shouldCaptureGameKey } from '@/game/keyboard.js';
import { ONBOARD_STYLE_MODES, ONBOARD_STYLES, defaultOnboardStyle } from '@/game/onboardStyle.js';
import { createTouchControls, liveTouchControls } from '@/game/touchControls.js';
import { createTiltSteer } from '@/game/tiltSteer.js';
import { needsSignIn, pendingRunMs, pendingRuns, refusedForGood, sendPendingRuns, stashPendingRun } from '@/composables/usePendingGameRun.js';
import { isInAppBrowser } from '@/utils/inAppBrowser';
import { usePage } from '@inertiajs/vue3';
import { Teleport, computed, defineAsyncComponent, h, nextTick, onBeforeUnmount, onMounted, provide, ref, shallowRef, watch } from 'vue';

// Result-only components load with the first result (or the feedback form),
// not with the lobby every visitor waits for: the page chunk is on the
// critical path of „Lobby visible“.
const GameFeedbackForm = defineAsyncComponent(() => import('@/Components/Game/GameFeedbackForm.vue'));

// ── The page's lazy parts (step 7 W1, critic C3) ─────────────────────────
// The result (with the share bar and the analysis), the podium, the full
// pre-start settings and the pause sheet are chunks of their own: their
// templates were the bulk of the page chunk that every visitor waits for
// before the lobby. The settings start loading with the Game chunk (the
// pre-start opens with them), the rest after „Карай“ (lazyPartsWanted), long
// before a lap can end. They read the page's own state and actions, under
// the same names (provide at the end of this script).
const loadPrestartSettings = () => import('@/Components/Game/GamePrestartSettings.vue');
const GamePrestartSettings = defineAsyncComponent(loadPrestartSettings);
// A failed chunk (a deploy replaced the hashed file under an open page; the
// browser keeps a failed import() for the page's life) gets lazyFallback:
// the time and the way on, never an inert page with no dialog on it.
const lazyDialog = (loader, kind) => defineAsyncComponent({ loader, errorComponent: () => lazyFallback(kind) });
const GameResultDialog = lazyDialog(() => import('@/Components/Game/GameResultDialog.vue'), 'result');
const GamePodiumDialog = lazyDialog(() => import('@/Components/Game/GamePodiumDialog.vue'), 'podium');
// The pause sheet can be wanted before its chunk lands (a pause or a call
// right after „Карай“ on a slow link): the stand-in shows meanwhile — the
// toolbar is inert under a held pause, and a phone has no P key to leave it.
const GamePauseSheet = defineAsyncComponent({
    loader: () => import('@/Components/Game/GamePauseSheet.vue'),
    loadingComponent: () => lazyFallback('pause'),
    errorComponent: () => lazyFallback('pause'),
    delay: 200,
});
// The hotlap's toast, the race start's reaction and the lite-mode offer (W5).
const GameDriveNotes = defineAsyncComponent(() => import('@/Components/Game/GameDriveNotes.vue'));
// Mounted from the first „Карай“ on (they fetch as they mount).
const lazyPartsWanted = ref(false);
// The drive notes once their chunk is here. Until then, and for good when it
// cannot load, the page drives on without them.
const driveNotes = ref(null);

const props = defineProps({
    tracks: { type: Array, default: () => [] },
    // Slug на „пистата на уикенда" — там, където Ф1 кара в момента. Извън
    // сезона е пистата от ротацията (weekTrackKind === 'rotation'): тогава
    // няма състезателен уикенд и текстът казва „Зимна купа“.
    weekTrack: { type: String, default: null },
    weekTrackKind: { type: String, default: null },
    gameFeedback: { type: Object, default: () => ({ eligible: false, last_session_id: null, submitted: false }) },
    // Текущите версии на симулацията и на състезанието. Заделеният бег на
    // гост се отхвърля, ако междувременно някоя от тях е вдигната.
    simVersion: { type: Number, default: 0 },
    raceVersion: { type: Number, default: 0 },
    // The track a phone's first run starts on (config game.first_run_track,
    // null when the catalogue lacks it). An explicit ?track= always wins.
    firstRunTrack: { type: String, default: null },
    // The signed-in player has a counted solo lap: never a first run.
    hasCountedLap: { type: Boolean, default: false },
    // Slugs with no counted solo lap yet: the first valid time is still free.
    freeTracks: { type: Array, default: () => [] },
    // Bulgarian short names by slug („Ред Бул Ринг“), for the copy and the
    // shares. index.json names are Latin and some carry sponsor brands.
    trackNames: { type: Object, default: () => ({}) },
    // The lobby as the season (W5.9): [{slug, round, dateUtc, status}], every
    // track once, in display order.
    seasonTracks: { type: Array, default: () => [] },
    // The real lap records by slug: {time, driver, year} or null (W5.11).
    lapRecords: { type: Object, default: () => ({}) },
    // Nikola Tsolov races on the week's track (Formula 2, H2).
    tsolovHere: Boolean,
    // The prediction league's line: {raceNameBg, lockAtUtc, guest, url} or null.
    nextPredictionCta: Object,
    // The lobby's warm-up URLs (W1.16, GameController from the Vite
    // manifest): { chunk, car, worklet }, each a same-origin path or null.
    lobbyAssets: { type: Object, default: null },
});

// Опростени контури за каталога, извлечени от същите GPS точки в
// public/game-tracks/*.json. Така картите имат истинския силует на пистата,
// без да теглим 24-те големи JSON файла преди играчът да е избрал трасе.
const TRACK_OUTLINES = Object.freeze({
    monza: 'M 27.3 38.6 L 29.3 62.1 L 31 63.2 L 29.9 68.6 L 30.3 75.1 L 32.8 80.9 L 40.2 85.4 L 57.7 86.8 L 58.7 88.5 L 69.6 91.8 L 72.5 91.2 L 74.1 79.2 L 60 71.1 L 41.3 54.6 L 41.2 50.8 L 38.6 47.1 L 34.2 9.3 L 31.9 8 L 29.4 8.7 L 26.1 13.7 L 25.7 23.9 L 27.3 38.6 Z',
    spa: 'M 39.7 83.1 L 35.4 91.9 L 46.8 85.3 L 58.8 72.7 L 60.3 67.5 L 67.4 55.1 L 75.9 25 L 73.5 21.9 L 74 15.7 L 63.1 8.1 L 61.1 8.6 L 60.6 10.7 L 66.1 14.7 L 66.6 16.3 L 62.3 34.8 L 59.5 37.4 L 55.4 37.6 L 52.4 36.2 L 45.4 21.2 L 43.1 20.3 L 37.6 21.4 L 31.6 13.2 L 29.3 13.4 L 24.3 18.1 L 24.3 20.6 L 27.4 26.7 L 32.6 31.8 L 43.3 38.1 L 48.5 48 L 44.2 64.5 L 43.8 70.5 L 46.3 71.7 L 39.7 83.1 Z',
    silverstone: 'M 54.8 91.2 L 65.3 91.9 L 68.9 89.2 L 71.2 80.5 L 72.1 66.9 L 74.3 62.1 L 72.5 54.2 L 75.1 48.2 L 74 46 L 68.7 42.1 L 50.7 10.2 L 46.8 8 L 43.7 9.4 L 40.3 15.4 L 32.5 24.4 L 29.4 22.8 L 28 23.3 L 24.9 29.6 L 40.6 50.2 L 51.8 50.2 L 61.4 57.1 L 64.4 51.3 L 66.4 51.9 L 67.9 56.4 L 67.6 60.2 L 44.5 81.4 L 42.2 82.3 L 39.8 81.6 L 38.6 76.2 L 37.3 75 L 35 75.1 L 33.7 76.7 L 37 84.9 L 41 88.9 L 54.8 91.2 Z',
    monaco: 'M 30.7 53.8 L 44.1 56.9 L 51.4 60.1 L 61.7 62.7 L 64.5 67.6 L 63.2 71.9 L 59.7 75.6 L 60.8 79.1 L 70.3 91.8 L 72.7 91 L 73.3 87.7 L 76.4 83.3 L 77.5 84.3 L 74.5 88.1 L 74.6 89.7 L 79.7 91.7 L 81.6 91.3 L 81.3 83.1 L 79.3 74 L 76.5 68.8 L 71.4 63.2 L 59.4 57.2 L 48 54.7 L 47 52.6 L 42 52.8 L 24.9 49.7 L 22.8 44.7 L 22.4 38.5 L 25.2 34.8 L 27 25 L 25.2 21.8 L 28 15.5 L 33.6 11.1 L 33.8 9.2 L 29.2 8 L 26.7 8.8 L 21.7 19.2 L 18.3 36.5 L 19.9 51.8 L 30.7 53.8 Z',
    suzuka: 'M 79.7 48.5 L 91.7 33.7 L 91.1 28.8 L 88.2 27.7 L 82.4 35.3 L 77.1 36.7 L 74.6 42.6 L 67.8 44.8 L 67 47.3 L 68.4 52.4 L 66.3 55.1 L 62.6 56.6 L 59.1 56.5 L 55.2 54.3 L 49.9 48.1 L 43.3 47.5 L 40.3 60.5 L 41.6 66.7 L 40.4 66.6 L 35 59.2 L 29 58.1 L 20.1 62.1 L 14.4 72 L 10.4 72.1 L 8.1 70.2 L 8.8 67.4 L 17.3 60.8 L 43.6 51 L 49.6 53 L 58.6 60.7 L 60.8 59.4 L 63.8 61.4 L 67.1 61.2 L 71.3 58.6 L 79.7 48.5 Z',
    red_bull_ring: 'M 64 29 L 42.6 23.7 L 29.2 43.8 L 21 60.7 L 8.1 75.4 L 21.8 76.4 L 44.3 72.5 L 61 71.1 L 61.6 69.1 L 59.7 66.2 L 54.2 62.2 L 49.2 61.3 L 36.2 63.2 L 32.2 61.2 L 31.6 55.6 L 36.9 46.3 L 39.6 44.3 L 43.5 44.8 L 48.2 49.6 L 54 52.1 L 84.8 52.9 L 87.3 51.9 L 89.9 47 L 91.5 38.3 L 84.7 34.7 L 64 29 Z',
    zandvoort: 'M 18.3 53.1 L 30.8 83.4 L 34.3 85.8 L 37 84.4 L 37.7 81.8 L 32.9 69.6 L 32.3 60.7 L 29.9 58.2 L 23 55.2 L 22.6 52.9 L 23.8 50.8 L 26.7 50.4 L 39.7 53.7 L 55.4 51.6 L 60.1 52.9 L 68.2 57.5 L 73.9 58.4 L 87.6 56.8 L 91.3 52.8 L 92 48.4 L 91.1 45.1 L 85 36.3 L 81.4 28.4 L 78 27.1 L 68.7 29.3 L 64.8 32.1 L 63.6 34.5 L 66.3 37.8 L 79.9 42.2 L 80.7 45.8 L 78.4 48.6 L 68.1 49.8 L 56.7 48.8 L 44.8 45.3 L 34.5 40.4 L 31.4 43.8 L 28.7 43.9 L 26.8 40.8 L 30.4 18 L 27.3 14.5 L 19 14.3 L 14 15.5 L 11.2 17.6 L 8.9 21 L 8 25 L 9 30.7 L 18.3 53.1 Z',
    interlagos: 'M 28.6 31.7 L 33.7 11.9 L 36.3 8.3 L 38.7 8.3 L 43.7 12.1 L 50.1 9.4 L 55.8 9.5 L 60 11.8 L 62.9 15.6 L 76.3 65.1 L 75.7 68.7 L 66.2 71.1 L 60.2 69.3 L 42 45.4 L 39.5 44 L 35.1 44.1 L 30.9 46.5 L 28.3 57 L 29.7 60.5 L 36.4 58 L 39.6 61.1 L 38.7 64.1 L 32.8 70.8 L 31.5 76.4 L 32.1 78.8 L 34.4 78.9 L 41.8 71.4 L 48.3 71.1 L 51.5 73.2 L 59.3 85.7 L 59.6 87.5 L 58.1 89.1 L 50 92 L 42.7 90.8 L 34 86.8 L 29.6 82.3 L 23.5 56.8 L 28.6 31.7 Z',
    bahrain: 'M 23.5 52.2 L 25.3 92 L 30.7 87.9 L 39.9 89.8 L 78.1 81.9 L 77.6 78.8 L 66.3 68.8 L 63.3 63.1 L 61.1 62 L 53.5 62 L 42.4 49.7 L 41.2 52.8 L 44.4 73.7 L 43.2 76.8 L 39 79.5 L 37.5 67.9 L 36.4 29.7 L 39.9 28.5 L 45.4 30.5 L 48.2 33.5 L 51.8 41.3 L 56.8 44.3 L 60.9 44 L 68.7 40.2 L 72.1 35.5 L 67.3 31.4 L 25.8 8.2 L 24 8.3 L 21.7 13.4 L 23.5 52.2 Z',
    jeddah: 'M 54.3 27.3 L 50.1 39.7 L 47.8 40.4 L 48.8 44.6 L 47.5 53.3 L 44.6 56.4 L 46 61.1 L 43.6 65.2 L 43.5 69.1 L 46.6 71.6 L 48.2 78.9 L 47.7 90.5 L 45.9 92 L 44 89.3 L 46.2 84.1 L 46.4 80.7 L 44.3 74.1 L 41.4 71.8 L 41 68.8 L 43.5 61.1 L 43.8 55 L 47.2 47.6 L 46.7 39.9 L 49.5 34.6 L 46.6 27.6 L 46.3 23.7 L 50.2 14 L 58.2 8.1 L 58.9 9.9 L 54.3 27.3 Z',
    albert_park: 'M 42.8 30 L 32 40.9 L 32.9 45.2 L 32.1 48.1 L 21 60.3 L 15.7 69.4 L 22.2 72 L 22.8 82.9 L 28.9 87.2 L 39.7 92 L 43.1 89.6 L 50.2 88 L 54.2 83.1 L 56 72.9 L 52.6 66.6 L 51 57.2 L 53.1 48.1 L 61.2 39.7 L 68.9 38.5 L 77.4 31.5 L 80.4 26.5 L 84.3 12.2 L 73.2 8 L 70.9 9.3 L 65.9 17.8 L 61.6 13.9 L 58.9 13.8 L 42.8 30 Z',
    shanghai: 'M 30.3 20.9 L 21.4 19.2 L 16.8 22.3 L 16 26.5 L 17.6 29.6 L 21.9 29.6 L 21.7 24.4 L 23.8 22.8 L 25.8 23.9 L 27 28.8 L 13.3 45.8 L 8 61.1 L 9.7 61.9 L 12.7 59.9 L 22.7 44.6 L 26.8 41.6 L 30.9 41.3 L 34.8 43.2 L 40.2 52.3 L 43.7 54.4 L 48.7 52.7 L 52.6 45.9 L 55.2 46.1 L 58.2 51.7 L 42.9 77.6 L 41 78.9 L 36.7 75.9 L 33.8 79.3 L 33.8 82.8 L 35 85.2 L 40.9 86.7 L 44.5 85.4 L 46.8 83.1 L 92 13.8 L 90.4 13.4 L 86.9 15.5 L 74.8 31.3 L 30.3 20.9 Z',
    miami: 'M 49.5 57.4 L 61.1 49.9 L 57.4 45.8 L 56.9 40.1 L 54 37.7 L 46.6 36.8 L 30.8 45.7 L 27.7 45.7 L 21.8 43 L 14.8 47.1 L 9.5 45.1 L 8.2 40.1 L 9.7 38.8 L 13.9 39.1 L 22.9 37.3 L 37.9 37.8 L 49.1 34 L 55 33.3 L 60.8 34.1 L 76.3 39.8 L 87.1 46.1 L 83.9 49.4 L 83.6 52 L 85.1 53.5 L 89.3 53.6 L 91 55.3 L 92 57.3 L 90.6 58.6 L 91.3 63.6 L 18.7 66.6 L 18.5 64.7 L 23.3 61.5 L 36.8 64.4 L 49.5 57.4 Z',
    imola: 'M 61.3 66.6 L 46.2 69 L 30.5 66.9 L 29.1 63.8 L 23.5 60.5 L 16.5 43 L 17.1 38.6 L 8.4 30.9 L 8.4 28.9 L 25 30.2 L 35.5 28.9 L 38.8 34.8 L 37.1 46.3 L 39.6 50.5 L 62.4 49.9 L 63.7 48.5 L 74.9 53.8 L 84.4 62.6 L 91.8 66.1 L 90.1 71.3 L 88.3 71.6 L 74.4 66.6 L 61.3 66.6 Z',
    catalunya: 'M 69.7 54.5 L 42.8 12 L 40.4 11.6 L 34.3 13.5 L 24.8 8 L 21.1 8.5 L 18.2 10.6 L 15.9 15.2 L 16.7 22.8 L 28 41.2 L 30.2 41.8 L 32.8 40.8 L 35 35.7 L 33.6 31.1 L 26.8 20.2 L 28.1 17.1 L 30 17 L 41.6 22.6 L 49 32.3 L 49.1 34.7 L 44.1 39.3 L 38.9 51.6 L 38.7 55.6 L 39.9 57.8 L 74.1 76.5 L 73.5 79.4 L 69.1 81 L 66 80.5 L 61.1 77.1 L 58 77.4 L 55.7 81.3 L 57.7 84.7 L 65.7 91.2 L 69.5 92 L 81.8 84.7 L 83.7 82.3 L 83.7 76.7 L 69.7 54.5 Z',
    villeneuve: 'M 59.2 31.2 L 61.5 20 L 60.9 11.8 L 63.6 9.5 L 62.2 8 L 57.8 9 L 49.9 15.1 L 49.9 18.5 L 43.2 26 L 42.6 35.3 L 38.9 36 L 37.2 38.8 L 36.7 54.5 L 38.9 64.1 L 42.4 66.3 L 44.6 74.8 L 45.4 83.3 L 44.4 91.9 L 45.5 91.6 L 46.1 86.9 L 52.5 70.8 L 58.5 42.3 L 57.3 40.3 L 59.2 31.2 Z',
    hungaroring: 'M 31.4 28.7 L 13.8 42.6 L 13 45.1 L 15.4 46.2 L 23.6 45 L 39.7 33.5 L 43.8 34.2 L 44.7 37.2 L 40.7 45.9 L 51.7 68.9 L 56 74.9 L 53 87 L 53.4 90 L 55.7 91.9 L 59 91.5 L 63.8 88.2 L 71.1 80.3 L 70.1 76.4 L 73 66.3 L 82.4 62.6 L 81.6 49.5 L 86.9 39.8 L 86.7 36.3 L 69.2 16.4 L 67.4 16.8 L 58.4 25.8 L 54.8 25.8 L 53.8 23.9 L 54.4 21.8 L 63.3 13.6 L 62.7 9.9 L 59.8 8.1 L 56.4 8.9 L 31.4 28.7 Z',
    baku: 'M 85.3 65 L 92 68.5 L 86.3 80.7 L 55.6 67.7 L 54.2 66.2 L 56.9 57.9 L 45.5 51.6 L 45.8 49 L 33.9 39.5 L 32.6 40.1 L 30.4 46.6 L 26.5 47.6 L 24.9 50.1 L 11.2 43.4 L 8 34.7 L 8.8 25.3 L 17.6 20.4 L 21.6 19.5 L 25.6 25.9 L 32.8 32.6 L 34.5 39 L 44.5 46.9 L 85.3 65 Z',
    marina_bay: 'M 90.2 56.5 L 92 41.8 L 88.2 36.6 L 72.8 38 L 70.5 42.3 L 42.8 44 L 32.1 52.6 L 30.5 52.6 L 28.4 48.3 L 23.8 24.6 L 22.5 22.8 L 14.1 30.8 L 13.7 35.4 L 8.2 39.4 L 8.2 41.4 L 19.4 61.2 L 21.9 62 L 30 54.8 L 36.3 65.4 L 55.9 54.9 L 80.1 53.9 L 82.1 57.1 L 78.5 70.6 L 78.8 75.3 L 80.3 77.2 L 83.7 74.6 L 88.1 73.3 L 90.2 56.5 Z',
    americas: 'M 24.8 34.8 L 37.4 26 L 35.2 34.3 L 35.7 37.3 L 44.6 43.9 L 47.1 48.3 L 50.5 50.2 L 52.9 55.9 L 56.7 57.5 L 62.6 55.1 L 68.2 59.7 L 72.1 57.3 L 80.7 59.2 L 91.9 73.7 L 64.8 67 L 38.3 63.3 L 43.5 54.6 L 39.6 54.2 L 36 59.2 L 33.4 59.4 L 37.6 50 L 36.2 46.4 L 32.5 44.5 L 26.8 46 L 20.4 54 L 8.7 49.3 L 8.4 47.8 L 24.8 34.8 Z',
    rodriguez: 'M 23.3 79.1 L 89.7 69.8 L 89.4 64.8 L 92 62.9 L 91.2 58.1 L 73.4 27.9 L 76.2 23.8 L 71 19.9 L 68.9 20.5 L 71 38.7 L 66.2 42.8 L 63.4 47.3 L 53.2 49.5 L 50.4 55 L 42 59.5 L 19.6 63.1 L 17.6 73.6 L 14.8 71.5 L 8.3 73 L 9 76.7 L 12.5 79.9 L 23.3 79.1 Z',
    vegas: 'M 71 17.4 L 74.2 21.2 L 73.5 23.1 L 70.5 23.3 L 64.7 20 L 62 21.1 L 60.3 23.6 L 59.8 59.8 L 60.6 61.8 L 70.7 61.7 L 73.3 63.5 L 75.2 68.2 L 72.8 70.9 L 74.5 75.8 L 54.7 77.8 L 52.1 80.3 L 47.9 88.8 L 39.4 91.9 L 30 74.1 L 26.5 62.1 L 24.9 11 L 31.1 8.1 L 58 8.2 L 64.1 9.8 L 71 17.4 Z',
    losail: 'M 26.9 41.2 L 14.9 62.9 L 14.7 66.4 L 18.5 68.3 L 27.9 62.8 L 31.4 63.1 L 32.8 65.3 L 33.5 76.3 L 46.5 90.9 L 49.4 92 L 54.8 88 L 55.6 85.1 L 46.5 74.1 L 46.8 72 L 48.7 71.5 L 64.3 77.7 L 67.1 77 L 68.3 74.1 L 62.9 66.7 L 60.3 59.5 L 50.2 56.4 L 49 54.8 L 49.2 52.6 L 54.5 48 L 60.2 45.9 L 79.6 46.7 L 82.4 44.5 L 85.6 37.5 L 81 29 L 78.7 27.3 L 63.3 30.1 L 60.7 29.4 L 50.3 9.7 L 47 8 L 43.1 11.4 L 26.9 41.2 Z',
    yas_marina: 'M 49.5 45 L 61.5 46.6 L 62.7 48.5 L 60.1 58.4 L 53.5 61.6 L 51.1 64.8 L 52.6 76.7 L 50.8 90.6 L 49 92 L 47 89.7 L 30.3 37.2 L 33.6 36.7 L 35.7 29.8 L 38.9 25.4 L 52.8 14.4 L 65.8 8 L 68.5 8.8 L 69.7 11.4 L 69.1 13.8 L 67.1 15.4 L 55.9 16.6 L 50.3 20.1 L 48.9 26.3 L 54.3 28 L 54 33.5 L 41.7 32.7 L 38.9 34.1 L 35.7 39.9 L 35.7 42.7 L 49.5 45 Z',
});

const TRACK_CARD_THEMES = Object.freeze({
    day: { accent: '#4ade80', glow: 'rgba(34,197,94,.28)', sky: '#13271f', ground: '#08110d' },
    golden: { accent: '#fbbf24', glow: 'rgba(245,158,11,.32)', sky: '#30200f', ground: '#100b08' },
    overcast: { accent: '#7dd3fc', glow: 'rgba(56,189,248,.22)', sky: '#18252d', ground: '#0a1014' },
    dusk: { accent: '#fb7185', glow: 'rgba(244,63,94,.3)', sky: '#31152c', ground: '#110912' },
    night: { accent: '#a78bfa', glow: 'rgba(124,58,237,.38)', sky: '#111632', ground: '#060711' },
});
const TRACK_PRESET_LABELS = { day: 'Дневна', golden: 'Златен час', overcast: 'Облачно', dusk: 'Здрач', night: 'Нощна' };
const TRACK_BACKDROP_LABELS = { mountains: 'Планини', treeline: 'Парк', skyline: 'Градска', dunes: 'Пустиня', sea: 'Крайбрежна', none: 'Открита' };

const trackLook = (track) => lookFor(track.slug);
const trackCardStyle = (track) => {
    const look = trackLook(track);
    const theme = TRACK_CARD_THEMES[look.preset] ?? TRACK_CARD_THEMES.day;
    const ground = look.terrain?.kind === 'sand' ? '#181008' : theme.ground;
    return {
        '--track-accent': theme.accent,
        '--track-glow': theme.glow,
        '--track-sky': theme.sky,
        '--track-ground': ground,
    };
};
const trackPresetLabel = (track) => TRACK_PRESET_LABELS[trackLook(track).preset] ?? TRACK_PRESET_LABELS.day;
const trackBackdropLabel = (track) => TRACK_BACKDROP_LABELS[trackLook(track).backdrop?.type] ?? 'Писта';
const trackCatalogOutline = (track) => TRACK_OUTLINES[track.slug]
    ?? 'M 18 55 C 18 25 38 10 62 18 C 88 27 90 58 70 78 C 52 96 20 83 18 55 Z';

// Read on the client only (onMounted): SSR and the first client render
// agree on today's ordering, then a phone's first run re-orders the lobby.
const firstRun = ref(false);
const explicitTrackParam = ref(null);

// Which track leads the lobby (firstRun.js): a phone's first run without
// ?track= lands on the first-run track with the race-weekend track in a
// chip; otherwise the weekend track comes first, as before.
const landing = computed(() => landingPlan({
    isMobile: isMobile.value,
    firstRun: firstRun.value,
    explicitTrack: explicitTrackParam.value,
    weekTrack: props.weekTrack,
    firstRunTrack: props.firstRunTrack,
    trackSlugs: props.tracks.map((track) => track.slug),
    seasonOrder: props.seasonTracks.map((entry) => entry.slug),
}));
const trackBySlug = (slug) => props.tracks.find((track) => track.slug === slug) ?? null;
// A track's round and race day, for the card's and the hero's chip.
const seasonOf = (slug) => props.seasonTracks.find((entry) => entry.slug === slug);
const orderedTracks = computed(() => landing.value.order.map(trackBySlug).filter(Boolean));
const featuredTrack = computed(() => orderedTracks.value[0] ?? null);
// The Bulgarian short name for the copy and the shares; Latin as a fallback.
const trackNameBg = (track) => (track ? props.trackNames?.[track.slug] ?? track.name : '');
const weekChip = computed(() => {
    const track = trackBySlug(landing.value.weekChip);
    return track ? { slug: track.slug, name: trackNameBg(track), rotation: props.weekTrackKind === 'rotation' } : null;
});
const firstRunLanding = computed(() => isMobile.value && firstRun.value
    && props.firstRunTrack !== null && landing.value.featured === props.firstRunTrack
    && trackBySlug(explicitTrackParam.value) === null);
const firstRunNote = computed(() => {
    if (!firstRunLanding.value || !featuredTrack.value) {
        return null;
    }
    const name = trackNameBg(featuredTrack.value);
    // Why this track, only where it is true: not every circuit is a short,
    // simple first lap (Monaco is shorter than the Red Bull Ring).
    return featuredTrack.value.slug === 'red_bull_ring'
        ? `Първа обиколка? Започни с ${name} — малко завои, дълги прави. Тръгваш от последната права.`
        : `Първа обиколка? Започни с ${name}. Тръгваш от последната права.`;
});
// D7-19: a link (a promo, a Story, the weekly challenge) brings a phone's
// first run straight to its track, with the same aids as the lobby's first
// run: the compact pre-start, the automatic throttle and the hints (they
// follow the device, not the landing). A street circuit adds a word on its
// walls (circuits.js streetWalls: Monaco, Jeddah, Baku, Singapore, Vegas).
const promoStreetFirstRun = computed(() => compactPreStart.value && isMobile.value
    && selectedTrack.value !== null && selectedTrack.value.slug === explicitTrackParam.value
    && circuitFor(selectedTrack.value.slug)?.streetWalls === true);

// D7-16: Android in-app browsers (Instagram, Facebook, Messenger, Telegram,
// Viber, TikTok) run the game in a WebView, without fullscreen and with
// shares refused. An intent:// link opens the same page in Chrome; without
// Chrome the fallback URL keeps the player where they are. Read on the
// client only (onMounted).
const chromeIntentUrl = ref(null);
onMounted(() => {
    const agent = String(window.navigator.userAgent ?? '');
    if (/Android/i.test(agent) && isInAppBrowser(agent)) {
        const { host, pathname, search, href } = window.location;
        chromeIntentUrl.value = `intent://${host}${pathname}${search}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(href)};end`;
    }
});

// Tracks this page has seen a first time accepted on. freeTracks is a
// page-load prop (and cached on the server for minutes), so without this the
// lobby would keep promising „още е свободно“ right under „Позиция №1“.
const claimedTracks = ref([]);
const claimFreeTrack = (slug) => {
    if (typeof slug === 'string' && !claimedTracks.value.includes(slug)) {
        claimedTracks.value = [...claimedTracks.value, slug];
    }
};
const isFreeTrack = (track) => Boolean(track)
    && props.freeTracks.includes(track.slug)
    && !claimedTracks.value.includes(track.slug);
const freeTrackPromise = (track) => {
    if (!isFreeTrack(track)) {
        return null;
    }
    return authUser.value
        ? `Първото валидно време на ${trackNameBg(track)} още е свободно.`
        : 'Карай като гост. Ако направиш първото време, регистрирай се и то остава твое.';
};

const page = usePage();
const authUser = computed(() => page.props.auth?.user ?? null);
// Камерата от кокпита: за всички при features.game_cockpit, иначе само за
// админите (пробват я на прод, преди да я пуснем).
const cockpitFeature = computed(() => page.props.features?.game_cockpit === true || authUser.value?.is_admin === true);
// Step 7 W3a D7-7: the cockpit chunk failed for good on this page (the Game
// fell back to chase, telemetry cockpit false): its controls go, the saved
// camera stays for the next page. cockpitHold: chase stands in for an onboard
// choice while the lazy cockpit loads (cockpitFallback.js).
const cockpitFailed = ref(false);
const cockpitHold = ref(false);
const cockpitAllowed = computed(() => cockpitFeature.value && !cockpitFailed.value);
// The ultra wave's new graphics (FEATURE_GAME_VISUALS_V2): everyone with the
// flag, otherwise admins only (a soak on production before the phones get it).
const visualsV2 = computed(() => page.props.features?.game_visuals_v2 === true || authUser.value?.is_admin === true);
const hasPlayed = ref(props.gameFeedback.eligible);
const feedbackSessionId = ref(props.gameFeedback.last_session_id);
// Формата се отваря сама само веднъж: докато играчът не е дал мнение (никога)
// и не я е затворил с „Не сега" в този престой. Бутонът остава винаги — може
// да остави ново мнение, но не го врънкаме на всеки изход от пистата.
const feedbackAutoOpen = ref(props.gameFeedback.eligible && !props.gameFeedback.submitted);
const feedbackVisible = ref(feedbackAutoOpen.value);
const feedbackExpanded = ref(false);
const feedbackSaved = ref(false);
const onFeedbackSubmitted = () => {
    feedbackSaved.value = true;
    feedbackVisible.value = false;
    feedbackAutoOpen.value = false;
};
const onFeedbackDismissed = () => {
    feedbackVisible.value = false;
    feedbackAutoOpen.value = false;
};
const sessionTracker = createSessionTracker({
    createSession: async (payload) => (await window.axios.post('/game/session', payload)).data,
    sendEvents: sendSessionEvents,
    onSession: (id, latest) => {
        if (latest) feedbackSessionId.value = id;
    },
    // W4.18: the sound at a run's end. Only short words in small letters pass: one
    // the server refuses would drop the whole batch with the run's end.
    endData: () => {
        const sound = game.value?.sound;
        const status = sound?.audioStatus?.();
        const word = (value) => (typeof value === 'string' && /^[a-z0-9_-]{1,16}$/.test(value) ? value : null);
        const muted = sound?.muted?.();
        return { audio_state: word(status?.state), audio_model: word(status?.model), muted: typeof muted === 'boolean' ? muted : null };
    },
});

// Посещения (вкл. гости): отваряне при mount и гост-опит при всеки старт.
// Регистрираните опити минават през телеметрията; отварянето се брои от
// клиента, защото hover prefetch-ът на менюто е неразличим на сървъра.
// The link labels of this page load (cookieless attribution): our own `src`,
// the utm_* labels and the track the link named. Read on the first record,
// never at setup (SSR has no location), and kept for the page load, so the
// start of a later lap still carries them. Only these keys are read: an ad
// platform's click identifiers stay in the URL unread, and the URL itself is
// left as it is. The server normalises the values and drops bad ones.
let visitLabels = null;
const recordVisit = (kind, data = null, keepalive = false) => {
    if (visitLabels === null) {
        const query = new URLSearchParams(window.location.search);
        visitLabels = Object.fromEntries(
            ['src', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content']
                .map((key) => [key, query.get(key)])
                .filter(([, value]) => value)
        );
        if (query.get('track')) {
            visitLabels.landing = query.get('track');
        }
    }
    // Директно от детектора: при mount isMobile още не е попълнен (по-късен hook).
    const payload = { kind, device: isMobileDevice() ? 'mobile' : 'desktop', ...visitLabels };
    // Every kind but the page view is about the track on the stage, or the
    // one still loading (an abandon).
    if (kind !== 'view') {
        const slug = selectedTrack.value?.slug ?? loadingSlug.value;
        if (!slug) return;
        payload.track = slug;
    }
    // No Performance API leaves the load's numbers empty: no data then.
    if (data && Object.keys(data).length > 0) payload.data = data;
    // A server without a kind answers 422: the visit is a bonus, never an error.
    // A fetch, so that keepalive carries a visit out with the page (W4.18).
    void sendGameVisit(payload, keepalive);
};

// How far a guest gets (the first sector, a finished lap) and every share,
// replay, photo, Story and clip outcome: once per page load and track. A
// signed-in run has its own telemetry (game_sessions), so the progress kinds
// are a guest's only.
const recordedVisits = new Set();
const recordVisitOnce = (kind, data = null) => {
    const slug = selectedTrack.value?.slug;
    if (!slug || (authUser.value && (kind === 'sector1' || kind === 'lap'))) {
        return;
    }
    const key = `${kind}:${data?.outcome}:${slug}`;
    if (recordedVisits.has(key)) {
        return;
    }
    recordedVisits.add(key);
    recordVisit(kind, data);
};

// ── Lobby prefetch: the featured track while the lobby is read, a card on
// a mouse hover or a keyboard focus (lobbyPrefetch.js). Each slug once per
// page load. Never on the server, never where Data Saver or 2G says no.
//
// Never an import(): the browser caches a failed dynamic import() for the
// rest of the page's life (reproduced in Chrome 153 with a dropped request
// and with a 503). A Game chunk import that failed here, on a phone that
// lost signal in the lobby, would fail „Карай“ later too, even with the
// network back, and leave the reload-only failure panel.
//
// The heavy files follow 3 s into the lobby (W1.16): the Game chunk, the
// engine worklet and the car, as plain low-priority fetches into the HTTP
// cache, once per page and only where this page's WebGL probe says the game
// runs. A fetch that fails poisons nothing: the import later just downloads
// it. The URLs are the server's (lobbyAssets: the Vite manifest's hashed
// files and the car's boot URL, GameLobbyAssets).
const LOBBY_WARM_AFTER_MS = 3000;
let lobbyPrefetcher = null;
let prefetchHandle = null;
let lobbyWarmTimer = null;
const canRunGame = () => {
    webglProbeResult ??= probeWebGL();
    return webglProbeResult.webgl2 === true;
};
const prefetchTrack = (slug, options = null) => {
    if (typeof window === 'undefined' || !slug) {
        return;
    }
    lobbyPrefetcher ??= createLobbyPrefetcher({
        fetchImpl: (url, init) => window.fetch(url, init),
        nav: window.navigator,
        carUrl: props.lobbyAssets?.car ?? null,
        chunkUrl: props.lobbyAssets?.chunk ?? null,
        workletUrl: props.lobbyAssets?.worklet ?? null,
        canRunGame,
    });
    const warmed = lobbyPrefetcher.warm(slug, options);
    if (options?.intent === true) {
        // The nature comes behind what every start needs, never beside it.
        void warmed.then(() => {
            if (!selectedTrack.value && !loading.value) {
                lobbyNature().open(slug);
            }
        });
    }
};
// The chosen circuit's trees, grounds and clouds (naturePrefetch.js): 105 to
// 260 KB on a phone, 2.2 to 3.6 MB where High draws them. The questions are the
// constructor's, asked with what startGame will hand it. On a phone a tap on
// another card is the start itself, so only the featured circuit comes early.
let naturePrefetcher = null;
const lobbyNature = () => naturePrefetcher ??= createNaturePrefetcher({
    fetchImpl: (url, init) => window.fetch(url, init),
    nav: window.navigator,
    page: document,
    clock: window,
    circuits: isMobileDevice() ? 2 : 4,
    filesFor: (slug) => (canRunGame() ? natureFilesFor(slug, {
        lowPower: isLowPowerDevice(),
        visualsV2: visualsV2.value,
        quality: safeGraphics.value ? SAFE_GRAPHICS : qualityPatchFor(settings.value.quality),
        memory: peekQuality({
            gpu: sessionHardwareContext().gpu_family ?? null,
            width: window.innerWidth,
            height: window.innerHeight,
            dpr: window.devicePixelRatio,
        }, localStore(), Date.now()),
    }) : []),
});
// A finger scrolling past a card is not interest, and a tap focuses the card
// right before its click starts the same downloads: a phone would fetch them
// twice. So a card warms on a mouse hover or a keyboard focus only.
const prefetchOnHover = (event, slug) => {
    if (event?.pointerType === 'mouse') {
        prefetchTrack(slug);
        lobbyNature().choose(slug);
    }
};
const prefetchOnFocus = (event, slug) => {
    let keyboard = false;
    try {
        keyboard = event?.target?.matches?.(':focus-visible') === true;
    } catch {
        keyboard = false;
    }
    if (keyboard) {
        prefetchTrack(slug);
        lobbyNature().choose(slug);
    }
};
const scheduleLobbyPrefetch = () => {
    const run = () => {
        prefetchHandle = null;
        if (!selectedTrack.value && !loading.value) {
            prefetchTrack(featuredTrack.value?.slug);
        }
    };
    prefetchHandle = typeof window.requestIdleCallback === 'function'
        ? { idle: window.requestIdleCallback(run, { timeout: 4000 }) }
        : { timer: window.setTimeout(run, 2000) };
    lobbyWarmTimer = window.setTimeout(() => {
        lobbyWarmTimer = null;
        if (!selectedTrack.value && !loading.value) {
            prefetchTrack(featuredTrack.value?.slug, { intent: true });
        }
    }, LOBBY_WARM_AFTER_MS);
};
onBeforeUnmount(() => {
    window.clearTimeout(lobbyWarmTimer);
    naturePrefetcher?.stop();
    if (prefetchHandle?.idle !== undefined) {
        window.cancelIdleCallback?.(prefetchHandle.idle);
    } else if (prefetchHandle?.timer !== undefined) {
        window.clearTimeout(prefetchHandle.timer);
    }
});

// The GPU family of this attempt's WebGL probe: per-family failure rates need
// the runs that did NOT fail as the base, and the family is all that takes.
// The texture-unit count goes with failure reports only: the privacy policy
// lists it there and not in the run summary, which is kept. Unknown is left
// out (the server drops nulls anyway).
const sessionHardwareContext = () => {
    const { gpu_family } = failureContext({ probe: webglProbeResult, brave: browserHints.value.brave });
    return gpu_family === undefined ? {} : { gpu_family };
};

// W4.18: the load's marks under TELEMETRY's names (loadNumbers reads the
// latest of each). The page sets them at the moments Game.js would: the
// click, the constructor's return, `ready` resolving and onAttemptStart
// (scripts/game/page-load-marks-selftest.mjs). A fresh Resource Timing buffer
// at the click: a full one (250 entries) would hide the load's files.
const markLoad = (name) => {
    try {
        if (name === 'click') performance.clearResourceTimings();
        performance.mark(`padok:${name}`);
    } catch {
        // No User Timing: the numbers stay unknown.
    }
};
// The load's numbers ride on its first attempt only.
let loadNumbersDue = false;
// The page load's first minute from its first start: Game's program count
// and longest frame (INT) and the quality steps it took, sent once, at 60 s
// or at the run's end if that comes first (a player's heartbeat needs the
// run still live).
let firstMinute = null; // { steps, timer } while it runs, false once sent
const sendFirstMinute = (keepalive = false) => {
    if (!firstMinute) return;
    window.clearTimeout(firstMinute.timer);
    const steps = firstMinute.steps;
    firstMinute = false;
    let stats = null;
    try {
        stats = game.value?.firstMinuteStats?.();
    } catch {
        // A broken game has no numbers; the steps still count.
    }
    const data = firstMinuteData(stats, steps);
    if (authUser.value) sessionTracker.heartbeat(data);
    else recordVisit('start', data, keepalive);
};

const beginTrackingAttempt = () => {
    markLoad('started');
    if (!selectedTrack.value) return;
    // A new attempt ends the run before it (a restart, R included).
    sendFirstMinute();
    const load = loadNumbersDue ? loadNumbers() : null;
    loadNumbersDue = false;
    firstMinute ??= { steps: 0, timer: window.setTimeout(sendFirstMinute, 60_000) };
    if (!authUser.value) {
        recordVisit('start', load);
        return;
    }
    hasPlayed.value = true;
    feedbackSaved.value = false;
    feedbackSessionId.value = null;
    sessionTracker.start({
        track: selectedTrack.value.slug, device: isMobile.value ? 'mobile' : 'desktop',
        mode: rivals.value === 'race' ? 'race' : 'solo',
        context: {
            ...sessionDeviceContext({ brave: browserHints.value.brave }), ...sessionHardwareContext(),
            controls: isMobile.value ? controlMode.value : 'keyboard', graphics: settings.value.quality, transmission: transmission.value, sim_version: game.value.simVersion,
            // The FEATURE_GAME_VISUALS_V2 soak is judged per tier from these (ultra-plan §7).
            render_tier: game.value.renderTierName ?? null, visuals_v2: game.value.visualsV2 === true,
        },
    }, load ?? {});
    sessionTracker.pause(game.value.paused || document.hidden);
};

const openGameFeedback = () => {
    quit();
    feedbackExpanded.value = true;
    feedbackVisible.value = true;
    nextTick(() => document.getElementById('game-feedback-area')?.scrollIntoView({ block: 'start' }));
};

let sessionHeartbeat = null;
const onSessionVisibility = () => {
    if (document.hidden) sessionTracker.pause(true, 'page_hidden');
};
const onSessionPageHide = (event) => {
    // W4.18: a load left before „Карай“ (bfcache included: most leave by Back).
    if (loadStage !== null) recordVisit('abandon', null, true);
    sendFirstMinute(true);
    if (event.persisted) sessionTracker.pause(true, 'page_hidden');
    else sessionTracker.end('page_left', {}, true);
};
onMounted(() => {
    recordVisit('view');
    sessionHeartbeat = window.setInterval(() => sessionTracker.heartbeat(), 20_000);
    document.addEventListener('visibilitychange', onSessionVisibility);
    window.addEventListener('pagehide', onSessionPageHide);
    // Brave answers navigator.brave only asynchronously (bounded, never throws).
    void detectBrowserHints().then((hints) => {
        if (pageAlive) {
            browserHints.value = hints;
        }
    });
    visibleSince = performance.now();
    watchdogTimer = window.setInterval(watchdogTick, WATCHDOG_INTERVAL_MS);
    document.addEventListener('visibilitychange', onWatchdogWake);
    window.addEventListener('focus', onWatchdogWake);
});

const canvas = ref(null);
// The rivals' tags over the canvas (Game's rivalTags.js: „3 КОЛ"), the
// non-colour cue that tells the rivals apart. Game owns its spans.
const rivalTagLayer = ref(null);
const gameStage = ref(null);
const game = shallowRef(null);
let returnTrackSlug = null;
let gameScrollState = null;
// Класът Game (динамичен import) — пазим го за статичните константи
// (RACE_TOTAL_LAPS), без да влачим модула в основния бъндъл.
let GameClass = null;
const selectedTrack = ref(null);
const loading = ref(false);
const loadingSlug = ref(null); // картата, върху която върти спинерът преди pre-start екрана
// The load bar (recoveryPolicy.js advanceLoadBar, W5.3): Game's progress, forward only. `indeterminate` is a phase
// that only says it runs (the shaders compile): a label and a pulse there, not a percentage.
const loadBar = shallowRef(LOAD_BAR_START);
let gameLoadRun = 0; // отменя стар async load, без неговият finally да пипа следващия

// ── Failures: one panel, automatic recovery, telemetry (white-screen plan) ──
const failure = shallowRef(null); // failureCopy.classify() output shown by GameFailurePanel
const failureDetails = shallowRef([]); // technicalDetails(): displayed on the device only, never sent
const recoveryNotice = ref(null); // RECOVERY_COPY text while the game recovers on its own
// A lost context is rebuilt on the same stage: this covers the dead canvas
// until the new game's pre-start screen is up.
const stageRecovering = ref(false);
// Bumped for every rebuild: a fresh <canvas>, because dispose() forces the old
// one's context lost and a new renderer there would get that dead context.
const canvasKey = ref(0);
const browserHints = ref(browserHintsSync());
let webglProbeResult = null; // one probe per page load; cleared after a failure (a block may lift)
let recoveryState = initialRecoveryState();
let failureTrack = null; // { track, rivalUserId, raceRivalUserId, raceBoard } of the latest start, for every retry
let loadStage = null; // 'probe' | 'load' | 'create' | 'warmup' of the CURRENT startGame
let loadWatch = null; // { run, lastProgressAt, importPending, reject } while startGame waits (idle timeout)
// A lost context under the result, podium or TV replay: the rebuild waits
// until the player leaves the result (newLap, newRace); quit drops it.
let deferredRebuild = null; // the lost run's report (handleFailure)
let attemptCount = 0;
let attemptStartedAt = 0;
let pageAlive = true;
let watchdogTimer = null;
let watchdogCheckAt = null;
let visibleSince = 0;
// An abandoned attempt must not overwrite the stage of the one that replaced it.
const setLoadStage = (run, stage) => {
    if (run === gameLoadRun) {
        loadStage = stage;
    }
};
const markLoadProgress = (run) => {
    if (loadWatch?.run === run) {
        loadWatch.lastProgressAt = performance.now();
    }
};
const transmission = ref('auto'); // 'auto' | 'manual' (ръчна: W нагоре, S надолу)
// 'solo' (чиста обиколка) | 'race' (AI съперници на пистата). The first run
// is solo; onMounted applies initialMode (links, ?mode=, the remembered pick).
const rivals = ref('solo');
const RIVAL_COUNT = 5;
// Дублира Game.RACE_TOTAL_LAPS само докато класът не е зареден (pre-start
// текстът се показва преди setOpponents да го изпрати през телеметрията).
const RACE_TOTAL_LAPS_FALLBACK = 3;
// Дублира race.js RACE_PENALTY_MS / 1000 — race.js не се внася тук, за да не
// влачи симулацията в чънка на страницата (GameRaceLeaderboardTest ги пази в синхрон).
const RACE_PENALTY_SECONDS = 5;
// Мобилно управление: четири ясни бутона по подразбиране. Накланянето остава
// опция само за волана; газта и спирачката винаги са под десния палец.
const controlMode = ref('buttons'); // 'tilt' | 'buttons'
const preStart = ref(false); // pre-start екран (избор трансмисия + управление) преди обиколката
const isMobile = ref(false); // телефон/тъч → landscape сцена + екранни педали
const mobileDriving = ref(false); // landscape ограничението важи едва след „Карай"
const mobilePortrait = ref(false);
// Портретен viewport по време на каране: сцената и диалозите се завъртат на 90°
// с CSS вместо пауза „завърти телефона". При заключена ротация телефонът в
// ръката е пейзажен, а браузърът остава портретен — паузата никога не падаше
// (прод, 09.2026: двама играчи се отказаха на нея). Без заключване ОС-ът
// завърта viewport-а, пейзажът става истински и завъртането изчезва само.
const forcedLandscape = computed(() =>
    isMobile.value && mobileDriving.value && mobilePortrait.value
);
let mobilePresentationRun = 0;
// Desktop: the stage covers the viewport and the site header/footer are hidden
// (enterImmersive). pauseHeld: the pause menu after stepping out mid-lap.
const immersive = ref(false);
const pauseHeld = ref(false);
const tiltError = ref(false); // накланянето не е достъпно/разрешено
const lowPower = ref(false); // Game.lowPower — CSS speed vignette само там (десктопът има шейдър)
const prefersReducedMotion = ref(false);

// ── Настройки на играча: persist в localStorage ───────────────────────────
// muted/volume = null означава „още не е избирано" — тогава приемаме
// стойността, която sound.js вече пази под своя ключ от стари сесии.
const SETTINGS_KEY = 'padok-game-settings';
const DEFAULT_SETTINGS = Object.freeze({
    camera: 'chase',
    muted: null,
    volume: null,
    quality: 'auto',
    motionBlur: true,
    weather: 'dry',
    compactHud: false,
    radioVoice: true,
    // Desktop: "Карай" enters fullscreen and the immersive layout (no site
    // header). Phones keep their own presentation (requestMobileLandscape).
    fullscreen: true,
    // Onboard camera (shown only when the cockpit is allowed): the halo
    // column, camera motion (1 = as designed), the horizontal FOV and the
    // wheel framing. haloColumn/onboardFov/wheelFraming = null means "the
    // game's default": the game owns it (the framing depends on the device)
    // and may still retune it, so it is not frozen into the storage of
    // everyone who has played once.
    haloColumn: null,
    cameraMotion: 1,
    onboardFov: null,
    wheelFraming: null,
    // The onboard style („Като по телевизията“ / „Като пилот“, onboardStyle.js)
    // is a preset under the halo and FOV overrides above. null = this device's
    // default (defaultOnboardStyle), the same convention.
    onboardStyle: null,
    // The visor (visor spec §11): dirt, drops and tear-offs on or off, and
    // its tint, 'auto' (tinted by day in the dry) or 'clear'.
    visorEffects: true,
    visorTint: 'auto',
    // The mode the player last picked on the switch ('solo' | 'race'). Only a
    // tap on the switch writes it: links and ?mode= do not (initialMode).
    mode: null,
    // How a phone steers ('buttons' | 'tilt'): the first-run question's answer.
    controls: null,
    // Automatic throttle on a phone (firstRun.js autoThrottleFor, W3.7): null =
    // on, for good; false = „Ръчна газ“; true = the player kept it.
    autoThrottle: null,
    // „Помощ при завиване“ (steerShaping.js): null = the default, on for keys
    // and buttons on every device (LB-A54), true/false = the player's saved
    // choice, which wins. Tilt and a gamepad's analog steering are never shaped.
    steerAssist: null,
    // The race's level and length (raceLevels.js): null = the device's first
    // race (Новак · Спринт on a phone and on a desktop); a pick in the
    // pre-start writes both.
    raceLevel: null,
    raceLaps: null,
    // „СПИРАЙ“ before each braking zone (and a short vibration on Android).
    brakeCue: true,
    // „Без мигащи ефекти“ (ultra O11): null = follow prefers-reduced-motion.
    flickerSafe: null,
    // „Отблясъци от слънцето“: the lens's veiling glare and ghosts.
    lensFlare: true,
    // „Обиколка след обиколка“ (W5.12): a toast instead of the solo result.
    hotlap: false,
});
const settings = ref({ ...DEFAULT_SETTINGS });

// Labels unchanged; the hints say how each one reads in either style.
const HALO_COLUMN_OPTIONS = [
    { v: 'shown', l: 'Показана', h: 'Както я вижда камерата в каската.' },
    { v: 'ghost', l: 'Призрачна', h: 'Както я виждат двете очи — колата отпред се вижда през нея.' },
    { v: 'hidden', l: 'Скрита', h: 'Без колоната пред погледа.' },
];
// Mirrors onboardFovMin/Max/H/Pilot of CHASE_TUNING in camera.js: a static
// import would fold the camera into the page chunk (the same reason as
// REV_SCALE). FALLBACK is the broadcast style's FOV („Като по телевизията“),
// PILOT the pilot style's („Като пилот“). The page shows them for the style in
// effect and never sends them: null goes to the game, which follows the style.
const ONBOARD_FOV_MIN = 70;
const ONBOARD_FOV_MAX = 105;
const ONBOARD_FOV_FALLBACK = 75;
const ONBOARD_FOV_PILOT = 90;
// The camera cards: the chase camera and one card per onboard style. A game
// without styles (gameApi.onboardStyle false) gets the old two cards.
const CAMERA_CARDS = [
    { v: 'chase', l: 'Отзад', h: 'Виж целия болид' },
    { v: 'broadcast', l: 'Като по телевизията', h: 'Камерата в каската' },
    { v: 'pilot', l: 'Като пилот', h: 'През очите на пилота' },
];
const LEGACY_CAMERA_CARDS = [
    { v: 'chase', l: 'Отзад', h: 'Виж целия болид' },
    { v: 'onboard', l: 'Кокпит', h: 'През очите на пилота' },
];
const ONBOARD_STYLE_HINTS = Object.freeze({
    broadcast: 'По-тясно поле, плътна halo колона, повече друсане, заслепяване в тунела, отблясъци от слънцето и размазване като на истинската камера — както в излъчването.',
    pilot: 'По-широко поле, почти прозрачна колона и спокоен поглед — така, както пилотът вижда пистата.',
});
// Broadcast without the composer (phones, "Ниско", the rescue look, the
// governor's last stage) keeps T1-T3 and T5 only.
const BROADCAST_NO_COMPOSER_HINT = 'На това устройство отблясъците и размазването са изключени — полето, колоната, друсането и заслепяването остават.';
// The visor tint (visor spec F8). Night and rain clear it whatever the setting.
const VISOR_TINT_OPTIONS = [
    { v: 'auto', l: 'Тъмен денем' },
    { v: 'clear', l: 'Винаги прозрачен' },
];
// The values are cockpit.js WHEEL_FRAMINGS. The default depends on the device
// (Game picks it once): the page only shows what getWheelFraming answers.
const WHEEL_FRAMING_OPTIONS = [
    { v: 'full', l: 'Цял волан', h: 'Целият волан, заедно с дръжките. Дисплеят е по-дребен.' },
    { v: 'close', l: 'Близък', h: 'По-близо до дисплея — дръжките остават извън кадъра.' },
];
const WHEEL_FRAMING_FALLBACK = 'close';

const QUALITY_OPTIONS = [
    { v: 'auto', l: 'Авто' },
    { v: 'low', l: 'Ниско' },
    { v: 'medium', l: 'Средно' },
    { v: 'high', l: 'Високо' },
    { v: 'ultra', l: 'Ултра' },
];
// Пресети → Game.setQuality(). „Авто" оставя runtime governor-а да пази кадрите,
// а ръчните режими са фиксиран таван. lowPower винаги налага безопасния mobile
// лимит независимо от запазения избор. dpr е таван:
// реалната стойност е min(таван, devicePixelRatio). motionBlur е отделен
// флаг (settings.motionBlur), защото се сменя на живо без пресъздаване.
const QUALITY_PRESETS = {
    low: { adaptive: false, postFx: false, shadows: 'low', csmQuality: 'low', ao: false, particles: 0.5, dpr: 1 },
    medium: { adaptive: false, postFx: true, shadows: 'low', csmQuality: 'medium', ao: false, particles: 0.75, dpr: 1.5 },
    high: { adaptive: false, postFx: true, shadows: 'high', csmQuality: 'high', ao: false, particles: 1, dpr: 2 },
    ultra: { adaptive: false, postFx: true, shadows: 'high', csmQuality: 'ultra', ao: true, particles: 1, dpr: 2 },
};

/**
 * Спасителен вид: без сенки, без composer, минимални частици. Драйвер, който
 * не свързва сенчестия шейдър (Pixel 10 / Android 17 — three.js#34311), иначе
 * оставя празно платно. Пробва се АВТОМАТИЧНО веднъж, след като графиката е
 * отказала, и се помни за това устройство.
 */
const SAFE_GRAPHICS = { adaptive: false, postFx: false, shadows: 'off', csmQuality: 'low', ao: false, particles: 0.25, dpr: 1 };
const SAFE_GRAPHICS_KEY = 'padok-game-safe-graphics';

const readSafeGraphics = () => {
    try {
        return window.localStorage.getItem(SAFE_GRAPHICS_KEY) === SAFE_GRAPHICS_MARK;
    } catch {
        return false;
    }
};

const rememberSafeGraphics = () => {
    try {
        window.localStorage.setItem(SAFE_GRAPHICS_KEY, SAFE_GRAPHICS_MARK);
    } catch {
        // Без запис спасителният вид важи поне до презареждане.
    }
};

const forgetSafeGraphics = () => {
    try {
        window.localStorage.removeItem(SAFE_GRAPHICS_KEY);
    } catch {
        // Няма какво да се чисти, ако записът е бил невъзможен.
    }
};

// What the old release left (a fixed heavy level, its rescue mark) is refitted
// once, before anything below or loadSettings reads it (firstRun.js).
try {
    refitOldSave(window.localStorage, { settingsKey: SETTINGS_KEY, safeGraphicsKey: SAFE_GRAPHICS_KEY });
} catch {
    // SSR or blocked site data: there is no old save to read.
}

// Устройството вече е отказало да свърже шейдър → всички следващи опити
// тръгват направо в спасителен вид (виж SAFE_GRAPHICS). localStorage може да
// е недостъпен (Private/блокирани бисквитки) — тогава важи само за сесията.
const safeGraphics = ref(readSafeGraphics());

const isValidSetting = (key, value) => {
    switch (key) {
        case 'camera':
            return value === 'chase' || value === 'onboard';
        case 'muted':
        case 'motionBlur':
        case 'compactHud':
        case 'radioVoice':
        case 'fullscreen':
        case 'visorEffects':
        case 'hotlap':
            return typeof value === 'boolean';
        case 'volume':
            return typeof value === 'number' && value >= 0 && value <= 1;
        case 'quality':
            return QUALITY_OPTIONS.some((opt) => opt.v === value);
        case 'weather':
            return value === 'dry' || value === 'wet';
        case 'haloColumn':
            return value === null || HALO_COLUMN_OPTIONS.some((opt) => opt.v === value);
        case 'cameraMotion':
            return typeof value === 'number' && value >= 0 && value <= 1;
        case 'onboardFov':
            return value === null || (typeof value === 'number' && value >= ONBOARD_FOV_MIN && value <= ONBOARD_FOV_MAX);
        case 'wheelFraming':
            return value === null || WHEEL_FRAMING_OPTIONS.some((opt) => opt.v === value);
        case 'onboardStyle':
            return value === null || ONBOARD_STYLE_MODES.includes(value);
        case 'visorTint':
            return VISOR_TINT_OPTIONS.some((opt) => opt.v === value);
        case 'mode':
            return value === null || value === 'solo' || value === 'race';
        case 'controls':
            return value === null || value === 'buttons' || value === 'tilt';
        case 'autoThrottle':
        case 'steerAssist':
            return value === null || typeof value === 'boolean';
        case 'raceLevel':
            return value === null || isRaceLevel(value);
        case 'raceLaps':
            return value === null || isRaceLaps(value);
        case 'brakeCue':
            return typeof value === 'boolean';
        case 'flickerSafe':
            return value === null || typeof value === 'boolean';
        case 'lensFlare':
            return typeof value === 'boolean';
        default:
            return false;
    }
};

const loadSettings = () => {
    try {
        const raw = window.localStorage.getItem(SETTINGS_KEY);
        if (!raw) {
            return;
        }
        const parsed = JSON.parse(raw);
        for (const key of Object.keys(DEFAULT_SETTINGS)) {
            if (isValidSetting(key, parsed?.[key])) {
                settings.value[key] = parsed[key];
            }
        }
    } catch {
        // Private mode / блокиран storage / повреден JSON — стартираме с defaults.
    }
};

const saveSettings = () => {
    try {
        window.localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...settings.value, form: SETTINGS_FORM }));
    } catch {
        // Няма storage — настройките важат само за сесията.
    }
};

watch(settings, saveSettings, { deep: true });

// ── The first minute: first run, auto-throttle, braking cue, hints ────────
// localStorage may be missing or throw (private mode, blocked site data):
// firstRun.js takes a null storage and never throws.
const localStore = () => {
    try {
        // A damaged one is there and throws on the first read (Firefox: NS_ERROR_FILE_CORRUPTED).
        window.localStorage.getItem('');
        return window.localStorage;
    } catch {
        return null;
    }
};

// Play on this device from before the first-run keys (they ship with the v4
// release, when the boards are reset and hasCountedLap is false for all):
// a stored personal ghost (Game.js `padok-ghost-<slug>`, written only for a
// valid lap) is a finished lap; settings saved BEFORE this release are an
// earlier visit (settingsPredateRelease). This release saves settings on
// load (applyAudio), so its own saves say nothing: a visitor who loaded the
// game and left before „Карай“ keeps the first run (FIRST_RUN_KEY decides).
// Without this every returning player would get the first run once.
// Read once at mount, before this visit saves settings of its own.
const PERSONAL_GHOST_PREFIX = 'padok-ghost-';
const readDeviceHistory = (storage) => {
    const history = { visited: false, lapped: false };
    try {
        if (!storage) {
            return history;
        }
        for (let index = 0; index < storage.length; index += 1) {
            if (String(storage.key(index) ?? '').startsWith(PERSONAL_GHOST_PREFIX)) {
                history.lapped = true;
                break;
            }
        }
        history.visited = history.lapped || settingsPredateRelease(storage.getItem(SETTINGS_KEY));
    } catch {
        // Unreadable storage: nothing is known, the first-run flags decide.
    }
    return history;
};
let deviceHistory = { visited: false, lapped: false };
// Never a first run: a counted lap on the server or earlier play here.
const knownPlayer = () => props.hasCountedLap || deviceHistory.visited;

// Automatic throttle on a phone (firstRun.js autoThrottleFor, W3.7): on for
// good unless the player chose „Ръчна газ“ (⚙, the pause sheet or the
// one-time question below); it no longer switches itself off after the
// first finished lap. The run in progress keeps its own
// (autoThrottleActive): only „Ръчна газ“ itself changes it mid-run.
const autoThrottleOn = computed(() => autoThrottleFor({
    isMobile: isMobile.value,
    setting: settings.value.autoThrottle,
}));
const autoThrottleActive = ref(false);
// A phone run on „Ръчна газ“: the one-time throttle hint says where the gas
// is, before the line (firstRun.js hintTriggers).
const manualThrottleNew = computed(() => isMobile.value && !autoThrottleActive.value);
// „Ръчна газ“ on or off: remembered, and on a phone that is driving applied
// at once (Game reads it every frame; the trace records the throttle as
// played, so the replay does not depend on it).
const setManualThrottle = (manual) => {
    settings.value.autoThrottle = manual !== true;
    if (isMobile.value && mobileDriving.value && game.value) {
        autoThrottleActive.value = autoThrottleOn.value;
        game.value.autoThrottle = autoThrottleOn.value;
    }
};

// The one-time question (firstRun.js, W3.7): 'start' in the pre-start of a
// phone's second start (GamePrestartSettings), 'silver' on the result of the
// first lap under Сребро (GameResultDialog). It counts as asked once its
// card has rendered (LB-A38): the lazy card calls throttleQuestionShown from
// its mounted hook, so a chunk that fails to load uses nothing up and the
// question stays due. A player who saw it and drives on keeps the automatic
// throttle and is not asked again.
const throttleQuestion = ref(null); // 'start' | 'silver' | null
let throttleAskedThisVisit = false; // the memory when storage is unavailable
const offerThrottleQuestion = (moment, extra = {}) => {
    const due = throttleQuestionDue({
        moment,
        isMobile: isMobile.value,
        setting: settings.value.autoThrottle,
        asked: throttleAskedThisVisit || throttleAsked(localStore()),
        ...extra,
    });
    if (!due || throttleQuestion.value !== null) {
        return;
    }
    throttleQuestion.value = moment;
};
const throttleQuestionShown = () => {
    if (throttleAskedThisVisit) {
        return;
    }
    throttleAskedThisVisit = true;
    markThrottleAsked(localStore());
};
const answerThrottleQuestion = (manual) => {
    setManualThrottle(manual);
    throttleQuestion.value = null;
};

// ── The race's level and length (raceLevels.js, W3.4) ─────────────────────
// What the next „Карай“ drives: the player's last pick (both parts are
// remembered; the pre-start's chooser writes them), else the device's first
// race (Новак · Спринт on a phone and on a desktop, LB-8). Racing a
// rival's ghost, that race's board (raceRivalBoard), which the chooser
// cannot change.
const raceRivalBoard = ref(null); // {level, laps} | null
const raceChoice = computed(() => raceRivalBoard.value ?? raceChoiceFor({
    isMobile: isMobile.value,
    remembered: { level: settings.value.raceLevel, laps: settings.value.raceLaps },
}));
// The board query of the leaderboard and race-ghost endpoints (C7).
const raceBoardParams = (race) => ({ race_level: race.level, race_laps: race.laps });

// „Помощ при завиване“ (steerShaping.js in Game): the player's saved choice, or
// the default, on for keys and buttons on every device (LB-A54). Only digital
// steering is shaped: a phone in tilt mode never is, whatever the setting, and
// a gamepad's analog stick writes after the shaper (Game).
const steerAssistOn = computed(() => settings.value.steerAssist ?? true);
const steerAssistActive = computed(() => steerAssistOn.value && !(isMobile.value && controlMode.value === 'tilt'));
const setSteerAssist = (enabled) => {
    settings.value.steerAssist = enabled === true;
};
// Into the running game too, e.g. when tilt falls back to buttons mid-run.
watch(steerAssistActive, (active) => game.value?.setSteerAssist?.(active));

const setBrakeCueSetting = (enabled) => {
    settings.value.brakeCue = enabled === true;
    game.value?.setBrakeCue?.(settings.value.brakeCue);
};

// The compact pre-start of the first run (one question, the rest folded).
const compactPreStart = ref(false);

// One hint at a time, once per device (firstRun.js). Never in the capture
// mode, under the launch lights or in a replay. A hint earlier in HINT_ORDER
// replaces one on screen: getting stuck comes right after leaving the track,
// and the 3-2-1 must not wait behind the track-limits hint; the wall hint
// (W3.3) comes first, so the recovery after it does not cut it short.
let seenHints = new Set();
const coachHint = ref(null); // { id, text } | null
let coachHintTimer = null;
const offerCoachHint = () => {
    if (capture.value || launchLights.value !== null || replaying.value || activeDialog.value !== null
        || !mobileDrivingOrDesktop()) {
        return;
    }
    const hint = nextHint({
        seen: seenHints,
        telemetry: telemetry.value,
        autoThrottle: autoThrottleActive.value,
        isMobile: isMobile.value,
        manualThrottleNew: manualThrottleNew.value,
    });
    if (!hint || (coachHint.value && HINT_ORDER.indexOf(hint.id) >= HINT_ORDER.indexOf(coachHint.value.id))) {
        return;
    }
    // The set, not the stored list: without storage it is the only memory.
    markHintSeen(localStore(), hint.id);
    seenHints.add(hint.id);
    coachHint.value = hint;
    window.clearTimeout(coachHintTimer);
    coachHintTimer = window.setTimeout(() => {
        coachHint.value = null;
        // A trigger that came while this hint was up (the run-up's braking
        // hint behind the throttle hint) gets its turn now.
        offerCoachHint();
    }, HINT_DURATION_MS);
};
const clearCoachHint = () => {
    window.clearTimeout(coachHintTimer);
    coachHint.value = null;
};
// A phone shows hints only once it drives (not behind the pre-start screen).
const mobileDrivingOrDesktop = () => !isMobile.value || mobileDriving.value;

/**
 * Частичният quality обект за пресета (или null за „Авто").
 *
 * @param {string} preset
 * @returns {object|null}
 */
const qualityPatchFor = (preset) => {
    const base = QUALITY_PRESETS[preset];
    if (!base) {
        return null;
    }
    return { ...base, dpr: Math.min(base.dpr, window.devicePixelRatio || 1) };
};

// 1.5 е достатъчно остро на HiDPI лаптоп, но пази 44% от пикселите и
// VRAM спрямо DPR 2. High/Ultra остават опцията за пълния таван.
const autoDpr = () => Math.min(1.5, window.devicePixelRatio || 1);

// Кои от новите методи на Game съществуват — HUD-ът показва контролите
// само за тях, докато интеграцията ги добави (пакетите се пишат паралелно).
const emptyGameApi = () => ({
    weather: false,
    replaySpeed: false,
    replayCamera: false,
    replaySeek: false,
    photo: false,
    clip: false,
    analysis: false,
    haloColumn: false,
    cameraMotion: false,
    onboardFov: false,
    wheelFraming: false,
    onboardStyle: false,
    visor: false,
    flickerSafe: false,
    lensFlare: false,
});
const gameApi = ref(emptyGameApi());

const detectGameApi = (instance) => {
    gameApi.value = {
        // „Мокро“ needs the new graphics: without them its spray is loose grey discs (W7.8).
        weather: visualsV2.value && typeof instance.setWeather === 'function',
        replaySpeed: typeof instance.setReplaySpeed === 'function',
        replayCamera: typeof instance.setReplayCamera === 'function',
        replaySeek: typeof instance.setReplayTime === 'function' || typeof instance.seekReplay === 'function',
        photo: typeof instance.capturePhoto === 'function',
        clip: typeof instance.recordClip === 'function',
        captureFraming: typeof instance.setCaptureFraming === 'function',
        analysis: typeof instance.getLapAnalysis === 'function',
        haloColumn: typeof instance.setHaloColumn === 'function',
        cameraMotion: typeof instance.setCameraMotion === 'function',
        onboardFov: typeof instance.setOnboardFov === 'function',
        wheelFraming: typeof instance.setWheelFraming === 'function',
        onboardStyle: typeof instance.setOnboardStyle === 'function',
        visor: typeof instance.setVisorEffects === 'function',
        flickerSafe: typeof instance.setFlickerSafe === 'function',
        lensFlare: typeof instance.setLensFlare === 'function',
    };
};

/**
 * The quality the settings ask for on this instance: the rescue look, a
 * preset, or „Авто“ with the governor.
 *
 * @param {object} instance
 * @returns {object}
 */
const qualityPatchNow = (instance) => {
    const automatic = {
        adaptive: true,
        postFx: !instance.lowPower,
        shadows: instance.lowPower ? 'low' : 'high',
        csmQuality: instance.lowPower ? 'low' : 'auto',
        ao: false,
        particles: instance.lowPower ? 0.5 : 1,
        dpr: autoDpr(),
    };
    return safeGraphics.value
        // Спасителният вид е над всичко: запазеният пресет (или „Авто") иначе
        // веднага връща сенките, заради които устройството е отказало.
        ? { motionBlur: false, ...SAFE_GRAPHICS }
        : {
            motionBlur: settings.value.motionBlur,
            ...(qualityPatchFor(settings.value.quality) ?? automatic),
        };
};

const applyQuality = (instance = game.value) => {
    if (!instance || typeof instance.setQuality !== 'function') {
        return;
    }
    // The capture mode holds its own resolution (no governor mid-shot).
    const patch = capture.value && instance === game.value
        ? captureQualityPatch(instance)
        : qualityPatchNow(instance);
    // Само реално различните ключове: postFx/ao пресъздават composer-а и
    // претоплят шейдърите — не бива да го правим при всяко зареждане.
    const diff = {};
    for (const [key, value] of Object.entries(patch)) {
        if (instance.quality?.[key] !== value) {
            diff[key] = value;
        }
    }
    if (Object.keys(diff).length > 0) {
        instance.setQuality(diff);
    }
};

const applyAudio = (instance = game.value) => {
    if (!instance) {
        return;
    }
    if (settings.value.muted === null) {
        settings.value.muted = instance.sound?.muted?.() ?? false;
    } else {
        instance.setMuted?.(settings.value.muted);
    }
    if (settings.value.volume === null) {
        settings.value.volume = instance.sound?.volume?.() ?? 0.8;
    } else {
        applyVolume(instance, settings.value.volume);
    }
};

const applyVolume = (instance, value) => {
    if (typeof instance.setVolume === 'function') {
        instance.setVolume(value);
    } else {
        instance.sound?.setVolume?.(value);
    }
};

const applyRadioVoice = (instance = game.value) => {
    instance?.setRadioVoice?.(settings.value.radioVoice);
};

const toggleRadioVoice = () => {
    settings.value.radioVoice = !settings.value.radioVoice;
    applyRadioVoice();
};

const applyCamera = (instance = game.value) => {
    // Запомненото „Кокпит" от времето, когато беше видим, пада на външната;
    // след неуспешно зареждане остава запомнено (следващата страница може да го зареди).
    if (settings.value.camera === 'onboard' && !cockpitFeature.value) {
        settings.value.camera = 'chase';
    }
    instance?.setCameraMode?.(cameraForGame(settings.value.camera, cockpitAllowed.value));
};

/**
 * Sends the onboard camera settings and the OS "reduce motion" flag to Game.
 * Idempotent: called when the game is created and again after start().
 *
 * @param {object|null} instance
 */
const applyCockpitCamera = (instance = game.value) => {
    if (!instance) {
        return;
    }
    // Reduced motion before the style: it is an input to the device default
    // (defaultOnboardStyle), so a null style must resolve after the game knows
    // it. Motion commutes with it (Game multiplies the two).
    instance.setReducedMotion?.(prefersReducedMotion.value);
    // After reduced motion: a null flicker-safe setting follows it (Game G20).
    instance.setFlickerSafe?.(settings.value.flickerSafe);
    instance.setLensFlare?.(settings.value.lensFlare);
    // The style next (null = this device's default): the overrides sit on
    // top of it, so they must land after it.
    instance.setOnboardStyle?.(settings.value.onboardStyle);
    // null = never chosen: the game follows the style (or its own default).
    if (settings.value.haloColumn !== null) {
        instance.setHaloColumn?.(settings.value.haloColumn);
    }
    if (settings.value.onboardFov !== null) {
        instance.setOnboardFov?.(settings.value.onboardFov);
    }
    if (settings.value.wheelFraming !== null) {
        instance.setWheelFraming?.(settings.value.wheelFraming);
    }
    instance.setVisorEffects?.(settings.value.visorEffects);
    instance.setVisorTint?.(settings.value.visorTint);
    instance.setCameraMotion?.(settings.value.cameraMotion);
};

// The onboard style in effect, computed here instead of asked from Game:
// Game's getters are not reactive and went stale after a switch. It is the
// rule Game applies (onboardStyle.js): the player's pick, else phones and
// reduced motion get the pilot view. A game without styles runs the camera's
// own default, the broadcast one.
const effectiveStyle = computed(() => {
    if (!gameApi.value.onboardStyle) {
        return 'broadcast';
    }
    return settings.value.onboardStyle ?? defaultOnboardStyle(lowPower.value, prefersReducedMotion.value);
});

// What the controls show: the player's override, else the style's value.
const haloColumnValue = computed(
    () => settings.value.haloColumn ?? ONBOARD_STYLES[effectiveStyle.value].haloColumn
);
const onboardFovValue = computed(
    () => settings.value.onboardFov ?? (effectiveStyle.value === 'pilot' ? ONBOARD_FOV_PILOT : ONBOARD_FOV_FALLBACK)
);
const wheelFramingValue = computed(
    () => settings.value.wheelFraming ?? game.value?.getWheelFraming?.() ?? WHEEL_FRAMING_FALLBACK
);

const setHaloColumn = (mode) => {
    if (mode === null || !isValidSetting('haloColumn', mode)) {
        return;
    }
    settings.value.haloColumn = mode;
    game.value?.setHaloColumn?.(mode);
};

// Back to the style's pillar: null in the game too (the camera follows the style).
const resetHaloColumn = () => {
    settings.value.haloColumn = null;
    game.value?.setHaloColumn?.(null);
};

const setCameraMotion = (value) => {
    if (!Number.isFinite(value)) {
        return;
    }
    // The slider steps by 5%: round so storage never keeps 0.35000000000000003.
    settings.value.cameraMotion = Math.round(Math.max(0, Math.min(1, value)) * 100) / 100;
    game.value?.setCameraMotion?.(settings.value.cameraMotion);
};

const setOnboardFov = (degrees) => {
    if (!Number.isFinite(degrees)) {
        return;
    }
    settings.value.onboardFov = Math.round(Math.max(ONBOARD_FOV_MIN, Math.min(ONBOARD_FOV_MAX, degrees)));
    game.value?.setOnboardFov?.(settings.value.onboardFov);
};

// Back to the style's FOV: null in the game too (camera.js follows the style).
const resetOnboardFov = () => {
    settings.value.onboardFov = null;
    game.value?.setOnboardFov?.(null);
};

// Visor effects off stop the drawing and the automatic tear-off; the dirt
// keeps building in the game, so switching them back shows the real visor.
const setVisorEffects = (enabled) => {
    if (typeof enabled !== 'boolean') {
        return;
    }
    settings.value.visorEffects = enabled;
    game.value?.setVisorEffects?.(enabled);
};

// „Без мигащи ефекти“: the checkbox shows the OS preference until the player
// picks; the choice then sticks (true/false), null again follows the OS.
const flickerSafeValue = computed(() => settings.value.flickerSafe ?? prefersReducedMotion.value);
// Where the toggles show: the lens only where a composer draws it; flicker-safe wherever the Game has it,
// with or without visualsV2 (step 7 W3a, LD-3 (a)).
const lensFlareShown = computed(() => Boolean(gameApi.value.lensFlare) && !composerOff.value);
const flickerSafeShown = computed(() => Boolean(gameApi.value.flickerSafe));
// What it changes, in the player's words: one string for its four readers (the prestart card, the pause sheet,
// the quick bar, the toolbar title), every clause true on what this device draws (step 7 W3a). Kerbs calm on
// every computer tier but the rescue look and on phones only with the new graphics; phones and the rescue look
// cast no foliage shadow and have no cockpit shade probe, so their hint promises no shadows; fewer trees near
// the track where a circuit has the foliage guard; the TV replay films from fixed cameras; the lens only where
// there is one. rescue = the rescue look (render tier R).
const flickerSafeHint = computed(() => {
    const rescue = safeGraphics.value;
    const phone = lowPower.value;
    let head = 'По-спокойни светлини';
    if (!rescue && !phone) {
        head = 'По-спокойни светлини, сенки и бордюри';
    } else if (!rescue && visualsV2.value) {
        head = 'По-спокойни светлини и бордюри';
    }
    const clauses = [head, 'по-малко дървета до пистата на някои писти', 'ТВ повторението се снима от неподвижни камери'];
    if (lensFlareShown.value) {
        clauses.push('без отражения в обектива');
    }
    return `${clauses.join('; ')}.`;
});
const setFlickerSafe = (enabled) => {
    if (typeof enabled !== 'boolean') {
        return;
    }
    settings.value.flickerSafe = enabled === prefersReducedMotion.value ? null : enabled;
    game.value?.setFlickerSafe?.(settings.value.flickerSafe);
};

const setLensFlare = (enabled) => {
    if (typeof enabled !== 'boolean') {
        return;
    }
    settings.value.lensFlare = enabled;
    game.value?.setLensFlare?.(enabled);
};

const setVisorTint = (tint) => {
    if (!isValidSetting('visorTint', tint)) {
        return;
    }
    settings.value.visorTint = tint;
    game.value?.setVisorTint?.(tint);
};

const setWheelFraming = (framing) => {
    if (framing === null || !isValidSetting('wheelFraming', framing)) {
        return;
    }
    settings.value.wheelFraming = framing;
    game.value?.setWheelFraming?.(framing);
};

// Back to this device's default: null in the game too (Game restores it).
const resetWheelFraming = () => {
    settings.value.wheelFraming = null;
    game.value?.setWheelFraming?.(null);
};

const haloColumnHint = computed(
    () => HALO_COLUMN_OPTIONS.find((opt) => opt.v === haloColumnValue.value)?.h ?? ''
);
const wheelFramingHint = computed(
    () => WHEEL_FRAMING_OPTIONS.find((opt) => opt.v === wheelFramingValue.value)?.h ?? ''
);

const applyWeather = (instance = game.value) => {
    if (instance && gameApi.value.weather) {
        instance.setWeather(settings.value.weather);
    }
};

const setCamera = (mode) => {
    if (mode === 'onboard' && !cockpitAllowed.value) {
        return;
    }
    settings.value.camera = mode;
    applyCamera();
};
const toggleCamera = () => setCamera(settings.value.camera === 'onboard' ? 'chase' : 'onboard');

/**
 * Picks an onboard style (a card, the quick bar or V) and switches to the
 * cockpit. A different style clears the halo and FOV overrides, in the game
 * too, so the new style shows its own pillar and FOV. Re-picking the style in
 * effect, or coming back from Отзад, keeps the player's tweaks. The camera
 * motion is a comfort setting on top of any style and is never touched.
 *
 * @param {'broadcast'|'pilot'} style
 */
const selectOnboardStyle = (style) => {
    if (!ONBOARD_STYLE_MODES.includes(style) || !cockpitAllowed.value) {
        return;
    }
    const instance = game.value;
    if (style !== effectiveStyle.value) {
        settings.value.haloColumn = null;
        settings.value.onboardFov = null;
        instance?.setHaloColumn?.(null);
        instance?.setOnboardFov?.(null);
    }
    settings.value.onboardStyle = style;
    instance?.setOnboardStyle?.(style);
    setCamera('onboard');
};
const toggleOnboardStyle = () => selectOnboardStyle(effectiveStyle.value === 'pilot' ? 'broadcast' : 'pilot');

// The camera card that shows as picked: Отзад, else the style in effect.
const cameraCard = computed(() => (settings.value.camera === 'onboard' ? effectiveStyle.value : 'chase'));
const selectCameraCard = (card) => (card === 'chase' ? setCamera('chase') : selectOnboardStyle(card));

// Without the composer broadcast loses its finish (flare, shutter blur,
// jello): phones, "Ниско", the rescue look and the governor's last stage.
const composerOff = computed(() => lowPower.value
    || settings.value.quality === 'low'
    || safeGraphics.value
    || telemetry.value.qualityTier === 'auto-safe');
const onboardStyleHint = computed(() => (effectiveStyle.value === 'broadcast' && composerOff.value
    ? BROADCAST_NO_COMPOSER_HINT
    : ONBOARD_STYLE_HINTS[effectiveStyle.value]));

const toggleMuted = () => {
    settings.value.muted = !(settings.value.muted ?? false);
    game.value?.setMuted?.(settings.value.muted);
};

const setVolume = (value) => {
    settings.value.volume = Math.max(0, Math.min(1, value));
    if (game.value) {
        applyVolume(game.value, settings.value.volume);
    }
    // The slider reads 0 while muted: moving it up means "I want sound".
    if (settings.value.muted && settings.value.volume > 0) {
        toggleMuted();
    }
};

const toggleMotionBlur = () => {
    settings.value.motionBlur = !settings.value.motionBlur;
    applyQuality();
};

// Явен handler вместо v-model + @change: слушателят на @change се закача
// преди този на v-model и би прочел СТАРИЯ пресет.
const setQualityPreset = (preset) => {
    if (QUALITY_OPTIONS.some((opt) => opt.v === preset)) {
        // Ръчен избор отменя спасителния вид: телефонът може да е обновен,
        // а иначе играчът остава без сенки завинаги, без да разбере защо.
        safeGraphics.value = false;
        forgetSafeGraphics();
        settings.value.quality = preset;
        applyQuality();
    }
};

const setWeather = (value) => {
    settings.value.weather = value;
    applyWeather();
};

// prefers-reduced-motion: CSS follows it on its own (motion-safe/@media); the
// game follows it through setReducedMotion (Game folds it into the motion scale
// and the speed blur).
let reducedMotionQuery = null;
const onReducedMotionChange = (event) => {
    prefersReducedMotion.value = event.matches;
};
watch(prefersReducedMotion, (reduced) => {
    game.value?.setReducedMotion?.(reduced);
    // Reduced motion picks the default style: a player who never chose one
    // follows the change (effectiveStyle already does). Same style = no-op.
    game.value?.setOnboardStyle?.(settings.value.onboardStyle);
});
onBeforeUnmount(() => {
    if (!reducedMotionQuery) {
        return;
    }
    if (typeof reducedMotionQuery.removeEventListener === 'function') {
        reducedMotionQuery.removeEventListener('change', onReducedMotionChange);
    } else {
        reducedMotionQuery.removeListener?.(onReducedMotionChange);
    }
    reducedMotionQuery = null;
});

onMounted(() => {
    // Общият детектор с Game.js (device.js) — двете преценки не бива да се
    // разминават (мобилни контроли + десктоп рендер на iPad).
    isMobile.value = isMobileDevice();
    loadSettings();
    try {
        reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
        prefersReducedMotion.value = reducedMotionQuery.matches;
        // The OS setting can change live (iOS/Android accessibility); the game
        // follows without a reload. Safari < 14 only has addListener.
        if (typeof reducedMotionQuery.addEventListener === 'function') {
            reducedMotionQuery.addEventListener('change', onReducedMotionChange);
        } else {
            reducedMotionQuery.addListener?.(onReducedMotionChange);
        }
    } catch {
        // Без matchMedia (много стар браузър) — анимациите остават.
        reducedMotionQuery = null;
    }

    // Ръчните скорости са неудобни на телефон — само авто.
    if (isMobile.value) {
        transmission.value = 'auto';
    }
    // The first-run question's answer, asked once and kept.
    if (settings.value.controls !== null) {
        controlMode.value = settings.value.controls;
    }

    // Линк-покана за дуел: /game?track=monza&rival=12 отваря пистата направо
    // срещу духа на съперника.
    const params = new URLSearchParams(window.location.search);
    const trackParam = params.get('track');
    const rivalParam = params.get('rival');
    const raceRivalParam = params.get('raceRival');
    // Solo unless a link, ?mode= or the player's own last pick says otherwise.
    rivals.value = initialMode({ urlMode: params.get('mode'), remembered: settings.value.mode, rivalParam, raceRivalParam });
    deviceHistory = readDeviceHistory(localStore());
    firstRun.value = isFirstRun({ storage: localStore(), hasCountedLap: knownPlayer() });
    explicitTrackParam.value = trackParam;
    seenHints = new Set(loadSeenHints(localStore()));
    const autoStartTrack = trackParam ? props.tracks.find((t) => t.slug === trackParam) ?? null : null;
    if (autoStartTrack) {
        const rivalId = rivalParam && /^\d+$/.test(rivalParam) ? Number(rivalParam) : null;
        const raceRivalId = raceRivalParam && /^\d+$/.test(raceRivalParam) ? Number(raceRivalParam) : null;
        startGame(autoStartTrack, rivalId, raceRivalId, { raceBoard: readBoardKey(params.get('board')) });
    } else {
        // The featured track and its ghost while the player reads the lobby.
        // Not when a link already started a track.
        scheduleLobbyPrefetch();
    }
});

const emptyTelemetry = () => ({
    speed: 0,
    rpm: 4000,
    gear: 1,
    position: 1,
    fieldSize: 1,
    raceLap: 0,
    raceTotalLaps: 0,
    racePenalties: 0,
    draft: 0,
    overtake: null,
    radar: null,
    tower: null,
    ghostDelta: null,
    mapDots: [],
    lapTime: null,
    lastLap: null,
    bestLap: null,
    sector: 1,
    sectors: [null, null, null],
    lapValid: true,
    started: false,
    phase: 'formation',
    recovering: false,
    recoverCount: 0,
    gated: false,
    warnings: 0,
    maxWarnings: 3,
    cameraMode: 'chase',
    // Newer Game fields; an older Game simply never sends them.
    brakeCue: 0,
    beyondLimits: false,
    invalidReason: null,
});

// Shallow: Game sends a new object thirty times a second, and nothing here writes into it. Only the HUD's cells
// (HudCell, W5.6) and computeds read it, so a tick renders those cells, not the page.
const telemetry = shallowRef(emptyTelemetry());

// The hints follow the telemetry through firstRun.js hintTriggers: a bit
// mask keeps the watcher to real changes (the telemetry object is replaced
// every frame) and allocates nothing.
const hintMask = computed(() => hintTriggers(telemetry.value, { manualThrottleNew: manualThrottleNew.value }));
watch(hintMask, (mask) => {
    if (mask !== 0) {
        offerCoachHint();
    }
});

// „СПИРАЙ“ and the amber track-limits chip (solo), from the telemetry.
const brakeCueShown = computed(() => telemetry.value.brakeCue === 1 && settings.value.brakeCue
    && !capture.value && !replaying.value && launchLights.value === null && activeDialog.value === null);
const beyondLimitsShown = computed(() => telemetry.value.beyondLimits === true && telemetry.value.fieldSize === 1
    && !capture.value && !replaying.value && activeDialog.value === null);
// Under the 3-2-1 the recover hint lives in the recovery overlay (under the
// count), not in its slot: the overlay dims and covers that slot on a phone.
// So does the wall hint (W3.3), which keeps its slot through the recovery
// that follows it (firstRun.js HINT_ORDER).
const recoverHintInOverlay = computed(() => (coachHint.value?.id === 'recover' || coachHint.value?.id === 'wall')
    && telemetry.value.recovering === true && launchLights.value === null && !capture.value);

// ── The target: the gold ghost, a personal best or a rival (Game.getTarget) ─
// {kind: 'official'|'personal'|'rival', lapMs, sectorsMs, name} or null (a
// race, or no ghost yet). A Game without targets leaves it null.
const target = shallowRef(null);
// The target the finished lap was driven against (the result's target line).
const resultTarget = shallowRef(null);
// The player's best on the track before that lap (onFinish), for Чичо
// Падок's targets on the result.
const resultTierBeforeMs = ref(null);
// The one before the latest change: Game saves a valid lap as the new
// personal ghost (and emits it) before it reports the finish.
let previousTarget = null;
// Цел per track: the official ghost's time, kept for the page's life once
// seen (it is fixed per track). The first valid lap of a session displaces
// that ghost even when slower (Game's #saveGhost), so from lap 2 the lap's
// own target is the personal best and the thin-board check would lose Цел
// (W1.13). The board's answer brings it as well (fetchLeaderboard,
// `official`, W3.6), so a returning player's stored ghost, which keeps the
// official one from loading, or a duel's rival in front of it no longer
// hide it; from a server without `official` those cases stay unknown.
const officialTargets = ref({});
// Чичо Падок himself per track, kept the same way: his lap and his targets
// (C6), which the result and the split chip read from lap 2 on, when the
// target is the personal best. The board's answer brings him too
// (fetchLeaderboard, `official`), also to a device whose own ghost keeps
// his ghost from loading.
const officialTargetObjects = ref({});
const rememberOfficialTarget = (next) => {
    const slug = selectedTrack.value?.slug;
    if (slug && next?.kind === 'official' && Number.isFinite(next.lapMs)) {
        officialTargets.value = { ...officialTargets.value, [slug]: next.lapMs };
        officialTargetObjects.value = { ...officialTargetObjects.value, [slug]: next };
    }
};
const officialTargetMs = computed(() => officialTargets.value[selectedTrack.value?.slug] ?? null);
const officialTargetHere = computed(() => officialTargetObjects.value[selectedTrack.value?.slug] ?? null);
// His targets (lapTiers.js): loaded with import() when a track starts, as
// shareLinks.js is, so the page chunk the lobby waits for does not carry
// them; the result dialog imports them itself. Until it lands the chip
// compares with the target as it is.
let lapTiers = null;
const loadLapTiers = () => import('@/game/lapTiers.js').then((module) => {
    lapTiers = module;
    return module;
});
// The faster of two lap times; null when neither is one.
const fasterOf = (a, b) => [a, b].filter((ms) => Number.isFinite(ms) && ms > 0).reduce((best, ms) => (best === null || ms < best ? ms : best), null);
// The player's best lap here, for his targets: the server's (signed in) or
// this device's personal ghost, whichever is faster.
const tierBestMs = computed(() => fasterOf(userBests.value.lap_ms, target.value?.kind === 'personal' ? target.value.lapMs : null));
const onTargetChange = (next) => {
    previousTarget = target.value;
    target.value = next ?? null;
    rememberOfficialTarget(next);
};

/**
 * The target a finished lap was driven against. Game may pass it with the
 * finish; otherwise a personal target equal to this very lap is the ghost
 * the lap just became, and the one before it is the lap's real target.
 *
 * @param {{lapMs: number, valid: boolean, target?: object|null}} res
 * @returns {object|null}
 */
const lapTargetOf = (res) => {
    if (res && 'target' in res) {
        return res.target ?? null;
    }
    const current = target.value;
    return res?.valid && current?.kind === 'personal' && current.lapMs === res.lapMs ? previousTarget : current;
};

// The split chip: 4 s after S1 and S2, the split against the target
// (lapTargets.splitChip), invalid lap or not.
const splitChipShown = ref(null); // splitChip() output | null
let splitChipTimer = null;
const SPLIT_CHIP_MS = 4000;
const showSplitChip = (sectorIndex, cumulativeSeconds) => {
    // Against the next of Чичо Падок's targets the player has not beaten
    // (lapTiers.js chipTarget, named by the target), also from lap 2 on, when
    // the car on the track is the personal best; a rival or none is itself.
    const chip = splitChip(sectorIndex, cumulativeSeconds, lapTiers?.chipTarget(target.value, tierBestMs.value, officialTargetHere.value) ?? target.value);
    // Without a target the sector cells already say it all.
    if (!chip || chip.targetTime === null) {
        return;
    }
    splitChipShown.value = chip;
    window.clearTimeout(splitChipTimer);
    splitChipTimer = window.setTimeout(() => {
        splitChipShown.value = null;
    }, SPLIT_CHIP_MS);
};
const clearSplitChip = () => {
    window.clearTimeout(splitChipTimer);
    splitChipShown.value = null;
};

// ── Живи сплитове: лилаво/зелено/жълто в момента на пресичане ────────────
// Състоянието на всеки сектор се изчислява ВЕДНЪЖ — когато сплитът се появи —
// и се кешира: иначе същият сектор би минал в „зелено" щом влезе в сесийния
// рекорд (сравнение със самия себе си), а флашът би трептял на всеки тик.
const liveSectorStates = ref([null, null, null]);
const lastSectorStates = ref(['none', 'none', 'none']);
const lastLapState = ref('none');
const lapFlashKey = ref(0); // ре-key на таймера при завършена обиколка → флаш
// Най-добрите времена в тази сесия (ms) — за гост без личен рекорд и за
// сектори, подобрени преди сървърът да е обновил userBests.
const sessionBest = { lap: null, sectors: [null, null, null] };
let prevLastLap = null;

const minNonNull = (a, b) => {
    if (a === null || a === undefined) {
        return b ?? null;
    }
    if (b === null || b === undefined) {
        return a;
    }
    return Math.min(a, b);
};

/**
 * Цветът на сектор по F1: лилаво = под рекорда на пистата (или няма такъв),
 * зелено = ≤ личния рекорд (сървър/сесия), жълто = по-бавно от него. The
 * rule itself is format.timingState, the one the wheel's display uses.
 *
 * @param {number} i
 * @param {number} ms
 * @returns {'purple'|'green'|'yellow'|'none'}
 */
const liveSectorState = (i, ms) =>
    timingState(ms, bests.value.sectors_ms[i], minNonNull(userBests.value.sectors_ms[i], sessionBest.sectors[i]));

const liveLapState = (ms) =>
    timingState(ms, bests.value.lap_ms, minNonNull(userBests.value.lap_ms, sessionBest.lap));

const recordSessionSector = (i, ms) => {
    sessionBest.sectors[i] = minNonNull(sessionBest.sectors[i], ms);
};

/**
 * The references the wheel colours its lap and sector times against, the
 * same ones the HUD uses: the track record, and the personal best as the
 * lower of the server's and this session's. Pushed when the Game is made,
 * after every lap and whenever bests/userBests change, which can be mid-lap
 * (a late leaderboard response, the lap-save answer). By then the session
 * best may already hold this lap's completed sectors: harmless, since a
 * sector is coloured once, when it completes, a time equal to the personal
 * best is still green (timingState: ms <= personal) and the session best
 * never feeds the record. The game must copy the values and read them per
 * event, never keep the object.
 *
 * @param {object|null} instance
 */
const pushTimingReferences = (instance = game.value) => {
    if (typeof instance?.setTimingReferences !== 'function') {
        return;
    }
    instance.setTimingReferences({
        recordLapMs: bests.value.lap_ms ?? null,
        recordSectorsMs: [0, 1, 2].map((i) => bests.value.sectors_ms?.[i] ?? null),
        personalLapMs: minNonNull(userBests.value.lap_ms, sessionBest.lap),
        personalSectorsMs: [0, 1, 2].map((i) => minNonNull(userBests.value.sectors_ms?.[i], sessionBest.sectors[i])),
    });
};

const resetSession = () => {
    sessionBest.lap = null;
    sessionBest.sectors = [null, null, null];
    liveSectorStates.value = [null, null, null];
    lastSectorStates.value = ['none', 'none', 'none'];
    lastLapState.value = 'none';
    prevLastLap = null;
};

/**
 * Кумулативните сплитове на текущата обиколка (секунди) от телеметрията.
 * Game sends `splits` as cumulative seconds, null past the current sector,
 * in an array it reuses: it is read here at once and never kept. The older
 * {t, colour} objects (the wave 1 contract) are still accepted.
 *
 * @param {object} values
 * @returns {Array<number|null>}
 */
const liveDurations = (values) => {
    const raw = values.splits;
    if (!Array.isArray(raw)) {
        return [null, null, null];
    }
    return splitDurations(raw.map((s) => (typeof s === 'number' ? s : typeof s?.t === 'number' ? s.t : null)));
};

const syncFromTelemetry = (values) => {
    // Step 7 W3a D7-7: the cockpit failed for good (#dropCockpit), or chase
    // stands in while the lazy cockpit loads: neither is the player's choice.
    if (values.cockpit === false && cockpitFeature.value && !cockpitFailed.value) {
        cockpitFailed.value = true;
    }
    cockpitHold.value = values.cockpitHold === true;
    // Камера/звук от клавишите (C/M в Game.js) → бързите настройки.
    settings.value.camera = syncedCamera(values.cameraMode, settings.value.camera, cockpitHold.value || cockpitFailed.value);
    if (typeof values.muted === 'boolean' && values.muted !== settings.value.muted) {
        settings.value.muted = values.muted;
    }

    // Завършена обиколка (и в състезание, където няма onFinish): S3 се
    // оцветява едва тук, S1/S2 пазят живия си цвят.
    if (values.lastLap !== null && values.lastLap !== undefined && values.lastLap !== prevLastLap) {
        prevLastLap = values.lastLap;
        const sectorsMs = (values.sectors ?? []).map((s) => (s === null ? null : s * 1000));
        lastSectorStates.value = sectorsMs.map((ms, i) =>
            ms === null ? 'none' : liveSectorStates.value[i] ?? liveSectorState(i, ms)
        );
        sectorsMs.forEach((ms, i) => {
            if (ms !== null) {
                recordSessionSector(i, ms);
            }
        });
        const lapMs = values.lastLap * 1000;
        lastLapState.value = liveLapState(lapMs);
        // Симулацията приема обиколката за най-добра само ако е валидна —
        // затова сесийният рекорд следва bestLap, не lastLap.
        if (values.bestLap !== null && Math.abs(values.bestLap - values.lastLap) < 1e-6) {
            sessionBest.lap = minNonNull(sessionBest.lap, lapMs);
        }
        lapFlashKey.value++;
        pushTimingReferences();
    }

    const durations = liveDurations(values);
    const states = liveSectorStates.value;
    if (values.phase !== 'flying' || durations.every((d) => d === null)) {
        if (states.some((s) => s !== null)) {
            liveSectorStates.value = [null, null, null];
        }
        return;
    }
    for (let i = 0; i < 3; i++) {
        if (durations[i] !== null && states[i] === null) {
            const ms = durations[i] * 1000;
            const state = typeof values.splits?.[i]?.colour === 'string' ? values.splits[i].colour : liveSectorState(i, ms);
            states[i] = state;
            recordSessionSector(i, ms);
            // The split just appeared (null → a value): S1 and S2 get the
            // chip against the target; the lap itself goes to the result.
            // Not for the demo behind the pre-start screen or a replay.
            if (!replaying.value && !preStart.value) {
                if (i < 2) {
                    const raw = values.splits[i];
                    showSplitChip(i, typeof raw === 'number' ? raw : raw?.t ?? null);
                }
                if (i === 0) {
                    recordVisitOnce('sector1');
                }
            }
        }
    }
};

const onTelemetry = (values) => {
    if (!replaying.value && !preStart.value) sessionTracker.observe(values);
    telemetry.value = values;
    syncFromTelemetry(values);
    drawMinimap(values);
};

const liveSplitDurations = computed(() => liveDurations(telemetry.value));

// Секторните чипове: живият сплит с цвета си; преди пресичането — стойността
// от предишната обиколка, затъмнена (така на екрана винаги има три числа).
const sectorCells = computed(() =>
    [0, 1, 2].map((i) => {
        const live = liveSplitDurations.value[i];
        if (live !== null) {
            return { value: live, state: liveSectorStates.value[i] ?? 'none', live: true };
        }
        const last = telemetry.value.sectors?.[i] ?? null;
        return { value: last, state: last === null ? 'none' : lastSectorStates.value[i], live: false };
    })
);

// Трите прогрес-ленти: завършен сектор = цветът му, текущият = червен
// (тече), предстоящ = сив.
const sectorBarClass = (i) => {
    const t = telemetry.value;
    if (!t.started) {
        return 'bg-zinc-700';
    }
    const state = liveSectorStates.value[i];
    if (state) {
        return BAR_CLASS[state];
    }
    return t.sector >= i + 1 ? 'bg-[#e10600]' : 'bg-zinc-700';
};

// ── Делта-бар срещу духа: центрирана нула, ±2 s = целият полу-бар ────────
const liveDelta = computed(() => {
    const d = telemetry.value.delta ?? telemetry.value.ghostDelta;
    return typeof d === 'number' ? d : null;
});
const deltaBarStyle = computed(() => {
    const frac = Math.max(-1, Math.min(1, (liveDelta.value ?? 0) / 2));
    return frac >= 0 ? { left: '50%', width: `${frac * 50}%` } : { right: '50%', width: `${-frac * 50}%` };
});
const ghostTag = computed(() => {
    if (rivalInfo.value) {
        return rivalInfo.value.name;
    }
    const dot = telemetry.value.mapDots?.find((d) => d.t === 2 || d.t === 3);
    if (!dot) {
        return 'духа';
    }
    // The official ghost is Чичо Падок (his Сребро lap), not the board's
    // record: the result's row of his targets and the share name him the
    // same; „Цел“ stays the label on his number (lapTargets.js).
    return dot.t === 2 ? OFFICIAL_GHOST_NAME : 'личния дух';
});

// ── Педали + плъзгане + кръг на сцеплението (само реални данни) ───────────
const numberOrNull = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const throttleLevel = computed(() => numberOrNull(telemetry.value.pedals?.throttle ?? telemetry.value.throttle));
const brakeLevel = computed(() => numberOrNull(telemetry.value.pedals?.brake ?? telemetry.value.brake));
const hasPedals = computed(() => throttleLevel.value !== null || brakeLevel.value !== null);
const slipLevel = computed(() => numberOrNull(telemetry.value.slip) ?? 0);
const slipHot = computed(() => slipLevel.value > 0.3);
// 4 g = пълният радиус на кръга (болидът в играта не минава ~3.5 g).
const G_FULL = 39.24;
const frictionDot = computed(() => {
    const ax = numberOrNull(telemetry.value.ax);
    const ay = numberOrNull(telemetry.value.ay);
    if (ax === null || ay === null) {
        return null;
    }
    const full = numberOrNull(telemetry.value.gEff) ?? G_FULL;
    const x = Math.max(-1, Math.min(1, ay / full));
    const y = Math.max(-1, Math.min(1, ax / full)); // спиране (ax < 0) → точката напред/нагоре
    return { left: `${50 + x * 42}%`, top: `${50 + y * 42}%` };
});
const frictionTone = computed(() => {
    const lockF = numberOrNull(telemetry.value.lockF) ?? 0;
    const sat = Math.max(numberOrNull(telemetry.value.satF) ?? 0, numberOrNull(telemetry.value.satR) ?? 0);
    if (lockF > 0.3) {
        return 'bg-red-500';
    }
    return sat > 0.95 ? 'bg-amber-400' : 'bg-white';
});

// 331 км/ч = CAR.maxSpeed (92 m/s) — fallback, докато Game не праща speedRatio.
const speedRatio = computed(() => {
    const ratio = numberOrNull(telemetry.value.speedRatio);
    return ratio === null ? Math.min(1, (telemetry.value.speed ?? 0) / 331) : Math.max(0, Math.min(1, ratio));
});

// ── Кула на състезанието: интервали в секунди, ▲/▼ при смяна на място ────
// A race gap in tenths with its sign. Side by side it rounds to 0,0 and has
// none („П4 −0,0“ read as a number to decode, W1 lens).
const signedGap = (seconds, sign = 1) => bgGap(sign * Math.max(0, seconds) * 1000, 1).replace('±', '');
const towerGap = (row, idx) => {
    if (idx === 0) {
        return 'Лидер';
    }
    if (row.lapped > 0) {
        return `+${row.lapped} обик.`;
    }
    // Точките за хронометраж (race.js) са през 20 m — десетите са честната точност.
    return typeof row.gapS === 'number' ? signedGap(row.gapS) : '';
};
const towerArrow = (row) => (row.delta > 0 ? '▲' : row.delta < 0 ? '▼' : '');

const raceTotalLaps = computed(
    () => telemetry.value.raceTotalLaps || GameClass?.RACE_TOTAL_LAPS || RACE_TOTAL_LAPS_FALLBACK
);

// ── Мини-картата: пътят по сектори, S/F тик, точка с посока ──────────────
const minimapCanvas = ref(null);
// Backing резолюция 256 px за 128/72 CSS px — иначе линията е размазана на DPR 2.
const MINIMAP_PX = 256;
const minimapCss = computed(() => (isMobile.value ? 72 : 128));
// Player / bot / official ghost (gold) / personal ghost (blue) / duel ghost
// (coral): the type comes from Game (mapDots.t) and follows the 3D ghost's
// tint. The ghost tints are the car's regions.ghosts (carBoot.generated.js),
// copied here because the page imports no game module; GamePageTest keeps
// the duel colour equal to the boot's regions.ghosts.rival.
const DOT_COLORS = ['#e10600', '#9aa3ad', '#f2c14e', '#9fc8ff', '#fc787c'];
const SECTOR_STROKE = {
    purple: '#e879f9',
    green: '#34d399',
    yellow: '#fbbf24',
    none: 'rgba(255,255,255,0.55)',
};

const drawMinimapPath = () => {
    drawMinimap(telemetry.value);
};

const drawMinimap = (values) => {
    const canvas = minimapCanvas.value;
    const minimap = game.value?.minimap;
    const path = minimap?.path;
    if (!canvas || !path || path.length < 2) {
        return;
    }

    const ctx = canvas.getContext('2d');
    const s = MINIMAP_PX;
    const pad = 18;
    const scale = s - pad * 2;
    const px = (x) => pad + x * scale;
    const py = (y) => pad + y * scale;
    ctx.clearRect(0, 0, s, s);

    // Секторите като трети по прогрес (както sim.js) — освен ако Game не
    // подаде точни граници (minimap.sectorBreaks = [f1, f2], 0..1).
    const count = path.length;
    const breaks = Array.isArray(minimap.sectorBreaks) && minimap.sectorBreaks.length >= 2
        ? minimap.sectorBreaks
        : [1 / 3, 2 / 3];
    const bounds = [0, Math.floor(breaks[0] * count), Math.floor(breaks[1] * count), count];

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = 5;
    for (let sec = 0; sec < 3; sec++) {
        const state = liveSectorStates.value[sec];
        const running = values.started && !state && values.sector === sec + 1;
        ctx.strokeStyle = state ? SECTOR_STROKE[state] : running ? 'rgba(255,255,255,0.9)' : SECTOR_STROKE.none;
        ctx.beginPath();
        for (let i = bounds[sec]; i <= bounds[sec + 1]; i++) {
            const [x, y] = path[i % count];
            if (i === bounds[sec]) {
                ctx.moveTo(px(x), py(y));
            } else {
                ctx.lineTo(px(x), py(y));
            }
        }
        ctx.stroke();
    }

    // Старт/финал: къс тик, перпендикулярен на посоката на движение там.
    const dir = minimap.startDir ?? { x: path[1][0] - path[0][0], y: path[1][1] - path[0][1] };
    const len = Math.hypot(dir.x, dir.y) || 1;
    const nx = -dir.y / len;
    const ny = dir.x / len;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(px(path[0][0]) - nx * 9, py(path[0][1]) - ny * 9);
    ctx.lineTo(px(path[0][0]) + nx * 9, py(path[0][1]) + ny * 9);
    ctx.stroke();

    // Другите коли първо, играчът отгоре — с триъгълник по посоката, ако я има.
    let player = null;
    for (const dot of values.mapDots ?? []) {
        if (dot.t === 0) {
            player = dot;
            continue;
        }
        ctx.beginPath();
        ctx.arc(px(dot.x), py(dot.y), 5, 0, Math.PI * 2);
        ctx.fillStyle = DOT_COLORS[dot.t] ?? '#fff';
        ctx.fill();
    }
    if (player) {
        ctx.fillStyle = DOT_COLORS[0];
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        if (typeof player.h === 'number') {
            ctx.save();
            ctx.translate(px(player.x), py(player.y));
            ctx.rotate(player.h);
            ctx.beginPath();
            ctx.moveTo(11, 0);
            ctx.lineTo(-7, 7);
            ctx.lineTo(-7, -7);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
            ctx.restore();
        } else {
            ctx.beginPath();
            ctx.arc(px(player.x), py(player.y), 7, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
        }
    }
};

// Очертанието за зареждащия екран: SVG път (0..100) от minimap.path.
const trackOutline = ref(null);
const outlineSvg = computed(() => {
    const path = trackOutline.value;
    if (!path || path.length < 2) {
        return '';
    }
    return `${path.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${(x * 100).toFixed(1)} ${(y * 100).toFixed(1)}`).join(' ')} Z`;
});

// ── Класация / резултат ───────────────────────────────────────────────────
// Лилавите рекорди на пистата (обиколка + по сектори), топ класация и резултатът
// от току-що завършената квалификационна обиколка.
const bests = ref({ lap_ms: null, sectors_ms: [null, null, null] });
const userBests = ref({ lap_ms: null, sectors_ms: [null, null, null] });
// Every load or save replaces them: the wheel gets the new references too.
watch([bests, userBests], () => pushTimingReferences());
const leaderboard = ref([]);
const result = ref(null); // { lapMs, sectorsMs: [..], valid }
const resultMeta = ref(null); // отговорът на сървъра: purple_lap, purple_sectors, rank…
// Референциите В МОМЕНТА на финала: след записа userBests вече включва
// тази обиколка и делтата спрямо личния рекорд би станала нула.
const resultReference = ref({ pb: null, record: null });
const submitting = ref(false);
const submitError = ref(null);
const resultTab = ref('times'); // 'times' | 'analysis'
const analysis = shallowRef(null); // Game.getLapAnalysis() за последната обиколка
const displayedLapMs = ref(null); // count-up на времето в резултатния екран
let countUpId = 0;
// Гост на финала: каква позиция би било времето му и кое време чака входа му:
// това, или по-доброто му отпреди (stashPendingRun; null: нищо не е запазено).
const guestPreview = ref(null); // { rank, ranked_users, leader_ms, gap_ms, purple_lap }
const guestSaveKept = ref(null);
// The runs that wait in this browser for the server (usePendingGameRun.js),
// and what became of them: { saving: how many }, then sendPendingRuns' outcome.
const waitingRuns = shallowRef([]);
const restored = shallowRef(null);
// The server answered that the session is over: authUser is only what the page was drawn with.
const signedOut = ref(false);

const fetchLeaderboard = async (slug, loadRun) => {
    const isCurrent = () => loadRun === gameLoadRun && selectedTrack.value?.slug === slug;
    try {
        const { data } = await window.axios.get(`/game/leaderboard/${slug}`);
        if (!isCurrent()) {
            return;
        }
        bests.value = data.bests ?? { lap_ms: null, sectors_ms: [null, null, null] };
        userBests.value = data.user_bests ?? { lap_ms: null, sectors_ms: [null, null, null] };
        leaderboard.value = data.top ?? [];
        // Чичо Падок from the board (W3.6, `official`): his targets also reach
        // a device whose own ghost keeps his ghost from loading. A server
        // without the key sends none, and nothing changes.
        if (data.official) {
            loadLapTiers().then((module) => isCurrent() && rememberOfficialTarget(module.officialFromBoard(data.official))).catch(() => {});
        }
    } catch {
        if (!isCurrent()) {
            return;
        }
        // Класацията е бонус — липсата ѝ не бива да чупи играта.
        bests.value = { lap_ms: null, sectors_ms: [null, null, null] };
        userBests.value = { lap_ms: null, sectors_ms: [null, null, null] };
        leaderboard.value = [];
    }
};

const stopCountUp = () => {
    if (countUpId && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(countUpId);
    }
    countUpId = 0;
};

// Времето „набира" от нула за 700 ms (ease-out); при reduced motion — веднага.
const runCountUp = (targetMs) => {
    stopCountUp();
    if (prefersReducedMotion.value || typeof requestAnimationFrame !== 'function') {
        displayedLapMs.value = targetMs;
        return;
    }
    const start = performance.now();
    const DURATION = 700;
    const step = (now) => {
        const t = Math.min(1, (now - start) / DURATION);
        const eased = 1 - Math.pow(1 - t, 3);
        displayedLapMs.value = t < 1 ? Math.round(targetMs * eased) : targetMs;
        countUpId = t < 1 ? requestAnimationFrame(step) : 0;
    };
    countUpId = requestAnimationFrame(step);
};

// ── „Обиколка след обиколка“ (W5.12, D7-3) ───────────────────────────────
// For a player with a counted lap on this track: a finished lap is a toast
// (GameDriveNotes) and the next run starts at once. A guest's laps, a first
// lap, and a page without the drive notes keep the full result.
const hotlapAvailable = computed(() => authUser.value !== null && rivals.value === 'solo' && userBests.value.lap_ms !== null);

// Финал на квалификационната обиколка → резултатен екран + (ако е валидна и има
// вход) запис в класацията.
const onFinish = (res) => {
    resultReference.value = { pb: userBests.value.lap_ms, record: bests.value.lap_ms };
    resultTarget.value = lapTargetOf(res);
    // The player's best here before this lap: the server's, or the device
    // ghost the lap was driven against.
    resultTierBeforeMs.value = fasterOf(resultReference.value.pb, resultTarget.value?.kind === 'personal' ? resultTarget.value.lapMs : null);
    clearSplitChip();
    clearCoachHint();
    if (settings.value.hotlap && hotlapAvailable.value && driveNotes.value) {
        // An invalid lap has no toast: the HUD has said why.
        if (res.valid && res.trace) {
            driveNotes.value.showLap({ lapMs: res.lapMs, deltaMs: res.lapMs - resultTierBeforeMs.value });
            submitLap(res);
        }
        // After Game's step, which calls this.
        nextTick(newLap);
        return;
    }
    result.value = res;
    // W3.7: the first lap under Сребро (his own lap) asks once about „Ръчна газ“.
    offerThrottleQuestion('silver', {
        beatSilver: res.valid === true && lapTiers !== null && lapTiers
            .tiersEarned(lapTiers.officialTiers(officialTargetHere.value), resultTierBeforeMs.value, fasterOf(resultTierBeforeMs.value, res.lapMs))
            .includes('silver'),
    });
    resultMeta.value = null;
    submitError.value = null;
    resultTab.value = 'times';
    runCountUp(res.lapMs);

    analysis.value = null;
    if (gameApi.value.analysis) {
        try {
            analysis.value = game.value?.getLapAnalysis() ?? null;
        } catch {
            // Анализът е бонус — без него резултатът пак се показва.
        }
    }

    // onFinish идва само от соло обиколки (състезанието завършва с подиум,
    // без запис — контактите го правят невъзпроизводимо за валидацията).
    if (res.valid && res.trace && authUser.value) {
        submitLap(res);
    } else if (res.valid && res.trace) {
        offerGuestSave(res);
    }
};

/**
 * Гост с чиста обиколка: времето се заделя, а екранът казва каква позиция е
 * това. Преди тук нямаше нищо освен сив ред „Влез" — и обиколката се губеше,
 * дори човекът да влезеше веднага.
 */
const offerGuestSave = async (res) => {
    guestPreview.value = null;
    guestSaveKept.value = stashPendingRun({
        kind: 'lap',
        track: selectedTrack.value.slug,
        sim_version: res.simVersion,
        payload: {
            track: selectedTrack.value.slug,
            lap_ms: res.lapMs,
            sectors: res.sectorsMs,
            trace: res.trace,
            sim_version: res.simVersion,
        },
    });

    const previewedSlug = selectedTrack.value.slug;

    try {
        const { data } = await window.axios.post('/game/lap/preview', {
            track: previewedSlug,
            lap_ms: res.lapMs,
        });

        // Пистата може да се е сменила, докато заявката лети.
        if (selectedTrack.value?.slug === previewedSlug) {
            guestPreview.value = data;
        }
    } catch {
        // Позицията е бонус — поканата за запазване стои и без нея.
    }
};

/**
 * A signed-in player's run that did not reach the server waits here, under his
 * id, and goes out from the lobby (submitPendingRuns).
 *
 * @returns {string|null} What he reads: which time waits, and what sends it; null when nothing does
 */
const keepUnsentRun = (error, kind, payload) => {
    signedOut.value = needsSignIn(error);
    const run = { kind, track: payload.track, sim_version: payload.sim_version, payload };
    const keptMs = refusedForGood(error) ? null : stashPendingRun(run, authUser.value?.id ?? null);
    if (keptMs === null) {
        return null;
    }
    return [
        keptMs < pendingRunMs(run) ? `Времето не е записано. Тук пазим по-бързото ти: ${formatMs(keptMs)}.` : 'Времето още не е записано, но го пазим тук.',
        signedOut.value ? 'Вече не си вписан: влез отново и ще го запишем.' : 'Презареди страницата и ще го изпратим.',
    ].join(' ');
};

const submitLap = async (res) => {
    if (!selectedTrack.value) {
        return;
    }

    // Пистата може да се смени, докато заявката лети — тогава отговорът се
    // изхвърля, вместо да пренапише класацията на НОВАТА писта.
    const submittedSlug = selectedTrack.value.slug;
    const recordedAttempt = sessionTracker.current;

    submitting.value = true;
    submitError.value = null;

    const payload = {
        track: submittedSlug,
        lap_ms: res.lapMs,
        sectors: res.sectorsMs,
        // Записът на входа — сървърът преиграва обиколката и я потвърждава.
        trace: res.trace,
        sim_version: res.simVersion,
    };

    try {
        const { data } = await window.axios.post('/game/lap', payload);
        sessionTracker.record('lap_submitted', { save_status: 'pending' }, recordedAttempt);
        // Every accepted lap is on the board (pending counts): the track is
        // not free any more, whichever track the page shows now.
        claimFreeTrack(submittedSlug);

        if (selectedTrack.value?.slug !== submittedSlug) {
            return;
        }

        resultMeta.value = data;
        bests.value = data.bests ?? bests.value; // включва и тази обиколка
        userBests.value = data.user_bests ?? userBests.value;
        leaderboard.value = data.top ?? leaderboard.value;
    } catch (e) {
        sessionTracker.record('lap_save_failed', { save_status: 'failure', error_code: e?.response?.status === 422 ? 'validation_failed' : 'request_failed' }, recordedAttempt);
        const kept = keepUnsentRun(e, 'lap', payload);
        if (selectedTrack.value?.slug === submittedSlug) {
            submitError.value = kept ?? (e?.response?.data?.message || 'Времето не се записа. Опитай пак.');
            // Without the result dialog (a hotlap, or the player has left it) a word on the stage says it.
            if (result.value === null) {
                showStageNote(submitError.value, 5000);
            }
        }
    } finally {
        submitting.value = false;
    }
};

const clearResult = () => {
    stopCountUp();
    if (throttleQuestion.value === 'silver') {
        throttleQuestion.value = null;
    }
    result.value = null;
    resultMeta.value = null;
    submitError.value = null;
    analysis.value = null;
    displayedLapMs.value = null;
    guestPreview.value = null;
    guestSaveKept.value = null;
};

/**
 * What waits in this browser goes to the boards by itself: when the page opens
 * (a guest is back from signing in, a player has reloaded) and when the player
 * is back in the lobby. With nobody signed in the lobby says what waits.
 */
const submitPendingRuns = async () => {
    if (restored.value?.saving) {
        return;
    }

    const userId = authUser.value?.id ?? null;
    waitingRuns.value = pendingRuns({ userId, simVersion: props.simVersion, raceVersion: props.raceVersion });
    if (userId === null || waitingRuns.value.length === 0) {
        return;
    }

    restored.value = { saving: waitingRuns.value.length };
    const outcome = await sendPendingRuns(waitingRuns.value, (url, payload) => window.axios.post(url, payload));
    restored.value = outcome;
    waitingRuns.value = outcome.waiting;
    signedOut.value = outcome.signedOut;

    for (const { run, data } of outcome.saved.filter(({ run: { kind } }) => kind === 'lap')) {
        claimFreeTrack(run.track);
        // Класацията на екрана още е отпреди вписването.
        if (selectedTrack.value?.slug === run.track) {
            bests.value = data.bests ?? bests.value;
            userBests.value = data.user_bests ?? userBests.value;
            leaderboard.value = data.top ?? leaderboard.value;
        }
    }
};

onMounted(submitPendingRuns);
watch(selectedTrack, (track) => {
    if (track === null) {
        submitPendingRuns();
    } else if (!restored.value?.saving) {
        // Read in the lobby once: the next lap may change the place it names.
        restored.value = null;
    }
});

const runTrack = (run) => trackNameBg({ slug: run.track, name: run.track });
const runName = (run) => (run.kind === 'race' ? `състезание на ${runTrack(run)}` : runTrack(run));

/** What the lobby says about them, a line for each: { text, good, signIn: the text of the link to the sign-in }. */
const runNotes = computed(() => {
    const { saving = 0, saved = [], refused = [] } = restored.value ?? {};
    if (saving > 0) {
        return [{ text: saving > 1 ? 'Записваме времената ти…' : 'Записваме времето ти…', good: true }];
    }

    const notes = [];
    if (saved.length === 1) {
        const [{ run, data }] = saved;
        notes.push({ text: `Готово — ${run.kind === 'race' ? 'състезанието' : 'времето'} ти на ${runTrack(run)} е в класацията. Позиция №${data.rank}.`, good: true });
    } else if (saved.length > 1) {
        notes.push({ text: `Готово — времената ти са в класацията: ${saved.map(({ run, data }) => `${runName(run)} (№${data.rank})`).join(', ')}.`, good: true });
    }
    for (const { run, message } of refused) {
        notes.push({ text: `Не се записа: ${runName(run)}. ${message || 'Карай пак — вече си вписан и новото време ще влезе в класацията.'}` });
    }
    const waiting = waitingRuns.value;
    if (waiting.length > 0) {
        const them = waiting.length > 1 ? 'ги' : 'го';
        const signIn = authUser.value === null || signedOut.value;
        notes.push({
            text: [
                `${waiting.length > 1 ? 'Незаписани времена' : 'Незаписано време'}: ${waiting.map((run) => `${runName(run)} (${formatMs(pendingRunMs(run))})`).join(', ')}.`,
                // Not whoever signs in next: on a shared computer it may be somebody else.
                ...(signIn && waiting.some((run) => run.user_id !== null) ? [`Пазим ${them} за профила, който ${them} е направил.`] : []),
                ...(signIn ? [] : [`Презареди страницата и ще ${them} изпратим.`]),
            ].join(' '),
            signIn: signIn && `Влез и ще ${them} запишем`,
        });
    }
    return notes;
});

/**
 * The rebuild a lost context left pending under the result (actOnFailure):
 * run now, as the player leaves the result. Same stage, fresh canvas, and the
 * new run starts by itself, as a new lap does (resumeOf).
 *
 * @returns {boolean} Whether a rebuild took over
 */
const runDeferredRebuild = () => {
    if (deferredRebuild === null) {
        return false;
    }
    const loss = deferredRebuild;
    deferredRebuild = null;
    // Leaving the result is the player's own tap: back to the full screen as for any new run, nothing holds the
    // start, and the time on the result is not the rebuild's.
    restoreImmersiveForNextRun();
    startAgain({
        notice: RECOVERY_COPY.rebuilt,
        rebuild: true,
        resume: resumeOf({ ...loss, left: true, held: false, resumedAt: performance.now() }),
    });
    return true;
};

const newLap = () => {
    if (runDeferredRebuild()) {
        return;
    }
    // First: a click's fullscreen request goes out before the reset's work.
    restoreImmersiveForNextRun();
    replaying.value = false;
    clearResult();
    clearSplitChip();
    game.value?.reset(true);
};

// Ново състезание от подиума: решетка + светлини отначало.
const newRace = () => {
    if (runDeferredRebuild()) {
        return;
    }
    restoreImmersiveForNextRun();
    replaying.value = false;
    clearRaceResult();
    raceMessages.value = [];
    game.value?.reset(true);
};

// ── Снимка и клип: Web Share на телефон, сваляне на десктоп ─────────────────
// The result's sharing (link, text, Story, card) is GameShareBar.
const capturing = ref(false);

const downloadBlob = (blob, filename) => {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    // Revoked after the click has been handed to the browser's download.
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
};

/**
 * Web Share where the browser shares files, else a download. A refused share
 * (no user activation left, an in-app browser that says no) downloads too;
 * only the player's own cancel (AbortError) does nothing (W1.14).
 *
 * @returns {Promise<'shared'|'cancelled'|'downloaded'>}
 */
const shareBlob = async (blob, filename, type) => {
    const file = new File([blob], filename, { type });
    if (navigator.canShare?.({ files: [file] })) {
        try {
            await navigator.share({ files: [file] });
            return 'shared';
        } catch (error) {
            if (error?.name === 'AbortError') {
                return 'cancelled';
            }
        }
    }
    downloadBlob(blob, filename);
    return 'downloaded';
};

// A short word on the stage (a clip the browser would not record, R held in
// a race), gone after a few seconds. withChrome: the „Отвори в Chrome →“ link
// beside it, in an Android in-app browser (chromeIntentUrl).
const stageNote = ref(null);
const stageNoteChrome = ref(false);
let stageNoteTimer = null;
const showStageNote = (text, ms = 3000, withChrome = false) => {
    stageNote.value = text;
    stageNoteChrome.value = withChrome;
    window.clearTimeout(stageNoteTimer);
    stageNoteTimer = window.setTimeout(() => {
        stageNote.value = null;
    }, ms);
};
onBeforeUnmount(() => window.clearTimeout(stageNoteTimer));

// The lower third SHARE-CLIP's painter burns into a clip and a photo (W4.8):
// the name the share bar signs with (guests: none) and the replayed lap's
// sectors in their timing colours; Game.js adds the running clock.
const clipBurnIn = () => {
    const sectorsMs = result.value?.sectorsMs ?? telemetry.value.sectors?.map((s) => (s === null ? null : s * 1000));
    return {
        // As on the cards and in the text: a guest's or an invalid lap is not official.
        name: [authUser.value?.name, result.value && !(result.value.valid && authUser.value) && '(неофициално)'].filter(Boolean).join(' ') || null,
        sectors: [0, 1, 2].map((i) => ({ ms: sectorsMs?.[i] ?? null, state: result.value ? resultSectorStates.value[i] : 'none' })),
    };
};

// Снимка на кадъра / 12-секунден клип от реплея — само ако Game ги умее.
const takePhoto = async () => {
    // Not of a game that still loads (see restart()).
    if (!gameApi.value.photo || capturing.value || loading.value || !game.value) {
        return;
    }
    capturing.value = true;
    try {
        const blob = await game.value.capturePhoto({ burnIn: clipBurnIn() });
        if (blob) {
            recordVisitOnce('photo');
            // As for a clip: an Android in-app browser drops the download without a word.
            if (chromeIntentUrl.value && !navigator.canShare) {
                showStageNote('Снимката се сваля и споделя от Chrome.', 8000, true);
                return;
            }
            // A phone shares it; a desktop saves it (W4.9: Windows' share
            // flyout is no place for a photo).
            if (isMobile.value) {
                await shareBlob(blob, 'padok-igra.jpg', blob.type || 'image/jpeg');
            } else {
                downloadBlob(blob, 'padok-igra.jpg');
            }
        }
    } catch {
        // Отказан share/грешка при снимката — нищо.
    } finally {
        capturing.value = false;
    }
};

// The replay clip (W1.14). Recording takes 12 s, and a browser lets a page
// share only within seconds of a tap (Chrome: NotAllowedError), so a share
// right after the recording was lost without a word. The clip waits instead,
// and „Сподели клипа“ shares it from its own tap.
const clipBlob = shallowRef(null);
const recordClip = async () => {
    if (!gameApi.value.clip || capturing.value || !game.value) {
        return;
    }
    capturing.value = true;
    clipBlob.value = null;
    try {
        clipBlob.value = await game.value.recordClip(12, { burnIn: clipBurnIn() }) ?? null;
    } catch {
        clipBlob.value = null;
    } finally {
        capturing.value = false;
    }
    // None for a player who left the replay or the game while the encoder
    // warmed up (Game.recordClip): the browser refused nothing then.
    if (clipBlob.value === null && game.value && replaying.value) {
        recordVisitOnce('clip', { outcome: 'failed' });
        showStageNote('Браузърът не записва клип.');
    }
};

const shareClip = async () => {
    const blob = clipBlob.value;
    if (!blob) {
        return;
    }
    // MP4 where the browser records it (clipRecorder.js), else WebM: the name
    // says which. The file's type without the codecs: share sheets check the
    // bare MIME type.
    const type = (blob.type || 'video/webm').split(';')[0];
    const name = /mp4/i.test(type) ? 'padok-igra.mp4' : 'padok-igra.webm';
    // An Android in-app browser (Instagram, Facebook, Telegram…) shares no
    // files and drops a blob download: no „свален“ for a file that is not
    // there, the way to Chrome instead (W1 lens).
    if (chromeIntentUrl.value && !navigator.canShare?.({ files: [new File([blob], name, { type })] })) {
        showStageNote('Клипът се сваля и споделя от Chrome.', 8000, true);
        return;
    }
    const outcome = await shareBlob(blob, name, type);
    // The player's own cancel is no outcome.
    if (outcome !== 'cancelled') {
        recordVisitOnce('clip', { outcome });
    }
    if (outcome === 'downloaded') {
        // A phone may have dropped it as well: said as the share bar says it of a picture.
        showStageNote(isMobile.value ? 'Клипът е свален — ако не го виждаш, отвори страницата в браузъра.' : 'Клипът е свален.', isMobile.value ? 6000 : 3000);
    }
};

// ── Admin creative capture: 9:16 / 4:5 footage for ads, HUD hidden ────────
// The stage shrinks to the format's box and the backing store is rendered
// at the format's width (1080 px), with no governor mid-shot. The guides
// are DOM over the box: photos and clips (the canvas) never contain them.
// Desktop only (quick settings and K); phones have neither.
const captureAllowed = computed(() => authUser.value?.is_admin === true && !isMobile.value);
const capture = ref(null); // { format: 'story'|'feed', guides: boolean, box, busy: null|'photo'|'clip', note } | null
const captureCamera = ref(null); // the picker's id (W4.13), null until one is picked
// The toolbar row above the box (GameCapturePanel), kept free by captureBox.
const CAPTURE_TOOLBAR_PX = 64;
let captureWasImmersive = false;

// Admin-only code stays out of the page chunk every phone downloads: the
// geometry (creativeCapture.js) and the panel load once an admin's desktop
// page has mounted, long before K is pressed. Capture never starts without.
const loadCapturePanel = () => import('@/Components/Game/GameCapturePanel.vue');
const GameCapturePanel = defineAsyncComponent(loadCapturePanel);
const captureKit = shallowRef(null);
let captureKitLoad = null;
const loadCaptureKit = () => {
    captureKitLoad ??= Promise.all([import('@/game/creativeCapture.js'), loadCapturePanel()])
        .then(([kit]) => {
            captureKit.value = kit;
            return kit;
        })
        .catch(() => {
            captureKitLoad = null;
            return null;
        });
    return captureKitLoad;
};

// Game.js caps the DPR at 1.5 on low-power hardware (clampLowPowerQuality).
const captureMaxDpr = (kit, instance) => (instance?.lowPower === true ? kit.CAPTURE_LOW_POWER_MAX_DPR : kit.CAPTURE_MAX_DPR);

const captureQualityPatch = (instance) => {
    const box = capture.value.box;
    return {
        ...qualityPatchNow(instance),
        adaptive: false,
        ...(box ? { dpr: box.dpr } : {}),
    };
};

// The canvas at the box's layout size (Game.resize reads clientWidth), on
// screen where captureBox put it: fixed to the viewport, which the
// immersive stage covers.
const captureCanvasStyle = computed(() => (capture.value?.box && captureKit.value
    ? captureKit.value.captureStageStyle(capture.value.box)
    : null));

// Measure, size the box, then the renderer: the canvas gets its CSS size
// first, then the DPR that makes the backing store the format's width.
const layoutCapture = async () => {
    await nextTick();
    const instance = game.value;
    const kit = captureKit.value;
    if (!capture.value || !instance || !kit) {
        return;
    }
    const box = kit.captureBox(
        { width: window.innerWidth, height: window.innerHeight },
        kit.captureFormat(capture.value.format),
        { reservedTop: CAPTURE_TOOLBAR_PX, maxDpr: captureMaxDpr(kit, instance) },
    );
    capture.value = { ...capture.value, box };
    await nextTick();
    if (game.value !== instance || !capture.value) {
        return;
    }
    instance.resize();
    // The resolution governor lowers renderScale even with adaptive off, so
    // a shot could start (or drop mid-clip) below the format's 1080 px:
    // pinned, renderScale is 1 until exitCapture hands it back.
    instance.setResolutionPinned?.(true);
    applyQuality(instance);
};

const enterCapture = async () => {
    // Not while a game loads (see restart()): the panel photographs, films and picks the replay's cameras.
    if (!captureAllowed.value || loading.value || !game.value || capture.value || activeDialog.value !== null) {
        return;
    }
    // Loaded at mount for admins; awaiting it here only covers a slow chunk.
    const kit = captureKit.value ?? await loadCaptureKit();
    if (!kit || !game.value || capture.value || activeDialog.value !== null) {
        return;
    }
    clearCoachHint();
    clearSplitChip();
    captureWasImmersive = immersive.value;
    windowedByChoice = false;
    enterImmersive();
    capture.value = { format: 'story', guides: true, box: null, busy: null, note: null };
    void layoutCapture();
};

const exitCapture = () => {
    if (!capture.value) {
        return;
    }
    capture.value = null;
    // One chase camera serves live play and replays: its preset goes (W4.13).
    captureCamera.value = null;
    game.value?.setCaptureFraming?.(null);
    if (!captureWasImmersive && immersive.value) {
        windowedByChoice = true;
        leaveImmersive({ pause: false });
    }
    // The preset, the governor and the stage size come back.
    nextTick(() => {
        game.value?.setResolutionPinned?.(false);
        applyQuality();
        game.value?.resize();
    });
};

const setCaptureFormat = (format) => {
    if (!capture.value || !captureKit.value?.CAPTURE_FORMATS[format] || capture.value.format === format) {
        return;
    }
    capture.value = { ...capture.value, format, box: null, note: null };
    if (captureCamera.value === 'chase-portrait') {
        game.value?.setCaptureFraming?.(format);
    }
    void layoutCapture();
};

const toggleCaptureGuides = () => {
    if (capture.value) {
        capture.value = { ...capture.value, guides: !capture.value.guides };
    }
};

// W4.13: the replay cameras a capture can film with (GameCapturePanel's
// picker). T-cam, pod and heli are the TV director's forced shots (LD-A106),
// which come with the W4 Game that also has setCaptureFraming. The portrait
// chase is the chase camera framed for the box's format (9:16: closer).
const captureCameras = computed(() => (gameApi.value.captureFraming ? ['chase-portrait', 'tcam', 'pod', 'tv', 'heli'] : []));
const setCaptureCamera = (id) => {
    captureCamera.value = id;
    const chase = id === 'chase-portrait';
    setReplayCamera(chase ? 'chase' : id);
    game.value?.setCaptureFraming?.(chase ? capture.value?.format ?? null : null);
};
// The panel's „Надписи“: off films clean plates for ads (no burn-in).
const captureBurnIn = ref(true);

const captureShot = async (kind) => {
    const instance = game.value;
    const kit = captureKit.value;
    if (!capture.value || capture.value.busy || !instance || !kit) {
        return;
    }
    const format = kit.captureFormat(capture.value.format);
    capture.value = { ...capture.value, busy: kind, note: null };
    // fullSize: the box's own 1080 px, not a player clip's 720 (SHARE-CLIP).
    const burnIn = captureBurnIn.value ? { ...clipBurnIn(), fullSize: true } : null;
    try {
        const blob = kind === 'clip'
            ? (gameApi.value.clip ? await instance.recordClip(kit.CAPTURE_CLIP_SECONDS, { burnIn }) : null)
            : (gameApi.value.photo ? await instance.capturePhoto({ burnIn }) : null);
        if (blob) {
            downloadBlob(blob, kit.captureFileName(format, kind, blob.type));
        } else if (capture.value) {
            capture.value = { ...capture.value, note: kind === 'clip' ? 'Браузърът не записва клип.' : 'Снимката не се получи.' };
        }
    } catch {
        if (capture.value) {
            capture.value = { ...capture.value, note: 'Записът не се получи.' };
        }
    } finally {
        if (capture.value) {
            capture.value = { ...capture.value, busy: null };
        }
    }
};

// Leaving the immersive layout (Esc, the browser's own fullscreen UI) ends
// the capture as well; entering it re-measures the box.
watch(immersive, (on) => {
    if (!capture.value) {
        return;
    }
    if (on) {
        void layoutCapture();
    } else {
        exitCapture();
    }
});

// K: in and out of the capture mode (admins, desktop); G: the guides.
// Not while a dialog owns the keyboard; the TV replay has none.
const onCaptureKeydown = (event) => {
    if (!captureAllowed.value || !game.value || event.repeat || event.defaultPrevented
        || event.ctrlKey || event.metaKey || event.altKey) {
        return;
    }
    const element = event.target;
    if (element?.isContentEditable || element?.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]')) {
        return;
    }
    if (event.code === 'KeyK' && activeDialog.value === null) {
        event.preventDefault();
        if (capture.value) {
            exitCapture();
        } else {
            void enterCapture();
        }
    } else if (event.code === 'KeyG' && capture.value) {
        event.preventDefault();
        toggleCaptureGuides();
    }
};
onMounted(() => {
    document.addEventListener('keydown', onCaptureKeydown);
    // isMobile is known by now (the settings onMounted above ran first).
    if (captureAllowed.value) {
        void loadCaptureKit();
    }
});
onBeforeUnmount(() => document.removeEventListener('keydown', onCaptureKeydown));

// Дуел директно от резултатния екран: духът се зарежда в ТЕКУЩАТА игра
// (без ново зареждане на пистата) и тръгва нова обиколка.
const duelFromBoard = async (row) => {
    if (!game.value || !selectedTrack.value || !row.has_ghost) {
        return;
    }
    const instance = game.value;
    try {
        const { data } = await window.axios.get(
            `/game/ghost/${selectedTrack.value.slug}/${row.user_id}`
        );
        if (game.value === instance && instance.setRivalGhost(data)) {
            rivalInfo.value = { name: data.name, lapMs: data.lap_ms };
            // The start every retry repeats, a rebuild held under this result included.
            failureTrack.rivalUserId = row.user_id;
            newLap();
        }
    } catch {
        // Духът междувременно е изчезнал — нищо.
    }
};

// ── ТВ повторение на завършената обиколка ─────────────────────────────────
const replaying = ref(false);
const replaySpeed = ref(1);
const replayCamera = ref('tv'); // 'tv' | 'onboard' | 'chase'
// 0 is ⏸ (W4.9): the director holds the frame, Game freezes the particles
// and the exposure, so a photo can wait for the right moment.
const REPLAY_SPEEDS = [0, 0.5, 1, 2];
const REPLAY_CAMERAS = [
    { v: 'tv', l: 'ТВ' },
    { v: 'chase', l: 'Отзад' },
    { v: 'onboard', l: 'Кокпит' },
];
const replayCameras = computed(() => REPLAY_CAMERAS.filter((cam) => cam.v !== 'onboard' || cockpitAllowed.value));
const replayProgress = computed(() => numberOrNull(telemetry.value.replayProgress));
// W4.10: the clock on the „ПОВТОРЕНИЕ“ chip. The director's frames are the
// lap's, line to line, so its progress × the lap's time is the lap clock:
// exact at both ends, within one recorded frame between them.
const replayClock = computed(() => {
    const lapSeconds = result.value ? result.value.lapMs / 1000 : telemetry.value.lastLap;
    return formatLapTime(lapSeconds && replayProgress.value !== null ? lapSeconds * replayProgress.value : null);
});
// Секторните тикове по скръбъра: кумулативните сектори / времето на обиколката.
const replaySectorTicks = computed(() => {
    const r = result.value;
    let sectors = r?.sectorsMs;
    let lapMs = r?.lapMs;
    if (!sectors) {
        const t = telemetry.value;
        if (t.lastLap && t.sectors?.every((s) => s !== null)) {
            sectors = t.sectors.map((s) => s * 1000);
            lapMs = t.lastLap * 1000;
        }
    }
    if (!sectors || !lapMs || sectors.some((s) => s === null)) {
        return [1 / 3, 2 / 3];
    }
    return [sectors[0] / lapMs, (sectors[0] + sectors[1]) / lapMs];
});

const hasReplayControls = computed(
    () => gameApi.value.replaySpeed || gameApi.value.replayCamera || gameApi.value.replaySeek || gameApi.value.clip
);

const setReplaySpeed = (speed) => {
    replaySpeed.value = speed;
    game.value?.setReplaySpeed?.(speed);
};

const setReplayCamera = (mode) => {
    replayCamera.value = mode;
    game.value?.setReplayCamera?.(mode);
};

const seekReplay = (fraction) => {
    const instance = game.value;
    if (!instance) {
        return;
    }
    const f = Math.max(0, Math.min(1, fraction));
    if (typeof instance.setReplayTime === 'function') {
        instance.setReplayTime(f);
    } else {
        instance.seekReplay?.(f);
    }
};

// ── Стартова процедура (състезание): брой светнали лампи, null = няма ─────
const launchLights = ref(null);

// ── Финал на състезанието: {position, standings, totalMs…} от Game.onRaceFinish ─
const raceResult = ref(null);
// Записът в класацията „Състезание": отговорът на сървъра и статусът.
const raceMeta = ref(null); // { total_ms, personal_best, rank, user_best_ms, top }
const raceSubmitting = ref(false);
const raceSubmitError = ref(null);
const raceHasTrace = ref(false);
let raceSubmitRun = 0;

// Задочна битка: {name, totalMs} на съперника от класацията „Състезание".
const raceRivalInfo = ref(null);

// Радиото: последните съобщения от Game.onRaceMessage, всяко живее кратко.
const raceMessages = ref([]);
const RADIO_MESSAGE_MS = 3500;
let radioKey = 0;
const pushRaceMessage = (message) => {
    const key = ++radioKey;
    raceMessages.value = [...raceMessages.value.slice(-2), { ...message, key }];
    setTimeout(() => {
        raceMessages.value = raceMessages.value.filter((item) => item.key !== key);
    }, RADIO_MESSAGE_MS);
};

// Време в класирането на подиума: победителят с общо време, останалите с
// разлика, нефиниширалите с обиколки назад.
const classificationTime = (row) => {
    if (!row.finished) {
        return row.lapsDown > 0 ? `+${row.lapsDown} обик.` : 'на пистата';
    }
    if (row.position === 1 || row.gapMs === null) {
        return formatMs(row.totalMs);
    }
    return bgGap(row.gapMs, 3);
};

const submitRace = async (outcome, trace) => {
    if (!selectedTrack.value) {
        return;
    }

    // „Ново състезание"/смяна на пистата, докато заявката лети → отговорът
    // вече не принадлежи на показания подиум.
    const run = ++raceSubmitRun;
    const recordedAttempt = sessionTracker.current;

    raceSubmitting.value = true;
    raceSubmitError.value = null;

    const payload = {
        track: selectedTrack.value.slug,
        race_ms: outcome.raceMs,
        penalties: outcome.penalties,
        position: outcome.position,
        // Записът на входа — сървърът преиграва цялото състезание.
        trace,
        sim_version: outcome.simVersion,
        race_version: outcome.raceVersion,
        // The board (W3.4): the server checks both against the replay.
        level: outcome.level,
        laps: outcome.laps,
    };

    try {
        const { data } = await window.axios.post('/game/race', payload);
        sessionTracker.record('lap_submitted', { save_status: 'pending' }, recordedAttempt);

        if (run === raceSubmitRun) {
            raceMeta.value = data;
        }
    } catch (e) {
        sessionTracker.record('lap_save_failed', { save_status: 'failure', error_code: e?.response?.status === 422 ? 'validation_failed' : 'request_failed' }, recordedAttempt);
        const kept = keepUnsentRun(e, 'race', payload);
        if (run === raceSubmitRun) {
            raceSubmitError.value = kept ?? (e?.response?.data?.message || 'Времето не се записа.');
        }
    } finally {
        if (run === raceSubmitRun) {
            raceSubmitting.value = false;
        }
    }
};

const clearRaceResult = () => {
    raceSubmitRun++;
    raceResult.value = null;
    raceMeta.value = null;
    raceSubmitting.value = false;
    raceSubmitError.value = null;
    raceHasTrace.value = false;
};

// ── Дуел: духът на съперник от класацията ─────────────────────────────────
const rivalInfo = ref(null); // {name, lapMs} — показва се като чип в HUD-а

// ── Класация на pre-game екрана: разгъната писта + редовете ѝ ─────────────
const expandedBoard = ref(null); // slug на пистата с отворена класация
const boardRows = ref([]);
const boardOfficialMs = ref(null); // Чичо Падок's time on the open board's track (W5.10)
const boardWeekly = ref(null); // седмичната класация (само пистата на уикенда)
const boardRaceRows = ref([]); // класацията „Състезание" (общо време + наказания)
const boardTab = ref('all'); // 'week' | 'all' | 'race'
const boardLoading = ref(false);
// The race board the tab shows (raceLevels.js, W3.4): races are ranked per
// level and length; a board opens on the player's own race. raceBoardRun
// drops a late answer for a board no longer shown.
const boardRace = ref({ level: 'champion', laps: 3 });
let raceBoardRun = 0;

const boardTabs = computed(() => [
    ...(boardWeekly.value !== null ? [{ v: 'week', l: 'Тази седмица' }] : []),
    { v: 'all', l: 'Сам на пистата' },
    { v: 'race', l: 'Състезание' },
]);

const displayedBoardRows = computed(() => {
    if (boardTab.value === 'race') {
        return boardRaceRows.value;
    }

    return boardTab.value === 'week' && boardWeekly.value !== null ? boardWeekly.value : boardRows.value;
});
// Row 0 (W5-D13): his target heads the lap tabs, above №1. Not a race's total.
const boardTargetMs = computed(() => (boardTab.value === 'race' ? null : boardOfficialMs.value));
// „Карай и вземи №1“ on an empty board: a run on that very board.
const startFromBoard = (track) => {
    const race = boardTab.value === 'race';
    rivals.value = race ? 'race' : 'solo';
    if (race) {
        settings.value.raceLevel = boardRace.value.level;
        settings.value.raceLaps = boardRace.value.laps;
    }
    startGame(track);
};
const copiedChallenge = ref(null); // ключ на реда с копиран линк (за ✓)

const toggleBoard = async (slug) => {
    if (expandedBoard.value === slug) {
        expandedBoard.value = null;
        return;
    }
    expandedBoard.value = slug;
    void loadShareLinks().catch(() => {});
    boardRows.value = [];
    boardOfficialMs.value = null;
    boardWeekly.value = null;
    boardRaceRows.value = [];
    boardRace.value = { ...raceChoice.value };
    const raceRun = ++raceBoardRun;
    boardLoading.value = true;
    try {
        const { data } = await window.axios.get(`/game/leaderboard/${slug}`, { params: raceBoardParams(boardRace.value) });
        if (expandedBoard.value === slug) {
            boardRows.value = data.top ?? [];
            boardOfficialMs.value = data.official?.lap_ms ?? null;
            boardWeekly.value = data.weekly ?? null;
            if (raceRun === raceBoardRun) {
                boardRaceRows.value = data.race_top ?? [];
            }
            // Пистата на уикенда отваря направо седмичното предизвикателство.
            boardTab.value = data.weekly !== null && data.weekly !== undefined ? 'week' : 'all';
        }
    } catch {
        if (expandedBoard.value === slug) {
            boardRows.value = [];
            boardRaceRows.value = [];
            // Без weekly данни табът „Тази седмица" от предишна писта би
            // показал седмично празно съобщение на писта без предизвикателство.
            boardTab.value = 'all';
        }
    } finally {
        // Закъснял отговор за ВЕЧЕ сменена писта не бива да гаси спинера
        // на текущата (и обратно) — всичко е гейтнато по slug-а.
        if (expandedBoard.value === slug) {
            boardLoading.value = false;
        }
    }
};

// A level or length chip on the race tab: that board's rows (the same
// endpoint; the solo rows stay as they are).
const showRaceBoard = async (slug, race) => {
    const next = readBoardKey(boardKeyOf(race));
    if (expandedBoard.value !== slug || boardKeyOf(next) === boardKeyOf(boardRace.value)) {
        return;
    }
    boardRace.value = next;
    const run = ++raceBoardRun;
    boardLoading.value = true;
    try {
        const { data } = await window.axios.get(`/game/leaderboard/${slug}`, { params: raceBoardParams(next) });
        if (run === raceBoardRun && expandedBoard.value === slug) {
            boardRaceRows.value = data.race_top ?? [];
        }
    } catch {
        if (run === raceBoardRun && expandedBoard.value === slug) {
            boardRaceRows.value = [];
        }
    } finally {
        if (run === raceBoardRun && expandedBoard.value === slug) {
            boardLoading.value = false;
        }
    }
};

// Линк-покана: отваря играта директно в дуел срещу духа на потребителя.
// Same link as the share bar's lap link (shareLinks.js), UTM tags included,
// so the visit it brings is attributed to a share.
// shareLinks.js loads when a board opens (and with the result's share bar):
// a static import here would be a module the page shares with its lazy share
// bar, and Rollup then folds the page out of the Vite manifest (step 7 W1).
let shareLinks = null;
const loadShareLinks = () => import('@/game/shareLinks.js').then((module) => {
    shareLinks = module;
    return module;
});
const challengeLink = (slug, userId) =>
    shareLinks.shareUrl({ origin: window.location.origin, slug, kind: 'lap', rivalUserId: userId });

let copiedTimer = null;
// A blocked clipboard shows the link in a read-only field under its board
// ({key, url}): the in-app browsers that block the clipboard block prompt() too.
const duelLinkManual = ref(null);

const copyChallenge = async (slug, userId, key) => {
    // Loaded with the board, so the copy stays in this tap's activation; a
    // module that never came copies nothing.
    if (shareLinks === null && !await loadShareLinks().catch(() => null)) {
        return;
    }
    const link = challengeLink(slug, userId);
    try {
        if (!navigator.clipboard?.writeText) {
            throw new Error('no clipboard');
        }
        await navigator.clipboard.writeText(link);
        duelLinkManual.value = null;
        copiedChallenge.value = key;
        // Един таймер: повторен клик рестартира отброяването, вместо старият
        // таймер да гаси ✓-то предсрочно.
        clearTimeout(copiedTimer);
        copiedTimer = setTimeout(() => {
            copiedChallenge.value = null;
        }, 2500);
    } catch {
        // Клипбордът е блокиран (in-app браузър, без HTTPS) — линкът отива в
        // поле само за четене, вече маркиран.
        duelLinkManual.value = { key, url: link };
        await nextTick();
        const input = document.querySelector('[data-duel-link-input]');
        input?.scrollIntoView?.({ block: 'nearest' });
        input?.focus({ preventScroll: true });
        input?.select();
    }
};

// Step 7 W2.2: Game.startReplay waits for the TV director's chunk and resolves
// a boolean (the dialogs keep their replay button busy until this resolves).
const startReplay = async () => {
    if (await game.value?.startReplay()) {
        replaying.value = true;
        replaySpeed.value = 1;
        replayCamera.value = 'tv';
        clipBlob.value = null;
        recordVisitOnce('replay');
    }
};

const stopReplay = () => {
    game.value?.stopReplay();
    replaying.value = false;
};

// Лилаво = рекорд на пистата. Докато сървърът не отговори, сравняваме локално
// спрямо рекордите отпреди обиколката; после ползваме авторитетния отговор.
const lapIsPurple = computed(() => {
    if (!result.value || !result.value.valid) {
        return false;
    }
    if (resultMeta.value) {
        return resultMeta.value.purple_lap;
    }
    // Строго < като сървъра (изравняване не е нов рекорд на пистата).
    return bests.value.lap_ms === null || result.value.lapMs < bests.value.lap_ms;
});

const sectorIsPurple = (i) => {
    if (!result.value || !result.value.valid || result.value.sectorsMs[i] === null) {
        return false;
    }
    if (resultMeta.value) {
        return resultMeta.value.purple_sectors?.[i] ?? false;
    }
    const best = bests.value.sectors_ms[i];
    return best === null || result.value.sectorsMs[i] < best;
};

// ── Honest first results (W1.13) ─────────────────────────────────────────
// Until a board holds 3 other times, its first place is „Първото време на
// пистата“, and purple only when the lap also beats Цел: after the reset
// every first lap on a track (a cut one, 2.3 s off the target) was told it
// is „the fastest time in Падок“, in purple, under a red „Цел +2.342“.
// The others on the board: the guest preview's ranked_users, or the rows
// that are not the player's own.
const THIN_BOARD_OTHERS = 3;
const resultBoardOthers = computed(() => (authUser.value
    ? leaderboard.value.filter((row) => !row.is_you).length
    : guestPreview.value?.ranked_users ?? null));
const resultThinBoard = computed(() => resultBoardOthers.value !== null && resultBoardOthers.value < THIN_BOARD_OTHERS);
// The thin board's first place, slower than Цел: neutral, no purple, no trophy.
// Against Цел itself when known, not the lap's own target (a personal best
// from lap 2 on, see officialTargetMs).
const resultFirstOnThinBoard = computed(() => {
    const goalMs = officialTargetMs.value ?? resultTarget.value?.lapMs;
    return resultThinBoard.value && Number.isFinite(goalMs) && result.value?.lapMs >= goalMs;
});
// What that first place is, said as it is: the track's first time only with
// nobody else on the board and no earlier time of the player's own; ahead of
// 1–2 others, the fastest of them ('fastest'); a signed-in player who only
// beat his own earlier time, a personal best ('pb'). null off a thin board.
const resultThinFirst = computed(() => {
    if (!resultThinBoard.value) {
        return null;
    }
    if (resultBoardOthers.value > 0) {
        return 'fastest';
    }
    return authUser.value && resultReference.value.pb !== null ? 'pb' : 'first';
});

// Цвят на сектор/обиколка (F1): лилаво = рекорд на всички (има предимство),
// зелено = личен рекорд, жълто = по-бавно от личния рекорд.
const sectorState = (i) => {
    if (!result.value || !result.value.valid || result.value.sectorsMs[i] === null) {
        return 'none';
    }
    if (sectorIsPurple(i) && !resultFirstOnThinBoard.value) {
        return 'purple';
    }
    if (resultMeta.value) {
        return resultMeta.value.green_sectors?.[i] ? 'green' : 'yellow';
    }
    const pb = userBests.value.sectors_ms[i];
    return pb === null || result.value.sectorsMs[i] <= pb ? 'green' : 'yellow';
};

const lapState = computed(() => {
    if (!result.value || !result.value.valid) {
        return 'none';
    }
    if (lapIsPurple.value) {
        return resultFirstOnThinBoard.value ? 'none' : 'purple';
    }
    if (resultMeta.value) {
        return resultMeta.value.personal_best ? 'green' : 'yellow';
    }
    const pb = userBests.value.lap_ms;
    return pb === null || result.value.lapMs <= pb ? 'green' : 'yellow';
});

const resultSectorStates = computed(() => [0, 1, 2].map(sectorState));

// ── Sharing the result (GameShareBar) ─────────────────────────────────────
// The bar in the body is the one way to share a result (W6-D19). Signed in, a
// valid lap's link is a duel with the player's own ghost, so the bar begins
// with „Предизвикай приятел“. A guest's valid lap has no ghost to race; it
// leads the footer with „Регистрирай се и запази времето“.
const resultShareLead = computed(() => result.value?.valid === true && authUser.value !== null);
const resultGuestLead = computed(() => result.value?.valid === true && authUser.value === null);
// A duel link only for a valid lap and where a ghost exists: an accepted lap
// or an older best. The invalid close-out shares the link alone: its text says
// „(неофициално)“ and must not send the friend against a different lap.
const shareRivalId = computed(() => (result.value?.valid === true && authUser.value
    && (resultMeta.value || userBests.value.lap_ms !== null)
    ? authUser.value.id
    : null));
const shareRaceRivalId = computed(() => (authUser.value && raceMeta.value ? authUser.value.id : null));
const raceShareLead = computed(() => Boolean(raceResult.value)
    && (raceResult.value.position <= 3 || raceMeta.value?.personal_best === true));
// A guest's kept race leads with „Регистрирай се и запази състезанието“, as
// the lap dialog does (ux-07): one red button, „Ново състезание“ steps back.
const raceGuestLead = computed(() => Boolean(raceResult.value) && !authUser.value && raceHasTrace.value);
// Under the place (ux-07): how far the car ahead was (a winner: the car
// behind) and the best lap, from the classification.
const podiumGapLine = computed(() => {
    const rows = raceResult.value?.classification ?? [];
    const player = rows.find((row) => row.isPlayer);
    if (!player) {
        return null;
    }
    const parts = [];
    const other = rows.find((row) => row.position === (player.position === 1 ? 2 : player.position - 1));
    if (player.finished && other?.finished && Number.isFinite(player.totalMs) && Number.isFinite(other.totalMs)) {
        const gap = bgSeconds(player.totalMs - other.totalMs, 1);
        parts.push(player.position === 1 ? `${gap} пред П2` : `+${gap} до П${other.position}`);
    }
    if (Number.isFinite(player.bestLapMs)) {
        parts.push(`най-добра обиколка ${formatMs(player.bestLapMs)}`);
    }
    return parts.length > 0 ? parts.join(' · ') : null;
});

const invalidReason = computed(() => invalidReasonCopy(result.value?.invalidation ?? null));
// The HUD's short line for an invalid solo lap, by the sim's reason (Game
// telemetry.invalidReason; an older Game sends none).
const HUD_INVALID_LABELS = Object.freeze({
    cut: 'Невалидна — срязан завой',
    limits: 'Невалидна — много срязвания',
    start: 'Невалидна от старта',
    runup: 'Невалидна — обърна преди старта',
});
const hudInvalidLabel = computed(() => HUD_INVALID_LABELS[telemetry.value.invalidReason] ?? 'Невалидна обиколка');
const unofficialLine = computed(() => (result.value ? unofficialTimeLine(result.value.lapMs / 1000, resultTarget.value) : ''));
// The valid result against its target, the ghost the analysis measures it
// against too: „Цел 1:29.583 −1,234“. A personal ghost that is the player's
// best on the server is „спрямо личния“ already (resultDeltaPb); after a
// faster lap on another device it is not, and the line names it.
const resultTargetLine = computed(() => {
    const reference = resultTarget.value;
    const personal = reference?.kind === 'personal';
    if (!result.value?.valid || !Number.isFinite(reference?.lapMs) || (personal && reference.lapMs === resultReference.value.pb)) {
        return null;
    }
    return {
        label: personal ? 'Личен дух' : targetLabel(reference),
        time: formatMs(reference.lapMs),
        delta: formatDelta(result.value.lapMs / 1000, reference.lapMs / 1000),
    };
});

// GameShareBar's `shared` names the way: a Story counts as a share and a Story.
const onShared = (method) => {
    recordVisitOnce('share');
    if (method === 'story') {
        recordVisitOnce('story');
    }
};

// W4.11, SHARE-CARD's contract: what the cards say beyond the lap. The board's
// size comes with the player's rank, in the saved lap's answer (W5, C4). The
// duel and the gap are an official lap's claims; the gap is the split chip's
// own (both cut to tenths).
const tenthsOfMs = (ms) => Math.floor(Math.round(ms) / 100);
const shareContext = computed(() => {
    const lap = result.value?.valid && authUser.value ? result.value.lapMs : null;
    const target = resultTarget.value;
    const chip = lap && lapTiers?.chipTarget(target, resultTierBeforeMs.value, officialTargetHere.value);
    return {
        weekSlug: props.weekTrack ?? null,
        boardSize: resultMeta.value?.total ?? null,
        duel: lap && target?.kind === 'rival' && target.name && lap < target.lapMs ? { name: target.name, marginMs: target.lapMs - lap } : null,
        targetGap: chip?.tier ? { tier: chip.tier, ms: (tenthsOfMs(lap) - tenthsOfMs(chip.lapMs)) * 100 } : null,
        hero: (size) => game.value?.captureParcFerme?.(size) ?? Promise.resolve(null),
    };
});

const CELL_CLASS = {
    purple: 'border-fuchsia-500/50 bg-fuchsia-500/10',
    green: 'border-emerald-500/50 bg-emerald-500/10',
    yellow: 'border-amber-500/40 bg-amber-500/10',
    none: 'border-zinc-700 bg-zinc-800/40',
};
const TEXT_CLASS = {
    purple: 'text-fuchsia-300',
    green: 'text-emerald-300',
    yellow: 'text-amber-300',
    none: 'text-zinc-100',
};
const LAP_TEXT_CLASS = {
    purple: 'text-fuchsia-400',
    green: 'text-emerald-400',
    yellow: 'text-amber-400',
    none: 'text-white',
};
const BAR_CLASS = {
    purple: 'bg-fuchsia-400',
    green: 'bg-emerald-400',
    yellow: 'bg-amber-400',
    none: 'bg-[#e10600]',
};
const SPLIT_BORDER_CLASS = {
    purple: 'border-fuchsia-400',
    green: 'border-emerald-400',
    yellow: 'border-amber-400',
    none: 'border-zinc-600',
};
const STATE_LABEL = {
    purple: 'рекорд на пистата',
    green: 'личен рекорд',
    yellow: 'по-бавно от личния рекорд',
    none: '',
};

const sectorCellClass = (i) => CELL_CLASS[sectorState(i)];
const sectorTextClass = (i) => TEXT_CLASS[sectorState(i)];
const lapTextClass = computed(() => LAP_TEXT_CLASS[lapState.value]);

const formatMs = (ms) => (ms === null || ms === undefined ? '—' : formatLapTime(ms / 1000));
const formatSectorMs = (ms) => (ms === null || ms === undefined ? '—' : (ms / 1000).toFixed(3));

const lastLapDelta = computed(() =>
    formatDelta(telemetry.value.lastLap, telemetry.value.bestLap)
);

// Делта на резултата спрямо личния рекорд и рекорда на пистата (отпреди обиколката).
const resultDeltaPb = computed(() =>
    result.value && resultReference.value.pb !== null
        ? formatDelta(result.value.lapMs / 1000, resultReference.value.pb / 1000)
        : null
);
const resultDeltaRecord = computed(() =>
    result.value && resultReference.value.record !== null
        ? formatDelta(result.value.lapMs / 1000, resultReference.value.record / 1000)
        : null
);

// Обявяване за екранни четци (sr-only live region).
const liveAnnouncement = computed(() => {
    if (result.value) {
        const label = STATE_LABEL[lapState.value];
        return `Обиколка ${formatMs(result.value.lapMs)}${label ? `, ${label}` : ''}${result.value.valid ? '' : ', невалидна'}`;
    }
    if (raceResult.value) {
        return `Финал на състезанието: позиция ${raceResult.value.position}`;
    }
    return '';
});

// ── Оборотомер + предавка ──────────────────────────────────────────────────
// Скалата на бара е работният връх на двигателя от 2026 г. (drivetrain.js
// SHIFT_RPM = 12 200) с малко въздух — лампите за смяна светват при
// реалната смяна (~11 900), не при регламентния таван от 15 000. Числото е
// дублирано нарочно: статичен import на модул, който и lazy Game chunk-ът
// ползва, сгъва страницата в споделен _Index чънк и тя изпада от Vite
// manifest-а (500 от @vite; виж manualChunks за device.js във
// vite.config.js). Ако някога drivetrain.js получи свой чънк — импортирай.
const REV_SCALE = 12500;
const revFraction = computed(() => Math.min(1, (telemetry.value.rpm ?? 0) / REV_SCALE));
const atRedline = computed(() => revFraction.value > 0.94);
const gearLabel = computed(() => (telemetry.value.gear === 0 ? 'R' : String(telemetry.value.gear ?? 1)));

// Сегменти на rev-бара с shift-lights: зелено → жълто → червено (последните мигат).
const revSegments = computed(() => {
    const total = 16;
    const filled = Math.round(revFraction.value * total);
    return Array.from({ length: total }, (_, i) => {
        let color = 'bg-emerald-500';
        if (i >= total - 3) {
            color = 'bg-red-500';
        } else if (i >= total - 7) {
            color = 'bg-amber-400';
        }
        return { on: i < filled, color };
    });
});

// ── Cockpit: the wheel is the instrument ─────────────────────────────────────
// In the onboard camera speed, gear and shift lights are on the wheel's
// display, so the DOM panel steps aside. settings.camera, not
// telemetry.cameraMode: telemetry freezes during the start procedure. The
// pre-start attract demo and the TV replay run their own cameras. Step 7
// W3a D7-7: not while chase stands in for onboard (cockpitHold).
const cockpitView = computed(
    () => cockpitAllowed.value && settings.value.camera === 'onboard' && !cockpitHold.value && !replaying.value && !preStart.value
);

// Phones have no shader vignette: speed darkens the visor's edge
// (~0.5 -> 0.75 alpha) instead of a second full-screen layer, as each such
// layer composites at the screen's full resolution, not the governor's.
// The pilot style's visor edge is fainter (two eyes see around each other's
// eyeport edge): the .visor-pilot class on desktop, and on phones the same
// ratio of the style values (ONBOARD_STYLES.*.visor) on the inline opacity.
const VISOR_PILOT_SCALE = ONBOARD_STYLES.pilot.visor / ONBOARD_STYLES.broadcast.visor;
const visorPilot = computed(() => effectiveStyle.value === 'pilot');
const visorStyle = computed(() => {
    if (!lowPower.value) {
        return null;
    }
    const scale = visorPilot.value ? VISOR_PILOT_SCALE : 1;
    return { opacity: Math.round((0.67 + 0.33 * speedRatio.value) * scale * 100) / 100 };
});

// The place this very lap has won: the server's rank is the player's, by his
// best lap, so a slower lap has none (no trophy, no № on the shared picture).
const resultRank = computed(() => (resultMeta.value?.personal_best ? resultMeta.value.rank : null));
// Първо място в класацията на пистата (от всички потребители) → трофей.
const isFirstPlace = computed(() => resultRank.value === 1);

// Заглавието на таймера: стартова процедура / обиколка x/y / квалификация.
const timerLabel = computed(() => {
    const t = telemetry.value;
    if (launchLights.value !== null) {
        return 'Стартова процедура';
    }
    // A race is on lap 1 from lights out: the grid sits behind the line, so
    // the counter reads 0 until the first crossing (W1.12).
    if (t.raceTotalLaps > 0) {
        return `Обиколка ${Math.min(Math.max(t.raceLap, 1), t.raceTotalLaps)}/${t.raceTotalLaps}`;
    }
    // The solo run-up from the spawn is a few hundred metres, not a lap.
    return t.started ? 'Квалификационна обиколка' : 'Към старта';
});

// ── Race lap 1 (W1.12) ───────────────────────────────────────────────────
// The sim keeps race lap 1 untimed (the formation phase the server's
// replays check), so the lap timer had nothing to show for a minute and a
// half. The gaps to the cars around fill it instead, from the tower Game
// already sends (intervals to the car ahead, tenths): „П2 +0,4 · П4 −0,8“.
// Never a wall-clock race time: it would drift with every pause and
// disagree with the podium's tick-based total.
const raceLapOne = computed(() => telemetry.value.raceTotalLaps > 0 && !telemetry.value.started && launchLights.value === null);
const raceGaps = computed(() => {
    const tower = telemetry.value.tower;
    const me = Array.isArray(tower) ? tower.findIndex((row) => row.isPlayer) : -1;
    if (me < 0) {
        return null;
    }
    // The race rival's ghost rides in the tower but not on the track: the
    // gap to a real car sums the intervals across it.
    const gapTo = (step) => {
        let seconds = 0;
        for (let i = me; i + step >= 0 && i + step < tower.length; i += step) {
            const row = tower[step < 0 ? i : i + step];
            if (row.lapped > 0 || typeof row.gapS !== 'number') {
                return null;
            }
            seconds += row.gapS;
            if (!tower[i + step].isRival) {
                return seconds;
            }
        }
        return null;
    };
    const position = telemetry.value.position;
    const ahead = gapTo(-1);
    const behind = gapTo(1);
    const parts = [];
    if (ahead !== null) {
        parts.push(`П${position - 1} ${signedGap(ahead)}`);
    }
    if (behind !== null) {
        parts.push(`П${position + 1} ${signedGap(behind, -1)}`);
    }
    return parts.length > 0 ? parts.join(' · ') : null;
});

// ── Failure handling ─────────────────────────────────────────────────────
// Every failure goes through handleFailure: recoveryPolicy decides what the
// page does on its own (rebuild, lighter look, blocked wait) and when it
// stops, the beacon reports it (guests too) and a signed-in run ends with an
// `error` event. What the player reads is always failureCopy.classify() copy,
// never a raw error message.

// Where the failure happened: a load stage while startGame runs, else the run's phase.
const runtimeStage = () => loadStage
    ?? (preStart.value ? 'prestart' : launchLights.value !== null ? 'launch' : result.value || raceResult.value ? 'finished' : 'driving');

const currentClientId = () => (sessionTracker.current && !sessionTracker.current.ended ? sessionTracker.current.metadata.client_id : null);

const pageVisible = () => new Promise((resolve) => {
    if (document.visibilityState === 'visible') {
        resolve();
        return;
    }
    const onChange = () => {
        if (document.visibilityState === 'visible') {
            document.removeEventListener('visibilitychange', onChange);
            resolve();
        }
    };
    document.addEventListener('visibilitychange', onChange);
});

const failureContextNow = (instance = game.value, rebuildMs) => failureContext({
    rebuildMs,
    device: sessionDeviceContext({ brave: browserHints.value.brave }),
    brave: browserHints.value.brave,
    probe: webglProbeResult,
    graphics: settings.value.quality,
    renderTier: instance?.renderTierName ?? (safeGraphics.value ? 'rescue' : undefined),
    lowPower: instance ? instance.lowPower === true : undefined,
    orientation: isPortraitViewport() ? 'portrait' : 'landscape',
    fullscreen: Boolean(document.fullscreenElement),
    visible: document.visibilityState === 'visible',
    canvas: canvas.value ? { width: canvas.value.width, height: canvas.value.height } : null,
});

const showFailure = (copy) => {
    recoveryNotice.value = null;
    stageRecovering.value = false;
    failure.value = copy;
    failureDetails.value = technicalDetails(copy, webglProbeResult, browserHints.value);
    // The next attempt probes again: a block may have lifted meanwhile.
    webglProbeResult = null;
};

// Only a shader the driver refuses is a lasting trait of the device; after a
// crash or a block the lighter look lasts for this page load only.
const useSafeGraphics = (reason) => {
    safeGraphics.value = true;
    if (reason === 'shader_failed') {
        rememberSafeGraphics();
    }
};

// The lite-mode offer (W5.5): Game asks after about 20 s under 30 fps with
// every lever pulled (onLiteOffer), once per device: the drive notes keep the
// answer under this key ('yes' | 'no'), and a blocked storage gets no offer. A
// yes is a new Game in the rescue look, never a live switch.
const LITE_OFFER_KEY = 'padok-game-lite-offer';
const startLiteMode = () => {
    // The first minute's numbers are this Game's, as in quit().
    sendFirstMinute();
    useSafeGraphics();
    rememberSafeGraphics();
    startAgain({ rebuild: true, resume: resumeOf({ stage: runtimeStage(), mode: rivals.value }) });
};

// three r180's words when the canvas gave it no context at all ("…context.")
// or none with the game's attributes ("…with your selected attributes.";
// three then holds a default one it will not use).
const NO_CONTEXT_MESSAGE = 'Error creating WebGL context.';
const CONTEXT_REFUSED_PATTERN = /^Error creating WebGL context/;

/**
 * What a throw from `new Game()` was. Only a context the browser refused is
 * a creation failure (classify() makes it context_creation_failed, or
 * webgl_blocked when Blink said so); anything else is a code error on this
 * device. It gets the generic copy, and a detail that keeps it out of the
 * GPU bucket of the failure data.
 *
 * @param {unknown} cause
 * @param {{status: () => string}} creation watchContextCreation() on the game canvas
 * @param {HTMLCanvasElement|null} element
 * @returns {Error}
 */
const creationFailure = (cause, creation, element) => {
    const message = String(cause?.message ?? '');
    const refused = creation.status() !== 'none' || CONTEXT_REFUSED_PATTERN.test(message);
    // A context this canvas already holds (the failed Game's, or three's
    // default one) goes now, not at GC: Chrome keeps only ~16 and drops the
    // oldest. With no context at all getContext() would try to make one.
    if (message !== NO_CONTEXT_MESSAGE) {
        try {
            element?.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext();
        } catch {
            // Already lost, or nothing to release.
        }
    }

    return refused ? cause : tagFailure('unknown', cause, `create_${cause?.name ?? 'error'}`);
};

// A pending automatic rebuild; resetRun() (quit, a new start) cancels it.
let rebuildToken = 0;

// The latest start again: its track with the duel and the board.
const startAgain = (options) => void startGame(failureTrack.track, failureTrack.rivalUserId, failureTrack.raceRivalUserId, { ...options, raceBoard: failureTrack.raceBoard });

/**
 * What a rebuild picks up (W5.4, recoveryPolicy.js rebuildResume): the mode, the camera and the transmission of the
 * run it replaces. startGame's `resume`: the page starts such a run itself, without the pre-start.
 *
 * @param {{stage: string, mode: string, left?: boolean, reason?: string, lostAt?: number, resumedAt?: number, held?: boolean}} run
 *        The run it replaces: handleFailure's report of a loss, or only its stage and mode. left: the player left the
 *        result; resumedAt: when nothing held the rebuild any more; held: it comes back on the pause sheet
 * @returns {object|null} `run` itself with rebuildResume()'s answer in it, and `fullscreen` when it had the whole screen
 *        (a desktop's layout over the window counts); null where the pre-start stays
 */
const resumeOf = (run) => {
    const armed = rebuildResume({ action: 'rebuild' }, { ...run, cameraMode: settings.value.camera, transmission: transmission.value });
    return armed && Object.assign(run, armed, { fullscreen: immersive.value || document.fullscreenElement });
};

const actOnFailure = (copy, decision, loss) => {
    const target = failureTrack;
    // The stage of this very track is still up: recover in place (fresh
    // canvas, no flash of the track list) instead of via the catalogue.
    const onStage = target !== null && selectedTrack.value?.slug === target.track.slug;

    // The policy asks for the lighter look (a rescue retry, a rebuild after a
    // repeat loss, Chrome's block): from the next start on. Only a refused
    // shader is remembered on the device (useSafeGraphics).
    if (decision.safe && !safeGraphics.value) {
        useSafeGraphics(decision.action === 'safe_retry' ? copy.reason : 'webgl_blocked');
    }

    if (decision.action === 'safe_retry' && target) {
        if (!onStage && loading.value) {
            quit();
        }
        startAgain({ notice: RECOVERY_COPY.safeRetry, rebuild: onStage });
        return;
    }

    if (decision.action === 'rebuild' && target && onStage && runtimeStage() === 'finished') {
        // The result, the podium or a TV replay was up: its dialogs are DOM
        // and stay readable over the dead canvas, and a rebuild now would
        // take the player's time and rank off the screen. The overlay covers
        // the dead picture; the rebuild runs once the player leaves the result.
        replaying.value = false;
        stageRecovering.value = true;
        deferredRebuild = loss;
        return;
    }

    if (decision.action === 'rebuild' && target) {
        const resume = resumeOf(loss);
        if (onStage) {
            // Dispose the dead game now (its loop and sound stop, a load in
            // flight is cancelled); the overlay covers the stage meanwhile.
            resetRun(resume !== null);
            stageRecovering.value = true;
        } else {
            if (loading.value) {
                quit();
            }
            recoveryNotice.value = RECOVERY_COPY.rebuilding;
        }
        const token = ++rebuildToken;
        void (async () => {
            if (decision.waitForVisible) {
                await pageVisible();
                // Time in the background is not the rebuild's.
                loss.resumedAt = performance.now();
            }
            await new Promise((resolve) => window.setTimeout(resolve, decision.delayMs));
            if (!pageAlive || token !== rebuildToken || failureTrack !== target || failure.value) {
                return;
            }
            const stillOnStage = selectedTrack.value?.slug === target.track.slug;
            if (onStage && !stillOnStage) {
                return;
            }
            webglProbeResult = null;
            startAgain({ notice: RECOVERY_COPY.rebuilt, rebuild: stillOnStage, resume });
        })();
        return;
    }

    if (selectedTrack.value || loading.value) {
        quit();
    }
    showFailure(decision.waitUntil !== null
        ? classify(copy.stage, tagFailure('webgl_blocked', undefined, copy.detail), webglProbeResult, browserHints.value, {
            blockedSince: decision.waitUntil - BLOCK_WAIT_MS, repeatedBlock: decision.repeatedBlock, safeGraphics: safeGraphics.value,
        })
        : copy);
};

/**
 * One failure report of the current attempt.
 *
 * @param {object} fields What failed (stage, reason, recovery, detail, context…); they win over the shared fields
 * @returns {object} The report: a rebuild sends it again with its time (startGame)
 */
const reportFailure = (fields) => {
    const report = {
        device: isMobileDevice() ? 'mobile' : 'desktop',
        track: failureTrack?.track?.slug ?? null,
        mode: rivals.value === 'race' ? 'race' : 'solo',
        attempt: attemptCount,
        elapsedMs: performance.now() - attemptStartedAt,
        context: failureContextNow(),
        ...fields,
    };
    void failureBeacon.report(report);
    return report;
};

/**
 * @param {object} copy classify() output
 * @param {{instance?: object|null, clientId?: string|null, endRun?: boolean, context?: object|null}} [options]
 *        context: taken before a teardown removed the canvas (load-stage failures)
 */
const handleFailure = (copy, { instance = null, clientId = null, endRun = false, context: capturedContext = null } = {}) => {
    const at = Date.now();
    // A second loss inside Chrome's block window: ask the browser whether it
    // really blocked the site (synchronous; on a blocked site it creates no
    // context) instead of assuming it. The probe may run ahead of the block;
    // then the rebuild's own probe meets it and shows the countdown.
    const blocked = copy.reason === 'context_lost' && browserHints.value.chromium && isRepeatLoss(recoveryState, at)
        ? probeWebGL().blocked
        : null;
    const outcome = decideRecovery(recoveryState, {
        reason: copy.reason,
        at,
        visible: document.visibilityState === 'visible',
        safeGraphics: safeGraphics.value,
        chromium: browserHints.value.chromium,
        blocked,
    });
    recoveryState = outcome.state;
    const context = capturedContext ?? failureContextNow(instance);
    if (endRun) {
        sendFirstMinute();
        sessionTracker.end('error', sessionErrorData(copy, outcome.decision.recovery, context));
    }
    const loss = reportFailure({
        stage: copy.stage,
        reason: copy.reason,
        recovery: outcome.decision.recovery,
        detail: copy.detail,
        sessionClientId: clientId,
        context,
        // For a rebuild (resumeOf), not sent: when the run was lost, and whether it was paused or its page hidden.
        lostAt: performance.now(),
        held: instance?.paused || document.hidden,
    });
    actOnFailure(copy, outcome.decision, loss);
};

/**
 * The „Падок P26" did not load, validate or build, and the procedural
 * stand-in drives instead (Game.carModelFallback: 'load', 'contract',
 * 'build'). Nothing breaks for the player, which is exactly why it needs a
 * report: a deploy that lost padok-car.glb would otherwise leave every
 * player in the blocky car without a trace. Once per page load (the beacon
 * keys on stage + reason + recovery); no panel, no recovery.
 *
 * @param {object} instance The Game whose ready just resolved
 */
const reportCarModelFallback = (instance) => {
    const failure = instance?.carModelFallback;
    if (failure !== 'load' && failure !== 'contract' && failure !== 'build') {
        return;
    }
    reportFailure({
        stage: 'load',
        reason: 'car_model_fallback',
        recovery: 'none',
        detail: `glb_${failure}`,
    });
};

const onFailureAction = (id) => {
    // Offered only for chunk_load_failed, never for webgl_blocked: a page
    // reload does not lift Chrome's block, only the browser's own ↻ does.
    if (id === 'reload') {
        window.location.reload();
        return;
    }
    const target = failureTrack;
    const reason = failure.value?.reason;
    failure.value = null;
    failureDetails.value = [];
    if (id === 'close' || !target) {
        // The panel's own focus return has nothing to go back to (the stage
        // it replaced is gone): a keyboard player resumes at the track card.
        void focusReturnTrack();
        return;
    }
    if (id === 'safe_retry') {
        useSafeGraphics(reason);
    }
    startAgain();
};

const focusReturnTrack = async () => {
    // After the panel unmounts (its onBeforeUnmount runs in this flush).
    await nextTick();
    if (failure.value || selectedTrack.value || !returnTrackSlug) {
        return;
    }
    const card = [...document.querySelectorAll('[data-track-slug]')]
        .find((element) => element.dataset.trackSlug === returnTrackSlug);
    if (tryFocus(card)) {
        card.scrollIntoView({ block: 'nearest' });
    }
};

// One interval for both watchdogs: loading that stopped making progress, and
// a running game whose frames stopped (instance.lastFrame).
const onWatchdogWake = () => {
    if (document.visibilityState === 'visible') {
        visibleSince = performance.now();
    }
};

const watchdogTick = () => {
    const now = performance.now();
    const previousCheckAt = watchdogCheckAt;
    watchdogCheckAt = now;
    // A late tick: the main thread was blocked (a synchronous shader compile,
    // a frozen tab). Nothing measured across the gap counts; restart the clocks.
    if (isLateCheck(now, previousCheckAt)) {
        visibleSince = now;
    }
    const visible = document.visibilityState === 'visible';
    // The chunk import says nothing until it settles: a slow link gets longer.
    const loadLimitMs = loadWatch?.importPending ? IMPORT_IDLE_TIMEOUT_MS : LOAD_IDLE_TIMEOUT_MS;
    if (loadWatch && isLoadStalled({ now, lastProgressAt: loadWatch.lastProgressAt, visibleSince, previousCheckAt, visible, thresholdMs: loadLimitMs })) {
        const { reject } = loadWatch;
        const { reason, detail } = stalledLoad(loadStage, loadBar.value.phase);
        loadWatch = null;
        reject(tagFailure(reason, undefined, detail));
        return;
    }
    const instance = game.value;
    if (!instance || failure.value || loadWatch || !isFrameStalled({
        now,
        lastFrameAt: instance.lastFrame,
        visibleSince,
        previousCheckAt,
        running: instance.running === true,
        paused: instance.paused === true,
        visible: visible && document.hasFocus(),
        // A phone GPU can hold frames back for seconds on a shader compile and recover.
        thresholdMs: instance.lowPower === true ? LOW_POWER_FRAME_STALL_MS : FRAME_STALL_MS,
    })) {
        return;
    }
    const copy = classify(runtimeStage(), tagFailure('frame_stall'), webglProbeResult, browserHints.value, { safeGraphics: safeGraphics.value });
    handleFailure(copy, { instance, clientId: currentClientId(), endRun: true });
};

/**
 * Three.js се зарежда динамично: ~600 KB, които нямат работа в основния
 * бъндъл на сайта, щом играта е една страница от двайсет.
 *
 * @param {object} track
 * @param {number|null} [rivalUserId]      Duel ghost from the leaderboard
 * @param {number|null} [raceRivalUserId]  Race ghost from the race leaderboard
 * @param {{notice?: string|null, rebuild?: boolean, raceBoard?: {level?: string, laps?: number}|null, resume?: object|null}} [options]
 *        notice: the recovery line shown while this start loads (set after the
 *        reset below, so it survives it); rebuild: replace the game on the stage
 *        that is already up (a lost context), on a fresh canvas; raceBoard: the
 *        race rival's board (W3.4: its race is raced at its level and length;
 *        none named = the default board, as the server serves it); resume: a
 *        rebuild's run to pick up (resumeOf, W5.4): no pre-start, the page
 *        starts it once the game is ready
 */
const startGame = async (track, rivalUserId = null, raceRivalUserId = null, { notice = null, rebuild = false, raceBoard = null, resume = null } = {}) => {
    // Клавиатура/бърз двоен тап: едно зареждане наведнъж. A rebuild needs the
    // stage it replaces the game on, and cancels any load in flight there.
    if (rebuild ? !selectedTrack.value : loading.value || selectedTrack.value) {
        return;
    }
    markLoad('click');
    if (rebuild) {
        resetRun(resume !== null);
        stageRecovering.value = true;
        canvasKey.value += 1;
    }
    // From here the game asks for its own files: the lobby's warm-up starts
    // no more requests (each would queue a low-priority duplicate behind them).
    lobbyPrefetcher?.stop();
    naturePrefetcher?.stop(track.slug);
    loading.value = true;
    loadBar.value = LOAD_BAR_START;
    loadingSlug.value = track.slug;
    const loadRun = ++gameLoadRun;
    returnTrackSlug = track.slug;
    failure.value = null;
    failureDetails.value = [];
    recoveryNotice.value = notice;
    failureTrack = { track, rivalUserId, raceRivalUserId, raceBoard };
    raceRivalBoard.value = raceRivalUserId === null ? null : readBoardKey(boardKeyOf(raceBoard));
    // The pre-start's full settings come with the Game chunk: the dialog
    // opens with them. A failure only leaves the remembered settings.
    loadPrestartSettings().catch(() => {});
    // Чичо Падок's targets, for the split chip (the result imports them itself).
    loadLapTiers().catch(() => {});
    attemptCount += 1;
    attemptStartedAt = performance.now();
    rivalInfo.value = null;
    raceRivalInfo.value = null;
    raceMessages.value = [];
    let failedCopy = null;
    let failedContext = null;
    // Rejected only by watchdogTick (an idle timeout that counts visible time
    // only); always raced against the real work, never awaited alone.
    const loadTimeout = new Promise((resolve, reject) => {
        loadWatch = { run: loadRun, lastProgressAt: performance.now(), importPending: false, reject };
    });
    loadTimeout.catch(() => {});
    // Each download that lands is progress: the idle clock restarts.
    const settled = (value) => {
        markLoadProgress(loadRun);
        return value;
    };

    try {
        // Before the ~600 KB chunk: a browser without WebGL2, or one that
        // blocked 3D for the site, gets its message without the download.
        setLoadStage(loadRun, 'probe');
        if (webglProbeResult === null) {
            webglProbeResult = probeWebGL();
        }
        if (!webglProbeResult.webgl2) {
            throw tagFailure(webglProbeResult.blocked ? 'webgl_blocked' : 'webgl2_unavailable', undefined, `probe:${webglProbeResult.status}`);
        }
        setLoadStage(loadRun, 'load');
        if (loadWatch?.run === loadRun) {
            loadWatch.importPending = true;
        }
        // W5.7: the page's first load fetches the car (after it the model stays in memory) as soon as the Game chunk is in.
        // Beside it the two shared the line, so the game, which needs the car last, started later.
        // carModel parses the bytes, and asks for the file itself when they are null or no model.
        const carUrl = GameClass === null && props.lobbyAssets?.car;
        let carBuffer = null;
        // Production sends no cache rule for the track's file, and a browser may keep an old one for two weeks: a start
        // asks the server (a 304 when nothing changed). A rebuild keeps the copy this page has checked, and a start
        // that finds no network takes the browser's, whatever its age.
        const fetchTrack = (cache) => fetch(`/game-tracks/${track.slug}.json`, { cache });
        const [{ Game }, response] = await Promise.race([
            Promise.all([
                // A deploy replaces the hashed chunks an open page still points at.
                importGameModule().then(async (module) => {
                    if (carUrl && loadRun === gameLoadRun) {
                        carBuffer = fetch(carUrl).then((file) => file.arrayBuffer()).catch(() => null);
                    }
                    // W5.2: the desktop's composer and shadows; settles by itself and never rejects (a phone has none).
                    await module.roomReady;
                    if (loadWatch?.run === loadRun) {
                        loadWatch.importPending = false;
                    }
                    return settled(module);
                }, (cause) => {
                    throw isChunkLoadError(cause) ? tagFailure('chunk_load_failed', cause, 'import') : tagFailure('unknown', cause, 'import_eval');
                }),
                fetchTrack(rebuild ? 'force-cache' : 'no-cache').catch(() => fetchTrack('force-cache')).then(settled, (cause) => {
                    throw tagFailure('track_fetch_failed', cause, 'network');
                }),
            ]),
            loadTimeout,
        ]);
        if (loadRun !== gameLoadRun) {
            return;
        }
        markLoadProgress(loadRun);
        GameClass = Game;

        if (!response.ok) {
            throw tagFailure('track_fetch_failed', undefined, `http_${response.status}`);
        }

        const data = await Promise.race([
            response.json().catch((cause) => {
                throw tagFailure('track_fetch_failed', cause, 'json');
            }),
            loadTimeout,
        ]);
        if (loadRun !== gameLoadRun) {
            return;
        }
        markLoadProgress(loadRun);

        if (gameScrollState === null) {
            gameScrollState = {
                html: document.documentElement.style.overflow,
                body: document.body.style.overflow,
                x: window.scrollX,
                y: window.scrollY,
            };
        }
        document.documentElement.style.overflow = 'hidden';
        document.body.style.overflow = 'hidden';
        selectedTrack.value = track;
        clearResult();
        resetSession();
        // Until the first „Карай“ on this device: one question, the rest folded.
        compactPreStart.value = isFirstRun({ storage: localStore(), hasCountedLap: knownPlayer() });
        // W3.7: a phone's second start asks once about „Ръчна газ“.
        offerThrottleQuestion('start', { firstRun: compactPreStart.value });
        preStart.value = resume === null; // pre-start екран (избор трансмисия + управление) преди старта
        // The pre-start dialog covers the stage from here, so a rebuild's overlay goes; a resumed run keeps it.
        stageRecovering.value = !preStart.value;

        // Лилавите рекорди се теглят фоново — трябват и за живите сплитове.
        void fetchLeaderboard(track.slug, loadRun);

        // Смяната на екрана рендерира canvas-а едва след цикъла на Vue —
        // без това `canvas.value` е още null.
        await nextTick();
        syncGameViewport();

        if (!canvas.value) {
            throw tagFailure('unknown', undefined, 'no_canvas');
        }

        // three r180 only logs why a context could not be created and throws
        // "Error creating WebGL context."; Blink says why in this event.
        setLoadStage(loadRun, 'create');
        const creation = watchContextCreation(canvas.value);
        try {
            game.value = new Game(canvas.value, data, onTelemetry, onFinish, {
                allowCockpit: cockpitAllowed.value,
                // Step 7 W3a D7-7 (LD-8): an onboard start loads the cockpit with
                // the game, a chase start only after „Карай“ (cockpitFallback.js).
                cockpitLoad: cockpitLoadFor(settings.value.camera),
                // W1.9: Auto's per-device memory is keyed by the probe's GPU family.
                gpuFamily: sessionHardwareContext().gpu_family ?? null,
                tagLayer: rivalTagLayer.value,
                visualsV2: visualsV2.value,
                carBuffer,
                liteOffer: !safeGraphics.value && localStore()?.getItem(LITE_OFFER_KEY) === null,
                onProgress: (event) => {
                    if (loadRun === gameLoadRun) {
                        loadBar.value = advanceLoadBar(loadBar.value, event);
                        markLoadProgress(loadRun);
                    }
                },
                // Пресетът/условията в конструктора спестяват пресъздаване на
                // composer-а след старта; applyQuality по-долу е no-op, ако са приложени.
                // „Авто“ names its pixel ratio here too: raised by applyQuality alone, it gave the canvas a second size after
                // the last phase, and a new size waits for the GPU process (Game.js, W5.3).
                quality: safeGraphics.value ? SAFE_GRAPHICS : qualityPatchFor(settings.value.quality) ?? { dpr: autoDpr() },
                // A „Мокро“ picked with the new graphics on waits in the settings while they are off.
                weather: visualsV2.value ? settings.value.weather : 'dry',
                // W5.4: a run the page starts itself after `ready` (no demo before it).
                resume: resume?.resume,
                autoArm: resume !== null,
            });
        } catch (cause) {
            webglProbeResult = withCreationResult(webglProbeResult, creation);
            throw creationFailure(cause, creation, canvas.value);
        } finally {
            creation.stop();
            // The game's callbacks below share this scope and live as long as it does: with them the car's 600 KB would stay.
            carBuffer = null;
        }

        const instance = game.value;
        instance.onAttemptStart = beginTrackingAttempt;
        instance.onLapCompleted = (lap) => {
            // A solo lap ends the run; a race lap does not.
            if (rivals.value !== 'race') sendFirstMinute();
            sessionTracker.lapCompleted(lap);
            recordVisitOnce('lap');
        };
        instance.onPauseChange = (paused) => sessionTracker.pause(paused);
        instance.onQualityStage = () => {
            if (firstMinute) firstMinute.steps += 1;
        };
        instance.onLiteOffer = () => driveNotes.value?.offerLiteMode();
        detectGameApi(instance);
        // The lap's target (the gold ghost, a personal best, a rival); a
        // Game without targets has neither the callback nor the getter.
        previousTarget = null;
        instance.onTargetChange = onTargetChange;
        target.value = typeof instance.getTarget === 'function' ? instance.getTarget() ?? null : null;
        rememberOfficialTarget(target.value);
        lowPower.value = instance.lowPower === true;
        // Гръмнал кадър (Game.#fail): three не се възстановява след throw в
        // render(), а грешката се повтаря на всеки кадър. A lost context, a
        // shader the driver refuses or a render that keeps throwing: the
        // recovery policy rebuilds, retries in the lighter look or explains.
        instance.onFatalError = (cause) => {
            if (game.value !== instance) {
                return;
            }
            const reason = instance.contextLost === true ? 'context_lost' : instance.shaderFailed === true ? 'shader_failed' : 'render_failed';
            console.error('Играта спря заради повторяема грешка в кадъра.', cause);
            // Game builds itself in phases after its constructor returned (W5.3): a
            // code error in one is what a throw of `new Game()` is, not a frame's.
            const failed = reason === 'render_failed' && instance.constructed === false
                ? creationFailure(cause, creation, null)
                : tagFailure(reason, cause);
            const copy = classify(runtimeStage(), failed, webglProbeResult, browserHints.value, { safeGraphics: safeGraphics.value });
            handleFailure(copy, { instance, clientId: currentClientId(), endRun: true });
        };
        // Небето се рендерира в конструктора: счупен драйвер може да е гръмнал
        // ПРЕДИ този ред и #fail да е останал без слушател. Догонваме го, иначе
        // играчът чака зареждане, което няма да свърши.
        if (instance.failed) {
            instance.onFatalError(instance.failure);

            return;
        }
        setLoadStage(loadRun, 'warmup');
        markLoad('warmup');
        trackOutline.value = instance.minimap?.path ?? null;
        applyQuality(instance);
        applyWeather(instance);
        applyRadioVoice(instance);
        applyCockpitCamera(instance);
        // The leaderboard may have loaded before this Game existed.
        pushTimingReferences(instance);
        // Мобилният контейнер е fixed inset-0 — платното трябва да се
        // премери спрямо него, не спрямо първоначалния layout.
        nextTick(() => {
            if (game.value === instance) {
                instance.resize();
            }
        });

        // Реплеят може да свърши и отвътре (R рестарт) — сваляме си флага.
        instance.onReplayEnd = () => {
            replaying.value = false;
        };

        // Светлините на стартовата процедура (само в състезание).
        instance.onLaunch = (lights) => {
            launchLights.value = lights;
        };

        // Карираният флаг на състезанието → подиумът.
        instance.onRaceFinish = (raceOutcome) => {
            if (!raceOutcome) {
                clearRaceResult();
                return;
            }

            clearRaceResult();
            clearCoachHint();
            // Трейсът (стотици KB) не влиза в реактивното състояние.
            const { trace, ...shown } = raceOutcome;
            raceResult.value = shown;
            raceHasTrace.value = trace !== null;
            sessionTracker.end('race_completed', { race_position: raceOutcome.position, progress: 1 });

            if (trace !== null && authUser.value) {
                submitRace(raceOutcome, trace);
            } else if (trace !== null) {
                // Гост: състезанието се заделя за след вход, както обиколката.
                guestSaveKept.value = stashPendingRun({
                    kind: 'race',
                    track: selectedTrack.value.slug,
                    sim_version: raceOutcome.simVersion,
                    payload: {
                        track: selectedTrack.value.slug,
                        race_ms: raceOutcome.raceMs,
                        penalties: raceOutcome.penalties,
                        position: raceOutcome.position,
                        trace,
                        sim_version: raceOutcome.simVersion,
                        race_version: raceOutcome.raceVersion,
                        level: raceOutcome.level,
                        laps: raceOutcome.laps,
                    },
                });
            }
        };

        // Полето доизкара след флага → окончателното класиране на подиума.
        instance.onRaceClassification = (final) => {
            if (!raceResult.value) {
                return;
            }
            raceResult.value = { ...raceResult.value, ...final, final: true };
        };

        instance.onRaceMessage = pushRaceMessage;

        // Вътрешен reset (R / „Рестарт" по време на реплей) сваля и соло
        // резултатния екран — иначе новата обиколка кара зад стария overlay.
        instance.onResultClear = clearResult;

        // Дуел от класацията: духът на съперника се тегли паралелно със
        // зареждането на средата. Дуелът е соло дисциплина (духът се крие в
        // състезание) — селекторът застава на „Сам на пистата", а опцията
        // „Състезание" е деактивирана, докато дуелът е активен.
        if (rivalUserId !== null) {
            rivals.value = 'solo';
            window.axios
                .get(`/game/ghost/${track.slug}/${rivalUserId}`)
                .then(({ data: ghost }) => {
                    if (game.value === instance && instance.setRivalGhost(ghost)) {
                        rivalInfo.value = { name: ghost.name, lapMs: ghost.lap_ms };
                    }
                })
                .catch(() => {
                    // Няма дух (изтрит/невалиден) — караш си нормална обиколка.
                });
        }

        // Задочна битка в състезание: най-доброто състезание на играч от
        // класацията кара като полупрозрачна кола (без контакт).
        if (raceRivalUserId !== null) {
            rivals.value = 'race';
            window.axios
                .get(`/game/race-ghost/${track.slug}/${raceRivalUserId}`, { params: raceBoardParams(raceChoice.value) })
                .then(({ data: ghost }) => {
                    if (game.value === instance && instance.setRaceRival?.(ghost)) {
                        raceRivalInfo.value = { name: ghost.name, totalMs: ghost.total_ms };
                    }
                })
                .catch(() => {
                    // Няма дух — караш си нормално състезание.
                });
        }

        // Изчакай средата (HDRI + болид + текстури) да се зареди. НЕ стартираме
        // тук — стартът чака бутона „Карай" от pre-start екрана (beginLap), след
        // като играчът избере трансмисия. Ако играчът напусне през това време
        // (game.value става null/друга инстанция), не пипаме мъртвата инстанция.
        // Loader-ите никога не reject-ват — reject тук значи гръмнал шейдър в
        // warm-up-а (renderer.compile), който би гръмнал и на всеки кадър.
        // Не го преглъщаме: catch-ът по-долу показва съобщение и сваля играта.
        // The idle watchdog rejects loadTimeout when nothing moves for 45 s of
        // visible time (a warm-up that hangs is a warmup_failed as well).
        try {
            await Promise.race([instance.ready, loadTimeout]);
        } catch (cause) {
            throw cause?.reason ? cause : tagFailure('warmup_failed', cause);
        }
        if (game.value !== instance) {
            return;
        }
        // A preset changed and changed back during the load: Game keeps a call made
        // before its last phase, so the second one found nothing to send.
        applyQuality(instance);
        setLoadStage(loadRun, null);
        markLoad('ready');
        loadNumbersDue = true;
        reportCarModelFallback(instance);
        // W5.2: without its room chunk ('load', 'timeout', 'pending') a desktop runs in the lighter tier L. The
        // player sees a working game, so only this says it.
        if (instance.roomFallback) {
            reportFailure({
                stage: 'load',
                reason: 'chunk_load_failed',
                recovery: 'none',
                detail: instance.roomFallback === 'load' ? 'room' : `room_${instance.roomFallback}`,
            });
        }
        window.addEventListener('resize', handleResize);
        applyAudio(instance);

        // Духът кара демо зад pre-start екрана, докато избираш настройки.
        // Not on a phone (W1.14): the dialog covers it there, and the demo's
        // first frames (the TV posts' placement, a full render) fall exactly
        // on the moment „Карай“ becomes tappable.
        if (resume) {
            // W5.4: the run the rebuild replaces starts here, through the one start path.
            beginLap();
            stageRecovering.value = false;
            showStageNote(RECOVERY_COPY.rebuilt);
            // The loss's report again, with the time it took to start driving (not after the lite offer, no loss).
            if (resume.lostAt) {
                reportFailure({ ...resume, context: failureContextNow(instance, rebuildDuration({ ...resume, armedAt: performance.now() })) });
            }
            // The player may still be finding the tab, the window or the phone, or his full screen went meanwhile (Esc,
            // another app) and only a tap brings it back: the run waits on the pause sheet, which says that it starts over.
            if (resume.held || document.hidden || !document.hasFocus() || (resume.fullscreen && !immersive.value && !document.fullscreenElement)) {
                holdPause('rebuilt');
            }
        } else if (!instance.lowPower) {
            instance.startAttract();
        }
        drawMinimapPath();
    } catch (e) {
        if (loadRun !== gameLoadRun) {
            return;
        }
        console.error('Играта не се зареди.', e);
        failedCopy = classify(loadStage ?? 'load', e, webglProbeResult, browserHints.value, { safeGraphics: safeGraphics.value });
        // Before the teardown: it takes the instance and the canvas the
        // report's render tier, low-power flag and canvas size come from.
        failedContext = failureContextNow(game.value);
        loadStage = null;
        teardown();
        preStart.value = false;
        selectedTrack.value = null;
        stageRecovering.value = false;
        // Нека dialog watcher-ът първо възстанови inert/aria-hidden. След това
        // връщаме page scroll-а, който е бил заключен преди pre-start екрана.
        await nextTick();
        setLayoutInert(false);
        releaseGameScroll();
    } finally {
        if (loadWatch?.run === loadRun) {
            loadWatch = null;
        }
        if (loadRun === gameLoadRun) {
            loading.value = false;
            loadingSlug.value = null;
        }
    }
    // After the finally: `loading` is false, so an automatic retry can start.
    if (failedCopy !== null) {
        handleFailure(failedCopy, { context: failedContext });
    }
};

// Fullscreen помага на Android да приеме orientation lock. Първият lock се
// заявява директно от тапа; ако браузърът първо иска fullscreen, повтаряме след
// него. iOS Safari обичайно отказва lock — portrait екранът долу остава fallback.
const requestMobileLandscape = () => {
    const presentationRun = ++mobilePresentationRun;
    // Not „the same Game“: a rebuild that keeps the presentation (teardown) swaps it under a request still on its way.
    const stillActive = () => mobileDriving.value && presentationRun === mobilePresentationRun;
    // Fullscreen върху КОРЕНА, не върху контейнера на играта. Резултатът и
    // подиумът са <Teleport to="body"> (модален pattern с inert фон); елемент
    // във fullscreen седи в top layer с непрозрачен ::backdrop и нищо извън
    // него не се рисува — на Android диалогът след финала оставаше невидим,
    // а страницата inert, т.е. играчът зависваше до системния „Назад".
    // Коренът съдържа всичко, а контейнерът е fixed inset-0 и без това
    // покрива екрана.
    const container = document.documentElement;
    let fullscreenRequest = null;

    try {
        // Not on an iPad (the only phone or tablet that says „Mac“ and has the request): Safari lays its own close
        // button over the clock and the steering, a swipe down ends the full screen, and quick thumbs pass for typing.
        if (!document.fullscreenElement && typeof container?.requestFullscreen === 'function' && !/Mac/.test(navigator.userAgent)) {
            fullscreenRequest = container.requestFullscreen().catch(() => null);
            fullscreenRequest.then(() => {
                if (!stillActive()) {
                    document.exitFullscreen?.().catch(() => {});
                }
            });
        }
    } catch {
        // Fullscreen не се поддържа или е забранен — orientation overlay поема.
    }

    const lock = () => {
        try {
            return screen.orientation?.lock?.('landscape');
        } catch {
            return null;
        }
    };
    const lockRequest = lock();
    if (lockRequest && typeof lockRequest.then === 'function') {
        lockRequest.then(() => {
            if (!stillActive()) {
                screen.orientation?.unlock?.();
            }
        }).catch(() => {
            fullscreenRequest?.then(() => {
                if (stillActive()) {
                    lock()?.catch?.(() => {});
                }
            });
        });
    }
};

const leaveMobilePresentation = () => {
    mobilePresentationRun += 1;
    mobileDriving.value = false;
    releaseAllTouchControls();
    try {
        document.exitFullscreen?.().catch(() => {});
        screen.orientation?.unlock?.();
    } catch {
        // Не сме във fullscreen / без Screen Orientation API.
    }
};

// Пуска обиколката от pre-start екрана: прилага избраната трансмисия и стартира.
const beginLap = () => {
    const instance = game.value;
    if (!instance) {
        return;
    }
    // Desktop: first thing in the click, before setOpponents builds the rival
    // rigs — the fullscreen request needs this click's activation, and the
    // browser starts its transition sooner without that work ahead of it.
    // Without the pre-start the page itself starts a rebuilt run (W5.4): no
    // tap to ask with, and resetRun kept the presentation the run had.
    if (preStart.value) {
        windowedByChoice = false;
        if (!isMobile.value && settings.value.fullscreen) {
            enterImmersive();
        }
    }
    instance.setTransmission(transmission.value);
    // Съперниците не пипат физиката/хронометъра на играча — чист time trial
    // с трафик. Виж Game.setOpponents за „защо без колизии".
    // A race drives the chosen level and length (raceLevels.js): Game puts
    // both into createRace and the trace header; the server checks them.
    instance.setOpponents(rivals.value === 'race' ? RIVAL_COUNT : 0, { raceLevel: raceChoice.value.level, raceLaps: raceChoice.value.laps });
    // The next pre-start on this device is the full one.
    markFirstRunDone(localStore());
    compactPreStart.value = false;
    firstRun.value = false;
    instance.setBrakeCue?.(settings.value.brakeCue);
    // A phone steers and brakes; the throttle is automatic unless the player
    // chose „Ръчна газ“ (autoThrottleFor). Game.#readInput lifts it whenever
    // the brake is on. The pre-start's question is over (asked if its card rendered).
    throttleQuestion.value = null;
    autoThrottleActive.value = isMobile.value && autoThrottleOn.value;
    instance.autoThrottle = isMobile.value && autoThrottleOn.value;
    instance.setSteerAssist?.(steerAssistActive.value);

    // Телефон: газ/спирачка + завиване с бутони или накланяне. Разрешението
    // за жироскоп и landscape заявката се искат ТУК, защото „Карай" е жест.
    if (isMobile.value) {
        mobileDriving.value = true;
        mobilePortrait.value = isPortraitViewport();
        if (preStart.value) {
            if (controlMode.value === 'tilt') {
                enableTilt();
            }
            requestMobileLandscape();
        }
    }

    // The result, the podium and the pause sheet start loading now, long
    // before a lap can end (their own chunks, critic C3).
    lazyPartsWanted.value = true;
    void loadShareLinks().catch(() => {});

    recoveryNotice.value = null;
    preStart.value = false;
    // The pre-start's sound choice before start() (W1.15): sound.start()
    // asks iOS for a 'playback' session, which ignores the silent switch,
    // unless the sound is muted by then. Straight to the sound: Game's own
    // setMuted ignores calls while the attract demo runs.
    instance.sound?.setMuted?.(settings.value.muted === true);
    instance.start();
    syncMobileOrientation();
    // Камера/звук са no-op по време на attract реплея — прилагат се чак
    // след start(), който го спира.
    applyCamera(instance);
    applyCockpitCamera(instance);
    applyAudio(instance);
    nextTick(() => {
        if (game.value === instance) {
            instance.resize();
        }
    });
};

/**
 * Everything quit() clears except the stage itself. A rebuild after a lost
 * context keeps the track selected (no flash of the track list) and the page
 * scroll locked, and only swaps the game and its canvas.
 *
 * @param {boolean} [keepPresentation] For a run the page starts itself: see teardown()
 */
const resetRun = (keepPresentation) => {
    // Освобождава каталога веднага и обезсилва стария async finally. Така
    // играчът може да избере друга писта, докато предишните ресурси приключват.
    gameLoadRun += 1;
    loadStage = null;
    loadWatch = null;
    rebuildToken += 1;
    deferredRebuild = null;
    stageRecovering.value = false;
    loading.value = false;
    loadingSlug.value = null;
    // Before the teardown: the capture box and quality belong to this game.
    capture.value = null;
    teardown(keepPresentation);
    preStart.value = false;
    replaying.value = false;
    launchLights.value = null;
    autoThrottleActive.value = false;
    throttleQuestion.value = null;
    target.value = null;
    previousTarget = null;
    resultTarget.value = null;
    clearSplitChip();
    clearCoachHint();
    clearRaceResult();
    rivalInfo.value = null;
    raceRivalInfo.value = null;
    raceMessages.value = [];
    lowPower.value = false;
    gameApi.value = emptyGameApi();
    trackOutline.value = null;
    telemetry.value = emptyTelemetry();
    clearResult();
    resetSession();
};

const quit = () => {
    sendFirstMinute();
    sessionTracker.end('quit');
    if (hasPlayed.value && feedbackAutoOpen.value && !feedbackSaved.value) feedbackVisible.value = true;
    resetRun();
    recoveryNotice.value = null;
    selectedTrack.value = null;
    // Панелът с класацията може да е остарял след изкараните обиколки.
    expandedBoard.value = null;
    boardRows.value = [];
    leaderboard.value = [];
    nextTick(releaseGameScroll);
};

const releaseGameScroll = () => {
    if (gameScrollState === null) {
        return;
    }
    document.documentElement.style.overflow = gameScrollState.html;
    document.body.style.overflow = gameScrollState.body;
    window.scrollTo(gameScrollState.x, gameScrollState.y);
    gameScrollState = null;
};

const restart = () => {
    const instance = game.value;
    // Not while a game loads: Game takes no reset before `ready`, and a rebuild starts the run itself (its overlay
    // stops a tap, not a key on the focused button). R held on the podium over a lost game is a new start as well.
    if (!instance || loading.value || runDeferredRebuild()) {
        return;
    }
    // From the pause sheet the new run starts at once: a restart is the
    // player's own call, not a surprise to count down from.
    const held = pauseHeld.value || resumeCount.value > 0;
    cancelResumeCountdown();
    pauseHeld.value = false;
    instance.reset(true);
    if (held) {
        instance.setPauseHold?.(false);
    }
};

// ── Two-step restart and quit (W1.11, ux-03) ─────────────────────────────
// One stray tap on ↻ or „Смени пистата“ erased a 5-minute race. While there
// is something to lose (a race under way, or a solo lap 15 s in) the first
// tap only arms the button („Сигурен?“ for 3 s, no modal); the run-up to
// the line restarts at once.
const ARMED_MS = 3000;
const LAP_WORTH_KEEPING_S = 15;
const armedAction = ref(null); // 'restart' | 'quit' | null
let armedTimer = null;
const somethingToLose = () => {
    const t = telemetry.value;
    return t.raceTotalLaps > 0 || (t.started === true && (t.lapTime ?? 0) > LAP_WORTH_KEEPING_S);
};
const disarmAction = () => {
    window.clearTimeout(armedTimer);
    armedAction.value = null;
};
const confirmAction = (action) => {
    if (somethingToLose() && armedAction.value !== action) {
        armedAction.value = action;
        window.clearTimeout(armedTimer);
        armedTimer = window.setTimeout(disarmAction, ARMED_MS);
        return;
    }
    disarmAction();
    if (action === 'quit') {
        quit();
    } else {
        restart();
    }
};
onBeforeUnmount(disarmAction);

// PublicLayout има max-width и вертикален padding. Игровата сцена излиза от
// тях, а височината се измерва от реалния ѝ горен ръб до visual viewport-а.
// Това е устойчиво и при по-висок header, zoom и появяваща се browser toolbar.
const syncGameViewport = () => {
    const stage = gameStage.value;
    // Immersive: the stage is fixed to the viewport and needs no measuring.
    // Leaving it re-measures once the header is back (watch(immersive)).
    if (!stage || isMobile.value || immersive.value) {
        return;
    }
    window.scrollTo(0, 0);
    const top = Math.max(0, stage.getBoundingClientRect().top);
    stage.style.setProperty('--game-available-height', `${Math.max(280, window.innerHeight - top)}px`);
};

const handleResize = () => {
    syncMobileOrientation();
    syncGameViewport();
    game.value?.resize();
    // Fullscreen arrives a moment after the capture mode asked for it.
    if (capture.value) {
        void layoutCapture();
    }
};

// keepPresentation: the run starts again by itself (W5.4), and without a tap
// the browser gives back neither fullscreen nor the landscape lock nor (iOS)
// the tilt. They stay, and only the held touch controls let go.
const teardown = (keepPresentation) => {
    window.removeEventListener('resize', handleResize);
    pauseHeld.value = false;
    cancelResumeCountdown();
    disarmAction();
    clipBlob.value = null;
    if (keepPresentation) {
        releaseAllTouchControls();
    } else {
        // Before leaveMobilePresentation exits fullscreen: the fullscreenchange
        // that follows must not read as the player stepping out mid-lap.
        immersive.value = false;
        leaveMobilePresentation();
        disableTilt();
    }
    stopCountUp();
    game.value?.dispose();
    game.value = null;
};

// Без това всяка навигация из сайта оставя жив WebGL контекст — браузърите
// пазят шепа такива и после отказват да създават нови.
onBeforeUnmount(() => {
    sendFirstMinute(true);
    sessionTracker.end('page_left', {}, true);
    window.clearInterval(sessionHeartbeat);
    document.removeEventListener('visibilitychange', onSessionVisibility);
    window.removeEventListener('pagehide', onSessionPageHide);
    // A pending automatic rebuild must not start a game on a page that is gone.
    pageAlive = false;
    rebuildToken += 1;
    loadWatch = null;
    window.clearInterval(watchdogTimer);
    document.removeEventListener('visibilitychange', onWatchdogWake);
    window.removeEventListener('focus', onWatchdogWake);
    gameLoadRun += 1;
    teardown();
});

// ── Достъпност на диалозите: trap, Escape, inert фон и връщане на фокуса ──
const preStartCta = ref(null);
const preStartCancel = ref(null);
const resultCta = ref(null);
const podiumCta = ref(null);
const preStartDialog = ref(null);
const resultDialog = ref(null);
const podiumDialog = ref(null);
const activeDialog = computed(() => {
    if (preStart.value) {
        return 'prestart';
    }
    if (raceResult.value && !replaying.value) {
        return 'podium';
    }
    if (result.value && !replaying.value) {
        return 'result';
    }
    return null;
});

let returnFocusElement = null;
let inertedLayoutNodes = [];
let previousPageOverflow = '';
let layoutInertActive = false;

const dialogElement = (kind = activeDialog.value) => ({
    prestart: preStartDialog.value,
    result: resultDialog.value,
    podium: podiumDialog.value,
}[kind] ?? null);

const focusableIn = (root) => {
    if (!root) {
        return [];
    }
    return [...root.querySelectorAll(
        'a[href], button:not([disabled]), summary, input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )].filter((element) => element.tabIndex >= 0 && element.getClientRects().length > 0 && element.getAttribute('aria-hidden') !== 'true');
};

const setLayoutInert = (inert) => {
    if (inert) {
        if (layoutInertActive) {
            return;
        }
        const main = gameStage.value?.closest('main');
        const layout = main?.parentElement;
        const nodes = [layout?.querySelector(':scope > header'), main, layout?.querySelector(':scope > footer')]
            .filter(Boolean);
        inertedLayoutNodes = nodes.map((node) => ({
            node,
            inert: node.inert,
            ariaHidden: node.getAttribute('aria-hidden'),
        }));
        for (const { node } of inertedLayoutNodes) {
            node.inert = true;
            node.setAttribute('aria-hidden', 'true');
        }
        previousPageOverflow = document.documentElement.style.overflow;
        document.documentElement.style.overflow = 'hidden';
        layoutInertActive = true;
        return;
    }

    if (!layoutInertActive) {
        return;
    }

    for (const state of inertedLayoutNodes) {
        state.node.inert = state.inert;
        if (state.ariaHidden === null) {
            state.node.removeAttribute('aria-hidden');
        } else {
            state.node.setAttribute('aria-hidden', state.ariaHidden);
        }
    }
    inertedLayoutNodes = [];
    document.documentElement.style.overflow = previousPageOverflow;
    layoutInertActive = false;
};

const focusDialog = (kind) => {
    const primary = kind === 'prestart'
        ? (loading.value ? preStartCancel.value : preStartCta.value)
        : kind === 'result'
            ? resultCta.value
            : kind === 'podium'
                ? podiumCta.value
                : null;
    (primary ?? dialogElement(kind))?.focus?.({ preventScroll: true });
};

const tryFocus = (element) => {
    if (
        !element?.isConnected
        || element === document.body
        || element === document.documentElement
        || typeof element.focus !== 'function'
    ) {
        return false;
    }
    try {
        element.focus({ preventScroll: true });
    } catch {
        return false;
    }
    return document.activeElement === element;
};

const restoreDialogFocus = async () => {
    await nextTick();
    let restored = tryFocus(returnFocusElement);
    if (!restored && !selectedTrack.value && returnTrackSlug) {
        const target = [...document.querySelectorAll('[data-track-slug]')]
            .find((element) => element.dataset.trackSlug === returnTrackSlug);
        restored = tryFocus(target);
    }
    if (!restored) {
        tryFocus(gameStage.value);
    }
    returnFocusElement = null;
};

const closeActiveDialog = () => {
    if (activeDialog.value === 'prestart') {
        quit();
    } else if (activeDialog.value === 'podium') {
        newRace();
    } else if (activeDialog.value === 'result') {
        newLap();
    }
};

const onDialogKeydown = (event) => {
    const kind = activeDialog.value;
    if (!kind) {
        return;
    }
    if (event.key === 'Escape') {
        // Desktop fullscreen: Esc belongs to the browser, which leaves
        // fullscreen (onFullscreenChange). Should a browser also deliver the
        // key, it must not start a new lap as well.
        if (document.fullscreenElement && !isMobile.value) {
            return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        closeActiveDialog();
        return;
    }
    if (event.key !== 'Tab') {
        return;
    }

    const root = dialogElement(kind);
    const focusable = focusableIn(root);
    if (focusable.length === 0) {
        event.preventDefault();
        root?.focus?.();
        return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (!root?.contains(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
    } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
    }
};

watch(activeDialog, async (current, previous) => {
    if (!previous && current) {
        returnFocusElement = document.activeElement;
        setLayoutInert(true);
    } else if (previous && !current) {
        setLayoutInert(false);
        await restoreDialogFocus();
        return;
    }
    if (current) {
        await nextTick();
        focusDialog(current);
    }
}, { flush: 'post' });

// The pre-start opens while the game loads, with the focus on „Отказ“. Once
// „Карай“ can be pressed the focus goes there, unless the player has moved it:
// Enter after the wait would otherwise close the game.
const focusReadyStart = async (isLoading) => {
    if (isLoading || activeDialog.value !== 'prestart' || document.activeElement !== preStartCancel.value) {
        return;
    }
    await nextTick();
    focusDialog('prestart');
};
watch(loading, focusReadyStart);

onMounted(() => document.addEventListener('keydown', onDialogKeydown, true));
onBeforeUnmount(() => {
    document.removeEventListener('keydown', onDialogKeydown, true);
    setLayoutInert(false);
    releaseGameScroll();
});

// V: the other onboard style, while the cockpit is on screen and no dialog
// is open. Handled on the page, not in Game (which ignores V), so clearing
// the overrides stays in one place (selectOnboardStyle). The same key rules
// as Game's C: the game's own `started` (the grid counts) and no repeats.
const onStyleKeydown = (event) => {
    if (event.code !== 'KeyV' || !shouldCaptureGameKey(event, game.value?.started === true)) {
        return;
    }
    if (activeDialog.value !== null || pauseHeld.value || !cockpitView.value || !gameApi.value.onboardStyle) {
        return;
    }
    toggleOnboardStyle();
};
onMounted(() => document.addEventListener('keydown', onStyleKeydown));
onBeforeUnmount(() => document.removeEventListener('keydown', onStyleKeydown));

// ── Desktop immersive mode: the whole viewport for the game ──────────────
// Fullscreen goes on the ROOT for the same reason as on phones (see
// requestMobileLandscape): the result and podium dialogs are teleported to
// <body>, and a fullscreen game container would leave them outside the top
// layer, behind an opaque backdrop. Without the Fullscreen API (older Safari),
// in a frame that forbids it, or when the request is refused, the same layout
// still covers the browser window.
const pauseResumeButton = ref(null);
// Our own exitFullscreen() in flight: its fullscreenchange is not the player
// pressing Esc.
let exitingFullscreen = false;
// ⛶ asked for fullscreen while that exit was still in flight: the request
// waits for the exit's fullscreenchange (the click's activation outlives the
// browser's transition).
let fullscreenRetryPending = false;
// The player stepped out on purpose (⛶ or „Карай без цял екран"): a new lap
// or race from the result screens stays in the window. The next "Карай"
// from the pre-start screen clears it.
let windowedByChoice = false;

const canRequestFullscreen = () =>
    typeof document.documentElement.requestFullscreen === 'function' && document.fullscreenEnabled !== false;

// A request without transient activation (Esc is not an activating key, nor
// is window focus) is refused anyway; skipping it keeps the console clean.
// Browsers without the User Activation API just try.
const hasUserActivation = () => navigator.userActivation?.isActive ?? true;

const exitRootFullscreen = () => {
    if (!document.fullscreenElement) {
        return;
    }
    exitingFullscreen = true;
    try {
        document.exitFullscreen().catch(() => {
            exitingFullscreen = false;
        });
    } catch {
        exitingFullscreen = false;
    }
};

const requestRootFullscreen = () => {
    if (exitingFullscreen) {
        fullscreenRetryPending = true;
        return;
    }
    if (document.fullscreenElement || !canRequestFullscreen() || !hasUserActivation()) {
        return;
    }
    try {
        document.documentElement.requestFullscreen().then(() => {
            // The player quit or stepped out while the request was pending.
            if (!immersive.value) {
                exitRootFullscreen();
            }
        }, () => {
            // Refused (no user activation, permissions policy): the immersive
            // layout stays, inside the window.
        });
    } catch {
        // Legacy implementation without a promise — same fallback.
    }
};

// Must run synchronously inside a click handler: requestFullscreen needs
// that click's transient activation.
const enterImmersive = () => {
    if (isMobile.value || !selectedTrack.value) {
        return;
    }
    immersive.value = true;
    requestRootFullscreen();
};

// A lap in progress, not a dialog or the TV replay: only then does stepping
// out of fullscreen pause the game. paused covers a blur that came first.
const isDriving = () => {
    const instance = game.value;
    return Boolean(instance)
        && instance.started === true
        && (instance.running === true || instance.paused === true)
        && activeDialog.value === null
        && !replaying.value;
};

// ── The pause sheet (W1.11, ux-01) ───────────────────────────────────────
// One pause for every device. The page holds it (Game.setPauseHold: window
// focus and a visible tab do not lift it) and only „Продължи“ does, after a
// 3-2-1 while the sim stays paused: a phone back from a call, a notification
// or another app used to find its car at full speed. The ways in: ⏸ on a
// phone, P or Esc on a desktop, leaving fullscreen mid-lap, and an
// interruption (a blur or a hidden page) while driving.
// pauseReason: 'fullscreen' (left it: the sheet offers the window too),
// 'user', 'interrupt' or 'rebuilt' (a new run after a lost context, W5.4:
// the sheet says that it starts over).
const pauseReason = ref('user');
const RESUME_COUNT_FROM = 3;
const resumeCount = ref(0); // 3, 2, 1 while „Продължи“ counts down; 0 = not
let resumeTimer = null;
// The iOS motion permission prompt (tilt) blurs the page right after
// „Карай“: that is not an interruption.
let tiltPermissionPending = false;

function cancelResumeCountdown() {
    window.clearInterval(resumeTimer);
    resumeTimer = null;
    resumeCount.value = 0;
}

/**
 * Holds the run on the pause sheet. A run under the 3-2-1 goes back to it.
 *
 * @param {'user'|'interrupt'|'fullscreen'|'rebuilt'} reason
 * @returns {boolean} Whether the run is held now
 */
const holdPause = (reason) => {
    if (!isDriving() || typeof game.value.setPauseHold !== 'function') {
        return false;
    }
    cancelResumeCountdown();
    disarmAction();
    releaseAllTouchControls();
    // Held: the game's own resume on window focus must not restart the lap
    // behind the sheet.
    game.value.setPauseHold(true);
    if (!pauseHeld.value || reason === 'fullscreen') {
        pauseReason.value = reason;
    }
    pauseHeld.value = true;
    return true;
};

const leaveImmersive = ({ pause }) => {
    if (!immersive.value) {
        return;
    }
    if (pause) {
        holdPause('fullscreen');
    }
    immersive.value = false;
    fullscreenRetryPending = false;
    exitRootFullscreen();
};

// Only the sheet's buttons (and P) resume a held pause: their click is the
// user gesture a new fullscreen request needs (window focus is not one). The
// sim runs again after the 3-2-1; until then the hold stays.
const resumeDriving = (backToImmersive) => {
    if (!pauseHeld.value) {
        return;
    }
    if (pauseReason.value === 'fullscreen') {
        windowedByChoice = !backToImmersive;
        if (backToImmersive) {
            enterImmersive();
        }
    } else {
        // A run rebuilt after a lost context: the full screen went with the tab, or with Esc under the overlay.
        restoreImmersiveForNextRun();
    }
    if (isMobile.value && mobileDriving.value) {
        // Android drops fullscreen (and the landscape lock with it) when the
        // player switches apps or pulls the shade; this tap may ask again.
        if (!document.fullscreenElement) {
            requestMobileLandscape();
        }
        // The phone may come back in another grip: centre on it under the 3-2-1.
        if (controlMode.value === 'tilt') {
            tiltSteer.recenter();
        }
    }
    pauseHeld.value = false;
    resumeCount.value = RESUME_COUNT_FROM;
    resumeTimer = window.setInterval(() => {
        resumeCount.value -= 1;
        if (resumeCount.value <= 0) {
            cancelResumeCountdown();
            game.value?.setPauseHold?.(false);
        }
    }, 1000);
    nextTick(() => tryFocus(gameStage.value));
};

// ⛶: stepping out on purpose keeps the lap running in the window.
const toggleImmersive = () => {
    if (immersive.value) {
        windowedByChoice = true;
        leaveImmersive({ pause: false });
    } else {
        windowedByChoice = false;
        enterImmersive();
    }
};

// "Нова обиколка" / "Ново състезание" (and a duel from the board): back to
// the focus layout the lap started in, unless the player chose the window.
// Called first in those handlers — from a click this regains fullscreen;
// from Esc (not an activating key) the layout returns inside the window.
const restoreImmersiveForNextRun = () => {
    if (!isMobile.value && settings.value.fullscreen && !windowedByChoice && !immersive.value) {
        enterImmersive();
    }
};

const pauseMenuOpen = computed(() => pauseHeld.value && activeDialog.value === null);

const refreshStageSize = () => {
    nextTick(() => {
        syncGameViewport();
        game.value?.resize();
        // Some browsers finish the fullscreen resize a frame later; the window
        // resize event (handleResize) covers the slowest ones.
        requestAnimationFrame(() => {
            syncGameViewport();
            game.value?.resize();
        });
    });
};

const onFullscreenChange = () => {
    // Phones keep their own presentation (requestMobileLandscape).
    if (isMobile.value) {
        return;
    }
    if (!document.fullscreenElement) {
        const expected = exitingFullscreen;
        const retry = fullscreenRetryPending;
        exitingFullscreen = false;
        fullscreenRetryPending = false;
        if (!expected && immersive.value) {
            // Esc or the browser's own UI: the site comes back and a running
            // lap waits in the pause menu.
            leaveImmersive({ pause: true });
        } else if (retry && immersive.value) {
            // ⛶ pressed again during our own exit (requestRootFullscreen).
            requestRootFullscreen();
        }
    }
    refreshStageSize();
};

// Hidden while in fullscreen (tab switch, minimise, a covering window): step
// out now, as Esc would. Chrome leaves fullscreen with the tab but dispatches
// that fullscreenchange only once the tab is visible again — after the game's
// own visibility/focus resume, so the lap would run for a few frames before
// the pause menu caught it. Registered in onMounted, before any Game exists,
// so this runs ahead of the game's visibilitychange listener.
const onImmersiveVisibility = () => {
    if (document.hidden && !isMobile.value && immersive.value && document.fullscreenElement) {
        leaveImmersive({ pause: true });
    }
};

// Without fullscreen (refused/unsupported) Esc still steps out of the
// immersive layout. In fullscreen the browser owns Esc and the key usually
// never reaches the page; if it does, onFullscreenChange acts, not this.
// Dialogs handle their own Esc first (onDialogKeydown, capture phase).
const onImmersiveKeydown = (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented || !immersive.value || document.fullscreenElement) {
        return;
    }
    event.preventDefault();
    leaveImmersive({ pause: true });
};

// P anywhere on a desktop, and Esc in the window (in fullscreen the browser
// owns Esc; without it Esc leaves the immersive layout above): the sheet. P
// on the open sheet is „Продължи“ (a key press may ask for fullscreen again).
const onPauseKeydown = (event) => {
    if (isMobile.value || event.repeat || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) {
        return;
    }
    if (event.code === 'KeyP' && pauseMenuOpen.value) {
        event.preventDefault();
        resumeDriving(true);
        return;
    }
    const pauseKey = event.code === 'KeyP' || (event.key === 'Escape' && !immersive.value);
    if (pauseKey && !pauseHeld.value && shouldCaptureGameKey(event, game.value?.started === true) && holdPause('user')) {
        event.preventDefault();
    }
};

// An interruption while driving holds the run on the sheet: a call, the
// notification shade, another app, a click into another window. Not in the
// admins' capture mode (OBS takes the focus while it records).
const onInterruption = () => {
    if ((document.hidden || !document.hasFocus()) && !tiltPermissionPending && !capture.value) {
        holdPause('interrupt');
    }
};

// R in a race (ux-03): a 0.6 s hold, not a tap. The page takes R before the
// game's own listener (window, capture phase); a handled key is one the game
// skips. A solo run keeps the instant R.
const RACE_RESTART_HOLD_MS = 600;
let raceRestartTimer = null;
const onRaceRestartKey = (event) => {
    if (event.code !== 'KeyR' || telemetry.value.raceTotalLaps === 0) {
        return;
    }
    if (event.type === 'keyup') {
        if (raceRestartTimer !== null) {
            window.clearTimeout(raceRestartTimer);
            raceRestartTimer = null;
            showStageNote('Задръж R за рестарт на състезанието.');
        }
        return;
    }
    if (!shouldCaptureGameKey(event, game.value?.started === true)) {
        return;
    }
    event.preventDefault();
    raceRestartTimer ??= window.setTimeout(() => {
        raceRestartTimer = null;
        restart();
    }, RACE_RESTART_HOLD_MS);
};

// PublicLayout stays mounted: its header and footer (and anything else in
// <main> beside the stage) are hidden in place and restored exactly.
let hiddenChrome = [];
const setSiteChromeHidden = (hidden) => {
    if (!hidden) {
        for (const { node, display } of hiddenChrome) {
            node.style.display = display;
        }
        hiddenChrome = [];
        return;
    }
    const stage = gameStage.value;
    const main = stage?.closest('main');
    const layout = main?.parentElement;
    if (!stage || !layout || hiddenChrome.length > 0) {
        return;
    }
    const nodes = [
        layout.querySelector(':scope > header'),
        ...[...main.children].filter((child) => !child.contains(stage)),
        layout.querySelector(':scope > footer'),
    ].filter(Boolean);
    hiddenChrome = nodes.map((node) => ({ node, display: node.style.display }));
    for (const node of nodes) {
        node.style.display = 'none';
    }
};

watch(immersive, (on) => {
    setSiteChromeHidden(on);
    refreshStageSize();
}, { flush: 'post' });

watch(pauseMenuOpen, (open) => {
    if (open) {
        pauseResumeButton.value?.focus({ preventScroll: true });
    }
}, { flush: 'post' });

onMounted(() => {
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('visibilitychange', onImmersiveVisibility);
    window.addEventListener('keydown', onImmersiveKeydown);
    window.addEventListener('keydown', onPauseKeydown);
    // Before any Game's own listeners: the hold must be in place when its
    // focus or visibility handler asks whether to resume.
    window.addEventListener('blur', onInterruption);
    document.addEventListener('visibilitychange', onInterruption);
    window.addEventListener('keydown', onRaceRestartKey, true);
    window.addEventListener('keyup', onRaceRestartKey, true);
});
onBeforeUnmount(() => {
    document.removeEventListener('fullscreenchange', onFullscreenChange);
    document.removeEventListener('visibilitychange', onImmersiveVisibility);
    window.removeEventListener('keydown', onImmersiveKeydown);
    window.removeEventListener('keydown', onPauseKeydown);
    window.removeEventListener('blur', onInterruption);
    document.removeEventListener('visibilitychange', onInterruption);
    window.removeEventListener('keydown', onRaceRestartKey, true);
    window.removeEventListener('keyup', onRaceRestartKey, true);
    window.clearTimeout(raceRestartTimer);
    cancelResumeCountdown();
    // Watchers stop with the component: restore the layout directly.
    setSiteChromeHidden(false);
});

// ── Управление на телефон: волан + отделни газ и спирачка ─────────────────
const setInput = (values) => game.value?.setTouchInput(values);

// Пръстите по бутон пазят правилно мулти-тъч: пускането на единия палец не
// нулира другия. Pointer capture доставя pointerup/cancel дори извън бутона,
// а изгубен pointerup (iOS) се хваща от мрежата по-долу — виж touchControls.js.
const touchControls = createTouchControls();

// The steer the steering zone sends now: GameSteerPad lights that half.
const steerPadValue = ref(0);

const applyTouchControls = () => {
    const values = {
        throttle: touchControls.isHeld('throttle') ? 1 : 0,
        brake: touchControls.isHeld('brake') ? 1 : 0,
    };
    steerPadValue.value = touchControls.value('steer');
    if (controlMode.value === 'buttons') {
        values.steer = steerPadValue.value;
    }
    setInput(values);
};

// The steering zone (GameSteerPad, step 7 W1.10): one captured thumb and the
// half it sits on, so a thumb rolled across the centre switches sides at once.
const pressSteer = (pointerId, pointerType, steer) => {
    touchControls.hold('steer', pointerId, pointerType, steer);
    applyTouchControls();
};

const moveSteer = (pointerId, steer) => {
    if (touchControls.move('steer', pointerId, steer)) {
        applyTouchControls();
    }
};

const releaseSteer = (pointerId) => {
    touchControls.release('steer', pointerId);
    applyTouchControls();
};

const holdTouchControl = (event, control) => {
    if (event.pointerType === 'mouse' && event.button !== 0) {
        return;
    }
    touchControls.hold(control, event.pointerId, event.pointerType);
    try {
        event.currentTarget?.setPointerCapture?.(event.pointerId);
    } catch {
        // Някои embedded браузъри нямат pointer capture; cancel/leave остава.
    }
    applyTouchControls();
};

const releaseTouchControl = (event, control) => {
    touchControls.release(control, event.pointerId);
    if (event.type !== 'lostpointercapture') {
        try {
            if (event.currentTarget?.hasPointerCapture?.(event.pointerId)) {
                event.currentTarget.releasePointerCapture(event.pointerId);
            }
        } catch {
            // Capture вече е освободен от браузъра.
        }
    }
    applyTouchControls();
};

const releaseAllTouchControls = () => {
    touchControls.releaseAll();
    steerPadValue.value = 0;
    setInput({ steer: 0, throttle: 0, brake: 0 });
};

// Мрежата срещу „залепнал" бутон. Слушаме на window в capture фазата, за да
// видим събитието, дори бутонът да е откачен от DOM или да не го е получил.
// pointerup/cancel: пръстът е вдигнат, където и да е паднало събитието.
// touch*: event.touches е пълният списък пръсти на екрана — бутон без жив
// пръст върху него е отпуснат, а без никакви пръсти волан няма.
const onWindowPointerEnd = (event) => {
    if (touchControls.releasePointer(event.pointerId)) {
        applyTouchControls();
    }
};

const onWindowTouchChange = (event) => {
    if (touchControls.reconcile(liveTouchControls(event.touches))) {
        applyTouchControls();
    }
};

const touchSafetyNetOptions = { capture: true, passive: true };

const selectControlMode = (mode) => {
    releaseAllTouchControls();
    disableTilt();
    tiltError.value = false;
    controlMode.value = mode === 'tilt' ? 'tilt' : 'buttons';
    // The answer is kept: the next pre-start opens with it.
    settings.value.controls = controlMode.value;
};

// The mode switch (the pre-start cards or the first run's „Или: …“ link):
// the only place that remembers a mode. A duel keeps its solo lap.
const selectMode = (mode) => {
    if ((mode !== 'solo' && mode !== 'race') || (mode === 'race' && rivalInfo.value !== null)) {
        return;
    }
    rivals.value = mode;
    settings.value.mode = mode;
};

const isPortraitViewport = () => {
    try {
        return window.matchMedia('(orientation: portrait)').matches;
    } catch {
        return window.innerHeight > window.innerWidth;
    }
};

const syncMobileOrientation = () => {
    const portrait = isPortraitViewport();
    // Смяната пренарежда бутоните под пръстите — задържан „Газ" би останал
    // натиснат, без палецът вече да е върху него.
    if (portrait !== mobilePortrait.value && isMobile.value && mobileDriving.value) {
        releaseAllTouchControls();
    }
    mobilePortrait.value = portrait;
};

// Класът на слоя се сменя при следващия render — canvas-ът се мери след него,
// иначе resize() чете размера отпреди завъртането.
watch(forcedLandscape, () => {
    tiltSteer.recenter();
    nextTick(() => game.value?.resize());
});

const onMobileOrientationChange = () => {
    syncMobileOrientation();
    requestAnimationFrame(() => {
        syncMobileOrientation();
        game.value?.resize();
    });
};

const onMobileVisibilityChange = () => {
    if (document.hidden) {
        releaseAllTouchControls();
        return;
    }
    // Game възстановява rAF в собствения visibility handler. След него отново
    // налагаме portrait паузата, ако телефонът още не е завъртян.
    requestAnimationFrame(syncMobileOrientation);
};

onMounted(() => {
    mobilePortrait.value = isPortraitViewport();
    if (!isMobile.value) {
        return;
    }
    window.addEventListener('orientationchange', onMobileOrientationChange);
    window.addEventListener('blur', releaseAllTouchControls);
    document.addEventListener('visibilitychange', onMobileVisibilityChange);
    window.addEventListener('pointerup', onWindowPointerEnd, touchSafetyNetOptions);
    window.addEventListener('pointercancel', onWindowPointerEnd, touchSafetyNetOptions);
    for (const type of ['touchstart', 'touchend', 'touchcancel']) {
        window.addEventListener(type, onWindowTouchChange, touchSafetyNetOptions);
    }
});

onBeforeUnmount(() => {
    window.removeEventListener('orientationchange', onMobileOrientationChange);
    window.removeEventListener('blur', releaseAllTouchControls);
    document.removeEventListener('visibilitychange', onMobileVisibilityChange);
    window.removeEventListener('pointerup', onWindowPointerEnd, touchSafetyNetOptions);
    window.removeEventListener('pointercancel', onWindowPointerEnd, touchSafetyNetOptions);
    for (const type of ['touchstart', 'touchend', 'touchcancel']) {
        window.removeEventListener(type, onWindowTouchChange, touchSafetyNetOptions);
    }
});

// Tilt steering (step 7, critic C1.3). tiltSteer.js rebuilds the screen's
// rotation from the gravity vector: full lock is the same 28° of wheel at any
// recline up to 75° (heavier nearer flat, straight when flat), and a screen
// facing down (lying on a sofa) no longer flips the wheel. It calibrates to
// the first grip that settles near the stage's level — at the start, after a
// turned screen, after „Продължи“ and on „Центрирай“ — never to the portrait
// pose „Карай“ is tapped in (that one steered full lock into the wall).
const tiltSteer = createTiltSteer();
let tiltFallbackTimer = null;

const orientationAngle = () => {
    if (typeof window.screen?.orientation?.angle === 'number') {
        return window.screen.orientation.angle;
    }
    if (typeof window.orientation === 'number') {
        return (((window.orientation % 360) + 360) % 360);
    }

    return 0;
};

const onTilt = (event) => {
    if (!mobileDriving.value || controlMode.value !== 'tilt') {
        return;
    }
    // The CSS-turned stage (rotate 90° clockwise) behaves as landscape-primary:
    // the top of the phone to the left, angle 90 on a portrait OS.
    const steer = tiltSteer.read(event.beta, event.gamma, forcedLandscape.value ? 90 : orientationAngle(), event.timeStamp);
    if (tiltSteer.heard && tiltFallbackTimer !== null) {
        window.clearTimeout(tiltFallbackTimer);
        tiltFallbackTimer = null;
    }
    // null: a reading without beta/gamma, the last steer stays. A screen
    // lying flat reads 0 (straight), so a phone put down never holds a lock.
    if (steer !== null) {
        setInput({ steer });
    }
};

// Портрет ↔ пейзаж сменя неутралното положение → рекалибрираме (the next
// settled level grip; a phone still upright steers straight meanwhile).
const onOrientationChange = () => {
    tiltSteer.recenter();
};

const enableTilt = async () => {
    disableTilt();
    tiltError.value = false;
    try {
        // iOS 13+: иска изрично разрешение при потребителски жест.
        if (
            typeof DeviceOrientationEvent !== 'undefined' &&
            typeof DeviceOrientationEvent.requestPermission === 'function'
        ) {
            // The prompt blurs the page right after „Карай“: not a pause.
            tiltPermissionPending = true;
            let res;
            try {
                res = await DeviceOrientationEvent.requestPermission();
            } finally {
                tiltPermissionPending = false;
            }
            if (res !== 'granted') {
                fallBackToButtons();

                return;
            }
        }
        window.addEventListener('deviceorientation', onTilt);
        window.addEventListener('orientationchange', onOrientationChange);
        // Някои webview браузъри обявяват API, но никога не пращат измерване.
        // Не оставяме играча без волан: след кратък прозорец показваме бутоните.
        tiltFallbackTimer = window.setTimeout(() => {
            tiltFallbackTimer = null;
            if (mobileDriving.value && controlMode.value === 'tilt' && !tiltSteer.heard) {
                fallBackToButtons();
            }
        }, 1800);
    } catch {
        fallBackToButtons();
    }
};

// Отказано/недостъпно накланяне НЕ бива да остави колата без волан насред
// обиколката — бутоните се включват веднага.
const fallBackToButtons = () => {
    disableTilt();
    releaseAllTouchControls();
    tiltError.value = true;
    controlMode.value = 'buttons';
    // The kept answer too: a refused permission or a webview that never sends
    // orientation would otherwise start every later session on a dead wheel.
    // „Накланяне“ in the pre-start can still ask again.
    settings.value.controls = 'buttons';
};

const disableTilt = () => {
    window.removeEventListener('deviceorientation', onTilt);
    window.removeEventListener('orientationchange', onOrientationChange);
    if (tiltFallbackTimer !== null) {
        window.clearTimeout(tiltFallbackTimer);
        tiltFallbackTimer = null;
    }
    tiltSteer.reset();
};

// Рекалибрира центъра на волана към текущия хват.
const recenterTilt = () => {
    tiltSteer.recenter();
};

/**
 * A lazy dialog whose chunk failed to load: the time (or the place) and the
 * way on, so a finished run never leaves an inert page with no dialog on it.
 * The pause sheet's stand-in resumes and quits.
 *
 * @param {'result'|'podium'|'pause'} kind
 * @returns {import('vue').VNode|null}
 */
const lazyFallback = (kind) => {
    const pause = kind === 'pause';
    const lap = kind === 'result';
    if (pause ? !pauseMenuOpen.value : !(lap ? result.value : raceResult.value) || replaying.value) {
        return null;
    }
    const button = (label, onClick, focusRef = undefined) => h('button', {
        ref: focusRef,
        type: 'button',
        class: ['min-h-11 rounded-xl px-4 text-sm font-bold', focusRef ? 'bg-[#e10600] uppercase text-white' : 'border border-zinc-700 text-zinc-200'],
        onClick,
    }, label);
    const panel = h('div', {
        ref: pause ? undefined : lap ? resultDialog : podiumDialog,
        tabindex: '-1',
        role: 'dialog',
        'aria-modal': String(!pause),
        'aria-label': pause ? 'Пауза' : 'Финал',
        class: 'game-dialog-panel grid w-full max-w-sm gap-2 rounded-2xl border border-white/10 bg-zinc-900 p-5 text-center outline-none',
    }, [
        h('p', { class: 'font-display text-3xl font-black tabular-nums text-white' }, pause ? 'Пауза' : lap ? formatMs(result.value.lapMs) : `П${raceResult.value.position}`),
        pause
            ? button('Продължи', () => resumeDriving(true), pauseResumeButton)
            : button(lap ? 'Нова обиколка' : 'Ново състезание', lap ? newLap : newRace, lap ? resultCta : podiumCta),
        button('Смени пистата', quit),
    ]);
    return pause
        ? h('div', { class: 'absolute inset-0 z-40 flex items-center justify-center bg-black/65 p-4' }, panel)
        : h(Teleport, { to: 'body' }, h('div', {
            class: ['game-dialog-layer fixed inset-0 z-[100] flex items-center justify-center bg-black/75', { 'forced-landscape': forcedLandscape.value }],
        }, panel));
};

// The lazy parts' view of the page: its own refs, computeds and actions,
// under the names their templates (moved from here) use. Refs stay refs, so
// a template ref there (resultCta, podiumDialog…) is the page's own.
provide('padok-game-page', {
    // Shared
    activeDialog, authUser, cockpitAllowed, feedbackSaved, focusDialog, forcedLandscape, formatMs, hasPlayed, isMobile,
    onShared, openGameFeedback, quit, RACE_PENALTY_SECONDS, replaying, RIVAL_COUNT, selectedTrack, settings,
    startReplay, telemetry, trackNameBg, trackOutline,
    // The solo result
    analysis, bests, copiedChallenge, copyChallenge, displayedLapMs, duelFromBoard, duelLinkManual, formatSectorMs,
    guestPreview, guestSaveKept, invalidReason, isFirstPlace, lapState, lapTextClass, leaderboard, newLap, result,
    resultBoardOthers, resultCta, resultDeltaPb, resultDeltaRecord, resultDialog, resultFirstOnThinBoard, resultGuestLead,
    resultMeta, resultRank, resultSectorStates, resultShareLead, resultTab, resultTarget, resultTargetLine,
    resultThinBoard, resultThinFirst, shareContext,
    sectorCellClass, sectorTextClass, shareRivalId, signedOut, submitError, submitting, unofficialLine,
    // The podium
    classificationTime, newRace, podiumCta, podiumDialog, podiumGapLine, raceGuestLead, raceHasTrace, raceMeta,
    raceResult, raceShareLead, raceSubmitError, raceSubmitting, raceTotalLaps, shareRaceRivalId,
    // The pre-start's full settings
    autoThrottleOn, CAMERA_CARDS, cameraCard, compactPreStart, composerOff, controlMode, flickerSafeHint,
    flickerSafeShown, flickerSafeValue, gameApi, HALO_COLUMN_OPTIONS, haloColumnHint, haloColumnValue,
    LEGACY_CAMERA_CARDS, lensFlareShown, ONBOARD_FOV_MAX, ONBOARD_FOV_MIN, onboardFovValue, onboardStyleHint,
    prefersReducedMotion, QUALITY_OPTIONS, resetHaloColumn, resetOnboardFov, resetWheelFraming, rivalInfo, rivals,
    selectCameraCard, selectControlMode, selectMode, setBrakeCueSetting, setCamera, setCameraMotion,
    setFlickerSafe, setHaloColumn, setLensFlare, setOnboardFov, setQualityPreset, setVisorEffects, setVisorTint,
    setWeather, setWheelFraming, toggleRadioVoice, transmission, VISOR_TINT_OPTIONS, WHEEL_FRAMING_OPTIONS,
    wheelFramingHint, wheelFramingValue,
    // „Помощ при завиване“
    setSteerAssist, steerAssistOn,
    // The drive notes (W5)
    capture, game, launchLights, LITE_OFFER_KEY, startLiteMode,
    // Theirs too: a static import there would share it with this chunk.
    GameIcon, GamePredictionLine,
    // The result footer's prediction line (W5.11), „Обиколка след обиколка“ (W5.12)
    predictionCta: computed(() => props.nextPredictionCta),
    hotlapAvailable,
    setHotlap: (on) => {
        settings.value.hotlap = on;
    },
    // W3b: the race's level and length, „Ръчна газ“ and its question, Чичо Падок and his targets
    answerThrottleQuestion, autoThrottleActive, OFFICIAL_GHOST_NAME, officialTargetHere, RACE_FORMAT_OPTIONS,
    RACE_LEVEL_OPTIONS, raceBoardLabel, raceChoice, raceRivalBoard, resultTierBeforeMs, setManualThrottle, throttleQuestion,
    // LB-A38: the question's cards mark it asked once they have rendered
    throttleQuestionShown,
    // The pause sheet
    armedAction, confirmAction, pauseMenuOpen, pauseReason, pauseResumeButton, resumeDriving, toggleCamera, toggleMuted,
});
</script>

<template>
    <PublicLayout>
        <GameLockNotice v-if="page.props.gameLock" :date-label="page.props.gameLock.dateLabel" />
        <!--
            Връщане от вход със заделен бег: човекът трябва веднага да види, че
            времето, заради което се е регистрирал, е стигнало до класацията.
            And with nobody signed in: that a time waits here, and the way in.
        -->
        <div v-if="!selectedTrack && runNotes.length" class="mx-auto max-w-6xl space-y-2 px-4 pt-6" role="status">
            <p
                v-for="note in runNotes"
                :key="note.text"
                class="rounded-xl border px-4 py-3 text-sm"
                :class="note.good
                    ? 'border-emerald-900/50 bg-emerald-950/30 text-emerald-300'
                    : 'border-amber-900/50 bg-amber-950/30 text-amber-300'"
            >
                {{ note.text }}
                <a v-if="note.signIn" href="/game/save-lap" class="font-bold text-white underline underline-offset-4">{{ note.signIn }} →</a>
            </p>
        </div>

        <!--
            Every failure is explained here: a fixed alert dialog teleported to
            <body>, so it is seen wherever the page is scrolled. The recovery
            line tells the player what the game is doing on its own while it
            loads from the catalogue; the pre-start screen shows it in its footer.
            The condition stands on the Teleport, not inside it: a Teleport in the
            first drawing has no place in the server's HTML, and Vue then takes the
            whole #app off the page (lobby-components-selftest guards it).
        -->
        <GameFailurePanel v-if="failure" :failure="failure" :details="failureDetails" @action="onFailureAction" />
        <Teleport v-if="recoveryNotice && !failure && !preStart && !stageRecovering" to="body">
            <p
                role="status"
                class="fixed left-1/2 top-4 z-[110] w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 rounded-full border border-white/10 bg-zinc-900/95 px-4 py-2 text-center text-sm text-zinc-100 shadow-xl"
            >
                {{ recoveryNotice }}
            </p>
        </Teleport>

        <!-- ── Избор на писта ─────────────────────────────────────────── -->
        <div v-if="!selectedTrack" class="mx-auto max-w-6xl px-4 py-8 sm:py-10">
            <!-- D7-16: an Android in-app browser (Instagram, Facebook, Telegram…)
                 runs the game in a WebView; Chrome opens the same page. -->
            <a
                v-if="chromeIntentUrl"
                :href="chromeIntentUrl"
                class="mb-4 flex min-h-11 items-center justify-between gap-3 rounded-xl border border-white/10 bg-zinc-900 px-4 py-2 text-sm text-zinc-300"
            >
                Играта върви най-гладко в Chrome.
                <span class="shrink-0 font-bold text-red-300">Отвори в Chrome →</span>
            </a>
            <GameLobbyHero
                :track="featuredTrack"
                :track-name="trackNameBg(featuredTrack)"
                :track-count="tracks.length"
                :outline="featuredTrack ? trackCatalogOutline(featuredTrack) : ''"
                :loading="loading"
                :week-chip="weekChip"
                :first-run-note="firstRunNote"
                :guest-promise="freeTrackPromise(featuredTrack)"
                :touch="isMobile"
                :auto-throttle="autoThrottleOn"
                :season="seasonOf(featuredTrack?.slug)"
                :prediction="nextPredictionCta"
                @drive="featuredTrack && startGame(featuredTrack)"
                @drive-week="weekChip && startGame(trackBySlug(weekChip.slug))"
            />

            <section v-if="authUser && hasPlayed" id="game-feedback-area" class="mt-6 scroll-mt-6" aria-label="Обратна връзка за играта">
                <GameFeedbackForm
                    v-if="feedbackVisible && !feedbackSaved"
                    :session-id="feedbackSessionId"
                    :initial-open="feedbackExpanded"
                    @submitted="onFeedbackSubmitted"
                    @dismiss="onFeedbackDismissed"
                />
                <p v-else-if="feedbackSaved" role="status" class="rounded-xl border border-emerald-900/60 bg-emerald-950/30 p-4 text-sm text-emerald-200">Благодарим! Мнението ти за играта е записано.</p>
                <button v-else type="button" class="rounded-xl border border-zinc-700 px-4 py-3 text-sm font-semibold text-zinc-200 hover:border-red-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-500" @click="feedbackVisible = true; feedbackExpanded = true">{{ gameFeedback.submitted ? 'Остави ново мнение за играта' : 'Как беше карането? Остави мнение за играта' }}</button>
            </section>

            <div class="mb-5 mt-10 flex items-end justify-between gap-4">
                <div>
                    <p class="mb-1 text-[10px] font-bold uppercase tracking-[0.24em] text-red-400">Следващата ти обиколка</p>
                    <h2 class="font-display text-2xl font-bold text-zinc-100">Избери своето трасе</h2>
                </div>
                <span class="shrink-0 pb-1 font-display text-xs tabular-nums text-zinc-500">{{ String(tracks.length).padStart(2, '0') }} писти</span>
            </div>

            <div v-if="tracks.length === 0" class="rounded-lg border border-zinc-800 bg-zinc-900/50 px-4 py-8 text-center text-zinc-400">
                Няма генерирани писти. Пусни
                <code class="rounded bg-zinc-800 px-1.5 py-0.5 text-zinc-300">php artisan game:generate-tracks</code>.
            </div>

            <div v-else class="grid items-start gap-4 sm:grid-cols-2 lg:grid-cols-3">
                <div
                    v-for="(track, trackIndex) in orderedTracks"
                    :key="track.slug"
                    class="track-card group relative isolate overflow-hidden rounded-2xl border transition duration-300"
                    :class="[
                        track.slug === weekTrack
                            ? 'border-[#e10600]/70 ring-1 ring-[#e10600]/15'
                            : 'border-white/10',
                        loading && loadingSlug !== track.slug ? 'pointer-events-none opacity-50' : '',
                        loadingSlug === track.slug ? 'pointer-events-none border-[#e10600]' : '',
                    ]"
                    :style="trackCardStyle(track)"
                >
                    <GameTrackCard
                        :track="track"
                        :name-bg="trackNameBg(track)"
                        :index="trackIndex"
                        :outline="trackCatalogOutline(track)"
                        :preset-label="trackPresetLabel(track)"
                        :backdrop-label="trackBackdropLabel(track)"
                        :loading="loading"
                        :week="track.slug === weekTrack"
                        :week-track-kind="weekTrackKind"
                        :season="seasonOf(track.slug)"
                        :lap-record="lapRecords[track.slug]"
                        :free="isFreeTrack(track)"
                        :tsolov="tsolovHere && track.slug === weekTrack"
                        @start="startGame(track)"
                        @pointerenter="prefetchOnHover($event, track.slug)"
                        @focus="prefetchOnFocus($event, track.slug)"
                    />

                    <!-- Спинер върху натиснатата карта: chunk-ът + JSON-ът на
                         пистата отнемат секунди на бавна връзка, а иначе нищо
                         не показва, че кликът е приет. -->
                    <div
                        v-if="loadingSlug === track.slug"
                        class="absolute inset-0 z-20 flex items-center justify-center bg-zinc-950/70 backdrop-blur-[2px]"
                        role="status"
                        aria-live="polite"
                    >
                        <span class="flex items-center gap-2 text-sm font-semibold text-zinc-100">
                            <span class="spinner h-5 w-5 rounded-full border-2 border-zinc-600 border-t-[#e10600]" aria-hidden="true"></span>
                            Зареждане…
                        </span>
                    </div>

                    <!-- Класацията на пистата: разгъва се под картата, с дуели. -->
                    <button
                        type="button"
                        class="flex w-full items-center justify-between border-t border-zinc-800/70 px-5 py-2 text-[11px] font-semibold uppercase tracking-widest text-zinc-500 transition hover:text-zinc-200"
                        :aria-expanded="String(expandedBoard === track.slug)"
                        :aria-controls="`track-board-${track.slug}`"
                        :aria-label="`Класация: ${trackNameBg(track)}`"
                        @click="toggleBoard(track.slug)"
                    >
                        <span><span aria-hidden="true">🏆</span> Класация</span>
                        <span class="text-zinc-600" aria-hidden="true">{{ expandedBoard === track.slug ? '▴' : '▾' }}</span>
                    </button>

                    <div v-if="expandedBoard === track.slug" :id="`track-board-${track.slug}`" class="border-t border-zinc-800/70 px-5 py-3">
                        <!-- Сам на пистата (+ седмичното предизвикателство на
                             пистата на уикенда) и отделната класация „Състезание" -->
                        <div class="mb-2 flex flex-wrap gap-1.5">
                            <button
                                v-for="tab in boardTabs"
                                :key="tab.v"
                                type="button"
                                class="rounded-full px-2.5 py-1 text-[11px] font-bold uppercase tracking-wider transition"
                                :class="boardTab === tab.v
                                    ? 'bg-[#e10600]/20 text-[#ff5a55]'
                                    : 'bg-zinc-800/70 text-zinc-400 hover:text-zinc-200'"
                                :aria-pressed="String(boardTab === tab.v)"
                                @click="boardTab = tab.v"
                            >
                                {{ tab.l }}
                            </button>
                        </div>

                        <!-- Races are ranked per level and length (W3.4): a chip
                             shows another board; the tab opens on the player's race. -->
                        <div
                            v-if="boardTab === 'race'"
                            class="mb-1.5 flex flex-wrap items-center gap-1"
                            role="group"
                            aria-label="Класация „Състезание“ по ниво и дължина"
                        >
                            <button
                                v-for="opt in RACE_LEVEL_OPTIONS"
                                :key="opt.v"
                                type="button"
                                class="rounded-full px-2.5 py-1 text-[11px] font-semibold transition"
                                :class="boardRace.level === opt.v ? 'bg-zinc-100 text-zinc-900' : 'bg-zinc-800/70 text-zinc-400 hover:text-zinc-200'"
                                :aria-pressed="String(boardRace.level === opt.v)"
                                @click="showRaceBoard(track.slug, { level: opt.v, laps: boardRace.laps })"
                            >
                                {{ opt.l }}
                            </button>
                            <span class="px-0.5 text-zinc-600" aria-hidden="true">·</span>
                            <button
                                v-for="opt in RACE_FORMAT_OPTIONS"
                                :key="opt.v"
                                type="button"
                                class="rounded-full px-2.5 py-1 text-[11px] font-semibold transition"
                                :class="boardRace.laps === opt.v ? 'bg-zinc-100 text-zinc-900' : 'bg-zinc-800/70 text-zinc-400 hover:text-zinc-200'"
                                :aria-pressed="String(boardRace.laps === opt.v)"
                                @click="showRaceBoard(track.slug, { level: boardRace.level, laps: opt.v })"
                            >
                                {{ opt.l }}
                            </button>
                        </div>
                        <p v-if="boardTab === 'race'" class="mb-1.5 text-[11px] text-zinc-500">
                            Общо време за {{ lapsPhrase(boardRace.laps) }} срещу {{ RIVAL_COUNT }} съперници,
                            +{{ RACE_PENALTY_SECONDS }}&nbsp;с за всеки срязан завой и за удар отзад.
                        </p>
                        <div v-if="boardLoading" class="py-2 text-center text-xs text-zinc-500">
                            Зареждане…
                        </div>
                        <template v-else>
                        <ol v-if="boardTargetMs || displayedBoardRows.length > 0" class="space-y-1.5">
                            <GameBoardTargetRow :lap-ms="boardTargetMs" />
                            <li
                                v-for="(row, idx) in displayedBoardRows"
                                :key="row.user_id"
                                class="flex items-center justify-between gap-2 text-sm"
                                :class="row.is_you ? 'text-fuchsia-300' : 'text-zinc-300'"
                            >
                                <span class="min-w-0 truncate">
                                    <span class="tabular-nums text-zinc-500">{{ idx + 1 }}.</span>
                                    <a
                                        :href="`/profiles/${row.user_id}`"
                                        class="transition hover:text-white hover:underline"
                                        @click.stop
                                    >{{ row.name }}</a>
                                </span>
                                <span class="flex shrink-0 items-center gap-1.5">
                                    <GameSteerIcon :steer-class="row.steer_class" class="text-zinc-500" />
                                    <span class="font-display text-xs font-bold tabular-nums">{{ formatMs(row.lap_ms ?? row.total_ms) }}</span>
                                    <button
                                        v-if="boardTab === 'race' && row.has_ghost && !row.is_you"
                                        type="button"
                                        class="rounded bg-fuchsia-500/15 px-2 py-1 text-[11px] font-bold text-fuchsia-300 transition hover:bg-fuchsia-500/30"
                                        title="Състезание срещу реалното състезание на този играч"
                                        :aria-label="`Състезание срещу ${row.name}`"
                                        @click="startGame(track, null, row.user_id, { raceBoard: boardRace })"
                                    >
                                        <span aria-hidden="true">⚔️</span> Срещу
                                    </button>
                                    <button
                                        v-if="boardTab !== 'race' && row.has_ghost && !row.is_you"
                                        type="button"
                                        class="rounded bg-fuchsia-500/15 px-2 py-1 text-[11px] font-bold text-fuchsia-300 transition hover:bg-fuchsia-500/30"
                                        title="Дуел срещу духа на тази обиколка"
                                        :aria-label="`Дуел срещу ${row.name}`"
                                        @click="startGame(track, row.user_id)"
                                    >
                                        <span aria-hidden="true">👻</span> Дуел
                                    </button>
                                    <button
                                        v-if="boardTab !== 'race' && row.has_ghost"
                                        type="button"
                                        class="rounded bg-zinc-800 px-2 py-1 text-[11px] font-semibold text-zinc-300 transition hover:bg-zinc-700"
                                        title="Копирай линк-покана към този дуел"
                                        :aria-label="copiedChallenge === `${track.slug}:${row.user_id}` ? 'Линкът е копиран' : `Копирай линк за дуел срещу ${row.name}`"
                                        @click="copyChallenge(track.slug, row.user_id, `${track.slug}:${row.user_id}`)"
                                    >
                                        <span aria-hidden="true">{{ copiedChallenge === `${track.slug}:${row.user_id}` ? '✓' : '🔗' }}</span>
                                    </button>
                                </span>
                            </li>
                        </ol>
                        <GameBoardEmpty v-if="displayedBoardRows.length === 0" :slug="track.slug" :disabled="loading" class="mt-2" @start="startFromBoard(track)" />
                        </template>
                        <label v-if="duelLinkManual?.key.startsWith(`${track.slug}:`)" class="mt-2 block">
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
                </div>
            </div>

            <!-- The keys only where there is a keyboard (isMobile is the pointer
                 test, not a width): a phone gets its own line (W1.16, ux-05). -->
            <p v-if="isMobile" class="mt-8 text-sm text-zinc-500">
                На телефона завиваш с левия палец (или с накланяне), а педалите са под десния.
                <template v-if="autoThrottleOn">Газта е автоматична — ти завиваш и спираш.</template>
                Пауза — с бутона горе вдясно.
            </p>
            <p v-else class="mt-8 text-sm text-zinc-500">
                Управление: <kbd class="rounded bg-zinc-800 px-1.5 py-0.5 text-zinc-300">↑</kbd>
                газ, <kbd class="rounded bg-zinc-800 px-1.5 py-0.5 text-zinc-300">↓</kbd> или
                <kbd class="rounded bg-zinc-800 px-1.5 py-0.5 text-zinc-300">Space</kbd> спирачка,
                <kbd class="rounded bg-zinc-800 px-1.5 py-0.5 text-zinc-300">←</kbd>
                <kbd class="rounded bg-zinc-800 px-1.5 py-0.5 text-zinc-300">→</kbd> завиване
                (или <kbd class="rounded bg-zinc-800 px-1.5 py-0.5 text-zinc-300">WASD</kbd>),
                <kbd class="rounded bg-zinc-800 px-1.5 py-0.5 text-zinc-300">R</kbd> рестарт,
                <template v-if="cockpitAllowed">
                    <kbd class="rounded bg-zinc-800 px-1.5 py-0.5 text-zinc-300">C</kbd> кокпит / камера отзад,
                    <kbd class="rounded bg-zinc-800 px-1.5 py-0.5 text-zinc-300">V</kbd> поглед ТВ / пилот,
                    <kbd class="rounded bg-zinc-800 px-1.5 py-0.5 text-zinc-300">T</kbd> смяна на фолиото,
                </template>
                <kbd class="rounded bg-zinc-800 px-1.5 py-0.5 text-zinc-300">M</kbd> звук,
                <kbd class="rounded bg-zinc-800 px-1.5 py-0.5 text-zinc-300">P</kbd> или
                <kbd class="rounded bg-zinc-800 px-1.5 py-0.5 text-zinc-300">Esc</kbd> пауза.
                Трансмисията (авто/ръчна) избираш преди всяка обиколка.
            </p>

            <!--
                Атрибуцията не е учтивост: данните за трасетата са под ODbL и
                посочването на източника е условие за ползването им.
            -->
            <div class="mt-10 border-t border-zinc-800 pt-6 text-xs leading-relaxed text-zinc-600">
                <p>
                    Трасетата са изградени от свободни географски данни: очертания от
                    <a href="https://github.com/bacinger/f1-circuits" target="_blank" rel="noopener noreferrer" class="underline hover:text-zinc-400">bacinger/f1-circuits</a>
                    (MIT), сгради, трибуни и гори © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer" class="underline hover:text-zinc-400">OpenStreetMap contributors</a>
                    (ODbL), надморска височина през
                    <a href="https://www.opentopodata.org" target="_blank" rel="noopener noreferrer" class="underline hover:text-zinc-400">OpenTopoData</a>
                    (Mapzen / Copernicus).
                </p>
                <p class="mt-2">
                    Хората край пистата са от библиотеката Microsoft Rocketbox (MIT),
                    снимките за природата, небето и фасадите — от Poly Haven и ambientCG
                    (CC0), гласът по радиото — от elevenlabs.io.
                    <a href="/licenses.txt" target="_blank" class="underline hover:text-zinc-400">Всички лицензи</a>
                </p>
                <p class="mt-2">
                    Падок не е свързан с Formula One Group, FIA или отбор. Пистите са
                    възпроизведени по географски данни, без реклами, лога и ливреи.
                </p>
            </div>
        </div>

        <!-- ── Игрови екран ───────────────────────────────────────────── -->
        <GameStage v-else>
        <div
            ref="gameStage"
            tabindex="-1"
            class="game-stage outline-none"
            :class="[
                isMobile
                    ? 'game-stage-mobile relative h-[100dvh]'
                    : immersive
                      ? 'game-stage-immersive'
                      : 'relative -my-8 h-[var(--game-available-height,calc(100dvh-3.75rem))]',
                { 'game-stage-forced': forcedLandscape },
            ]"
        >
            <!-- dvh: на iOS Safari 100vh включва скритата toolbar лента и
                 бутонът „Спирачка" попадаше под browser chrome-а.
                 Телефон: fixed над sticky хедъра (z-30) — iOS няма елементен
                 fullscreen, а 4rem хедър + min-h принуждаваха скрол в пейзаж. -->
            <div
                class="overflow-hidden bg-zinc-950"
                :class="
                    !isMobile
                        ? 'relative h-full w-full'
                        : forcedLandscape
                          ? 'forced-landscape z-40'
                          : 'fixed inset-0 z-40 h-[100dvh] w-full'
                "
            >
                <canvas :key="canvasKey" ref="canvas" class="block h-full w-full touch-none" :style="captureCanvasStyle"></canvas>

                <!-- A lost context is rebuilt in place: this covers the dead canvas and its HUD. -->
                <div
                    v-if="stageRecovering"
                    class="absolute inset-0 z-30 flex items-center justify-center bg-zinc-950/90 px-6 text-center"
                    role="status"
                    aria-live="polite"
                >
                    <span class="flex items-center gap-2 text-sm font-semibold text-zinc-100">
                        <span class="spinner h-5 w-5 shrink-0 rounded-full border-2 border-zinc-600 border-t-[#e10600]" aria-hidden="true"></span>
                        {{ RECOVERY_COPY.rebuilding }}
                    </span>
                </div>

                <!-- Live region за екранни четци: резултатът/финалът се обявява. -->
                <div class="sr-only" role="status" aria-live="polite">{{ liveAnnouncement }}</div>

                <HudCell>
                <!-- Скоростна винетка (CSS, само lowPower — десктопът я има в шейдъра).
                     В кокпита я поема визьорът: един full-screen слой, не два. -->
                <div
                    v-if="lowPower && telemetry.started && !replaying && !cockpitView && !capture"
                    class="pointer-events-none absolute inset-0"
                    :style="{ opacity: speedRatio * 0.85, background: 'radial-gradient(ellipse at center, transparent 55%, rgba(0,0,0,0.55) 100%)' }"
                    aria-hidden="true"
                ></div>

                <!-- Rival tags („3 КОЛ"): Game projects one span per rival onto
                     the canvas box. Above the phones' speed vignette (desktop
                     draws it in the shader, under the tags too) and under the
                     HUD: `isolate` keeps the tags' z-index (nearer on top)
                     inside this layer. Out of the ad frame, photos and clips
                     like the HUD; Game hides them onboard. -->
                <div
                    v-show="!capture && !capturing"
                    ref="rivalTagLayer"
                    class="pointer-events-none absolute inset-0 isolate overflow-hidden"
                    aria-hidden="true"
                ></div>

                <!-- Визьорът на каската при бордовата камера -->
                <div
                    v-if="cockpitView && !capture"
                    class="visor pointer-events-none absolute inset-0"
                    :class="{ 'visor-pilot': visorPilot }"
                    :style="visorStyle"
                    aria-hidden="true"
                ></div>

                <!-- ── HUD (декоративен за четци — числата се обявяват на финала) ── -->
                <!-- Hidden behind the pre-start too: the attract demo shows there (W1.14). -->
                <div v-show="!capture" class="game-hud" aria-hidden="true" :class="[settings.compactHud ? 'hud-compact' : '', { invisible: preStart }]">
                    <!-- Тайминг -->
                    <div
                        class="hud-timing pointer-events-none absolute"
                        :class="isMobile ? 'left-3 top-3' : 'left-4 top-4 sm:left-6 sm:top-6'"
                    >
                        <div
                            class="instrument-panel timing-panel rounded-lg border-l-2 border-[#e10600]"
                            :class="isMobile ? 'px-3 py-2' : 'px-4 py-3'"
                        >
                            <div v-if="!isMobile" class="hud-secondary mb-2 flex items-center justify-between gap-4 border-b border-white/10 pb-2">
                                <span class="max-w-40 truncate text-[10px] font-bold uppercase tracking-[0.18em] text-zinc-200">{{ trackNameBg(selectedTrack) }}</span>
                                <span class="h-1.5 w-1.5 rounded-full" :class="telemetry.started ? 'bg-emerald-400' : 'bg-amber-400'"></span>
                            </div>
                            <!-- W4.10: in the replay the label is its chip and the timer its clock. -->
                            <div
                                class="text-[11px] font-semibold uppercase tracking-widest"
                                :class="replaying ? 'w-fit rounded bg-[#e10600] px-1.5 text-white' : telemetry.started ? 'text-zinc-400' : 'text-amber-400'"
                            >
                                {{ replaying ? 'ПОВТОРЕНИЕ' : timerLabel }}
                            </div>
                            <!-- Race lap 1 runs untimed (the formation phase the replays
                                 check): the gaps to the cars around take the timer's
                                 place, and on a phone, which has no tower, they stay under
                                 it. Under the lights only the label (W1.12). -->
                            <div
                                v-if="raceLapOne"
                                class="font-display font-black tabular-nums text-white"
                                :class="isMobile ? 'text-lg' : 'text-xl sm:text-2xl'"
                            >
                                {{ raceGaps ?? '—' }}
                            </div>
                            <div
                                v-else-if="launchLights === null"
                                :key="lapFlashKey"
                                class="lap-flash font-display font-black tabular-nums"
                                :class="[
                                    isMobile ? 'text-2xl' : 'text-3xl sm:text-4xl',
                                    telemetry.gated ? 'text-amber-400' : 'text-white',
                                ]"
                            >
                                {{ replaying ? replayClock : telemetry.started ? formatLapTime(telemetry.lapTime) : '--:--.---' }}
                            </div>
                            <div v-if="isMobile && !raceLapOne && raceGaps" class="font-display text-xs font-bold tabular-nums text-zinc-200">
                                {{ raceGaps }}
                            </div>
                            <div
                                v-if="telemetry.gated"
                                class="text-[11px] font-semibold uppercase tracking-wider text-amber-400"
                            >
                                Върни скоростта…
                            </div>

                            <!-- Делта-бар срещу духа: центрирана нула, ±2 s, зелено = пред него -->
                            <div v-if="liveDelta !== null" class="mt-1.5">
                                <div class="flex items-baseline justify-between gap-3">
                                    <span class="min-w-0 truncate text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                                        срещу {{ ghostTag }}
                                    </span>
                                    <span
                                        class="shrink-0 font-display text-lg font-black tabular-nums"
                                        :class="liveDelta <= 0 ? 'text-emerald-400' : 'text-red-400'"
                                    >
                                        {{ formatGap(liveDelta) }}
                                    </span>
                                </div>
                                <div class="relative mt-0.5 h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                                    <div class="absolute inset-y-0 left-1/2 w-px bg-zinc-500"></div>
                                    <div
                                        class="absolute inset-y-0 rounded-full"
                                        :class="liveDelta <= 0 ? 'bg-emerald-400' : 'bg-red-500'"
                                        :style="deltaBarStyle"
                                    ></div>
                                </div>
                            </div>

                            <div v-if="!replaying" class="hud-secondary mt-2 space-y-0.5 text-xs">
                                <div class="flex justify-between gap-6">
                                    <span class="text-zinc-400">Най-добра</span>
                                    <span class="font-display font-bold tabular-nums text-emerald-400">
                                        {{ formatLapTime(telemetry.bestLap) }}
                                    </span>
                                </div>
                                <div class="flex justify-between gap-6">
                                    <span class="text-zinc-400">Последна</span>
                                    <span class="font-display font-bold tabular-nums" :class="LAP_TEXT_CLASS[lastLapState]">
                                        {{ formatLapTime(telemetry.lastLap) }}
                                        <span
                                            v-if="lastLapDelta"
                                            class="font-sans font-normal"
                                            :class="telemetry.lastLap <= telemetry.bestLap ? 'text-emerald-400' : 'text-red-400'"
                                        >
                                            {{ lastLapDelta }}
                                        </span>
                                    </span>
                                </div>
                                <div v-if="userBests.lap_ms !== null && !isMobile" class="flex justify-between gap-6">
                                    <span class="text-zinc-400">Личен рекорд</span>
                                    <span class="font-display font-bold tabular-nums text-emerald-400/80">
                                        {{ formatMs(userBests.lap_ms) }}
                                    </span>
                                </div>
                                <div v-if="bests.lap_ms !== null && !isMobile" class="flex justify-between gap-6">
                                    <span class="text-zinc-400">Рекорд на пистата</span>
                                    <span class="font-display font-bold tabular-nums text-fuchsia-400/80">
                                        {{ formatMs(bests.lap_ms) }}
                                    </span>
                                </div>
                            </div>

                            <template v-if="launchLights === null">
                            <div
                                v-if="!telemetry.started && telemetry.raceTotalLaps === 0"
                                class="mt-2 text-[11px] font-semibold uppercase tracking-wider text-zinc-400"
                            >
                                {{ isMobile ? 'Мини стартовата линия' : 'Мини старта за хронометрирана обиколка' }}
                            </div>
                            <div
                                v-else-if="!telemetry.lapValid && telemetry.fieldSize === 1"
                                class="mt-2 text-[11px] font-semibold uppercase tracking-wider text-red-400"
                            >
                                {{ hudInvalidLabel }}
                            </div>
                            <!-- Състезание: срязванията и ударите не анулират, а добавят време -->
                            <div
                                v-else-if="telemetry.raceTotalLaps > 0"
                                class="mt-2 text-[11px] font-semibold uppercase tracking-wider"
                                :class="telemetry.racePenalties > 0 ? 'text-red-400' : 'text-zinc-500'"
                            >
                                <template v-if="telemetry.racePenalties > 0">
                                    Наказание +{{ telemetry.racePenalties * RACE_PENALTY_SECONDS }}&nbsp;с
                                    <span class="text-zinc-500">({{ telemetry.racePenalties }} {{ telemetry.racePenalties === 1 ? 'наказание' : 'наказания' }})</span>
                                </template>
                                <template v-else>Без наказания</template>
                            </div>
                            <!-- Solo, valid so far. No warning dots: a solo lap has no
                                 allowance, one cut that gained time voids it at once. -->
                            <div v-else class="mt-2 text-[11px] font-semibold uppercase tracking-wider text-emerald-400">
                                Валидна обиколка
                            </div>
                            </template>
                        </div>

                        <!-- Прогрес по сектори в цвета на сплита -->
                        <div class="mt-2 flex gap-1">
                            <div
                                v-for="s in 3"
                                :key="s"
                                class="h-1 w-8 rounded-full transition-colors duration-300"
                                :class="sectorBarClass(s - 1)"
                            ></div>
                        </div>

                        <!-- Живи сплитове: лилаво/зелено/жълто при пресичане; преди
                             това — времето от предишната обиколка, затъмнено. -->
                        <div class="mt-1.5 flex flex-wrap gap-1.5 font-display text-[11px] font-bold tabular-nums">
                            <span
                                v-for="(cell, i) in sectorCells"
                                :key="`${i}:${cell.live ? 'live' : 'last'}:${cell.value ?? '-'}`"
                                class="split-flash rounded border-l-2 bg-black/50 px-1.5 py-0.5 backdrop-blur-sm"
                                :class="[SPLIT_BORDER_CLASS[cell.state], cell.live ? '' : 'opacity-60']"
                            >
                                <span class="text-zinc-500">S{{ i + 1 }}</span>
                                <span class="ml-1" :class="TEXT_CLASS[cell.state]">{{ formatSeconds(cell.value) }}</span>
                            </span>
                        </div>

                        <!-- Дуел: срещу чий дух се кара -->
                        <div
                            v-if="rivalInfo"
                            class="hud-secondary hud-tint mt-1.5 inline-flex items-center gap-1.5 rounded bg-fuchsia-500/20 px-2 py-1 text-[11px] font-semibold text-fuchsia-200 backdrop-blur-sm"
                        >
                            👻 Дуел с {{ rivalInfo.name }} · <span class="font-display tabular-nums">{{ formatMs(rivalInfo.lapMs) }}</span>
                        </div>

                        <!-- Задочна битка в състезание: срещу чие реално състезание се кара -->
                        <div
                            v-if="raceRivalInfo && telemetry.tower"
                            class="hud-secondary hud-tint mt-1.5 inline-flex items-center gap-1.5 rounded bg-fuchsia-500/20 px-2 py-1 text-[11px] font-semibold text-fuchsia-200 backdrop-blur-sm"
                        >
                            ⚔️ Срещу {{ raceRivalInfo.name }} · <span class="font-display tabular-nums">{{ formatMs(raceRivalInfo.totalMs) }}</span>
                        </div>

                        <!-- Състезание: позиция + обиколка + кулата с интервалите в секунди -->
                        <div v-if="telemetry.tower" class="mt-2">
                            <!-- A desktop's chips run on to the right: they come and go, and the timing
                                 panel and the tower keep their width (a phone has the minimap there). -->
                            <div class="flex items-stretch gap-1.5" :class="isMobile ? '' : 'w-0 min-w-full [&>*]:shrink-0'">
                                <div class="flex items-baseline gap-1 rounded-lg bg-red-600 px-2.5 py-1 font-display font-black tabular-nums text-white">
                                    <span class="text-2xl leading-none">П{{ telemetry.position }}</span>
                                    <span class="text-xs text-white/70">/{{ telemetry.fieldSize }}</span>
                                </div>
                                <!-- A phone's header already says „Обиколка x/y“. -->
                                <div v-if="!isMobile" class="flex items-center rounded-lg bg-black/55 px-2.5 font-display text-sm font-bold tabular-nums text-zinc-200 backdrop-blur-sm">
                                    Обиколка {{ Math.min(Math.max(telemetry.raceLap, 1), telemetry.raceTotalLaps) }}/{{ telemetry.raceTotalLaps }}
                                </div>
                                <!-- Слипстрийм: теглото зад колата отпред — сигнал „атакувай на правата" -->
                                <div
                                    v-if="telemetry.draft > 0.2"
                                    class="hud-tint flex items-center rounded-lg bg-sky-500/25 px-2.5 text-[11px] font-bold uppercase tracking-wider text-sky-200 backdrop-blur-sm"
                                    role="status"
                                >
                                    Слипстрийм
                                </div>
                                <!-- Режим за изпреварване (2026): рамка = енергията е налична,
                                     плътно = пуска се сега; лентата е остатъкът от 0.5 MJ. -->
                                <div
                                    v-if="telemetry.overtake"
                                    class="relative flex items-center overflow-hidden rounded-lg px-2.5 font-display text-[11px] font-black uppercase tracking-wider backdrop-blur-sm"
                                    :class="telemetry.overtake.active ? 'bg-emerald-500 text-zinc-950' : 'hud-tint border border-emerald-400/70 text-emerald-300'"
                                    role="status"
                                >
                                    <span class="relative">⚡ Изпреварване</span>
                                    <span
                                        class="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-emerald-300"
                                        :style="{ transform: `scaleX(${telemetry.overtake.charge})` }"
                                        aria-hidden="true"
                                    ></span>
                                </div>
                            </div>
                            <div class="instrument-panel race-tower hud-secondary mt-1.5 rounded-lg px-3 py-2 text-[11px] tabular-nums">
                                <div
                                    v-for="(row, idx) in telemetry.tower"
                                    :key="idx"
                                    class="flex items-baseline justify-between gap-3 py-0.5"
                                    :class="row.isPlayer ? 'race-tower-player font-bold text-white' : row.isRival ? 'text-fuchsia-300' : 'text-zinc-300'"
                                >
                                    <span class="flex items-baseline gap-1">
                                        <span class="w-3 text-zinc-500">{{ idx + 1 }}</span>
                                        <span
                                            class="w-2 text-[11px]"
                                            :class="row.delta > 0 ? 'text-emerald-400' : 'text-red-400'"
                                        >{{ towerArrow(row) }}</span>
                                        {{ row.isPlayer ? 'Ти' : row.isRival ? `👻 ${row.name}` : row.name }}
                                    </span>
                                    <span class="font-display" :class="idx === 0 ? 'text-zinc-500' : 'text-zinc-400'">{{ towerGap(row, idx) }}</span>
                                </div>
                            </div>
                        </div>
                    </div>

                    <!-- Радар: кола отстрани в борба колело до колело -->
                    <template v-if="telemetry.radar">
                        <div
                            class="pointer-events-none absolute left-2 top-1/2 h-32 w-1.5 -translate-y-1/2 rounded-full bg-amber-400 shadow-[0_0_12px_rgba(251,191,36,0.8)] transition-opacity duration-150 sm:left-4"
                            :style="{ opacity: telemetry.radar.left }"
                            aria-hidden="true"
                        ></div>
                        <div
                            class="pointer-events-none absolute right-2 top-1/2 h-32 w-1.5 -translate-y-1/2 rounded-full bg-amber-400 shadow-[0_0_12px_rgba(251,191,36,0.8)] transition-opacity duration-150 sm:right-4"
                            :style="{ opacity: telemetry.radar.right }"
                            aria-hidden="true"
                        ></div>
                    </template>

                    <!-- ODbL иска източникът да се вижда там, където се вижда и картата.
                         A phone shows the short credit under its minimap instead (this
                         line crossed the steering zone); the full line is in the pause
                         sheet, the result and the lobby (W1.13, D7-10). -->
                    <div v-if="!isMobile" class="pointer-events-none absolute bottom-0 left-0 hidden p-2 text-[11px] text-white/35 sm:block">
                        Трасе © OpenStreetMap contributors · височини OpenTopoData<template v-if="telemetry.tower && settings.radioVoice"> · глас elevenlabs.io</template>
                    </div>

                    <!-- Скорост + предавка + оборотомер + педали. Телефон: горе
                         вдясно под бутоните, за да не го покрива „Спирачка".
                         В кокпита панелът отстъпва на дисплея на волана:
                         десктопът пази само педалите, кръга на сцеплението и
                         сигнала за плъзгане (тях воланът не ги показва), а
                         телефонът — само скоростта, до мини-картата (.hud-pill). -->
                    <div
                        v-if="!cockpitView"
                        class="hud-speed pointer-events-none absolute"
                        :class="isMobile ? 'right-3 top-[4.75rem]' : 'bottom-4 right-4 sm:bottom-6 sm:right-6'"
                    >
                        <div
                            class="instrument-panel speed-panel rounded-lg border-t-2 border-[#e10600]"
                            :class="isMobile ? 'px-3 py-2' : 'px-5 py-3'"
                        >
                            <div>
                                <!-- Rev бар с shift-lights (мига в червената зона); not in the
                                     replay (W4.10): a driver's cue, and a blinking one. -->
                                <div v-if="!replaying" class="rev-strip mb-3 flex gap-[3px]" :class="atRedline ? 'motion-safe:animate-pulse' : ''">
                                    <span
                                        v-for="(seg, i) in revSegments"
                                        :key="i"
                                        class="flex-1 rounded-[2px]"
                                        :class="[isMobile ? 'h-1.5 w-1.5' : 'h-2 w-2', seg.on ? seg.color : 'bg-zinc-700/60']"
                                    ></span>
                                </div>

                                <div class="flex items-end justify-end gap-3 sm:gap-4">
                                    <!-- Педали: газ (зелено) и спирачка (червено) — реални стойности -->
                                    <div v-if="hasPedals" class="flex items-end gap-1 self-stretch">
                                        <div class="flex w-2 flex-col justify-end overflow-hidden rounded-sm bg-zinc-800/80" :class="isMobile ? 'h-10' : 'h-14'">
                                            <div class="w-full bg-emerald-400" :style="{ height: `${(throttleLevel ?? 0) * 100}%` }"></div>
                                        </div>
                                        <div class="flex w-2 flex-col justify-end overflow-hidden rounded-sm bg-zinc-800/80" :class="isMobile ? 'h-10' : 'h-14'">
                                            <div class="w-full bg-red-500" :style="{ height: `${(brakeLevel ?? 0) * 100}%` }"></div>
                                        </div>
                                    </div>

                                    <!-- Кръг на сцеплението (само с реални ax/ay от симулацията) -->
                                    <div
                                        v-if="frictionDot && !isMobile"
                                        class="relative h-8 w-8 self-center rounded-full border border-zinc-600/80"
                                    >
                                        <div class="absolute inset-x-0 top-1/2 h-px bg-zinc-700/70"></div>
                                        <div class="absolute inset-y-0 left-1/2 w-px bg-zinc-700/70"></div>
                                        <div
                                            class="absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full"
                                            :class="frictionTone"
                                            :style="frictionDot"
                                        ></div>
                                    </div>

                                    <!-- Предавка (key-а рестартира pop анимацията при смяна) -->
                                    <div class="gear-cell text-center" :class="isMobile ? 'px-2 py-1' : 'px-3 py-2'">
                                        <div
                                            :key="gearLabel"
                                            class="gear-pop font-display font-black leading-none tabular-nums text-white"
                                            :class="isMobile ? 'text-2xl' : 'text-4xl sm:text-5xl'"
                                        >
                                            {{ gearLabel }}
                                        </div>
                                        <div class="mt-1 text-[9px] font-semibold uppercase tracking-widest text-zinc-400">
                                            предавка
                                        </div>
                                    </div>
                                    <!-- Скорост: кехлибарена при плъзгане (slip > 0.3) -->
                                    <div class="speed-readout text-right">
                                        <div
                                            class="font-display font-black leading-none tabular-nums transition-colors duration-150"
                                            :class="[isMobile ? 'text-3xl' : 'text-5xl sm:text-6xl', slipHot ? 'text-amber-300' : 'text-white']"
                                        >
                                            {{ telemetry.speed }}
                                        </div>
                                        <div class="mt-1 text-[11px] font-semibold uppercase tracking-widest text-zinc-400">
                                            км/ч
                                        </div>
                                    </div>
                                </div>

                                <!-- Обороти -->
                                <div v-if="!isMobile" class="hud-secondary mt-3 flex items-center justify-between border-t border-white/10 pt-2 text-[10px] font-semibold tabular-nums text-zinc-400">
                                    <span class="uppercase tracking-widest">{{ transmission === 'manual' ? 'Ръчна' : 'Автоматична' }}</span>
                                    <span class="font-display">{{ (telemetry.rpm ?? 0).toLocaleString('bg-BG') }} <span class="font-sans font-normal">об/мин</span></span>
                                </div>
                            </div>
                        </div>
                    </div>
                    <div
                        v-else-if="!isMobile && (hasPedals || frictionDot)"
                        class="pointer-events-none absolute bottom-4 right-4 sm:bottom-6 sm:right-6"
                    >
                        <div class="instrument-panel flex items-end gap-3 rounded-lg border-t-2 border-[#e10600] px-3 py-2">
                            <div v-if="hasPedals" class="flex h-12 items-end gap-1">
                                <div class="flex h-full w-2 flex-col justify-end overflow-hidden rounded-sm bg-zinc-800/80">
                                    <div class="w-full bg-emerald-400" :style="{ height: `${(throttleLevel ?? 0) * 100}%` }"></div>
                                </div>
                                <div class="flex h-full w-2 flex-col justify-end overflow-hidden rounded-sm bg-zinc-800/80">
                                    <div class="w-full bg-red-500" :style="{ height: `${(brakeLevel ?? 0) * 100}%` }"></div>
                                </div>
                            </div>
                            <!-- The grip circle turns amber in a slide (slip > 0.3),
                                 the threshold at which the full panel's speed
                                 turns amber too. -->
                            <div class="flex min-w-[4.5rem] flex-col items-center gap-1">
                                <div
                                    v-if="frictionDot"
                                    class="relative h-9 w-9 rounded-full border transition duration-150"
                                    :class="slipHot ? 'border-amber-400 shadow-[0_0_10px_rgba(251,191,36,0.55)]' : 'border-zinc-600/80'"
                                >
                                    <div class="absolute inset-x-0 top-1/2 h-px bg-zinc-700/70"></div>
                                    <div class="absolute inset-y-0 left-1/2 w-px bg-zinc-700/70"></div>
                                    <div
                                        class="absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full"
                                        :class="frictionTone"
                                        :style="frictionDot"
                                    ></div>
                                </div>
                                <div
                                    class="text-[9px] font-semibold uppercase tracking-widest transition-colors duration-150"
                                    :class="slipHot ? 'text-amber-300' : 'text-zinc-500'"
                                >
                                    {{ slipHot ? 'Плъзгане' : 'Сцепление' }}
                                </div>
                            </div>
                        </div>
                    </div>

                    <!-- Мини-карта: сектори в цвят, S/F тик, посока на колата.
                         Телефон: 72 px горе в центъра (най-полезна е точно там,
                         където tilt играчът не вижда далеч напред). -->
                    <div
                        class="hud-minimap instrument-panel pointer-events-none absolute overflow-hidden rounded-lg"
                        :class="isMobile ? 'left-1/2 top-3 -translate-x-1/2' : 'right-4 top-[7.5rem] sm:right-6'"
                    >
                        <canvas
                            ref="minimapCanvas"
                            :width="MINIMAP_PX"
                            :height="MINIMAP_PX"
                            class="block"
                            :style="{ width: `${minimapCss}px`, height: `${minimapCss}px` }"
                        ></canvas>
                        <div v-if="isMobile" class="pb-0.5 text-center text-[8px] leading-none text-white/45">© OpenStreetMap</div>
                        <div v-else class="hud-secondary flex justify-between gap-2 border-t border-white/10 px-3 py-2 text-[9px] font-bold uppercase tracking-wider text-zinc-400">
                            <span>Трасе</span>
                            <span class="tabular-nums text-zinc-200">{{ bgKilometres(selectedTrack.length) }} км</span>
                        </div>
                    </div>
                </div>

                <!-- ── Signals (step 7 W7.7): off the road ahead, in both views ───
                     A desktop: one column where the start lights hang, and under
                     them while they are lit: below the toolbar's quick-settings
                     row, which reaches the centre on laptop widths (it hid the
                     camera and FOV controls, step 6 r2). „СПИРАЙ“ is at its head,
                     where nothing moves it. A phone: the pill and one line for
                     the first of the rest (.hud-pill in the unscoped styles).
                     Hidden from readers like the HUD, but for GameDriveNotes. -->
                <div
                    v-show="!capture"
                    class="hud-signals pointer-events-none"
                    :class="[
                        isMobile ? 'contents' : ['absolute inset-x-0 z-20 flex flex-col items-center gap-2 px-4', launchLights === null ? 'top-[7.5rem]' : 'top-44'],
                        { invisible: preStart, 'hud-onboard': cockpitView, 'hud-launch': launchLights !== null },
                    ]"
                >
                    <!-- „СПИРАЙ“, and in a phone's cockpit the speed, upright: the
                         wheel's own number turns with the wheel. speedForward =
                         |vForward|, as there (speed is the full speed: in a slide
                         the two differ by up to ~15%). -->
                    <div
                        v-if="brakeCueShown || (isMobile && cockpitView && launchLights === null)"
                        class="hud-pill"
                        :class="[isMobile ? 'flex items-baseline gap-1 rounded-md px-1.5 py-px' : 'brake-cue rounded-xl px-6 py-1.5', brakeCueShown ? 'bg-[#e10600]' : 'bg-black/55']"
                        aria-hidden="true"
                    >
                        <template v-if="isMobile && cockpitView">
                            <span
                                class="min-w-[3ch] text-right font-display text-2xl font-black leading-none tabular-nums transition-colors duration-150"
                                :class="slipHot ? 'text-amber-300' : 'text-white'"
                            >{{ telemetry.speedForward ?? telemetry.speed }}</span>
                            <span v-if="!brakeCueShown" class="text-[9px] font-semibold uppercase leading-none tracking-wider text-zinc-400">км/ч</span>
                        </template>
                        <span
                            v-if="brakeCueShown"
                            class="font-display font-black uppercase text-white"
                            :class="isMobile ? 'gear-pop text-xl leading-6 tracking-wider' : 'text-4xl leading-tight tracking-[0.18em]'"
                        >СПИРАЙ</span>
                    </div>

                    <!-- Извън лимитите на пистата (соло), сплитът срещу целта, радиото
                         от състезанието: наказания, атаки, смени на позиция. -->
                    <div class="hud-line contents" aria-hidden="true">
                        <div
                            v-if="beyondLimitsShown"
                            class="hud-chip rounded-full border border-amber-200/70 bg-amber-400 px-4 py-1.5 text-sm font-bold text-zinc-950 shadow-lg"
                        >
                            Извън пистата<span class="hud-wide"> — върни се</span>
                        </div>
                        <div
                            v-if="splitChipShown"
                            :key="`${splitChipShown.label}:${splitChipShown.time}`"
                            class="hud-chip split-flash max-w-full rounded-lg border-l-4 bg-black/80 px-3 py-1.5 font-display text-sm font-bold tabular-nums text-white shadow-lg sm:text-base"
                            :class="splitChipShown.delta?.startsWith('±') ? 'border-zinc-400' : splitChipShown.ahead ? 'border-emerald-400' : 'border-red-500'"
                        >
                            {{ splitChipShown.label }} <span class="hud-wide">{{ splitChipShown.time }}</span><span class="font-sans font-normal text-zinc-400"> · </span>
                            <span class="hud-name">{{ splitChipShown.targetLabel }}</span> <span class="hud-wide">{{ splitChipShown.targetTime }}</span>
                            <span :class="splitChipShown.delta?.startsWith('±') ? 'text-zinc-300' : splitChipShown.ahead ? 'text-emerald-300' : 'text-red-300'"> ({{ splitChipShown.delta }})</span>
                        </div>
                        <div
                            v-if="raceMessages.length"
                            class="flex flex-col items-center gap-1.5"
                            role="status"
                            aria-live="polite"
                        >
                            <div
                                v-for="message in raceMessages"
                                :key="message.key"
                                class="hud-chip max-w-md rounded-lg border-l-4 bg-black/75 px-3 py-1.5 text-xs font-semibold text-white shadow-lg backdrop-blur-sm sm:text-sm"
                                :class="message.tone === 'bad' ? 'border-red-500' : message.tone === 'good' ? 'border-emerald-400' : 'border-sky-400'"
                            >
                                <span v-if="message.radio !== false" class="hud-wide mr-1.5 text-[10px] font-bold uppercase tracking-widest text-zinc-400">Радио</span>{{ message.text }}
                            </div>
                        </div>
                    </div>

                    <!-- The hotlap's toast, the reaction and the lite-mode offer. -->
                    <GameDriveNotes v-if="lazyPartsWanted" ref="driveNotes" />
                </div>

                </HudCell>

                <!-- First-run hints: announced (the HUD is aria-hidden). A desktop
                     shows them above the pedals. A phone shows them in the steering
                     row, between the steering and the pedals (W1.13): the one band
                     that never covers the car, the timing panel or the minimap (in
                     the upper half they covered the live delta). Under the 3-2-1 the
                     recover hint is drawn in the overlay and the slot only
                     announces it. -->
                <div v-if="!capture && !isMobile" class="pointer-events-none absolute inset-x-0 bottom-28 z-20 px-4">
                    <GameCoachHint :text="coachHint?.text ?? ''" :screen-reader-only="recoverHintInOverlay" />
                </div>

                <!-- Admin creative capture: toolbar above the box, guides over it. -->
                <GameCapturePanel
                    v-if="capture"
                    :format="capture.format"
                    :box="capture.box"
                    :guides="capture.guides"
                    :busy="capture.busy"
                    :note="capture.note"
                    :can-photo="gameApi.photo"
                    :can-clip="gameApi.clip"
                    :cameras="captureCameras"
                    :camera="captureCamera"
                    :burn-in="captureBurnIn"
                    :toolbar-height="CAPTURE_TOOLBAR_PX"
                    @select-format="setCaptureFormat"
                    @camera="setCaptureCamera"
                    @burn-in="captureBurnIn = $event"
                    @toggle-guides="toggleCaptureGuides"
                    @photo="captureShot('photo')"
                    @clip="captureShot('clip')"
                    @exit="exitCapture"
                />

                <!-- Изход / рестарт + бързи настройки. Inert under the pause
                     menu: hidden behind its overlay, Shift+Tab from „Продължи"
                     would land on „Рестарт" and reset the paused lap. Restart
                     and quit take a second tap within 3 s while there is
                     something to lose: a race, or a lap 15 s in (W1.11). The
                     replay has its own controls (W4.10): only the sound and
                     „Без мигащи ефекти“ stay, in their places (its hint names
                     the TV replay's cuts). -->
                <div v-show="!capture" class="game-toolbar absolute flex flex-col items-end gap-2" :class="{ invisible: preStart }" :inert="pauseMenuOpen">
                    <div class="flex gap-2">
                        <button
                            v-if="!replaying"
                            type="button"
                            class="rounded-lg bg-black/55 font-semibold uppercase tracking-wider backdrop-blur-sm transition hover:bg-black/75 hover:text-white"
                            :class="[isMobile ? 'min-h-11 min-w-11 px-2' : 'px-3 py-2 text-xs', isMobile && armedAction !== 'restart' ? 'text-base' : 'text-xs', armedAction === 'restart' ? 'text-amber-300' : 'text-zinc-300']"
                            :aria-label="armedAction === 'restart' ? 'Сигурен? Натисни пак за рестарт' : 'Рестартирай обиколката'"
                            @click="confirmAction('restart')"
                        >
                            <template v-if="armedAction === 'restart'">Сигурен?</template>
                            <span v-else-if="isMobile" aria-hidden="true">↻</span>
                            <template v-else>Рестарт</template>
                        </button>
                        <!-- Phones: ⏸ in the place of ×, which moved into the sheet. -->
                        <button
                            v-if="isMobile && !replaying"
                            type="button"
                            class="min-h-11 min-w-11 rounded-lg bg-black/55 px-2 text-zinc-300 backdrop-blur-sm transition hover:bg-black/75 hover:text-white"
                            aria-label="Пауза"
                            :disabled="replaying"
                            @click="holdPause('user')"
                        >
                            <GameIcon name="pause" class="h-5 w-5" />
                        </button>
                        <button
                            v-else-if="!replaying"
                            type="button"
                            class="rounded-lg bg-black/55 px-3 py-2 text-xs font-semibold uppercase tracking-wider backdrop-blur-sm transition hover:bg-black/75 hover:text-white"
                            :class="armedAction === 'quit' ? 'text-amber-300' : 'text-zinc-300'"
                            :aria-label="armedAction === 'quit' ? 'Сигурен? Натисни пак за смяна на пистата' : 'Смени пистата'"
                            @click="confirmAction('quit')"
                        >
                            {{ armedAction === 'quit' ? 'Сигурен?' : 'Смени пистата' }}
                        </button>
                        <!-- Desktop: fullscreen + the immersive layout on/off.
                             Phones already play fullscreen from "Карай". -->
                        <button
                            v-if="!isMobile && !replaying"
                            type="button"
                            class="rounded-lg bg-black/55 px-2.5 py-2 text-zinc-300 backdrop-blur-sm transition hover:bg-black/75 hover:text-white"
                            aria-label="Цял екран"
                            :aria-pressed="String(immersive)"
                            :title="immersive ? 'Изход от цял екран' : 'Цял екран'"
                            @click="toggleImmersive"
                        >
                            <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                <path v-if="immersive" d="M9 4v5H4M15 4v5h5M20 15h-5v5M4 15h5v5" />
                                <path v-else d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" />
                            </svg>
                        </button>
                        <!-- Телефон: камера + звук са в горния ред (няма клавиши C/M).
                             The replay keeps the sound here on desktop too: its strip goes. -->
                        <template v-if="isMobile || replaying">
                            <button
                                v-if="cockpitAllowed && !replaying"
                                type="button"
                                class="min-h-11 min-w-11 rounded-lg bg-black/55 px-2 text-sm font-semibold backdrop-blur-sm transition hover:bg-black/75"
                                :class="settings.camera === 'onboard' ? 'text-white' : 'text-zinc-300'"
                                :aria-pressed="String(settings.camera === 'onboard')"
                                aria-label="Камера от кокпита"
                                :disabled="replaying"
                                @click="toggleCamera"
                            >
                                <GameIcon name="camera" class="h-5 w-5" />
                            </button>
                            <button
                                type="button"
                                class="min-h-11 min-w-11 rounded-lg bg-black/55 px-2 text-sm font-semibold text-zinc-300 backdrop-blur-sm transition hover:bg-black/75"
                                :aria-pressed="String(settings.muted === true)"
                                :aria-label="settings.muted ? 'Пусни звука' : 'Заглуши звука'"
                                @click="toggleMuted"
                            >
                                <GameIcon :name="settings.muted ? 'sound-off' : 'sound-on'" class="h-5 w-5" />
                            </button>
                        </template>
                        <!-- „Без мигащи ефекти“ mid-session (it applies live): a player who feels
                             the flicker should not have to leave the track for it. Phones have
                             neither the quick-settings strip nor its pause menu; on desktop an
                             icon here, not a word in the strip: that widened the strip by 98 px,
                             under the start lights and the radio toasts (step 6 r2). -->
                        <button
                            v-if="flickerSafeShown"
                            type="button"
                            class="flex items-center justify-center rounded-lg bg-black/55 backdrop-blur-sm transition hover:bg-black/75"
                            :class="[isMobile ? 'min-h-11 min-w-11 px-2' : 'px-2.5 py-2', flickerSafeValue ? 'text-white ring-1 ring-white/40' : 'text-zinc-300 hover:text-white']"
                            :aria-pressed="String(flickerSafeValue)"
                            aria-label="Без мигащи ефекти"
                            :title="`Без мигащи ефекти: ${flickerSafeHint}`"
                            @click="setFlickerSafe(!flickerSafeValue)"
                            @pointerup="$event.currentTarget.blur()"
                        >
                            <svg :class="isMobile ? 'h-5 w-5' : 'h-4 w-4'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                <path d="M13 2 4 14h7l-1 8 9-12h-7z" />
                                <path d="M3 3l18 18" />
                            </svg>
                        </button>
                    </div>

                    <!-- Десктоп: бързи настройки (камера/зрително поле/звук/сила/качество/motion blur/компактен HUD) -->
                    <div
                        v-if="!isMobile && !replaying"
                        class="flex flex-wrap items-center justify-end gap-1.5 rounded-lg bg-black/55 p-1.5 backdrop-blur-sm"
                        role="group"
                        aria-label="Бързи настройки"
                    >
                        <button
                            v-if="cockpitAllowed"
                            type="button"
                            class="rounded px-2 py-1 text-[11px] font-semibold uppercase tracking-wider transition"
                            :class="settings.camera === 'onboard' ? 'bg-white/15 text-white' : 'text-zinc-400 hover:text-white'"
                            :aria-pressed="String(settings.camera === 'onboard')"
                            :disabled="replaying"
                            title="Кокпит / камера отзад (C)"
                            @click="toggleCamera"
                        >
                            {{ settings.camera === 'onboard' ? 'Кокпит' : 'Отзад' }}
                        </button>
                        <!-- The onboard style in effect; a click (or V) switches to the other. -->
                        <button
                            v-if="cockpitView && gameApi.onboardStyle"
                            type="button"
                            class="rounded px-2 py-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-200 transition hover:bg-white/10 hover:text-white"
                            :aria-label="effectiveStyle === 'pilot' ? 'Поглед: като пилот' : 'Поглед: като по телевизията'"
                            title="Като по телевизията / Като пилот (V)"
                            @click="toggleOnboardStyle"
                            @pointerup="$event.currentTarget.blur()"
                        >
                            {{ effectiveStyle === 'pilot' ? 'Пилот' : 'ТВ' }}
                        </button>
                        <!-- Live FOV while the cockpit is on screen (the pre-start
                             dialog shows the TV camera). After a mouse drag focus
                             returns to the game, or the arrow keys would move the
                             slider (shouldCaptureGameKey skips inputs). The volume
                             and „Графика“ give it back too. -->
                        <label
                            v-if="cockpitView && gameApi.onboardFov"
                            class="flex items-center gap-1.5 px-1 text-[11px] text-zinc-400"
                            title="Зрително поле в кокпита"
                        >
                            <span class="font-display font-bold tabular-nums text-zinc-200" aria-hidden="true">{{ onboardFovValue }}°</span>
                            <input
                                type="range"
                                :min="ONBOARD_FOV_MIN"
                                :max="ONBOARD_FOV_MAX"
                                step="1"
                                class="h-1 w-16 cursor-pointer accent-[#e10600]"
                                :value="onboardFovValue"
                                aria-label="Зрително поле"
                                :aria-valuetext="`${onboardFovValue} градуса`"
                                @input="setOnboardFov(Number($event.target.value))"
                                @pointerup="$event.target.blur()"
                            />
                        </label>
                        <button
                            type="button"
                            class="rounded px-2 py-1 text-[11px] transition hover:bg-white/10"
                            :aria-pressed="String(settings.muted === true)"
                            :aria-label="settings.muted ? 'Пусни звука' : 'Заглуши звука'"
                            title="Звук (M)"
                            @click="toggleMuted"
                        >
                            <GameIcon :name="settings.muted ? 'sound-off' : 'sound-on'" class="h-4 w-4" />
                        </button>
                        <input
                            type="range"
                            min="0"
                            max="1"
                            step="0.05"
                            class="h-1 w-16 cursor-pointer"
                            :class="settings.muted ? 'accent-zinc-500 opacity-60' : 'accent-[#e10600]'"
                            :value="settings.muted ? 0 : (settings.volume ?? 0.8)"
                            aria-label="Сила на звука"
                            :aria-valuetext="settings.muted ? 'Без звук' : undefined"
                            @input="setVolume(Number($event.target.value))"
                            @pointerup="$event.target.blur()"
                        />
                        <label class="flex items-center gap-1 text-[11px] text-zinc-400">
                            <span class="sr-only">Графика</span>
                            <select
                                :value="settings.quality"
                                class="rounded border-0 bg-zinc-900/80 py-1 pl-2 pr-6 text-[11px] font-semibold text-zinc-200 focus:ring-1 focus:ring-[#e10600]"
                                aria-label="Графика"
                                @change="setQualityPreset($event.target.value); $event.target.blur()"
                            >
                                <option v-for="opt in QUALITY_OPTIONS" :key="opt.v" :value="opt.v">{{ opt.l }}</option>
                            </select>
                        </label>
                        <button
                            type="button"
                            class="rounded px-2 py-1 text-[11px] font-semibold uppercase tracking-wider transition"
                            :class="settings.motionBlur ? 'bg-white/15 text-white' : 'text-zinc-400 hover:text-white'"
                            :aria-pressed="String(settings.motionBlur)"
                            title="Размазване при скорост"
                            @click="toggleMotionBlur"
                        >
                            Размазване
                        </button>
                        <button
                            type="button"
                            class="rounded px-2 py-1 text-[11px] font-semibold uppercase tracking-wider transition"
                            :class="settings.radioVoice ? 'bg-white/15 text-white' : 'text-zinc-400 hover:text-white'"
                            :aria-pressed="String(settings.radioVoice)"
                            title="Глас по радиото"
                            @click="toggleRadioVoice"
                        >
                            Радио
                        </button>
                        <button
                            type="button"
                            class="rounded px-2 py-1 text-[11px] font-semibold uppercase tracking-wider transition"
                            :class="settings.compactHud ? 'bg-white/15 text-white' : 'text-zinc-400 hover:text-white'"
                            :aria-pressed="String(settings.compactHud)"
                            title="Компактно табло"
                            @click="settings.compactHud = !settings.compactHud"
                        >
                            Табло
                        </button>
                        <button
                            v-if="gameApi.photo"
                            type="button"
                            class="rounded px-2 py-1 text-[11px] transition hover:bg-white/10 disabled:opacity-50"
                            aria-label="Снимка на кадъра"
                            title="Снимка"
                            :disabled="capturing"
                            @click="takePhoto"
                        >
                            <GameIcon name="photo" class="h-4 w-4" />
                        </button>
                        <!-- Admins only: 9:16 / 4:5 footage for ads (also K). -->
                        <button
                            v-if="captureAllowed"
                            type="button"
                            class="rounded px-2 py-1 text-[11px] font-semibold text-zinc-300 transition hover:bg-white/10 hover:text-white"
                            title="Кадър за реклама (K)"
                            @click="enterCapture"
                        >
                            <span aria-hidden="true">🎬</span> Кадър за реклама
                        </button>
                    </div>
                </div>

                <!-- Телефон: ляв палец завива, десният държи газ/спирачка.
                     Накланянето може да замести само волана. Контролите се
                     крият в ТВ реплей. -->
                <div
                    v-if="isMobile && mobileDriving && !replaying && !capture"
                    class="mobile-controls pointer-events-none absolute inset-x-0 bottom-0 z-20 select-none"
                >
                    <div class="flex items-end justify-between gap-4">
                        <!-- Накланяне: рекалибриране на центъра. -->
                        <button
                            v-if="controlMode === 'tilt'"
                            type="button"
                            class="mobile-recenter pointer-events-auto touch-none rounded-xl border border-white/15 bg-black/70 px-4 text-xs font-bold uppercase tracking-wider text-zinc-100 active:bg-black/90"
                            aria-label="Центрирай волана към текущия наклон"
                            @pointerdown.prevent="recenterTilt"
                            @contextmenu.prevent
                        >
                            <span aria-hidden="true">⌖</span> Центрирай
                        </button>
                        <!-- Steering zone under the left thumb (W1.10): one captured
                             element, so a thumb rolled across the centre switches
                             sides at once. The page's safety net finds it as
                             data-touch-control="steer". -->
                        <GameSteerPad
                            v-else
                            :value="steerPadValue"
                            :rotated="forcedLandscape"
                            @press="pressSteer"
                            @move="moveSteer"
                            @release="releaseSteer"
                        />
                        <!-- The phone's first-run hints, between the thumbs (see the
                             desktop slot above the pedals), on the row's bottom line:
                             centred in it, the box began right where the closer chase
                             camera (W1.1) puts the rear tyres (W1 lens). -->
                        <GameCoachHint
                            class="min-w-0 flex-1"
                            compact
                            :text="coachHint?.text ?? ''"
                            :screen-reader-only="recoverHintInOverlay"
                        />
                        <!-- Автоматична газ: остава само спирачката, двойно широка;
                             „Газ: авто“ е надпис, не бутон. It sits above the brake, not
                             beside it: beside, it took a third of the hint's slot and a
                             640 px phone's hint grew 5 lines tall, into the car. -->
                        <div class="relative flex items-end gap-2" role="group" aria-label="Педали">
                            <span
                                v-if="autoThrottleActive"
                                class="absolute bottom-full right-0 mb-1.5 whitespace-nowrap rounded-full border border-emerald-300/40 bg-black/65 px-2.5 py-1 text-[11px] font-bold uppercase tracking-wider text-emerald-200"
                            >
                                Газ: авто
                            </span>
                            <button
                                type="button"
                                class="mobile-pedal-button pointer-events-auto touch-none rounded-2xl border border-red-300/35 bg-red-950/75 text-sm font-black uppercase tracking-wider text-red-50 active:border-red-200 active:bg-red-700/80"
                                :class="{ 'mobile-pedal-wide': autoThrottleActive }"
                                aria-label="Спирачка"
                                data-touch-control="brake"
                                @pointerdown.prevent="holdTouchControl($event, 'brake')"
                                @pointerup.prevent="releaseTouchControl($event, 'brake')"
                                @pointerleave.prevent="releaseTouchControl($event, 'brake')"
                                @pointercancel.prevent="releaseTouchControl($event, 'brake')"
                                @lostpointercapture="releaseTouchControl($event, 'brake')"
                                @dragstart.prevent
                                @contextmenu.prevent
                            >
                                Спирачка
                            </button>
                            <button
                                v-if="!autoThrottleActive"
                                type="button"
                                class="mobile-pedal-button pointer-events-auto touch-none rounded-2xl border border-emerald-300/35 bg-emerald-950/75 text-sm font-black uppercase tracking-wider text-emerald-50 active:border-emerald-200 active:bg-emerald-700/80"
                                aria-label="Газ"
                                data-touch-control="throttle"
                                @pointerdown.prevent="holdTouchControl($event, 'throttle')"
                                @pointerup.prevent="releaseTouchControl($event, 'throttle')"
                                @pointerleave.prevent="releaseTouchControl($event, 'throttle')"
                                @pointercancel.prevent="releaseTouchControl($event, 'throttle')"
                                @lostpointercapture="releaseTouchControl($event, 'throttle')"
                                @dragstart.prevent
                                @contextmenu.prevent
                            >
                                Газ
                            </button>
                        </div>
                    </div>
                    <p v-if="tiltError" class="mt-2 text-center text-[11px] font-semibold text-amber-400">
                        Накланянето не е достъпно — включихме екранните бутони.
                    </p>
                </div>

                <!-- ── Преди старта: избор на трансмисия + управление ────── -->
                <Teleport to="body">
                    <!-- Без leave transition: състезанието тръгва в същия кадър
                         и модалът не трябва да остава върху активния canvas. -->
                    <!-- Desktop: a light scrim without blur, so the attract demo behind
                         it (the TV cameras on the car) is seen; phones skip the demo
                         and keep the dark one (W1.14). -->
                    <template v-if="preStart">
                        <div
                            class="game-dialog-layer fixed inset-0 z-[100] flex items-center justify-center overflow-hidden p-2 sm:p-4"
                            :class="[{ 'forced-landscape': forcedLandscape }, isMobile ? 'bg-black/65 backdrop-blur-sm' : 'bg-black/30']"
                        >
                            <div
                                ref="preStartDialog"
                                tabindex="-1"
                                class="game-dialog-panel prestart-panel flex max-h-[calc(100dvh-1rem)] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-white/10 bg-zinc-900/95 shadow-2xl outline-none sm:max-h-[calc(100dvh-2rem)]"
                                role="dialog"
                                aria-modal="true"
                                aria-labelledby="prestart-title"
                            >
                                <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-6">
                            <!-- Зареждащ екран: очертанието на пистата се дорисува с
                                 реалния прогрес (байтове), не с фалшив таймер. -->
                            <div class="prestart-heading flex items-center gap-4 border-b border-white/10 pb-5">
                                <svg
                                    v-if="outlineSvg"
                                    viewBox="-6 -6 112 112"
                                    class="h-20 w-20 shrink-0 sm:h-24 sm:w-24"
                                    aria-hidden="true"
                                >
                                    <path :d="outlineSvg" fill="none" stroke="rgba(255,255,255,0.12)" stroke-width="4" stroke-linejoin="round" />
                                    <path
                                        :d="outlineSvg"
                                        fill="none"
                                        stroke="#e10600"
                                        stroke-width="4"
                                        stroke-linejoin="round"
                                        stroke-linecap="round"
                                        pathLength="1"
                                        stroke-dasharray="1"
                                        :stroke-dashoffset="loading ? 1 - loadBar.scale : 0"
                                        class="outline-draw"
                                    />
                                </svg>
                                <div class="min-w-0 flex-1">
                                    <p class="mb-1.5 text-[10px] font-bold uppercase tracking-[0.22em] text-red-400">На стартовата решетка</p>
                                    <h2 id="prestart-title" class="font-display text-lg font-black uppercase tracking-wider text-zinc-100">
                                        {{ trackNameBg(selectedTrack) }}
                                    </h2>
                                    <p class="mt-0.5 text-xs text-zinc-500">
                                        {{ rivals === 'race'
                                            ? prestartRaceLine(raceChoice)
                                            : rivalInfo
                                                ? `Дуел с ${rivalInfo.name} · тръгваш от последната права`
                                                : 'Сам на пистата · тръгваш от последната права' }}
                                    </p>
                                    <div class="prestart-meta mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-zinc-500">
                                        <span><span class="font-display font-bold tabular-nums text-zinc-300">{{ bgKilometres(selectedTrack.length) }}</span> км</span>
                                        <span v-if="userBests.lap_ms !== null">
                                            Личен рекорд <span class="font-display font-bold tabular-nums text-emerald-300">{{ formatMs(userBests.lap_ms) }}</span>
                                        </span>
                                        <span v-if="bests.lap_ms !== null">
                                            Рекорд <span class="font-display font-bold tabular-nums text-fuchsia-300">{{ formatMs(bests.lap_ms) }}</span>
                                        </span>
                                    </div>
                                </div>
                            </div>


                            <!--
                                The first run (firstRun.js isFirstRun): one question on a
                                phone, the keys on a desktop, the goal and „Карай“. The
                                rest waits under „⚙ Още настройки“.
                            -->
                            <!-- A phone held sideways (max-height 500px): the tile and
                                 the km line go, and the question and its aids sit side
                                 by side, so the aids are above the card's fold (W1 lens:
                                 at 667×375 all of them were 288 px below it). -->
                            <div v-if="compactPreStart" class="prestart-compact mt-5 space-y-4">
                                <div v-if="isMobile" class="prestart-first" role="group" aria-labelledby="prestart-question">
                                    <div>
                                        <p id="prestart-question" class="mb-2 text-sm font-bold text-zinc-100">Как ще завиваш?</p>
                                        <div class="grid grid-cols-2 gap-2">
                                            <button
                                                v-for="opt in [
                                                    { v: 'buttons', l: 'Бутони', h: 'Левият палец завива' },
                                                    { v: 'tilt', l: 'Накланяне', h: 'Телефонът е воланът' },
                                                ]"
                                                :key="opt.v"
                                                type="button"
                                                class="min-h-11 rounded-lg border p-3 text-left transition"
                                                :class="controlMode === opt.v ? 'border-[#e10600] bg-[#e10600]/10' : 'border-zinc-700 hover:border-zinc-500'"
                                                :aria-pressed="String(controlMode === opt.v)"
                                                @click="selectControlMode(opt.v)"
                                            >
                                                <div class="text-sm font-bold text-zinc-100">{{ opt.l }}</div>
                                                <div class="mt-0.5 text-[11px] text-zinc-400">{{ opt.h }}</div>
                                            </button>
                                        </div>
                                    </div>
                                    <div class="prestart-aids">
                                        <p v-if="autoThrottleOn" class="mt-2 text-xs leading-relaxed text-zinc-300">
                                            Газта е автоматична — ти завиваш и спираш. Изключва се от ⚙.
                                        </p>
                                        <!-- After „Карай“ a portrait browser turns the stage sideways
                                             (iPhone and in-app browsers cannot lock the orientation).
                                             Said only to a phone held upright (CSS: landscape hides it). -->
                                        <p class="prestart-turn mt-2 text-xs leading-relaxed text-zinc-300">
                                            ↻ След „Карай“ обърни телефона хоризонтално.
                                        </p>
                                    </div>
                                </div>
                                <div v-else class="flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-zinc-300">
                                    <span><kbd class="rounded bg-zinc-800 px-1.5 py-0.5">↑</kbd> газ</span>
                                    <span><kbd class="rounded bg-zinc-800 px-1.5 py-0.5">↓</kbd> / <kbd class="rounded bg-zinc-800 px-1.5 py-0.5">Space</kbd> спирачка</span>
                                    <span><kbd class="rounded bg-zinc-800 px-1.5 py-0.5">←</kbd> <kbd class="rounded bg-zinc-800 px-1.5 py-0.5">→</kbd> завиване</span>
                                    <span><kbd class="rounded bg-zinc-800 px-1.5 py-0.5">R</kbd> рестарт</span>
                                </div>
                                <!-- The photosensitivity notice (LD-A40 item 8, AD l.2462–2463; worded by the lead at INT-b): an
                                     instruction, not a promise, where a first run meets the toggle (folded under ⚙). -->
                                <p v-if="flickerSafeShown" class="text-xs leading-relaxed text-zinc-300">
                                    В играта има бързо мигащи светлини. Ако ти пречат, включи „Без мигащи ефекти“ от ⚙.
                                </p>
                                <p v-if="freeTrackPromise(selectedTrack)" class="text-xs leading-relaxed text-emerald-300/90">
                                    {{ freeTrackPromise(selectedTrack) }}
                                </p>
                                <button
                                    type="button"
                                    class="-my-1 min-h-11 py-1 text-left text-sm font-semibold text-red-300 underline decoration-red-400/40 underline-offset-4 transition hover:text-red-200 disabled:cursor-not-allowed disabled:opacity-50"
                                    :disabled="rivals === 'solo' && rivalInfo !== null"
                                    @click="selectMode(rivals === 'race' ? 'solo' : 'race')"
                                >
                                    {{ rivals === 'race' ? 'Или: сам на пистата →' : `Или: състезание срещу ${RIVAL_COUNT} съперници →` }}
                                </button>
                                <!-- The full rule lives in the folded settings: a first race
                                     still starts knowing what costs time. -->
                                <p v-if="rivals === 'race'" class="text-xs leading-relaxed text-zinc-400">
                                    Наказание: +{{ RACE_PENALTY_SECONDS }}&nbsp;с за всеки срязан завой и за удар отзад.
                                </p>
                            </div>

                            <!-- The full settings; on the first run folded under „⚙ Още настройки“. -->
                            <GamePrestartSettings />

                                </div>

                                <!-- Отделен footer: primary CTA остава видим, докато
                                     настройките над него се скролват. -->
                                <div class="shrink-0 border-t border-white/10 bg-zinc-950/75 p-3 backdrop-blur sm:p-4">
                                    <!-- What the game did on its own (a rebuild, the lighter look), next to the CTA. -->
                                    <p
                                        v-if="recoveryNotice"
                                        class="mb-2 rounded-lg border border-amber-900/50 bg-amber-950/30 px-3 py-2 text-xs leading-relaxed text-amber-200"
                                        role="status"
                                    >
                                        {{ recoveryNotice }}
                                    </p>
                                    <!-- D7-16: an Android in-app browser (Instagram, Facebook,
                                         Telegram…) opens the same page in Chrome. -->
                                    <a
                                        v-if="chromeIntentUrl"
                                        :href="chromeIntentUrl"
                                        class="mb-2 flex min-h-11 items-center justify-between gap-3 rounded-lg border border-white/10 bg-zinc-900 px-3 text-xs text-zinc-300"
                                    >
                                        По-гладко е в Chrome
                                        <span class="font-bold text-red-300">Отвори в Chrome →</span>
                                    </a>
                                    <!-- A link (a promo, a Story) brought a first run straight to
                                         its track (D7-19): the same aids as the lobby's first
                                         run, and a word on walls where the track is a street,
                                         here beside the goal, where a phone held sideways sees
                                         it (W1 lens). Only what holds: the brake cannot reverse a
                                         car from rest, so the way out of a wall is the wall hint's
                                         (firstRun.js, W3.3), shown when it happens. -->
                                    <p id="prestart-goal" class="mb-3 text-xs leading-relaxed text-zinc-200">
                                        <span class="font-bold text-white">Цел:</span>
                                        {{ rivals === 'race'
                                            ? raceGoalLine(raceChoice)
                                            : rivalInfo
                                                ? `бий ${rivalInfo.name} — ${formatMs(rivalInfo.lapMs)}.`
                                                : 'мини линията и завърши една обиколка.' }}
                                        <span v-if="promoStreetFirstRun" class="text-zinc-300">Градска писта: стените са близо. Светне ли „СПИРАЙ“, спирай.</span>
                                    </p>
                                    <!-- Истински loading прогрес: болидът/средата по байтове. A
                                         phase without steps of its own (the shader warm-up) gets a
                                         label and a pulse, not 99 % for two thirds of the wait
                                         (step 6 r2). The transform and the pulse run on the
                                         compositor: they move while a phase holds the main thread. -->
                                    <div v-if="loading" class="mb-3">
                                        <div class="h-1.5 overflow-hidden rounded-full bg-zinc-800">
                                            <div
                                                class="h-full origin-left rounded-full transition-all duration-200"
                                                :class="loadBar.indeterminate ? 'bg-[#e10600]/70 motion-safe:animate-pulse' : 'bg-[#e10600]'"
                                                :style="{ transform: `scaleX(${loadBar.scale})` }"
                                            ></div>
                                        </div>
                                        <div class="mt-1.5 text-center text-[11px] text-zinc-500" role="status">
                                            {{ loadBar.indeterminate ? 'Подготвяме графиката…' : `Зареждане… ${Math.round(loadBar.scale * 100)}%` }}
                                        </div>
                                    </div>
                                    <div class="flex gap-2">
                                        <button
                                            ref="preStartCancel"
                                            type="button"
                                            class="rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-3 text-sm font-bold text-zinc-200 transition hover:border-zinc-500 hover:bg-zinc-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                                            @click="quit"
                                        >
                                            Отказ
                                        </button>
                                        <!-- Sound before the first „Карай“ (W1.15): start() asks
                                             iOS for a 'playback' session, which ignores the
                                             silent switch, unless the game is muted first. -->
                                        <button
                                            type="button"
                                            class="min-w-11 rounded-xl border border-zinc-700 bg-zinc-900 px-3 text-zinc-200 transition hover:border-zinc-500 hover:bg-zinc-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                                            :aria-pressed="String(settings.muted === true)"
                                            :aria-label="settings.muted ? 'Пусни звука' : 'Заглуши звука'"
                                            :title="settings.muted ? 'Без звук' : 'Със звук'"
                                            @click="toggleMuted"
                                        >
                                            <GameIcon :name="settings.muted ? 'sound-off' : 'sound-on'" class="h-5 w-5" />
                                        </button>
                                        <button
                                            ref="preStartCta"
                                            type="button"
                                            class="min-w-0 flex-1 rounded-xl bg-[#e10600] px-4 py-3 text-sm font-black uppercase tracking-wider text-white shadow-lg shadow-red-950/40 transition hover:bg-[#ff0800] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:cursor-wait disabled:opacity-60"
                                            aria-describedby="prestart-goal"
                                            :disabled="loading"
                                            @click="beginLap"
                                        >
                                            {{ loading ? 'Зареждане…' : 'Карай' }}
                                        </button>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </template>
                </Teleport>

                <!-- ── Стартова процедура: петте светлини (състезание) ───── -->
                <Transition name="fade">
                    <div
                        v-if="launchLights !== null && !capture"
                        class="pointer-events-none absolute inset-x-0 z-30 flex justify-center"
                        :class="isMobile ? 'top-24' : 'top-[7.5rem]'"
                        aria-hidden="true"
                    >
                        <div class="flex gap-2.5 rounded-xl bg-black/70 px-5 py-3.5 backdrop-blur-sm">
                            <span
                                v-for="n in 5"
                                :key="n"
                                class="h-5 w-5 rounded-full transition-colors duration-150"
                                :class="n <= launchLights
                                    ? 'bg-red-500 shadow-[0_0_14px_rgba(239,68,68,0.9)]'
                                    : 'bg-zinc-800'"
                            ></span>
                        </div>
                    </div>
                </Transition>

                <HudCell>
                <!-- ── ТВ повторение: скорост / камера / скръбър / клип ──── -->
                <Transition name="fade">
                    <div
                        v-if="replaying && !capture"
                        class="absolute inset-x-0 bottom-0 z-30 flex justify-center px-4 pb-6"
                        style="padding-bottom: calc(1.5rem + var(--safe-bottom, env(safe-area-inset-bottom, 0px)))"
                    >
                        <div class="w-full max-w-xl rounded-xl border border-zinc-700/70 bg-black/65 p-3 backdrop-blur-sm" role="group" aria-label="Повторение">
                            <!-- Скръбър със секторни тикове (само ако Game умее seek) -->
                            <div v-if="gameApi.replaySeek" class="relative mb-2 px-1">
                                <div class="pointer-events-none absolute inset-x-1 top-1/2 h-0 -translate-y-1/2">
                                    <span
                                        v-for="(tick, i) in replaySectorTicks"
                                        :key="i"
                                        class="absolute top-[-6px] h-3 w-px bg-zinc-400"
                                        :style="{ left: `${tick * 100}%` }"
                                    ></span>
                                </div>
                                <input
                                    type="range"
                                    min="0"
                                    max="1000"
                                    step="1"
                                    class="relative h-1 min-h-11 w-full cursor-pointer accent-[#e10600]"
                                    :value="Math.round((replayProgress ?? 0) * 1000)"
                                    aria-label="Позиция в повторението"
                                    @input="seekReplay(Number($event.target.value) / 1000)"
                                />
                            </div>
                            <div class="flex flex-wrap items-center justify-center gap-2">
                                <div v-if="gameApi.replaySpeed" class="flex gap-1" role="group" aria-label="Скорост на повторението">
                                    <button
                                        v-for="speed in REPLAY_SPEEDS"
                                        :key="speed"
                                        type="button"
                                        class="min-h-11 rounded px-2 py-1 font-display text-xs font-bold tabular-nums transition"
                                        :class="replaySpeed === speed ? 'bg-white/20 text-white' : 'text-zinc-400 hover:text-white'"
                                        :aria-pressed="String(replaySpeed === speed)"
                                        :aria-label="speed ? null : 'Пауза на повторението'"
                                        @click="setReplaySpeed(speed)"
                                    >
                                        <template v-if="speed">{{ String(speed).replace('.', ',') }}×</template>
                                        <GameIcon v-else name="pause" class="h-4 w-4" />
                                    </button>
                                </div>
                                <div v-if="gameApi.replayCamera" class="flex gap-1" role="group" aria-label="Камера на повторението">
                                    <button
                                        v-for="cam in replayCameras"
                                        :key="cam.v"
                                        type="button"
                                        class="min-h-11 rounded px-2 py-1 text-[11px] font-semibold uppercase tracking-wider transition"
                                        :class="replayCamera === cam.v ? 'bg-white/20 text-white' : 'text-zinc-400 hover:text-white'"
                                        :aria-pressed="String(replayCamera === cam.v)"
                                        @click="setReplayCamera(cam.v)"
                                    >
                                        {{ cam.l }}
                                    </button>
                                </div>
                                <!-- The photo on every device (W4.9): pause the replay, then shoot. -->
                                <button
                                    v-if="gameApi.photo"
                                    type="button"
                                    class="min-h-11 rounded px-2 py-1 text-zinc-300 transition hover:text-white disabled:opacity-50"
                                    aria-label="Снимка на кадъра"
                                    title="Снимка"
                                    :disabled="capturing"
                                    @click="takePhoto"
                                >
                                    <GameIcon name="photo" class="h-4 w-4" />
                                </button>
                                <!-- The clip records for 12 s, longer than a tap lets a page
                                     share: the finished clip waits behind „Сподели клипа“,
                                     whose own tap shares it (W1.14). -->
                                <button
                                    v-if="gameApi.clip"
                                    type="button"
                                    class="inline-flex min-h-11 items-center gap-1 rounded px-2 py-1 text-[11px] font-semibold uppercase tracking-wider transition hover:text-white disabled:opacity-50"
                                    :class="clipBlob ? 'bg-white/20 text-white' : 'text-zinc-300'"
                                    :disabled="capturing"
                                    :aria-label="clipBlob ? 'Сподели клипа' : 'Запиши 12-секунден клип'"
                                    @click="clipBlob ? shareClip() : recordClip()"
                                >
                                    <GameIcon :name="clipBlob ? 'share' : 'camera'" class="h-4 w-4" />
                                    {{ capturing ? 'Записва…' : clipBlob ? 'Сподели клипа' : 'Клип' }}
                                </button>
                                <button
                                    type="button"
                                    class="min-h-11 rounded-full border border-zinc-600 bg-black/60 px-4 py-1.5 text-sm font-semibold text-zinc-100 transition hover:bg-black/80"
                                    :class="hasReplayControls ? '' : 'px-5 py-2.5'"
                                    @click="stopReplay"
                                >
                                    ■ Спри повторението
                                </button>
                            </div>
                        </div>
                    </div>
                </Transition>

                <!-- ── Връщане на пистата: брояч 3-2-1 ──────────────────── -->
                <!-- Скрит по време на стартовата процедура: телеметрията
                     замръзва при отброяването и старият флаг би висял отгоре. -->
                <Transition name="fade">
                    <div
                        v-if="telemetry.recovering && launchLights === null && !capture"
                        class="pointer-events-none absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-black/45"
                        aria-hidden="true"
                    >
                        <div class="text-xs font-bold uppercase tracking-[0.3em] text-amber-300">
                            Връщане на пистата
                        </div>
                        <div
                            :key="telemetry.recoverCount"
                            class="gear-pop font-display text-8xl font-black tabular-nums text-white drop-shadow-[0_2px_12px_rgba(0,0,0,0.9)]"
                        >
                            {{ telemetry.recoverCount }}
                        </div>
                        <!-- The one-time recover hint, under the count (the coach-hint
                             slot announces it; this copy is only seen). -->
                        <p
                            v-if="recoverHintInOverlay"
                            class="mx-4 max-w-[min(26rem,calc(100%-2rem))] rounded-xl border border-white/15 bg-black/80 px-4 py-2.5 text-center text-sm font-semibold leading-snug text-white shadow-xl"
                        >
                            <span class="mr-1.5 text-[10px] font-bold uppercase tracking-widest text-amber-300">Съвет</span>{{ coachHint.text }}
                        </p>
                    </div>
                </Transition>

                </HudCell>

                <!-- „Продължи“: 3-2-1 while the sim stays paused (W1.11). -->
                <div
                    v-if="resumeCount > 0"
                    class="pointer-events-none absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-black/45"
                    aria-hidden="true"
                >
                    <div class="text-xs font-bold uppercase tracking-[0.3em] text-amber-300">
                        Продължаваме
                    </div>
                    <div
                        :key="resumeCount"
                        class="gear-pop font-display text-8xl font-black tabular-nums text-white drop-shadow-[0_2px_12px_rgba(0,0,0,0.9)]"
                    >
                        {{ resumeCount }}
                    </div>
                </div>

                <!-- A short word from the page: R held in a race, a clip the
                     browser would not record. -->
                <p
                    v-if="stageNote"
                    role="status"
                    class="pointer-events-none absolute inset-x-0 bottom-28 z-30 mx-auto w-max max-w-[calc(100%-2rem)] rounded-full bg-black/80 px-4 py-2 text-center text-sm font-semibold text-white"
                >
                    {{ stageNote }}
                    <a
                        v-if="stageNoteChrome && chromeIntentUrl"
                        :href="chromeIntentUrl"
                        class="pointer-events-auto ml-1 whitespace-nowrap font-bold text-red-300 underline underline-offset-2"
                    >Отвори в Chrome →</a>
                </p>

                <!-- ── Pause sheet (W1.11): every device, every way in (⏸, P/Esc,
                     leaving fullscreen, an interruption). Its own chunk, fetched
                     after „Карай“. -->
                <GamePauseSheet v-if="lazyPartsWanted" />

                <!-- The podium and the solo result: their own chunks, fetched after
                     „Карай“ (step 7 W1, critic C3). Teleported to <body>. -->
                <GamePodiumDialog v-if="lazyPartsWanted" />
                <GameResultDialog v-if="lazyPartsWanted" />
            </div>
        </div>
        </GameStage>
    </PublicLayout>
</template>

<style scoped>
/* Игровата сцена излиза от max-width/padding-а на PublicLayout, но остава
   точно между sticky header-а и долния ръб на viewport-а. Immersive mode is
   fixed to the viewport instead. */
.game-stage:not(.game-stage-mobile):not(.game-stage-immersive) {
    width: 100vw;
    margin-left: calc(50% - 50vw);
}

/* Desktop immersive: the whole viewport, above the sticky header (z-30).
   Scoped CSS rather than utilities: Tailwind emits .relative after .fixed,
   so a position utility left on the element would win the tie and drop the
   stage back into <main>'s flow. */
.game-stage-immersive {
    position: fixed;
    inset: 0;
    z-index: 40;
}

/* Плътен контраст и обща рамка върху слънце, асфалт и нощна сцена. */
.instrument-panel {
    background: linear-gradient(135deg, rgba(20, 24, 29, 0.96), rgba(8, 11, 15, 0.9));
    box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.1), 0 6px 24px rgba(0, 0, 0, 0.16);
}

.timing-panel {
    min-width: 11rem;
}

.speed-panel {
    min-width: 15rem;
}

.speed-readout {
    min-width: 3.1ch;
}

.gear-cell {
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 5px;
    background: rgba(255, 255, 255, 0.04);
}

.race-tower-player {
    margin-inline: -0.4rem;
    padding-inline: 0.4rem;
    background: linear-gradient(90deg, rgba(225, 6, 0, 0.3), rgba(225, 6, 0, 0.06));
    box-shadow: inset 2px 0 #e10600;
}

.game-toolbar > [role='group'],
.game-toolbar > div:not([role='group']) > button {
    background-color: rgba(12, 16, 21, 0.9);
    box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12);
}

.game-toolbar > div:not([role='group']) > button:hover {
    background-color: rgba(35, 40, 47, 0.97);
}

.game-stage-mobile .timing-panel,
.game-stage-mobile .speed-panel {
    min-width: 0;
}

.prestart-panel {
    background: linear-gradient(145deg, #1c1e22, #101216 65%);
    border-top: 2px solid #e10600;
}

.prestart-heading svg {
    padding: 0.5rem;
    border: 1px solid rgba(255, 255, 255, 0.07);
    border-radius: 8px;
    background: linear-gradient(145deg, rgba(225, 6, 0, 0.09), rgba(255, 255, 255, 0.02));
}

/* „Обърни телефона хоризонтално“ is for a phone held upright only. */
@media (orientation: landscape) {
    .prestart-turn {
        display: none;
    }
}

/* A phone held sideways: the first-run card's scroll area is 230–267 px,
   and the heading alone took most of it, so every first-run aid sat below
   the fold with no cue to scroll (W1 lens). The tile and the km/PB line go
   (the footer's bar shows the loading), the heading tightens, and the
   question sits beside its aids. As GameLobbyHero's (W1.16). */
@media (orientation: landscape) and (max-height: 500px) {
    .prestart-heading {
        padding-bottom: 0.625rem;
    }

    .prestart-heading svg,
    .prestart-meta {
        display: none;
    }

    .prestart-compact {
        margin-top: 0.75rem;
    }

    .prestart-compact > :not([hidden]) ~ :not([hidden]) {
        margin-top: 0.75rem;
    }

    .prestart-first {
        display: grid;
        grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);
        align-items: start;
        gap: 0.75rem;
    }

    .prestart-aids > :first-child {
        margin-top: 0;
    }
}

/* Каталогът използва реалния силует и авторския look preset на всяка писта. */
.track-card {
    background:
        radial-gradient(circle at 82% 10%, var(--track-glow), transparent 43%),
        linear-gradient(145deg, var(--track-sky), var(--track-ground) 72%);
    box-shadow: 0 14px 36px rgba(0, 0, 0, 0.2);
}

.track-card::after {
    position: absolute;
    inset: 0;
    z-index: -1;
    border-radius: inherit;
    background: linear-gradient(115deg, rgba(255, 255, 255, 0.06), transparent 34%);
    content: '';
    pointer-events: none;
}

.track-card:hover,
.track-card:focus-within {
    border-color: color-mix(in srgb, var(--track-accent) 62%, transparent);
    box-shadow: 0 20px 48px rgba(0, 0, 0, 0.36), 0 0 32px var(--track-glow);
    transform: translateY(-3px);
}

/* HUD е закотвен към safe-area, а при нисък viewport вторичната телеметрия
   отстъпва, за да останат пистата, таймерът и скоростта четими. */
.game-toolbar {
    top: clamp(0.75rem, 2vw, 1.5rem);
    right: clamp(0.75rem, 2vw, 1.5rem);
}

.game-stage-mobile .game-toolbar {
    top: max(0.75rem, var(--safe-top, env(safe-area-inset-top, 0px)));
    right: max(0.75rem, var(--safe-right, env(safe-area-inset-right, 0px)));
}

.game-stage-mobile .hud-timing {
    top: max(0.75rem, var(--safe-top, env(safe-area-inset-top, 0px))) !important;
    left: max(0.75rem, var(--safe-left, env(safe-area-inset-left, 0px))) !important;
}

.game-stage-mobile .hud-speed {
    right: max(0.75rem, var(--safe-right, env(safe-area-inset-right, 0px))) !important;
}

/* Phones: no backdrop-filter on the HUD and buttons, in either camera. Each
   such chip over a canvas redrawn every frame costs a copy of the backdrop and
   a blur pass per frame, exactly on the GPU-bound phones. Their backgrounds
   are 50-90% black anyway, so the blur barely shows. */
.game-stage-mobile .backdrop-blur-sm {
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
}

/* The tinted chips (duel, slipstream, inactive "Изпреварване") are a 0-25%
   tint: without the blur their small text sits bare over sky, grass or sand.
   A black background-image layer paints over the tint and under the text, so
   the hue stays while the backdrop behind the text drops to the black chips'. */
.game-stage-mobile .hud-tint {
    background-image: linear-gradient(rgba(0, 0, 0, 0.45), rgba(0, 0, 0, 0.45));
}

@media (orientation: landscape) {
    .game-stage-mobile .hud-timing {
        /* Оставя 12 px пред центрираната миникарта (72 px), включително
           когато прорезът на телефона измества левия край на HUD-а. */
        max-width: min(20rem, calc(50vw - 3rem - max(0.75rem, var(--safe-left, env(safe-area-inset-left, 0px)))));
    }

    .game-stage-mobile .timing-panel {
        overflow-wrap: anywhere;
    }
}

.mobile-controls {
    padding-top: 0.75rem;
    padding-right: max(1rem, var(--safe-right, env(safe-area-inset-right, 0px)));
    padding-bottom: max(0.75rem, var(--safe-bottom, env(safe-area-inset-bottom, 0px)));
    padding-left: max(1rem, var(--safe-left, env(safe-area-inset-left, 0px)));
}

.mobile-pedal-button {
    height: clamp(3.75rem, 20dvh, 5rem);
}

.mobile-pedal-button {
    width: clamp(4.75rem, 14vw, 6.75rem);
}

.mobile-recenter {
    min-height: clamp(3.75rem, 20dvh, 5rem);
}

@media (orientation: landscape) and (max-height: 360px) {
    .mobile-controls {
        padding-top: 0.5rem;
        padding-bottom: max(0.5rem, var(--safe-bottom, env(safe-area-inset-bottom, 0px)));
    }

    .mobile-pedal-button,
    .mobile-recenter {
        height: 3.5rem;
        min-height: 3.5rem;
    }
}

@media (max-height: 620px) {
    .game-hud .hud-secondary {
        display: none;
    }
}

/* Портретната подредба е за сцената преди „Карай"; завъртяната сцена е
   пейзажна по съдържание и ползва пейзажните правила по-долу. */
@media (max-width: 640px) and (orientation: portrait) {
    .game-stage-mobile:not(.game-stage-forced) .hud-timing {
        max-width: calc(100vw - 12.5rem);
    }

    .game-stage-mobile:not(.game-stage-forced) .hud-timing > div:first-child {
        max-width: 100%;
    }

    .game-stage-mobile:not(.game-stage-forced) .hud-minimap {
        top: 5rem !important;
        right: max(0.75rem, var(--safe-right, env(safe-area-inset-right, 0px))) !important;
        left: auto !important;
        transform: none !important;
    }

    .game-stage-mobile:not(.game-stage-forced) .hud-speed {
        top: 10.25rem !important;
    }
}

/* Страните на слоя не са страните на екрана: лявата е горната (прорезът),
   горната е дясната и т.н. — отстъпите се преназначават. The dialog layers'
   own pair is in the unscoped block below. */
.game-stage-mobile {
    --safe-top: env(safe-area-inset-top, 0px);
    --safe-right: env(safe-area-inset-right, 0px);
    --safe-bottom: env(safe-area-inset-bottom, 0px);
    --safe-left: env(safe-area-inset-left, 0px);
}

.game-stage-forced {
    --safe-top: env(safe-area-inset-right, 0px);
    --safe-right: env(safe-area-inset-bottom, 0px);
    --safe-bottom: env(safe-area-inset-left, 0px);
    --safe-left: env(safe-area-inset-top, 0px);
}

/* vw/vh се отнасят до портретния viewport — в слоя ширината е vh, а
   височината е vw. Същите мерки като в истинския пейзаж. */
.game-stage-forced .hud-timing {
    max-width: min(20rem, calc(50vh - 3rem - max(0.75rem, var(--safe-left))));
    max-width: min(20rem, calc(50dvh - 3rem - max(0.75rem, var(--safe-left))));
}

.game-stage-forced .timing-panel {
    overflow-wrap: anywhere;
}

.game-stage-forced .mobile-pedal-button {
    height: clamp(3.75rem, 20vw, 5rem);
    height: clamp(3.75rem, 20dvw, 5rem);
}

.game-stage-forced .mobile-pedal-button {
    width: clamp(4.75rem, 14vh, 6.75rem);
    width: clamp(4.75rem, 14dvh, 6.75rem);
}

.game-stage-forced .mobile-recenter {
    min-height: clamp(3.75rem, 20vw, 5rem);
    min-height: clamp(3.75rem, 20dvw, 5rem);
}

/* Automatic throttle: the brake alone, twice the pedal's width. After the
   forced-landscape pedal rule, which it must beat there too. */
.mobile-pedal-wide {
    width: clamp(9.5rem, 28vw, 13.5rem);
}

.game-stage-forced .mobile-pedal-wide {
    width: clamp(9.5rem, 28vh, 13.5rem);
    width: clamp(9.5rem, 28dvh, 13.5rem);
}

/* Пейзажният (max-height: 360px) и (max-height: 620px) по „височината" на
   слоя — тя е ширината на viewport-а. */
@media (max-width: 360px) {
    .game-stage-forced .mobile-controls {
        padding-top: 0.5rem;
        padding-bottom: max(0.5rem, var(--safe-bottom));
    }

    .game-stage-forced .mobile-pedal-button,
    .game-stage-forced .mobile-recenter {
        height: 3.5rem;
        min-height: 3.5rem;
    }
}

@media (max-width: 620px) {
    .game-stage-forced .game-hud .hud-secondary {
        display: none;
    }
}

/* Предавката „подскача" при смяна — key-ът в шаблона рестартира анимацията. */
@keyframes gear-pop {
    0% {
        transform: scale(1.4);
    }
    100% {
        transform: scale(1);
    }
}

.gear-pop {
    animation: gear-pop 0.16s ease-out;
}

/* „СПИРАЙ“: pops in like the gear, glows like a brake light. */
.brake-cue {
    box-shadow: 0 0 28px rgba(225, 6, 0, 0.6), 0 6px 18px rgba(0, 0, 0, 0.45);
    animation: gear-pop 0.16s ease-out;
}

/* Сплитът светва за 300 ms при появяване (ре-key на чипа) — вместо
   TransitionGroup, чийто leave би оставил стария чип до новия в реда. */
@keyframes split-flash {
    0% {
        background-color: rgba(255, 255, 255, 0.85);
        transform: scale(1.08);
    }
    100% {
        background-color: rgba(0, 0, 0, 0.5);
        transform: scale(1);
    }
}

.split-flash {
    animation: split-flash 0.3s ease-out;
}

/* Таймерът просветва при завършена обиколка (ре-key по lapFlashKey). */
@keyframes lap-flash {
    0% {
        opacity: 0.2;
    }
    30% {
        opacity: 1;
    }
    60% {
        opacity: 0.4;
    }
    100% {
        opacity: 1;
    }
}

.lap-flash {
    animation: lap-flash 0.6s ease-out;
}

/* Спинерът на картата при зареждане. */
@keyframes spin {
    to {
        transform: rotate(360deg);
    }
}

.spinner {
    animation: spin 0.8s linear infinite;
}

/* Очертанието се дорисува плавно между два прогрес-тика. */
.outline-draw {
    transition: stroke-dashoffset 0.25s ease-out;
}

/* Overlay-ите влизат/излизат с fade + лек скейл. */
.fade-enter-active,
.fade-leave-active {
    transition: opacity 0.22s ease, transform 0.22s ease;
}

.fade-enter-from,
.fade-leave-to {
    opacity: 0;
    transform: scale(0.985);
}

/* Визьор на каската: само страничното засенчване (≈0.5 алфа по ръба). Без
   тъмна горна лента — halo-то вече рамкира горния край и двете заедно гасяха
   небето. На телефон inline opacity-то (visorStyle) носи и скоростта. */
.visor {
    background: radial-gradient(ellipse 78% 92% at 50% 60%, transparent 64%, rgba(0, 0, 0, 0.75) 100%);
    opacity: 0.67;
}

/* „Като пилот“: a fainter edge, each eye sees around the other's eyeport.
   0.67 and 0.45 are ONBOARD_STYLES.broadcast/pilot.visor (onboardStyle.js). */
.visor-pilot {
    opacity: 0.45;
}

/* Компактен HUD: само таймер, сплитове, предавка и скорост. */
.hud-compact .hud-secondary {
    display: none;
}

/* Reduced motion: без анимации и преходи (както в Quiz/BadgeAwardToast). */
@media (prefers-reduced-motion: reduce) {
    .gear-pop,
    .brake-cue,
    .split-flash,
    .lap-flash {
        animation: none;
    }

    .fade-enter-active,
    .fade-leave-active,
    .outline-draw,
    .track-card {
        transition: none;
    }

    .track-card:hover,
    .track-card:focus-within {
        transform: none;
    }
}
</style>

<!--
    Unscoped on purpose (step 7 W1): the result, the podium, the full pre-start
    settings and the pause sheet are components of their own, and a scoped
    rule (this page's data-v attribute) never reaches their elements. Every
    class here is the game's own. `body` keeps the specificity the scoped
    rules had over a Tailwind utility on the same element.
-->
<style>
/* Teleport-натите диалози могат да inert-нат целия PublicLayout и спазват
   safe-area отстъпите на телефони с прорез/gesture bar. */
body .game-dialog-layer {
    --safe-top: env(safe-area-inset-top, 0px);
    --safe-right: env(safe-area-inset-right, 0px);
    --safe-bottom: env(safe-area-inset-bottom, 0px);
    --safe-left: env(safe-area-inset-left, 0px);
    padding-top: max(0.5rem, var(--safe-top, env(safe-area-inset-top, 0px)));
    padding-right: max(0.5rem, var(--safe-right, env(safe-area-inset-right, 0px)));
    padding-bottom: max(0.5rem, var(--safe-bottom, env(safe-area-inset-bottom, 0px)));
    padding-left: max(0.5rem, var(--safe-left, env(safe-area-inset-left, 0px)));
}

body .game-dialog-panel {
    box-shadow: 0 28px 90px rgba(0, 0, 0, 0.7), 0 0 0 1px rgba(255, 255, 255, 0.025);
}

.game-dialog-panel [class*='overflow-y-auto'] {
    scrollbar-color: rgba(161, 161, 170, 0.55) transparent;
    scrollbar-width: thin;
}

@media (max-height: 620px) {
    body .game-dialog-panel {
        border-radius: 0.75rem;
    }
}

/* A browser without dvh (Android 6 ends at Chrome 106) drops every height
   written in it: the start, the result and the podium would grow past the
   screen, „Карай“ with them, and the pads would shrink to their text. The
   turned stage has its vw and vh lines and keeps them. */
@supports not (height: 1dvh) {
    .game-dialog-layer > .game-dialog-panel {
        max-height: 100%;
    }

    .mobile-pedal-button,
    .steer-half {
        height: clamp(3.75rem, 20vh, 5rem);
    }

    .mobile-recenter {
        min-height: clamp(3.75rem, 20vh, 5rem);
    }

    .game-stage-mobile .hud-offer {
        bottom: calc(max(0.75rem, var(--safe-bottom)) + clamp(3.75rem, 20vh, 5rem) + 0.75rem);
    }
}

/* ── Завъртяна сцена (портретен viewport по време на каране) ─────────────
   Слоят е пейзажен правоъгълник (дългата страна = височината на viewport-а),
   завъртян на 90° по часовника около горния си ляв ъгъл и изместен с цялата
   ширина вдясно — изглежда изправен, когато горният край на телефона е вляво
   (landscape-primary). Hit-testing-ът на докосванията следва transform-а, а
   canvas-ът се мери по clientWidth/Height (размерите преди завъртането).
   The stage and the dialog layers both use it. */
body .forced-landscape {
    position: fixed;
    top: 0;
    right: auto;
    bottom: auto;
    left: 100%;
    width: 100vh;
    width: 100dvh;
    height: 100vw;
    height: 100dvw;
    transform: rotate(90deg);
    transform-origin: 0 0;
}

/* The turned layer's sides are not the screen's: its left is the screen's
   top (the notch), its top the screen's right, and so on. */
body .game-dialog-layer.forced-landscape {
    --safe-top: env(safe-area-inset-right, 0px);
    --safe-right: env(safe-area-inset-bottom, 0px);
    --safe-bottom: env(safe-area-inset-left, 0px);
    --safe-left: env(safe-area-inset-top, 0px);
}

/* vw/vh се отнасят до портретния viewport: в слоя височината е vw. */
body .game-dialog-layer.forced-landscape .game-dialog-panel {
    max-height: calc(100vw - 1rem);
    max-height: calc(100dvw - 1rem);
}

@media (max-width: 620px) {
    body .game-dialog-layer.forced-landscape .game-dialog-panel {
        border-radius: 0.75rem;
    }
}

/* ── The signals on a phone (step 7 W7.7) ───────────────────────────────
   Unscoped: GameDriveNotes.vue's parts stand in the same places. The
   driver's far road is a strip some 15 px high under the horizon, and on a
   360 px screen, or in an iPhone's Safari under its bar, a pill below the
   minimap lies on it. So the pill is beside the map, and one line shows the
   first of the rest: under the pill in the cockpit, under the map in the
   chase view, where the speed panel has the right side. */
.game-stage-mobile .hud-pill,
.game-stage-mobile .hud-line {
    position: absolute;
    left: calc(50% + 2.75rem);
    z-index: 20;
}

.game-stage-mobile .hud-pill {
    top: 3.75rem;
}

.game-stage-mobile .hud-line {
    top: 5.625rem;
    display: grid;
    justify-items: start;
    row-gap: 0.5rem;
    max-width: 16.5rem;
    max-height: 1.75rem;
    overflow: hidden;
}

/* As wide as the timing panel and the speed panel leave it. */
.game-stage-mobile .hud-signals:not(.hud-onboard) .hud-line {
    top: 6.125rem;
    left: 50%;
    justify-items: center;
    max-width: min(16.5rem, calc(100% - 28.5rem));
    transform: translateX(-50%);
}

/* Under the start lights. */
.game-stage-mobile .hud-signals.hud-launch .hud-line {
    top: 9.25rem;
}

/* The track limits before the hotlap's toast, which has the same line. */
.game-stage-mobile .hud-notes .hud-line {
    z-index: 10;
}

.game-stage-mobile .hud-line > *,
.game-stage-mobile .hud-chip {
    max-width: 100%;
}

.game-stage-mobile .hud-chip {
    overflow: hidden;
    padding-top: 0.1875rem;
    padding-bottom: 0.1875rem;
    font-size: 0.875rem;
    line-height: 1.25rem;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.game-stage-mobile .hud-wide {
    display: none;
}

/* A rival's long name gives way, never the gap after it. */
.game-stage-mobile .hud-name {
    display: inline-block;
    max-width: 6rem;
    overflow: hidden;
    text-overflow: ellipsis;
    vertical-align: bottom;
}

/* Of the radio the newest shows. A desktop keeps to one line too while
   „СПИРАЙ“ is above it: a second one would reach the road on a laptop. */
.game-stage-mobile .hud-line > [role='status'] > :not(:last-child),
.hud-pill ~ .hud-line > [role='status'] > :not(:last-child),
.hud-pill ~ .hud-line > .hud-chip ~ .hud-chip {
    display: none;
}

/* The lite-mode offer, once per device: beside the car, over the brake
   (.mobile-pedal-button), below the far road that bends to the right. */
.game-stage-mobile .hud-offer {
    position: absolute;
    right: max(0.75rem, var(--safe-right));
    bottom: calc(max(0.75rem, var(--safe-bottom)) + clamp(3.75rem, 20dvh, 5rem) + 0.75rem);
    z-index: 30;
    width: 17.5rem;
}

/* Safari's bar leaves an iPhone some 330 px: under the map is the far road. */
@media (orientation: landscape) and (max-height: 350px) {
    .game-stage-mobile .hud-signals:not(.hud-onboard) .hud-line {
        top: 10.5rem;
        right: max(0.75rem, var(--safe-right));
        left: auto;
        max-width: 16.5rem;
        transform: none;
    }
}

.prestart-panel button[aria-pressed='true'] {
    box-shadow: inset 0 0 0 1px rgba(225, 6, 0, 0.35);
}

/* „⚙ Още настройки“ on the first run: a plain row with its own arrow. */
.prestart-more > summary {
    list-style: none;
}

.prestart-more > summary::-webkit-details-marker {
    display: none;
}

.prestart-more > summary::after {
    margin-left: auto;
    content: '▾';
    color: #71717a;
}

.prestart-more[open] > summary::after {
    content: '▴';
}

/* Секторите в резултата влизат със стагер (animation-delay от шаблона). */
@keyframes game-sector-in {
    0% {
        opacity: 0;
        transform: translateY(6px);
    }
    100% {
        opacity: 1;
        transform: translateY(0);
    }
}

.game-sector-in {
    animation: game-sector-in 0.35s ease-out both;
}

/* The result and the podium come in with a fade and a slight scale. */
.game-dialog-enter-active,
.game-dialog-leave-active {
    transition: opacity 0.22s ease, transform 0.22s ease;
}

.game-dialog-enter-from,
.game-dialog-leave-to {
    opacity: 0;
    transform: scale(0.985);
}

@media (prefers-reduced-motion: reduce) {
    .game-sector-in {
        animation: none;
    }

    .game-dialog-enter-active,
    .game-dialog-leave-active {
        transition: none;
    }
}
</style>
