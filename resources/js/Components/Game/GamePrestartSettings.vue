<script setup>
/**
 * The pre-start's full settings: the mode, the controls, the camera and its
 * cockpit options, the driving aids, the transmission, the graphics and the
 * keys. On the first run they fold under „⚙ Още настройки“. Their own chunk
 * (step 7 W1, critic C3): the page starts fetching it with the Game chunk,
 * so it is in by the time the pre-start opens, and the lobby every visitor
 * waits for does not carry it. Without it (a failed fetch) the pre-start
 * still starts the lap with the remembered settings. The state and the
 * setters are the page's own (Index.vue provides them under the same names).
 */
import { computed, inject } from 'vue';

const {
    // W3b: the race's level and length, „Ръчна газ“ and its one-time question
    answerThrottleQuestion, RACE_FORMAT_OPTIONS, RACE_LEVEL_OPTIONS, raceChoice, raceRivalBoard, setManualThrottle,
    throttleQuestion,
    autoThrottleOn, CAMERA_CARDS, cameraCard, cockpitAllowed, compactPreStart, composerOff, controlMode, flickerSafeHint,
    flickerSafeShown, flickerSafeValue, gameApi, HALO_COLUMN_OPTIONS, haloColumnHint, haloColumnValue, isMobile,
    LEGACY_CAMERA_CARDS, lensFlareShown, ONBOARD_FOV_MAX, ONBOARD_FOV_MIN, onboardFovValue, onboardStyleHint,
    prefersReducedMotion, QUALITY_OPTIONS, RACE_PENALTY_SECONDS, resetHaloColumn, resetOnboardFov, resetWheelFraming,
    RIVAL_COUNT, rivalInfo, rivals, selectCameraCard, selectControlMode, selectMode, setBrakeCueSetting,
    setCamera, setCameraMotion, setFlickerSafe, setHaloColumn, setLensFlare, setOnboardFov, setQualityPreset,
    setVisorEffects, setVisorTint, setWeather, setWheelFraming, settings, toggleRadioVoice, transmission,
    VISOR_TINT_OPTIONS, WHEEL_FRAMING_OPTIONS, wheelFramingHint, wheelFramingValue, setSteerAssist, steerAssistOn,
} = inject('padok-game-page');
// LB-A38: the question card below marks the question asked once it has rendered.
const { throttleQuestionShown } = inject('padok-game-page');

// The race's level or length (W3.4, raceLevels.js): the settings remember
// both parts, so the next pre-start opens with them; racing a rival's ghost,
// its board stays.
const pickRace = (level, laps) => {
    if (raceRivalBoard.value === null) {
        settings.value.raceLevel = level;
        settings.value.raceLaps = laps;
    }
};
const raceGridPosition = computed(() => (RACE_LEVEL_OPTIONS.find((opt) => opt.v === raceChoice.value.level)?.slot ?? 5) + 1);
</script>

<template>
    <component
        :is="compactPreStart ? 'details' : 'div'"
        :class="compactPreStart ? 'prestart-more mt-4 rounded-lg border border-zinc-800' : ''"
    >
        <summary
            v-if="compactPreStart"
            class="flex min-h-11 cursor-pointer select-none items-center px-3 text-sm font-semibold text-zinc-300 hover:text-white"
        >
            ⚙ Още настройки
        </summary>
        <div :class="compactPreStart ? 'px-3 pb-3' : ''">
    <!-- W3.7: a phone's second start asks once about „Ръчна газ“
         (firstRun.js throttleQuestionDue); never on the first run. The copy
         is firstRun.js THROTTLE_QUESTION (first-run-selftest compares): in
         this lazy template, not in the page chunk. -->
    <div
        v-if="throttleQuestion === 'start'"
        @vue:mounted="throttleQuestionShown"
        class="mt-5 rounded-xl border border-[#e10600]/40 bg-[#e10600]/10 p-3"
        role="group"
        aria-labelledby="throttle-question-start"
    >
        <p id="throttle-question-start" class="text-sm font-bold text-zinc-100">Искаш ли сам да даваш газ?</p>
        <p class="mt-0.5 text-xs leading-relaxed text-zinc-300">Сега газта е автоматична. С „Ръчна газ“ я държиш с десния палец.</p>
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
    <div v-if="!compactPreStart" class="mt-5">
        <div class="mb-2 text-[11px] font-semibold uppercase tracking-widest text-zinc-500">
            Режим на каране
        </div>
        <div class="grid grid-cols-2 gap-2">
            <button
                v-for="opt in [
                    { v: 'race', l: 'Състезание', h: `${RIVAL_COUNT} съперници на пистата` },
                    { v: 'solo', l: 'Сам на пистата', h: 'Чиста обиколка за атака' },
                ]"
                :key="opt.v"
                type="button"
                class="rounded-lg border p-3 text-left transition"
                :class="[
                    rivals === opt.v ? 'border-[#e10600] bg-[#e10600]/10' : 'border-zinc-700 hover:border-zinc-500',
                    opt.v === 'race' && rivalInfo ? 'cursor-not-allowed opacity-40' : '',
                ]"
                :aria-pressed="String(rivals === opt.v)"
                :disabled="opt.v === 'race' && rivalInfo !== null"
                @click="selectMode(opt.v)"
            >
                <div class="text-sm font-bold text-zinc-100">{{ opt.l }}</div>
                <div class="mt-0.5 text-[11px] text-zinc-400">{{ opt.h }}</div>
            </button>
        </div>
        <!-- W3.4: the level and the length (raceLevels.js); racing a rival's
             ghost fixes both (its board). -->
        <div v-if="rivals === 'race'" class="mt-3" role="group" aria-labelledby="race-level-label">
            <div id="race-level-label" class="mb-1.5 text-[11px] font-semibold uppercase tracking-widest text-zinc-500">Ниво</div>
            <div class="grid grid-cols-3 gap-2">
                <button
                    v-for="opt in RACE_LEVEL_OPTIONS"
                    :key="opt.v"
                    type="button"
                    class="rounded-lg border p-2.5 text-left transition disabled:cursor-not-allowed disabled:opacity-40"
                    :class="raceChoice.level === opt.v ? 'border-[#e10600] bg-[#e10600]/10' : 'border-zinc-700 hover:border-zinc-500'"
                    :aria-pressed="String(raceChoice.level === opt.v)"
                    :disabled="raceRivalBoard !== null"
                    @click="pickRace(opt.v, raceChoice.laps)"
                >
                    <div class="text-sm font-bold text-zinc-100">{{ opt.l }}</div>
                    <div class="mt-0.5 text-[11px] text-zinc-400">{{ opt.h }}</div>
                </button>
            </div>
        </div>
        <div v-if="rivals === 'race'" class="mt-3" role="group" aria-labelledby="race-laps-label">
            <div id="race-laps-label" class="mb-1.5 text-[11px] font-semibold uppercase tracking-widest text-zinc-500">Дължина</div>
            <div class="grid grid-cols-2 gap-2">
                <button
                    v-for="opt in RACE_FORMAT_OPTIONS"
                    :key="opt.v"
                    type="button"
                    class="rounded-lg border p-2.5 text-left transition disabled:cursor-not-allowed disabled:opacity-40"
                    :class="raceChoice.laps === opt.v ? 'border-[#e10600] bg-[#e10600]/10' : 'border-zinc-700 hover:border-zinc-500'"
                    :aria-pressed="String(raceChoice.laps === opt.v)"
                    :disabled="raceRivalBoard !== null"
                    @click="pickRace(raceChoice.level, opt.v)"
                >
                    <div class="text-sm font-bold text-zinc-100">{{ opt.l }}</div>
                    <div class="mt-0.5 text-[11px] text-zinc-400">{{ opt.h }}</div>
                </button>
            </div>
            <p v-if="raceRivalBoard" class="mt-1.5 text-[11px] text-zinc-500">Срещу съперник карате на неговото ниво и дължина.</p>
        </div>
        <p v-if="rivals === 'race'" class="mt-1.5 text-[11px] text-zinc-500">
            Стартирате заедно от решетката (ти си П{{ raceGridPosition }}) —
            светлините гаснат и потегляте, с истински контакт между колите.
            Общото време отива в класацията „Състезание“ за това ниво и дължина — +{{ RACE_PENALTY_SECONDS }}&nbsp;с за всеки срязан завой и за удар отзад.
        </p>
        <label v-if="rivals === 'race'" class="mt-2 flex items-center gap-2 text-[11px] text-zinc-300">
            <input
                type="checkbox"
                class="rounded border-zinc-600 bg-zinc-800 text-[#e10600] focus:ring-[#e10600]"
                :checked="settings.radioVoice"
                @change="toggleRadioVoice"
            />
            Глас по радиото (глас: elevenlabs.io)
        </label>
    </div>
    
    <!-- Телефон: избор как се завива (първият път е въпросът горе). -->
    <div v-if="isMobile && !compactPreStart" class="mt-4">
        <div class="mb-2 text-[11px] font-semibold uppercase tracking-widest text-zinc-500">
            Управление
        </div>
        <div class="grid grid-cols-2 gap-2">
            <button
                v-for="opt in [
                    { v: 'buttons', l: 'Бутони', h: 'Левият палец завива' },
                    { v: 'tilt', l: 'Накланяне', h: 'Телефонът е воланът' },
                ]"
                :key="opt.v"
                type="button"
                class="rounded-lg border p-3 text-left transition"
                :class="controlMode === opt.v ? 'border-[#e10600] bg-[#e10600]/10' : 'border-zinc-700 hover:border-zinc-500'"
                :aria-pressed="String(controlMode === opt.v)"
                @click="selectControlMode(opt.v)"
            >
                <div class="text-sm font-bold text-zinc-100">{{ opt.l }}</div>
                <div class="mt-0.5 text-[11px] text-zinc-400">{{ opt.h }}</div>
            </button>
        </div>
    </div>
    
    <div v-if="cockpitAllowed" class="mt-4" role="group" aria-label="Камера">
        <div class="mb-2 text-[11px] font-semibold uppercase tracking-widest text-zinc-500">Камера</div>
        <!-- Отзад plus one card per onboard style: the picked card is
             the chase camera, else the style in effect. -->
        <div v-if="gameApi.onboardStyle" class="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <button
                v-for="opt in CAMERA_CARDS"
                :key="opt.v"
                type="button"
                class="rounded-lg border p-3 text-left transition"
                :class="cameraCard === opt.v ? 'border-[#e10600] bg-[#e10600]/10' : 'border-zinc-700 hover:border-zinc-500'"
                :aria-pressed="String(cameraCard === opt.v)"
                :aria-describedby="opt.v !== 'chase' && settings.camera === 'onboard' ? 'onboard-style-hint' : undefined"
                @click="selectCameraCard(opt.v)"
            >
                <div class="text-sm font-bold text-zinc-100">{{ opt.l }}</div>
                <div class="mt-0.5 text-[11px] text-zinc-400">{{ opt.h }}</div>
            </button>
        </div>
        <div v-else class="grid grid-cols-2 gap-2">
            <button
                v-for="opt in LEGACY_CAMERA_CARDS"
                :key="opt.v"
                type="button"
                class="rounded-lg border p-3 text-left transition"
                :class="settings.camera === opt.v ? 'border-[#e10600] bg-[#e10600]/10' : 'border-zinc-700 hover:border-zinc-500'"
                :aria-pressed="String(settings.camera === opt.v)"
                @click="setCamera(opt.v)"
            >
                <div class="text-sm font-bold text-zinc-100">{{ opt.l }}</div>
                <div class="mt-0.5 text-[11px] text-zinc-400">{{ opt.h }}</div>
            </button>
        </div>
        <p
            v-if="gameApi.onboardStyle && settings.camera === 'onboard'"
            id="onboard-style-hint"
            class="mt-1.5 text-[11px] leading-snug text-zinc-500"
        >
            {{ onboardStyleHint }}
        </p>
    
        <!-- Halo column, FOV, wheel framing and the visor apply to the
             cockpit only; camera motion to the chase camera too. The
             controls appear once Game supports them (gameApi), like "Условия". -->
        <div
            v-if="settings.camera === 'onboard' && (gameApi.haloColumn || gameApi.onboardFov || gameApi.wheelFraming || gameApi.visor)"
            class="mt-3 grid gap-3"
            :class="[gameApi.haloColumn, gameApi.onboardFov, gameApi.wheelFraming, gameApi.visor].filter(Boolean).length > 1 ? 'sm:grid-cols-2' : ''"
        >
            <div v-if="gameApi.haloColumn" role="group" aria-labelledby="halo-column-label">
                <div class="mb-1 flex items-baseline justify-between gap-2">
                    <span id="halo-column-label" class="text-[11px] font-semibold uppercase tracking-widest text-zinc-500">Колона на Halo</span>
                    <!-- The style's pillar until the player overrides it. -->
                    <template v-if="gameApi.onboardStyle">
                        <span v-if="settings.haloColumn === null" class="text-[11px] text-zinc-500">по режима</span>
                        <button
                            v-else
                            type="button"
                            class="-my-1 py-1 text-[11px] font-semibold text-zinc-400 underline decoration-zinc-600 underline-offset-2 transition hover:text-zinc-100"
                            aria-label="Върни колоната на режима"
                            @click="resetHaloColumn"
                        >
                            Върни
                        </button>
                    </template>
                </div>
                <div class="grid grid-cols-3 gap-1.5">
                    <button
                        v-for="opt in HALO_COLUMN_OPTIONS"
                        :key="opt.v"
                        type="button"
                        class="rounded-lg border px-1 py-2 text-xs font-bold transition"
                        :class="haloColumnValue === opt.v ? 'border-[#e10600] bg-[#e10600]/10 text-zinc-100' : 'border-zinc-700 text-zinc-300 hover:border-zinc-500'"
                        :aria-pressed="String(haloColumnValue === opt.v)"
                        aria-describedby="halo-column-hint"
                        @click="setHaloColumn(opt.v)"
                    >
                        {{ opt.l }}
                    </button>
                </div>
                <p id="halo-column-hint" class="mt-1 text-[11px] leading-snug text-zinc-500">{{ haloColumnHint }}</p>
            </div>
            <div v-if="gameApi.onboardFov">
                <div class="mb-1 flex items-baseline justify-between gap-2">
                    <label for="onboard-fov" class="text-[11px] font-semibold uppercase tracking-widest text-zinc-500">Зрително поле</label>
                    <span class="flex items-baseline gap-2">
                        <button
                            v-if="settings.onboardFov !== null"
                            type="button"
                            class="-my-1 py-1 text-[11px] font-semibold text-zinc-400 underline decoration-zinc-600 underline-offset-2 transition hover:text-zinc-100"
                            aria-label="Зрителното поле на режима"
                            @click="resetOnboardFov"
                        >
                            По режима
                        </button>
                        <span class="font-display text-xs font-bold tabular-nums text-zinc-200" aria-hidden="true">{{ onboardFovValue }}°</span>
                    </span>
                </div>
                <input
                    id="onboard-fov"
                    type="range"
                    :min="ONBOARD_FOV_MIN"
                    :max="ONBOARD_FOV_MAX"
                    step="1"
                    class="block h-6 w-full cursor-pointer accent-[#e10600]"
                    :value="onboardFovValue"
                    :aria-valuetext="`${onboardFovValue} градуса`"
                    aria-describedby="onboard-fov-hint"
                    @input="setOnboardFov(Number($event.target.value))"
                />
                <p id="onboard-fov-hint" class="mt-1 text-[11px] leading-snug text-zinc-500">
                    По-малко — {{ wheelFramingValue === 'full' ? 'по-едър път (воланът остава цял)' : 'по-едри волан и път' }}; повече — по-широка периферия.
                </p>
            </div>
            <div v-if="gameApi.wheelFraming" role="group" aria-labelledby="wheel-framing-label">
                <div class="mb-1 flex items-baseline justify-between gap-2">
                    <span id="wheel-framing-label" class="text-[11px] font-semibold uppercase tracking-widest text-zinc-500">Волан</span>
                    <button
                        v-if="settings.wheelFraming !== null"
                        type="button"
                        class="-my-1 py-1 text-[11px] font-semibold text-zinc-400 underline decoration-zinc-600 underline-offset-2 transition hover:text-zinc-100"
                        aria-label="Стандартен изглед на волана за това устройство"
                        @click="resetWheelFraming"
                    >
                        Стандартно
                    </button>
                </div>
                <div class="grid grid-cols-2 gap-1.5">
                    <button
                        v-for="opt in WHEEL_FRAMING_OPTIONS"
                        :key="opt.v"
                        type="button"
                        class="rounded-lg border px-1 py-2 text-xs font-bold transition"
                        :class="wheelFramingValue === opt.v ? 'border-[#e10600] bg-[#e10600]/10 text-zinc-100' : 'border-zinc-700 text-zinc-300 hover:border-zinc-500'"
                        :aria-pressed="String(wheelFramingValue === opt.v)"
                        aria-describedby="wheel-framing-hint"
                        @click="setWheelFraming(opt.v)"
                    >
                        {{ opt.l }}
                    </button>
                </div>
                <p id="wheel-framing-hint" class="mt-1 text-[11px] leading-snug text-zinc-500">{{ wheelFramingHint }}</p>
            </div>
            <div v-if="gameApi.visor" role="group" aria-labelledby="visor-label">
                <span id="visor-label" class="mb-1 block text-[11px] font-semibold uppercase tracking-widest text-zinc-500">Визьор</span>
                <label class="flex cursor-pointer items-start gap-2">
                    <input
                        type="checkbox"
                        class="mt-0.5 rounded border-zinc-600 bg-zinc-800 text-[#e10600] focus:ring-[#e10600]"
                        :checked="settings.visorEffects"
                        @change="setVisorEffects($event.target.checked)"
                    />
                    <span class="min-w-0">
                        <span class="block text-sm font-bold text-zinc-100">Ефекти по визьора</span>
                        <span class="block text-[11px] leading-snug text-zinc-400">Мръсотия, капки и смяна на фолиото.</span>
                    </span>
                </label>
                <!-- The tint is a grade of the composer: without it (phones,
                     "Ниско") there is nothing to choose. -->
                <div
                    v-if="!composerOff"
                    class="mt-2 grid grid-cols-2 gap-1.5"
                    role="group"
                    aria-label="Визьор: тъмен денем / винаги прозрачен"
                >
                    <button
                        v-for="opt in VISOR_TINT_OPTIONS"
                        :key="opt.v"
                        type="button"
                        class="rounded-lg border px-1 py-2 text-xs font-bold transition"
                        :class="settings.visorTint === opt.v ? 'border-[#e10600] bg-[#e10600]/10 text-zinc-100' : 'border-zinc-700 text-zinc-300 hover:border-zinc-500'"
                        :aria-pressed="String(settings.visorTint === opt.v)"
                        @click="setVisorTint(opt.v)"
                    >
                        {{ opt.l }}
                    </button>
                </div>
            </div>
        </div>
    
        <div v-if="gameApi.cameraMotion" class="mt-3">
            <div class="mb-1 flex items-baseline justify-between gap-2">
                <label for="camera-motion" class="text-[11px] font-semibold uppercase tracking-widest text-zinc-500">Движение на камерата</label>
                <span class="font-display text-xs font-bold tabular-nums text-zinc-200" aria-hidden="true">{{ Math.round(settings.cameraMotion * 100) }}%</span>
            </div>
            <input
                id="camera-motion"
                type="range"
                min="0"
                max="1"
                step="0.05"
                class="block h-6 w-full cursor-pointer accent-[#e10600]"
                :value="settings.cameraMotion"
                :aria-valuetext="`${Math.round(settings.cameraMotion * 100)} процента`"
                aria-describedby="camera-motion-hint"
                @input="setCameraMotion(Number($event.target.value))"
            />
            <p id="camera-motion-hint" class="mt-1 text-[11px] leading-snug text-zinc-500">
                Друсане по бордюрите, удари, движение на главата и разширяването на кадъра при висока скорост. При 0% камерата е най-спокойна.
                <template v-if="prefersReducedMotion">Устройството ти иска намалено движение — приглушаваме допълнително и камерата, и размазването при скорост. Огъването на кадъра при удари е изключено.</template>
            </p>
        </div>
    </div>
    
    <!-- Помощ при каране: подсказката за спиране (и вибрация на
         Android), автоматичната газ на телефон, радиото на
         първото състезание (картите на режима са скрити). -->
    <div class="mt-4" role="group" aria-labelledby="driving-aids-label">
        <div id="driving-aids-label" class="mb-2 text-[11px] font-semibold uppercase tracking-widest text-zinc-500">
            Помощ при каране
        </div>
        <div class="grid gap-2" :class="isMobile ? 'sm:grid-cols-2' : ''">
            <label class="flex min-h-11 cursor-pointer items-start gap-2.5 rounded-lg border border-zinc-700 p-3">
                <input
                    type="checkbox"
                    class="mt-0.5 rounded border-zinc-600 bg-zinc-800 text-[#e10600] focus:ring-[#e10600]"
                    :checked="settings.brakeCue"
                    @change="setBrakeCueSetting($event.target.checked)"
                />
                <span class="min-w-0">
                    <span class="block text-sm font-bold text-zinc-100">Подсказка за спиране</span>
                    <span class="mt-0.5 block text-[11px] leading-snug text-zinc-400">„СПИРАЙ“ светва преди всеки завой, в който трябва да спреш.</span>
                </span>
            </label>
            <!-- W3.7: the automatic throttle stays on; „Ръчна газ“ is the
                 opt-out (also in the pause sheet, and asked once). -->
            <label v-if="isMobile" class="flex min-h-11 cursor-pointer items-start gap-2.5 rounded-lg border border-zinc-700 p-3">
                <input
                    type="checkbox"
                    class="mt-0.5 rounded border-zinc-600 bg-zinc-800 text-[#e10600] focus:ring-[#e10600]"
                    :checked="!autoThrottleOn"
                    @change="setManualThrottle($event.target.checked)"
                />
                <span class="min-w-0">
                    <span class="block text-sm font-bold text-zinc-100">Ръчна газ</span>
                    <span class="mt-0.5 block text-[11px] leading-snug text-zinc-400">Държиш „Газ“ с десния палец. Изключена ли е, газта е автоматична и пада сама, щом спираш.</span>
                </span>
            </label>
            <label v-if="!isMobile || controlMode !== 'tilt'" class="flex min-h-11 cursor-pointer items-start gap-2.5 rounded-lg border border-zinc-700 p-3">
                <input
                    type="checkbox"
                    class="mt-0.5 rounded border-zinc-600 bg-zinc-800 text-[#e10600] focus:ring-[#e10600]"
                    :checked="steerAssistOn"
                    @change="setSteerAssist($event.target.checked)"
                />
                <span class="min-w-0">
                    <span class="block text-sm font-bold text-zinc-100">Помощ при завиване</span>
                    <span class="mt-0.5 block text-[11px] leading-snug text-zinc-400">{{ isMobile ? 'При задържан бутон' : 'При задържана стрелка' }} колата завива плавно и само колкото гумите държат — без поднасяне на висока скорост.</span>
                </span>
            </label>
            <label v-if="compactPreStart && rivals === 'race'" class="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg border border-zinc-700 p-3 text-[11px] text-zinc-300">
                <input
                    type="checkbox"
                    class="rounded border-zinc-600 bg-zinc-800 text-[#e10600] focus:ring-[#e10600]"
                    :checked="settings.radioVoice"
                    @change="toggleRadioVoice"
                />
                Глас по радиото (глас: elevenlabs.io)
            </label>
        </div>
    </div>
    
    <div v-if="!isMobile" class="mt-4">
        <div class="mb-2 text-[11px] font-semibold uppercase tracking-widest text-zinc-500">
            Трансмисия
        </div>
        <div class="grid grid-cols-2 gap-2">
            <button
                v-for="opt in [
                    { v: 'auto', l: 'Автоматична', h: 'Играта сменя предавките' },
                    { v: 'manual', l: 'Ръчна', h: 'W нагоре · S надолу' },
                ]"
                :key="opt.v"
                type="button"
                class="rounded-lg border p-3 text-left transition"
                :class="transmission === opt.v ? 'border-[#e10600] bg-[#e10600]/10' : 'border-zinc-700 hover:border-zinc-500'"
                :aria-pressed="String(transmission === opt.v)"
                @click="transmission = opt.v"
            >
                <div class="text-sm font-bold text-zinc-100">{{ opt.l }}</div>
                <div class="mt-0.5 text-[11px] text-zinc-400">{{ opt.h }}</div>
            </button>
        </div>
    </div>
    
    <!-- Desktop: fullscreen from "Карай" (persisted). -->
    <label v-if="!isMobile" class="mt-4 flex items-start gap-2.5 rounded-lg border border-zinc-700 p-3">
        <input
            type="checkbox"
            class="mt-0.5 rounded border-zinc-600 bg-zinc-800 text-[#e10600] focus:ring-[#e10600]"
            :checked="settings.fullscreen"
            aria-describedby="fullscreen-hint"
            @change="settings.fullscreen = $event.target.checked"
        />
        <span>
            <span class="block text-sm font-bold text-zinc-100">Цял екран</span>
            <span id="fullscreen-hint" class="mt-0.5 block text-[11px] leading-snug text-zinc-400">
                Само пистата, без менюто на сайта.
                <kbd class="rounded bg-zinc-800 px-1 py-0.5 text-zinc-300">Esc</kbd> спира на пауза и го връща.
            </span>
        </span>
    </label>
    
    <!-- Графика + условия: пресетът се прилага веднага (setQuality) -->
    <div class="mt-4 grid gap-2" :class="gameApi.weather ? 'grid-cols-2' : 'grid-cols-1'">
        <label class="block">
            <span class="mb-1 block text-[11px] font-semibold uppercase tracking-widest text-zinc-500">Графика</span>
            <select
                :value="settings.quality"
                class="w-full rounded-lg border-zinc-700 bg-zinc-800/60 py-2 text-sm font-semibold text-zinc-100 focus:border-[#e10600] focus:ring-[#e10600]"
                @change="setQualityPreset($event.target.value)"
            >
                <option v-for="opt in QUALITY_OPTIONS" :key="opt.v" :value="opt.v">{{ opt.l }}</option>
            </select>
            <span class="mt-1 block text-[11px] leading-snug text-zinc-500">
                „Авто“ пази плавността. „Ултра“ добавя най-фините сенки и дълбочина само за мощен компютър.
            </span>
        </label>
        <div v-if="gameApi.weather">
            <span class="mb-1 block text-[11px] font-semibold uppercase tracking-widest text-zinc-500">Условия</span>
            <div class="grid grid-cols-2 gap-1.5">
                <button
                    v-for="opt in [{ v: 'dry', l: 'Сухо' }, { v: 'wet', l: 'Мокро' }]"
                    :key="opt.v"
                    type="button"
                    class="rounded-lg border py-2 text-sm font-bold transition"
                    :class="settings.weather === opt.v ? 'border-[#e10600] bg-[#e10600]/10 text-zinc-100' : 'border-zinc-700 text-zinc-300 hover:border-zinc-500'"
                    :aria-pressed="String(settings.weather === opt.v)"
                    @click="setWeather(opt.v)"
                >
                    {{ opt.l }}
                </button>
            </div>
            <p class="mt-1 text-[11px] text-zinc-500">Мокрото е само визуално — сцеплението не се променя.</p>
        </div>
        <!-- Ultra U2 (U-POST): the lens where a composer draws; flicker-safe on
             every device with visualsV2 (the D10 fan-out). Cards like their
             siblings („Подсказка за спиране“): zinc-400 hints (AA on the dialog). -->
        <div v-if="lensFlareShown || flickerSafeShown" class="col-span-full grid gap-2" :class="isMobile ? 'sm:grid-cols-2' : ''">
            <label v-if="lensFlareShown" class="flex min-h-11 cursor-pointer items-start gap-2.5 rounded-lg border border-zinc-700 p-3">
                <input
                    type="checkbox"
                    class="mt-0.5 rounded border-zinc-600 bg-zinc-800 text-[#e10600] focus:ring-[#e10600]"
                    :checked="settings.lensFlare"
                    @change="setLensFlare($event.target.checked)"
                />
                <span class="min-w-0">
                    <span class="block text-sm font-bold text-zinc-100">Отблясъци от слънцето</span>
                    <span class="mt-0.5 block text-[11px] leading-snug text-zinc-400">Заслепяване и отражения в обектива при ниско слънце.</span>
                </span>
            </label>
            <label v-if="flickerSafeShown" class="flex min-h-11 cursor-pointer items-start gap-2.5 rounded-lg border border-zinc-700 p-3">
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
        </div>
    </div>
    
    <div class="mt-4 rounded-lg bg-black/40 p-3">
        <div class="mb-1.5 text-[11px] font-semibold uppercase tracking-widest text-zinc-500">
            Управление
        </div>
        <!-- Телефон: накланяне/бутони + педалите (или само спирачка при автоматична газ). -->
        <div v-if="isMobile" class="space-y-1.5 text-xs text-zinc-300">
            <div v-if="controlMode === 'tilt'">
                📱 <span class="font-semibold">Накланяй телефона</span> наляво/надясно, за да завиваш
            </div>
            <div v-else>
                🕹️ Завивай с левия палец долу вляво — <span class="font-semibold">плъзгай</span> наляво и надясно, без да го вдигаш
            </div>
            <template v-if="autoThrottleOn">
                <div>🏎️ Газта е <span class="font-semibold">автоматична</span> — не я държиш</div>
                <div>🛑 Задръж <span class="font-semibold">Спирачка</span> с десния палец за завоите</div>
            </template>
            <template v-else>
                <div>🏎️ Задръж <span class="font-semibold">Газ</span> с десния палец, за да ускоряваш</div>
                <div>🛑 Пусни газта и задръж <span class="font-semibold">Спирачка</span> за завоите</div>
            </template>
            <div class="landscape:hidden">↻ След „Карай“ завърти телефона <span class="font-semibold">хоризонтално</span></div>
        </div>
        <!-- Десктоп: клавиатура -->
        <div v-else class="flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-zinc-300">
            <span><kbd class="rounded bg-zinc-800 px-1.5 py-0.5">↑</kbd> газ</span>
            <span><kbd class="rounded bg-zinc-800 px-1.5 py-0.5">↓</kbd> / <kbd class="rounded bg-zinc-800 px-1.5 py-0.5">Space</kbd> спирачка</span>
            <span><kbd class="rounded bg-zinc-800 px-1.5 py-0.5">←</kbd> <kbd class="rounded bg-zinc-800 px-1.5 py-0.5">→</kbd> завиване</span>
            <span v-if="transmission === 'manual'" class="font-semibold text-amber-300">
                <kbd class="rounded bg-zinc-800 px-1.5 py-0.5">W</kbd> нагоре ·
                <kbd class="rounded bg-zinc-800 px-1.5 py-0.5">S</kbd> надолу
            </span>
            <span v-else><kbd class="rounded bg-zinc-800 px-1.5 py-0.5">WASD</kbd> също работи</span>
            <span><kbd class="rounded bg-zinc-800 px-1.5 py-0.5">R</kbd> рестарт</span>
            <span><kbd class="rounded bg-zinc-800 px-1.5 py-0.5">C</kbd> камера</span>
            <span v-if="cockpitAllowed && gameApi.onboardStyle"><kbd class="rounded bg-zinc-800 px-1.5 py-0.5">V</kbd> поглед ТВ / пилот</span>
            <span v-if="cockpitAllowed && gameApi.visor"><kbd class="rounded bg-zinc-800 px-1.5 py-0.5">T</kbd> смяна на фолиото</span>
            <span><kbd class="rounded bg-zinc-800 px-1.5 py-0.5">M</kbd> звук</span>
            <span><kbd class="rounded bg-zinc-800 px-1.5 py-0.5">P</kbd> / <kbd class="rounded bg-zinc-800 px-1.5 py-0.5">Esc</kbd> пауза</span>
        </div>
    </div>
        </div>
    </component>
</template>
