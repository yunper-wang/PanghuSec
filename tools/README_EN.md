# PanghuSec Tool Definitions

Each `.yaml` file in `tools/` defines one tool the agent can call: its
name, the command that actually runs, the parameters it accepts, and
how it explains itself to the model. The service scans this directory
at startup and loads every definition; a malformed file only skips that
one tool (with a log warning) and leaves the rest untouched. Restart
the service after adding or editing a definition.

For how many tools exist and which ones they are, look at the file
list itself. Whether a tool is callable is decided by its own
`enabled` field, not by any example in this document.

## Anatomy of a definition

```yaml
name: "dirsearch"
command: "dirsearch"
enabled: true
short_description: "Probe site paths from a wordlist to find unlinked directories and files"
description: |
  dirsearch requests each path in a wordlist and uses status codes and
  response traits to tell which directories/files really exist...
  (purpose, scenarios, output notes, caveats)
parameters:
  - name: "url"
    type: "string"
    description: "Target URL"
    required: true
    flag: "-u"
    format: "flag"
  - name: "threads"
    type: "int"
    description: "Thread count"
    required: false
    flag: "-t"
    format: "flag"
    default: 30
  - name: "additional_args"
    type: "string"
    description: "Extra dirsearch options, e.g. `-x 404,403` to exclude status codes."
    required: false
    format: "positional"
```

Top-level fields:

| Field | Required | Meaning |
|-------|----------|---------|
| `name` | yes | Unique tool id: lowercase letters, digits, hyphens, underscores. Renaming means a different tool |
| `command` | yes | Executable name (must be on PATH) or absolute path |
| `args` | no | Fixed prefix arguments placed after the command and before runtime parameters, typically a fixed subcommand (e.g. `dalfox url`, `spectral lint`) |
| `enabled` | yes | `false` keeps the tool unregistered and out of the tool list; risky tools and tools needing external deployment default to off |
| `short_description` | no | One-line summary used in the tool list; falls back to the start of `description` |
| `description` | yes | Full explanation, multi-line Markdown |
| `parameters` | no | Runtime parameter list, see below |

## Writing descriptions

Keep `short_description` to one sentence: what the tool does, ideally
with the trait that sets it apart from similar tools. Every tool in the
list spends model context, so long summaries tax all tools at once.

Organize `description` around four things (order is flexible, the
first is not optional):

1. **Purpose and mechanism** — what goes in, how it works, what comes out;
2. **Scenarios** — when to pick this tool and when to pick another;
3. **Output notes** — what results look like, which fields matter,
   what counts as "nothing found";
4. **Caveats** — authorization boundaries, traffic/noise, credential
   requirements, whether it is preinstalled, known mapping limits.

Write against the real executor and image: if a tool is not
preinstalled, say so; if a parameter currently has no effect, say so.
Do not paste the upstream project's feature list as a substitute.

## Parameters

Each parameter has: `name`, `type` (`string`/`int`/`bool`/`array`),
`description`, `required`, `default`, `flag`, `position`, `format`
(`flag`/`positional`/`combined`/`template`), `template`, and `options`
(allowed enum values). Undeclared parameters are rejected outright;
callers cannot invent parameter names.

Command-line assembly (matching the executor implementation):

1. `command` plus fixed `args` first;
2. the `position: 0` positional right after, for "subcommand + options" CLIs;
3. remaining flagged parameters in declaration order;
4. `position: 1, 2, ...` positionals in order;
5. `additional_args`, split into words, appended last.

Per-format rendering:

- `flag`: `--flag value`; with no `flag`, just the value;
- `combined`: a single `--flag=value` token;
- `positional`: the bare value, ordered by `position`;
- `template`: rendered from `template` (`{flag}`/`{value}`/`{name}`
  placeholders) and split into words; values containing whitespace or
  shell metacharacters are rejected.

Semantics that bite:

- **Defaults are always applied.** If a parameter declares a
  `default`, it is placed on the command line even when the caller
  omits it. A default must therefore be safe and correct on its own,
  never a placeholder.
- **Booleans emit only the flag.** True adds the `flag` token alone,
  false adds nothing. For valued switches like `-o key=value`, use a
  `string` parameter with a default; never put a space inside a bool
  `flag` (flags are pushed as a single token, so a space guarantees
  failure).
- **Arrays join with commas** into one `a,b,c` string.
- **`options` is a hard constraint.** Values outside the list are
  rejected, as are values starting with `-`, so a value cannot
  masquerade as a new option.

## additional_args and scan_type

`additional_args` is the pass-through for advanced options: the string
is split shell-style and appended to the command. It works only when
explicitly declared, and the executor rejects script-execution /
file-writing / command-execution options word by word (e.g.
`--script`, `-o`, `--output`, `-e`, `--exec`, `--command`, including
their `=` forms). Keep examples in parameter descriptions clear of
these, or the example itself will be refused.

`scan_type` is a special parameter a few tools use to override their
default scan mode (e.g. nmap); without declared `options` it accepts
only a single safe token. Do not invent further special names. Note in
particular that a parameter named `action` is currently treated as
special by the executor and never reaches the command line; do not use
that name to carry a subcommand in new definitions.

## Adding a tool

1. Create `<name>.yaml` in this directory following the structure
   above. Declare only common parameters; leave the rest to
   `additional_args`.
2. Write `description` as purpose/scenarios/output/caveats and a
   one-line `short_description`.
3. Interrogate every default: if the caller omits it, is the
   resulting command still safe and correct? Noisy, privileged,
   credential-requiring, or externally dependent tools start with
   `enabled: false` and document their prerequisites.
4. Run two local checks before submitting: YAML parses, required
   fields present.

```bash
python3 - <<'PY'
import glob, yaml
for f in sorted(glob.glob('tools/*.yaml')):
    d = yaml.safe_load(open(f, encoding='utf-8'))
    assert d.get('name') and d.get('command') and 'enabled' in d, f
print('ok')
PY
```

5. Restart the service, confirm the tool appears in the list, and try
   it once against a harmless target, verifying the assembled command
   line matches expectations.

## Disabling and retiring

Setting `enabled: false` takes a tool offline while keeping its
definition for later re-enabling — the right move for "not callable
for now". Deleting the file also works but loses the parameter-mapping
history; prefer disabling.

## Runtime notes

- Single tool executions have a timeout, controlled by
  `agent.tool_timeout_minutes` (code default: 60 minutes). Long scans
  should carry their own time/rate limits in their parameters; do not
  rely on the timeout as a safety net, and do not set it to unlimited.
- Tool processes run with the service process's privileges.
  General-purpose executors such as `exec` and
  `execute-python-script` are equivalent to a local shell; enable
  them only in controlled environments.
- Most scanners generate real traffic toward the target. State the
  authorization boundary in the description, and only run them
  against targets you are authorized to test.
- Never hard-code secrets in a definition. Tools that need an API key
  read it from an environment variable; name that variable in the
  description.

## FAQ

**The tool does not appear in the list.** Check, in order: `enabled`
is `true`, the YAML parses, required fields are present, the service
was restarted, and the log has no load warning for the file.

**Calls fail with command not found.** A definition existing does not
mean the binary is installed. The slim image preinstalls only some
tools; install the rest yourself or use an installed equivalent. Each
tool's caveats note its preinstall status.

**A parameter seems to have no effect.** Re-check the assembly rules:
`position`/`flag`/`format` correctness, defaults overriding
expectations, and collisions with the special names `additional_args`,
`scan_type`, and `action`.

**How do I pass multiple values?** Arrays join with commas
automatically; for several independent options use
`additional_args`, keeping the dangerous-option denylist in mind.
