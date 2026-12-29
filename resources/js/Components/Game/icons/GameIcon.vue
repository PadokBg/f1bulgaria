<script>
/**
 * The game's small line icons, in place of emoji (step 7, W1.10, ux-14).
 * Emoji draw per platform: ◀ ▶ came out as blue keycaps, 🎥 as a purple film
 * camera, and 🔇/📷 at 9–10 px in the desktop strip could not be read. These
 * follow the toolbar's existing fullscreen and flicker icons: a 24-unit box,
 * stroke 2, round ends and joins (they round the boxes' corners too),
 * currentColor.
 */
const ICONS = Object.freeze({
    'chevron-left': ['M14.5 5.5 8 12l6.5 6.5'],
    'chevron-right': ['M9.5 5.5 16 12l-6.5 6.5'],
    // A speaker with its sound waves, or with a cross.
    'sound-on': ['M4 9.5h3.5L12 6v12l-4.5-3.5H4z', 'M15.5 9.5a3.5 3.5 0 0 1 0 5', 'M18 7a7 7 0 0 1 0 10'],
    'sound-off': ['M4 9.5h3.5L12 6v12l-4.5-3.5H4z', 'M15.5 9.5l5 5', 'M20.5 9.5l-5 5'],
    // A video camera: the camera view (cockpit or chase) and the clip.
    camera: ['M3 7h11v10H3z', 'M14 10.5l6-3v9l-6-3'],
    // A still camera: the photo of the frame.
    photo: ['M3 8h4l1.5-2.5h7L17 8h4v11H3z', 'M15.5 13a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0z'],
    // A screen with a play mark: the TV replay.
    replay: ['M3 4.5h18v12H3z', 'M10.5 8v5l4-2.5z', 'M8 20h8'],
    // An arrow out of a tray.
    share: ['M5 12v8h14v-8', 'M12 15V3.5', 'M8 7.5l4-4 4 4'],
    pause: ['M9 5.5v13', 'M15 5.5v13'],
});
</script>

<script setup>
/**
 * Decorative only (aria-hidden): the control around it carries the label.
 * Inline like the emoji it replaces, 1em by default; a class such as
 * `h-5 w-5` sets the size (CSS beats the SVG size attributes).
 */
defineProps({
    /** @type {'chevron-left'|'chevron-right'|'sound-on'|'sound-off'|'camera'|'photo'|'replay'|'share'|'pause'} */
    name: { type: String, required: true },
});
</script>

<template>
    <svg
        class="inline-block shrink-0"
        viewBox="0 0 24 24"
        width="1em"
        height="1em"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
    >
        <path v-for="d in ICONS[name]" :key="d" :d="d" />
    </svg>
</template>
