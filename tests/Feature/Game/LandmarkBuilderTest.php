<?php

declare(strict_types=1);

use App\Services\Game\LandmarkBuilder;
use App\Services\Game\LapFrame;
use App\Services\Game\PlanRing;

/**
 * What stands beside the road comes out of a map drawn for something else. These tests pin the rules that turn it into a
 * roadside: footprints keep their area, huts do not eat the places of houses, a hand edit finds its outline or fails, and
 * a planted tree stays behind the flash guard's line.
 *
 * The track is a circle of 640 m radius driven counter-clockwise, so side 1 (right) is the outside of the lap; the
 * projection is the identity, so the "map" is written in metres.
 */
const ROADSIDE_RADIUS = 640.0;

/**
 * @return array<int, array{0: float, 1: float}>
 */
function roadsideLine(): array
{
    $count = (int) round(2 * M_PI * ROADSIDE_RADIUS / 4);

    return array_map(
        fn (int $i): array => [ROADSIDE_RADIUS * cos(2 * M_PI * $i / $count), ROADSIDE_RADIUS * sin(2 * M_PI * $i / $count)],
        range(0, $count - 1),
    );
}

/**
 * A closed outline as the map gives it, from local corners [metres along the lap, metres away from the road], its origin
 * `distance` m from the centreline (outside the lap; negative = inside).
 *
 * @param  array<int, array{0: float|int, 1: float|int}>  $corners
 * @return array<int, array{0: float, 1: float}>
 */
function roadsideOutline(float $metre, float $distance, array $corners): array
{
    $angle = $metre / ROADSIDE_RADIUS;
    $ring = array_map(fn (array $corner): array => [
        cos($angle) * (ROADSIDE_RADIUS + $distance + $corner[1]) - sin($angle) * $corner[0],
        sin($angle) * (ROADSIDE_RADIUS + $distance + $corner[1]) + cos($angle) * $corner[0],
    ], $corners);

    return [...$ring, $ring[0]];
}

/**
 * A rectangle around that origin: `length` along the lap and `depth` across.
 *
 * @return array<int, array{0: float, 1: float}>
 */
function roadsideBox(float $metre, float $distance, float $length, float $depth): array
{
    [$l, $d] = [$length / 2, $depth / 2];

    return roadsideOutline($metre, $distance, [[-$l, -$d], [$l, -$d], [$l, $d], [-$l, $d]]);
}

/**
 * @param  array<string, mixed>  $raw
 * @param  array<string, mixed>  $plan
 * @return array<string, mixed>
 */
function roadsideBlock(array $raw, array $plan = []): array
{
    $line = roadsideLine();

    return (new LandmarkBuilder)->build(
        $raw,
        $line,
        fn (float $lon, float $lat): array => [$lon, $lat],
        400.0,
        new LapFrame($line, 4.0, 14.0),
        [
            'ring_points' => 8,
            ...$plan,
            'houses' => ['max' => 200, 'area' => 30, 'reach' => 200, 'large' => 400, ...$plan['houses'] ?? []],
            'trees' => ['wood' => 0, 'max' => 700, 'setback' => 95, ...$plan['trees'] ?? []],
        ],
    );
}

/**
 * The centre of an outline as config/game-landmarks.php names it: whole metres.
 *
 * @param  array<int, array<int, float>>  $ring  Closed
 * @return array{0: float, 1: float}
 */
function roadsideCentre(array $ring): array
{
    return array_map(round(...), PlanRing::centre(array_slice($ring, 0, -1)));
}

/** Distance from the centreline to a point of the block. */
function roadsideDistance(array $point): float
{
    return abs(hypot($point[0], $point[1]) - ROADSIDE_RADIUS);
}

/**
 * How far out the outlines of a list stand, to the nearest 10 m.
 *
 * @param  array<int, array<int, array<int, float>>>  $rings
 * @return array<int, int>
 */
function roadsideDistances(array $rings): array
{
    return array_map(fn (array $ring): int => (int) round(roadsideDistance(PlanRing::centre($ring)), -1), $rings);
}

/** What mesh.js makes of a place in the list of houses: 0 the lowest, 1 the tallest (hashNoise). */
function roadsideHeight(int $place): float
{
    $roll = sin(($place * 7 + 1) * 12.9898) * 43758.5453;

    return $roll - floor($roll);
}

it('cuts an outline to 8 points without losing the footprint', function (array $ring, float $least) {
    $simple = PlanRing::simplify($ring, 8);

    expect(count($simple))->toBeLessThanOrEqual(8)
        ->and(PlanRing::area($simple) / PlanRing::area($ring))->toBeGreaterThan($least)
        ->and(PlanRing::area($simple) / PlanRing::area($ring))->toBeLessThan(1.1);
})->with([
    // The 8 sharpest corners of a round hall lie next to each other: the old rule kept a sliver.
    'a round hall of 60 corners' => [array_map(fn (int $i): array => [50 * cos($i * M_PI / 30), 50 * sin($i * M_PI / 30)], range(0, 59)), 0.88],
    'a stepped block' => [[[0, 0], [80, 0], [80, 10], [70, 10], [70, 20], [60, 20], [60, 30], [50, 30], [50, 40], [0, 40]], 0.95],
    'a long wing with teeth on one end' => [[[0, 0], [100, 0], [100, 2], [98, 2], [98, 4], [100, 4], [100, 6], [98, 6], [98, 8], [100, 8], [100, 10], [0, 10]], 0.97],
]);

it('drops corners that cost nothing even from a short outline', function () {
    expect(PlanRing::simplify([[0, 0], [20, 0.05], [40, 0], [40, 10], [0, 10]], 8))->toHaveCount(4);
});

it('never folds an outline over itself', function () {
    // The corner under the notch costs the least, but the edge without it would cut through the notch: the notch goes.
    $ring = [[0, 0], [50, -4], [100, 0], [100, 50], [60, 50], [50, -2], [40, 50], [0, 50]];

    expect(PlanRing::simplify($ring, 7))->toHaveCount(5)->toContain([50.0, -4.0])->not->toContain([50.0, -2.0]);
});

it('takes the nearest real houses and leaves the huts out', function () {
    $map = ['buildings' => [
        roadsideBox(100, 60, 5, 5),      // a hut of 25 m²: was a 6 to 10 m tower
        roadsideBox(200, 150, 10, 10),
        roadsideBox(300, 40, 10, 10),
        roadsideBox(400, 300, 10, 10),   // real, but too far for its size
        roadsideBox(500, 300, 40, 30),   // large enough to be seen from there
        roadsideBox(600, 90, 10, 10),
    ]];
    $distances = fn (int $max): array => roadsideDistances(roadsideBlock($map, ['houses' => ['max' => $max]])['buildings']);

    // The order is that of the places, see below: the hall at 300 m is the one that fits the hut's.
    expect($distances(200))->toBe([40, 300, 90, 150])
        ->and($distances(2))->toBe([40, 90]);
});

it('gives what stood there before its old place in the list, because the scene takes a height from it', function () {
    $houses = [
        roadsideBox(100, 20, 10, 10),
        roadsideBox(200, 30, 10, 10),
        roadsideBox(300, 40, 5, 5),      // a hut: it had the third place
        roadsideBox(400, 50, 10, 10),
        roadsideBox(500, 60, 10, 10),
        roadsideBox(600, 70, 10, 10),
    ];
    $order = fn (array $plan): array => roadsideDistances(roadsideBlock(['buildings' => $houses], $plan)['buildings']);

    // Without the hut the last one has no place of its own left and takes the hut's: 60 and 70 m stood fifth and sixth.
    expect(roadsideHeight(2))->toBeLessThan(roadsideHeight(5))
        ->and($order([]))->toBe([20, 30, 70, 50, 60])
        // The scene drew every house one place earlier when the first was left out at the road.
        ->and($order(['houses' => ['left_out' => [0]]]))->toBe([30, 20, 50, 60, 70]);
});

it('lets no house grow when the list has become too short for its place', function (int $new, float $most, float $least) {
    // House n stands 20 + n m out, one in five of the old 160 is a house, the others are huts and go.
    $houses = array_map(fn (int $n): array => roadsideBox(40 * ($n % 100), 20 + $n, $n < 160 && $n % 5 !== 0 ? 2.5 : 10, 10), range(0, 159 + $new));
    $numbers = array_map(
        fn (array $ring): int => (int) round(roadsideDistance(PlanRing::centre($ring))) - 20,
        roadsideBlock(['buildings' => $houses], ['houses' => ['reach' => 400]])['buildings'],
    );
    $old = array_filter($numbers, fn (int $n): bool => $n < 160);
    $grown = array_map(fn (int $n, int $place): float => roadsideHeight($place) - roadsideHeight($n), $old, array_keys($old));

    expect($numbers)->toHaveCount(32 + $new)
        ->and(array_filter($numbers, fn (int $n, int $place): bool => $n === $place, ARRAY_FILTER_USE_BOTH))->toHaveCount((int) ceil((32 + $new) / 5))
        ->and(max($grown))->toBeLessThanOrEqual($most)
        ->and(min($grown))->toBeGreaterThan($least);
})->with([
    'hardly a free place: the lowest houses choose first' => [5, 0.02, -0.2],
    'room enough: the nearest height below, not the lowest' => [20, 0.0, -0.2],
]);

it('counts the houses of the old list to 160 and no further', function () {
    $near = array_map(fn (int $i): array => roadsideBox(20 * $i, 30, 5, 5), range(0, 159));
    $far = [roadsideBox(100, 150, 10, 10), roadsideBox(200, 160, 10, 10)];

    // Both are new in the list: they stand in their own order, whatever the old places would say.
    expect(roadsideDistances(roadsideBlock(['buildings' => [...$near, ...$far]])['buildings']))->toBe([150, 160]);
});

it('spends no place on a house the scene would leave out at the road', function () {
    $block = roadsideBlock(['buildings' => [
        roadsideBox(100, 14, 20, 12),    // its near wall is 8 m from the centreline: 1 m from the road's edge
        roadsideBox(200, 60, 10, 10),
    ]], ['houses' => ['max' => 1]]);

    expect($block['buildings'])->toHaveCount(1)
        ->and(roadsideDistance(PlanRing::centre($block['buildings'][0])))->toBeGreaterThan(55.0);
});

it('takes further houses only beside the stretches that name them', function () {
    $houses = [
        roadsideBox(100, 40, 10, 10),
        roadsideBox(1000, 80, 10, 10),
        roadsideBox(2000, 60, 10, 10),
        roadsideBox(1050, -90, 10, 10),  // the same metres, the other side
        roadsideBox(1100, 120, 10, 10),
    ];
    $block = roadsideBlock(['buildings' => $houses], ['houses' => ['max' => 1, 'more' => ['max' => 5, 'beside' => [[1, 900, 1200]]]]]);

    expect(array_map(fn (array $ring): int => (int) round(roadsideDistance(PlanRing::centre($ring)), -1), $block['buildings']))->toBe([40, 80, 120]);
});

it('drops the outline an edit names', function () {
    [$pits, $house] = [roadsideBox(20, 40, 100, 20), roadsideBox(300, 60, 10, 10)];
    $block = roadsideBlock(['buildings' => [$pits, $house]], ['outlines' => [['house' => roadsideCentre($pits), 'as' => 'drop']]]);

    expect($block['grandstands'])->toBe([])
        ->and($block['buildings'])->toHaveCount(1)
        ->and(PlanRing::area($block['buildings'][0]))->toBeLessThan(110.0);
});

it('turns mapped houses into stands, and puts them after the old stands', function () {
    [$old, $near, $far] = [roadsideBox(500, 40, 60, 15), roadsideBox(100, 40, 120, 12), roadsideBox(900, 80, 100, 20)];
    $block = roadsideBlock(
        ['grandstands' => [$old], 'buildings' => [$far, $near]],
        ['outlines' => [['house' => roadsideCentre($near), 'as' => 'stand'], ['house' => roadsideCentre($far), 'as' => 'stand']]],
    );

    // mesh.js takes a stand's height from its place in the list: the old one has to keep it, the new ones follow, the nearest first.
    expect($block['buildings'])->toBe([])
        ->and(array_map(fn (array $ring): int => (int) round(PlanRing::area($ring), -2), $block['grandstands']))->toBe([900, 1400, 2000]);
});

it('keeps a house the rule would leave out', function () {
    $far = roadsideBox(100, 320, 10, 10);
    $plan = fn (array $edits): array => ['outlines' => $edits];

    expect(roadsideBlock(['buildings' => [$far]], $plan([]))['buildings'])->toBe([])
        ->and(roadsideBlock(['buildings' => [$far]], $plan([['house' => roadsideCentre($far), 'as' => 'house']]))['buildings'])->toHaveCount(1);
});

it('cuts an outline between two lap metres and beyond a distance', function () {
    // 200 m long and 30 m deep, 25 to 55 m from the centreline, its middle at 400 m.
    $wing = roadsideBox(400, 40, 200, 30);
    $lap = new LapFrame(roadsideLine(), 4.0, 14.0);
    $edit = fn (array $cut): array => ['outlines' => [['house' => roadsideCentre($wing), 'as' => 'house', ...$cut]]];
    $spans = function (array $ring) use ($lap): array {
        $rows = array_map(fn (array $p): int => $lap->nearest($p[0], $p[1])[0] * 4, $ring);

        return [min($rows), max($rows)];
    };

    [$before] = roadsideBlock(['buildings' => [$wing]], $edit(['to' => 360]))['buildings'];
    [$after] = roadsideBlock(['buildings' => [$wing]], $edit(['from' => 420]))['buildings'];
    [$behind] = roadsideBlock(['buildings' => [$wing]], $edit(['beyond' => [[400, 45]]]))['buildings'];

    expect($spans($before)[1])->toBeLessThanOrEqual(364)
        ->and($spans($before)[0])->toBeLessThan(320)
        ->and($spans($after)[0])->toBeGreaterThanOrEqual(416)
        ->and(PlanRing::area($behind))->toBeGreaterThan(1700.0)->toBeLessThan(2100.0)
        ->and(min(array_map(roadsideDistance(...), $behind)))->toBeGreaterThan(44.0);
});

it('keeps the side of the road an edit names, and refuses a cut that leaves next to nothing', function () {
    // A stand on the inside of the lap whose one wing crosses the road: the mean of its corners lies on the other side.
    $stand = roadsideOutline(400, 0, [[-60, -60], [60, -60], [60, -10], [40, -10], [40, 200], [38, 200], [38, 190], [36, 190], [36, 180], [34, 180], [34, -10], [-60, -10]]);
    $edit = fn (array $beyond): array => ['outlines' => [['stand' => roadsideCentre($stand), 'as' => 'stand', 'beyond' => [$beyond]]]];
    $kept = fn (array $beyond): array => roadsideBlock(['grandstands' => [$stand]], $edit($beyond))['grandstands'][0];

    expect(PlanRing::area($kept([400, 19, -1])))->toBeGreaterThan(4500.0)
        ->and(max(array_map(fn (array $corner): float => hypot($corner[0], $corner[1]), $kept([400, 19, -1]))))->toBeLessThan(ROADSIDE_RADIUS - 15)
        ->and(min(array_map(fn (array $corner): float => hypot($corner[0], $corner[1]), $kept([400, 19]))))->toBeGreaterThan(ROADSIDE_RADIUS + 15)
        ->and(fn () => $kept([400, 185]))->toThrow(UnexpectedValueException::class);
});

it('keeps both ends of an outline that is named twice', function () {
    $pits = roadsideBox(400, 40, 200, 20);
    $at = roadsideCentre($pits);
    $block = roadsideBlock(['buildings' => [$pits]], ['outlines' => [
        ['house' => $at, 'as' => 'house', 'to' => 340],
        ['house' => $at, 'as' => 'house', 'from' => 460],
    ]]);

    expect($block['buildings'])->toHaveCount(2);
});

it('keeps the larger piece when a cut parts an outline', function () {
    // A U that opens away from the road: past 60 m only its two arms are left, 10 and 20 m wide.
    $court = [[0, 0], [60, 0], [60, 50], [40, 50], [40, 10], [10, 10], [10, 50], [0, 50]];
    $house = roadsideOutline(400, 30, $court);
    $block = roadsideBlock(['buildings' => [$house]], ['outlines' => [['house' => roadsideCentre($house), 'as' => 'house', 'beyond' => [[430, 60]]]]]);

    expect(PlanRing::piecesBeyond($court, [0, 30], [0, 1]))->toHaveCount(2)
        ->and($block['buildings'])->toHaveCount(1)
        ->and(PlanRing::area($block['buildings'][0]))->toBeGreaterThan(350.0)->toBeLessThan(450.0);
});

it('sets a house back where a larger one has a wall in the same plane', function (array $corners, array $expected) {
    // A podium of 60 by 20 m, its front 30 m from the centreline.
    $podium = [[-30, 0], [30, 0], [30, 20], [-30, 20]];
    $rings = roadsideBlock(['buildings' => [roadsideOutline(400, 30, $corners), roadsideOutline(400, 30, $podium)]])['buildings'];
    usort($rings, fn (array $a, array $b): int => PlanRing::area($a) <=> PlanRing::area($b));
    $angle = 400 / ROADSIDE_RADIUS;
    // Metres along the lap and away from the road again, to the nearest half.
    $local = fn (array $ring): array => array_map(fn (array $corner): array => [
        round((cos($angle) * $corner[1] - sin($angle) * $corner[0]) * 2) / 2,
        round((cos($angle) * $corner[0] + sin($angle) * $corner[1] - ROADSIDE_RADIUS - 30) * 2) / 2,
    ], $ring);

    expect($local($rings[0]))->toEqual($expected)
        ->and($local($rings[1]))->toEqual($podium);
})->with([
    'a tower on a corner of its podium' => [[[-30, 0], [-10, 0], [-10, 12], [-30, 12]], [[-29.5, 0.5], [-10, 0.5], [-10, 12], [-29.5, 12]]],
    'the same building twice' => [[[-30, 0], [30, 0], [30, 20], [-30, 20]], [[-29.5, 0.5], [29.5, 0.5], [29.5, 19.5], [-29.5, 19.5]]],
    'a front with a slight bend in it' => [[[-20, 0], [0, 0], [20, 1], [20, 12], [-20, 12]], [[-20, 0.5], [0, 0.5], [20, 1], [20, 12], [-20, 12]]],
    'a neighbour in the row, its fronts in one line' => [[[30, 0], [50, 0], [50, 20], [30, 20]], [[30, 0], [50, 0], [50, 20], [30, 20]]],
    'a wall a metre behind' => [[[-10, 1], [10, 1], [10, 12], [-10, 12]], [[-10, 1], [10, 1], [10, 12], [-10, 12]]],
]);

it('takes the points of an edit that writes the outline out', function () {
    $house = roadsideBox(400, 40, 40, 20);
    $ring = [[660, 380], [690, 380], [690, 400]];
    $block = roadsideBlock(['buildings' => [$house]], ['outlines' => [['house' => roadsideCentre($house), 'as' => 'house', 'ring' => $ring]]]);

    expect($block['buildings'])->toBe([$ring]);
});

it('fails on an edit that finds no outline, or two', function (array $buildings) {
    $edit = ['house' => roadsideCentre(roadsideBox(100, 40, 10, 10)), 'as' => 'drop'];

    expect(fn () => roadsideBlock(['buildings' => $buildings], ['outlines' => [$edit]]))->toThrow(UnexpectedValueException::class);
})->with([
    'none' => [[]],
    'two on one spot' => [[roadsideBox(100, 40, 10, 10), roadsideBox(100, 40, 20, 20)]],
]);

it('plants no tree nearer than the setback, in a house or by the water', function () {
    $house = roadsideBox(500, 110, 60, 30);
    $lake = array_slice(roadsideBox(700, 120, 80, 40), 0, -1);
    $plan = [
        'trees' => ['planted' => [
            [1, 400, 900, 95, 140, 8, 3, 30, 7],
            [-1, 400, 900, 96, 130, 10, 2, 8, 8],
            // Across the infield, up to 10 m from the other side of the lap.
            [-1, 1000, 1400, 1120, 1270, 20, 2, 10, 9],
        ]],
        'scenery' => [['water', 1, 660, 740, 0, 0, 0.5, 7, 1, $lake]],
    ];
    $trees = roadsideBlock(['buildings' => [$house]], $plan)['trees'];

    expect(count($trees))->toBeGreaterThan(150)
        ->and(min(array_map(roadsideDistance(...), $trees)))->toBeGreaterThanOrEqual(95.0)
        ->and(min(array_map(fn (array $tree): float => PlanRing::distance($house, $tree[0], $tree[1]), $trees)))->toBeGreaterThanOrEqual(5.9)
        ->and(min(array_map(fn (array $tree): float => PlanRing::distance($lake, $tree[0], $tree[1]), $trees)))->toBeGreaterThanOrEqual(19.9)
        ->and(roadsideBlock(['buildings' => [$house]], $plan)['trees'])->toBe($trees);
});

it('puts a planted tree in the place of an idle one and leaves the others where they were', function () {
    $woods = ['woods' => [roadsideBox(300, 300, 60, 60), roadsideBox(900, 80, 60, 60)]];
    $before = roadsideBlock($woods, ['trees' => ['wood' => 40]])['trees'];
    $after = roadsideBlock($woods, ['trees' => ['wood' => 40, 'idle' => ['beyond' => 200], 'planted' => [[1, 1500, 1580, 100, 120, 8, 1, 4, 3]]]])['trees'];
    $moved = array_keys(array_filter($before, fn (array $tree, int $i): bool => $tree !== $after[$i], ARRAY_FILTER_USE_BOTH));

    expect($after)->toHaveCount(count($before))
        ->and($moved)->toHaveCount(10)
        ->and(min(array_map(fn (int $i): float => roadsideDistance($before[$i]), $moved)))->toBeGreaterThan(200.0);
});

it('names the places of the planted trees, among the others and behind them', function () {
    $woods = ['woods' => [roadsideBox(300, 300, 60, 60), roadsideBox(900, 80, 60, 60)]];
    $before = roadsideBlock($woods, ['trees' => ['wood' => 40]]);
    $after = roadsideBlock($woods, ['trees' => ['wood' => 40, 'idle' => ['beyond' => 200], 'planted' => [[1, 1500, 1980, 100, 120, 8, 1, 4, 3]]]]);
    $named = array_merge(...array_map(fn (array $run): array => range(...$run), $after['planted']));
    $changed = array_keys(array_filter($after['trees'], fn (array $tree, int $i): bool => $tree !== ($before['trees'][$i] ?? null), ARRAY_FILTER_USE_BOTH));

    expect($before)->not->toHaveKey('planted')
        ->and($named)->toBe($changed)
        ->and(count($after['trees']))->toBeGreaterThan(40)
        // Runs, not single numbers: two that touch are one.
        ->and(count($after['planted']))->toBeGreaterThan(1);

    foreach (array_slice($after['planted'], 1) as $n => [$first]) {
        expect($first)->toBeGreaterThan($after['planted'][$n][1] + 1);
    }
});

it('clears old trees from the road where a circuit asks for it', function () {
    $trees = roadsideBlock(['woods' => [roadsideBox(300, 90, 60, 120)]], ['trees' => ['wood' => 60, 'clear' => 95]])['trees'];

    expect($trees)->not->toBe([])
        ->and(min(array_map(roadsideDistance(...), $trees)))->toBeGreaterThanOrEqual(94.9);
});

it('leaves the old trees out of the water as well', function () {
    $lake = array_slice(roadsideBox(300, 150, 60, 60), 0, -1);
    $wood = ['woods' => [roadsideBox(300, 150, 160, 160)]];
    $trees = fn (array $plan): array => roadsideBlock($wood, ['trees' => ['wood' => 80], ...$plan])['trees'];
    $dry = $trees(['scenery' => [['water', 1, 260, 340, 0, 0, 0.5, 7, 1, $lake]]]);

    expect($trees([]))->toHaveCount(80)
        ->and(count($dry))->toBeGreaterThan(10)->toBeLessThan(70)
        ->and(min(array_map(fn (array $tree): float => PlanRing::distance($lake, $tree[0], $tree[1]), $dry)))->toBeGreaterThanOrEqual(20.0);
});

it('refuses more trees than the scene is given, and rows inside the setback', function (array $trees) {
    expect(fn () => roadsideBlock([], ['trees' => $trees]))->toThrow(UnexpectedValueException::class);
})->with([
    'too many' => [['max' => 50, 'planted' => [[1, 0, 2000, 100, 130, 8, 1, 4, 1]]]],
    'too near' => [['planted' => [[1, 0, 100, 60, 130, 8, 1, 4, 1]]]],
]);

it('hands the scenery rows on as they are', function () {
    $rows = [['dune', -1, 550, 950, 45, 62, 4, 6, 11], ['crowd', 1, 1000, 1200, 16, 24, 53, 6, 1], ['deck', 1, 100, 130, 66, 66, 21, 7, 12], ['water', 1, 3900, 200, 0, 0, 0.5, 7, 13, [[0, 0], [40, 0], [40, 30]]]];

    expect(roadsideBlock([], ['scenery' => $rows])['scenery'])->toBe($rows)
        ->and(roadsideBlock([]))->not->toHaveKey('scenery');
});

it('refuses a scenery row the scene would skip without a word', function (array $row) {
    expect(fn () => roadsideBlock([], ['scenery' => [$row]]))->toThrow(UnexpectedValueException::class);
})->with([
    'an unknown kind' => [['dunes', 1, 0, 100, 45, 62, 4, 6, 1]],
    'a kind that is no more' => [['bank', 1, 0, 100, 45, 62, 4, 6, 1]],
    'a side by letter' => [['dune', 'R', 0, 100, 45, 62, 4, 6, 1]],
    'past the end of the lap' => [['dune', 1, 0, 9000, 45, 62, 4, 6, 1]],
    'inside out' => [['dune', 1, 0, 100, 62, 45, 4, 6, 1]],
    'for no tier' => [['dune', 1, 0, 100, 45, 62, 4, 0, 1]],
    'a shape on a dune' => [['dune', 1, 0, 100, 45, 62, 4, 6, 1, [[0, 0], [1, 0], [1, 1]]]],
    // scenery.js lets it rise over 24 m from either end.
    'a hedge that ends before it is as high as it says' => [['hedge', 1, 3960, 4000, 45, 49, 5, 6, 1]],
]);

it('hands on what the rule beside the road builds, with the flash windows that leave no room', function () {
    $look = ['g' => [84], 'l' => [86], 's' => 'sh', 'k' => ['s' => [1], 'h' => [1]], 't' => [70], 'p' => [], 'c' => [], 'b' => 20, 'q' => 80, 'a' => 95, 'w' => 50];

    expect(roadsideBlock([], ['near' => $look])['near'])->toBe($look)
        ->and(roadsideBlock([], ['near' => $look, 'full' => [500, 3000]])['near']['x'])->toBe([500, 3000])
        ->and(roadsideBlock([], ['near' => [...$look, 'x' => [1500, 500]], 'full' => [500, 3000]])['near']['x'])->toBe([500, 1500, 3000])
        // Behind the wire of a street circuit nothing stands that a full window would forbid.
        ->and(roadsideBlock([], ['near' => ['f' => [1], 'n' => 95], 'full' => [0]])['near'])->toBe(['f' => [1], 'n' => 95])
        ->and(roadsideBlock([]))->not->toHaveKey('near');
});

it('refuses a look that lacks one of its numbers', function (array $look) {
    expect(fn () => roadsideBlock([], ['near' => $look]))->toThrow(UnexpectedValueException::class, 'near');
})->with([
    'no lane' => [['g' => [84], 's' => 'sh', 'k' => [], 't' => [70], 'p' => [], 'c' => [], 'b' => 20, 'q' => 80, 'a' => 95, 'w' => 50]],
    'a street without its level' => [['f' => [1]]],
]);

it('puts what only the second map has behind the houses that stood there', function () {
    // 160 outlines of the first map, one in twenty of them a house; the second map has two more in front of them.
    $first = array_map(fn (int $n): array => roadsideBox(40 * ($n % 100), 30 + $n, $n % 20 === 0 ? 10 : 2.5, 10), range(0, 159));
    $second = ['buildings' => [roadsideBox(2000, 22, 10, 10), roadsideBox(2100, 26, 10, 10)], 'grandstands' => [roadsideBox(3000, 40, 80, 15)]];
    $old = roadsideBox(3500, 60, 60, 15);
    $order = fn (array $extra): array => roadsideDistances(roadsideBlock(['buildings' => $first, 'grandstands' => [$old], 'extra' => $extra])['buildings']);

    // Joined into the first map's list they would be its nearest and push every old house two places on.
    expect($order([]))->toHaveCount(8)
        ->and(array_slice($order($second), 0, 1))->toBe([30])
        ->and($order($second))->toHaveCount(10)
        ->and(roadsideDistances(roadsideBlock(['grandstands' => [$old], 'extra' => $second])['grandstands']))->toBe([60, 40]);
});

it('keeps an outline of the second map out beside a full flash window, 60 m deep', function (string $list, string $kind) {
    $outlines = [roadsideBox(700, 50, 20, 20), roadsideBox(700, 100, 20, 20), roadsideBox(1200, 50, 20, 20)];
    $shown = fn (array $plan): array => roadsideDistances(roadsideBlock(['extra' => [$list => $outlines]], $plan)[$list]);
    $drawn = fn (array $plan): array => (function (array $distances): array {
        sort($distances);

        return $distances;
    })($shown($plan));

    expect($drawn([]))->toBe([50, 50, 100])
        ->and($drawn(['full' => [500]]))->toBe([50, 100])
        ->and($drawn(['full' => [500, 1000]]))->toBe([100])
        // What the first map has stays whatever the window reads.
        ->and(roadsideBlock([$list => $outlines], ['full' => [500, 1000]])[$list])->toHaveCount(3)
        // An edit that names it brings it in.
        ->and($drawn(['full' => [500], 'outlines' => [[$kind => roadsideCentre($outlines[0]), 'as' => $kind]]]))->toBe([50, 50, 100]);
})->with([
    'houses' => ['buildings', 'house'],
    'stands' => ['grandstands', 'stand'],
]);

it('holds houses back that the scene did not have, each map by its own distance', function () {
    // The first map's at 40 and 120 m were left out before, so they are as new as the second map's at 60 and 130 m.
    $first = [roadsideBox(200, 40, 10, 10), roadsideBox(500, 50, 10, 10), roadsideBox(800, 120, 10, 10)];
    $second = [roadsideBox(1100, 60, 10, 10), roadsideBox(1400, 130, 10, 10)];
    $drawn = function (array $rule, array $plan = []) use ($first, $second): array {
        $distances = roadsideDistances(roadsideBlock(
            ['buildings' => $first, 'extra' => ['buildings' => $second]],
            [...$plan, 'houses' => ['left_out' => [0, 2], ...$rule]],
        )['buildings']);
        sort($distances);

        return $distances;
    };

    expect($drawn([]))->toBe([40, 50, 60, 120, 130])
        ->and($drawn(['new_beyond' => [100, 0]]))->toBe([50, 60, 120, 130])
        ->and($drawn(['new_beyond' => [0, 100]]))->toBe([40, 50, 120, 130])
        ->and($drawn(['new_beyond' => [100, 100]]))->toBe([50, 120, 130])
        // One held back keeps its room: no farther house moves up.
        ->and($drawn(['new_beyond' => [100, 100], 'max' => 4]))->toBe([50, 120])
        // An edit that names one brings it in.
        ->and($drawn(['new_beyond' => [100, 100]], ['outlines' => [['house' => roadsideCentre($second[0]), 'as' => 'house']]]))->toBe([50, 60, 120, 130]);
});

it('leaves what the scene had while an edit is off', function () {
    [$house, $block] = [roadsideBox(500, 40, 60, 14), roadsideBox(900, 45, 40, 30)];
    $edits = fn (bool $off): array => ['outlines' => [
        ['house' => roadsideCentre($house), 'as' => 'stand', 'off' => $off],
        ['house' => roadsideCentre($block), 'as' => 'house', 'off' => $off],
    ]];
    $map = ['buildings' => [$house], 'extra' => ['buildings' => [$block]]];
    $on = roadsideBlock($map, $edits(false));
    $off = roadsideBlock($map, $edits(true));

    expect($off['grandstands'])->toBe([])
        ->and(roadsideDistances($off['buildings']))->toBe([40])
        ->and(roadsideDistances($on['grandstands']))->toBe([40])
        ->and(roadsideDistances($on['buildings']))->toBe([50])
        // A switch nobody has turned yet has to find its outline all the same.
        ->and(fn () => roadsideBlock(['buildings' => [$house]], $edits(true)))->toThrow(UnexpectedValueException::class);
});

it('leaves the others where they are when one is switched', function () {
    $houses = array_map(fn (int $n): array => roadsideBox(300 * $n, 30 + 10 * $n, 40, 12), range(1, 6));
    // Those at 50 and 80 m are stands for good, those at 40, 60 and 70 m are trials.
    $stands = fn (array $off): array => roadsideDistances(roadsideBlock(['buildings' => $houses], ['outlines' => array_map(
        fn (int $n): array => ['house' => roadsideCentre($houses[$n]), 'as' => 'stand', ...(isset($off[$n]) ? ['off' => $off[$n]] : [])],
        range(0, 4),
    )])['grandstands']);

    expect($stands([0 => false, 2 => false, 3 => false]))->toBe([50, 80, 40, 60, 70])
        ->and($stands([0 => false, 2 => false, 3 => true]))->toBe([50, 80, 40, 60])
        // Only the last one of the longer list has to look for another place.
        ->and($stands([0 => true, 2 => false, 3 => false]))->toBe([50, 80, 70, 60])
        ->and($stands([0 => true, 2 => true, 3 => true]))->toBe([50, 80]);
});

it('gives a house on trial the place at the end of a full list', function () {
    $houses = array_map(fn (int $n): array => roadsideBox(300 * $n, 170 + 5 * $n, 10, 10), range(1, 6));
    $blocks = [roadsideBox(2500, 40, 20, 20), roadsideBox(2700, 50, 20, 20)];
    $order = fn (bool $first, bool $second): array => roadsideDistances(roadsideBlock(
        ['extra' => ['buildings' => [...$houses, ...$blocks]]],
        ['houses' => ['max' => 6], 'outlines' => [
            ['house' => roadsideCentre($blocks[0]), 'as' => 'house', 'off' => $first],
            ['house' => roadsideCentre($blocks[1]), 'as' => 'house', 'off' => $second],
        ]],
    )['buildings']);
    [$none, $one, $both] = [$order(true, true), $order(false, true), $order(false, false)];

    expect($one)->toBe([...array_slice($none, 0, 5), 40])
        ->and($both)->toBe([...array_slice($none, 0, 4), 50, 40]);
});

it('writes one character a house for its storeys, and marks the ones that may not grow', function () {
    $houses = [
        roadsideBox(200, 30, 10, 10),
        roadsideBox(400, 40, 10, 10),
        roadsideBox(700, 50, 10, 10),
        roadsideBox(800, 60, 10, 10),
        roadsideBox(900, 110, 10, 10),
        roadsideBox(1200, 70, 10, 10),
        roadsideBox(1300, 80, 10, 10),
    ];
    $entry = fn (int $n, float|int|null $metres, float|int|null $storeys): array => [...PlanRing::centre(array_slice($houses[$n], 0, -1)), $metres, $storeys];
    $heights = [
        $entry(0, 12.8, 9),       // metres go before storeys: three of 4 m
        $entry(1, 1.5, null),     // the lowest one has one
        $entry(2, 40, null),      // ten, beside the full window
        $entry(4, null, 12),      // of 3.2 m each on the map, so ten; beside the window too, but past 60 m
        $entry(5, 999, null),     // the last character is '~'
        $entry(6, 432, 93),       // a project: the config says 0
    ];
    $plan = ['full' => [500], 'houses' => ['storeys' => [[...PlanRing::centre(array_slice($houses[6], 0, -1)), 0]]]];
    $block = roadsideBlock(['buildings' => $houses, 'extra' => ['heights' => $heights]], $plan);

    expect(roadsideDistances($block['buildings']))->toBe([30, 40, 50, 60, 70, 80, 110])
        // Three, one; ten and nothing known where no house may grow; the most; none; ten.
        ->and($block['storeys'])->toBe('31-#~0:')
        ->and(roadsideBlock(['buildings' => $houses, 'extra' => ['heights' => []]]))->not->toHaveKey('storeys')
        ->and(roadsideBlock(['buildings' => $houses], ['full' => [500]])['storeys'])->toBe('00##000');
});

it('keeps the storeys with their house when places are given out and past the cap', function () {
    $houses = [
        roadsideBox(100, 30, 5, 5),      // a hut: its place goes to the last house
        roadsideBox(200, 40, 10, 10),
        roadsideBox(300, 50, 10, 10),
        roadsideBox(1000, 60, 10, 10),
    ];
    $heights = array_map(fn (int $n): array => [...PlanRing::centre(array_slice($houses[$n], 0, -1)), 4 * $n, null], [1, 2, 3]);
    $block = fn (array $rule): array => roadsideBlock(['buildings' => $houses, 'extra' => ['heights' => $heights]], ['houses' => $rule]);
    $told = function (array $block): array {
        $byDistance = array_combine(roadsideDistances($block['buildings']), str_split($block['storeys']));
        ksort($byDistance);

        return $byDistance;
    };

    expect(roadsideDistances($block([])['buildings']))->not->toBe([40, 50, 60])
        ->and($told($block([])))->toBe([40 => '1', 50 => '2', 60 => '3'])
        ->and($told($block(['max' => 2, 'more' => ['max' => 5, 'beside' => [[1, 900, 1100]]]])))->toBe([40 => '1', 50 => '2', 60 => '3']);
});

it('hands the forest seeds on for the outlines they were worked out with, and for no others', function () {
    $houses = [roadsideBox(200, 30, 10, 10), roadsideBox(400, 40, 10, 10)];
    $outlines = function (array $block): string {
        $texts = array_map(json_encode(...), [...$block['grandstands'], ...$block['buildings']]);
        sort($texts);

        return substr(sha1(implode('|', $texts)), 0, 12);
    };
    $fill = ['for' => $outlines(roadsideBlock(['buildings' => $houses])), 'freed' => [1450295, 2450001], 'taken' => [1451823]];

    expect(roadsideBlock(['buildings' => $houses], ['fill' => $fill])['fill'])->toBe([[1450295, 2450001], [1451823]])
        ->and(roadsideBlock(['buildings' => $houses]))->not->toHaveKey('fill')
        ->and(fn () => roadsideBlock(['buildings' => array_slice($houses, 0, 1)], ['fill' => $fill]))->toThrow(UnexpectedValueException::class);
});

it('gives the number of a tree in the water to a planted one', function () {
    $lake = array_slice(roadsideBox(300, 150, 60, 60), 0, -1);
    $trees = fn (array $rule): array => roadsideBlock(
        ['woods' => [roadsideBox(300, 150, 160, 160)]],
        ['trees' => ['wood' => 60, ...$rule], 'scenery' => [['water', 1, 260, 340, 0, 0, 0.5, 7, 1, $lake]]],
    )['trees'];
    $before = roadsideBlock(['woods' => [roadsideBox(300, 150, 160, 160)]], ['trees' => ['wood' => 60]])['trees'];
    $dry = $trees([]);
    $wet = array_keys(array_filter($before, fn (array $tree): bool => ! in_array($tree, $dry, true)));
    $after = $trees(['idle' => [], 'planted' => [[1, 1500, 2300, 100, 120, 10, 1, 4, 3]]]);

    expect(count($wet))->toBeGreaterThan(5)
        ->and($after)->toHaveCount(80 + count($dry))
        // Every dry one keeps its number, and with it its kind, its turn and its clones.
        ->and(array_diff_key(array_slice($after, 0, 60), array_flip($wet)))->toBe(array_diff_key($before, array_flip($wet)));
});

it('leaves the points in the water in the list where the game counts them', function () {
    $lake = array_slice(roadsideBox(300, 150, 60, 60), 0, -1);
    $trees = fn (array $rule, array $scenery): array => roadsideBlock(
        ['woods' => [roadsideBox(300, 150, 160, 160)]],
        ['trees' => ['wood' => 60, ...$rule], 'scenery' => $scenery],
    )['trees'];
    $before = $trees([], []);
    $after = $trees(['keeps_drowned' => true, 'planted' => [[1, 1500, 2300, 100, 120, 10, 1, 4, 3]]], [['water', 1, 260, 340, 0, 0, 0.5, 7, 1, $lake]]);

    expect($after)->toHaveCount(60 + 80)
        ->and(array_slice($after, 0, 60))->toBe($before);
});

it('refuses a row of trees that finds no place at all', function () {
    // Across the infield the other side of the lap is always nearer than 95 m.
    expect(fn () => roadsideBlock([], ['trees' => ['planted' => [[-1, 0, 200, 1260, 1270, 20, 2, 4, 1]]]]))->toThrow(UnexpectedValueException::class);
});
