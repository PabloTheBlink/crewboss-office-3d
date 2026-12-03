# crewboss-office-3d

A standalone 3D office UI for the crewboss agent orchestrator. It shows running agents at desks, main sessions as CEOs, and dots, tasks, routines, duties, reports, runs, and memory around the office. The same panels remain available as a plain page when WebGL is unavailable. The UI is a static folder served by `crewboss serve`; it calls the engine's same-origin `/api/` endpoints.

![The crewboss office: agents at their desks by project, tasks on the whiteboard and the main session in the executive office](docs/office.png)

An agent that asks a question or is blocked raises a hand, with a floating marker and the message in its bubble, until somebody answers it.

## Dots

Requires a version of `crewboss` with dots support (`/api/dots`). When connected to an older `crewboss` server that does not expose `/api/dots`, all dot UI (HUD button, grouped duty headers, and 3D marker) is hidden quietly.

- **Dot panel:** reachable from the first HUD button (labelled with the dot's name when there is one dot, or `Dots` when several). Shows the dot's profile header (name, mode, daily brief time, and rules), its conversation ordered oldest to newest with distinct user vs. dot styling and question/error markers, and a reply box posting to `/api/dots/:id/messages` with a `thinking…` indicator until a newer outgoing message arrives on the next poll.
- **Activity view:** splits the dot's responsibilities into **Needs you** (waiting for reply, linking to the duty detail), **In progress** (running responsibilities and the dot's own turn when running), **Keeping an eye on** (active responsibilities with next check and last run summary), and a secondary **Paused & done** list. Each responsibility reuses the Pause/Resume and Run now duty actions.
- **3D office:** a single sculpted orb marker in the Direction area pulses while the dot is answering or any of its responsibilities is running or waiting for reply; clicking opens the dot panel.

## Duties

Requires a version of `crewboss` with duties support (`/api/duties`). When connected to an older `crewboss` server that does not expose `/api/duties`, the Duties panel and 3D console are hidden quietly.

- **Duties panel:** lists ongoing duties grouped by owning dot (with unowned duties under `No dot`, and hidden home duties omitted), with their status badge (`active`, `waiting for reply`, `paused`, `done`), mode (`read`/`write`), relative next check time, and last run summary. Duties waiting for a reply are sorted first and highlighted. You can create a new duty (goal, optional title, mode, and optional dot) directly from the panel.
- **Duty detail:** shows the goal, settings, recent runs (time, status, summary, and actions), and the conversation ordered oldest to newest with distinct user vs. duty styling and markers for questions and errors. You can reply in place, pause or resume, run now, or delete with in-page confirmation.
- **3D office:** active duties appear as small markers on a side console along the left wall; markers pulse while a duty is waiting for a reply or has a run in progress, and clicking one opens its detail panel.

## Install

### Install as a crewboss mod

```sh
crewboss mod add github:PabloTheBlink/crewboss-office-3d
```

crewboss shows a review and pins the commit. Then set the mod as the UI in `crewboss.json`:

```json
{
  "ui": "mod:office-3d"
}
```

Run the server and open the printed URL:

```sh
crewboss serve
```

Update the mod later with:

```sh
crewboss mod update office-3d
```

### Manual install

Clone this repository or install the package with `npm i -g crewboss-office-3d`, then use its `web` folder. No build or runtime dependencies are needed. Set the UI folder in `crewboss.json`:

```json
{
  "ui": "<path>/web"
}
```

Or select it when starting the server:

```sh
crewboss serve --ui <path>/web
```

Open the URL printed by `crewboss serve`, including its access token. Presence hooks report main sessions to the engine; sessions that send presence appear as CEOs in the office, with the agents they direct. Sessions without presence do not appear as CEOs.

## Make your own office

Any repository with a `crewboss-mod.json` manifest and a `ui` folder containing an `index.html` that calls the same-origin `/api/` served by `crewboss serve` is an office. Add the GitHub topic `crewboss-mod` so `crewboss mod search` finds it. The minimal manifest is:

```json
{
  "name": "my-office",
  "ui": "ui"
}
```

## Credits

`web/vendor/` contains Three.js r160 and OrbitControls, used under the MIT license. See `web/vendor/THREE-LICENSE`.
