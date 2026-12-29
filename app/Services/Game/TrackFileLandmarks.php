<?php

declare(strict_types=1);

namespace App\Services\Game;

use UnexpectedValueException;

/**
 * Changes the landmarks object of a public/game-tracks file and nothing else.
 *
 * The rest of the file (the points above all) is what the anti-cheat replays
 * laps against. Decoding and encoding it again could move a last digit, so the
 * object is replaced as text and the bytes around it are never rewritten.
 */
class TrackFileLandmarks
{
    private const KEY = '"landmarks":';

    /**
     * The file with another landmarks object in it.
     *
     * @param  array<string, mixed>  $landmarks
     */
    public function replace(string $contents, array $landmarks): string
    {
        [$before, , $after] = $this->split($contents);
        $replaced = $before.json_encode($landmarks, JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR).$after;

        if ($this->restHash($replaced) !== $this->restHash($contents) || $this->rest($replaced) !== $this->rest($contents)) {
            throw new UnexpectedValueException('Новият файл се различава и извън ориентирите — нищо не е записано.');
        }

        return $replaced;
    }

    /**
     * The same file with the table of free ground in it (config/game-near-rooms.php,
     * for nearGround.js), or null where there is none that was measured on this very file.
     *
     * @param  array<string, mixed>  $landmarks  The object the file holds
     */
    public function withFreeGround(string $contents, array $landmarks, string $slug): ?string
    {
        /** @var array{of: string, r: string}|null $table */
        $table = config("game-near-rooms.{$slug}");

        if ($table === null || ! isset($landmarks['near']) || $table['of'] !== substr(sha1($contents), 0, 12)) {
            return null;
        }

        $landmarks['near']['r'] = $table['r'];

        return $this->replace($contents, $landmarks);
    }

    /**
     * SHA-1 (12 hex digits) of the file without its landmarks object: what
     * config game-landmarks.tracks.*.rest pins.
     */
    public function restHash(string $contents): string
    {
        [$before, , $after] = $this->split($contents);

        return substr(sha1($before.$after), 0, 12);
    }

    /**
     * The text before the landmarks object, the object, the text after it.
     *
     * @return array{0: string, 1: string, 2: string}
     */
    public function split(string $contents): array
    {
        $key = strpos($contents, self::KEY.'{');

        if ($key === false) {
            throw new UnexpectedValueException('Файлът няма обект landmarks.');
        }

        $start = $key + strlen(self::KEY);
        $end = $this->endOfObject($contents, $start);

        return [substr($contents, 0, $start), substr($contents, $start, $end - $start), substr($contents, $end)];
    }

    private function endOfObject(string $contents, int $start): int
    {
        $depth = 0;
        $length = strlen($contents);

        for ($i = $start; $i < $length; $i++) {
            // To the next character that matters; a string is skipped whole, whatever it holds.
            $i += strcspn($contents, '{}"', $i);

            if ($i >= $length) {
                break;
            }

            if ($contents[$i] === '"') {
                for ($i++; $i < $length && $contents[$i] !== '"'; $i++) {
                    $i += $contents[$i] === '\\' ? 1 : 0;
                }
            } elseif ($contents[$i] === '{') {
                $depth++;
            } elseif (--$depth === 0) {
                return $i + 1;
            }
        }

        throw new UnexpectedValueException('Обектът landmarks не се затваря.');
    }

    /**
     * Every other key of the file, decoded.
     *
     * @return array<string, mixed>
     */
    private function rest(string $contents): array
    {
        $decoded = json_decode($contents, true, 512, JSON_THROW_ON_ERROR);
        unset($decoded['landmarks']);

        return $decoded;
    }
}
