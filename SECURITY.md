# Security policy

## Supported versions

Only the latest minor of `1.x` receives security fixes.

## Reporting a vulnerability

Please don't open a public GitHub issue for security reports. Use
GitHub's [private vulnerability reporting](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability)
on this repository instead.

You should expect:

- An acknowledgement within 72 hours.
- A status update within 7 days.
- Credit in the release notes (unless you'd prefer not to be named).

## Threat model

This project is designed for single-user, localhost use:

- The HTTP server binds to `127.0.0.1` by default.
- There is no authentication. Anything on the local machine that can
  reach `localhost:4242` can read state and post events.
- Hooks `curl` to localhost. If you redirect `TEAM_DASHBOARD_URL` to a
  remote host, that host receives a feed of every prompt and every
  tool target. Don't do that with a sensitive project unless the
  destination is also yours.
- Session archives are written to disk under the cwd you started the
  server in, and they may include user prompts. Treat them like logs.

## Out of scope

- DoS via flooding `/event`. The body is capped at 64 KB, but a process
  on the same machine can still flood you. This is a developer tool;
  if local DoS is a concern, you have larger architectural problems.
- Hardening against malicious roster files. We parse JSON and validate
  structure; we don't sandbox.
- Multi-tenant isolation. There is no tenant model.
