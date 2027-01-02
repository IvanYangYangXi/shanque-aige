<p align="center"><img src="brand/shanque-128.png" width="76" alt="Shanque"></p>
<h1 align="center">Shanque · AI Game Editor</h1>
<p align="center"><a href="README.md">简体中文</a> · <strong>English</strong></p>

**Build 2D and 3D games alongside your AI coding agent.** Lay out a level in the viewport, write gameplay in TypeScript, then ask your agent to tune a parameter and playtest it through MCP. You can use the editor on its own or connect the agent and model you already use.

[Run the demo](#start) · [Reproduce the experiment](#experiment) · [Connect an agent](#agent) · [Source](packages/) · [Report an issue](https://github.com/IvanYangYangXi/shanque-aige/issues)

![Sky Hop paused mid-jump in Shanque, with the player’s sprite properties on the right and level assets below](docs/images/sky-hop-en.png)

**Does a higher jump earn you more coins?** We raised the player's jump speed from 14 to 16 and ran the same bot 20 times at each setting. It cleared the level every time, but collected one fewer coin per run with the higher jump. [Read the gameplay code](templates/platformer-2d/scripts/game.ts) · [Inspect the bot](templates/platformer-2d/scripts/bot.ts)

<a id="start"></a>
## Play your first level

You'll need Git, Node.js 24+ and pnpm 12.29.0. The commands create a project alongside the repository. You can play without an AI account.

```sh
git clone https://github.com/IvanYangYangXi/shanque-aige.git
cd shanque-aige
pnpm install --frozen-lockfile
pnpm build
node packages/cli/dist/aige.mjs new sky-hop --dir ../Projects --template platformer-2d --display-name "Sky Hop"
node packages/cli/dist/aige.mjs open ../Projects/sky-hop --browser
```

Click **EN** in the top toolbar, then click **▶ Play** or press **Ctrl+P**. Move with **A / D**, hold **Space** to jump higher and press **R** to restart. Stop the game and select `Player` in the Outliner to inspect its components.

**Language switch**　Use **EN / 中文** in the Hub, editor or Robotics Lab. Playtests and simulations keep running, and project names and in-game text stay in their original language.

<a id="experiment"></a>
## Reproduce the jump experiment

1. Run the command below from the repository root. It calls `sim_run` over local MCP without a chat client.
2. In **Tables → tuning**, change `jumpSpeed` in the `default` row from `14` to `16`. Confirm the edit and save.
3. Run the same command again. Compare `summary.outcomes` and `summary.totals.coins.mean`. To find the missed coin, pause a playtest and step through the jump.

```sh
node tools/mcp-call.mjs --project ../Projects/sky-hop sim_run '{"runs":20,"duration":90,"bot":{"name":"runner"},"wait_ms":30000}'
```

| Jump speed | Level clears | Mean coins | Mean jumps |
| --- | ---: | ---: | ---: |
| 14 (default) | 20 / 20 | 13 | 7 |
| 16 | 20 / 20 | 12 | 7 |

These results come from a local regression test with the bundled level and a fixed bot strategy. All 20 runs at each setting produced identical counts. Human players may take different routes.

<a id="agent"></a>
## Hand the next experiment to your agent

Run `node tools/mcp-install.mjs print --hub` and merge the output into a local stdio MCP client. Append `--format toml` for TOML or `--format vscode` for VS Code. [Connection guide in Chinese](docs/08-Agent接入与创作流程.md)

The MCP server supplies the engine's skills directly. Ask the agent to review your game, or copy a task from Help → AI Skills. After upgrading an existing connection, restart the server and refresh the tools. No separate skill installation is required.

> Open sky-hop. Keep the level and bot script unchanged. Test jumpSpeed at 14, 15 and 16 for 20 runs each. Compare the clear rate and mean coins in a table, then restore the original value.

To preview a web build, run `node packages/cli/dist/aige.mjs build web ../Projects/sky-hop --serve` and open the local URL printed in your terminal. The exported files live in the project's `build/web/` directory.

## Pick another starting point

| What you want to build | Where to start |
| --- | --- |
| Tune enemy waves and compare turrets | [Tower defense](templates/tower-defense/) · [Gameplay modules](modules/) |
| Build a 3D world and animate a camera | [Blank 3D](templates/blank-3d/) · [Third-person demo](examples/third-person-demo/) · [Action roguelike](templates/roguelike-hades/) |
| Add accounts, cloud saves and leaderboards | [Farm game](templates/farm-3d/) · [Shanque Cloud](packages/shanque-cloud/) |
| Extend the editor or engine | [React editor](packages/editor-ui/src/) · [Runtime](packages/runtime/src/) · [Plugin guide](docs/runtime-plugins.md) |
| Experiment with physics and control systems | [MuJoCo Robotics Lab](docs/机器人实验室.md) |

## Help improve Shanque

**Star this repository ⭐ to find it again when you're ready to test your own game.** If you try a template, [open an issue](https://github.com/IvanYangYangXi/shanque-aige/issues) with the change you made, the result you expected and what happened.

Contributions to [English UI coverage](docs/i18n.md), examples and regression tests are welcome. Read [AGENTS.md](AGENTS.md) and the [branch guide](docs/git-release.md) before contributing. Run `pnpm build` and `pnpm check` before submitting changes.

Most technical documentation is currently in Chinese. [Hub](docs/hub.md) · [Architecture](docs/02-总体架构.md) · [MCP tools](docs/07-MCP接口.md) · [Development notes and history](docs/development-notes.md)
