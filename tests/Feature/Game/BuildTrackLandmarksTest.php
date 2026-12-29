<?php

declare(strict_types=1);

use App\Services\Game\PlanRing;
use App\Services\Game\TrackFileLandmarks;
use Illuminate\Support\Facades\File;

/**
 * The track files are what the anti-cheat replays laps against. game:build-landmarks may change one object in them; these
 * tests hold it to that on the real files, all 24 of them.
 */
beforeEach(function () {
    $this->tracks = storage_path('framework/testing/tracks-'.bin2hex(random_bytes(4)));
    File::ensureDirectoryExists($this->tracks);
});

afterEach(function () {
    File::deleteDirectory($this->tracks);
});

/** A real track file in the test's own folder. */
function copyTrackFile(string $slug, string $folder): string
{
    File::copy(public_path("game-tracks/{$slug}.json"), "{$folder}/{$slug}.json");

    return "{$folder}/{$slug}.json";
}

/**
 * A shipped track file, decoded.
 *
 * @return array<string, mixed>
 */
function shippedTrack(string $slug): array
{
    return json_decode((string) file_get_contents(public_path("game-tracks/{$slug}.json")), true, 512, JSON_THROW_ON_ERROR);
}

it('finds every shipped file as the cached map and the config give it, inside its size line', function () {
    $this->artisan('game:build-landmarks', ['--check' => true])->assertSuccessful();
});

it('puts the table of free ground only into the file it was measured on', function () {
    $path = copyTrackFile('jeddah', $this->tracks);
    $shipped = (string) file_get_contents($path);

    expect(shippedTrack('jeddah')['landmarks']['near']['r'])->toBe(config('game-near-rooms.jeddah.r'));

    config(['game-near-rooms.jeddah.of' => 'another file']);
    $this->artisan('game:build-landmarks', ['slug' => 'jeddah', '--tracks' => $this->tracks])
        ->expectsOutputToContain('без таблица на свободната земя')
        ->assertSuccessful();

    $table = ',"r":'.json_encode(config('game-near-rooms.jeddah.r'));
    expect(file_get_contents($path))->toBe(str_replace($table, '', $shipped))->not->toBe($shipped);
});

it('replaces the landmarks object and not one byte around it', function () {
    $path = copyTrackFile('jeddah', $this->tracks);
    $files = app(TrackFileLandmarks::class);
    [$before, $shipped, $after] = $files->split((string) file_get_contents($path));
    file_put_contents($path, $before.'{"grandstands":[],"buildings":[[[1,2],[3,4],[5,"}\\"{"]]],"trees":[]}'.$after);

    $this->artisan('game:build-landmarks', ['slug' => 'jeddah', '--tracks' => $this->tracks])->assertSuccessful();

    expect(file_get_contents($path))->toBe($before.$shipped.$after)
        ->and(File::files($this->tracks))->toHaveCount(1);
});

it('writes nothing under --check and says that the file is not the built one', function () {
    $path = copyTrackFile('jeddah', $this->tracks);
    $edited = str_replace('"grandstands":[', '"grandstands":[[[0,0],[9,0],[9,9]],', (string) file_get_contents($path));
    file_put_contents($path, $edited);

    $this->artisan('game:build-landmarks', ['slug' => 'jeddah', '--check' => true, '--tracks' => $this->tracks])
        ->expectsOutputToContain('пусни game:build-landmarks')
        ->assertFailed();

    expect(file_get_contents($path))->toBe($edited);
});

it('refuses a file whose points are not the pinned ones', function () {
    $path = copyTrackFile('jeddah', $this->tracks);
    $contents = (string) file_get_contents($path);
    $moved = substr($contents, 0, -3).'1]]}';
    file_put_contents($path, $moved);

    $this->artisan('game:build-landmarks', ['slug' => 'jeddah', '--tracks' => $this->tracks])
        ->expectsOutputToContain('нищо не е записано')
        ->assertFailed();

    expect($moved)->not->toBe($contents)
        ->and(file_get_contents($path))->toBe($moved);
});

it('refuses a file that would pass its size line', function () {
    $path = copyTrackFile('jeddah', $this->tracks);
    $empty = preg_replace('/"grandstands":\[.*?\]\]\]/', '"grandstands":[]', (string) file_get_contents($path), 1);
    file_put_contents($path, $empty);
    config(['game-landmarks.tracks.jeddah.gzip' => 5000]);

    $this->artisan('game:build-landmarks', ['slug' => 'jeddah', '--tracks' => $this->tracks])
        ->expectsOutputToContain('при таван 5000')
        ->assertFailed();

    expect(file_get_contents($path))->toBe($empty);
});

it('says so when a circuit has no cached map', function () {
    copyTrackFile('jeddah', $this->tracks);
    $this->app->useStoragePath($this->tracks);
    File::ensureDirectoryExists("{$this->tracks}/app");
    File::copy(base_path('storage/app/bacinger-circuits.geojson'), "{$this->tracks}/app/bacinger-circuits.geojson");

    $this->artisan('game:build-landmarks', ['slug' => 'jeddah', '--tracks' => $this->tracks])
        ->expectsOutputToContain('game:fetch-landmarks')
        ->assertFailed();

    $this->app->useStoragePath(base_path('storage'));
});

it('does not know a circuit that is not in the config', function () {
    $this->artisan('game:build-landmarks', ['slug' => 'nurburgring'])->assertFailed();
});

it('keeps every planted tree 95 m from the road, and at Marina Bay the old ones too', function (string $slug) {
    $track = shippedTrack($slug);
    $trees = $track['landmarks']['trees'];
    $plan = config("game-landmarks.tracks.{$slug}.trees");
    config(["game-landmarks.tracks.{$slug}.trees" => [...$plan, 'planted' => []]]);
    copyTrackFile($slug, $this->tracks);
    $this->artisan('game:build-landmarks', ['slug' => $slug, '--tracks' => $this->tracks])->assertSuccessful();
    $wild = json_decode((string) file_get_contents("{$this->tracks}/{$slug}.json"), true, 512, JSON_THROW_ON_ERROR)['landmarks']['trees'];

    $planted = isset($plan['clear']) ? $trees : array_filter($trees, fn (array $tree): bool => ! in_array($tree, $wild, true));
    $nearest = INF;

    foreach ($planted as [$x, $z]) {
        foreach ($track['points'] as [$px, , $pz]) {
            $nearest = min($nearest, hypot($x - $px, $z - $pz));
        }
    }

    expect($planted)->not->toBe([])
        ->and($nearest)->toBeGreaterThanOrEqual(95.0);
})->with(['albert_park', 'shanghai', 'americas', 'silverstone', 'baku', 'catalunya', 'hungaroring', 'marina_bay', 'interlagos']);

it('leaves no outline on the road', function () {
    $onRoad = [];

    foreach (array_keys(config('game.tracks')) as $slug) {
        $track = shippedTrack($slug);
        $clear = $track['width'] / 2 + 1;

        foreach (['grandstands', 'buildings'] as $kind) {
            foreach ($track['landmarks'][$kind] as $n => $ring) {
                [$xs, $zs] = [array_column($ring, 0), array_column($ring, 1)];
                [$minX, $maxX, $minZ, $maxZ] = [min($xs) - $clear, max($xs) + $clear, min($zs) - $clear, max($zs) + $clear];

                foreach ($track['points'] as [$x, , $z]) {
                    if ($x > $minX && $x < $maxX && $z > $minZ && $z < $maxZ && PlanRing::distance($ring, $x, $z) <= $clear) {
                        $onRoad[] = "{$slug} {$kind} {$n}";

                        break;
                    }
                }
            }
        }
    }

    expect($onRoad)->toBe([]);
});

it('puts nothing in the water', function () {
    $wet = [];

    foreach (array_keys(config('game.tracks')) as $slug) {
        $landmarks = shippedTrack($slug)['landmarks'];
        $keepsDrowned = in_array($slug, ['interlagos', 'villeneuve'], true);
        $planted = array_merge(...array_map(fn (array $run): array => range(...$run), $landmarks['planted'] ?? []));

        foreach (array_filter(array_map(fn (array $row): ?array => $row[9] ?? null, $landmarks['scenery'] ?? [])) as $sheet) {
            foreach (['grandstands', 'buildings'] as $kind) {
                foreach ($landmarks[$kind] as $n => $ring) {
                    if (array_filter($ring, fn (array $corner): bool => PlanRing::contains($sheet, ...$corner)) !== []) {
                        $wet[] = "{$slug} {$kind} {$n}";
                    }
                }
            }

            foreach ($landmarks['trees'] as $n => [$x, $z]) {
                // vegetation.js counts the drowned points of these circuits and fells them. A planted tree is dry everywhere.
                if ($keepsDrowned && ! in_array($n, $planted, true)) {
                    continue;
                }

                // vegetation.js adds clones up to 18 m away from a point.
                if (PlanRing::distance($sheet, $x, $z) < 18) {
                    $wet[] = "{$slug} tree {$n}";
                }
            }
        }
    }

    expect($wet)->toBe([]);
});

it('has the second map beside the first for every circuit', function () {
    foreach (array_keys(config('game.tracks')) as $slug) {
        $extra = json_decode((string) file_get_contents(storage_path("app/game/landmarks/{$slug}.extra.json")), true, 512, JSON_THROW_ON_ERROR);

        expect($extra['circuit'])->toBe($slug)
            ->and($extra)->toHaveKeys(['source', 'grandstands', 'buildings', 'heights']);
    }
});

it('leaves the second map out of a circuit whose plan says so', function () {
    config(['game-landmarks.tracks.jeddah.second_map' => false]);
    $path = copyTrackFile('jeddah', $this->tracks);
    $this->artisan('game:build-landmarks', ['slug' => 'jeddah', '--tracks' => $this->tracks])->assertSuccessful();
    $after = json_decode((string) file_get_contents($path), true, 512, JSON_THROW_ON_ERROR)['landmarks'];

    expect($after['buildings'])->toHaveCount(count(shippedTrack('jeddah')['landmarks']['buildings']) - 2)
        ->and($after)->not->toHaveKey('storeys');
});

it('draws no wall twice in one plane, where rounding would decide which one shows', function () {
    $twice = [];

    foreach (array_keys(config('game.tracks')) as $slug) {
        $landmarks = shippedTrack($slug)['landmarks'];
        $walls = [];

        foreach ([...$landmarks['grandstands'], ...$landmarks['buildings']] as $n => $ring) {
            $sides = array_map(null, $ring, [...array_slice($ring, 1), $ring[0]]);
            $turn = array_sum(array_map(fn (array $side): float => $side[0][0] * $side[1][1] - $side[1][0] * $side[0][1], $sides)) > 0 ? 1 : -1;

            foreach ($sides as [[$ax, $az], [$bx, $bz]]) {
                $length = hypot($bx - $ax, $bz - $az);
                $walls[] = [$n, $ax, $az, ($bx - $ax) / $length, ($bz - $az) / $length, $length, $turn];
            }
        }

        foreach ($walls as $k => [$n, $x, $z, $ux, $uz, $length, $turn]) {
            foreach (array_slice($walls, $k + 1) as [$m, $sx, $sz, $vx, $vz, $long, $way]) {
                // They look the same way out of one plane, 5 cm apart at the most.
                if ($m === $n || ($ux * $vx + $uz * $vz) * $turn * $way < 0.9995
                    || abs(($sx - $x) * $uz - ($sz - $z) * $ux) > 0.05
                    || abs(($sx + $vx * $long - $x) * $uz - ($sz + $vz * $long - $z) * $ux) > 0.05) {
                    continue;
                }

                $from = ($sx - $x) * $ux + ($sz - $z) * $uz;
                $to = $from + ($vx * $ux + $vz * $uz) * $long;

                if (min($length, max($from, $to)) - max(0, min($from, $to)) > 1) {
                    $twice[] = "{$slug} outlines {$n} and {$m}, at {$x}, {$z}";
                }
            }
        }
    }

    expect($twice)->toBe([]);
});

it('gives no block the height of a tower that stands on a small part of it', function (string $slug, array $corner, int $storeys) {
    ['buildings' => $houses, 'storeys' => $known] = shippedTrack($slug)['landmarks'];
    $found = array_keys(array_filter($houses, fn (array $ring): bool => in_array($corner, $ring, false)));

    expect($found)->toHaveCount(1)
        ->and(ord($known[$found[0]]) - ord('0'))->toBe($storeys);
})->with([
    'the Strip, 208 m long beside the road: a tower of 112 m on a fifth of it' => ['vegas', [-568.9, 852.7], 0],
    'the Strip, 52 m on a quarter of it' => ['vegas', [89, -124.9], 0],
    'the Strip, nine storeys on 3 % of it' => ['vegas', [-513.2, -144.2], 0],
    // 48 m, 7 m under the television helicopter that flies through there.
    'Marina Bay, 120 m high 6 m from the road' => ['marina_bay', [85.3, 219.2], 12],
]);

it('writes a character for every house, and one that stops it growing beside a full flash window', function () {
    $wrong = [];

    foreach (array_keys(config('game.tracks')) as $slug) {
        $track = shippedTrack($slug);
        ['buildings' => $houses] = $track['landmarks'];
        $storeys = $track['landmarks']['storeys'] ?? str_repeat('0', count($houses));
        $full = config("game-landmarks.tracks.{$slug}.full", []);
        expect(strlen($storeys))->toBe(count($houses));

        foreach ($houses as $n => $ring) {
            $nearest = INF;

            foreach ($track['points'] as $row => [$x, , $z]) {
                if (in_array(intdiv((int) ($row * $track['spacing']), 500) * 500, $full, true)) {
                    $nearest = min($nearest, PlanRing::distance($ring, $x, $z));
                }
            }

            // 3 m either way are the builder's margin for the stretches circuits.js widens.
            $edge = $nearest - $track['width'] / 2;
            $kept = $storeys[$n] < '0';

            if (($edge < 60 && ! $kept) || ($edge > 63.1 && $kept)) {
                $wrong[] = "{$slug} house {$n}: {$storeys[$n]} at {$edge} m";
            }
        }
    }

    expect($wrong)->toBe([]);
});

it('names a reading for everything that can be switched, and leaves it off where that window is full', function () {
    $switches = 0;

    foreach (config('game-landmarks.tracks') as $slug => $plan) {
        $length = shippedTrack($slug)['length'];

        foreach (array_filter($plan['outlines'] ?? [], fn (array $edit): bool => isset($edit['off'])) as $edit) {
            $switches++;
            expect($edit['read'] % 500)->toBe(0)
                ->and($edit['read'])->toBeGreaterThanOrEqual(0)->toBeLessThan($length)
                ->and($edit['off'] || ! in_array($edit['read'], $plan['full'] ?? [], true))->toBeTrue();
        }
    }

    expect($switches)->toBe(41);
});

it('gives every circuit a look, and no people, cars or tents within 62 m beside a full flash window', function () {
    $wrong = [];

    foreach (array_keys(config('game.tracks')) as $slug) {
        ['near' => $look, 'scenery' => $rows] = shippedTrack($slug)['landmarks'] + ['scenery' => []];
        $length = shippedTrack($slug)['length'];

        foreach (array_filter($rows, fn (array $row): bool => in_array($row[0], ['crowd', 'lot', 'camp'], true) && $row[4] < 62) as $row) {
            for ($metre = $row[2]; $metre <= $row[3] + ($row[2] > $row[3] ? $length : 0); $metre += 4) {
                if (in_array(intdiv((int) fmod($metre, $length), 500) * 500, $look['x'] ?? [], true)) {
                    $wrong[] = $slug.' '.json_encode($row);
                    break;
                }
            }
        }
    }

    expect($wrong)->toBe([]);
});

it('builds with every switch turned, inside the size lines and off the road', function (string $slug) {
    $plan = config("game-landmarks.tracks.{$slug}");
    $before = shippedTrack($slug)['landmarks'];
    config(["game-landmarks.tracks.{$slug}.outlines" => array_map(fn (array $edit): array => isset($edit['off']) ? [...$edit, 'off' => false] : $edit, $plan['outlines'])]);
    $path = copyTrackFile($slug, $this->tracks);
    $this->artisan('game:build-landmarks', ['slug' => $slug, '--tracks' => $this->tracks])->assertSuccessful();
    $track = json_decode((string) file_get_contents($path), true, 512, JSON_THROW_ON_ERROR);
    $after = $track['landmarks'];

    foreach ([...$after['grandstands'], ...$after['buildings']] as $ring) {
        foreach ($track['points'] as [$x, , $z]) {
            if (PlanRing::distance($ring, $x, $z) <= $track['width'] / 2 + 1) {
                $this->fail("{$slug}: an outline on the road at {$x}, {$z}");
            }
        }
    }

    // The stands that are there already keep their place, and with it their height; a house that becomes one moves no tree of the forest.
    expect($after['fill'] ?? null)->toBe($before['fill'] ?? null)
        ->and(array_slice($after['grandstands'], 0, count($before['grandstands'])))->toBe($before['grandstands'])
        ->and(count($after['grandstands']) + count($after['buildings']))->toBeGreaterThanOrEqual(count($before['grandstands']) + count($before['buildings']));
})->with(['suzuka', 'baku']);

it('joins the rows that wait for other code once they are switched on', function (string $slug, int $planted, int $rows) {
    $path = copyTrackFile($slug, $this->tracks);
    $build = function (bool $on) use ($slug, $path): array {
        config(["game-landmarks.tracks.{$slug}.later.on" => $on]);
        $this->artisan('game:build-landmarks', ['slug' => $slug, '--tracks' => $this->tracks])->assertSuccessful();

        return json_decode((string) file_get_contents($path), true, 512, JSON_THROW_ON_ERROR)['landmarks'];
    };
    [$before, $after] = [$build(false), $build(true)];

    // The outlines are the same, so the forest seeds hold for both. A forest's list is counted: no old point may go, not even one in the water.
    expect($after['grandstands'])->toBe($before['grandstands'])
        ->and($after['buildings'])->toBe($before['buildings'])
        ->and($after['fill'] ?? null)->toBe($before['fill'] ?? null)
        ->and(array_slice($after['trees'], 0, count($before['trees'])))->toBe($before['trees'])
        ->and(count($after['trees']) - count($before['trees']))->toBe($planted)
        // The ones behind the old list are named as planted, and no old one is.
        ->and($after['planted'] ?? null)->toBe($planted > 0 ? [[count($before['trees']), count($after['trees']) - 1]] : null)
        ->and(count($after['scenery']) - count($before['scenery']))->toBe($rows);
})->with([
    'monza' => ['monza', 60, 0],
    'monaco' => ['monaco', 0, 1],
    'imola' => ['imola', 148, 0],
    'villeneuve' => ['villeneuve', 89, 3],
]);
