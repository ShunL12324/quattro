# Usage from your own script

Quattro shows how much of each engine's allowance is used. Codex and Antigravity report it by themselves; for an engine that does not (Claude Code on a gateway or an API key), or to replace a built-in report, a script gives the numbers. Quattro runs the script and shows what it prints.

1. Write the script. A good place is `{{dir}}/usage/`; for its output, see below.
2. Run `quattro usage set ENGINE SCRIPT`. It names the script in Quattro's settings file, runs it once and prints what Quattro understood, or exactly what is wrong.

Whoever is asked for the script does both; it is done when the second one passes. `quattro usage check ENGINE` runs it again, `quattro usage unset ENGINE` takes it out.

## What the script gets and prints

On stdin, for scripts that want it: `{ "version": 1, "engine": "claude", "models": ["model-a"] }`, with the models chosen for that engine's members.

On stdout, only this JSON, ending with exit code 0 within 10 seconds:

```json
{
  "version": 1,
  "plan": "Team",
  "limits": [
    { "window": "5h", "unit": "tokens", "used": 1200000, "limit": 5000000, "resets_at": "2030-01-31T14:00:00+08:00" },
    { "model": "model-a", "window": "monthly", "unit": "usd", "used": 12.5 }
  ]
}
```

| Field | Meaning |
|---|---|
| `version` | Required: `1` |
| `plan` | Name of the plan |
| `limits` | Required: a list, one entry per allowance |
| `window` | Required: `5h`, `weekly`, `monthly`, or any short text |
| `unit` | Required: `tokens`, `usd`, `requests` or `percent` |
| `used`, `limit`, `remaining` | Numbers, at least one. Two of them give the third and the percentage; an amount without a limit is shown without a bar. With `percent` they go from 0 to 100, and no `limit` is needed |
| `resets_at` | When it starts over: ISO 8601 with a time zone, or Unix time in seconds |
| `model` | The model, or group of models, it is for. Without it: the whole engine |

Other fields are ignored. The engine counts as used up when an entry for the whole engine is at 100%, or when every model its members use has an entry at 100%.

When a later run fails, the last good numbers stay, with their age and the error.

Never print numbers you made up: when the source cannot be read, write why to stderr and exit with a code other than 0. The script runs with your user's rights and gets no key or token from Quattro; do not put one into the settings file. Anyone who can change these two files on this computer can change what runs.

## The settings file

`{{file}}` can also be edited by hand:

```json
{
  "usage": {
    "claude": { "script": "{{dir}}/usage/claude.py", "every": 60 }
  }
}
```

| Key | Meaning |
|---|---|
| `claude` | The engine: `claude`, `codex` or `agy` |
| `script` | The script's path. Its ending says what runs it: `.py` Python, `.ts` Bun or Node.js 22.18+, `.js`/`.mjs` Node.js or Bun, `.ps1` PowerShell, `.sh` bash, anything else runs by itself. Or a list, a program and its arguments: `["/path/to/venv/python", "/path/to/usage.py"]` |
| `every` | Seconds from one run to the next (default 60, at least 10) |

Write Windows paths with `/`, or with `\\`. A change counts at once, without a restart. The script runs only while the Quattro window is open or a member of that engine works.

## Examples

Python, from a file that another tool keeps up to date:

```python
import json, pathlib

u = json.loads((pathlib.Path.home() / "my-usage.json").read_text(encoding="utf-8"))
limit = {"window": "monthly", "unit": "tokens", "used": u["used"], "limit": u["total"], "resets_at": u["reset"]}
print(json.dumps({"version": 1, "limits": [limit]}))
```

TypeScript, from a web address (`usage.example` stands for your provider):

```ts
const r = await fetch("https://usage.example/v1/me", { headers: { authorization: `Bearer ${process.env.MY_USAGE_KEY}` } });
if (!r.ok) throw new Error(`the provider answered ${r.status}`);
const u = (await r.json()) as { spent: number; budget: number };
console.log(JSON.stringify({ version: 1, limits: [{ window: "monthly", unit: "usd", used: u.spent, limit: u.budget }] }));
```
