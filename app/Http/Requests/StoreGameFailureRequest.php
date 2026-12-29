<?php

declare(strict_types=1);

namespace App\Http\Requests;

use App\Models\GameFailure;
use App\Models\GameSession;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;

/**
 * The failure beacon (resources/js/game/failureBeacon.js). Open to guests:
 * the failures we cannot see today happen before an account or a run exists.
 *
 * A strict allow-list: every value is an enum, a bounded integer or a short
 * lowercase code, and `context` rejects unknown keys. That keeps free text
 * (raw error messages, the user agent, the GPU renderer string) out of the
 * table by construction, which is what the privacy policy promises.
 */
class StoreGameFailureRequest extends FormRequest
{
    public function authorize(): bool
    {
        return true;
    }

    /**
     * @return array<string, mixed>
     */
    public function rules(): array
    {
        return [
            'stage' => ['required', 'string', Rule::in(GameFailure::STAGES)],
            'reason' => ['required', 'string', Rule::in(GameFailure::REASONS)],
            'recovery' => ['required', 'string', Rule::in(GameFailure::RECOVERIES)],
            'device' => ['required', 'string', Rule::in([GameSession::DEVICE_MOBILE, GameSession::DEVICE_DESKTOP])],
            'track' => ['sometimes', 'nullable', 'string', Rule::in(array_keys((array) config('game.tracks', [])))],
            'mode' => ['sometimes', 'nullable', 'string', Rule::in([GameSession::MODE_SOLO, GameSession::MODE_RACE])],
            'session_client_id' => ['sometimes', 'nullable', 'uuid'],
            'attempt' => ['sometimes', 'integer', 'between:1,50'],
            'elapsed_ms' => ['sometimes', 'nullable', 'integer', 'between:0,14400000'],
            'detail' => ['sometimes', 'nullable', 'string', 'max:64', 'regex:/^[a-z0-9_:-]+$/'],
            'context' => ['sometimes', 'nullable', 'array:viewport_width,viewport_height,pixel_ratio,browser,os,graphics,render_tier,low_power,webgl2,max_textures,gpu_family,orientation,fullscreen,visible,canvas_width,canvas_height,rebuild_ms'],
            'context.viewport_width' => ['sometimes', 'nullable', 'integer', 'between:1,16384'],
            'context.viewport_height' => ['sometimes', 'nullable', 'integer', 'between:1,16384'],
            'context.pixel_ratio' => ['sometimes', 'nullable', 'decimal:0,4', 'between:0.1,10'],
            'context.browser' => ['sometimes', 'nullable', Rule::in(array_keys(GameSession::BROWSER_LABELS))],
            'context.os' => ['sometimes', 'nullable', Rule::in(array_keys(GameSession::OS_LABELS))],
            'context.graphics' => ['sometimes', 'nullable', Rule::in(['auto', 'low', 'medium', 'high', 'ultra'])],
            'context.render_tier' => ['sometimes', 'nullable', Rule::in(array_keys(GameSession::RENDER_TIER_LABELS))],
            'context.low_power' => ['sometimes', 'nullable', 'boolean'],
            'context.webgl2' => ['sometimes', 'nullable', 'boolean'],
            'context.max_textures' => ['sometimes', 'nullable', 'integer', 'between:0,256'],
            'context.gpu_family' => ['sometimes', 'nullable', Rule::in(GameFailure::GPU_FAMILIES)],
            'context.orientation' => ['sometimes', 'nullable', Rule::in(GameFailure::ORIENTATIONS)],
            'context.fullscreen' => ['sometimes', 'nullable', 'boolean'],
            'context.visible' => ['sometimes', 'nullable', 'boolean'],
            'context.canvas_width' => ['sometimes', 'nullable', 'integer', 'between:0,16384'],
            'context.canvas_height' => ['sometimes', 'nullable', 'integer', 'between:0,16384'],
            // Milliseconds to the re-armed start. The clock starts at the lost
            // context, or when the page is visible again or the result is left,
            // whichever is later (recoveryPolicy.js rebuildDuration);
            // failureBeacon.js clamps to the same two minutes.
            'context.rebuild_ms' => ['sometimes', 'nullable', 'integer', 'between:0,120000'],
        ];
    }
}
