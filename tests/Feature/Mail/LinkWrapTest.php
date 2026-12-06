<?php

declare(strict_types=1);

use App\Mail\SeasonFinaleMail;

/*
 * Темата пренасяше линковете с `word-break: break-all` (наследство от темата
 * на Laravel), тоест цепеше всяка дума в линк по средата: „Спри имейлит" на
 * един ред и „е" на следващия, във футъра на всяко писмо. Дълъг адрес пак
 * трябва да се пренася, но само когато не се събира на ред сам.
 */
it('не цепи думите в линковете по средата, а дългите адреси пак се пренасят', function () {
    $html = (new SeasonFinaleMail(
        seasonYear: 2026,
        position: 8,
        participants: 26,
        points: 47,
        predictions: 1,
        userUnsubscribeUrl: 'https://padok.bg/newsletter/email-stop/1?signature=abc',
    ))->render();

    expect($html)->not->toContain('break-all');

    preg_match('/<a href="https:\/\/padok\.bg\/newsletter\/email-stop\/1\?signature=abc" style="([^"]*)"/', $html, $footerLink);

    expect($footerLink[1] ?? '')->toContain('overflow-wrap: break-word');
});
