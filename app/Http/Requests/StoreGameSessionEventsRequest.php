<?php

declare(strict_types=1);

namespace App\Http\Requests;

use App\Models\GameFailure;
use App\Models\GameSession;
use App\Models\GameSessionEvent;
use App\Models\GameVisit;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;
use Illuminate\Validation\Validator;

class StoreGameSessionEventsRequest extends FormRequest
{
    private const MAX_EVENTS = 30;

    /** All elements of a batch, at every depth. 30 events with every key the rules know are 1,200. */
    private const MAX_ELEMENTS = 1500;

    public function authorize(): bool
    {
        $session = $this->route('session');
        abort_unless($session instanceof GameSession && $session->user_id === $this->user()?->id, 404);

        return ! $this->user()->isBanned();
    }

    /**
     * W4.18's numbers stay coarse whatever the client sent (load times to
     * 100 ms, the longest frame to 10 ms): rounded here, before the rules,
     * exactly like a guest start's (GameVisit::coarseNumbers). Anything that
     * is not an event with a data array is left for the rules to judge.
     *
     * A batch no page can send is refused here: the validator unfolds each of
     * the forty events.* rules over every element before it looks at max:30,
     * so 2 KB of zeros would hold a PHP process for seconds.
     */
    protected function prepareForValidation(): void
    {
        $events = $this->input('events');

        if (! is_array($events)) {
            return;
        }

        abort_if(count($events) > self::MAX_EVENTS || count($events, COUNT_RECURSIVE) > self::MAX_ELEMENTS, 422);

        foreach ($events as $index => $event) {
            if (is_array($event) && is_array($event['data'] ?? null)) {
                $events[$index]['data'] = GameVisit::coarseNumbers($event['data']);
            }
        }

        $this->merge(['events' => $events]);
    }

    /**
     * Числата са `decimal:0,4`, не голо `numeric`: `numeric|between` приема и
     * низ „0.000…1" от 200 kB, който щеше да легне дословно в JSON колоната.
     *
     * @return array<string, mixed>
     */
    public function rules(): array
    {
        $rules = [
            'events' => ['required', 'array', 'list', 'min:1', 'max:'.self::MAX_EVENTS],
            'events.*' => ['required', 'array:sequence,type,active_ms,data'],
            'events.*.sequence' => ['required', 'integer', 'between:1,4096', 'distinct'],
            'events.*.type' => ['required', Rule::in(array_keys(GameSessionEvent::LABELS))],
            'events.*.active_ms' => ['required', 'integer', 'between:0,14400000'],
            'events.*.data' => ['sometimes', 'array:phase,sector,progress,speed,lap_ms,max_speed,frame_ms,render_scale,quality_tier,cadence_releases,lap_valid,lap_number,race_position,warnings,error_code,save_status,stage,recovery,detail,orientation,fullscreen,visible,canvas_width,canvas_height,load_ms,warmup_ms,chunk_ms,glb_ms,tex_ms,programs,long_frame_ms,stage_changes,audio_state,audio_model,muted'],
            'events.*.data.phase' => ['sometimes', Rule::in(['formation', 'flying', 'finished'])],
            'events.*.data.sector' => ['sometimes', 'integer', 'between:1,3'],
            'events.*.data.progress' => ['sometimes', 'decimal:0,4', 'between:0,1'],
            'events.*.data.speed' => ['sometimes', 'decimal:0,4', 'between:0,500'],
            'events.*.data.lap_ms' => ['sometimes', 'nullable', 'integer', 'between:1,14400000'],
            'events.*.data.max_speed' => ['sometimes', 'decimal:0,4', 'between:0,500'],
            'events.*.data.frame_ms' => ['sometimes', 'decimal:0,4', 'between:0,10000'],
            'events.*.data.render_scale' => ['sometimes', 'decimal:0,4', 'between:0,4'],
            'events.*.data.quality_tier' => ['sometimes', Rule::in(['low-power', 'auto-full', 'auto-balanced', 'auto-safe', 'manual'])],
            // Cadence-lock releases this run (Game.cadenceReleases): the phone
            // governor's cliff that the FEATURE_GAME_VISUALS_V2 soak is judged by.
            'events.*.data.cadence_releases' => ['sometimes', 'integer', 'between:0,1000'],
            'events.*.data.lap_valid' => ['sometimes', 'boolean'],
            'events.*.data.lap_number' => ['sometimes', 'integer', 'between:0,100'],
            'events.*.data.race_position' => ['sometimes', 'integer', 'between:1,6'],
            'events.*.data.warnings' => ['sometimes', 'integer', 'between:0,100'],
            'events.*.data.error_code' => ['sometimes', 'string', 'max:64', 'regex:/^[a-z0-9_:-]+$/'],
            'events.*.data.save_status' => ['sometimes', 'string', 'max:32', 'regex:/^[a-z0-9_-]+$/'],
            // Failure context for `error` events (white-screen fix, Wave 2).
            // error_code above stays a regex on purpose: one unknown value
            // rejects the whole batch and sessionTracker retries that batch
            // forever, so a strict enum would silently stall the run's telemetry.
            'events.*.data.stage' => ['sometimes', 'string', Rule::in(GameFailure::STAGES)],
            'events.*.data.recovery' => ['sometimes', 'string', Rule::in(GameFailure::RECOVERIES)],
            'events.*.data.detail' => ['sometimes', 'string', 'max:64', 'regex:/^[a-z0-9_:-]+$/'],
            'events.*.data.orientation' => ['sometimes', Rule::in(GameFailure::ORIENTATIONS)],
            'events.*.data.fullscreen' => ['sometimes', 'boolean'],
            'events.*.data.visible' => ['sometimes', 'boolean'],
            'events.*.data.canvas_width' => ['sometimes', 'integer', 'between:0,16384'],
            'events.*.data.canvas_height' => ['sometimes', 'integer', 'between:0,16384'],
            // W4.18, the sound at a run's end (the terminal events). Words, not
            // an enum, for error_code's reason above: one unknown word must
            // not stall the run's telemetry. Digits and '-' too: the engine
            // models are named 'v10' and 'v6-hybrid' (sound.js ENGINE_ERAS).
            'events.*.data.audio_state' => ['sometimes', 'nullable', 'string', 'regex:/^[a-z0-9_-]{1,16}$/D'],
            'events.*.data.audio_model' => ['sometimes', 'nullable', 'string', 'regex:/^[a-z0-9_-]{1,16}$/D'],
            'events.*.data.muted' => ['sometimes', 'nullable', 'boolean'],
        ];

        // W4.18, the first minute: the load numbers on `started`; programs,
        // the longest frame and the quality steps on the first heartbeat at
        // or after 60 s. Already rounded by prepareForValidation.
        foreach (GameVisit::NUMBER_LIMITS as $key => $limit) {
            $rules["events.*.data.{$key}"] = ['sometimes', 'nullable', 'integer:strict', 'between:0,'.$limit['max']];
        }

        return $rules;
    }

    public function after(): array
    {
        return [function (Validator $validator): void {
            foreach ((array) $this->input('events', []) as $index => $event) {
                if (! is_array($event)) {
                    continue;
                }
                if (($event['type'] ?? null) === 'lap_completed') {
                    // lap_ms може да е null (бойната първа обиколка на
                    // състезанието е без време), но ключът трябва да е подаден.
                    foreach (['lap_valid', 'lap_number'] as $field) {
                        if (! isset($event['data'][$field])) {
                            $validator->errors()->add("events.{$index}.data.{$field}", 'Липсват данни за завършената обиколка.');
                        }
                    }
                    if (! is_array($event['data'] ?? null) || ! array_key_exists('lap_ms', $event['data'])) {
                        $validator->errors()->add("events.{$index}.data.lap_ms", 'Липсват данни за завършената обиколка.');
                    }
                }
                if (($event['type'] ?? null) === 'race_completed' && $this->route('session')?->mode !== GameSession::MODE_RACE) {
                    $validator->errors()->add("events.{$index}.type", 'Това каране не е състезание.');
                }
            }
        }];
    }
}
