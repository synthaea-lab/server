# Console

The console is the analyst's side of the server: server-rendered pages under
[`app/console/`](../app/console), signed in through [`app/login/`](../app/login). It reads the
same tables as the API, through the same tenant-scoped loaders in [`lib/`](../lib), and changes
nothing except through the API routes.

## Pages, by the job they serve

| Page | Address | What it is for |
| --- | --- | --- |
| Home | `/console` | The fleet and who in it is under attack: the attacked hosts worst first, with how far through the ATT&CK stages each attack got, a tile per host, and the latest detections. |
| Cases | `/console/cases` | The triage queue: host cases and fleet cases in one list, most severe first, with the chosen case previewed beside it (`?case=` / `?fleet=`). |
| Case | `/console/cases/[id]`, `/console/fleet-cases/[id]` | The investigation: the story as diagrams (below), the narrative, the evidence with the process chain behind each detection, the hosts, accounts, files and techniques involved, and the verdict. |
| Detections | `/console/detections` | Every detection, newest first, filtered by severity or by "not in a case yet". |
| Hunts | `/console/hunts`, `/console/hunts/search` | Saved hunts and their runs, and ad-hoc search over detections and cases. |
| Hosts | `/console/hosts` | Every host, worst first, with its open cases, last-day detections and health; views for the agent pipeline, the sensors and ingest. |
| Host | `/console/hosts/[id]` | One host: its open cases, its detections, its sensors and every counter of its last beacon. |
| Content | `/console/content` | The content each ring is offered, with halt and roll back for an owner or admin. |
| Notifications | `/console/notifications` | Signed webhooks for host and hunt events. |

`/console/ops` (the old fleet page) and `/console/fleet-cases` (the old fleet case list)
redirect to Hosts, Content and Cases: links already sent in notifications keep working.

The command bar (⌘K or Ctrl+K) jumps to any page, or to a host, case or hunt found by name
(`GET /api/console/jump`).

## The story of a case

A case page opens with three server-rendered SVG diagrams, built by pure functions:

- **Attack stages**: its detections under their MITRE ATT&CK tactic, in the order of an
  intrusion ([`lib/attack/tactics.ts`](../lib/attack/tactics.ts)). A technique the table does not
  know is "Other", never guessed.
- **Process tree**: who started what, left to right, each process that raised a detection
  marked by its worst severity, and what it acted on (a file, an address, a domain) as a dashed
  leaf ([`lib/cases/story.ts`](../lib/cases/story.ts)). A child joins its parent by process id on
  the same host. When the parent is not in the case, the newest earlier process of the host
  running the child's parent image is taken for it, and the link is drawn dashed: a guess,
  shown as one.
- **Timeline**: every detection on one axis, a lane per host.

A fleet case shows the shared file or account and the hosts it reached, first host on top
([`lib/cases/spread.ts`](../lib/cases/spread.ts)), and a timeline lane per host.

## Live

Home, the queue, the detection feed and the case pages follow live. They poll
`GET /api/console/pulse` every 4 s while the tab is visible: one string built from the tenant's
newest detection, case, fleet case and heartbeat, read through `(tenantId, updatedAt)` indexes.
The page re-renders only when the string moves. The switch on each page pauses it.

The rig's `run --console` connects the lab agents to a console on the host, so a scenario's
attack can be watched on these pages while it plays
([rig: lab-console.md](https://github.com/synthaea-lab/rig/blob/main/docs/lab-console.md)).

## The verdict

`PATCH /api/cases/[id]` and `PATCH /api/fleet-cases/[id]` take `{ status }`: `open`,
`investigating`, `resolved` or `false_positive`. Any member of the tenant may set it, and every
change is audited (`case.status.change`, with the status it replaced). Setting the status a case
already has changes nothing and writes no row. The buttons offered in each status are
[`statusActions`](../lib/cases/status-actions.ts).

## Design system

- **Tokens.** Every color is a CSS variable of [`app/globals.css`](../app/globals.css), named
  for its role (`canvas`, `surface`, `line`, `fg-muted`, `accent`, `danger`…) and exposed to
  Tailwind in [`tailwind.config.ts`](../tailwind.config.ts). Dark is the default; a light system
  preference gets the light values. No component names a raw color.
- **Tones.** A domain state maps to a tone (`neutral`, `info`, `success`, `caution`, `warning`,
  `danger`, `accent`) in pure functions ([`lib/ui/tone.ts`](../lib/ui/tone.ts),
  [`lib/fleet/view.ts`](../lib/fleet/view.ts), [`lib/content/ring-view.ts`](../lib/content/ring-view.ts)),
  and the tone maps to classes in one place
  ([`components/ui/tone-classes.ts`](../components/ui/tone-classes.ts)).
- **Primitives.** Pages compose [`components/ui/`](../components/ui): `PageHeader`, `Section`,
  `Panel`, `Table`, `Badge`, `Button`, `Callout`, `Field`, `Tabs`, `Stat`, `DefinitionList`,
  `EmptyState`. Domain badges (severity, case status, host status) are in
  [`StateBadges`](../components/StateBadges.tsx); a host is always a
  [`HostLink`](../components/EntityLinks.tsx) to its page.
- **Type.** Geist and Geist Mono, self-hosted from the `geist` package: no request leaves the
  server for a font. Mono is for what an analyst copies: ids, hashes, paths, command lines,
  techniques.
- **Time.** Absolute times are UTC in one format ([`formatTime`](../lib/ui/time.ts)); lists show an
  age ("3 h ago") with the absolute time in its tooltip.
- **Brand.** The mark is [`components/brand/Logo.tsx`](../components/brand/Logo.tsx); the favicon
  (`app/icon.svg`), the touch icon and the social card (`app/opengraph-image.tsx`) draw the same
  path and are rendered at build time.

## Why it is built this way

- **Pages by job, not by table.** The first console had one page per table (cases, fleet cases,
  fleet health) and a header that linked to two pages that did not exist. An analyst's work is
  triage, investigation and hunting, and an operator's is fleet health and content: the sidebar
  is those jobs, and a page joins the tables its job needs.
- **One queue for host and fleet cases.** Both are decided the same way and both must be closed;
  two lists meant two places to look and a fleet case nobody saw.
- **Hosts are pages.** A detection, a case and a fleet case all name a host; with no page for it,
  the analyst copied an id into a search. Every host reference links to the host's page, which
  also takes the per-host counters the fleet table used to show as eighteen columns.
- **A silent host's beacon is old news.** Its sensors and telemetry are shown as unknown, not as
  the last values it sent.
- **State in the address.** Views, filters, the chosen case and pages of results are query
  parameters: every screen is a link that can be shared, reloaded or put in a ticket, and the
  pages stay server components with no client state to keep in step.
- **Pages read, components render.** A page loads what it shows and passes it down; components
  do not fetch. The pages render to static markup in the integration tests the same way.
- **Copy that says what is true.** A count says whether it is a floor, an empty list says what
  would fill it, and an assisted narrative says it may be wrong.
