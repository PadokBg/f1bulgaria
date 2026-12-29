<script setup>
/**
 * The admin creative capture mode („Кадър за реклама“): a toolbar above the
 * 9:16 or 4:5 box and the safe-zone guides over it. The page sizes the
 * canvas to the box (creativeCapture.captureBox) and renders it 1080 px wide;
 * this only draws the controls and the guides.
 *
 * The guides are DOM over the canvas: Game.capturePhoto() and recordClip()
 * read the canvas and never contain them. A screen recorder (OBS) does, so
 * the toolbar says to switch them off for that.
 *
 * W4.13 adds the replay camera picker (only the ids in `cameras`), W4.8 the
 * burn-in switch („Надписи“; off, the page records the clean plate). The page
 * owns both states and maps the picks to game calls.
 */
import { computed } from 'vue';
import { CAPTURE_CAMERAS, CAPTURE_CLIP_SECONDS, CAPTURE_FORMATS, captureFormat, guideRects } from '@/game/creativeCapture.js';

const props = defineProps({
    /** 'story' (9:16) | 'feed' (4:5) */
    format: { type: String, default: 'story' },
    /** captureBox() output, null until measured. */
    box: { type: Object, default: null },
    guides: { type: Boolean, default: true },
    /** null | 'photo' | 'clip' */
    busy: { type: String, default: null },
    /** A short failure line („Браузърът не записва клип.“), else null. */
    note: { type: String, default: null },
    canPhoto: { type: Boolean, default: false },
    canClip: { type: Boolean, default: false },
    /** The row the page keeps free above the box (captureBox reservedTop). */
    toolbarHeight: { type: Number, default: 64 },
    /** The replay cameras the game can film (CAPTURE_CAMERAS ids); [] hides the picker. */
    cameras: { type: Array, default: () => [] },
    /** The picked camera's id, else null. */
    camera: { type: String, default: null },
    /** The name, lap clock and sectors in clips and photos (W4.8). */
    burnIn: { type: Boolean, default: true },
});

defineEmits(['select-format', 'toggle-guides', 'photo', 'clip', 'exit', 'camera', 'burn-in']);

const formats = Object.values(CAPTURE_FORMATS);
const cameraOptions = computed(() => CAPTURE_CAMERAS.filter((option) => props.cameras.includes(option.id)));

const guideLayerStyle = computed(() => {
    const box = props.box;
    if (!box) {
        return null;
    }
    return {
        left: `${box.left}px`,
        top: `${box.top}px`,
        width: `${box.cssWidth}px`,
        height: `${box.cssHeight}px`,
        transform: box.scale < 1 ? `scale(${box.scale})` : 'none',
        transformOrigin: '0 0',
    };
});

const rects = computed(() => (props.box && props.guides
    ? guideRects(captureFormat(props.format), props.box.cssWidth, props.box.cssHeight)
    : []));

const rectStyle = (rect) => ({
    left: `${rect.x}px`,
    top: `${rect.y}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
});

const buttonBase = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:cursor-not-allowed disabled:opacity-50';
const buttonClass = `${buttonBase} px-3`;
// The picker's buttons are narrower: the toolbar stays one row.
const cameraButtonClass = `${buttonBase} px-2`;
</script>

<template>
    <div class="capture-panel">
        <div
            class="fixed inset-x-0 top-0 z-[60] flex items-center justify-center gap-2 border-b border-white/10 bg-zinc-950/90 px-4"
            :style="{ height: `${toolbarHeight}px` }"
            role="toolbar"
            aria-label="Кадър за реклама"
        >
            <!-- With the camera picker the row has no room for the label (the toolbar's aria-label names it). -->
            <span v-if="!cameraOptions.length" class="mr-1 hidden text-[11px] font-bold uppercase tracking-[0.2em] text-red-400 lg:inline">Кадър за реклама</span>
            <div class="flex rounded-lg bg-zinc-900 p-0.5" role="group" aria-label="Формат">
                <button
                    v-for="option in formats"
                    :key="option.id"
                    type="button"
                    :class="[buttonClass, format === option.id ? 'bg-[#e10600] text-white' : 'text-zinc-300 hover:text-white']"
                    :aria-pressed="String(format === option.id)"
                    @click="$emit('select-format', option.id)"
                >
                    {{ option.label }}
                </button>
            </div>
            <button
                type="button"
                :class="[buttonClass, guides ? 'bg-white/15 text-white' : 'border border-zinc-700 text-zinc-300 hover:text-white']"
                :aria-pressed="String(guides)"
                title="Помощни линии (G)"
                @click="$emit('toggle-guides')"
            >
                Помощни линии
                <kbd class="rounded bg-black/40 px-1 text-[10px] text-zinc-400">G</kbd>
            </button>
            <button
                type="button"
                :class="[buttonClass, burnIn ? 'bg-white/15 text-white' : 'border border-zinc-700 text-zinc-300 hover:text-white']"
                :aria-pressed="String(burnIn)"
                :disabled="busy !== null"
                title="Името, времето и секторите в клипа и снимката"
                @click="$emit('burn-in', !burnIn)"
            >
                Надписи
            </button>
            <div v-if="cameraOptions.length" class="flex rounded-lg bg-zinc-900 p-0.5" role="group" aria-label="Камера">
                <button
                    v-for="option in cameraOptions"
                    :key="option.id"
                    type="button"
                    :class="[cameraButtonClass, camera === option.id ? 'bg-[#e10600] text-white' : 'text-zinc-300 hover:text-white']"
                    :aria-pressed="String(camera === option.id)"
                    @click="$emit('camera', option.id)"
                >
                    {{ option.label }}
                </button>
            </div>
            <button
                type="button"
                :class="[buttonClass, 'border border-zinc-700 text-zinc-100 hover:bg-zinc-800']"
                :disabled="!canPhoto || busy !== null"
                @click="$emit('photo')"
            >
                <span aria-hidden="true">📷</span> {{ busy === 'photo' ? 'Снимка…' : 'Снимка' }}
            </button>
            <button
                type="button"
                :class="[buttonClass, 'border border-zinc-700 text-zinc-100 hover:bg-zinc-800']"
                :disabled="!canClip || busy !== null"
                @click="$emit('clip')"
            >
                <span aria-hidden="true">📹</span> {{ busy === 'clip' ? 'Записва…' : `Клип ${CAPTURE_CLIP_SECONDS} с` }}
            </button>
            <button
                type="button"
                :class="[buttonClass, 'border border-zinc-600 text-zinc-200 hover:bg-zinc-800']"
                @click="$emit('exit')"
            >
                Изход (K)
            </button>
            <p class="ml-2 hidden max-w-[16rem] text-[11px] leading-snug text-zinc-500 xl:block">
                Изключи линиите за OBS. Клипът е WebM — за Instagram от телефон го конвертирай.
            </p>
            <p v-if="note" class="ml-2 text-[11px] font-semibold text-amber-300" role="status">{{ note }}</p>
        </div>

        <!-- The guides: shaded where the platform covers the frame, outlined crops. -->
        <div
            v-if="guideLayerStyle && rects.length"
            class="pointer-events-none fixed z-[55] overflow-hidden"
            :style="guideLayerStyle"
            aria-hidden="true"
        >
            <div
                v-for="rect in rects"
                :key="rect.id"
                class="absolute"
                :class="rect.kind === 'crop'
                    ? 'border-2 border-dashed border-white/80'
                    : rect.approximate
                        ? 'border border-dashed border-amber-300/70 bg-amber-400/10'
                        : 'border border-dashed border-sky-300/70 bg-black/35'"
                :style="rectStyle(rect)"
            >
                <!-- Crops label their lower right corner (two nested crops share
                     the upper left); a narrow column reads top to bottom. -->
                <span
                    class="absolute max-h-full max-w-full overflow-hidden whitespace-nowrap rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-semibold leading-tight text-white"
                    :class="[
                        rect.kind === 'crop' ? 'bottom-1 right-1' : 'left-1 top-1',
                        rect.width < 120 ? '[writing-mode:vertical-rl]' : '',
                    ]"
                >
                    {{ rect.label }}
                </span>
            </div>
        </div>
    </div>
</template>
