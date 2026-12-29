import { nextTick } from 'vue';

/**
 * After a refused form: the focus goes to the first wrong field in the order
 * of the page, so a keyboard or a screen reader stands where the repair is.
 * The id of a field is its key in Laravel's errors.
 *
 * @param {Record<string, string>} errors
 */
export async function focusFirstError(errors) {
    await nextTick();

    [...document.querySelectorAll('form [id]')].find((field) => field.id in errors)?.focus();
}
