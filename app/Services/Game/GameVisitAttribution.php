<?php

declare(strict_types=1);

namespace App\Services\Game;

/**
 * Where one page load of the game came from: the link labels the page read
 * from its own URL when it mounted, already cleaned by StoreGameVisitRequest.
 *
 * Page memory only — the browser keeps nothing, so every visit POST of that
 * page load carries the same labels and the next page load starts empty.
 */
final readonly class GameVisitAttribution
{
    public function __construct(
        public ?string $src = null,
        public ?string $utmSource = null,
        public ?string $utmMedium = null,
        public ?string $utmCampaign = null,
        public ?string $utmContent = null,
        public ?string $landing = null,
    ) {}

    public static function none(): self
    {
        return new self;
    }

    /**
     * @param  array<string, mixed>  $validated
     */
    public static function fromValidated(array $validated): self
    {
        $text = static fn (string $key): ?string => isset($validated[$key]) && is_string($validated[$key]) ? $validated[$key] : null;

        return new self(
            src: $text('src'),
            utmSource: $text('utm_source'),
            utmMedium: $text('utm_medium'),
            utmCampaign: $text('utm_campaign'),
            utmContent: $text('utm_content'),
            landing: $text('landing'),
        );
    }

    /**
     * @return array{src: string|null, utm_source: string|null, utm_medium: string|null, utm_campaign: string|null, utm_content: string|null, landing: string|null}
     */
    public function columns(): array
    {
        return [
            'src' => $this->src,
            'utm_source' => $this->utmSource,
            'utm_medium' => $this->utmMedium,
            'utm_campaign' => $this->utmCampaign,
            'utm_content' => $this->utmContent,
            'landing' => $this->landing,
        ];
    }
}
