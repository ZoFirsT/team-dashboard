# Roster

The roster file is the only thing most users will edit. It defines
who's on the team, how they're grouped, and how the dashboard is
branded.

## Schema

```jsonc
{
  "project": {
    "name":     "MyApp",            // shown in the topbar and page title
    "subtitle": "Team Dashboard",   // small caps under the name
    "accent":   "#22c55e"           // primary UI colour (any valid hex)
  },
  "groups": [
    { "key": "leadership",  "label": "LEADERSHIP" },
    { "key": "engineering", "label": "ENGINEERING" },
    { "key": "quality",     "label": "QUALITY" },
    { "key": "support",     "label": "SUPPORT" }
  ],
  "agents": [
    {
      "name":  "chief",          // unique id, used in events
      "label": "Chief",          // display label
      "group": "leadership",
      "role":  "manager"         // optional: top-of-hierarchy
    },
    {
      "name":  "backend",
      "label": "Backend",
      "group": "engineering",
      "visual": {                // optional: override derived persona
        "hair":      "long",
        "hairColor": "#5a3825",
        "skin":      "tan",
        "shirt":     "#4060a8",
        "accs":      ["glasses"]
      }
    }
  ]
}
```

## Required fields

| Field            | Type        | Required | Notes                                           |
|------------------|-------------|:--------:|-------------------------------------------------|
| `agents`         | array       | yes      | non-empty                                       |
| `agents[].name`  | string      | yes      | unique id; this is what events refer to         |
| `agents[].group` | string      | yes      | matches a `groups[].key`                        |
| `agents[].label` | string      |          | defaults to `name`                              |
| `agents[].role`  | `"manager"` |          | up to two managers sit at the top of the layout |
| `agents[].visual`| object      |          | override the auto-derived visual                |
| `groups`         | array       | yes      | can have a single entry if everyone shares one  |
| `project`        | object      |          | branding                                        |

## Visual derivation

Each agent's hair style, hair colour, skin tone, shirt colour, and
accessories are derived from the agent's `name` using a deterministic
hash. Two agents with the same name always look the same; two agents
with different names always differ.

You can override individual attributes with a `visual` object:

```json
{
  "name": "designer",
  "label": "Designer",
  "group": "leadership",
  "visual": {
    "hair":  "long",
    "shirt": "#c87598",
    "accs":  ["scarf"]
  }
}
```

### Available palettes

- `hair` — `short`, `medium`, `long`, `beanie`, `cap`
- `skin` — `light`, `medium`, `tan`, `dark`
- `hairColor` — any hex colour (browns work best)
- `shirt` — any hex colour
- `accs` — any subset of `glasses`, `beard`, `headset`, `scarf`, `tie`

Managers (`role: "manager"`) automatically get `glasses` and may also
get `tie` or `beard` based on the name hash, even without an explicit
`visual`.

## Layout rules

- The first one or two agents with `role: "manager"` are placed
  top-centre, larger than the rest.
- Everyone else groups by their `group` field.
- Groups are arranged two per row; each row centres its groups.
- Group order in the layout matches the order of `groups[]`.
- Empty groups (no non-manager agents) are skipped.

## Agent name → log colour

The activity log colours each agent's name with an HSL value derived
from the same hash, so two agents are always distinguishable even when
their visuals are similar.

## Examples

The [`examples/`](../examples/) directory has rosters for common shapes:

| File                       | Agents | Groups | Notes                                  |
|----------------------------|:------:|:------:|----------------------------------------|
| `minimal.roster.json`      | 3      | 1      | starter; everyone in one team          |
| `dev-team.roster.json`     | 10     | 3      | typical full-stack product team        |
| `research.roster.json`     | 5      | 2      | science-flavoured naming               |
| `large.roster.json`        | 21     | 6      | stress-tests the layout                |

Drop one in as `roster.json` to start fast.
