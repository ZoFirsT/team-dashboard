# Contributing

Thanks for your interest. A few ground rules to keep this project small
and focused.

## Principles

1. Stay project-agnostic. Anything specific to one company, team, or
   product belongs in `roster.json`, not in the codebase.
2. Single runtime dependency. We ship `ws` only. New deps need a
   strong justification in the PR description.
3. No build step. Plain ESM on the server, plain ESM and CSS in the
   browser, plain bash in the hooks. If you find yourself wanting a
   bundler, please reconsider.
4. Respect the performance budget in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
   Benchmark non-trivial changes to the render loop.

## Getting started

```bash
git clone https://github.com/ZoFirsT/team-dashboard
cd team-dashboard
npm install
npm run dev               # restarts on file changes
open http://localhost:4242
```

In a second terminal, post synthetic events:

```bash
node bin/team-dashboard.js send '{"k":"S","a":"backend","p":"lead"}'
```

The smoke test is a good first thing to run after changes:

```bash
npm run test:smoke
```

## Style

- **JavaScript** — ESM, no transpilation. Prefer named functions over
  anonymous arrows in hot paths so flame graphs stay readable. Keep
  state mutations explicit.
- **HTML** — semantic markup, ARIA where it helps, lower-case tags.
- **CSS** — design tokens at the top of `styles.css`, mobile-first
  media queries, kebab-case class names.
- **Bash** — `set -e`, shellcheck-clean, avoid bashisms beyond `[[ ]]`.

## Commits

Use [Conventional Commits](https://www.conventionalcommits.org/):

```
feat(server): add /metrics endpoint
fix(hooks): handle missing tool_input gracefully
docs(roster): clarify visual derivation
```

## Pull requests

Open a draft PR early if you'd like feedback on direction. The PR
template will load when you create it; tick the items that apply.

If your change touches the wire protocol, env vars, or roster schema,
update the relevant doc in the same PR.

## Questions

For usage questions and design discussions, please open a
[Discussion](https://github.com/ZoFirsT/team-dashboard/discussions)
rather than an Issue.
