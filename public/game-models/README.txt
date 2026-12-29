Болидът на играта: padok-car.glb („Падок P26")

- padok-car.glb е нашият болид: играчът, съперниците, духовете, бордовата
  камера, преследващата, ТВ кадрите, демото и телефоните рисуват само него.
  Играта го зарежда от MODEL_URL в resources/js/game/carModel.js, който е
  PADOK_CAR_BOOT.url от resources/js/game/carBoot.generated.js. Липсва ли
  файлът или договорът в него не е валиден, играта кара с процедурния болид.
- Договорът (extras.padok на коренния нод padok_car) е единственият източник
  на данните за колата: око, кокпит, хало, колела, LOD таблици, ливреи,
  духове. Играта го чете от заредения GLB; resources/js/game/
  carContract.generated.js е копие само за Node тестовете и инструментите.

Правилото за ?v=

- Адресът е /game-models/padok-car.glb?v=<първите 8 hex от sha256 на файла>.
  Нов файл = нов ?v=, иначе браузърите пазят стария.
- ?v= и двата генерирани модула ги пише САМО
    node scripts/game/sync-car-contract.mjs
  Не ги редактирай на ръка. `node scripts/game/sync-car-contract.mjs --check`
  пада, ако модулите не съвпадат с файла (влиза в npm run test:game).

Произход

- Генериран от scripts/game/car (build_car.py, p26/) от проектните данни
  (scripts/game/car/design: make_design.py, regs_2026_envelopes.json) в
  Blender 5.2.1. Без чужд модел, текстура или снимка; надписите са само
  нашите („Падок.", padok.bg, номерата), без марки на трети страни.
- Пакетиран от scripts/game/car/pack.mjs: gltfpack (meshopt,
  EXT_meshopt_compression + KHR_mesh_quantization) и атласът на надписите
  като WebP без загуби (EXT_texture_webp, scripts/game/car-webp.mjs).
  Стъпките са детерминистични: една и съща сборка дава същите байтове.

Лицензи

Model © 2026 Падок (padok.bg), all rights reserved.
Generator scripts/game/car: GPL-3.0-or-later.
Exo 2 (marks atlas glyphs): SIL Open Font License 1.1; see scripts/game/car/fonts/OFL.txt.

След промяна по колата (в този ред)

1. Сборка в Blender и POV прогон: командите са в заглавието на
   scripts/game/car/build_car.py и scripts/game/car/pov/run.mjs (изходите
   никога не влизат в репото).
2. Пакетиране:
     node scripts/game/car/pack.mjs --build <B> --pov <B>/pov_r1/pov_metrics.json
   Пише public/game-models/padok-car.glb.
   Ако промяната не пипа нищо от изгледа на пилота, POV числата се
   пренасят от досегашния файл вместо нов POV прогон:
     node scripts/game/car/pack.mjs --build <B> --pov-from <стария padok-car.glb> --pov-ref-build <B0>
   B0 е сборката, от която е пакетиран старият файл. pack.mjs отказва, ако
   договорът в стария файл не е точно този на B0 или ако се различава нещо,
   което POV стендът чете: рамката, точките от дизайна, окото, каската,
   отворът и подът на кокпита, колелата, списъците nodes.lod0 и
   onboardHidden, геометрията на видимите от окото LOD0 възли и
   трансформациите им до корена. Нормали, цветове (AO), UV, LOD1 / LOD2,
   скритите в изгледа възли и ъглите на аерото може да се сменят.
   Без --variant run.mjs мери рамкирането от договора; --variant (нов
   вариант на рамкирането) вече не работи (стъпка 7, W2.5).
3. Синхронизация: node scripts/game/sync-car-contract.mjs
   (новият ?v= и двата генерирани модула).
4. Проверка: node scripts/game/car-contract-selftest.mjs, после
   npm run test:game.

car.glb

- Старият public/game-models/car.glb (чужд модел с недокументиран източник
  и лиценз) е изтрит във вълна 4 на болида (02.10.2026) заедно с целия код
  само за него. Не го връщай.
- В git историята е версията от 4 233 240 B и продукцията сервира нея
  (HEAD, 19.10.2026: Content-Length 4 233 240, Last-Modified 11.09.2026).
  WebP версията (?v=ec54b0df, 2 068 420 B) не е комитвана: `git checkout`
  не я връща. Дали и кога старият файл да се изчисти от историята
  (filter-repo + force push) решава собственикът.

nginx

- /game-models/ (docs/nginx-padok-assets.conf): адрес с ?v= (хешът на
  файла) се кешира за 1 година като immutable — нов файл е нов хеш, значи
  и нов ключ в кеша; адрес без ?v= е no-cache (ETag → 304). nginx праща
  готовото .gz до файла (gzip_static), което deploy.sh пише.
  Блокът types там дава на .glb model/gltf-binary (с gzip) и държи този
  файл text/plain.
