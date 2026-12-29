<?php

declare(strict_types=1);

namespace App\Http\Requests;

use App\Models\GameSession;
use App\Models\GameVisit;
use App\Support\AttributionLabel;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;

/**
 * Отваряне на играта (view — всеки) или гост-„Карай" (start — само без
 * акаунт; регистрираните стартове са в game_sessions). Отварянето се брои
 * от клиента, не от контролера: hover prefetch-ът на менюто прави заявка
 * към /game, която после се ползва като самата навигация — сървърът не
 * може да различи „надвесен курсор" от „влязъл". Mount-ът на страницата може.
 *
 * After a start, a guest's page load reports how far it got on that track
 * (`sector1`, `lap`) and anyone's share (`share`). Every kind but `view` names
 * its track. The guest-only kinds (GameVisit::GUEST_ONLY_KINDS) are refused
 * for a signed-in player, whose attempts and progress are in game_sessions.
 *
 * Every kind may carry the page load's link labels (`src`, `utm_*`) and the
 * track the link named (`landing`). Those come from URLs anyone can write, so
 * a malformed label is dropped in prepareForValidation instead of failing the
 * whole visit; the rules below then only ever see clean values or null.
 * Click identifiers (fbclid, gclid) are not in the rules, so validated()
 * never returns them.
 *
 * W4.18: `data` is allowed on two kinds only (GameVisit::dataKeys). A start
 * carries the load numbers, or, posted 60 s later, only the first minute's
 * numbers; a clip carries its outcome. Every other key is refused, and the
 * numbers are rounded before the rules run, so they stay coarse whatever the
 * client sent.
 */
class StoreGameVisitRequest extends FormRequest
{
    public function authorize(): bool
    {
        return ! in_array($this->input('kind'), GameVisit::GUEST_ONLY_KINDS, true) || $this->user() === null;
    }

    protected function prepareForValidation(): void
    {
        $clean = [];

        foreach (GameVisit::ATTRIBUTION_LABELS as $field => $maxLength) {
            if ($this->has($field)) {
                $clean[$field] = AttributionLabel::normalize($this->input($field), $maxLength);
            }
        }

        if ($this->has('landing')) {
            $landing = AttributionLabel::normalize($this->input('landing'), 64);
            $clean['landing'] = $landing !== null && in_array($landing, $this->trackSlugs(), true) ? $landing : null;
        }

        $data = $this->input('data');

        if (is_array($data)) {
            $clean['data'] = GameVisit::coarseNumbers($data);
        }

        $this->merge($clean);
    }

    /**
     * @return array<string, mixed>
     */
    public function rules(): array
    {
        $kind = $this->input('kind');
        $dataKeys = is_string($kind) ? GameVisit::dataKeys($kind) : [];

        $rules = [
            'kind' => ['required', Rule::in(GameVisit::KINDS)],
            'track' => ['exclude_unless:kind,'.implode(',', GameVisit::TRACK_KINDS), 'required', 'string', Rule::in($this->trackSlugs())],
            'device' => ['required', 'string', Rule::in([GameSession::DEVICE_MOBILE, GameSession::DEVICE_DESKTOP])],
            'landing' => ['nullable', 'string', Rule::in($this->trackSlugs())],
            'data' => $dataKeys === []
                ? ['prohibited']
                : [$kind === GameVisit::KIND_CLIP ? 'required' : 'nullable', 'array:'.implode(',', $dataKeys)],
            'data.outcome' => ['required_if:kind,'.GameVisit::KIND_CLIP, 'string', Rule::in(GameVisit::CLIP_OUTCOMES)],
        ];

        foreach (GameVisit::NUMBER_LIMITS as $key => $limit) {
            $rules["data.{$key}"] = ['nullable', 'integer:strict', 'between:0,'.$limit['max']];
        }

        foreach (GameVisit::ATTRIBUTION_LABELS as $field => $maxLength) {
            $rules[$field] = ['nullable', 'string', 'max:'.$maxLength, 'regex:'.AttributionLabel::PATTERN];
        }

        return $rules;
    }

    /**
     * The validated `data`, null values kept: a start whose data names only
     * first-minute keys is the page's 60-s post, even when every value is
     * null, and must never count as another attempt.
     *
     * @return array<string, int|string|null>
     */
    public function visitData(): array
    {
        $data = $this->validated('data');

        return is_array($data) ? $data : [];
    }

    /**
     * @return list<string>
     */
    private function trackSlugs(): array
    {
        return array_map('strval', array_keys((array) config('game.tracks', [])));
    }
}
