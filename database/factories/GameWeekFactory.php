<?php

declare(strict_types=1);

namespace Database\Factories;

use App\Models\GameWeek;
use Carbon\WeekDay;
use Illuminate\Database\Eloquent\Factories\Factory;
use Illuminate\Support\Carbon;

/**
 * @extends Factory<GameWeek>
 */
class GameWeekFactory extends Factory
{
    /**
     * A rotation week starting on the Wednesday of the current week, like the
     * ones WeekTrackResolver builds.
     *
     * @return array<string, mixed>
     */
    public function definition(): array
    {
        $startsAt = Carbon::now('UTC')->startOfWeek(WeekDay::Wednesday);

        return [
            'iso_week' => $startsAt->format('o-\WW'),
            'kind' => GameWeek::KIND_ROTATION,
            'track_slug' => 'monza',
            'starts_at' => $startsAt,
            'ends_at' => $startsAt->copy()->addWeek(),
        ];
    }
}
