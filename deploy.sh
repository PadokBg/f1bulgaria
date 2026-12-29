#!/usr/bin/env bash
#
# Деплой на padok.bg (Hetzner, Ubuntu).
#
#   sudo bash deploy.sh
#
# ВАЖНО: artisan ВИНАГИ като www-data. Root-run artisan оставя root-owned
# файлове в storage/ и bootstrap/cache/, php-fpm не може да пише в тях и
# сайтът връща 500 БЕЗ нищо в лога (защото и логърът не може да пише).
#
# Order, and why:
#   1. pull + composer: the new PHP is live from here on. A pull that changed
#      deploy.sh restarts the script once, so the new steps run on the deploy
#      that brings them. Right after the pull, stale .gz/.br copies of changed
#      game files are deleted (precompress --prune): nginx's gzip_static does
#      not compare mtimes and would send the old bytes until step 6.
#   2. optimize:clear → migrate → config/route/view cache, right away: the new
#      PHP gets its schema, routes and config within a minute instead of after
#      the frontend build (minutes), and ziggy:generate below reads the new
#      routes instead of the previous release's route cache.
#   3. queue worker restart: it holds PHP in memory and replays laps with the
#      sim.js that is already on disk.
#   4. The frontend is built BESIDE the live one (public/build-next,
#      bootstrap/ssr-next). The site keeps serving the previous build until
#      the swap: no manifest-less 500 window, and a failed build changes
#      nothing that visitors load.
#   5. The previous build's files are carried into the new one, so a tab that
#      loaded the old pages can still lazy-load its chunks after the swap.
#   6. .gz copies (scripts/precompress.mjs) for nginx's gzip_static, plus .br
#      when the live nginx config has brotli_static on
#      (docs/nginx-padok-assets.conf).
#   7. Swap, then restart SSR straight away.
set -euo pipefail

APP_DIR="/var/www/f1bulgaria"
# -H задава HOME на www-data — npm и composer искат писаема HOME за кеша си.
RUN="sudo -H -u www-data"
ARTISAN="$RUN php artisan"

# Must match package.json "build"; the steps are spelled out below because the
# client and SSR builds need their own --outDir. A different value means this
# script has fallen behind package.json.
EXPECTED_BUILD_SCRIPT='php artisan ziggy:generate && vite build && vite build --ssr'

# Tracked folders whose location in docs/nginx-padok-assets.conf has
# gzip_static on. /images holds only JPEG/PNG/WebP, so it has no gzip_static
# and gets no copies; /game-textures also holds the plants' and the street's
# geometry (.bin, .json).
PRECOMPRESS_DIRS=(public/game-tracks public/game-ghosts public/game-hdri public/game-models
    public/game-textures public/game-audio public/fonts)

# Previous-build files younger than this stay in the new build (on top of the
# whole previous release), so two deploys in a day do not strand a tab.
CARRY_DAYS=7

cd "$APP_DIR"

# One deploy at a time. Two at once empty each other's build-next and
# node_modules, and the swap can leave the site without public/build. The
# restart below keeps the open descriptor, and with it the lock. Not
# /run/padok-deploy.lock: whoever wraps this script in flock holds that one.
if [ -z "${PADOK_DEPLOY_RESTARTED:-}" ]; then
    exec 9>/run/padok-deploy-script.lock
    if ! flock -n 9; then
        echo "  СПИРАМ: друг deploy още върви. Нищо не е пипнато."
        exit 1
    fi
fi

# .br copies only while the live nginx config serves them (`brotli_static on`;
# the snippet ships it commented out). Without it they cost CPU and disk for
# nothing, so --no-brotli also deletes old ones: none can surface the day
# brotli is switched on. The output goes through a variable because grep -q
# under pipefail would turn nginx's SIGPIPE into a miss.
precompress_flags=(--no-brotli)
nginx_config="$(nginx -T 2>/dev/null || true)"
if grep -qE '^[[:space:]]*brotli_static[[:space:]]+on[[:space:]]*;' <<<"$nginx_config"; then
    precompress_flags=()
fi
unset nginx_config

existing_precompress_dirs() {
    local dir
    for dir in "${PRECOMPRESS_DIRS[@]}"; do
        [ -d "$dir" ] && printf '%s\n' "$dir"
    done
    return 0
}

# --- 0. Собственост -----------------------------------------------------
# Ако някой е пускал git/artisan като root, файловете са root-owned и всяка
# следваща команда като www-data гърми ("dubious ownership", Permission denied).
# .git може вече да е на www-data, а вложени директории да са останали на
# root. Проверяваме цялото дърво и поправяме само различните собственик/група.
# find не следва symlink-ове; chown -h не променя външните им цели.
echo "→ Проверка на собствеността"
find "$APP_DIR" \( ! -user www-data -o ! -group www-data \) \
    -exec chown -h www-data:www-data {} +

# Git отказва да работи в директория с чужда собственост. --system (в
# /etc/gitconfig) важи и за root, и за www-data — --global би записал само в
# HOME на текущия потребител и другият пак ще гърми.
git config --system --add safe.directory "$APP_DIR" 2>/dev/null || true

# npm и composer пишат кеша си в HOME на www-data (/var/www). Ако там има
# root-owned остатъци от предишни root билдове, `npm ci` гърми с EACCES —
# при това СЛЕД като вече е изтрил node_modules.
echo "→ Кеш директории на www-data"
WWW_HOME="$(getent passwd www-data | cut -d: -f6)"
WWW_HOME="${WWW_HOME:-/var/www}"
for dir in "$WWW_HOME/.npm" "$WWW_HOME/.cache" "$WWW_HOME/.config"; do
    mkdir -p "$dir"
    chown -R www-data:www-data "$dir"
done

deploy_script_before="$(sha256sum "$APP_DIR/deploy.sh" 2>/dev/null || true)"

echo "→ Изтегляне на кода"
$RUN git pull --ff-only

# bash keeps reading the deploy.sh it started with: git replaces a changed file
# with a new one, and the open file is still the old one. Restart once on the
# new script; the steps above are idempotent and the second pull is a no-op.
if [ -z "${PADOK_DEPLOY_RESTARTED:-}" ] \
    && [ "$(sha256sum "$APP_DIR/deploy.sh" 2>/dev/null || true)" != "$deploy_script_before" ]; then
    echo "  deploy.sh се промени с pull-а — продължавам с новия"
    exec env PADOK_DEPLOY_RESTARTED=1 bash "$APP_DIR/deploy.sh" "$@"
fi

# Seconds after the pull, not minutes later at the full precompress run below.
mapfile -t precompress_dirs < <(existing_precompress_dirs)
if [ "${#precompress_dirs[@]}" -gt 0 ] \
    && ! $RUN node scripts/precompress.mjs --prune "${precompress_flags[@]}" "${precompress_dirs[@]}"; then
    echo "  ВНИМАНИЕ: остарелите .gz/.br не се изчистиха — до компресията по-долу nginx може да праща старите байтове."
fi

echo "→ PHP зависимости"
$RUN composer install --no-dev --optimize-autoloader --no-interaction

# --- 1. PHP side: schema, routes and config for the code that is now live ---
echo "→ Изчистване на кешовете"
# Before migrate: a migration that reads config must see the new config/*.php,
# not the previous release's cache.
$ARTISAN optimize:clear

echo "→ Миграции"
$ARTISAN migrate --force

echo "→ Кеширане на конфигурацията"
$ARTISAN config:cache
$ARTISAN route:cache
$ARTISAN view:cache

echo "→ Рестарт на queue worker-а"
# ValidateGameLapJob преиграва обиколките с Node и worker-ът държи PHP кода
# в паметта. Запомняме PID-а, за да не отчетем стария процес като успешен
# restart, докато systemd още не е вдигнал новия.
queue_pid_before="$(systemctl show padok-queue --property=MainPID --value 2>/dev/null || true)"
case "$queue_pid_before" in
    ''|*[!0-9]*) queue_pid_before=0 ;;
esac
$ARTISAN queue:restart || true

# --- 2. Frontend, built beside the live one -----------------------------------

# Copies the files of the live build that a tab opened before this deploy may
# still request into the new build: everything the live build produced (same
# build as its manifest, workers included) plus anything younger than
# CARRY_DAYS. Files carried in by an earlier deploy keep their old mtime (cp -p),
# so they age out instead of piling up. .gz/.br copies share their source's
# mtime and travel with it.
carry_previous_assets() {
    local live="$1" next="$2" since="" rel copied=0
    [ -d "$live/assets" ] && [ -d "$next/assets" ] || return 0
    if [ -f "$live/manifest.json" ]; then
        since="$(( $(stat -c %Y "$live/manifest.json") - 3600 ))"
    fi
    while IFS= read -r -d '' rel; do
        if [ ! -e "$next/$rel" ]; then
            mkdir -p "$(dirname "$next/$rel")"
            cp -p "$live/$rel" "$next/$rel"
            copied=$((copied + 1))
        fi
    done < <(
        cd "$live" && if [ -n "$since" ]; then
            find assets -type f \( -newermt "@$since" -o -mtime "-$CARRY_DAYS" \) -print0
        else
            find assets -type f -mtime "-$CARRY_DAYS" -print0
        fi
    )
    echo "  пренесени от предишния билд: $copied файла"
}

# Swaps the two directories in one rename(2) where the kernel allows it
# (renameat2 RENAME_EXCHANGE, Linux ≥ 3.15 on ext4), so there is no instant
# without a live build. Fallback: two renames, a few microseconds apart.
# Leaves the old one as $prev, one release back, for a manual rollback.
swap_into_place() {
    local live="$1" next="$2" prev="$3"
    rm -rf -- "${prev:?}"
    if [ ! -e "$live" ]; then
        mv -T -- "$next" "$live"
        return 0
    fi
    if command -v python3 >/dev/null 2>&1 && python3 - "$next" "$live" <<'PY'
import ctypes, os, sys
libc = ctypes.CDLL(None, use_errno=True)
renameat2 = getattr(libc, "renameat2", None)
if renameat2 is None:
    sys.exit(1)
renameat2.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
AT_FDCWD, RENAME_EXCHANGE = -100, 2
sys.exit(0 if renameat2(AT_FDCWD, os.fsencode(sys.argv[1]), AT_FDCWD, os.fsencode(sys.argv[2]), RENAME_EXCHANGE) == 0 else 1)
PY
    then
        # $next now holds the previous release.
        mv -T -- "$next" "$prev"
    else
        mv -T -- "$live" "$prev"
        mv -T -- "$next" "$live"
    fi
}

echo "→ Frontend билд (до живия, не върху него)"
# npm ci трие node_modules преди да инсталира — ако гръмне по средата, ги
# оставя в счупено състояние. Затова билдът е отделна стъпка след него.
$RUN npm ci

build_script="$($RUN node -p "require('./package.json').scripts.build" 2>/dev/null || true)"
if [ "$build_script" != "$EXPECTED_BUILD_SCRIPT" ]; then
    echo "  ВНИМАНИЕ: package.json \"build\" е „$build_script“,"
    echo "  а deploy.sh строи по „$EXPECTED_BUILD_SCRIPT“. Обнови deploy.sh."
fi

# public/hot points @vite at a dev server: on production that is an empty site.
if [ -e public/hot ]; then
    echo "  ВНИМАНИЕ: public/hot на продукцията — махам го"
    rm -f public/hot
fi

# Leftovers of a deploy that stopped half-way.
rm -rf -- public/build-next bootstrap/ssr-next

# ziggy:generate reads the route and config caches written above (the new ones).
$ARTISAN ziggy:generate
$RUN node_modules/.bin/vite build --outDir public/build-next --emptyOutDir
$RUN node_modules/.bin/vite build --ssr --outDir bootstrap/ssr-next --emptyOutDir

if [ ! -f public/build-next/manifest.json ] || [ ! -f bootstrap/ssr-next/ssr.js ]; then
    echo "  ГРЕШКА: билдът не остави manifest.json / ssr.js — живият билд остава."
    exit 1
fi

carry_previous_assets public/build public/build-next

if [ "${#precompress_flags[@]}" -eq 0 ]; then
    echo "→ Компресирани копия (.gz и .br) за nginx"
else
    echo "→ Компресирани копия (.gz; .br чак когато nginx има brotli_static on) за nginx"
fi
# The new build first (offline, so it can take its time), then the live game
# folders, whose stale copies already went right after the pull. A failure
# here is not fatal: without a copy nginx compresses on the fly or sends the
# original.
if ! $RUN node scripts/precompress.mjs "${precompress_flags[@]}" public/build-next; then
    echo "  ВНИМАНИЕ: precompress на билда не мина докрай — nginx ще компресира в движение."
fi
if [ "${#precompress_dirs[@]}" -gt 0 ] \
    && ! $RUN node scripts/precompress.mjs "${precompress_flags[@]}" "${precompress_dirs[@]}"; then
    echo "  ВНИМАНИЕ: precompress на game папките не мина докрай — nginx ще компресира в движение."
fi

echo "→ Подмяна на билда"
swap_into_place public/build public/build-next public/build-prev
swap_into_place bootstrap/ssr bootstrap/ssr-next bootstrap/ssr-prev

echo "→ Рестарт на SSR демона"
# Задължително СЛЕД подмяната: демонът зарежда bundle-а веднъж при старт и не
# следи файла. Без рестарт сервира стария компилиран Vue срещу новия клиентски
# bundle → hydration mismatch и разбъркан екран.
$ARTISAN inertia:stop-ssr || true
supervisorctl restart padok-ssr

echo "→ Проверка"
# Everything is live already. A failed check from here on is a warning, not a
# stop: under set -e the script would end without a word, before the queue check.
ssr_healthy=false
for _ in {1..5}; do
    sleep 3
    if $ARTISAN inertia:check-ssr; then
        ssr_healthy=true
        break
    fi
done
if [ "$ssr_healthy" != true ]; then
    echo "  ВНИМАНИЕ: SSR не отговаря — сайтът работи, но HTML-ът тръгва празен."
    echo "  Провери: supervisorctl status padok-ssr; tail storage/logs/ssr.log"
fi

# Не просто „процесът е жив", а „HTML-ът наистина съдържа съдържание".
# grep without a match and curl on an error page both end non-zero.
articles=$({ curl -fsS https://padok.bg/news || true; } | { grep -o '<article' || true; } | wc -l)
if [ "$articles" -gt 0 ]; then
    echo "  SSR рендира ($articles статии в първоначалния HTML) ✓"
else
    echo "  ВНИМАНИЕ: 0 статии в HTML-а — сервира се клиентски рендер."
    echo "  Провери: supervisorctl status padok-ssr; tail storage/logs/ssr.log"
fi

# Informational: what nginx sends for the entry chunk and the HTML.
app_chunk="$(grep -A1 '"resources/js/app.js": {' public/build/manifest.json | grep -o 'assets/[^"]*' || true)"
if [ -n "$app_chunk" ]; then
    asset_headers="$(curl -sS -o /dev/null -D - -H 'Accept-Encoding: br, gzip' "https://padok.bg/build/$app_chunk" | tr -d '\r' || true)"
    asset_encoding="$(printf '%s\n' "$asset_headers" | grep -i '^content-encoding:' | cut -d' ' -f2 || true)"
    asset_cache="$(printf '%s\n' "$asset_headers" | grep -i '^cache-control:' | cut -d' ' -f2- || true)"
    echo "  /build/$app_chunk: encoding ${asset_encoding:-няма}, cache-control ${asset_cache:-няма}"
    if [ -z "$asset_encoding" ] || [ -z "$asset_cache" ]; then
        echo "  ВНИМАНИЕ: без компресия/кеш — nginx снипетът (docs/nginx-padok-assets.conf) не е инсталиран?"
    fi
fi
html_encoding="$(curl -sS -o /dev/null -D - -H 'Accept-Encoding: gzip' https://padok.bg/news | tr -d '\r' | grep -i '^content-encoding:' | cut -d' ' -f2 || true)"
echo "  HTML (/news): encoding ${html_encoding:-няма}"

# --- Queue worker -------------------------------------------------------
# queue:restart е graceful: активният job може да довърши преди процесът да
# излезе. Чакаме systemd да даде нов PID вместо да проверяваме във фиксирана
# дупка по време на рестарта.
echo "→ Проверка на queue worker-а"
queue_healthy=false
queue_reloaded=false
for _ in {1..15}; do
    queue_healthy=false
    queue_pid_now="$(systemctl show padok-queue --property=MainPID --value 2>/dev/null || true)"
    case "$queue_pid_now" in
        ''|*[!0-9]*) queue_pid_now=0 ;;
    esac

    if systemctl is-active --quiet padok-queue && [ "$queue_pid_now" -gt 0 ]; then
        queue_healthy=true
        if [ "$queue_pid_before" -eq 0 ] || [ "$queue_pid_now" -ne "$queue_pid_before" ]; then
            queue_reloaded=true
            break
        fi
    fi

    sleep 2
done

if [ "$queue_healthy" = true ]; then
    echo "  padok-queue работи ✓"
    if [ "$queue_reloaded" != true ]; then
        echo "  ВНИМАНИЕ: worker-ът е активен, но нов PID не се появи до 30 секунди."
        echo "  Провери: systemctl status padok-queue"
    fi
else
    echo "  ВНИМАНИЕ: padok-queue НЕ работи — обиколките няма да се валидират!"
    echo "  Причина:  journalctl -u padok-queue -n 50 --no-pager"
    echo "  Вдигане:  systemctl reset-failed padok-queue && systemctl start padok-queue"
fi

# Жив процес не доказва, че опашката се дренира — показваме backlog-а при
# всеки deploy, за да се види натрупване или повтарящи се грешки.
pending=$($ARTISAN tinker --execute 'echo DB::table("jobs")->count();' 2>/dev/null | tr -dc '0-9' || true)
failed=$($ARTISAN tinker --execute 'echo DB::table("failed_jobs")->count();' 2>/dev/null | tr -dc '0-9' || true)
echo "  Опашка: ${pending:-?} чакащи, ${failed:-?} провалени"

if [ "${pending:-0}" -gt 50 ]; then
    echo "  ВНИМАНИЕ: опашката е натрупана — worker-ът вероятно не дренира."
fi

if [ "${failed:-0}" -gt 0 ]; then
    echo "  ВНИМАНИЕ: има провалени job-ове — виж ги с: php artisan queue:failed"
fi

if [ "$ssr_healthy" = true ] && [ "$articles" -gt 0 ] && [ "$queue_healthy" = true ]; then
    echo "✓ Готово"
else
    echo "✓ Качено, но виж редовете с ВНИМАНИЕ по-горе"
fi
