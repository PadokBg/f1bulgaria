<?php

declare(strict_types=1);

namespace App\Http\Controllers;

use App\Http\Requests\StoreGameFailureRequest;
use App\Services\Game\GameFailureRecorder;
use Illuminate\Http\Response;

class GameFailureController extends Controller
{
    /**
     * The failure beacon. Always 204 once the payload is valid, whether the
     * row was written, capped or skipped (admin, bot): the page has nothing
     * to do with the answer, and a stable reply reveals nothing about the caps.
     */
    public function store(StoreGameFailureRequest $request, GameFailureRecorder $failures): Response
    {
        $failures->record($request, $request->validated());

        return response()->noContent();
    }
}
