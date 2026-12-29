<?php

declare(strict_types=1);

namespace App\Http\Requests;

use App\Models\GameRaceRecord;
use App\Services\Game\LeaderboardService;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;
use Illuminate\Validation\Validator;

class StoreGameRaceRequest extends FormRequest
{
    /** Максималната скорост на болида, m/s — същата като при обиколките. */
    private const MAX_SPEED = 92.0;

    public function authorize(): bool
    {
        return $this->user() !== null && ! $this->user()->isBanned();
    }

    /**
     * Клиентът НЕ праща общото време: сървърът го смята от чистото време и
     * наказанията, а валидацията после го заменя с преиграното.
     *
     * level and laps name the board (W3.4). Absent means today's race,
     * champion · 3, exactly as an absent trace header does; the replay then
     * has to agree with them (ValidateGameRaceJob), so a claimed board the
     * trace did not drive is rejected.
     *
     * @return array<string, mixed>
     */
    public function rules(): array
    {
        $opponents = (int) config('game.race.opponents', 5);

        return [
            'track' => ['required', 'string', Rule::in(array_keys((array) config('game.tracks', [])))],
            // Таванът е 20-минутният запис на клиента (MAX_RACE_TICKS в race.js).
            'race_ms' => ['required', 'integer', 'min:30000', 'max:1200000'],
            'penalties' => ['required', 'integer', 'min:0', 'max:3000'],
            'position' => ['required', 'integer', 'min:1', 'max:'.($opponents + 1)],
            // 20 минути × 120 Hz × 2 байта в base64 ≈ 384 KB + JSON обвивката.
            'trace' => ['required', 'string', 'max:400000'],
            'sim_version' => ['required', 'integer', Rule::in([(int) config('game.sim_version', 3)])],
            'race_version' => ['required', 'integer', Rule::in([(int) config('game.race_version', 1)])],
            'level' => ['nullable', 'string', Rule::in(array_keys((array) config('game.race.levels', [])))],
            'laps' => ['nullable', 'integer', Rule::in(array_map('intval', (array) config('game.race.formats', [])))],
        ];
    }

    public function withValidator(Validator $validator): void
    {
        $validator->after(function (Validator $validator): void {
            $raceMs = $this->input('race_ms');

            if (! is_numeric($raceMs) || $validator->errors()->has('laps')) {
                return;
            }

            // Под обиколки × дължина / максимална скорост е физически
            // невъзможно — базова защита, пълната е преиграването. A sprint
            // is one lap, so its floor is a third of the full race's.
            $length = $this->trackLengthMeters((string) $this->input('track'));
            $laps = $this->laps();

            if ($length !== null && (int) $raceMs < (int) floor($laps * $length / self::MAX_SPEED * 1000)) {
                $validator->errors()->add('race_ms', 'Времето е неправдоподобно бързо за тази писта.');
            }
        });
    }

    /** The board's level: the validated value, or today's race. */
    public function level(): string
    {
        $level = $this->validated('level');

        return is_string($level) ? $level : GameRaceRecord::DEFAULT_LEVEL;
    }

    /**
     * The board's lap count: the posted value, or today's 3-lap race. Read
     * with the same filter the integer rule uses, so the floor above and the
     * stored board can never disagree with what passed validation.
     */
    public function laps(): int
    {
        $laps = filter_var($this->input('laps'), FILTER_VALIDATE_INT);

        return is_int($laps) ? $laps : GameRaceRecord::DEFAULT_LAPS;
    }

    private function trackLengthMeters(string $slug): ?float
    {
        foreach (app(LeaderboardService::class)->trackIndex() as $track) {
            if (($track['slug'] ?? null) === $slug && isset($track['length'])) {
                return (float) $track['length'];
            }
        }

        return null;
    }
}
