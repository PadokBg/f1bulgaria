/**
 * Обща преценка „това телефон/таблет ли е?" за Game.js И Game/Index.vue.
 *
 * Отделен модул без three.js: Vue страницата го импортира статично (за
 * контролите), без да дърпа целия game chunk в основния бъндъл. Разминаване
 * между двата детектора даваше десктоп рендер с мобилни контроли (iPad).
 */

/**
 * Телефон/таблет: UA токен ИЛИ тъч + coarse pointer. iPadOS 13+ Safari се
 * представя за Macintosh (без 'iPad'/'Mobile' в UA) — тъч проверката хваща
 * и него.
 *
 * @returns {boolean}
 */
export function isMobileDevice() {
    return (
        /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '') ||
        (navigator.maxTouchPoints > 0 && window.matchMedia('(pointer: coarse)').matches)
    );
}

/**
 * Груба евристика за слабо устройство (телефон / малко CPU ядра) — ползва се, за
 * да се смъкне post-processing-ът там, където fill-rate-ът е тесен. Мобилната
 * преценка е ОБЩАТА с Vue (isMobileDevice) — иначе iPad получаваше десктоп рендер
 * (composer, HDRI, 1024 сенки) с мобилни контроли. Game.js решава с нея, а
 * лобито пита същото, преди да изтегли природата (naturePrefetch.js).
 *
 * @returns {boolean}
 */
export function isLowPowerDevice() {
    const fewCores = (navigator.hardwareConcurrency || 8) <= 4;
    const memory = Number(navigator.deviceMemory);
    const lowMemory = Number.isFinite(memory) && memory > 0 && memory <= 4;

    return isMobileDevice() || fewCores || lowMemory;
}
