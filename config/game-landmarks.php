<?php

declare(strict_types=1);

/*
|--------------------------------------------------------------------------
| The roadside of each circuit
|--------------------------------------------------------------------------
|
| What game:build-landmarks adds to, or changes in, the OpenStreetMap answers
| cached in storage/app/game/landmarks: {slug}.json, and {slug}.extra.json with
| the outlines that one lacks and the heights of houses. The builder is
| App\Services\Game\LandmarkBuilder; the result is the `landmarks` object of
| public/game-tracks/{slug}.json. The simulation never reads it.
|
| Hand edits belong here and nowhere else: the next run rewrites the object.
|
| Axes are the track file's own: metres, x east, z north. Lap metres count from
| the start line in the driving direction; side 1 is right, -1 is left.
| Outlines and trees are measured from the CENTRELINE, scenery rows from the
| road's EDGE (that is how resources/js/game/scenery.js reads them).
|
*/

return [
    // Outlines keep at most this many points; the corner that costs the least area goes first.
    'ring_points' => 8,

    // The house rule: footprints of `area` m² and more within `reach` m of the road, and those of `large` m² and more
    // as far as the search radius (config game.landmarks.radius). The `max` nearest are taken.
    'houses' => ['max' => 200, 'area' => 30, 'reach' => 200, 'large' => 400],

    // `wood`: points shared out over the OSM woods. `max`: with the planted ones. `setback`: a planted tree stands at
    // least this far from every part of the lap, because the game adds clones up to 18 m away from a point and W3's
    // flash guard starts at 76 m on phones.
    'trees' => ['wood' => 700, 'max' => 700, 'setback' => 95],

    /*
    | Per circuit:
    |
    |   rest      SHA-1 (12 hex digits) of its track file without the landmarks object: the points and everything else the
    |             simulation reads. game:build-landmarks touches no file that differs.
    |   gzip      the most the file may weigh, bytes after gzip level 9: it loads before the first frame. 1,500 of Baku's,
    |             Interlagos's and Albert Park's are kept for the rows of the first hundred metres beside the road.
    |   second_map  false leaves {slug}.extra.json out of the circuit, its outlines and its heights: the way back to the first map.
    |   full      flash windows (500 m, by their first lap metre) whose stored readings leave no room: within 60 m of the road
    |             beside them no outline of the second map stands unless an edit names it, and no house may pass today's height.
    |   outlines  hand edits of single outlines. `house` or `stand`: what the map calls it, with its centre (the mean of
    |             its corners, ±1 m; the cached answers carry no ids). `as`: drop, house or stand; the house rule does not
    |             apply to an edited outline. A cut keeps the part `from` / `to` a lap metre, or `beyond` lines
    |             of [lap metre, metres from the centreline(, side)]: without a side the one the centre lies on, so an
    |             outline that crosses the road has to name it. One outline may be named twice to keep both of its ends.
    |             `ring` replaces the outline.
    |             `off` makes a trial of it: true leaves what the scene had before (a house of the first map a house, an outline
    |             only the second one has not there), false builds it. `read` is the window that decides, read from its start and
    |             from 20 and 40 m on. Trials have places of their own at the end of their list: a switch moves no stand but the last.
    |   houses    overrides of the house rule; `more` takes further real houses beside the named stretches. `left_out`: the
    |             ranks, among the 160 nearest outlines, of those mesh.js left out at the road before the house rule. The
    |             others' places in the old list follow from it, and with them their heights. `storeys`: [x, z, storeys of 4 m]
    |             for an outline, by its centre, whose mapped height is not that of one plain block. `new_beyond`: a house the
    |             scene did not have before stands at least so many metres from the road's edge, [the first map's, the second
    |             map's]. It keeps its room under `max`, so nothing else changes with the numbers; [0, 0] builds them all.
    |   trees     `clear`: OSM points nearer than this to the centreline go. `idle`: OSM points that give their place in
    |             the list to planted ones (`beyond` so many metres, `beside` [from, to, within], and any that a sheet of water
    |             would drown), so the other trees keep their number and with it their shape. `keeps_drowned`: points in the water
    |             stay in the list, because vegetation.js counts a forest's list before it fells them. `planted`: rows of
    |             [side, from, to, near, far, step, per, spread, seed]: `per` trees every `step` m, `near`..`far` m from
    |             the centreline, scattered over `spread` m along the lap.
    |   scenery   rows for scenery.js: [kind, side, from, to, near, far, gap, tiers, seed(, shape)].
    |   later     trees and scenery that need code which is not there yet; `on` joins them to the lists above.
    |   fill      seeds of the forest that vegetation.js fills in by itself: the points this file's outlines set `freed`, and
    |             those they have `taken`. With them every other tree stands where its flash readings were taken. They hold for
    |             the outlines of `for`; after a change of one the build stops until they are worked out again or removed.
    */
    'tracks' => [
        'monza' => [
            'rest' => '87d31e67766c',
            'gzip' => 30267,
            'full' => [500, 4000, 4500, 5000],
            'houses' => ['left_out' => [0]],
            'outlines' => [
                // The real pit building stands where the game has its own garages (5,608 to 76 m).
                ['house' => [-555, -300], 'as' => 'drop'],
                ['house' => [-575, -500], 'as' => 'house', 'to' => 5600],
                // On the pit lane.
                ['house' => [-605, -569], 'as' => 'drop'],
                ['stand' => [-610, -858], 'as' => 'drop'],
                ['stand' => [-605, -920], 'as' => 'drop'],
                ['stand' => [-601, -940], 'as' => 'drop'],
                ['stand' => [-609, -879], 'as' => 'drop'],
                ['stand' => [-595, -960], 'as' => 'drop'],
                ['stand' => [-608, -899], 'as' => 'drop'],
                ['stand' => [-606, -856], 'as' => 'drop'],
                ['stand' => [-606, -816], 'as' => 'stand', 'beyond' => [[5260, 21]]],
                ['stand' => [-556, -204], 'as' => 'stand', 'from' => 80, 'beyond' => [[100, 21]]],
                // Inside the game's own main stand.
                ['stand' => [-615, -206], 'as' => 'drop'],
                ['stand' => [-628, -290], 'as' => 'drop'],
                // A corner of it stood in the run-off.
                ['stand' => [-380.8, -1069.5], 'as' => 'stand', 'beyond' => [[4820, 18]]],
            ],
            // Behind the pit lane exit, where only a lawn lay.
            'scenery' => [
                ['hedge', 1, 200, 500, 45, 49, 5, 6, 271],
                ['road', 1, 200, 496, 60, 96, 48, 6, 272],
            ],
            // The belt behind the pit lane exit, past the last things on its service road.
            'later' => [
                'on' => true,
                'trees' => ['max' => 840, 'planted' => [[1, 200, 500, 106, 120, 10, 2, 6, 1]]],
            ],
            'fill' => [
                'for' => 'ec67ef3c7169',
                'freed' => [
                    1452042, 2452781, 2453190, 2453361, 2453411, 2453512, 2453580, 2453582, 2453625, 2453627, 2453729,
                    2453734, 2455360, 2455796, 2456015, 2456234, 2456340, 2457210, 2457320, 2457323,
                ],
                'taken' => [
                    1451823, 1451932, 1451933, 1451934, 1451935, 1452043, 1452044, 1452045, 2451370, 2451476, 2451479,
                    2451580, 2451581, 2451582, 2451583, 2451584, 2451585, 2451687, 2451690, 2451691, 2451692, 2451693,
                    2451694, 2451796, 2451800, 2451801, 2451802, 2451803, 2451807, 2451823, 2451905, 2451912, 2452431,
                    2452538, 2452654, 2452763, 2453519, 2453521, 2453629, 2453694, 2453695, 2453804, 2453913, 2453914,
                    2453915, 2454019, 2454020, 2454129, 2454238,
                ],
            ],
        ],
        'spa' => [
            'rest' => '2fee7a1438a4',
            'gzip' => 30500,
            'full' => [0, 500, 1000, 2000, 3000, 6500],
            'houses' => ['left_out' => [5, 12, 13]],
            'outlines' => [
                // 29 m², under the rule's 30, but the only thing on that side for 200 m.
                ['house' => [459.5, -875.2], 'as' => 'house'],
                // Beside full flash windows (0 to 1,000 m on phones) no face may move: this stand keeps today's outline.
                ['stand' => [-108, 948.2], 'as' => 'stand', 'ring' => [[-76.7, 927.4], [-92.9, 941.8], [-130.7, 975.7], [-130.3, 976.2], [-106.2, 941.9], [-107, 940.8], [-98.5, 935.3], [-90.9, 928.6]]],
                // True (1,416 m² for 397, 27.9 m from the edge for 31.3): 'ring' => [[-65.6, 917.6], [-113.7, 965.2], [-148.3, 987.5], [-163.2, 991.2], [-167.4, 984.3], [-121.5, 955.1], [-90.9, 928.6], [-73.1, 909.2]]
                // Today a sliver of 1 % of its area; whole it would be a new crowd 55 m from the road there.
                ['stand' => [161.5, 857.3], 'as' => 'drop'],
                ['house' => [-222, 844], 'as' => 'house', 'from' => 84],
            ],
            'scenery' => [
            ],
            'fill' => [
                'for' => 'ce12ddf964b7',
                'freed' => [
                    1452415, 1458676, 1464258, 2461899,
                ],
                'taken' => [
                    1452534, 1452876, 1453217, 1466065, 1466066, 1466067, 1466068, 1466177, 1466292,
                ],
            ],
        ],
        'silverstone' => [
            'rest' => '47c5eeef893d',
            'gzip' => 25977,
            'full' => [0, 500, 3000, 5500],
            'houses' => [
                'left_out' => [0, 1, 7],
                // The map names the height of its highest wing.
                'storeys' => [
                    [-342.4, -242.1, 6],
                ],
            ],
            'outlines' => [
                ['house' => [124, 828], 'as' => 'drop'],
                ['house' => [189, 818], 'as' => 'house', 'from' => 124],
                ['house' => [63, 807], 'as' => 'drop'],
                ['house' => [-24, 798], 'as' => 'drop'],
                // Tagged building=no.
                ['house' => [33.9, 931.5], 'as' => 'drop'],
            ],
            // A loose tree line round the airfield and a few trees between the legs, all past 95 m: the place stays
            // flat and open.
            'trees' => [
                'planted' => [
                    [-1, 1000, 2360, 150, 260, 13, 1, 12, 1],
                    [-1, 1420, 1960, 96, 140, 70, 7, 40, 2],
                    [1, 1380, 2080, 140, 260, 16, 1, 12, 3],
                    [-1, 2340, 3400, 140, 240, 14, 1, 12, 4],
                    [-1, 4360, 5000, 120, 240, 14, 1, 12, 5],
                    [1, 4380, 4980, 100, 200, 15, 1, 12, 6],
                    [1, 3480, 3960, 110, 220, 14, 1, 12, 7],
                ],
            ],
            // Hedges at the edge of the field.
            'scenery' => [
                ['hedge', -1, 1000, 2300, 300, 307, 9, 6, 245],
                ['hedge', -1, 2340, 3400, 260, 267, 9, 6, 246],
            ],
        ],
        'monaco' => [
            'rest' => 'd2a467cd69a4',
            'gzip' => 24142,
            'full' => [0, 500, 1000, 1500, 2000, 2500, 3000],
            'houses' => [
                // Should a flash reading fail for the new houses behind the fence: [0, 100] holds back those of the second map within 100 m.
                'new_beyond' => [0, 0],
                'left_out' => [0, 1, 2, 4, 5, 6, 7, 8, 9, 11, 13, 20, 27, 28, 29, 33, 39],
                // The map names the height of the tower that stands on it.
                'storeys' => [
                    [509.8, 575.7, 8],
                    // 25 and 18 floors on the map. As high as that they beat over the fence at 3,170 m and at 920 m (phone).
                    [-233.2, 150, 5],
                    [480.9, 467.6, 5],
                ],
            ],
            'outlines' => [
                // Two piers and a hut in the harbour of circuits.js.
                ['house' => [102.2, -24], 'as' => 'drop'],
                ['house' => [317.5, 0.7], 'as' => 'drop'],
                ['house' => [-113.4, -339.8], 'as' => 'drop'],
                ['house' => [46.1, 169], 'as' => 'house', 'beyond' => [[292, 24]]],
                // 18 m², under the rule's 30, but the only thing on that side for 200 m.
                ['house' => [-297.6, -263.7], 'as' => 'house'],
                // Whole, these two reach the asphalt and would be left out; every window of the lap is full, so they stay as they are.
                ['house' => [91.5, 99.1], 'as' => 'house', 'ring' => [[56, 76.1], [60.9, 109.5], [56.7, 114.2], [79.1, 119.6], [97.7, 107.9], [96.3, 111.1], [117.8, 114], [122.3, 100.8]]],
                // True (1,645 m² for 1,605, 3.7 m from the edge for 3.4): 'ring' => [[56, 76.5], [54.8, 93.6], [64.3, 113.8], [79.1, 119.6], [88, 104], [109.8, 116.3], [117.8, 114], [124.6, 98.6]]
                ['house' => [220.8, 278.5], 'as' => 'house', 'ring' => [[279.1, 351.1], [279.9, 339.7], [281.3, 338.7], [172.7, 232.9], [177.8, 277.3], [179.2, 276.2], [187.5, 287.2], [191.7, 284]]],
                // True (7,358 m² for 2,693, 5.6 m from the edge for 5.9): 'ring' => [[163.4, 255.2], [191.7, 284], [253.9, 366.7], [283.3, 347.9], [246.9, 274.4], [229.1, 247], [202.2, 215.4], [175.7, 227]]
                ['house' => [-138, 54], 'as' => 'drop'],
                // A slab 4 m wide alone between two blocks, L 2,968, and a front with a step in it and a slit behind it, L 3,120: both
                // are drawn on to the next block, for beside the chase camera (phone) every end wall there was a beat of light.
                // True: 'ring' => [[-387.1, -210.7], [-372.2, -209.3], [-372.3, -205.1], [-387.4, -207.3]]
                ['house' => [-379.8, -208.1], 'as' => 'house', 'ring' => [[-384.2, -226.7], [-371.1, -225.4], [-374.6, -196.5], [-386.5, -198.4]]],
                // True: 'ring' => [[-389.6, -43.1], [-369.8, -47.6], [-371.6, -55.3], [-373.4, -53.6], [-391.1, -49.9]]
                ['house' => [-379.1, -49.9], 'as' => 'house', 'ring' => [[-385.2, -35.1], [-367.8, -42.4], [-373.4, -53.6], [-391.1, -49.9]]],
            ],
            // A quay, and a wall where the ground beside the street lies lower. The boats start 62
            // to 88 m out: every window of the lap is full, and nearer the ground comes up through the water.
            'scenery' => [
                ['wall', -1, 1500, 2560, 4.5, 4.9, 0.7, 7, 141],
                ['wall', 1, 960, 1124, 4.5, 4.9, 0.9, 7, 145],
                ['boats', -1, 1512, 1720, 88, 118, 12, 6, 146],
                ['boats', -1, 1512, 1720, 120, 152, 12, 6, 147],
                ['boats', -1, 1840, 1980, 68, 108, 12, 6, 149],
                ['boats', -1, 2236, 2352, 62, 102, 12, 6, 150],
                ['boats', -1, 2240, 2352, 104, 150, 12, 6, 151],
                ['boats', -1, 2476, 2544, 86, 106, 12, 6, 152],
            ],
            // The wall of the upper street over the harbour, where the ground beside it lies up to 26 m lower: without it the street
            // hangs in the sky. Flush with its road, so that nobody up there sees it, and on desktops alone: on phones the flash windows
            // 0 and 3,000 rose. Its twin ['wall', 1, 2680, 3324, 4.5, 4.9, 0, 4, 143] waits: with it window 2,500 rose from 5 to 7 (High, painter).
            'later' => [
                'on' => true,
                'scenery' => [
                    ['wall', 1, 0, 432, 4.5, 4.9, 0, 4, 142],
                ],
            ],
        ],
        'suzuka' => [
            'rest' => 'd7bb66c34c43',
            'gzip' => 29360,
            'full' => [0, 4000, 5000],
            'houses' => ['left_out' => [0, 1, 2, 4, 16]],
            'outlines' => [
                // Stands in reality: along the start straight (the game's own main stand begins at 5,780 m) and outside turns 1 and 2.
                ['house' => [691, 16], 'as' => 'stand', 'to' => 5775],
                ['house' => [979.4, -558], 'as' => 'stand'],
                ['house' => [947.8, -573.6], 'as' => 'stand'],
                ['house' => [594, 15], 'as' => 'house', 'to' => 5704],
                // Fourteen more the map has spectators on. Each is a new crowd and has to pass a reading of its own; those within 60 m
                // of a full window stay plain houses until then. From across the lap window 4,000 sees the stand at R 2,356 as well,
                // and window 5,000 the ones at L 1,144 and L 1,416: they are read there too.
                ['house' => [558.6, -251], 'as' => 'stand', 'off' => false, 'read' => 500], // L 1,040-1,112, 30 m out
                ['house' => [437.6, -156.7], 'as' => 'stand', 'off' => false, 'read' => 1000], // L 1,144-1,392, 14 m
                ['house' => [350.5, 78.2], 'as' => 'stand', 'off' => false, 'read' => 1000], // L 1,416-1,672, 12 m
                ['house' => [-175.7, 126.6], 'as' => 'stand', 'off' => false, 'read' => 2000], // R 2,356-2,468, 15 m
                ['house' => [-280.5, 356.1], 'as' => 'stand', 'off' => false, 'read' => 2500], // R 2,756-2,812, 20 m
                ['house' => [-73.6, 83.9], 'as' => 'stand', 'off' => false, 'read' => 4500], // L 4,764-4,908, 23 m
                ['house' => [838.9, -168.9], 'as' => 'stand', 'off' => true, 'read' => 0], // L 132-248, 13 m
                ['house' => [805.3, -511.5], 'as' => 'stand', 'off' => true, 'read' => 500], // L 628-956, 31 m; window 0 as well
                ['house' => [217, 286.8], 'as' => 'stand', 'off' => true, 'read' => 5000, 'beyond' => [[5176, 37]]], // L 5,172-5,180, 31 m
                ['house' => [261.2, 300.1], 'as' => 'stand', 'off' => true, 'read' => 5000], // L 5,180-5,296, 38 m
                ['house' => [302.3, 309.3], 'as' => 'stand', 'off' => true, 'read' => 5000], // L 5,296-5,320, 33 m
                ['house' => [323.5, 298.6], 'as' => 'stand', 'off' => true, 'read' => 5000], // L 5,296-5,352, 19 m
                ['house' => [508, 247.4], 'as' => 'stand', 'off' => true, 'read' => 5000], // L 5,452-5,512, 22 m
                ['house' => [646.4, 106.5], 'as' => 'stand', 'off' => true, 'read' => 5500], // L 5,584-5,768, 29 m; window 5,000 as well
            ],
            // Hedges for the wood that hides the car park before turn 1, and on the bare lawns after the S curves and before the crossover.
            'scenery' => [
                ['hedge', 1, 304, 412, 60, 64, 2.2, 6, 290],
                ['hedge', -1, 2228, 2300, 40, 44, 2.2, 6, 291],
                ['hedge', -1, 2396, 2476, 30, 34, 2.2, 6, 292],
                ['hedge', 1, 2356, 2476, 40, 44, 2.2, 6, 293],
            ],
            'fill' => [
                'for' => 'ece28e5e7653',
                'freed' => [
                    1455974, 1456787, 1457115, 1457278, 1457279, 1457441, 1457604, 1459073, 1459074, 1459236, 1459399,
                    1459400, 1459401, 1459563, 1459564, 1459728, 1459729, 1459893, 1460387, 1463502, 1463831, 1463995,
                    1464323,
                ],
                'taken' => [
                    1453129, 1453291, 1453292, 1453454, 1453455, 1453456, 1456625, 1456789, 1456952, 1457117, 1457280,
                    1457443, 1458908, 1458909, 1459071, 1459072, 1459235, 1459562, 1459726, 1459890, 1459891, 1460054,
                    1460055, 1460056, 1460057, 1460059, 1460060, 1460218, 1460220, 1460221, 1460222, 1460223, 1462182,
                    1463008, 1463664, 1463992, 1463993, 1464157, 1464321, 1464485, 1464649, 1464650, 1464658, 1464659,
                    1464813, 1464814, 2452549, 2453817, 2453957, 2455354, 2457294, 2457295, 2459199, 2459460, 2459461,
                    2459598, 2459599, 2459605, 2459736, 2459737, 2459742, 2459874, 2459875, 2459879, 2459880, 2460013,
                ],
            ],
        ],
        'red_bull_ring' => [
            'rest' => 'be1585d475ad',
            'gzip' => 23282,
            'full' => [0, 1000, 2500],
            'outlines' => [
                // Beside the full window of turn 1 no face may move: these two keep today's outlines.
                ['stand' => [-252, -269.7], 'as' => 'stand', 'ring' => [[-312.2, -146.6], [-205.6, -308.7], [-214, -314], [-202.1, -332.8], [-204.6, -334.4], [-220.5, -370.2], [-243.8, -333.5], [-235.4, -328.1]]],
                // True (8,538 m² for 4,583, 19.4 m from the edge for 21.4): 'ring' => [[-312.2, -146.6], [-286.6, -181.1], [-205.6, -308.7], [-192.9, -352.7], [-220.5, -370.2], [-243.8, -333.5], [-235.4, -328.1], [-339.5, -164]]
                ['stand' => [-102.7, -425.1], 'as' => 'stand', 'ring' => [[-87.5, -415.8], [-87.7, -413.8], [-66.4, -408.4], [-47.7, -415.8], [-74.4, -423.8], [-86.1, -424.9], [-139.4, -440.2], [-139.2, -442.2]]],
                // True (1,217 m² for 581, 14.8 m from the edge for 13): 'ring' => [[-151.9, -431.6], [-55.3, -407.6], [-47.7, -415.8], [-57.5, -424.6], [-74.6, -421.6], [-107.5, -433.4], [-150.8, -443.3]]
                ['house' => [218, -283], 'as' => 'drop'],
                ['stand' => [239, -340], 'as' => 'stand', 'to' => 4268],
            ],
            // Work on the meadows. The last three are for phones, where the flash guard keeps every tree 97 m from
            // the road.
            'scenery' => [
                ['road', 1, 500, 996, 45, 80, 45, 6, 101],
                ['houses', 1, 964, 996, 60, 84, 30, 6, 1401],
                ['road', -1, 1500, 1900, 45, 80, 48, 6, 103],
                ['houses', -1, 1520, 1890, 86, 106, 110, 6, 104],
                ['hedge', 1, 1650, 1800, 60, 64, 4, 2, 106],
                ['houses', -1, 2152, 2236, 60, 75, 36, 2, 107],
                ['houses', -1, 2344, 2440, 60, 75, 40, 2, 108],
            ],
            'fill' => [
                'for' => '6862972f2389',
                'freed' => [
                    2457173,
                ],
                'taken' => [
                    2452441,
                ],
            ],
        ],
        'zandvoort' => [
            'rest' => '27636f062055',
            'gzip' => 23324,
            'full' => [0],
            'outlines' => [
                ['house' => [-269, 203], 'as' => 'drop'],
                // One outline round four bungalows that stand in the list by themselves.
                ['house' => [484, -395.8], 'as' => 'drop'],
                ['stand' => [-373, 107], 'as' => 'drop'],
            ],
            // People outside turn 7 and the last bend; the rest are dunes without anybody.
            'scenery' => [
                ['dune', -1, 1240, 1440, 45, 70, 4, 6, 133],
                ['dune', -1, 1880, 2000, 45, 70, 4, 6, 134],
                ['dune', 1, 1490, 1600, 24, 44, 4, 6, 135],
                ['dune', 1, 1628, 1920, 24, 44, 4, 6, 139],
                ['dune', -1, 2352, 2520, 24, 44, 4, 6, 136],
                ['dune', 1, 2400, 2528, 26, 44, 4, 6, 137],
                ['dune', -1, 2900, 3100, 45, 66, 4, 6, 138],
            ],
        ],
        'interlagos' => [
            'rest' => '6310c2bac8d5',
            'gzip' => 27779,
            'full' => [2000],
            'outlines' => [
                ['house' => [-216, -260], 'as' => 'drop'],
                // Drawn over a house the first map has.
                ['house' => [309.2, -217.6], 'as' => 'drop'],
                ['house' => [-243, -182], 'as' => 'drop'],
                ['stand' => [-257, -405], 'as' => 'stand', 'from' => 140],
                ['stand' => [-284, -285], 'as' => 'drop'],
                ['stand' => [-310, -180], 'as' => 'stand', 'to' => 4260],
            ],
            'houses' => ['left_out' => [0, 2], 'more' => ['max' => 140, 'beside' => [[1, 500, 1330], [1, 1500, 2000], [1, 3300, 4000], [-1, 3300, 3550]]]],
            // Forty-four map trees stand where the lake lies. vegetation.js counts them and fells them, so that the pick of
            // today's trees stays; the row behind the back straight comes after them.
            'trees' => [
                'max' => 840,
                'keeps_drowned' => true,
                'planted' => [
                    [1, 480, 900, 131, 185, 14, 2, 8, 87],
                ],
            ],
            // The lake of the infield, inside its bed of circuits.js, and the service road.
            'scenery' => [
                ['water', 1, 1456, 3232, 0, 0, 0.5, 7, 501, [
                    [232, 312], [253, 316], [284, 384], [340, 543], [289, 571], [251, 558], [224, 486], [175, 342],
                    [184, 328],
                ]],
                ['road', -1, 3320, 3528, 40, 74, 48, 6, 312],
            ],
        ],
        'bahrain' => [
            'rest' => '3cc306c16cb1',
            'gzip' => 22211,
            'outlines' => [
                ['house' => [-278.3, 441.8], 'as' => 'drop'],
                ['house' => [-287.1, 421.4], 'as' => 'drop'],
                // The pit building, mapped as a stand: what is left of it on both sides of the game's garages.
                ['stand' => [-350, -53], 'as' => 'house', 'to' => 5288],
                ['stand' => [-350, -53], 'as' => 'house', 'from' => 128],
                ['stand' => [-419, 65], 'as' => 'stand', 'to' => 5384],
                ['stand' => [-419, 65], 'as' => 'stand', 'from' => 140],
            ],
            // The asphalt of the other layouts and what is parked on it, lit; the round tower inside turn 1.
            'scenery' => [
                ['road', 1, 690, 1330, 40, 50, 0, 6, 111],
                ['trucks', 1, 720, 1300, 56, 84, 62, 6, 112],
                ['road', -1, 980, 1330, 40, 78, 52, 6, 113],
                ['road', 1, 1420, 2060, 40, 80, 56, 6, 114],
                ['road', -1, 1420, 2060, 42, 82, 60, 6, 115],
                ['road', 1, 3560, 4460, 40, 78, 58, 6, 116],
                ['road', -1, 3560, 4480, 42, 84, 62, 6, 117],
                ['tower', 1, 393, 431, 63, 101, 36, 7, 0],
                ['palms', 1, 130, 350, 30, 46, 60, 6, 118],
                ['palms', 1, 5060, 5290, 30, 46, 60, 6, 119],
                ['palms', -1, 5010, 5270, 28, 44, 60, 6, 120],
            ],
        ],
        'jeddah' => [
            'rest' => 'a723341dc20c',
            'gzip' => 18795,
            'houses' => [
                'left_out' => [0, 1],
                // The map gives this block 432 m: a project, not a building.
                'storeys' => [
                    [-7.4, 1006.1, 0],
                ],
            ],
            'outlines' => [
                ['stand' => [128, -642], 'as' => 'stand', 'from' => 40, 'beyond' => [[130, 18]]],
            ],
            // The sea along the whole western leg, the lagoon inside the lap's south end, palms on both sides. The land side is
            // empty on the map. The palms' seeds and the hole at L 3,106 to 3,266 keep them out of the TV posts' view.
            'scenery' => [
                ['water', 1, 2400, 5336, 0, 0, 0.5, 7, 501, [
                    [185, -2309], [198, -2109], [122, -1818], [104, -1634], [150, -1557], [104, -1499], [20, -1499], [-12, -1386],
                    [6, -1368], [-9, -1227], [-90, -1089], [-129, -978], [-171, -798], [-162, -717], [-129, -639], [-144, -522],
                    [-181, -399], [-187, -345], [-156, -273], [-156, -174], [-225, -63], [-267, 84], [-274, 166], [-265, 271],
                    [-280, 370], [-276, 423], [-330, 570], [-337, 645], [-315, 795], [-231, 981], [-243, 1200], [-297, 1194],
                    [-340, 1213], [-303, 1308], [-313, 1342], [-259, 1479], [-175, 1450], [-126, 1473], [-147, 1578], [-147, 1788],
                    [-256, 1810], [-306, 1623], [-408, 1344], [-453, 1515], [-507, 1965], [-393, 2277], [-540, 2073], [-481, 2311],
                    [-1227, 2301], [-1227, -2298],
                ]],
                ['water', -1, 4652, 0, 0, 0, 0.5, 7, 502, [
                    [234, -1272], [228, -1218], [188, -1259], [122, -1226], [110, -1184], [62, -1139], [96, -1092], [98, -1037],
                    [132, -1005], [167, -1019], [110, -923], [51, -888], [42, -816], [-6, -768], [-30, -687], [-66, -693],
                    [-97, -764], [-69, -783], [-64, -915], [-79, -944], [-57, -1020], [-12, -1116], [98, -1247], [188, -1298],
                ]],
                ['palms', 1, 440, 900, 15, 23, 90, 6, 172],
                ['palms', 1, 948, 1420, 15, 23, 90, 6, 173],
                ['palms', 1, 1468, 1940, 15, 23, 90, 6, 11],
                ['palms', 1, 1988, 2500, 15, 23, 90, 6, 1176],
                ['palms', 1, 2560, 3010, 15, 23, 90, 6, 1194],
                ['palms', 1, 3058, 3510, 15, 23, 90, 6, 193],
                ['palms', 1, 3606, 4010, 15, 23, 90, 6, 3001],
                ['palms', 1, 4058, 4510, 15, 23, 90, 6, 3009],
                ['palms', 1, 4558, 5010, 15, 23, 90, 6, 196],
                ['palms', 1, 5058, 5560, 15, 23, 90, 6, 197],
                ['palms', -1, 948, 1420, 15, 23, 90, 6, 1185],
                ['palms', -1, 1468, 1940, 15, 23, 90, 6, 184],
                ['palms', -1, 1988, 2500, 15, 23, 90, 6, 3011],
                ['palms', -1, 2560, 3010, 15, 23, 90, 6, 202],
                ['palms', -1, 3058, 3106, 15, 23, 90, 6, 1],
                ['palms', -1, 3266, 3510, 15, 23, 90, 6, 5],
                ['palms', -1, 3558, 4010, 15, 23, 90, 6, 204],
                ['palms', -1, 4558, 5010, 15, 23, 90, 6, 5],
                ['palms', -1, 5440, 5540, 15, 23, 90, 6, 207],
                ['palms', -1, 5590, 6150, 15, 23, 90, 6, 2195],
            ],
        ],
        'albert_park' => [
            'rest' => 'b025568bc0f8',
            'gzip' => 24572,
            'full' => [0],
            'outlines' => [
                // A hut in the lake.
                ['house' => [213.6, -412.6], 'as' => 'drop'],
                // Its front would stand inside the guardrail's line.
                ['house' => [598.8, -482.3], 'as' => 'house', 'beyond' => [[3716, 17], [3780, 17]]],
                ['house' => [-110, -419], 'as' => 'drop'],
                ['house' => [-74, -449], 'as' => 'drop'],
                ['house' => [-46, -477], 'as' => 'drop'],
                ['house' => [11, -534], 'as' => 'drop'],
                ['house' => [-17, -505], 'as' => 'drop'],
                ['house' => [-793, 353], 'as' => 'house', 'beyond' => [[1040, 36]]],
            ],
            // A park without one tree on the map. The left is the golf course and the lawns; the right only where the
            // lake is not.
            'trees' => [
                'planted' => [
                    [-1, 540, 860, 96, 135, 64, 7, 40, 1],
                    [-1, 1900, 3420, 96, 140, 43, 7, 40, 3],
                    [-1, 1950, 3400, 170, 300, 16, 1, 12, 4],
                    [-1, 3430, 3700, 96, 130, 44, 5, 34, 10],
                    [-1, 4130, 4330, 96, 140, 48, 7, 40, 5],
                    [-1, 4420, 4780, 96, 150, 50, 7, 40, 6],
                    [-1, 4830, 5240, 96, 150, 56, 6, 40, 7],
                    [1, 1260, 1760, 96, 130, 56, 6, 36, 8],
                ],
            ],
            // The lake, inside the five water beds of circuits.js; white tents at two corners.
            'scenery' => [
                ['water', 1, 492, 4616, 0, 0, 0.5, 7, 520, [
                    [660, -754], [627, -637], [610, -580], [454, -358], [411, -340], [343, -385], [237, -279], [213, -267],
                    [177, -240], [76, -148], [58, -127], [19, -64], [-36, -9], [-12, 5], [-29, 77], [-33, 138],
                    [-29, 197], [-2, 341], [10, 383], [25, 413], [40, 434], [57, 584], [34, 692], [16, 722],
                    [-36, 759], [-204, 776], [-230, 755], [-272, 365], [-354, 426], [-429, 426], [-450, 401], [-498, 429],
                    [-545, 383], [-501, 333], [-537, 282], [-501, 269], [-486, 237], [-279, 81], [-243, 63], [-144, -21],
                    [271, -430], [334, -526], [475, -724], [501, -735], [549, -705], [621, -777],
                ]],
                ['boats', 1, 1960, 3260, 68, 110, 75, 6, 166],
                ['tents', -1, 3250, 3480, 66, 84, 45, 6, 4],
                ['tents', -1, 4320, 4830, 66, 86, 48, 6, 165],
            ],
        ],
        'shanghai' => [
            'rest' => 'b44aa92d8924',
            'gzip' => 19057,
            'full' => [0, 5000],
            'outlines' => [
                ['house' => [-69, -325], 'as' => 'house', 'beyond' => [[5220, 32]]],
                // The main stand without its two wings over the road (they are decks below).
                ['stand' => [-61, -363], 'as' => 'stand', 'from' => 5056, 'to' => 5384, 'beyond' => [[5220, 19, -1]]],
                ['stand' => [-403, -489], 'as' => 'stand', 'beyond' => [[90, 33]]],
                ['stand' => [565, -395], 'as' => 'stand', 'to' => 4368, 'beyond' => [[4250, 21]]],
            ],
            // Planted belts outside the lap; the map has none.
            'trees' => [
                'planted' => [
                    [-1, 824, 1968, 96, 108, 9, 2, 6, 1],
                    [-1, 2836, 3996, 96, 108, 9, 2, 6, 2],
                    [1, 1640, 2240, 96, 130, 60, 6, 40, 3],
                    [-1, 4460, 4760, 96, 130, 50, 6, 40, 4],
                    [-1, 4830, 5060, 96, 130, 40, 6, 34, 5],
                ],
            ],
            // The two wings of the main stand cross the start straight as decks, each on a wall under its two ends: 24.5 m over
            // the road on the map. Five ponds, hedges for the rest. The first pond's stretch runs on to 3,204 m, or it would be a
            // seventh mesh in one view on phones.
            'scenery' => [
                ['deck', -1, 5024, 5056, 66, 66, 24.5, 7, 231],
                ['deck', -1, 5384, 5416, 66, 66, 24.5, 7, 232],
                ['hedge', 1, 880, 1040, 35, 39, 2.2, 6, 233],
                ['water', -1, 2464, 3204, 0, 0, 0.5, 7, 505, [
                    [-12, 149], [-2, 161], [-42, 233], [-66, 281], [-77, 291], [-90, 275], [-45, 197], [-39, 167],
                ]],
                ['water', -1, 3572, 3636, 0, 0, 0.5, 7, 506, [
                    [261, 161], [274, 174], [264, 197], [247, 219], [228, 215], [228, 191], [247, 165],
                ]],
                ['water', -1, 3700, 3768, 0, 0, 0.5, 7, 509, [
                    [336, 56], [346, 66], [321, 110], [313, 117], [300, 113], [300, 80], [319, 63],
                ]],
                ['water', -1, 3824, 3896, 0, 0, 0.5, 7, 508, [
                    [408, -52], [418, -42], [390, 5], [382, 12], [369, 8], [369, -19], [382, -42],
                ]],
                ['water', -1, 3952, 4020, 0, 0, 0.5, 7, 507, [
                    [477, -157], [487, -147], [459, -97], [441, -97], [436, -112], [441, -130], [454, -147],
                ]],
                ['hedge', 1, 1300, 1620, 25, 29, 2.2, 6, 238],
                ['hedge', 1, 3328, 3520, 41, 45, 2.2, 6, 241],
                ['road', 1, 3400, 4040, 31, 39, 0, 6, 709],
                ['hedge', -1, 1016, 1488, 150, 157, 9, 6, 236],
                ['hedge', -1, 1960, 2084, 40, 44, 2.2, 6, 239],
                ['hedge', -1, 2316, 2436, 40, 44, 2.2, 6, 240],
                ['hedge', -1, 2900, 4200, 190, 197, 9, 6, 237],
            ],
        ],
        'miami' => [
            'rest' => '41707df6e83b',
            'gzip' => 21361,
            'full' => [0, 5000],
            'houses' => ['left_out' => [0, 1]],
            'outlines' => [
                // The stadium of the new map: the bowl stands on it.
                ['house' => [-138.6, -34.3], 'as' => 'drop'],
                ['house' => [-115, 157], 'as' => 'house', 'to' => 5292],
                // Its corner stood half a metre inside the run-off.
                ['house' => [-214.1, -196.3], 'as' => 'house', 'beyond' => [[2036, 13.2]]],
            ],
            // The stadium the lap runs round, its car parks (palms, parked cars, tents) and the canal along the back straight, with
            // palms on its far bank.
            'scenery' => [
                ['water', 1, 3452, 4776, 0, 0, 0.5, 7, 501, [
                    [1145, 270], [1165, 304], [865, 319], [730, 328], [325, 346], [-869, 388], [-887, 394], [-983, 394],
                    [-986, 364], [-104, 316], [-29, 310], [874, 283],
                ]],
                ['bowl', 1, 730, 1006, 27, 287, 40, 7, 0],
                ['palms', -1, 124, 300, 60, 74, 62, 6, 190],
                ['palms', 1, 540, 1600, 28, 50, 62, 6, 181],
                ['palms', -1, 1010, 1590, 26, 40, 62, 6, 195],
                ['tents', -1, 1212, 1452, 41, 53, 48, 6, 196],
                ['palms', 1, 1640, 2960, 28, 50, 62, 6, 182],
                ['palms', -1, 2380, 2920, 26, 42, 62, 6, 183],
                ['palms', 1, 3016, 3280, 26, 38, 62, 6, 197],
                ['palms', -1, 3064, 3288, 26, 40, 62, 6, 198],
                ['palms', 1, 3412, 3496, 26, 38, 60, 6, 199],
                ['hedge', -1, 2248, 2336, 14, 17, 1.6, 6, 343],
                ['hedge', -1, 3332, 3404, 14, 17, 1.6, 6, 346],
                ['hedge', 1, 3372, 3516, 14, 17, 1.6, 6, 347],
                ['hedge', -1, 4432, 4740, 16, 19, 1.6, 6, 344],
                ['palms', -1, 3520, 4740, 28, 50, 70, 6, 184],
                ['palms', 1, 3452, 4776, 76, 100, 70, 6, 185],
                ['tents', 1, 1640, 2700, 60, 90, 70, 6, 188],
                ['trucks', 1, 4980, 5180, 60, 90, 50, 6, 189],
            ],
        ],
        'imola' => [
            'rest' => 'd34e6e3fa197',
            'gzip' => 26724,
            'full' => [0, 2500, 3500],
            'houses' => ['left_out' => [0, 1]],
            'outlines' => [
                ['house' => [235, 382], 'as' => 'drop'],
                // 13 villas inside the stands at Tosa and Rivazza.
                ['house' => [815, 279], 'as' => 'drop'],
                ['house' => [804, 274], 'as' => 'drop'],
                ['house' => [772, 258], 'as' => 'drop'],
                ['house' => [782, 263], 'as' => 'drop'],
                ['house' => [826, 283], 'as' => 'drop'],
                ['house' => [793, 268], 'as' => 'drop'],
                ['house' => [-914, -501], 'as' => 'drop'],
                ['house' => [-927, -500], 'as' => 'drop'],
                ['house' => [-947, -499], 'as' => 'drop'],
                ['house' => [-960, -498], 'as' => 'drop'],
                ['house' => [-973, -491], 'as' => 'drop'],
                ['house' => [-980, -486], 'as' => 'drop'],
                ['house' => [-986, -482], 'as' => 'drop'],
                // Eight that the new map tags building=no.
                ['house' => [628.3, 319.1], 'as' => 'drop'],
                ['house' => [630.5, 335.0], 'as' => 'drop'],
                ['house' => [654.4, 342.2], 'as' => 'drop'],
                ['house' => [670.7, 348.4], 'as' => 'drop'],
                ['house' => [683.5, 348.7], 'as' => 'drop'],
                ['house' => [700.2, 348.7], 'as' => 'drop'],
                ['house' => [725.9, 342.9], 'as' => 'drop'],
                ['house' => [730.1, 321.1], 'as' => 'drop'],
                ['house' => [456, 393], 'as' => 'house', 'to' => 4700],
                ['house' => [320, 398], 'as' => 'house', 'from' => 4848],
                ['stand' => [63, 364], 'as' => 'stand', 'from' => 140],
                ['stand' => [216, 332], 'as' => 'drop'],
            ],
            // The hillside outside Tosa.
            'scenery' => [
            ],
            // The trees of the park between Tamburello and Tosa.
            'later' => [
                'on' => true,
                'trees' => ['max' => 840, 'planted' => [[-1, 480, 1296, 96, 125, 46, 6, 26, 1], [1, 480, 1320, 96, 125, 60, 4, 26, 2]]],
            ],
            'fill' => [
                'for' => '60a51753b928',
                'freed' => [
                    1451158, 1453010, 1453012, 1453048, 1453049, 1453050, 1453051, 1453201, 1453202, 1453203, 1453204,
                    1453205, 1453324, 1453326, 1453355, 1453356, 1453357, 1453509, 1453510, 1458559,
                ],
                'taken' => [
                    1452304, 1458407, 2452179, 2452184, 2452186, 2452221, 2452312, 2452336, 2452341, 2452342, 2452442,
                    2452443, 2452444, 2452468, 2452469, 2452474, 2452576, 2452577, 2452611, 2452612, 2452614, 2452717,
                    2453006, 2453301, 2453702, 2453711, 2453843, 2455247, 2455954, 2457124, 2457533, 2457663, 2457664,
                    2457797, 2458464, 2458465, 2458598, 2458733, 2459889,
                ],
            ],
        ],
        'catalunya' => [
            'rest' => 'cb03411463a4',
            'gzip' => 26079,
            'full' => [500],
            'houses' => ['left_out' => [0]],
            'outlines' => [
                // Its true outline comes 5 m nearer beside a full window (500 m, phones): it keeps today's.
                ['stand' => [-364.9, -514.1], 'as' => 'stand', 'ring' => [[-357.9, -533.6], [-357.9, -531.6], [-366.9, -531.5], [-366.9, -530], [-377.1, -529.9], [-377.1, -528.1], [-366.7, -500.4], [-357.7, -498.2]]],
                // True (1,409 m² for 451, 40.9 m from the edge for 47.5): 'ring' => [[-339.5, -495.9], [-339.6, -533.7], [-357.9, -533.6], [-357.9, -531.6], [-382.1, -528], [-382, -502.1], [-357.7, -498.2], [-357.7, -495.8]]
                ['house' => [201, 41], 'as' => 'house', 'to' => 24],
                ['stand' => [308, 54], 'as' => 'stand', 'to' => 4628],
                // A stand in reality: outside turn 1.
                ['house' => [-47.6, -509.7], 'as' => 'stand'],
            ],
            // The woods behind the main stand and outside turns 3 and 4, behind the list. The pines on the back straight, which W3's
            // flash guard never draws, keep their places: the lower tiers count them when they thin the forest.
            'trees' => [
                'max' => 860,
                'planted' => [
                    [-1, 4080, 4668, 105, 192, 14, 2, 8, 5],
                    [-1, 1360, 1620, 123, 186, 9, 2, 8, 2],
                    [-1, 1060, 1200, 127, 195, 9, 2, 8, 1],
                ],
            ],
            'scenery' => [
            ],
        ],
        'villeneuve' => [
            'rest' => 'c46157ac0425',
            'gzip' => 21434,
            'full' => [0, 500, 2000, 2500, 3000, 3500],
            'houses' => ['left_out' => [0, 1, 2, 3, 5]],
            'outlines' => [
                ['house' => [-430.3, 936.6], 'as' => 'drop'],
                ['house' => [272, -533], 'as' => 'drop'],
                // The two blocks at the hairpin, beside full flash windows: no face may move, so they keep the outlines they have today.
                ['house' => [-74.6, 928.1], 'as' => 'house', 'ring' => [[-64.6, 885.3], [-71, 914.3], [-74.3, 931.4], [-83.4, 955.4], [-80.4, 959.8], [-83.8, 976.5], [-43.8, 861], [-63.2, 864.6]]],
                // True (2,557 m² for 979, 13.4 m from the edge for 14.4): 'ring' => [[-76.5, 906.2], [-71, 914.3], [-75.6, 917.2], [-88.9, 979.1], [-83.3, 994.1], [-72.6, 994.7], [-43.8, 861], [-63.2, 864.6]]
                ['house' => [-82.8, 1021.1], 'as' => 'house', 'ring' => [[-43.8, 861], [-18.9, 866.3], [-62, 1067], [-70.8, 1065.2], [-71.3, 1067.5], [-100.8, 1060.4], [-95.4, 1035.5], [-86.8, 993.4]]],
                // True (5,773 m² for 7,206, 32.6 m from the edge for 22.9): 'ring' => [[-43.8, 861], [-18.9, 866.3], [-62, 1067], [-100.8, 1060.4], [-88.5, 1052.1], [-95.4, 1035.5], [-72.6, 994.7]]
            ],
            // The sphere of the other island, on its own outline.
            'scenery' => [
                ['ball', -1, 2842, 2918, 247, 322, 62, 7, 0],
            ],
            // The rowing basin along the long straight, and the belt on its other side. The game's own forest stands in the basin until
            // vegetation.js keeps off a sheet of water. Behind the basin lies a dam without a tree.
            'later' => [
                'on' => true,
                'trees' => [
                    'max' => 840,
                    'keeps_drowned' => true,
                    'planted' => [[1, 3452, 4044, 96, 120, 11, 2, 7, 1]],
                ],
                'scenery' => [
                    ['water', -1, 2916, 524, 0, 0, 0.5, 7, 502, [
                        [371, -870], [461, -850], [467, -841], [406, -558], [379, -420], [316, -132], [223, 315], [151, 645],
                        [19, 1275], [-79, 1265], [-73, 1148], [-47, 1050], [-49, 1040], [-29, 966], [-20, 909], [61, 534],
                        [70, 513], [91, 429], [214, -168], [217, -198], [244, -336], [268, -441], [346, -813], [358, -861],
                    ]],
                    ['boats', -1, 2960, 3280, 70, 140, 45, 6, 161],
                    ['boats', -1, 3520, 4040, 64, 100, 60, 6, 162],
                ],
            ],
            'fill' => [
                'for' => '557137cdf703',
                'freed' => [
                    1454184, 1456378, 1456580, 2452184, 2452432, 2453011, 2453178,
                ],
                'taken' => [
                    2451850,
                ],
            ],
        ],
        'hungaroring' => [
            'rest' => 'f028be515c9f',
            'gzip' => 22467,
            'full' => [0, 2000],
            'outlines' => [
                ['house' => [-111, -390], 'as' => 'drop'],
                // Its front stood a metre inside the run-off.
                ['stand' => [-180, -416], 'as' => 'stand', 'to' => 4340, 'beyond' => [[4220, 14]]],
            ],
            // Groups with gaps: the open view over the valley is the character of the place.
            'trees' => [
                'max' => 780,
                'planted' => [
                    [1, 2912, 3160, 96, 130, 50, 6, 36, 1],
                    [-1, 2170, 2500, 96, 135, 66, 5, 40, 2],
                    [-1, 2600, 2860, 96, 130, 62, 5, 36, 3],
                ],
            ],
            // A few campers.
            'scenery' => [
                ['tents', -1, 604, 716, 42, 58, 44, 6, 155],
            ],
        ],
        'baku' => [
            'rest' => 'b1ff73c292c0',
            'gzip' => 31536,
            'full' => [0, 500, 1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500, 5000, 5500],
            'outlines' => [
                // L 5,132 to 5,240, 7 m from the edge. The outline of before: with the simpler one its roof lay half a metre lower and
                // the chase camera (phone) saw the sky over it come and go, 5 beats a second at 5,240 to 5,300 m.
                // True: 'ring' => [[106.7, 55.4], [205.9, 98.2], [171.9, 177.1], [138, 162.5], [180.4, 123.2], [188.3, 106.9], [119.9, 77.4]]
                ['house' => [148.8, 116.8], 'as' => 'house', 'ring' => [[97.2, 77.3], [106.7, 55.4], [205.9, 98.2], [171.9, 177.1], [138, 162.5], [169.8, 134.5], [139.7, 122], [188.3, 106.9]]],
                ['house' => [164.2, 485.3], 'as' => 'house', 'beyond' => [[1300, 9]]],
                // The holes in the street front: blocks round a courtyard, which only the second map has. Every window of the lap is
                // full, so each waits for a reading of its own.
                ['house' => [-1059.8, -512.0], 'as' => 'house', 'off' => true, 'read' => 3000], // R 3,480, 4 m out, 2,250 m²
                ['house' => [-426.8, -160.5], 'as' => 'house', 'off' => true, 'read' => 2000, 'beyond' => [[2492, 10]]], // R 2,472, 5 m out once cut, 1,180 m²
                ['house' => [235.5, 288.5], 'as' => 'house', 'off' => true, 'read' => 1000, 'beyond' => [[1528, 10]]], // L 1,488, 5 m out once cut, 6,165 m²
                ['house' => [-930.8, -113.7], 'as' => 'house', 'off' => true, 'read' => 2500], // R 3,080, 8 m out, 656 m²
                ['house' => [-897.2, -97.5], 'as' => 'house', 'off' => true, 'read' => 2500], // R 3,044, 7 m out, 698 m²
                ['house' => [-814.5, -37.3], 'as' => 'house', 'off' => true, 'read' => 2500], // R 2,940, 6 m out, 3,182 m²
                ['house' => [69.0, 348.6], 'as' => 'house', 'off' => true, 'read' => 1000], // R 1,396, 11 m out, 3,064 m²
                ['house' => [75.3, 250.4], 'as' => 'house', 'off' => true, 'read' => 1500], // R 1,488, 11 m out, 5,377 m²
                ['house' => [-1027.4, -132.0], 'as' => 'house', 'off' => true, 'read' => 3000], // R 3,120, 14 m out, 7,562 m²
                ['house' => [393.6, 233.7], 'as' => 'house', 'off' => true, 'read' => 5000], // L 5,424, 11 m out, 7,563 m²
                ['house' => [-957.0, -695.7], 'as' => 'house', 'off' => true, 'read' => 3500], // R 3,676, 18 m out, 1,501 m²
                ['house' => [-119.7, 102.4], 'as' => 'house', 'off' => true, 'read' => 1500], // R 1,884, 21 m out, 1,218 m²
                ['house' => [-890.5, -60.7], 'as' => 'house', 'off' => true, 'read' => 2500], // R 3,008, 30 m out, 2,305 m²
                ['house' => [832.1, 793.5], 'as' => 'house', 'off' => true, 'read' => 0], // R 540, 36 m out, 1,372 m²
                ['house' => [-558.2, 55.7], 'as' => 'house', 'off' => true, 'read' => 2500], // R 2,744, 37 m out, 2,057 m²
                ['house' => [36.8, 192.4], 'as' => 'house', 'off' => true, 'read' => 1500], // R 1,720, 40 m out, 650 m²
                ['house' => [-973.4, -453.4], 'as' => 'house', 'off' => true, 'read' => 3000], // L 3,440, 41 m out, 137 m²
                ['house' => [446.1, 491.3], 'as' => 'house', 'off' => true, 'read' => 500], // L 1,028, 43 m out, 1,105 m²
                ['house' => [-965.8, -452.6], 'as' => 'house', 'off' => true, 'read' => 3000], // L 3,448, 48 m out, 71 m²
                ['house' => [257.1, 260.8], 'as' => 'house', 'off' => true, 'read' => 1000], // L 1,560, 62 m out, 1,698 m²
                ['house' => [18.9, 343.5], 'as' => 'house', 'off' => true, 'read' => 1000], // R 1,404, 64 m out, 1,544 m²
                ['house' => [-295.3, -46.8], 'as' => 'house', 'off' => true, 'read' => 2000], // R 2,156, 70 m out, 1,634 m²
                ['house' => [-510.1, -292.7], 'as' => 'house', 'off' => true, 'read' => 2000], // L 2,408, 81 m out, 648 m²
                ['house' => [2.8, 313.0], 'as' => 'house', 'off' => true, 'read' => 1000], // R 1,424, 89 m out, 3,071 m²
                ['house' => [148.0, 576.9], 'as' => 'house', 'off' => true, 'read' => 1000], // R 1,248, 94 m out, 2,341 m²
                ['house' => [455.5, 404.4], 'as' => 'house', 'off' => true, 'read' => 0], // L 5,532, 108 m out, 6,175 m²
                ['house' => [-93.6, 200.2], 'as' => 'house', 'off' => true, 'read' => 1500], // R 1,820, 109 m out, 723 m²
                // The true faces of these five stand 5 to 47 m nearer to the road than today's, and every window of the lap is full:
                // they keep today's outlines until Baku has been read.
                ['house' => [-917.8, -201.1], 'as' => 'house', 'ring' => [[-884, -185], [-875.5, -180.1], [-916.6, -169.4], [-938, -191.2], [-948.7, -216.4], [-936, -224.5], [-918.3, -243.6], [-968.5, -227]]],
                // True (4,404 m² for 868, 6.1 m from the edge for 11.2): 'ring' => [[-850.5, -193.2], [-879.1, -211.2], [-891.5, -155.2], [-903.4, -196.9], [-940, -216], [-968.5, -227], [-948.9, -177.6], [-887.5, -134.6]]
                ['house' => [-724.8, -808.6], 'as' => 'house', 'ring' => [[-674.2, -798.7], [-699.9, -841], [-711.6, -834], [-743.1, -815.3], [-711.5, -813.4], [-715.3, -819.4], [-694.5, -805.1], [-733.1, -782]]],
                // True (1,932 m² for 1,399, 12.1 m from the edge for 27.6): 'ring' => [[-732.7, -766.1], [-674.2, -798.7], [-699.9, -841], [-743.1, -815.3], [-733.7, -800], [-706.1, -824.7], [-694.5, -805.1], [-733.1, -782]]
                ['house' => [970.6, 819.7], 'as' => 'house', 'ring' => [[874.2, 825.4], [1063.6, 823.9], [1032.1, 825.6], [1029.1, 834.1], [1002.7, 824.8], [1005.4, 817.2], [892.5, 816.8], [944.6, 835.1]]],
                // True (3,488 m² for 382, 13.4 m from the edge for 60.4): 'ring' => [[874.2, 825.4], [898.6, 767.7], [1063.6, 823.9], [1059.6, 835.3], [904.7, 781.9], [892.5, 816.8], [944.6, 835.1], [940, 848.4]]
                ['house' => [-954.9, -285.2], 'as' => 'house', 'ring' => [[-936.3, -268.3], [-957.9, -274.6], [-953.5, -275.8], [-955.1, -281.7], [-951.2, -282.7], [-959.4, -301.6], [-960.8, -306.7], [-955, -308.3]]],
                // True (3,126 m² for 355, 16.2 m from the edge for 35.7): 'ring' => [[-936.4, -329.3], [-988.2, -315], [-967.3, -239.3], [-910, -255.1], [-915.3, -274.1], [-952.7, -256], [-953.4, -302.3], [-930.7, -308.5]]
                ['house' => [-1065.7, -384.4], 'as' => 'house', 'ring' => [[-1090, -353.6], [-1079.2, -409.8], [-1078.8, -417.1], [-1104.8, -415.6], [-1093.7, -379.7], [-1079.9, -397.9], [-1059.4, -397.7], [-1091.2, -378.5]]],
                // True (2,349 m² for 505, 5.3 m from the edge for 26.2): 'ring' => [[-1090, -353.6], [-1039.7, -370.4], [-1038.3, -406.1], [-1104.8, -415.6], [-1093.7, -379.7], [-1059.4, -397.7], [-1062.5, -379.4], [-1089.2, -372]]
            ],
            // Should a flash reading fail for the new rows of windows behind the fence: [100, 100] holds back the 187 within 100 m of the road.
            'houses' => ['max' => 396, 'new_beyond' => [0, 0], 'left_out' => [0, 1, 2, 3, 4, 5, 6, 7, 21, 47]],
            // The seaside boulevard: one line of crowns in front of the water, in the place of far park trees nobody
            // sees.
            'trees' => [
                'idle' => ['beyond' => 200],
                'planted' => [
                    [1, 4150, 5944, 96, 108, 10, 1, 6, 1],
                ],
            ],
            // The sea behind the boulevard.
            'scenery' => [
                ['water', 1, 4012, 132, 0, 0, 0.5, 7, 501, [
                    [296, -1268], [408, -1483], [1515, -1006], [1368, -628], [1709, -425], [1401, 140], [1236, 185], [1211, 298],
                    [1131, 239], [1026, 218], [960, 149], [873, 143], [-72, -265], [-112, -299], [-102, -347], [-391, -602],
                    [-436, -668], [-475, -776], [-507, -1118], [-372, -1177], [-385, -1301], [-111, -1612],
                ]],
            ],
        ],
        'marina_bay' => [
            'rest' => 'c171bccf5b1b',
            'gzip' => 25013,
            'houses' => [
                // Should a flash reading fail for the new houses behind the fence: [0, 100] holds back those of the second map within 100 m.
                'new_beyond' => [0, 0],
                'left_out' => [6],
                // The map names the height of the tower that stands on each of these blocks. The one at [80, 172] has 120 m on it, 6 m
                // from the road: the television helicopter, 55 m up, flew through it.
                'storeys' => [
                    [-501.6, 343.1, 8], [-580.6, 581.2, 2], [-931.1, 15.1, 1], [-787.6, 184.7, 5], [94.8, 299.6, 6],
                    [-569.1, -626.9, 14], [-692.7, -26.4, 3], [-1054.3, -178, 8], [-794.9, -596.2, 8], [-637.4, 181.9, 2],
                    [80, 172, 12], [-737, -111.9, 6], [-622.9, -645.6, 24], [-780.7, -689.7, 7], [-630.5, -726.9, 4],
                    [243.2, -583.2, 7], [-464.4, -50.2, 1], [-216.3, 460.4, 2], [-858.1, 224.6, 6], [-864.7, 205.2, 6],
                    [-71.6, 634.3, 6], [-125.5, 77, 15], [162.6, 215.1, 4], [196.2, -0.8, 4],
                ],
            ],
            'outlines' => [
                // Four that stand in the bay.
                ['house' => [-387.7, -469.6], 'as' => 'drop'],
                ['house' => [151.8, -485.9], 'as' => 'drop'],
                ['house' => [-444.4, -673.6], 'as' => 'drop'],
                ['house' => [138.5, -513.9], 'as' => 'drop'],
                // The big wheel and the hall at its foot: the wheel is a scenery row.
                ['house' => [570.4, -147.0], 'as' => 'drop'],
                ['house' => [579.9, -148.4], 'as' => 'drop'],
                ['house' => [112.3, 176.2], 'as' => 'house', 'beyond' => [[3600, 10], [3690, 10]]],
                ['house' => [669, 9], 'as' => 'house', 'from' => 112, 'beyond' => [[160, 18]]],
            ],
            // Street trees, set back behind the first houses. The old points beside the road were shrubs; as trees
            // they would stand 15 m from the centreline.
            'trees' => [
                'wood' => 120,
                'clear' => 95,
                'planted' => [
                    [1, 1056, 1436, 96, 112, 10, 2, 6, 1],
                    [1, 3376, 4086, 96, 112, 10, 2, 6, 2],
                    [-1, 3704, 4846, 96, 116, 11, 2, 7, 4],
                    [1, 2440, 2640, 96, 112, 10, 2, 6, 5],
                ],
            ],
            // The bay with the channel beside the start straight, the river on both sides of its bridges, and the big wheel.
            'scenery' => [
                ['water', -1, 4640, 1992, 0, 0, 0.5, 7, 501, [
                    [1649, -1392], [1649, -852], [1289, -423], [1157, -201], [1034, 63], [968, 246], [893, 555], [886, 662],
                    [929, 843], [1297, 818], [1649, 867], [1649, 1116], [1549, 1397], [1073, 1371], [1051, 1178], [829, 1016],
                    [710, 861], [668, 651], [703, 632], [688, 540], [701, 483], [776, -87], [773, -165], [749, -213],
                    [694, -250], [595, -250], [439, -241], [245, -237], [256, -336], [34, -343], [-7, -318], [-74, -217],
                    [-188, -214], [-233, -235], [-254, -208], [-374, -208], [-382, -216], [-415, -390], [-415, -414], [-374, -411],
                    [-377, -462], [-400, -495], [-451, -639], [-479, -646], [-497, -717], [-445, -744], [-448, -873], [-550, -975],
                    [-389, -954], [-367, -1092], [-236, -1165], [-34, -858], [106, -595], [80, -498], [181, -442], [796, -634],
                    [1126, -820], [1496, -1134],
                ]],
                ['water', 1, 1716, 2272, 0, 0, 0.5, 7, 502, [
                    [-460, -387], [-425, -207], [-436, -195], [-476, -205], [-523, -261], [-559, -330], [-536, -367], [-506, -367],
                    [-485, -345], [-493, -384],
                ]],
                ['water', -1, 2044, 2180, 0, 0, 0.5, 7, 503, [
                    [-742, -561], [-632, -517], [-556, -411], [-593, -385], [-641, -442], [-683, -463], [-725, -460], [-814, -351],
                    [-928, -186], [-1061, -100], [-1124, -81], [-1133, -127], [-970, -210], [-947, -301], [-946, -408], [-860, -538],
                ]],
                ['wheel', 1, 374, 522, 65, 77, 165, 7, 139],
            ],
        ],
        'americas' => [
            'rest' => '82dc22f5cf26',
            'gzip' => 25749,
            'full' => [0, 5000],
            'outlines' => [
                // The foot of the tower: the tower is a scenery row.
                ['house' => [-375.3, -55.9], 'as' => 'drop'],
                // The real pits lie on the left and the real main stand on the right; the game has them the other way round
                // (pitSide is frozen), so the long building opposite the game's garages becomes the stand.
                ['house' => [-669.7, -174.8], 'as' => 'stand', 'to' => 5484],
                ['stand' => [-723, -228], 'as' => 'drop'],
            ],
            // The map has one grove, 330 m off. Lone oaks in groups on both sides, and a thin line of them far out.
            'trees' => [
                'wood' => 60,
                'planted' => [
                    [-1, 520, 2180, 96, 150, 92, 7, 44, 1],
                    [1, 520, 2200, 96, 160, 88, 7, 44, 2],
                    [-1, 2360, 3380, 96, 150, 90, 7, 44, 3],
                    [1, 2380, 3280, 96, 170, 84, 7, 44, 4],
                    [-1, 4180, 4560, 96, 130, 70, 6, 40, 5],
                    [-1, 300, 2160, 200, 320, 26, 1, 20, 6],
                    [1, 800, 3160, 200, 340, 28, 1, 20, 7],
                ],
            ],
            // Tents at the far hairpin, the lookout tower.
            'scenery' => [
                ['tents', 1, 2360, 2560, 60, 90, 50, 6, 202],
                ['tower', 1, 4348, 4362, 43, 57, 77, 7, 0],
            ],
        ],
        'rodriguez' => [
            'rest' => '33f99882b107',
            'gzip' => 25628,
            'full' => [0, 1500, 2000],
            'houses' => [
                'left_out' => [0],
                // L 3,308 and L 3,364, 11 and 17 m from the edge; the map names no height. Lower than a guess by their ground (2 and 3
                // storeys), because their walls filled the left of the chase picture (phone) one after the other, 5 beats a second.
                'storeys' => [
                    [-246.6, 159.6, 1],
                    [-308.3, 148.9, 2],
                ],
            ],
            'outlines' => [
                ['house' => [-413, 510], 'as' => 'drop'],
                // The stadium's outline; its stands are outlines of their own.
                ['house' => [441, 282], 'as' => 'drop'],
                ['house' => [-405, 437], 'as' => 'house', 'to' => 156, 'beyond' => [[60, 39]]],
                ['stand' => [-394, 527], 'as' => 'drop'],
                ['house' => [448.4, -498.7], 'as' => 'drop'],
                // A corner of it stood in the run-off.
                ['stand' => [-661.7, 323.7], 'as' => 'stand', 'beyond' => [[3920, 16]]],
            ],
            // Low houses and a hedge where a false block stood beside the road.
            'scenery' => [
                ['houses', -1, 1296, 1440, 60, 80, 40, 6, 331],
                ['hedge', -1, 2072, 2200, 60, 64, 5, 6, 332],
            ],
        ],
        'vegas' => [
            'rest' => 'c6104a3fb43a',
            'gzip' => 26829,
            'outlines' => [
                ['house' => [409.8, 499.4], 'as' => 'drop'],
                ['house' => [-241.2, -1042.2], 'as' => 'house', 'beyond' => [[5420, 10]]],
            ],
            'houses' => [
                // Should a flash reading fail for the new houses behind the fence: [0, 100] holds back those of the second map within 100 m.
                'new_beyond' => [0, 0],
                'max' => 260,
                // The map names the height of the tower that stands on each of these blocks, or of its highest wing. Where that is all it
                // knows, and it is less than two fifths of the ground, the block's height is unknown: 0.
                'storeys' => [
                    [-817.3, 529.7, 1], [-241.2, -1042.2, 30], [429.1, -752.5, 2], [-847.7, -419.4, 2], [-413.9, 869.8, 0],
                    [96.3, -174.6, 0], [-493.4, -25.9, 0],
                ],
            ],
            // The ball, on its own outline.
            'scenery' => [
                ['ball', -1, 1912, 2056, 42, 186, 103, 7, 0],
            ],
        ],
        'losail' => [
            'rest' => 'fce12c530399',
            'gzip' => 20455,
            'outlines' => [
                ['house' => [-311, -204], 'as' => 'house', 'beyond' => [[5300, 32]]],
                // Drawn anew, 5 m beside the outline the first map has.
                ['house' => [-566.8, 49.1], 'as' => 'drop'],
                ['stand' => [-393, -255], 'as' => 'stand', 'to' => 5388],
            ],
            // Camera towers at turns 4, 6, 9 and 12: the desert stays bare.
            'scenery' => [
                ['masts', -1, 1472, 1496, 40, 46, 40, 6, 191],
                ['masts', -1, 2076, 2100, 40, 46, 40, 6, 192],
                ['masts', 1, 2888, 2912, 40, 46, 40, 6, 193],
                ['masts', -1, 3792, 3816, 40, 46, 40, 6, 194],
            ],
        ],
        'yas_marina' => [
            'rest' => '07b56abbfcc5',
            'gzip' => 25252,
            'houses' => ['left_out' => [10]],
            'outlines' => [
                ['house' => [35, -147], 'as' => 'house', 'from' => 116],
                // Drawn over a house the first map has.
                ['house' => [-139.4, -200.6], 'as' => 'drop'],
                ['house' => [-407, -266], 'as' => 'house', 'beyond' => [[2520, 38]]],
                ['stand' => [-9, -72], 'as' => 'stand', 'to' => 5256],
                ['stand' => [-9, -72], 'as' => 'stand', 'from' => 140],
            ],
            // The map has one grove of 0.4 ha, which took all 700 points, and the second map a house of 6,800 m² on it.
            'trees' => [
                'wood' => 0,
            ],
            // The harbour with the channel behind the pits, round the game's own stand at R 4,440 to 4,488 m, and its boats; palms along the
            // island roads. Lamps halfway between the ones that are there: their seeds are ones that do not shift the first.
            'scenery' => [
                ['water', 1, 3580, 504, 0, 0, 0.5, 7, 501, [
                    [645, -1794], [661, -1451], [591, -1326], [673, -1217], [661, -731], [670, -617], [754, -323], [697, -89],
                    [520, 100], [477, 463], [546, 555], [1339, 901], [1339, 1033], [501, 684], [400, 586], [333, 394],
                    [379, -35], [412, -56], [441, -302], [316, -338], [217, -287], [202, -176], [15, -212], [-66, -207],
                    [-59, -311], [97, -299], [122, -309], [138, -336], [139, -388], [123, -482], [12, -498], [22, -593],
                    [120, -660], [273, -651], [288, -593], [363, -579], [334, -473], [360, -363], [439, -404], [486, -806],
                    [475, -995], [316, -1448], [147, -1215], [-90, -1260], [-120, -1365], [-437, -1481], [-1071, -1539],
                    [-1233, -1794],
                ]],
                ['boats', 1, 3884, 4088, 54, 72, 12, 6, 212],
                ['boats', 1, 3836, 4064, 74, 96, 12, 6, 222],
                ['boats', 1, 3816, 4008, 98, 130, 13, 6, 223],
                ['boats', 1, 4344, 4412, 58, 90, 12, 6, 224],
                ['palms', -1, 658, 1000, 14, 22, 60, 6, 223],
                ['palms', 1, 360, 580, 14, 22, 60, 6, 3001],
                ['palms', 1, 744, 876, 14, 22, 60, 6, 3003],
                ['palms', -1, 1500, 1960, 14, 22, 60, 6, 215],
                ['palms', -1, 2008, 2480, 14, 22, 60, 6, 216],
                ['palms', 1, 1500, 1912, 14, 22, 60, 6, 1217],
                ['palms', 1, 2064, 2480, 14, 22, 60, 6, 3001],
                ['palms', -1, 2660, 3060, 14, 22, 60, 6, 227],
                ['palms', -1, 3108, 3500, 14, 22, 60, 6, 228],
                ['palms', 1, 2720, 2868, 14, 22, 60, 6, 5],
                ['palms', 1, 3220, 3352, 14, 22, 50, 6, 226],
                ['lamps', -1, 300, 420, 14, 15, 120, 6, 209],
                ['lamps', -1, 660, 960, 14, 15, 120, 6, 246],
                ['lamps', 1, 1500, 1860, 14, 15, 120, 6, 274],
                ['lamps', 1, 2100, 2460, 14, 15, 120, 6, 274],
                ['lamps', -1, 2700, 2940, 14, 15, 120, 6, 289],
                ['lamps', -1, 3180, 3300, 14, 15, 120, 6, 366],
            ],
        ],
    ],

    /*
    | The first hundred metres beside the road, for nearGround.js: what the rule builds, both sides, the whole lap (`look`),
    | and the places of the race weekend (`rows`, behind the circuit's own scenery rows, the same nine numbers).
    | Without its entry a circuit has none of it; a stretch loses the rule's things with a row ['bare', side, from, to, 1, 96, 0, 6, 0].
    |
    |   rows  crowd   blocks of 46 m of people behind a fence: near the fence, far the last row, gap the pitch of the blocks in metres
    |         lot     parked cars: near the first row of noses, far the back of the floor, gap free places in ten
    |         camp    tents: near and far the first and the last row, gap free places in ten
    |         lane    where the map has the service road: near its middle
    |         bare    nothing of the rule there
    |         Never crowd, lot or camp beside a full window. Most places are the second map's; the fields of tents are fields with
    |         room, not surveyed camp sites.
    |   look  g  long grass, tip and foot, linear × 1,000            l  lane, edge and crown, linear × 1,000
    |         s  the low body's skins, drawn by lot for every 150 to 400 m: s scrub, h hedge, f fence, n fern, b bed, r reeds,
    |            m marram, w wall; k has each: lowest and highest in m, how ragged, share of the depth, then the foliage's share
    |            in top and foot, or two paints                      t  tones of the parcels, three channels each, × 100
    |         p  their lines: metres out, spread, thinnest, deepest  c  thickets: metres out, spread, lowest and highest in dm,
    |            shortest, longest, least and widest gap, paint (0 foliage, 1 the soil, 2 dry), tiers
    |         b  per cent of the lap without long grass              q  per cent of the fence's places with people
    |         a, w  the lane's middle behind the wall line and its sway, dm
    |         n  night only: level against the floodlights' falloff, × 100; people, cars and tents show 2 to 4 times it
    |         o  home races: the shirt one in three wears, linear × 1,000
    |         e  1: artificial grass behind the kerbs at the corners' exits
    |         x  flash windows without room besides the circuit's `full`: nothing over 1.2 m within 60 m there, no people, cars, tents
    |         f  street circuits, instead of all but n: pavement, kerb line, lane and bed, linear × 1,000. They show 103, 120, 92 and
    |            70 per cent of the floor (luminance 0.112, 0x62605a): today's brightness behind the wire. Two wider sets wait for the
    |            fence's new paint: by day (Monaco, Baku) [182, 147, 101, 208, 195, 167, 56, 62, 72, 34, 58, 18];
    |            at night (Jeddah, Marina Bay, Las Vegas) [182, 147, 101, 208, 195, 167, 91, 102, 118, 61, 104, 32]
    */
    'near' => [
        'red_bull_ring' => [
            'look' => [
                'g' => [84, 102, 48, 42, 60, 24], 'l' => [86, 79, 66, 72, 80, 48], 's' => 'fsfh',
                't' => [70, 78, 76, 102, 95, 82, 94, 92, 82, 78, 86, 81], 'p' => [[25, 4, 7, 12], [40, 6, 9, 16], [59, 8, 12, 24]],
                'c' => [[27, 5, 13, 20, 10, 24, 50, 100, 0, 4], [46, 8, 18, 25, 30, 80, 60, 120, 0, 6], [66, 8, 27, 33, 70, 160, 40, 90, 0, 6]],
                'b' => 20, 'q' => 80, 'a' => 95, 'w' => 50, 'o' => [85, 43, 43],
                'k' => ['s' => [0.55, 1.15, 0.45, 1.2, 1, 0.55], 'h' => [0.95, 1.1, 0, 0.6, 0.95, 0.5]],
            ],
            'rows' => [
                ['crowd', -1, 840, 904, 16, 24, 53, 6, 1],
                ['crowd', 1, 1540, 1860, 16, 24, 53, 6, 2],
                ['crowd', -1, 3420, 3680, 16, 24, 53, 6, 3],
                ['camp', 1, 2180, 2460, 28, 62, 3, 6, 4],
                ['camp', -1, 2130, 2340, 28, 58, 3, 6, 5],
                ['camp', -1, 1640, 1860, 26, 42, 3, 6, 6],
                ['camp', 1, 3060, 3280, 28, 58, 3, 6, 7],
                ['lane', 1, 2080, 2500, 12, 13, 0, 6, 0],
                ['lane', 1, 3040, 3640, 14, 15, 0, 6, 0],
                ['lane', -1, 1640, 2000, 17, 18, 0, 6, 0],
                ['bare', 1, 2040, 2060, 1, 96, 0, 6, 0],
            ],
        ],
        'bahrain' => [
            'look' => [
                'g' => [74, 78, 40, 36, 40, 22], 'l' => [150, 146, 140, 142, 138, 132], 's' => 'bwbf',
                't' => [66, 66, 64, 106, 104, 100, 82, 80, 78], 'p' => [[25, 4, 7, 12], [40, 6, 9, 16], [59, 8, 12, 24]],
                'c' => [[27, 6, 7, 14, 8, 22, 26, 60, 0, 4], [44, 8, 15, 22, 50, 130, 30, 70, 1, 6], [66, 8, 22, 30, 80, 180, 30, 60, 1, 6]],
                'b' => 45, 'q' => 60, 'a' => 95, 'w' => 50, 'n' => 170,
                'k' => ['b' => [0.35, 0.6, 0, 0.9, 1, 0.56], 'w' => [0.8, 0.8, 0, 0.12, [0.068, 0.065, 0.058], [0.05, 0.048, 0.043]]], 'e' => 1,
            ],
            'rows' => [
                ['lot', -1, 920, 1140, 22, 38, 3, 6, 1],
                ['camp', 1, 2290, 2530, 28, 62, 2, 6, 2],
                ['camp', 1, 3200, 3440, 28, 56, 3, 6, 3],
                ['camp', -1, 4790, 4960, 28, 56, 3, 6, 4],
                ['lane', 1, 880, 1360, 15, 16, 0, 6, 0],
                ['lane', 1, 1400, 1700, 18, 19, 0, 6, 0],
                ['lane', -1, 0, 640, 16, 17, 0, 6, 0],
                ['lane', -1, 2220, 2560, 16, 17, 0, 6, 0],
                ['lane', -1, 2620, 3700, 15, 16, 0, 6, 0],
                ['lane', -1, 4120, 4800, 11.5, 12.5, 0, 6, 0],
                ['lane', -1, 4880, 5400, 17, 18, 0, 6, 0],
            ],
        ],
        'zandvoort' => [
            'look' => [
                'g' => [120, 112, 66, 72, 68, 42], 'l' => [140, 118, 80, 128, 108, 74], 's' => 'mmf', 't' => [95, 89, 87, 66, 67, 62, 86, 78, 74],
                'p' => [[25, 4, 7, 12], [40, 6, 9, 16], [59, 8, 12, 24]],
                'c' => [[27, 5, 10, 19, 7, 18, 24, 60, 2, 6], [42, 8, 14, 24, 16, 60, 24, 60, 2, 6], [62, 9, 20, 30, 40, 110, 30, 70, 2, 6]],
                'b' => 20, 'q' => 80, 'a' => 95, 'w' => 50, 'o' => [95, 48, 48],
                'k' => ['m' => [0.45, 1.15, 0.65, 1.5, [0.098, 0.098, 0.058], [0.074, 0.07, 0.042]]],
            ],
            'rows' => [
                ['crowd', -1, 564, 796, 16, 24, 53, 6, 1],
                ['crowd', -1, 1684, 1864, 16, 24, 53, 6, 2],
                ['crowd', -1, 3680, 3940, 16, 24, 53, 6, 3],
                ['lot', 1, 3284, 3500, 24, 44, 4, 6, 5],
                ['lot', -1, 3960, 4196, 24, 44, 5, 6, 6],
                ['lane', 1, 580, 900, 12, 13, 0, 6, 0],
                ['camp', -1, 100, 500, 68, 92, 3, 6, 9],
                ['camp', -1, 2300, 2480, 28, 58, 3, 6, 10],
            ],
        ],
        'monaco' => [
            'look' => [
                'f' => [122, 117, 106, 143, 134, 115, 92, 92, 90, 62, 84, 44], 'n' => 180,
            ],
            'rows' => [
                ['bare', 1, 1840, 2052, 1, 96, 0, 6, 0],
            ],
        ],
        'hungaroring' => [
            'look' => [
                'g' => [110, 100, 54, 58, 56, 28], 'l' => [86, 79, 66, 72, 80, 48], 's' => 'sfsh',
                't' => [98, 90, 88, 70, 76, 70, 102, 94, 97, 80, 82, 75], 'p' => [[25, 4, 7, 12], [40, 6, 9, 16], [59, 8, 12, 24]],
                'c' => [[27, 5, 13, 21, 10, 26, 40, 90, 0, 4], [43, 7, 20, 27, 40, 110, 30, 70, 0, 6], [64, 8, 27, 33, 70, 180, 30, 60, 0, 6]],
                'b' => 20, 'q' => 80, 'a' => 95, 'w' => 50, 'k' => ['s' => [0.55, 1.15, 0.45, 1.2, 1, 0.55], 'h' => [0.95, 1.1, 0, 0.6, 0.95, 0.5]],
            ],
            'rows' => [
                ['crowd', 1, 560, 860, 16, 24, 53, 6, 1],
                ['crowd', -1, 1260, 1480, 16, 24, 53, 6, 2],
                ['crowd', -1, 3860, 4020, 16, 24, 53, 6, 3],
                ['camp', 1, 2560, 2780, 28, 58, 3, 6, 4],
                ['camp', -1, 1610, 1820, 28, 58, 3, 6, 5],
                ['lane', 1, 2520, 3240, 21, 22, 0, 6, 0],
                ['camp', -1, 2750, 2950, 28, 58, 3, 6, 10],
            ],
        ],
        'villeneuve' => [
            'look' => [
                'g' => [84, 102, 48, 42, 60, 24], 'l' => [86, 79, 66, 72, 80, 48], 's' => 'nsnf', 't' => [62, 62, 55, 78, 80, 72, 95, 86, 74],
                'p' => [[26, 6, 9, 16]], 'c' => [[27, 6, 6, 12, 14, 36, 30, 80, 0, 6]], 'b' => 20, 'q' => 30, 'a' => 95, 'w' => 50,
                'k' => ['n' => [0.35, 0.8, 0.4, 2.2, 0.9, 0.43], 's' => [0.55, 1.15, 0.45, 1.2, 1, 0.55]],
            ],
            'rows' => [
                ['lot', 1, 1444, 1496, 19, 34, 3, 6, 1],
                ['lot', 1, 1500, 1616, 19, 34, 3, 6, 2],
                ['lot', -1, 190, 390, 68, 92, 4, 6, 4],
            ],
        ],
        'albert_park' => [
            'look' => [
                'g' => [84, 102, 48, 42, 60, 24], 'l' => [86, 79, 66, 72, 80, 48], 's' => 'hfsf',
                't' => [70, 78, 74, 102, 96, 90, 80, 88, 80, 94, 86, 75], 'p' => [[25, 4, 7, 12], [40, 6, 9, 16], [59, 8, 12, 24]],
                'c' => [[27, 5, 13, 21, 10, 26, 40, 90, 0, 4], [43, 7, 20, 27, 40, 110, 30, 70, 0, 6], [64, 8, 27, 33, 70, 180, 30, 60, 0, 6]],
                'b' => 20, 'q' => 80, 'a' => 95, 'w' => 50, 'k' => ['h' => [0.95, 1.1, 0, 0.6, 0.95, 0.5], 's' => [0.55, 1.15, 0.45, 1.2, 1, 0.55]],
                'x' => [3500],
            ],
            'rows' => [
                ['crowd', -1, 3252, 3476, 16, 24, 53, 6, 1],
                ['crowd', -1, 4310, 4490, 16, 24, 53, 6, 2],
                ['crowd', -1, 4720, 4940, 16, 24, 53, 6, 3],
                ['lot', -1, 1240, 1336, 19, 36, 2, 6, 5],
                ['camp', 1, 2060, 2420, 25, 42, 5, 6, 6],
                ['camp', 1, 2640, 2900, 25, 42, 5, 6, 7],
                ['camp', -1, 600, 800, 32, 56, 5, 6, 8],
                ['trucks', 1, 180, 480, 62, 90, 50, 6, 401],
                ['tents', 1, 120, 480, 66, 90, 45, 6, 403],
            ],
        ],
        'jeddah' => [
            'look' => [
                'f' => [122, 117, 106, 143, 134, 115, 92, 92, 90, 62, 84, 44], 'n' => 180,
            ],
            'rows' => [
                ['crowd', -1, 1000, 1330, 22, 30, 53, 6, 171],
            ],
        ],
        'miami' => [
            'look' => [
                'g' => [84, 102, 48, 42, 60, 24], 'l' => [74, 75, 78, 78, 79, 82], 's' => 'hfs',
                't' => [64, 70, 66, 92, 88, 82, 74, 80, 74, 84, 78, 70], 'p' => [[25, 4, 7, 12], [40, 6, 9, 16], [59, 8, 12, 24]],
                'c' => [[27, 5, 13, 21, 10, 26, 40, 90, 0, 4], [43, 7, 20, 27, 40, 110, 30, 70, 0, 6], [64, 8, 27, 33, 70, 180, 30, 60, 0, 6]],
                'b' => 20, 'q' => 80, 'a' => 95, 'w' => 50, 'k' => ['h' => [0.95, 1.1, 0, 0.6, 0.95, 0.5], 's' => [0.55, 1.15, 0.45, 1.2, 1, 0.55]],
                'e' => 1,
            ],
            'rows' => [
                ['crowd', 1, 1850, 2170, 16, 24, 53, 6, 1],
                ['lot', -1, 1064, 1500, 22, 39, 8, 6, 2],
                ['lot', -1, 1564, 1736, 22, 50, 3, 6, 3],
                ['lot', -1, 2372, 2536, 22, 46, 3, 6, 4],
                ['lot', -1, 2704, 2948, 22, 46, 8, 6, 5],
                ['lot', -1, 3060, 3290, 22, 46, 4, 6, 6],
                ['lot', -1, 3600, 3760, 24, 44, 3, 6, 7],
                ['lot', -1, 3904, 4300, 22, 56, 7, 6, 8],
                ['lot', 1, 1012, 1496, 22, 56, 8, 6, 9],
                ['lot', 1, 2184, 2636, 22, 56, 7, 6, 10],
                ['lot', 1, 2864, 3296, 22, 50, 8, 6, 11],
                ['lot', 1, 3524, 4776, 20, 27, 7, 6, 12],
                ['lot', -1, 2536, 2880, 60, 92, 3, 4, 186],
                ['lot', 1, 2672, 2936, 75, 107, 3, 4, 706],
                ['trucks', -1, 140, 340, 62, 90, 50, 6, 403],
                ['lot', -1, 140, 340, 68, 92, 5, 6, 13],
            ],
        ],
        'losail' => [
            'look' => [
                'g' => [74, 78, 40, 36, 40, 22], 'l' => [150, 146, 140, 142, 138, 132], 's' => 'bwbf',
                't' => [66, 66, 64, 106, 104, 100, 82, 80, 78], 'p' => [[25, 4, 7, 12], [40, 6, 9, 16], [59, 8, 12, 24]],
                'c' => [[27, 6, 7, 14, 8, 22, 26, 60, 0, 4], [44, 8, 15, 22, 50, 130, 30, 70, 1, 6], [66, 8, 22, 30, 80, 180, 30, 60, 1, 6]],
                'b' => 45, 'q' => 60, 'a' => 95, 'w' => 50, 'n' => 170,
                'k' => ['b' => [0.35, 0.6, 0, 0.9, 1, 0.56], 'w' => [0.8, 0.8, 0, 0.12, [0.068, 0.065, 0.058], [0.05, 0.048, 0.043]]],
            ],
            'rows' => [
                ['crowd', -1, 130, 350, 17, 25, 53, 6, 1],
                ['crowd', 1, 1184, 1296, 23, 31, 53, 6, 2],
                ['lane', -1, 0, 500, 13, 14, 0, 6, 0],
                ['lane', -1, 1800, 2320, 18, 19, 0, 6, 0],
                ['lane', -1, 2960, 3540, 18, 19, 0, 6, 0],
                ['lane', -1, 4900, 5400, 13, 14, 0, 6, 0],
                ['lane', 1, 1300, 1940, 18, 19, 0, 6, 0],
                ['lane', 1, 3540, 4260, 18, 19, 0, 6, 0],
            ],
        ],
        'americas' => [
            'look' => [
                'g' => [110, 100, 54, 58, 56, 28], 'l' => [86, 79, 66, 72, 80, 48], 's' => 'sfsh',
                't' => [98, 90, 88, 70, 76, 70, 102, 94, 97, 80, 82, 75], 'p' => [[25, 4, 7, 12], [40, 6, 9, 16], [59, 8, 12, 24]],
                'c' => [[27, 5, 13, 21, 10, 26, 40, 90, 0, 4], [43, 7, 20, 27, 40, 110, 30, 70, 0, 6], [64, 8, 27, 33, 70, 180, 30, 60, 0, 6]],
                'b' => 20, 'q' => 80, 'a' => 95, 'w' => 50, 'k' => ['s' => [0.55, 1.15, 0.45, 1.2, 1, 0.55], 'h' => [0.95, 1.1, 0, 0.6, 0.95, 0.5]],
                'e' => 1,
            ],
            'rows' => [
                ['crowd', -1, 560, 830, 16, 24, 53, 6, 1],
                ['crowd', 1, 900, 1170, 16, 24, 53, 6, 2],
                ['crowd', 1, 2360, 2460, 16, 24, 53, 6, 3],
                ['lot', -1, 3264, 3404, 24, 44, 3, 6, 4],
                ['lot', -1, 3544, 3784, 26, 46, 4, 6, 5],
                ['camp', -1, 2480, 2720, 28, 58, 3, 6, 6],
                ['camp', 1, 1680, 1910, 28, 58, 3, 6, 7],
                ['lane', -1, 1700, 2220, 11.5, 12.5, 0, 6, 0],
                ['lane', -1, 2320, 3100, 11, 12, 0, 6, 0],
                ['lane', 1, 3980, 4760, 16, 17, 0, 6, 0],
                ['camp', 1, 1980, 2130, 28, 58, 3, 6, 8],
                ['lot', 1, 4800, 4940, 24, 46, 4, 6, 10],
            ],
        ],
        'yas_marina' => [
            'look' => [
                'g' => [74, 78, 40, 36, 40, 22], 'l' => [150, 146, 140, 142, 138, 132], 's' => 'bbwb',
                't' => [66, 66, 64, 106, 104, 100, 82, 80, 78], 'p' => [[25, 4, 7, 12], [40, 6, 9, 16], [59, 8, 12, 24]],
                'c' => [[27, 6, 7, 14, 8, 22, 26, 60, 0, 4], [44, 8, 15, 22, 50, 130, 30, 70, 1, 6], [66, 8, 22, 30, 80, 180, 30, 60, 1, 6]],
                'b' => 45, 'q' => 60, 'a' => 54, 'w' => 10, 'n' => 170,
                'k' => ['b' => [0.35, 0.6, 0, 0.9, 1, 0.56], 'w' => [0.8, 0.8, 0, 0.12, [0.068, 0.065, 0.058], [0.05, 0.048, 0.043]]],
            ],
            'rows' => [
                ['lot', 1, 2740, 2876, 28, 46, 3, 6, 2],
            ],
        ],
        'shanghai' => [
            'look' => [
                'g' => [84, 102, 48, 42, 60, 24], 'l' => [86, 79, 66, 72, 80, 48], 's' => 'hhfr',
                't' => [70, 78, 74, 102, 96, 90, 80, 88, 80, 94, 86, 75], 'p' => [[25, 4, 7, 12], [40, 6, 9, 16], [59, 8, 12, 24]],
                'c' => [[27, 5, 13, 21, 10, 26, 40, 90, 0, 4], [43, 7, 20, 27, 40, 110, 30, 70, 0, 6], [64, 8, 27, 33, 70, 180, 30, 60, 0, 6]],
                'b' => 20, 'q' => 35, 'a' => 95, 'w' => 50,
                'k' => ['h' => [0.95, 1.1, 0, 0.6, 0.95, 0.5], 'r' => [0.8, 1.2, 0.35, 1.1, [0.075, 0.075, 0.032], [0.03, 0.034, 0.016]]],
            ],
            'rows' => [
                ['lot', 1, 1984, 2156, 19, 40, 3, 6, 1],
                ['lane', -1, 560, 2740, 22, 23, 0, 6, 0],
                ['lane', -1, 2780, 4320, 17, 18, 0, 6, 0],
                ['lane', -1, 4380, 4990, 12, 13, 0, 6, 0],
                ['lot', 1, 700, 900, 24, 46, 4, 6, 8],
                ['lot', 1, 1300, 1450, 24, 46, 4, 6, 2],
                ['crowd', 1, 2560, 2700, 16, 24, 53, 6, 4],
                ['crowd', 1, 3320, 3600, 16, 24, 53, 6, 6],
            ],
        ],
        'silverstone' => [
            'look' => [
                'g' => [84, 102, 48, 42, 60, 24], 'l' => [86, 79, 66, 72, 80, 48], 's' => 'shfsf',
                't' => [70, 78, 74, 102, 96, 90, 80, 88, 80, 94, 86, 75], 'p' => [[25, 4, 7, 12], [40, 6, 9, 16], [59, 8, 12, 24]],
                'c' => [[27, 5, 13, 21, 10, 26, 40, 90, 0, 4], [43, 7, 20, 27, 40, 110, 30, 70, 0, 6], [64, 8, 27, 33, 70, 180, 30, 60, 0, 6]],
                'b' => 20, 'q' => 80, 'a' => 95, 'w' => 50, 'k' => ['s' => [0.55, 1.15, 0.45, 1.2, 1, 0.55], 'h' => [0.95, 1.1, 0, 0.6, 0.95, 0.5]],
            ],
            'rows' => [
                ['crowd', -1, 1080, 1290, 16, 24, 53, 6, 1],
                ['crowd', -1, 2050, 2310, 16, 24, 53, 6, 2],
                ['crowd', -1, 4460, 4660, 16, 24, 53, 6, 3],
                ['lot', -1, 1704, 1816, 27, 46, 5, 6, 5],
                ['lot', 1, 1584, 1756, 20, 44, 5, 6, 6],
                ['camp', 1, 2466, 2562, 26, 62, 2, 6, 7],
                ['camp', -1, 3520, 3770, 28, 58, 3, 6, 8],
                ['camp', 1, 4330, 4560, 28, 58, 3, 6, 9],
                ['lot', -1, 200, 430, 68, 92, 4, 6, 10],
                ['camp', 1, 3740, 3930, 28, 58, 3, 4, 11],
            ],
        ],
        'marina_bay' => [
            'look' => [
                'f' => [122, 117, 106, 143, 134, 115, 92, 92, 90, 62, 84, 44], 'n' => 180,
            ],
        ],
        'baku' => [
            'look' => [
                'f' => [122, 117, 106, 143, 134, 115, 92, 92, 90, 62, 84, 44], 'n' => 180,
            ],
        ],
        'vegas' => [
            'look' => [
                'f' => [122, 117, 106, 143, 134, 115, 92, 92, 90, 62, 84, 44], 'n' => 180,
            ],
        ],
        'monza' => [
            'look' => [
                'g' => [84, 102, 48, 42, 60, 24], 'l' => [86, 79, 66, 72, 80, 48], 's' => 'nsnf', 't' => [62, 62, 55, 78, 80, 72, 95, 86, 74],
                'p' => [[26, 6, 9, 16]], 'c' => [[27, 6, 6, 12, 14, 36, 30, 80, 0, 6]], 'b' => 20, 'q' => 80, 'a' => 95, 'w' => 50,
                'o' => [99, 49, 49], 'k' => ['n' => [0.35, 0.8, 0.4, 2.2, 0.9, 0.43], 's' => [0.55, 1.15, 0.45, 1.2, 1, 0.55]],
            ],
            'rows' => [
                ['crowd', -1, 2000, 2330, 16, 24, 53, 6, 1],
                ['lot', -1, 1344, 1500, 28, 46, 3, 6, 2],
                // The wood comes to the rail: its shade on the road is what the lab read (CO-12), so no lane under it.
                ['bare', 1, 480, 1020, 16, 96, 0, 6, 0],
                ['bare', 1, 1520, 1980, 16, 96, 0, 6, 0],
                ['bare', 1, 3900, 5100, 16, 96, 0, 6, 0],
                ['bare', -1, 480, 1020, 16, 96, 0, 6, 0],
                ['bare', -1, 1520, 1980, 16, 96, 0, 6, 0],
                ['bare', -1, 3900, 5100, 16, 96, 0, 6, 0],
                ['crowd', -1, 2560, 2760, 16, 24, 53, 6, 4],
                ['camp', -1, 2560, 2760, 28, 58, 3, 6, 3],
            ],
        ],
        'spa' => [
            'look' => [
                'g' => [84, 102, 48, 42, 60, 24], 'l' => [86, 79, 66, 72, 80, 48], 's' => 'nsnf', 't' => [62, 62, 55, 78, 80, 72, 95, 86, 74],
                'p' => [[26, 6, 9, 16]], 'c' => [[27, 6, 6, 12, 14, 36, 60, 140, 0, 6]], 'b' => 20, 'q' => 80, 'a' => 95, 'w' => 50,
                'k' => ['n' => [0.35, 0.8, 0.4, 2.2, 0.9, 0.43], 's' => [0.55, 1.15, 0.45, 1.2, 1, 0.55]],
            ],
            'rows' => [
                ['crowd', 1, 1580, 1850, 16, 24, 53, 6, 1],
                ['crowd', 1, 3640, 3900, 16, 24, 53, 6, 2],
                ['lot', 1, 4664, 4736, 19, 36, 3, 6, 3],
                ['camp', 1, 5030, 5250, 22, 48, 2, 6, 4],
                ['camp', -1, 4440, 4680, 28, 58, 3, 6, 5],
                ['camp', -1, 1640, 1900, 32, 60, 3, 6, 6],
                ['lane', 1, 1960, 2920, 11, 12, 0, 6, 0],
                ['lane', 1, 4700, 5000, 12, 13, 0, 6, 0],
                ['bare', -1, 3088, 3124, 1, 96, 0, 6, 0],
            ],
        ],
        'suzuka' => [
            'look' => [
                'g' => [84, 102, 48, 42, 60, 24], 'l' => [86, 79, 66, 72, 80, 48], 's' => 'nsnf', 't' => [62, 62, 55, 78, 80, 72, 95, 86, 74],
                'p' => [[26, 6, 9, 16]], 'c' => [[27, 6, 6, 12, 14, 36, 30, 80, 0, 6]], 'b' => 20, 'q' => 80, 'a' => 95, 'w' => 50,
                'k' => ['n' => [0.35, 0.8, 0.4, 2.2, 0.9, 0.43], 's' => [0.55, 1.15, 0.45, 1.2, 1, 0.55]], 'x' => [500, 1500, 5500],
            ],
            'rows' => [
                ['camp', -1, 3640, 3880, 28, 58, 3, 6, 6],
                ['crowd', 1, 2480, 2636, 16, 24, 53, 6, 1],
                ['crowd', 1, 2816, 2916, 16, 24, 53, 6, 2],
                ['crowd', 1, 3464, 3596, 16, 24, 53, 6, 3],
                ['crowd', 1, 3724, 3856, 16, 24, 53, 6, 4],
                ['lot', 1, 1084, 1490, 22, 44, 4, 6, 5],
                ['bare', 1, 3140, 3212, 1, 96, 0, 6, 0],
                ['bare', -1, 3140, 3212, 1, 96, 0, 6, 0],
                ['bare', 1, 4232, 4312, 1, 96, 0, 6, 0],
                ['bare', -1, 4232, 4312, 1, 96, 0, 6, 0],
                ['bare', 1, 1344, 1360, 1, 96, 0, 6, 0],
                ['bare', 1, 4728, 4748, 1, 96, 0, 6, 0],
                ['bare', 1, 896, 964, 1, 96, 0, 6, 0],
                ['camp', 1, 3230, 3430, 28, 58, 3, 6, 9],
            ],
        ],
        'imola' => [
            'look' => [
                'g' => [84, 102, 48, 42, 60, 24], 'l' => [86, 79, 66, 72, 80, 48], 's' => 'hnws', 't' => [62, 62, 55, 78, 80, 72, 95, 86, 74],
                'p' => [[26, 6, 9, 16]], 'c' => [[27, 6, 6, 12, 14, 36, 30, 80, 0, 6]], 'b' => 20, 'q' => 80, 'a' => 95, 'w' => 50,
                'o' => [99, 49, 49],
                'k' => ['h' => [0.95, 1.1, 0, 0.6, 0.95, 0.5], 'n' => [0.35, 0.8, 0.4, 2.2, 0.9, 0.43], 'w' => [0.8, 0.8, 0, 0.12, [0.068, 0.065, 0.058], [0.05, 0.048, 0.043]], 's' => [0.55, 1.15, 0.45, 1.2, 1, 0.55]],
            ],
            'rows' => [
                ['crowd', 1, 1612, 1716, 16, 24, 53, 6, 1],
                ['crowd', 1, 1744, 1956, 16, 24, 53, 6, 2],
                ['lot', 1, 4284, 4576, 26, 46, 4, 6, 3],
                ['crowd', -1, 1000, 1200, 16, 24, 53, 6, 4],
            ],
        ],
        'interlagos' => [
            'look' => [
                'g' => [84, 102, 48, 42, 60, 24], 'l' => [104, 68, 46, 90, 66, 42], 's' => 'swfw',
                't' => [120, 76, 79, 70, 76, 70, 106, 87, 81, 80, 86, 78], 'p' => [[25, 4, 7, 12], [40, 6, 9, 16], [59, 8, 12, 24]],
                'c' => [[27, 5, 13, 21, 10, 26, 40, 90, 0, 4], [43, 7, 20, 27, 40, 110, 30, 70, 0, 6], [64, 8, 27, 33, 70, 180, 30, 60, 0, 6]],
                'b' => 20, 'q' => 80, 'a' => 95, 'w' => 50,
                'k' => ['s' => [0.55, 1.15, 0.45, 1.2, 1, 0.55], 'w' => [0.8, 0.8, 0, 0.12, [0.068, 0.065, 0.058], [0.05, 0.048, 0.043]]],
            ],
            'rows' => [
                ['crowd', 1, 840, 1160, 16, 24, 53, 6, 1],
                ['crowd', 1, 3664, 3916, 16, 24, 53, 6, 2],
                ['lot', 1, 504, 756, 23, 44, 4, 6, 3],
                ['crowd', -1, 1700, 1900, 16, 24, 53, 6, 4],
                ['lot', 1, 1170, 1300, 24, 44, 4, 6, 6],
            ],
        ],
        'rodriguez' => [
            'look' => [
                'g' => [84, 102, 48, 42, 60, 24], 'l' => [86, 79, 66, 72, 80, 48], 's' => 'hfhs',
                't' => [70, 78, 74, 102, 96, 90, 80, 88, 80, 94, 86, 75], 'p' => [[25, 4, 7, 12], [40, 6, 9, 16], [59, 8, 12, 24]],
                'c' => [[27, 5, 13, 21, 10, 26, 40, 90, 0, 4], [43, 7, 20, 27, 40, 110, 30, 70, 0, 6], [64, 8, 27, 33, 70, 180, 30, 60, 0, 6]],
                'b' => 20, 'q' => 80, 'a' => 95, 'w' => 50, 'o' => [19, 76, 19],
                'k' => ['h' => [0.95, 1.1, 0, 0.6, 0.95, 0.5], 's' => [0.55, 1.15, 0.45, 1.2, 1, 0.55]],
            ],
            'rows' => [
                ['crowd', -1, 604, 796, 16, 24, 53, 6, 1],
                ['crowd', -1, 1284, 1456, 16, 24, 53, 6, 3],
                ['crowd', 1, 1204, 1396, 16, 24, 53, 6, 4],
                ['lane', -1, 2520, 2960, 16, 17, 0, 6, 0],
                ['bare', 1, 3860, 3876, 1, 96, 0, 6, 0],
                ['lot', -1, 150, 480, 68, 92, 4, 6, 9],
            ],
        ],
        'catalunya' => [
            'look' => [
                'g' => [110, 100, 54, 58, 56, 28], 'l' => [86, 79, 66, 72, 80, 48], 's' => 'sfsh',
                't' => [98, 90, 88, 70, 76, 70, 102, 94, 97, 80, 82, 75], 'p' => [[25, 4, 7, 12], [40, 6, 9, 16], [59, 8, 12, 24]],
                'c' => [[27, 5, 13, 21, 10, 26, 40, 90, 0, 4], [43, 7, 20, 27, 40, 110, 30, 70, 0, 6], [64, 8, 27, 33, 70, 180, 30, 60, 0, 6]],
                'b' => 20, 'q' => 80, 'a' => 95, 'w' => 50, 'k' => ['s' => [0.55, 1.15, 0.45, 1.2, 1, 0.55], 'h' => [0.95, 1.1, 0, 0.6, 0.95, 0.5]],
            ],
            'rows' => [
                ['crowd', -1, 1040, 1360, 16, 24, 53, 6, 1],
                ['crowd', -1, 1500, 1720, 16, 24, 53, 6, 2],
                ['lot', 1, 2524, 2716, 19, 40, 3, 6, 3],
                ['camp', 1, 3870, 4070, 28, 58, 3, 6, 4],
                ['camp', -1, 2510, 2730, 28, 58, 3, 6, 5],
                ['lane', 1, 760, 2240, 13, 14, 0, 6, 0],
                ['lane', 1, 2300, 2500, 21, 22, 0, 6, 0],
                ['lane', -1, 2060, 2420, 11.5, 12.5, 0, 6, 0],
                ['lane', -1, 2460, 2980, 18, 19, 0, 6, 0],
                ['lot', 1, 800, 960, 68, 92, 4, 6, 6],
                ['crowd', 1, 1470, 1670, 16, 24, 53, 6, 7],
            ],
        ],
    ],
];
