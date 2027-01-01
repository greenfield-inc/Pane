# Config File Detection

Pane automatically detects workspace configuration files at your repository root and uses them to provide default scripts for session setup, the Play button, and cleanup on archive. This lets teams share workspace configuration via git — commit the file, push, and every teammate gets the same setup.

## Supported Files

Pane checks for these files in priority order. The first file found with at least one script defined wins:

| Priority | File | Format | Origin |
|----------|------|--------|--------|
| 1 | `pane.json` | JSON | Pane's native format |
| 2 | `conductor.json` | JSON | [Conductor.build](https://conductor.build) |
| 3 | `.gitpod.yml` | YAML | [Gitpod](https://gitpod.io) |
| 4 | `.devcontainer/devcontainer.json` | JSON | [Dev Containers](https://containers.dev) |

If none of these exist, Pane falls back to checking for `scripts/pane-run-script.js` in the worktree (the legacy auto-generated script).

## pane.json

This is Pane's native config format. It follows the same lifecycle-script schema as [conductor.json](https://docs.conductor.build/core/conductor-json), so teams using Conductor can switch to Pane without changing their config. Pane additionally accepts `scripts.install` in either file to control automatic dependency installation.

### Schema

```json
{
  "scripts": {
    "install": "pnpm install --frozen-lockfile",
    "setup": "pnpm db:migrate",
    "run": "pnpm dev",
    "archive": "pnpm cleanup"
  },
  "runScriptMode": "concurrent"
}
```

All fields are optional.

### Fields

#### `scripts.install`

Overrides the automatic dependency install when a new worktree/session is created. Set it to a command string, or to `false` to skip the automatic install completely:

```json
"install": "pnpm install --frozen-lockfile"
"install": "npm ci"
"install": false
```

An empty or whitespace-only string is treated as `false`. Other types, including `true`, are invalid and the config file is rejected. This setting overrides only dependency installation: `scripts.setup` still runs afterward, and worktree file sync keeps its normal behavior. Use `false` when your setup script owns dependency installation.

Without `scripts.install`, Pane selects the install in this order:

1. A recognized root `package.json` `packageManager` field selects `<manager> install`. Pane supports `pnpm`, `npm`, `yarn`, and `bun`, including versions with Corepack integrity metadata such as `yarn@4.5.0+sha256...`.
2. Otherwise, Pane checks root lockfiles in this order: `pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, `bun.lockb`, `bun.lock`.
3. If no manager is declared and no lockfile exists, no automatic dependency install runs.

An unrecognized `packageManager` falls back to lockfile detection. When several root lockfiles exist, setup output names the one Pane selected and the others that were present.

#### `scripts.setup`

Runs automatically after dependency installation when a new worktree/session is created. Use for database setup, environment configuration, builds, etc.

**Examples:**
```json
"setup": "npm run build"
"setup": "pnpm build && pnpm db:migrate"
"setup": "bundle exec rails db:setup"
```

#### `scripts.run`

Runs when you click the **Play** button in the panel tab bar (or press Run Dev Server's key: `Cmd+Shift+D` on macOS, `Ctrl+Shift+D` on Windows and Linux). Use for starting dev servers, test watchers, or any long-running process.

Pane sets `PANE_PORT` to the first of a block of 10 ports picked from the pane's id (range 3000–8999), so dev servers in parallel panes rarely collide.

Setup, run and archive scripts also get the project's environment variables, including Pane secret and keychain variables: see [PROJECT_ENV_VARS.md](PROJECT_ENV_VARS.md).

**Examples:**
```json
"run": "pnpm dev"
"run": "npm run dev -- --port $PANE_PORT"
"run": "concurrently \"npm run server\" \"npm run worker\""
```

#### `scripts.archive`

Runs before a worktree is deleted when you archive a session. Use for cleaning up external resources — dropping test databases, revoking tokens, stopping background services.

**Examples:**
```json
"archive": "npm run db:teardown"
"archive": "docker compose down"
```

#### `runScriptMode`

Controls behavior when a new run script starts while one is already running.

| Value | Behavior |
|-------|----------|
| `"concurrent"` | (Default) New script starts alongside existing ones |
| `"nonconcurrent"` | Existing script is stopped before starting the new one |

> **Note:** `runScriptMode` is detected but not yet enforced. This will be implemented in a future release.

## How Scripts Map to Pane

Each config file format maps to Pane's lifecycle hooks differently:

| Lifecycle | pane.json / conductor.json | .gitpod.yml | devcontainer.json |
|-----------|---------------------------|-------------|-------------------|
| **Install** (before setup) | `scripts.install` | — | — |
| **Setup** (worktree creation) | `scripts.setup` | First task's `init` | `postCreateCommand` |
| **Run** (Play button) | `scripts.run` | First task's `command` | `postStartCommand` |
| **Archive** (session deletion) | `scripts.archive` | — | — |

## Override Model

Pane follows the same override model as Conductor:

```
Project Settings (UI) > Config File > Nothing
```

1. **If you set a value in Project Settings**, it always wins — the config file is ignored for that field
2. **If Project Settings is empty**, Pane uses the config file value
3. **If neither exists**, no script runs (except for the Play button, which falls back to Claude-generated setup)

This means config files provide **team-shared defaults** that individual users can override locally through the UI.

### Per-Field Override

Each script field is independent. You can override `run` in Project Settings while still using `setup` from `pane.json`:

```
Build Script:  empty → uses pane.json scripts.setup
Run Commands:  "npm run dev:custom" → overrides pane.json
Archive Script: empty → uses pane.json scripts.archive
```

### From the CLI or MCP

Agents read and change Project Settings with `runpane repos get` and `runpane repos update` (MCP tools `repos_get` and `repos_update`, in the opt-in `repos` toolset). `repos get` shows each script's saved value, the config-file fallback, and which one Pane will run:

```bash
runpane repos get --repo my-app --json
```

```json
"runScript": {
  "value": null,
  "fallback": { "command": "pnpm dev", "source": "pane.json" },
  "effective": { "command": "pnpm dev", "source": "pane.json" }
}
```

`repos update` saves through the same path as the Project Settings dialog, so open Pane windows show the new values. `--clear` empties a field, and a cleared script falls back to the config file again:

```bash
runpane repos update --repo my-app --run-script "pnpm dev:custom" --yes
runpane repos update --repo my-app --clear run-script --yes
```

`repos get` reads the config file at the repository root. At run time Pane reads it from each Pane's worktree, as the next section explains.

## Extra folders

In **Project Settings > Extra folders**, choose **Add folder**. New agent tabs in this project can use the folder where it is. This includes worker tabs in a Session. Every Pane shares the same files, even for a Git repository. Removing a folder from the list or archiving a Pane leaves the external folder in place.

Type `@` in chat to find files by name. Results from extra folders show the full path. If a folder is missing on this computer, Pane names it and starts the tab without it.

Folders start **read-only**. Pane adds a file-edit deny rule for built-in Claude tabs and gives other agents the path without requesting write access. **Editable** allows edits in the original folder. These settings cannot restrict shell commands or take away access the agent already has, including full access.

The built-in Claude terminal combines extra folder rules with Session permissions. Codex gets `--add-dir` for editable folders. Wrappers receive the available folders and access choices as JSON in `PANE_EXTRA_DIRECTORIES` and control their own access. Chat adapters can accept editable folders through ACP. The tab reports unsupported access.

Use absolute paths outside Pane-managed worktrees. Overlapping folders must have the same access level. For WSL projects, use a Linux path, a Windows drive path, or a folder in the project's WSL distribution. The `--extra-directories` option replaces the entire list. Include every folder you want to keep.

```bash
runpane repos update --repo my-app --extra-directories '[{"path":"/work/shared library"},{"path":"/work/docs","editable":true}]' --yes
runpane repos get --repo my-app --json
runpane repos update --repo my-app --clear extra-directories --yes
```

The same array is available as `extraDirectories` in `--from-json` and in the response from `repos get`.

## Branch-Local Config

Config files are read from the **session's worktree**, not the project root. This means:

- If a branch modifies `pane.json`, that branch's sessions use the modified config
- You can test config changes in a worktree before merging to main
- Different branches can have different install/setup/run/archive scripts

## Quick Start

### 1. Create a `pane.json` in your repo root

```json
{
  "scripts": {
    "install": "pnpm install",
    "run": "pnpm dev"
  }
}
```

### 2. Commit and push

```bash
git add pane.json
git commit -m "Add pane workspace config"
git push
```

### 3. That's it

When your teammates pull, Pane will automatically:
- Run `pnpm install` when they create a new session
- Run `pnpm dev` when they click Play
- Show "From pane.json" in Project Settings so they know where the scripts come from

### Already using another tool?

If your repo already has a `conductor.json`, `.gitpod.yml`, or `.devcontainer/devcontainer.json`, Pane will detect and use it automatically. No changes needed.

### Moving your own scripts to another computer

Scripts saved in Project Settings live on one computer. **Settings › Import & Export** carries them, with the rest of your setup, to another one, and skips any script a repo's config file already provides. See [Export and import your Pane setup](SETUP_EXPORT_IMPORT.md).

## Visibility

### Project Settings

When Pane detects a config file, Project Settings shows:
- An info banner identifying which file was detected
- "From pane.json" badges beneath empty script fields, previewing the command that will run
- Updated tooltips explaining the fallback behavior

### Play Button

The Play button tooltip shows exactly what will run and where it came from:
- **With config:** "Run: pnpm dev" with "from pane.json" subtitle
- **Without config:** "Set up run script (via Claude)" — launches AI-assisted setup

## Examples

### Node.js / TypeScript project

```json
{
  "scripts": {
    "install": "pnpm install",
    "setup": "pnpm build",
    "run": "pnpm dev",
    "archive": "rm -rf node_modules/.cache"
  }
}
```

### Python / Django project

```json
{
  "scripts": {
    "setup": "pip install -r requirements.txt && python manage.py migrate",
    "run": "python manage.py runserver 0.0.0.0:8000",
    "archive": "python manage.py flush --noinput"
  }
}
```

### Monorepo with multiple services

```json
{
  "scripts": {
    "install": "pnpm install --frozen-lockfile",
    "setup": "pnpm --filter api db:migrate",
    "run": "concurrently \"pnpm --filter api dev\" \"pnpm --filter web dev\"",
    "archive": "docker compose -f docker-compose.test.yml down -v"
  },
  "runScriptMode": "nonconcurrent"
}
```

### Migrating from Conductor

If you already have a `conductor.json`, its setup, run, and archive scripts work as-is. You can optionally rename it to `pane.json`. If both files exist, `pane.json` wins.
