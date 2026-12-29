<?php

declare(strict_types=1);

namespace App\Services\Game;

use UnexpectedValueException;

/**
 * Превръща суровите OSM ориентири в компактни данни за сцената.
 *
 * Overpass връща всичко в правоъгълника — около Интерлагос това са 4716
 * сгради, повечето от които са квартали на километър от пистата. Тук се
 * отсяват само тези, които се виждат от трасето, опростяват се контурите им
 * и горите се превръщат в позиции за дървета.
 *
 * Проекцията ПОЛЗВА ЦЕНТЪРА НА ТРАСЕТО, а не свой собствен — иначе сградите
 * се озовават на стотици метри от пистата.
 *
 * What the map does not know, or has wrong for this game, comes from
 * config/game-landmarks.php: single outlines dropped, cut or turned into
 * stands, planted trees, the scenery rows and the water. Everything is a pure
 * function of the cached answers and that file.
 *
 * The answers are two: the first map's, and a later one's outlines that the
 * first lacks, with the heights of both (`extra`). The scene rolls heights from
 * places in the lists, so the first map's outlines keep theirs and the others
 * come behind them.
 */
class LandmarkBuilder
{
    /** През колко точки на трасето да се мери близостта (груб, но бърз филтър). */
    private const TRACK_SAMPLE_STEP = 10;

    /** An OSM tree keeps this far from the centreline: the road and its run-off. */
    private const WOOD_CLEARANCE = 22.0;

    /** mesh.js leaves out a house nearer to the road's edge than this, so it must not cost a place. */
    private const ROAD_CLEARANCE = 3.0;

    /** A planted tree keeps this far from a house or a stand: its crown. */
    private const CROWN = 6.0;

    /** Every tree keeps this far from water: vegetation.js adds clones up to 18 m away. */
    private const SHORE = 20.0;

    /** A cut leaves at least this share of an outline: less is the wrong side of a line, or a drop. */
    private const LEAST_SHARE = 0.1;

    /** Before the house rule a track file held this many houses: the nearest outlines of any size. */
    private const HOUSES_BEFORE = 160;

    /** How near (per axis) an outline's centre must lie to the one an edit names. */
    private const SAME_CENTRE = 1.0;

    /** Length of a flash window, lap metres: `full` names those whose readings leave no room, by their first metre. */
    private const WINDOW = 500;

    /** Beside a full window nothing new rises within 60 m of the road's edge; 3 m more, because circuits.js widens some stretches. */
    private const WINDOW_REACH = 63.0;

    /** A storey of the scene, one row of its window texture, and one of the map where that gives no height; metres. */
    private const STOREY = 4.0;

    private const MAPPED_STOREY = 3.2;

    /** A house whose wall lies in the plane of a larger one's stands so many metres behind it. */
    private const SET_BACK = 0.5;

    /** `storeys`: the character of a house without a known height, and of one that may not pass the height it has today. */
    private const FREE = 48;

    private const KEPT = 35;

    /** The last character of each range, '~' and '.': neither range holds the quote or the slash that JSON would escape. */
    private const FREE_MOST = 78;

    private const KEPT_MOST = 11;

    /** scenery.js lets a dune or a hedge rise over 24 m from either end: a shorter one never gets as high as its row says. */
    private const SOFT_ROWS = ['dune', 'hedge'];

    private const SOFT_LENGTH = 48.0;

    /** The rows resources/js/game/scenery.js can build, and nearGround.js's (the last line). */
    private const SCENERY_KINDS = [
        'dune', 'road', 'trucks', 'tents', 'huts', 'masts', 'houses', 'hedge', 'palms', 'lamps', 'wall',
        'deck', 'ball', 'bowl', 'tower', 'wheel', 'water', 'boats',
        'crowd', 'lot', 'camp', 'lane', 'bare',
    ];

    /**
     * @param  array<string, mixed>  $raw  Кешираният отговор от Overpass
     * @param  array<int, array<int, float>>  $line  The resampled centreline [x, z], from the first GPS point
     * @param  callable(float, float): array{0: float, 1: float}  $project  lon/lat → метри
     * @param  LapFrame  $lap  The same centreline from the start line
     * @param  array<string, mixed>  $plan  The circuit's entry of config/game-landmarks.php with the common rules in it
     * @return array{grandstands: array<int, mixed>, buildings: array<int, mixed>, trees: array<int, array<int, float>>, planted?: array<int, array{0: int, 1: int}>, scenery?: array<int, mixed>, near?: array<string, mixed>, storeys?: string, fill?: array{0: array<int, int>, 1: array<int, int>}}
     */
    public function build(array $raw, array $line, callable $project, float $radius, LapFrame $lap, array $plan): array
    {
        $samples = $this->sampleTrack($line);
        $edits = $plan['outlines'] ?? [];
        $limit = (int) $plan['ring_points'];
        $full = $plan['full'] ?? [];
        $extra = $raw['extra'] ?? [];

        $mappedStands = $this->rings($raw['grandstands'] ?? [], $project, $samples, $radius);
        $mappedHouses = $this->rings($raw['buildings'] ?? [], $project, $samples, $radius);
        $mappedStands = $this->withPlaces($mappedStands, array_keys($mappedStands));
        $mappedHouses = $this->withPlaces($mappedHouses, $this->housesBefore($mappedHouses, $plan['houses']['left_out'] ?? []));

        $newStands = $this->rings($extra['grandstands'] ?? [], $project, $samples, $radius, late: true);
        $newHouses = $this->rings($extra['buildings'] ?? [], $project, $samples, $radius, late: true);

        [$stands, $housesFromStands] = $this->applyEdits('stand', [...$mappedStands, ...$newStands], $edits, $full, $lap, $limit);
        [$houses, $standsFromHouses] = $this->applyEdits('house', [...$mappedHouses, ...$newHouses], $edits, $full, $lap, $limit);

        usort($standsFromHouses, $this->nearestFirst(...));
        $stands = [...$stands, ...$standsFromHouses];
        $settled = count(array_filter($stands, fn (array $stand): bool => $stand['trial'] === null));
        $grandstands = array_column($this->inPlaces($this->withTrialPlaces($stands, $settled, 1)), 'ring');
        $houses = $this->apart($this->houses($houses, $housesFromStands, $plan['houses'], $lap, $limit));
        $buildings = array_column($houses, 'ring');
        $storeys = $this->storeys($houses, $plan['houses']['storeys'] ?? [], $extra['heights'] ?? [], $full, $lap);
        $fill = $this->fill($plan['fill'] ?? null, $grandstands, $buildings);
        $scenery = $this->scenery($plan['scenery'] ?? [], $lap);

        $sheets = array_values(array_filter(array_map(fn (array $row): ?array => $row[9] ?? null, $scenery)));
        $woods = $this->rings($raw['woods'] ?? [], $project, $samples, $radius);
        [$trees, $planted] = $this->trees($woods, $samples, $radius, $plan['trees'], $lap, [...$grandstands, ...$buildings], $sheets);

        return [
            'grandstands' => $grandstands,
            'buildings' => $buildings,
            'trees' => $trees,
            ...($planted === [] ? [] : ['planted' => $this->runs($planted)]),
            ...($scenery === [] ? [] : ['scenery' => $scenery]),
            ...(isset($plan['near']) ? ['near' => $this->near($plan['near'], $full)] : []),
            ...($storeys === '' ? [] : ['storeys' => $storeys]),
            ...($fill === null ? [] : ['fill' => $fill]),
        ];
    }

    /**
     * Проектира контурите и отсява далечните.
     *
     * @param  array<int, array<int, array<int, float>>>  $rings
     * @param  array<int, array<int, float>>  $samples
     * @param  bool  $late  Outlines only the second map has
     * @return array<int, array{ring: array<int, array<int, float>>, centre: array{0: float, 1: float}, distance: float, late: bool, edited: bool, trial: int|null, place: int|null}>
     */
    private function rings(array $rings, callable $project, array $samples, float $radius, bool $late = false): array
    {
        $out = [];

        foreach ($rings as $ring) {
            $projected = [];
            foreach ($ring as $point) {
                $projected[] = $project($point[0], $point[1]);
            }

            // OSM затваря контурите, повтаряйки първата точка.
            $last = count($projected) - 1;
            if ($last > 0
                && abs($projected[0][0] - $projected[$last][0]) < 1e-6
                && abs($projected[0][1] - $projected[$last][1]) < 1e-6) {
                array_pop($projected);
            }

            if (count($projected) < 3) {
                continue;
            }

            $distance = $this->distanceToTrack($projected, $samples, $radius);

            if ($distance > $radius) {
                continue;
            }

            $out[] = [
                'ring' => $projected,
                'centre' => PlanRing::centre($projected),
                'distance' => $distance,
                'late' => $late,
                'edited' => false,
                'trial' => null,
                'place' => null,
            ];
        }

        return $out;
    }

    /**
     * Най-малкото разстояние от контур до трасето, метри; INF beyond the radius.
     *
     * @param  array<int, array<int, float>>  $ring
     * @param  array<int, array<int, float>>  $samples
     */
    private function distanceToTrack(array $ring, array $samples, float $radius): float
    {
        $xs = array_column($ring, 0);
        $zs = array_column($ring, 1);
        [$minX, $maxX, $minZ, $maxZ] = [min($xs), max($xs), min($zs), max($zs)];
        $best = INF;

        foreach ($samples as $sample) {
            // Most outlines lie beyond the radius of most samples: their box tells.
            $gapX = max($minX - $sample[0], 0.0, $sample[0] - $maxX);
            $gapZ = max($minZ - $sample[1], 0.0, $sample[1] - $maxZ);

            if ($gapX > $radius || $gapZ > $radius || $gapX >= $best || $gapZ >= $best) {
                continue;
            }

            foreach ($ring as $point) {
                $best = min($best, hypot($point[0] - $sample[0], $point[1] - $sample[1]));
            }
        }

        return $best;
    }

    /**
     * The houses the scene drew before the house rule, in the order of their list.
     *
     * @param  array<int, array<string, mixed>>  $outlines
     * @param  array<int, int>  $leftOut  Ranks among the nearest that mesh.js left out at the road
     * @return array<int, int> Keys of $outlines
     */
    private function housesBefore(array $outlines, array $leftOut): array
    {
        $keys = array_keys($outlines);
        usort($keys, fn (int $a, int $b): int => $outlines[$a]['distance'] <=> $outlines[$b]['distance']);

        return array_values(array_diff_key(array_slice($keys, 0, self::HOUSES_BEFORE), array_flip($leftOut)));
    }

    /**
     * @param  array<int, array<string, mixed>>  $outlines
     * @param  array<int, int>  $order  Keys of $outlines
     * @return array<int, array<string, mixed>> With their place in that order, or none
     */
    private function withPlaces(array $outlines, array $order): array
    {
        $places = array_flip($order);

        foreach (array_keys($outlines) as $key) {
            $outlines[$key]['place'] = $places[$key] ?? null;
        }

        return $outlines;
    }

    /**
     * The list in the order that keeps heights. mesh.js and tvDirector.js roll
     * the height of a house and of a stand from its place in the file, so what
     * stood there before the house rule gets its place back. Where the list
     * has become too short for that, it takes the free place with the nearest
     * height below its own. New outlines fill the rest in their own order.
     * Nothing old grows beside a road whose flash readings are stored.
     *
     * @param  array<int, array<string, mixed>>  $outlines
     * @return array<int, array<string, mixed>>
     */
    private function inPlaces(array $outlines): array
    {
        $outlines = array_values($outlines);
        $placed = [];
        $moved = [];
        $new = [];

        foreach ($outlines as $outline) {
            $place = $outline['place'];

            if ($place === null) {
                $new[] = $outline;
            } elseif ($place < count($outlines) && ! isset($placed[$place])) {
                $placed[$place] = $outline;
            } else {
                $moved[] = $outline;
            }
        }

        // The lowest choose first: for them the fewest places are low enough.
        usort($moved, fn (array $a, array $b): int => $this->heightRoll($a['place']) <=> $this->heightRoll($b['place']));
        $free = array_diff_key(array_keys($outlines), $placed);

        foreach ($moved as $outline) {
            $place = $this->placeNoHigher($free, $outline['place']);
            $placed[$place] = $outline;
            unset($free[$place]);
        }

        foreach ($free as $place) {
            $placed[$place] = array_shift($new);
        }

        ksort($placed);

        return $placed;
    }

    /**
     * @param  non-empty-array<int, int>  $places
     */
    private function placeNoHigher(array $places, int $before): int
    {
        usort($places, fn (int $a, int $b): int => $this->heightRoll($a) <=> $this->heightRoll($b));
        $lower = array_filter($places, fn (int $place): bool => $this->heightRoll($place) <= $this->heightRoll($before));

        return $lower === [] ? $places[0] : $lower[array_key_last($lower)];
    }

    /**
     * What mesh.js and tvDirector.js make of a place: hashNoise(r * 7 + 1), 0 the lowest house and 1 the tallest.
     */
    private function heightRoll(int $place): float
    {
        return $this->noise($place * 7 + 1);
    }

    /**
     * Hand edits: an outline named by its centre is dropped, or kept as a
     * stand or a house whatever the house rule says, whole or cut.
     *
     * An edit that is `off` leaves what the scene had: a house of the first
     * map stays a house, an outline only the second one has stays out. Without
     * an edit such an outline stays out beside a full flash window.
     *
     * @param  'stand'|'house'  $kind  What the map calls these outlines
     * @param  array<int, array<string, mixed>>  $outlines
     * @param  array<int, array<string, mixed>>  $edits
     * @param  array<int, int>  $full  The full flash windows
     * @return array{0: array<int, array<string, mixed>>, 1: array<int, array<string, mixed>>} Those that stay what they are, and those that change
     */
    private function applyEdits(string $kind, array $outlines, array $edits, array $full, LapFrame $lap, int $limit): array
    {
        $edits = array_filter($edits, fn (array $edit): bool => isset($edit[$kind]));
        $found = array_fill_keys(array_keys($edits), 0);
        $trials = array_flip(array_keys(array_filter($edits, fn (array $edit): bool => isset($edit['off']))));
        $same = [];
        $changed = [];

        foreach ($outlines as $outline) {
            $edited = false;

            foreach ($edits as $key => $edit) {
                if (! $this->isAt($outline['centre'], $edit[$kind])) {
                    continue;
                }

                $found[$key]++;
                $edited = true;
                $off = $edit['off'] ?? false;

                if ($edit['as'] === 'drop' || ($off && $outline['late'])) {
                    continue;
                }

                $piece = [
                    ...$outline,
                    'ring' => $edit['ring'] ?? PlanRing::simplify($this->cut($outline['ring'], $edit, $outline['centre'], $lap), $limit),
                    'edited' => true,
                    'trial' => $off ? null : $trials[$key] ?? null,
                ];

                if ($off || $edit['as'] === $kind) {
                    $same[] = $piece;
                } else {
                    // New in the other list.
                    $changed[] = [...$piece, 'place' => null];
                }
            }

            if (! $edited && ! ($outline['late'] && $this->isBesideFull($outline['ring'], $full, $lap))) {
                // The house rule asks for the true footprint, so houses are simplified after it.
                $same[] = $kind === 'stand' ? [...$outline, 'ring' => PlanRing::simplify($outline['ring'], $limit)] : $outline;
            }
        }

        foreach ($found as $key => $times) {
            if ($times !== 1) {
                throw new UnexpectedValueException(sprintf('%d контура за корекцията %s, очаква се точно един', $times, json_encode($edits[$key])));
            }
        }

        return [$same, $changed];
    }

    /**
     * @param  array{0: float, 1: float}  $centre  Of an outline
     * @param  array<int, float|int>  $named  Where an edit or a height says one is
     */
    private function isAt(array $centre, array $named): bool
    {
        return abs($named[0] - $centre[0]) <= self::SAME_CENTRE && abs($named[1] - $centre[1]) <= self::SAME_CENTRE;
    }

    /**
     * Whether an outline comes within 60 m of the road beside a window whose
     * flash readings leave no room.
     *
     * @param  array<int, array<int, float>>  $ring
     * @param  array<int, int>  $full
     */
    private function isBesideFull(array $ring, array $full, LapFrame $lap): bool
    {
        return $full !== [] && $this->comesNear($ring, $lap, $lap->width / 2 + self::WINDOW_REACH, $full);
    }

    /**
     * @param  array<int, array<int, float>>  $ring
     * @param  array<string, mixed>  $edit
     * @param  array{0: float, 1: float}  $centre
     * @return array<int, array<int, float>>
     */
    private function cut(array $ring, array $edit, array $centre, LapFrame $lap): array
    {
        $lines = [];
        $whole = PlanRing::area($ring);

        if (isset($edit['from'])) {
            $row = $lap->row($edit['from']);
            $lines[] = [$lap->rows[$row], $lap->direction($row)];
        }

        if (isset($edit['to'])) {
            $row = $lap->row($edit['to']);
            [$tx, $tz] = $lap->direction($row);
            $lines[] = [$lap->rows[$row], [-$tx, -$tz]];
        }

        foreach ($edit['beyond'] ?? [] as $beyond) {
            [$metre, $distance] = $beyond;
            $row = $lap->row($metre);
            // The centre of an outline that crosses the road may lie on either side of it: then the edit names the side to keep.
            $side = $beyond[2] ?? $lap->sideOf($row, ...$centre);
            $lines[] = [$lap->point($row, $side, $distance), $lap->outward($row, $side)];
        }

        foreach ($lines as [$at, $normal]) {
            $pieces = PlanRing::piecesBeyond($ring, $at, $normal);

            if ($pieces === []) {
                throw new UnexpectedValueException('От контура не остава нищо след среза: '.json_encode($edit));
            }

            usort($pieces, fn (array $a, array $b): int => PlanRing::area($b) <=> PlanRing::area($a));
            $ring = $pieces[0];
        }

        if (PlanRing::area($ring) < self::LEAST_SHARE * $whole) {
            throw new UnexpectedValueException(sprintf('От контура остават %d от %d m² след среза: %s', PlanRing::area($ring), $whole, json_encode($edit)));
        }

        return $ring;
    }

    /**
     * The house rule: the nearest real buildings. Huts of a few square metres
     * were drawn as 6–10 m towers and ate the places of the houses behind them.
     *
     * @param  array<int, array<string, mixed>>  $outlines
     * @param  array<int, array<string, mixed>>  $fromStands
     * @param  array{max: int, area: float|int, reach: float|int, large: float|int, left_out?: array<int, int>, new_beyond?: array{0: int, 1: int}, more?: array{max: int, beside: array<int, array{0: int, 1: int, 2: int}>}}  $rule
     * @return array<int, array<string, mixed>>
     */
    private function houses(array $outlines, array $fromStands, array $rule, LapFrame $lap, int $limit): array
    {
        $chosen = [...$fromStands, ...array_filter($outlines, fn (array $house): bool => $house['edited'])];
        $real = array_filter($outlines, function (array $house) use ($rule): bool {
            if ($house['edited']) {
                return false;
            }

            $area = PlanRing::area($house['ring']);

            return $area >= $rule['area'] && ($house['distance'] <= $rule['reach'] || $area >= $rule['large']);
        });

        usort($real, $this->nearestFirst(...));

        $room = $rule['max'] - count($chosen);
        $rest = [];

        foreach ($real as $house) {
            if ($room <= 0) {
                $rest[] = $house;

                continue;
            }

            $ring = PlanRing::simplify($house['ring'], $limit);

            if ($this->onRoad($ring, $lap)) {
                continue;
            }

            // One held back keeps its room: the switch moves no other house.
            $room--;

            if (! $this->isHeldBack([...$house, 'ring' => $ring], $rule['new_beyond'] ?? [0, 0], $lap)) {
                $chosen[] = [...$house, 'ring' => $ring];
            }
        }

        usort($chosen, $this->nearestFirst(...));

        $chosen = $this->inPlaces($this->withTrialPlaces($chosen, count($chosen) - 1, -1));

        return [...$chosen, ...$this->furtherHouses($rest, $rule['more'] ?? null, $lap, $limit)];
    }

    /**
     * The map draws a tower on its podium, or one building twice, with walls
     * in one plane: the scene would show now the one, now the other, and lit
     * windows would flicker. The smaller outline steps back.
     *
     * @param  array<int, array<string, mixed>>  $houses
     * @return array<int, array<string, mixed>>
     */
    private function apart(array $houses): array
    {
        $areas = array_map(fn (array $house): float => PlanRing::area($house['ring']), $houses);
        arsort($areas);
        $larger = [];

        foreach (array_keys($areas) as $key) {
            foreach ($larger as $before) {
                $houses[$key]['ring'] = PlanRing::behindWalls($houses[$key]['ring'], $houses[$before]['ring'], self::SET_BACK);
            }

            $larger[] = $key;
        }

        return $houses;
    }

    /**
     * What an edit has switched on stands behind the outlines that are there
     * for good, by its number among the trials of the config. When one of n is
     * switched, only a trial with a number past n has to look for another
     * place: the heights of the rest stay as they were read.
     *
     * @param  array<int, array<string, mixed>>  $outlines
     * @param  int  $first  Place of the first trial; the others follow by $step
     * @return array<int, array<string, mixed>>
     */
    private function withTrialPlaces(array $outlines, int $first, int $step): array
    {
        $numbers = array_filter(array_column($outlines, 'trial'), fn (?int $number): bool => $number !== null);
        sort($numbers);
        $slots = array_keys($numbers);
        $free = array_diff($slots, $numbers);
        $slotOf = [];

        foreach ($numbers as $number) {
            $slotOf[$number] = in_array($number, $slots, true) ? $number : array_shift($free);
        }

        return array_map(
            fn (array $outline): array => $outline['trial'] === null ? $outline : [...$outline, 'place' => $first + $step * $slotOf[$outline['trial']]],
            $outlines,
        );
    }

    /**
     * @param  array<string, mixed>  $a
     * @param  array<string, mixed>  $b
     */
    private function nearestFirst(array $a, array $b): int
    {
        return $a['distance'] <=> $b['distance'];
    }

    /**
     * Whether a house is one the scene did not have before, and nearer to the
     * road than such a one may stand there.
     *
     * @param  array<string, mixed>  $house
     * @param  array{0: float|int, 1: float|int}  $beyond  Least metres from the road's edge, for the first map's houses and for the second's
     */
    private function isHeldBack(array $house, array $beyond, LapFrame $lap): bool
    {
        $least = $beyond[$house['late'] ? 1 : 0];

        return $house['place'] === null && $least > 0 && $this->comesNear($house['ring'], $lap, $lap->width / 2 + $least);
    }

    /**
     * Real houses past the cap beside stretches that would otherwise stay
     * empty, the nearest first.
     *
     * @param  array<int, array<string, mixed>>  $rest
     * @param  array{max: int, beside: array<int, array{0: int, 1: int, 2: int}>}|null  $more
     * @return array<int, array<string, mixed>>
     */
    private function furtherHouses(array $rest, ?array $more, LapFrame $lap, int $limit): array
    {
        $further = [];

        foreach ($more === null ? [] : $rest as $house) {
            if (count($further) >= $more['max']) {
                break;
            }

            [$row] = $lap->nearest(...$house['centre']);
            $side = $lap->sideOf($row, ...$house['centre']);
            $metre = $row * $lap->spacing;
            $beside = array_filter($more['beside'], fn (array $stretch): bool => $stretch[0] === $side && $stretch[1] <= $metre && $metre <= $stretch[2]);

            if ($beside === []) {
                continue;
            }

            $ring = PlanRing::simplify($house['ring'], $limit);

            if (! $this->onRoad($ring, $lap)) {
                $further[] = [...$house, 'ring' => $ring];
            }
        }

        return $further;
    }

    /**
     * What the map knows of each house's height, one character a house: '0' + n
     * for n whole storeys of the scene, n = 0 where it knows nothing. A house
     * within 60 m of the road beside a full flash window has '#' + n instead:
     * whatever its number, it may not pass the height it has today.
     *
     * @param  array<int, array<string, mixed>>  $houses
     * @param  array<int, array{0: float|int, 1: float|int, 2: int}>  $byHand  [x, z, storeys] where the map is wrong
     * @param  array<int, array{0: float|int, 1: float|int, 2: float|int|null, 3: float|int|null}>  $heights  [x, z, metres, storeys]
     * @param  array<int, int>  $full
     * @return string Empty when there is nothing to say about any of them
     */
    private function storeys(array $houses, array $byHand, array $heights, array $full, LapFrame $lap): string
    {
        $text = '';

        foreach ($houses as $house) {
            $count = $this->storeysOf($house['centre'], $byHand, $heights);
            $text .= $this->isBesideFull($house['ring'], $full, $lap)
                ? chr(self::KEPT + min($count, self::KEPT_MOST))
                : chr(self::FREE + min($count, self::FREE_MOST));
        }

        return trim($text, chr(self::FREE)) === '' ? '' : $text;
    }

    /**
     * @param  array{0: float, 1: float}  $centre
     * @param  array<int, array{0: float|int, 1: float|int, 2: int}>  $byHand
     * @param  array<int, array{0: float|int, 1: float|int, 2: float|int|null, 3: float|int|null}>  $heights
     */
    private function storeysOf(array $centre, array $byHand, array $heights): int
    {
        foreach ($byHand as $house) {
            if ($this->isAt($centre, $house)) {
                return $house[2];
            }
        }

        foreach ($heights as [$x, $z, $metres, $storeys]) {
            if ($this->isAt($centre, [$x, $z])) {
                return max(1, (int) round(($metres ?? $storeys * self::MAPPED_STOREY) / self::STOREY));
            }
        }

        return 0;
    }

    /**
     * The seeds of the points of the game's own forest that a changed outline
     * gave free, and of those one took, since the forest was read for flashes.
     * They hold for the outlines they were worked out with and for no others.
     *
     * @param  array{for: string, freed: array<int, int>, taken: array<int, int>}|null  $fill
     * @param  array<int, array<int, array<int, float>>>  $grandstands
     * @param  array<int, array<int, array<int, float>>>  $buildings
     * @return array{0: array<int, int>, 1: array<int, int>}|null
     */
    private function fill(?array $fill, array $grandstands, array $buildings): ?array
    {
        if ($fill === null) {
            return null;
        }

        // The forest asks whether a point lies in any outline, whichever list that is in: a house that becomes a stand changes nothing.
        $texts = array_map(json_encode(...), [...$grandstands, ...$buildings]);
        sort($texts, SORT_STRING);
        $outlines = substr(sha1(implode('|', $texts)), 0, 12);

        if ($outlines !== $fill['for']) {
            throw new UnexpectedValueException("Семената на гората (fill) са сметнати за контури {$fill['for']}, а сега са {$outlines}: сметни ги отново или ги махни");
        }

        return [$fill['freed'], $fill['taken']];
    }

    /**
     * @param  array<int, array<int, float>>  $ring
     */
    private function onRoad(array $ring, LapFrame $lap): bool
    {
        return $this->comesNear($ring, $lap, $lap->width / 2 + self::ROAD_CLEARANCE);
    }

    /**
     * Whether an outline comes nearer than $clear m to the centreline, anywhere
     * or beside one of the windows.
     *
     * @param  array<int, array<int, float>>  $ring
     * @param  array<int, int>|null  $windows
     */
    private function comesNear(array $ring, LapFrame $lap, float $clear, ?array $windows = null): bool
    {
        $xs = array_column($ring, 0);
        $zs = array_column($ring, 1);
        [$minX, $maxX, $minZ, $maxZ] = [min($xs) - $clear, max($xs) + $clear, min($zs) - $clear, max($zs) + $clear];

        foreach ($lap->rows as $row => [$x, $z]) {
            if ($x >= $minX && $x <= $maxX && $z >= $minZ && $z <= $maxZ
                && ($windows === null || in_array(intdiv((int) ($row * $lap->spacing), self::WINDOW) * self::WINDOW, $windows, true))
                && PlanRing::edgeDistanceSquared($ring, $x, $z) < $clear * $clear) {
                return true;
            }
        }

        return false;
    }

    /**
     * The trees of the OSM woods, then the planted ones.
     *
     * The scene draws a tree's kind, turn and clones from its place in the
     * list. So a planted tree takes the place of an idle one where the circuit
     * asks for it, and comes last otherwise: the old trees stay as they were.
     * The scene picks the planted ones by themselves, wherever they stand, so
     * that none of them thins the old forest: it is told their places.
     * One in the water is idle there too, and goes in any case but where the
     * circuit keeps_drowned.
     *
     * @param  array<int, array<string, mixed>>  $woods
     * @param  array<int, array<int, float>>  $samples
     * @param  array<string, mixed>  $plan
     * @param  array<int, array<int, array<int, float>>>  $rings  Houses and stands
     * @param  array<int, array<int, array<int, float>>>  $sheets  Water
     * @return array{0: array<int, array<int, float>>, 1: array<int, int>} The list, and the places in it of the planted ones
     */
    private function trees(array $woods, array $samples, float $radius, array $plan, LapFrame $lap, array $rings, array $sheets): array
    {
        $clear = $plan['clear'] ?? 0;
        $wild = array_filter(
            $this->scatterTrees($woods, $samples, $radius, (int) $plan['wood']),
            fn (array $tree): bool => $clear === 0 || $lap->nearest($tree[0], $tree[1])[1] >= $clear,
        );

        $planted = [];
        foreach ($plan['planted'] ?? [] as $row) {
            array_push($planted, ...$this->plant($row, (float) $plan['setback'], $lap, $rings, $sheets));
        }

        $trees = [];
        $places = [];
        foreach ($wild as $tree) {
            // Where the game counts the list before it fells what stands in water, one point fewer would deal its forest anew.
            $wet = ! ($plan['keeps_drowned'] ?? false) && $this->isNear($sheets, $tree[0], $tree[1], self::SHORE);

            if ($planted !== [] && isset($plan['idle']) && ($wet || $this->isIdle($tree, $plan['idle'], $lap))) {
                $places[] = count($trees);
                $trees[] = array_shift($planted);
            } elseif (! $wet) {
                $trees[] = $tree;
            }
        }

        foreach ($planted as $tree) {
            $places[] = count($trees);
            $trees[] = $tree;
        }

        if (count($trees) > $plan['max']) {
            throw new UnexpectedValueException(sprintf('%d дървета при таван %d', count($trees), $plan['max']));
        }

        return [$trees, $places];
    }

    /**
     * Rising numbers as runs [first, last]: most planted trees stand side by side in the list.
     *
     * @param  array<int, int>  $numbers
     * @return array<int, array{0: int, 1: int}>
     */
    private function runs(array $numbers): array
    {
        $runs = [];

        foreach ($numbers as $number) {
            if ($runs !== [] && $runs[array_key_last($runs)][1] === $number - 1) {
                $runs[array_key_last($runs)][1] = $number;
            } else {
                $runs[] = [$number, $number];
            }
        }

        return $runs;
    }

    /**
     * An OSM tree the scene gains nothing from: too far out, or in a band
     * where the flash guard never draws it.
     *
     * @param  array<int, float>  $tree
     * @param  array{beyond?: float|int, beside?: array<int, array{0: int, 1: int, 2: int}>}  $idle
     */
    private function isIdle(array $tree, array $idle, LapFrame $lap): bool
    {
        [$row, $distance] = $lap->nearest($tree[0], $tree[1]);

        if (isset($idle['beyond']) && $distance > $idle['beyond']) {
            return true;
        }

        foreach ($idle['beside'] ?? [] as [$from, $to, $within]) {
            if ($from <= $row * $lap->spacing && $row * $lap->spacing <= $to && $distance < $within) {
                return true;
            }
        }

        return false;
    }

    /**
     * One row of planted trees.
     *
     * @param  array{0: int, 1: int, 2: int, 3: int, 4: int, 5: int, 6: int, 7: int, 8: int}  $row  Side, from, to, near, far, step, per, spread, seed
     * @param  array<int, array<int, array<int, float>>>  $rings
     * @param  array<int, array<int, array<int, float>>>  $sheets
     * @return array<int, array<int, float>>
     */
    private function plant(array $row, float $setback, LapFrame $lap, array $rings, array $sheets): array
    {
        [$side, $from, $to, $near, $far, $step, $per, $spread, $seed] = $row;

        if ($near < $setback) {
            throw new UnexpectedValueException(sprintf('Дървета от %d m при отстояние %d m: %s', $near, $setback, json_encode($row)));
        }

        $trees = [];
        $n = $seed * 1000 + 1;

        for ($metre = $from; $metre < $to; $metre += $step) {
            $at = $lap->row($metre);

            for ($k = 0; $k < $per; $k++, $n += 3) {
                $along = ($this->noise($n) - 0.5) * $spread;
                $distance = $near + $this->noise($n + 1) * ($far - $near);
                [$x, $z] = $lap->point($at, $side, $distance, $along);
                $x = PlanRing::metres($x);
                $z = PlanRing::metres($z);

                // Rounding may cost 7 cm of the setback.
                if ($lap->nearest($x, $z)[1] >= $setback + 0.1
                    && ! $this->isNear($rings, $x, $z, self::CROWN)
                    && ! $this->isNear($sheets, $x, $z, self::SHORE)) {
                    $trees[] = [$x, $z, $this->treeScale($n + 2)];
                }
            }
        }

        // Every spot taken by another leg, a house or water: a row that says nothing.
        if ($trees === []) {
            throw new UnexpectedValueException('Нито едно дърво от реда не намира място: '.json_encode($row));
        }

        return $trees;
    }

    /**
     * @param  array<int, array<int, array<int, float>>>  $rings
     */
    private function isNear(array $rings, float $x, float $z, float $within): bool
    {
        foreach ($rings as $ring) {
            if (PlanRing::distance($ring, $x, $z) < $within) {
                return true;
            }
        }

        return false;
    }

    /**
     * What nearGround.js builds by rule, with the flash windows that leave no
     * room: the circuit's own and the look's.
     *
     * @param  array<string, mixed>  $look
     * @param  array<int, int>  $full
     * @return array<string, mixed>
     */
    private function near(array $look, array $full): array
    {
        $street = isset($look['f']);
        $missing = array_diff($street ? ['f', 'n'] : ['g', 'l', 's', 'k', 't', 'p', 'c', 'b', 'q', 'a', 'w'], array_keys($look));

        if ($missing !== []) {
            throw new UnexpectedValueException('На вида до пътя (near) му липсва: '.implode(', ', $missing));
        }

        $windows = array_values(array_unique([...$full, ...$look['x'] ?? []]));
        sort($windows);
        unset($look['x']);

        // Behind the wire of a street circuit nothing stands that a full window would forbid.
        return [...$look, ...($street || $windows === [] ? [] : ['x' => $windows])];
    }

    /**
     * The scenery rows, checked: scenery.js skips a row it cannot read without
     * a word, so a slip has to fail here.
     *
     * @param  array<int, array<int, mixed>>  $rows
     * @return array<int, array<int, mixed>>
     */
    private function scenery(array $rows, LapFrame $lap): array
    {
        foreach ($rows as $row) {
            [$kind, $side, $from, $to, $near, $far, $gap, $tiers, $seed] = $row;
            $shape = $row[9] ?? null;

            $sound = in_array($kind, self::SCENERY_KINDS, true)
                && in_array($side, [1, -1], true)
                && $from >= 0 && $from < $lap->length()
                && $to >= 0 && $to < $lap->length()
                && $gap >= 0
                && $tiers >= 1 && $tiers <= 7
                && $seed >= 0 && $seed <= 9999
                && (! in_array($kind, self::SOFT_ROWS, true) || fmod($to - $from + $lap->length(), $lap->length()) >= self::SOFT_LENGTH)
                // A deck's two reaches go to either side of the road.
                && ($shape === null
                    ? ($near < $far || $kind === 'deck') && count($row) === 9
                    : $kind === 'water' && count($shape) >= 3 && count($shape) <= 60);

            if (! $sound) {
                throw new UnexpectedValueException('Неразбираем ред в scenery: '.json_encode($row));
            }
        }

        return $rows;
    }

    /**
     * Разпръсква дървета в горските контури.
     *
     * Позициите са детерминирани (хеш по индекс, без rand) — иначе всяко
     * пускане на командата разбърква гората и вкарва шум в git diff-а.
     *
     * @param  array<int, array<string, mixed>>  $woods
     * @param  array<int, array<int, float>>  $samples
     * @return array<int, array<int, float>>
     */
    private function scatterTrees(array $woods, array $samples, float $radius, int $most): array
    {
        $trees = [];
        $seed = 1;

        // Общата площ решава кой контур колко дървета получава.
        $areas = array_map(fn (array $w): float => PlanRing::area($w['ring']), $woods);
        $totalArea = array_sum($areas);

        if ($totalArea <= 0) {
            return [];
        }

        foreach ($woods as $index => $wood) {
            $quota = (int) round($most * ($areas[$index] / $totalArea));

            if ($quota < 1) {
                continue;
            }

            $ring = $wood['ring'];
            $xs = array_column($ring, 0);
            $zs = array_column($ring, 1);
            [$minX, $maxX, $minZ, $maxZ] = [min($xs), max($xs), min($zs), max($zs)];

            $placed = 0;
            $attempts = 0;

            while ($placed < $quota && $attempts < $quota * 20) {
                $attempts++;

                $x = $minX + $this->noise($seed++) * ($maxX - $minX);
                $z = $minZ + $this->noise($seed++) * ($maxZ - $minZ);

                if (! PlanRing::contains($ring, $x, $z)) {
                    continue;
                }

                // Дърво насред асфалта би било комично — държим ги извън
                // трасето и run-off зоната.
                if ($this->nearTrack($x, $z, $samples, self::WOOD_CLEARANCE)) {
                    continue;
                }

                if (! $this->nearTrack($x, $z, $samples, $radius)) {
                    continue;
                }

                $trees[] = [PlanRing::metres($x), PlanRing::metres($z), $this->treeScale($seed++)];
                $placed++;
            }
        }

        return array_slice($trees, 0, $most);
    }

    private function treeScale(int $seed): float
    {
        return round(0.75 + $this->noise($seed) * 0.6, 2);
    }

    /**
     * @param  array<int, array<int, float>>  $samples
     */
    private function nearTrack(float $x, float $z, array $samples, float $within): bool
    {
        foreach ($samples as $sample) {
            if (hypot($x - $sample[0], $z - $sample[1]) < $within) {
                return true;
            }
        }

        return false;
    }

    /**
     * @param  array<int, array<int, float>>  $trackPoints
     * @return array<int, array<int, float>>
     */
    private function sampleTrack(array $trackPoints): array
    {
        $out = [];

        for ($i = 0; $i < count($trackPoints); $i += self::TRACK_SAMPLE_STEP) {
            $out[] = $trackPoints[$i];
        }

        return $out;
    }

    /**
     * Детерминиран псевдошум в [0,1).
     */
    private function noise(int $n): float
    {
        $x = sin($n * 12.9898) * 43758.5453;

        return $x - floor($x);
    }
}
