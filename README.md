# LearnHarness Labs Plugin
99,9% vibecoded. idgaf.

**English** | [Русский](README_ru.md)

<img width="1280" alt="A lesson on nginx with the lab panel" src="docs/image.png" />


A plugin for [LearnHarness](https://github.com/amosblomqvist/learnharness). During a lesson on an IT topic, the tutor offers you a lab: a real environment in Docker on your computer with something broken in it. You repair it in your own terminal while the tutor looks at its state and gives hints. Mainly conceived as a troubleshooting playground for operational folks (devops, DBA and such)

A separate agent invents the fault and builds the lab for your topic and level. Before you get the lab, the plugin proves that it breaks and can be repaired.

## How it works

1. The tutor shows a launch plan: what the lab teaches, which services it runs and how much memory it needs. Nothing starts without your consent.
2. The agent builds the lab in the background while the lesson goes on.
3. The panel on the right shows the symptom, links, commands and the buttons "Check", "Stop", "Reset" and "Delete".
4. You repair the lab, and the tutor helps with guiding questions. "Check" shows whether the symptom is gone.

A lab is kept until you delete it. All labs are listed under "Labs" in the sidebar.

## Requirements

- LearnHarness 0.9.2 or newer.
- Docker Desktop or Docker Engine with Compose v2 on the same computer. Remote Docker is not supported.
- Up to 4 GiB of memory per lab by default. You can change the limit in the plugin settings.
- A model configured in LearnHarness. By default, labs are built by the model of the lesson.

## What the plugin runs on your computer

- Containers, volumes and networks named `lhlab-<id>…`. It does not touch other containers.
- The Compose file is written by a model, so it is checked against an allowlist: no `privileged`, no Docker socket, no folders outside the lab, and a memory limit for every service.
- Ports are opened on `127.0.0.1` only. Running services have no internet access unless the launch plan says otherwise.
- Images are downloaded from public registries, and image builds have internet access. Shared images that were downloaded stay after a lab is deleted.

Containers are not a virtual machine: the plugin restricts the lab, but it does run code written by a model.

## What it costs

Measured with `claude-code:opus` and Docker Desktop on macOS. There are few measurements: one build per lab.

| Lab | Time | Turns | Output tokens |
| --- | --- | --- | --- |
| PostgreSQL | 3 min 17 s | 3 | 13k |
| Kafka | 14 min 27 s | 5 | 14k |
| RabbitMQ | 5 min 41 s | 3 | 13k |

RabbitMQ was built with the current version, PostgreSQL and Kafka with a preliminary one. The current, stricter check later rejected the Kafka lab from the table: its fault disappeared after a stop.

Each proof takes 2–4 minutes of that time. A build is limited to 30 minutes and 60 turns.

## Limitations

- Only one lab can be running or being built at a time.
- Learning sessions only, not practice.
- You can peek at the cause of the fault, because the lab files are on your disk. The plugin protects you from accidental spoilers.
- `docker compose` reads `compose.yaml` from the current folder. If a command from the panel complains about an unrelated file, run it from a folder that has no such file.
- Lessons in the app are tested only on macOS with Docker Desktop. On Linux, only the automated tests with Docker have been run. **Not tested** with Docker on Windows.

## Installation

1. Download `labs-on-the-fly-<version>.zip` from the [latest release](https://github.com/Heartlessguy/learnharness-lab-plugin/releases/latest).
2. Unpack it into `plugins/labs-on-the-fly/dist/` inside the LearnHarness data folder. On macOS that is `~/Library/Application Support/LearnHarness/data/`.
3. Restart the app and enable "Labs on the fly" in the plugin settings.

To update, replace only `dist/`: your labs are in the `data/` folder next to it.

To build the plugin yourself, run this and use the contents of `dist/`:

```bash
npm ci && npm run build
```

## Development

| Command | What it does |
| --- | --- |
| `npm run sdk` | downloads the plugin API types needed for `typecheck` |
| `npm run typecheck` | checks types |
| `npm test` | tests without Docker |
| `npm run test:docker` | tests with real Docker, about 4 minutes |
| `npm run package` | builds the release zip |

Design: [docs/superpowers/specs](docs/superpowers/specs/2026-12-24-learnharness-labs-design.md) (in Russian). Manual checks before a release: [docs/manual-test.md](docs/manual-test.md) (in Russian).

## License

Copyright (C) 2026 Alex Kruddinger. [AGPL-3.0-only](LICENSE), the same license as LearnHarness. The build includes the license texts of the bundled libraries in `THIRD-PARTY-LICENSES.txt`.
