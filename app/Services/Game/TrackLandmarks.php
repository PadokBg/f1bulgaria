<?php

declare(strict_types=1);

namespace App\Services\Game;

/**
 * The landmarks block of one circuit: the cached Overpass answer of
 * game:fetch-landmarks plus the circuit's entry in config/game-landmarks.php.
 * Beside it lies {slug}.extra.json, made once from a second and wider query
 * (December 2026): the outlines the first answer lacks, and the heights of
 * houses. No command writes it.
 *
 * game:generate-tracks and game:build-landmarks both ask here, so the two
 * cannot write different roadsides.
 */
class TrackLandmarks
{
    public function __construct(
        private readonly CircuitGeoJson $geoJson,
        private readonly CircuitProjection $projection,
        private readonly LandmarkBuilder $builder,
    ) {}

    /**
     * From the circuit's GPS line, as game:generate-tracks lays it.
     *
     * @param  array<string, mixed>  $feature  GeoJSON feature
     * @param  array<string, mixed>  $config  The circuit's entry of config game.tracks
     * @return array<string, mixed>|null Null without a cached answer
     */
    public function forFeature(string $slug, array $feature, array $config, float $spacing): ?array
    {
        $coords = $this->geoJson->withoutClosingDuplicate(
            $this->geoJson->longestLine($feature['geometry'])
        );
        $project = $this->projection->projectionFor($coords);
        $line = $this->projection->resample($this->projection->projectToMetres($coords, $project), $spacing);

        return $this->forLine($slug, $line, $project, $config, $spacing);
    }

    /**
     * @param  array<int, array<int, float>>  $line  Resampled centreline [x, z], from the first GPS point
     * @param  callable(float, float): array{0: float, 1: float}  $project
     * @param  array<string, mixed>  $config
     * @return array<string, mixed>|null Null without a cached answer
     *
     * @throws \JsonException When the cached answer is damaged
     * @throws \UnexpectedValueException When the plan does not fit it
     */
    public function forLine(string $slug, array $line, callable $project, array $config, float $spacing): ?array
    {
        $path = storage_path("app/game/landmarks/{$slug}.json");

        if (! file_exists($path)) {
            return null;
        }

        $plan = $this->planFor($slug);
        $raw = $this->cached($path);
        $extra = storage_path("app/game/landmarks/{$slug}.extra.json");
        $raw['extra'] = ($plan['second_map'] ?? true) && file_exists($extra) ? $this->cached($extra) : [];
        $start = $this->projection->startRow(count($line), (float) ($config['start_offset'] ?? 0), $spacing);
        $lap = new LapFrame([...array_slice($line, $start), ...array_slice($line, 0, $start)], $spacing, (float) $config['width']);

        return $this->builder->build(
            $raw,
            $line,
            $project,
            (float) config('game.landmarks.radius', 400),
            $lap,
            $plan,
        );
    }

    /**
     * @return array<string, mixed>
     *
     * @throws \JsonException
     */
    private function cached(string $path): array
    {
        return json_decode((string) file_get_contents($path), true, 512, JSON_THROW_ON_ERROR);
    }

    /**
     * The circuit's plan with the rules all circuits share filled in, and with
     * the rows that wait for other code once they are switched on.
     *
     * @return array<string, mixed>
     */
    private function planFor(string $slug): array
    {
        /** @var array<string, mixed> $rules */
        $rules = config('game-landmarks');
        $own = $rules['tracks'][$slug] ?? [];
        $later = $own['later'] ?? ['on' => false];

        if ($later['on']) {
            $own['trees'] = [
                ...$own['trees'] ?? [],
                ...$later['trees'] ?? [],
                'planted' => [...$own['trees']['planted'] ?? [], ...$later['trees']['planted'] ?? []],
            ];
            $own['scenery'] = [...$own['scenery'] ?? [], ...$later['scenery'] ?? []];
        }

        // The first hundred metres beside the road have a block of their own.
        $near = $rules['near'][$slug] ?? [];
        $own['scenery'] = [...$own['scenery'] ?? [], ...$near['rows'] ?? []];

        return [
            ...$own,
            ...(isset($near['look']) ? ['near' => $near['look']] : []),
            'ring_points' => $rules['ring_points'],
            'houses' => [...$rules['houses'], ...$own['houses'] ?? []],
            'trees' => [...$rules['trees'], ...$own['trees'] ?? []],
        ];
    }
}
