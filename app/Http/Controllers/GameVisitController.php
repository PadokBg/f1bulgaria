<?php

declare(strict_types=1);

namespace App\Http\Controllers;

use App\Http\Requests\StoreGameVisitRequest;
use App\Models\GameVisit;
use App\Services\Game\GameVisitAttribution;
use App\Services\Game\GameVisitRecorder;
use Illuminate\Http\Response;

class GameVisitController extends Controller
{
    /**
     * Отваряне на играта от всеки; „Карай" от гост — броим го, без да знаем
     * кой е. Then how far a guest got on that track, and anyone's share.
     */
    public function store(StoreGameVisitRequest $request, GameVisitRecorder $visits): Response
    {
        $data = $request->validated();
        $attribution = GameVisitAttribution::fromValidated($data);

        if ($data['kind'] === GameVisit::KIND_VIEW) {
            $visits->view($request, $data['device'], $attribution);
        } elseif ($data['kind'] === GameVisit::KIND_START) {
            $visits->guestStart($request, $data['track'], $data['device'], $attribution);
        } else {
            $visits->step($request, $data['kind'], $data['track'], $data['device'], $attribution);
        }

        return response()->noContent();
    }
}
