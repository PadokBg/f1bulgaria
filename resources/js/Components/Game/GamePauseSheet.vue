<script setup>
/**
 * The pause sheet (step 7 W1.11): one for every device, on the stage itself,
 * so a phone's turned stage turns it too. The page opens it (⏸ on a phone,
 * P or Esc on a desktop, leaving fullscreen mid-lap, an interruption while
 * driving; a run rebuilt after a lost context that found the player away) and
 * holds the game paused under it; „Продължи“ runs a 3-2-1 with the sim still
 * paused. Restart and quit ask twice while there is something
 * to lose. Its own chunk, fetched after „Карай“; the state and the actions
 * are the page's own (Index.vue provides them).
 *
 * Not modal: on a desktop the site header above is the point of leaving
 * fullscreen. The toolbar behind it is inert while it is open.
 */
import { inject } from 'vue';

const {
    armedAction, cockpitAllowed, confirmAction, controlMode, flickerSafeHint, flickerSafeShown, flickerSafeValue, isMobile,
    pauseMenuOpen, pauseReason, pauseResumeButton, resumeDriving, selectControlMode, selectedTrack, setFlickerSafe, settings,
    telemetry, toggleCamera, toggleMuted, trackNameBg,
    // W3.7: „Ръчна газ“ mid-run (a phone)
    autoThrottleActive, setManualThrottle,
    // W5.12: „Обиколка след обиколка“
    hotlapAvailable, setHotlap,
    // The page's own GameIcon: a static import here would share a module with
    // the page chunk, and Rollup then folds the page out of the Vite manifest.
    GameIcon,
} = inject('padok-game-page');
</script>

<template>
    <div
        v-if="pauseMenuOpen"
        class="absolute inset-0 z-40 flex items-center justify-center bg-black/65 p-3 backdrop-blur-sm sm:p-4"
    >
        <div
            class="game-dialog-panel max-h-full w-full max-w-sm overflow-y-auto overscroll-contain rounded-2xl border border-white/10 bg-zinc-900/95 p-4 text-center sm:p-5"
            role="dialog"
            aria-modal="false"
            aria-labelledby="pause-title"
            aria-describedby="pause-hint"
        >
            <p class="mb-1 truncate text-[10px] font-bold uppercase tracking-[0.22em] text-red-400">{{ trackNameBg(selectedTrack) }}</p>
            <h2 id="pause-title" class="font-display text-2xl font-black uppercase tracking-wider text-zinc-100">Пауза</h2>
            <p id="pause-hint" class="mt-1 text-xs leading-relaxed text-zinc-400">
                {{ pauseReason === 'rebuilt' ? 'Графиката се рестартира — пускаме те от старта.'
                    : telemetry.raceTotalLaps > 0 ? 'Състезанието те чака точно където го остави.' : 'Обиколката те чака точно където я остави.' }}
                „Продължи“ брои до три.
            </p>
            <div class="mt-4 grid gap-2">
                <button
                    ref="pauseResumeButton"
                    type="button"
                    class="min-h-11 rounded-xl bg-[#e10600] px-4 py-2.5 text-sm font-black uppercase tracking-wider text-white shadow-lg shadow-red-950/40 transition hover:bg-[#ff0800] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                    @click="resumeDriving(true)"
                >
                    Продължи
                </button>
                <!-- Left fullscreen mid-lap (desktop): the lap may go on in the window. -->
                <button
                    v-if="pauseReason === 'fullscreen'"
                    type="button"
                    class="min-h-11 rounded-xl border border-zinc-700 px-3 py-2 text-xs font-semibold text-zinc-300 transition hover:border-zinc-500 hover:bg-zinc-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                    @click="resumeDriving(false)"
                >
                    Карай без цял екран
                </button>
                <div class="grid grid-cols-2 gap-2">
                    <button
                        type="button"
                        class="min-h-11 rounded-xl border px-3 py-2 text-xs font-semibold transition hover:bg-zinc-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                        :class="armedAction === 'restart' ? 'border-amber-400/70 text-amber-200' : 'border-zinc-700 text-zinc-300 hover:border-zinc-500'"
                        @click="confirmAction('restart')"
                    >
                        {{ armedAction === 'restart' ? 'Сигурен? Отначало' : 'Рестарт' }}
                    </button>
                    <button
                        type="button"
                        class="min-h-11 rounded-xl border px-3 py-2 text-xs font-semibold transition hover:bg-zinc-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                        :class="armedAction === 'quit' ? 'border-amber-400/70 text-amber-200' : 'border-zinc-700 text-zinc-300 hover:border-zinc-500'"
                        @click="confirmAction('quit')"
                    >
                        {{ armedAction === 'quit' ? 'Сигурен? Изход' : 'Смени пистата' }}
                    </button>
                </div>
                <!-- Each says what a tap does, as the phone toolbar does: a muted
                     player read „Без звук“ as the way to mute. -->
                <div class="grid gap-2" :class="cockpitAllowed ? 'grid-cols-2' : 'grid-cols-1'">
                    <button
                        v-if="cockpitAllowed"
                        type="button"
                        class="flex min-h-11 items-center justify-center gap-2 rounded-xl border border-zinc-700 px-3 py-2 text-xs font-semibold text-zinc-300 transition hover:border-zinc-500 hover:bg-zinc-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                        @click="toggleCamera"
                    >
                        <GameIcon name="camera" class="h-4 w-4 shrink-0" />
                        {{ settings.camera === 'onboard' ? 'Камера отзад' : 'Камера от кокпита' }}
                    </button>
                    <button
                        type="button"
                        class="flex min-h-11 items-center justify-center gap-2 rounded-xl border border-zinc-700 px-3 py-2 text-xs font-semibold text-zinc-300 transition hover:border-zinc-500 hover:bg-zinc-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                        @click="toggleMuted"
                    >
                        <GameIcon :name="settings.muted ? 'sound-off' : 'sound-on'" class="h-4 w-4 shrink-0" />
                        {{ settings.muted ? 'Пусни звука' : 'Заглуши звука' }}
                    </button>
                </div>
                <!-- Tilt steering hides the steering zone, and the pre-start is a
                     lap away: the way back to the thumb, here. -->
                <button
                    v-if="isMobile && controlMode === 'tilt'"
                    type="button"
                    class="min-h-11 rounded-xl border border-zinc-700 px-3 py-2 text-xs font-semibold text-zinc-300 transition hover:border-zinc-500 hover:bg-zinc-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                    @click="selectControlMode('buttons')"
                >
                    Завивай с бутоните
                </button>
                <label v-if="flickerSafeShown" class="flex min-h-11 cursor-pointer items-start gap-2.5 rounded-lg border border-zinc-700 p-3 text-left">
                    <input
                        type="checkbox"
                        class="mt-0.5 rounded border-zinc-600 bg-zinc-800 text-[#e10600] focus:ring-[#e10600]"
                        :checked="flickerSafeValue"
                        @change="setFlickerSafe($event.target.checked)"
                    />
                    <span class="min-w-0">
                        <span class="block text-sm font-bold text-zinc-100">Без мигащи ефекти</span>
                        <span class="mt-0.5 block text-[11px] leading-snug text-zinc-400">{{ flickerSafeHint }}</span>
                    </span>
                </label>
                <!-- W5.12: a hotlap ends in no result screen, so the way out of it is here. -->
                <label v-if="hotlapAvailable" class="flex min-h-11 cursor-pointer items-start gap-2.5 rounded-lg border border-zinc-700 p-3 text-left">
                    <input
                        type="checkbox"
                        class="mt-0.5 rounded border-zinc-600 bg-zinc-800 text-[#e10600] focus:ring-[#e10600]"
                        :checked="settings.hotlap"
                        @change="setHotlap($event.target.checked)"
                    />
                    <span class="min-w-0">
                        <span class="block text-sm font-bold text-zinc-100">Обиколка след обиколка</span>
                        <span class="mt-0.5 block text-[11px] leading-snug text-zinc-400">Без екрана с резултата: времето излиза горе и следващата обиколка тръгва веднага.</span>
                    </span>
                </label>
                <!-- W3.7: „Ръчна газ“ applies at once (Game reads it every frame). -->
                <label v-if="isMobile" class="flex min-h-11 cursor-pointer items-start gap-2.5 rounded-lg border border-zinc-700 p-3 text-left">
                    <input
                        type="checkbox"
                        class="mt-0.5 rounded border-zinc-600 bg-zinc-800 text-[#e10600] focus:ring-[#e10600]"
                        :checked="!autoThrottleActive"
                        @change="setManualThrottle($event.target.checked)"
                    />
                    <span class="min-w-0">
                        <span class="block text-sm font-bold text-zinc-100">Ръчна газ</span>
                        <span class="mt-0.5 block text-[11px] leading-snug text-zinc-400">„Газ“ е под десния палец. Без нея газта е автоматична.</span>
                    </span>
                </label>
            </div>
            <!-- ODbL: the full source line (W1.13, D7-10). -->
            <p class="mt-3 text-[10px] leading-snug text-zinc-500">
                Трасе © OpenStreetMap contributors · височини OpenTopoData<template v-if="telemetry.tower && settings.radioVoice"> · глас elevenlabs.io</template>
            </p>
        </div>
    </div>
</template>
