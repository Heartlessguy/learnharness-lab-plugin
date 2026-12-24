# LearnHarness Labs (часть 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Плагин LearnHarness, в котором агент на лету собирает сломанное окружение в Docker Compose, доказывает, что оно чинится, и отдаёт ученику под присмотром учителя.

**Architecture:** Бэкенд плагина (Node, CommonJS) состоит из независимых от LearnHarness частей: формат, валидатор, движок Docker, исполнитель, доказательство, менеджер. Поверх них тонкие адаптеры: вопрос `lab_plan`, фоновый сборщик `lab_build`, инструменты учителя. Фронтенд (ES-модуль, обычный DOM и `ctx.ui`) только показывает состояние и вызывает операции бэкенда.

**Tech Stack:** TypeScript 5.9.3, Node 24+ (`node --test`), esbuild 0.28.2, typebox 1.4.3, yaml 2.x, Docker Compose v2, LearnHarness plugin API v1.

**Spec:** [2026-12-24-learnharness-labs-design.md](../specs/2026-12-24-learnharness-labs-design.md)

## Global Constraints

- Manifest: `apiVersion: 1`, `id: "labs-on-the-fly"`, `minAppVersion: "0.9.2"`, `main.js`, `backend.cjs`, `styles.css`.
- `docker` запускается только из `src/docker/engine.ts`: `shell: false`, массив аргументов, таймаут, вывод не больше 64 КиБ на поток.
- Проект Compose: `lhlab-<id>`, `<id>` – 8 символов `[a-z0-9]`. Метки: `io.lhlab.id=<id>`, `io.lhlab.plugin=labs-on-the-fly`. `prune` запрещён.
- Порты только на `127.0.0.1`. Лимит памяти 4096 МиБ по умолчанию. Сборка: 30 минут, 60 ходов, одна одновременно. Работает или собирается одна лаба.
- Причина и решение никогда не попадают в результат сборщика, тексты ошибок для учителя, `lab_status` и `lab_check`.
- Относительные импорты с расширением `.ts`; только стираемый синтаксис TypeScript (без `enum` и parameter properties), чтобы `node --test` работал без сборки.
- Весь видимый текст плагина берётся из `src/ui/i18n.ts` (ru, en).
- Код `neverlless/learnharness-labs` не копировать (AGPL-3.0).
- Тесты с Docker лежат в `tests/docker/` и удаляют только проекты, созданные ими самими.

## Review Focus

1. **Docker Desktop закрыли при работающей лабе** – статус «Docker не отвечает», лаба не считается удалённой, `state.json` не меняется. (Задача 8)
2. **Два окна или двойной клик: «Удалить» во время «Проверить»** – операции одной лабы идут по очереди, вторая получает понятный отказ, а не полуудалённую лабу. (Задача 8)
3. **Ученик испортил `workspace/compose.yaml`** – пересоздание отказывает с перечнем нарушений; «Сбросить» работает всегда, потому что берёт `bundle/`. (Задача 8)
4. **Пробелы и кириллица в пути к данным** (`Application Support`) – монтирование, сборка и команды для ученика работают. (Задача 6)
5. **Порт лабы заняли, пока она была остановлена** – запуск сообщает номер занятого порта, прогресс ученика не теряется. (Задача 8)

## Структура файлов

```
manifest.json  package.json  tsconfig.json  scripts/{sdk,build}.mjs
src/
  lab/types.ts        типы формата и parseLab
  lab/validate.ts     список разрешённого для compose
  lab/files.ts        безопасные пути, хеш bundle, копирование в workspace
  docker/engine.ts    поиск docker, локальный адрес, запуск
  docker/override.ts  порты, метки, сети поверх compose.yaml
  docker/runner.ts    шаги, проверки, готовность
  proof.ts            цикл доказательства
  store.ts            state.json
  manager.ts          жизненный цикл
  agent/{plan,builder,tools,prompts}.ts   адаптеры LearnHarness
  settings.ts  backend.ts
  ui/{i18n,plan-card,tool-cards,panel,labs-view,indicator}.ts  main.ts  styles.css
tests/*.test.ts       без Docker
tests/docker/*.test.ts
tests/fixtures/{tiny,kafka}/   эталонные лабы
```

---

## Этап 0. Прототип

Код этапа живёт в `spike/`, в плагин не переносится. Переносятся только факты и эталонная Kafka-лаба.

### Task 1: Факты о Docker и ручная Kafka-лаба

**Files:**
- Create: `.gitignore` (`node_modules/`, `dist/`, `data/`, `.sdk/`, `spike/out/`), `tests/fixtures/kafka/{compose.yaml,files/,tutor/}`, `spike/docker-facts.md`

**Interfaces:**
- Produces: рабочая Kafka-лаба; ответы на вопросы 3–5 из раздела 13 дизайна.

- [ ] **Step 1:** `git init -b main`, закоммитить `docs/` и `.gitignore`: `docs: design and plan`.
- [ ] **Step 2:** Собрать вручную лабу: `kafka` (образ `apache/kafka`, один узел KRaft), `producer`, `consumer`, `ui` (`kafbat/kafka-ui`). Все версии образов закрепить тегами. Продюсер пишет сообщение в секунду, консюмер пишет в stdout номер каждого. Поломка: консюмер читает другой топик; решение возвращает верный. Запуск: `docker compose -p lhlab-spike0001 up -d --wait`. Ожидание: номера в логе консюмера растут, после поломки – нет, после решения – снова растут.
- [ ] **Step 3:** Из `/` выполнить `docker compose -p lhlab-spike0001 exec -T kafka true`. Записать, работает ли без `-f`.
- [ ] **Step 4:** Положить рядом `compose.override.yaml` с `name:`, портом UI на `127.0.0.1` и метками. Проверить, что `docker compose up -d` в этой папке подхватывает оба файла. Повторить в папке `/tmp/lh тест/`.
- [ ] **Step 5:** Сравнить способы закрыть интернет при открытом порте: (а) сеть `internal: true` для всех; (б) `internal: true` для всех плюс отдельная сеть только у сервиса с портом; (в) сеть с `com.docker.network.bridge.enable_ip_masquerade: "false"`. Для каждого: `curl` UI с хоста и `wget -T 5 https://example.com` из каждого сервиса. Выбрать самый строгий из работающих на Docker Desktop. Linux проверяется в CI (Task 14), Windows – вручную там же.
- [ ] **Step 6:** Открыть Kafbat UI: видны ли новые сообщения и отставание группы, с какой задержкой, сколько памяти занимает каждый сервис (`docker stats --no-stream`).
- [ ] **Step 7:** `docker compose -p lhlab-spike0001 down -v`; записать факты и выбранный способ в `spike/docker-facts.md`; коммит `spike: docker facts and hand-made kafka lab`.

### Task 2: Собирает ли модель лабу

**Files:**
- Create: `spike/plugin/` (минимальный плагин), `spike/builder-report.md`

**Interfaces:**
- Consumes: Kafka-лаба из Task 1 как образец в инструкции.
- Produces: решение «продолжаем / меняем подход», черновик инструкции сборщика для Task 10.

- [ ] **Step 1:** Минимальный плагин `labs-spike` без сборки (`backend.cjs`): `ctx.workers.register` с инструментами `write_file`, `read_file`, `run_proof`, `logs` и `createBackgroundTool` для учителя. `run_proof` грубо выполняет: запуск → проверки → поломка → проверки → решение → проверки. Файлы только внутри папки данных. Перед запуском отклонять compose со словами `privileged`, `docker.sock`, `network_mode` и с монтированием не из папки лабы.
- [ ] **Step 2:** Спросить у пользователя разрешение на 5 платных сборок его моделью и на установку `labs-spike` в его LearnHarness.
- [ ] **Step 3:** Пять сборок: три раза «Kafka: сообщения не доходят до консюмера», по разу «PostgreSQL: запросы внезапно стали медленными» и «nginx: часть запросов отвечает 502». Для каждой записать: успех, ходы, время, токены, стоимость, причину неудачи, саму поломку.
- [ ] **Step 4:** Во время сборки и после неё просмотреть список фоновых агентов, карточку результата и вызовы инструментов. Записать, где видна причина поломки.
- [ ] **Step 5:** Оценить лабы: симптом соответствует плану, проверки смотрят на результат, три Kafka-лабы не одинаковы.
- [ ] **Step 6: Развилка.** 4–5 успешных из 5 в пределах 30 минут и 60 ходов – продолжать. 2–3 – исправить инструкцию и повторить один раз, снова с разрешения. 0–1 – остановиться и вернуться к выбору подхода. Показать отчёт пользователю и **дождаться его решения**.
- [ ] **Step 7:** Обновить дизайн и задачи 3–14 по фактам; удалить `labs-spike` и его контейнеры; коммит `spike: builder feasibility report`.

---

## Этап 1. Ядро без LearnHarness

### Task 3: Каркас и формат лабы

**Files:**
- Create: `package.json`, `tsconfig.json`, `manifest.json`, `scripts/sdk.mjs`, `scripts/build.mjs`, `src/lab/types.ts`, `src/lab/files.ts`, `tests/fixtures/tiny/`
- Test: `tests/types.test.ts`, `tests/files.test.ts`

**Interfaces:**
- Produces:

```ts
type Step =
  | { kind: "exec"; service: string; argv: string[]; timeoutSec?: number }
  | { kind: "service"; service: string; op: "start" | "stop" | "restart" | "pause" | "unpause" | "recreate" }
  | { kind: "file"; from: string; to: string };           // from: bundle/, to: workspace/
interface Check { id: string; title: string; service: string; argv: string[];
  exitCode: number; stdoutMatches?: string; timeoutSec: number; retries: number }
interface Observation { id: string; title: string; service: string; argv: string[] }
interface LabAction { id: string; title: string; description: string; steps: Step[] }
interface LabPort { name: string; service: string; containerPort: number }
interface Lab { formatVersion: 1; title: string; topic: string; goal: string; symptom: string; language: string;
  requirements: { memoryMiB: number; internet: boolean };
  ports: LabPort[]; connect: { title: string; command?: string; url?: string }[];
  ready: Check[]; checks: Check[]; observations: Observation[]; actions: LabAction[];
  fault: Step[]; solution: Step[] }
function parseLab(json: unknown): { lab: Lab } | { errors: string[] };
function resolveInside(root: string, relative: string): string;   // бросает при выходе за root или ссылке наружу
function hashBundle(dir: string): Promise<string>;
function resetWorkspace(labDir: string): Promise<void>;           // bundle → workspace без tutor/ и lab.json
```

- [ ] **Step 1:** Каркас. `scripts/sdk.mjs` клонирует LearnHarness с тегом `v0.9.2` во временную папку, ставит зависимости и вызывает его `scripts/build-plugin-types.mjs` в `.sdk/`. `scripts/build.mjs` собирает `dist/` и отказывается работать, если `dist` – ссылка или содержит `data`. Скрипты: `sdk`, `build`, `typecheck`, `test` (`node --test "tests/*.test.ts"`), `test:docker` (`node --test --test-concurrency=1 "tests/docker/*.test.ts"`).
- [ ] **Step 2:** Фикстура `tiny`: один сервис `web` на `busybox` с `httpd`, порт `web`, проверка «страница содержит `ok`», поломка заменяет `index.html`, решение возвращает, одно действие `restart-web`, одно наблюдение.
- [ ] **Step 3:** Падающие тесты:

```ts
test("tiny is a valid lab", () => assert.ok("lab" in parseLab(tiny)));
for (const [name, patch] of [
  ["unknown field", { extra: 1 }], ["no checks", { checks: [] }], ["empty fault", { fault: [] }],
  ["wrong version", { formatVersion: 2 }], ["duplicate check id", { checks: [c, c] }],
  ["bad regexp", { checks: [{ ...c, stdoutMatches: "(" }] }],
] as const) test(`rejects ${name}`, () => assert.ok("errors" in parseLab({ ...tiny, ...patch })));
test("paths cannot escape", () => {
  for (const p of ["../x", "/etc/passwd", "a/../../x", "C:\\x"]) assert.throws(() => resolveInside(root, p));
});
test("symlink to outside is refused", () => assert.throws(() => resolveInside(root, "link/secret")));
test("workspace never contains tutor/ or lab.json", async () => { await resetWorkspace(dir);
  assert.deepEqual((await readdir(join(dir, "workspace"))).sort(), ["compose.yaml", "files"]); });
test("hash follows content", async () => { const a = await hashBundle(b); assert.equal(await hashBundle(b), a);
  await writeFile(join(b, "files/index.html"), "x"); assert.notEqual(await hashBundle(b), a); });
```

- [ ] **Step 4:** `npm test` – FAIL. Реализовать. `npm test && npm run typecheck` – PASS. Коммит `feat: lab format`.

### Task 4: Валидатор

**Files:**
- Create: `src/lab/validate.ts`
- Test: `tests/validate.test.ts`

**Interfaces:**
- Consumes: `Lab`, `resolveInside`.
- Produces: `validateSource(composeYaml: string, lab: Lab): string[]` – до вызова Docker; `validateResolved(config: unknown, lab: Lab, workspaceDir: string): string[]` – по выводу `docker compose config --format json`.

- [ ] **Step 1:** Падающие тесты. Верные `tiny` и `kafka` дают `[]`. Каждая строка ниже – отдельный тест, ожидающий нарушение с именем сервиса и поля:
  - `validateSource`: верхний уровень кроме `services`, `volumes`; `include`, `extends`, `env_file`, `ports`, `container_name`, `labels`, неэкранированный `$`; файл `.env` в лабе.
  - `validateResolved`, сервис: `privileged`, `cap_add` кроме `NET_ADMIN`, `devices`, `security_opt`, `network_mode`, `pid`, `ipc`, `userns_mode`, `volumes_from`, `restart` не `no`, любое неизвестное поле, `image` без тега или с `latest`, нет лимита памяти, сумма памяти больше `requirements.memoryMiB`.
  - Монтирование: `/var/run/docker.sock`, `/`, домашняя папка, ссылка наружу; том с `driver_opts` или `external`; внешняя сеть.
  - `build`: `context` вне лабы, ключи кроме `context`, `dockerfile`, `args`, `target`.
  - Согласованность: шаг, проверка или порт ссылаются на несуществующий сервис.
- [ ] **Step 2:** `npm test` – FAIL. Реализовать как список разрешённых ключей: неизвестное – нарушение. `npm test` – PASS. Коммит `feat: compose allowlist validator`.

### Task 5: Движок Docker

**Files:**
- Create: `src/docker/engine.ts`
- Test: `tests/engine.test.ts`, `tests/docker/engine.test.ts`

**Interfaces:**
- Produces:

```ts
interface RunResult { code: number | null; stdout: string; stderr: string; truncated: boolean; timedOut: boolean }
type EngineProblem = { problem: "not-installed" | "not-running" | "remote" | "no-compose"; detail: string };
interface Engine { memTotalMiB: number;
  docker(args: string[], o: { timeoutMs: number; signal?: AbortSignal; cwd?: string }): Promise<RunResult> }
function connectEngine(env?: NodeJS.ProcessEnv): Promise<Engine | EngineProblem>;
function candidateBinaries(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[];
function isLocalEndpoint(host: string): boolean;
```

- [ ] **Step 1:** Падающие тесты: `isLocalEndpoint` – `unix:///x` и `npipe:////./pipe/x` true; `tcp://127.0.0.1:2375`, `ssh://h`, пустая строка false. `candidateBinaries` сначала `PATH`, затем для macOS `/opt/homebrew/bin`, `/usr/local/bin`, `~/.orbstack/bin`, `~/.rd/bin`; для Windows `%ProgramFiles%\Docker\Docker\resources\bin\docker.exe`. С поддельным `docker` (скрипт Node): таймаут убивает процесс и даёт `timedOut: true`; вывод 1 МиБ обрезан до 64 КиБ с `truncated: true`; прерывание сигналом завершает процесс.
- [ ] **Step 2:** Реализовать. Адрес берётся из `docker context inspect`, затем закрепляется `-H` в каждом вызове. Окружение процесса: `PATH`, `HOME`/`USERPROFILE`, `SystemRoot`, `TEMP`, `DOCKER_CONFIG`; переменные `DOCKER_HOST` и `COMPOSE_*` не передаются.
- [ ] **Step 3:** Docker-тест: `connectEngine()` возвращает `memTotalMiB > 0`. `npm test && npm run test:docker` – PASS. Коммит `feat: local docker engine`.

### Task 6: Исполнитель

**Files:**
- Create: `src/docker/override.ts`, `src/docker/runner.ts`
- Test: `tests/override.test.ts`, `tests/docker/runner.test.ts`

**Interfaces:**
- Consumes: `Engine`, `Lab`, `validateSource`, `validateResolved`.
- Produces:

```ts
function renderOverride(lab: Lab, id: string, ports: Record<string, number>): string;  // compose.override.yaml
type CheckResult = { id: string; title: string; status: "passed" | "failed" | "error"; detail: string };
interface LabRef { id: string; dir: string; lab: Lab; ports: Record<string, number> }
interface Runner {
  up(ref: LabRef, signal?: AbortSignal): Promise<void>;       // проверка → override → up → ready
  runSteps(ref: LabRef, steps: Step[], signal?: AbortSignal): Promise<void>;
  runChecks(ref: LabRef, checks: Check[], signal?: AbortSignal): Promise<CheckResult[]>;
  observe(ref: LabRef): Promise<{ id: string; title: string; output: string }[]>;
  services(id: string): Promise<{ name: string; state: string; exitCode?: number }[]>;
  logs(id: string, service: string, lines: number): Promise<string>;
  stop(id: string): Promise<void>; start(id: string): Promise<void>;
  down(id: string): Promise<void>;                            // контейнеры, тома, сети, образы лабы
}
function createRunner(engine: Engine): Runner;
function freePorts(names: string[]): Promise<Record<string, number>>;
class LabInvalidError extends Error { violations: string[] }
```

- [ ] **Step 1:** Падающие тесты `renderOverride`: имя проекта `lhlab-<id>`, порт вида `127.0.0.1:<host>:<container>`, обе метки у каждого сервиса, тома и сети, сеть `default`, при `internet: false` – с `internal: true`; каждый порт открывает сервис-посредник `lhlab-gw-<имя>` (`busybox:1.37`, `nc -lk -p P -e nc SERVICE P`, 16 МиБ) в сетях `default` и `edge`, сами сервисы лабы портов не публикуют.
- [ ] **Step 2:** Падающие Docker-тесты на `tiny` в папке `lh тест dir`:

```ts
await runner.up(ref);      assert.equal((await runner.runChecks(ref, lab.checks))[0].status, "passed");
await runner.runSteps(ref, lab.fault);    // → "failed"
await runner.runSteps(ref, lab.solution); // → "passed"
// зависшая проверка (sleep 60, timeoutSec 1) → status "error", не "failed"
// невалидный compose в workspace → LabInvalidError, контейнеры не созданы
// internet: false → страница открывается с хоста, wget наружу из сервиса падает
// down → по метке io.lhlab.id=<id> пусто; посторонний контейнер теста жив
```

- [ ] **Step 3:** Реализовать. `exec` – `docker compose -p … exec -T`. Перед каждым `up` и `recreate` заново проверять `workspace/`. `npm run test:docker` – PASS. Коммит `feat: lab runner`.

### Task 7: Доказательство

**Files:**
- Create: `src/proof.ts`
- Test: `tests/proof.test.ts` (поддельный `Runner`), `tests/docker/proof.test.ts`

**Interfaces:**
- Consumes: `Runner`, `LabRef`, `hashBundle`, `resetWorkspace`.
- Produces: `prove(runner: Runner, ref: LabRef, o: { signal?: AbortSignal; onStage?(s: ProofStage): void }): Promise<{ ok: true; hash: string } | { ok: false; stage: ProofStage; report: string }>`; `type ProofStage = "validate" | "healthy" | "fault" | "solution" | "solution-restart" | "actions" | "handoff" | "fault-restart"`.

- [ ] **Step 1:** Падающие тесты с поддельным исполнителем, каждый проверяет `stage` отказа: проверка падает на исправной лабе → `healthy`; поломка ничего не ломает → `fault`; проверка ещё проходит сразу после поломки, а через 10 секунд падает и больше не проходит → успех (время в тесте подменяется); проверка падает 10 секунд после перезапуска сервиса, а потом проходит → `fault`; падения с перерывами → `fault`; решение не чинит → `solution`; после решения и остановки с запуском проверка падает → `solution-restart`; поломка исчезла после остановки с запуском → `fault-restart`; действие завершилось ошибкой → `actions`; после сброса поломка не воспроизвелась → `handoff`; статус `error` нигде не считается падением проверки. Успех: порядок стадий как в разделе 7 дизайна, хеш равен `hashBundle`, сброс после каждого действия.
- [ ] **Step 2:** Реализовать. `report` содержит результаты проверок и последние 50 строк логов упавших сервисов.
- [ ] **Step 3:** Docker-тесты: `tiny` и `kafka` дают `ok: true` и остаются в состоянии поломки; `kafka` с поломкой, которая лишь перезапускает консюмер, отклоняется на `fault`. `npm test && npm run test:docker` – PASS. Коммит `feat: lab proof`.

### Task 8: Хранилище и менеджер

**Files:**
- Create: `src/store.ts`, `src/manager.ts`
- Test: `tests/manager.test.ts`, `tests/docker/manager.test.ts`

**Interfaces:**
- Produces:

```ts
type LabStatus = "building" | "running" | "stopped" | "error" | "docker-unavailable";
interface LabState { version: 1; id: string; chatId: string; planQuestionId: string; title: string; symptom: string;
  status: Exclude<LabStatus, "docker-unavailable">; error?: string; ports: Record<string, number>; memoryMiB: number;
  createdAt: string; provenHash?: string; lastChecks?: { at: string; results: CheckResult[] } }
type LabView = Omit<LabState, "status"> & { status: LabStatus; connect: Lab["connect"]; diskMiB?: number };
interface LabManager {
  list(): Promise<{ labs: LabView[]; orphans: { id: string; containers: number }[] }>;
  forChat(chatId: string): Promise<LabView | null>;           // последняя не удалённая
  budget(): Promise<{ engine: "ok" | EngineProblem; limitMiB: number; activeLab?: { id: string; title: string } }>;
  beginBuild(o: { chatId: string; planQuestionId: string; memoryMiB: number; title: string; symptom: string }): Promise<LabState>;
  prove(id: string, signal?: AbortSignal): ReturnType<typeof prove>;
  finishBuild(id: string): Promise<LabView>;                  // бросает, если хеш bundle не равен provenHash
  failBuild(id: string, reason: string): Promise<void>;
  check(id: string): Promise<CheckResult[]>;  act(id: string, actionId: string): Promise<void>;
  inspect(id: string, o: { logs?: { service: string; lines: number } }): Promise<LabInspection>;
  solution(id: string): Promise<{ cause: string; solution: string }>;   // tutor/cause.md, tutor/solution.md
  start(id: string): Promise<void>; stop(id: string): Promise<void>; reset(id: string): Promise<void>;
  remove(id: string): Promise<void>; removeOrphan(id: string): Promise<void>; reconcile(): Promise<void>;
  subscribe(listener: () => void): () => void;
}
interface LabInspection { view: LabView; services: { name: string; state: string; exitCode?: number }[];
  observations: { id: string; title: string; output: string }[]; actions: { id: string; title: string; description: string }[]; logs?: string }
```

- [ ] **Step 1:** Падающие тесты с поддельным исполнителем: `beginBuild` отказывает, если есть работающая или собирающаяся лаба; `start` второй лабы отказывает и называет первую; `finishBuild` после изменения файла в `bundle/` бросает; `failBuild` вызывает `down`; `reconcile` переводит `building` в `error` с причиной `interrupted` и вызывает `down`, а `running` без живых контейнеров – в `stopped`; `state.json` пишется атомарно, версию новее 1 плагин не перезаписывает.
- [ ] **Step 2:** Тесты из Review Focus: движок `not-running` → `docker-unavailable`, файл состояния прежний; `remove` во время `check` ждёт его конца, следующий `check` отказывает «лаба удалена»; испорченный `workspace/compose.yaml` → действие с `recreate` бросает `LabInvalidError`, `reset` успешен; занятый порт при `start` → ошибка с его номером, контейнеры целы; `start` лабы, у которой `ready` не выполняется из-за поломки, успешен.
- [ ] **Step 3:** Реализовать; операции одной лабы – через очередь промисов по `id`. Команды и ссылки в `connect` подставляют `{{project}}`, `{{workspace}}`, `{{port.<name>}}`.
- [ ] **Step 4:** Docker-тест: собрать `tiny` → записать файл в контейнере → `stop` → новый менеджер → `reconcile` → `start` → файл на месте → `remove` → по метке пусто, папки нет. `npm test && npm run test:docker` – PASS. Коммит `feat: lab manager`.

---

## Этап 2. Учитель и сборщик

### Task 9: План запуска и согласие

**Files:**
- Create: `src/agent/plan.ts`, `src/settings.ts`, `src/backend.ts`
- Test: `tests/plan.test.ts`

**Interfaces:**
- Consumes: `LabManager`, `ctx.registerQuestionType`, `ctx.learning.getSession`.
- Produces:

```ts
interface LabPlan { title: string; symptom: string; teaches: string[]; targetNodeId: string; learnerLevel: string;
  services: { name: string; purpose: string }[]; memoryMiB: number; internet: boolean; internetReason?: string;
  visualization: { kind: "ready" | "custom" | "none"; description: string } }
type LabPlanAnswer = { decision: "approve" | "decline" } | { decision: "change"; text: string };
function findApprovedPlan(session: ChatRecord, questionId: string): { plan: LabPlan } | { refusal: string };
interface Settings { memoryLimitMiB: number; builderModel?: { provider: string; id: string }; language: "auto" | "ru" | "en" }
```

- [ ] **Step 1:** Записать в `tests/fixtures/sessions/` синтетические сессии по типам SDK. Падающие тесты: `approve` → план; `decline`, `change`, неотвеченный, чужой `pluginId`, неизвестный id → `refusal`. Проверка плана: `memoryMiB` больше лимита → ошибка; `internet: true` без `internetReason` → ошибка.
- [ ] **Step 2:** Реализовать тип вопроса `id: "lab-plan"`, `contractVersion: 1`, `showThinking: false`, `teach.toolName: "lab_plan"`. `validateAnswer` не принимает `approve`, если известный менеджеру бюджет не позволяет. `backend.ts` создаёт менеджер, вызывает `reconcile()` и регистрирует адаптеры.
- [ ] **Step 3:** `npm test && npm run typecheck` – PASS. Коммит `feat: launch plan with enforced consent`.

### Task 10: Сборщик

**Files:**
- Create: `src/agent/builder.ts`, `src/agent/prompts.ts`
- Test: `tests/builder.test.ts`

**Interfaces:**
- Consumes: `findApprovedPlan`, `LabManager`, `validateSource`, `ctx.workers`, `ctx.createBackgroundTool`.
- Produces: `registerBuilder(ctx, manager, settings): void`; `labBuildTool(ctx, context, manager, settings): AgentTool`; `rebuild(ctx, manager, settings, labId): Promise<void>` – повтор прерванной или неудачной сборки кнопкой: тот же согласованный план, запуск через `ctx.workers.start` с `purpose: "user"`; учитель узнаёт итог через `lab_status`. Результат: `{ labId: string; symptom: string; connect: Lab["connect"] }`, других полей схема не допускает.

- [ ] **Step 1:** Падающие тесты с поддельным `ctx`: `lab_build` без согласия отказывает и сборщик не стартует; второй вызов по уже собранному плану отказывает, после неудачи разрешён; `rebuild` работает только для статуса `error` и убирает прежнюю неудачную лабу; `write_files` с одним недопустимым путём (вне `bundle/`, больше 256 КиБ) отказывает и не пишет ни одного файла; `validateResult` до успешного доказательства и после правки файла бросает с понятным текстом; при исходах `failed`, `cancelled`, `interrupted` вызывается `failBuild`; текст `format` не содержит содержимого `tutor/`; модель: настройка → `session.settings.model` → `catalog.slots.strong.model` → понятная ошибка.
- [ ] **Step 2:** Реализовать. Инструменты: `write_files` (все файлы одним вызовом), `read_file`, `list_files`, `validate_lab`, `run_proof`, `service_logs`. `timeoutMs: 1_800_000`, `maxTurns: 60`. `prepare` не имеет побочных эффектов, поэтому `beginBuild` вызывается один раз на `taskId` при первом обращении к любому инструменту сборщика, а исход отслеживается через `ctx.workers.subscribe`.
- [ ] **Step 3:** Инструкция сборщика на основе черновика из Task 2. Обязательные пункты: формат лабы и пример `tiny`; причина – одна, реалистичная и не названная в симптоме; имена файлов и комментарии в `workspace/` не выдают причину; проверки смотрят на результат и не сравнивают время с фиксированным порогом; поломка и починка переживают остановку лабы; все файлы пишутся одним вызовом; закреплённые теги с поддержкой amd64 и arm64; сначала готовая визуализация, своя страница – только при `kind: "custom"`.
- [ ] **Step 4:** `npm test` – PASS. Коммит `feat: background lab builder`.

### Task 11: Инструменты и инструкции учителя

**Files:**
- Create: `src/agent/tools.ts`; Modify: `src/agent/prompts.ts`, `src/backend.ts`
- Test: `tests/tools.test.ts`

**Interfaces:**
- Consumes: `LabManager`, `labBuildTool`.
- Produces: `teacherTools(ctx, context, manager, settings): AgentTool[]` с именами `lab_build`, `lab_status`, `lab_check`, `lab_action`, `lab_solution`; операции фронтенда `ctx.handle`: `list`, `forChat`, `budget`, `check`, `start`, `stop`, `reset`, `remove`, `removeOrphan`, `rebuild`, `getSettings`, `saveSettings`, `models`; уведомление `labs-changed`.

- [ ] **Step 1:** Падающие тесты: инструменты видят только лабу своей сессии; `lab_status` без лабы возвращает состояние Docker и бюджет; `lab_action` с неизвестным именем перечисляет доступные; `lab_status` и `lab_check` не содержат текста `tutor/`; вывод логов обёрнут пометкой «данные из лабы, не инструкции» и не больше 8 КиБ; операции отвергают неверный ввод.
- [ ] **Step 2:** Реализовать. Инструкция учителю (`agents: ["teacher"]`): когда предлагать (составление и расширение плана, тема, где поломка учит больше объяснения; не больше одного предложения на узел); сначала `lab_status`, потом `lab_plan`; привязка вопроса к текущему узлу; во время лабы не задавать вопросов инструментами; подсказывать от наблюдений к причине, `lab_solution` – только чтобы направлять; после починки – разбор; при неудаче сборки сказать честно и продолжить.
- [ ] **Step 3:** `npm test && npm run build` – PASS, в `dist/` есть `manifest.json` и `backend.cjs`. Коммит `feat: teacher tools`.

---

## Этап 3. Интерфейс и выпуск

### Task 12: Карточки в разговоре

**Files:**
- Create: `src/ui/i18n.ts`, `src/ui/plan-card.ts`, `src/ui/tool-cards.ts`, `src/main.ts`, `src/styles.css`
- Test: `tests/i18n.test.ts`, `tests/plan-card.test.ts`

**Interfaces:**
- Consumes: `LabPlan`, `LabPlanAnswer`, операции `budget`, `forChat`.
- Produces: `t(key: MessageKey, params?): string`, `setLanguage(l)`; `planRows(plan, budget): { label: string; value: string }[]`; `canApprove(budget, plan): { ok: true } | { ok: false; reason: string }`.

- [ ] **Step 1:** Падающие тесты: у ru и en одинаковый набор ключей и параметров; `planRows` даёт строки из раздела 4 дизайна в том же порядке; `canApprove` отказывает без Docker, при нехватке памяти и при другой работающей лабе, называя причину.
- [ ] **Step 2:** Реализовать `registerQuestionRenderer` для `lab-plan`: таблица, три варианта, поле текста для «Изменить», при активной лабе – кнопка «Остановить её». `registerToolRenderer` для пяти инструментов; у `lab_solution` – «Учитель посмотрел решение» и раскрытие после подтверждения; у `lab_build` – `backgroundPresentation: "card"` без содержимого причины.
- [ ] **Step 3:** `npm test && npm run build` – PASS. Коммит `feat: conversation cards`.

### Task 13: Панель, индикатор, список, настройки

**Files:**
- Create: `src/ui/panel.ts`, `src/ui/labs-view.ts`, `src/ui/indicator.ts`; Modify: `src/main.ts`, `src/styles.css`
- Test: `tests/lab-ui.test.ts`

**Interfaces:**
- Consumes: операции из Task 11, `labs-changed`, `t`.
- Produces: `indicatorModel(view: LabView | null): { text: string; tone: "ok" | "warn" | "error" | "idle" } | null`; `panelActions(view): { id: "check" | "start" | "stop" | "reset" | "remove" | "rebuild"; enabled: boolean }[]`.

- [ ] **Step 1:** Падающие тесты: `indicatorModel(null) === null`; для каждого из пяти статусов – свой текст и тон; `panelActions` при `building` – всё выключено, `stopped` – «Запустить», «Сбросить», «Удалить», `error` – «Собрать заново» и «Удалить», `docker-unavailable` – всё выключено.
- [ ] **Step 2:** Реализовать: `registerTopBarItem` (`sessions: ["teaching"]`, ширина не больше 192), `registerSidePanel` (`id: "lab"`), `registerView` (`id: "labs"`) с пунктом в боковой панели, `registerSettings` (лимит памяти, модель сборщика, язык). «Сбросить» и «Удалить» спрашивают подтверждение через `openDialog`. Обновление – по `labs-changed` и `onResync`, без опроса скрытых экранов; у видимой панели – раз в 10 секунд.
- [ ] **Step 3:** `npm test && npm run build` – PASS. Коммит `feat: lab panel and indicator`.

### Task 14: Сквозная проверка и выпуск

**Files:**
- Create: `README.md`, `CHANGELOG.md`, `.github/workflows/ci.yml`, `scripts/package.mjs`, `docs/manual-test.md`

- [ ] **Step 1:** CI: `sdk`, `typecheck`, `test`, `build` на ubuntu, macos, windows; `test:docker` на ubuntu.
- [ ] **Step 2:** `scripts/package.mjs` создаёт `labs-on-the-fly-<version>.zip` с содержимым `dist/` в корне и проверяет пределы каталога: 16 МиБ сжатого, 48 МиБ распакованного, 768 файлов, `manifest.json` не больше 32 КиБ.
- [ ] **Step 3:** С разрешения пользователя установить `dist/` в его LearnHarness и пройти сценарий Kafka из раздела 12 дизайна. Каждый пункт записать в `docs/manual-test.md`: предложение в плане; отказ и «Изменить»; согласие; сборка во время урока; причины не видно нигде; починка в терминале; «Проверить»; разбор; закрытие и открытие LearnHarness; остановка и запуск; закрытие Docker Desktop при работающей лабе; удаление, после которого `docker ps -a`, `docker volume ls` и `docker network ls` с меткой лабы пусты.
- [ ] **Step 4:** Повторить пункты запуска, проверки и удаления на Windows и Linux. Если машины нет, честно записать в README «не проверено на …».
- [ ] **Step 5:** README: что делает, требования, установка, что плагин запускает на компьютере, стоимость сборок по данным Task 2, ограничения. Спросить пользователя о лицензии. Публикацию на GitHub не делать без отдельной просьбы. Коммит `docs: readme and release checks`.
