<?php

declare(strict_types=1);

namespace App\Mail;

use App\Mail\Concerns\HasUnsubscribeHeaders;
use Illuminate\Bus\Queueable;
use Illuminate\Mail\Mailable;
use Illuminate\Mail\Mailables\Content;
use Illuminate\Mail\Mailables\Envelope;
use Illuminate\Queue\SerializesModels;

/**
 * Краят на сезона в Лигата на прогнозите: благодарност към всеки, който е
 * играл, неговото крайно място и обещание, че първите трима ще получат
 * наградите си. Пуска се ръчно с padok:season-finale, след като последният
 * кръг е точкуван.
 */
class SeasonFinaleMail extends Mailable
{
    use HasUnsubscribeHeaders, Queueable, SerializesModels;

    /** Колко места в крайното класиране носят награда. */
    public const PRIZE_PLACES = 3;

    /** Думата, а не „2-ро": Ordinal::bg() дава мъжки род, а мястото е среден. */
    private const PLACE_WORDS = [1 => 'първо', 2 => 'второ', 3 => 'трето'];

    /**
     * Писмото е само за потребители с акаунт. HasUnsubscribeHeaders чете и
     * това поле, затова то съществува, но остава празно.
     */
    public ?string $unsubscribeToken = null;

    /**
     * @param  int  $position  мястото в крайното класиране, както го показва /leaderboard
     * @param  int  $participants  колко души са играли през сезона
     * @param  string|null  $userUnsubscribeUrl  signed линк за спиране на имейлите
     */
    public function __construct(
        public int $seasonYear,
        public int $position,
        public int $participants,
        public int $points,
        public int $predictions,
        public ?string $userUnsubscribeUrl = null,
    ) {}

    public function isPrizeWinner(): bool
    {
        return $this->position >= 1 && $this->position <= self::PRIZE_PLACES;
    }

    public function envelope(): Envelope
    {
        $subject = $this->isPrizeWinner()
            ? "Поздравления: {$this->placeWord()} място в Лигата на прогнозите! 🏆"
            : "Сезон {$this->seasonYear} приключи. Благодарим ти за прогнозите! 🏁";

        return new Envelope(subject: $subject);
    }

    public function content(): Content
    {
        return new Content(
            markdown: 'mail.season-finale',
            with: [
                'isPrizeWinner' => $this->isPrizeWinner(),
                'placeWord' => $this->placeWord(),
            ],
        );
    }

    private function placeWord(): ?string
    {
        return self::PLACE_WORDS[$this->position] ?? null;
    }
}
