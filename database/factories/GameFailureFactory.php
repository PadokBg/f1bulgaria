<?php

declare(strict_types=1);

namespace Database\Factories;

use App\Models\GameFailure;
use App\Models\GameSession;
use Illuminate\Database\Eloquent\Factories\Factory;

/**
 * @extends Factory<GameFailure>
 */
class GameFailureFactory extends Factory
{
    /**
     * @return array<string, mixed>
     */
    public function definition(): array
    {
        return [
            'visitor_key' => hash('sha256', fake()->uuid()),
            'user_id' => null,
            'game_session_id' => null,
            'stage' => 'create',
            'reason' => 'webgl2_unavailable',
            'recovery' => 'none',
            'device' => GameSession::DEVICE_DESKTOP,
            'mode' => null,
            'track_slug' => 'monza',
            'detail' => null,
            'attempt' => 1,
            'elapsed_ms' => 1200,
            'context' => ['browser' => 'chrome', 'os' => 'windows', 'webgl2' => false],
            'created_at' => now(),
        ];
    }

    public function contextLost(): static
    {
        return $this->state([
            'stage' => 'launch',
            'reason' => 'context_lost',
            'recovery' => 'rebuilt',
            'device' => GameSession::DEVICE_MOBILE,
            'mode' => GameSession::MODE_RACE,
            'context' => ['browser' => 'chrome', 'os' => 'android', 'webgl2' => true, 'gpu_family' => 'powervr', 'orientation' => 'portrait'],
        ]);
    }

    /** @param array<string, bool|int|float|string> $context */
    public function withContext(array $context): static
    {
        return $this->state(fn (array $attributes): array => ['context' => [...$attributes['context'], ...$context]]);
    }
}
