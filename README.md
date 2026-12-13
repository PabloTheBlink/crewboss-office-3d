# crewboss-office-3d

A 3D office mod UI (`office`) for **crewboss**. It shows each team as its own room with its goal and headline metric, each persistent member as a character inside their team's room (working at a desk when running or resting in the shared lounge otherwise), main sessions as CEOs in the executive office, and tasks, recurring schedules, reports, runs, and memory around the office. The same panels remain available as a plain page when WebGL is unavailable.

Mounted by `crewboss serve` at `/mods/office/` and shown inside the integrated panel shell (with a full-screen link), the UI uses relative asset paths, calls the engine's same-origin `/api/` endpoints, and receives live updates over a single shared Server-Sent Events stream (`GET /api/stream`).

![The crewboss office: team rooms, tasks on the whiteboard and main sessions in the executive office](docs/office.png)

An agent or member that asks a question or is blocked raises a hand, with a floating marker and the message in its bubble, until somebody answers it.

## Requirements

Requires `crewboss` with Server-Sent Events (`GET /api/stream`) and mod UI hosting (`/mods/<mod>/`), plus the `/api/teams`, `/api/members`, `/api/tasks`, `/api/runs`, `/api/watches`, `/api/proposals`, `/api/presence`, `/api/reports`, and `/api/memory` endpoints.

- **Live updates over `/api/stream`:** a single shared `EventSource` (`web/stream.js`) receives `run` and `message` events to update member desk/rest state, run panels, threads, and raised-hand question signals in place. The stream closes automatically when the tab is hidden and reopens with `Last-Event-ID` when visible again. A slow 5-minute safety refresh in the 3D scene catches up on non-stream state (CEO presence, watch metrics, and external edits).
- **Team rooms in 3D:** one room/area per team, labelled with the team name, goal, and headline metric (latest vs previous from the team's metric watch). Paused teams are dimmed visually and badged `PAUSED`. Clicking a room sign or floor opens the team's activity panel.
- **Member characters:** every member appears as a character inside their team's room, with the team lead marked by a golden collar and floating emblem. When a member has a running run (`task`, `member`, `team`, or `agent` with its `member_id`), they sit at a desk and type; otherwise they rest in the shared lounge. Hovering a member shows their role, current work, and last run summary; clicking opens their member panel.
- **Team activity view:** reachable from the first HUD button (labelled with the team's name when there is one team, or `Teams` when several). Shows the team's profile (status, lead, goal, metric latest vs previous with on-demand check, daily brief time, rules, pause/resume, and run round), its members, oldest-to-newest conversation posting to `/api/teams/:id/messages` with a `thinking…` indicator, pending role proposals with approve/reject actions, watches, and live activity split into **Needs you**, **In progress**, **Keeping an eye on**, and **Paused & done**.
- **Members & Agents panel:** lists all members grouped by team with live working/resting/paused state and last run summary, lists configured personas (`/api/personas`), and includes a form to start ad-hoc agent runs (`POST /api/runs`). Clicking any member opens their detail view with role, current work, assigned tasks, mailbox conversation (`/api/members/:id/messages`), recent runs, pause/resume, and run shift.
- **Unified Tasks & Recurring schedule:** one-off tasks appear as post-its on the whiteboard and in the Tasks panel (assigned to members); recurring tasks appear on the wall calendar under the clock and in the Recurring panel grouped by team, with status badges, next check times, conversation replies, wake, pause/resume, and run now.
- **Presence & Runs:** live main sessions (`/api/presence`) appear as CEOs in the Direction glass office, highlighting the agents they direct on hover. The Runs panel covers all run kinds (`agent`, `task`, `team`, `member`) with live run events and replies.

## Install

Install the mod from Git (or a local path) with `crewboss mod add`:

```sh
crewboss mod add github:PabloTheBlink/crewboss-office-3d
```

crewboss shows a review and pins the commit in `crewboss.json`. Enable the mod's UI in `crewboss.json`:

```json
{
  "mods": {
    "office": {
      "ui": true
    }
  }
}
```

Run the server and open the printed URL:

```sh
crewboss serve
```

The **office** view appears in the crewboss panel navigation (embedded at `/mods/office/`, with an **Open full screen** link). Presence hooks report main sessions to the engine; sessions that send presence appear as CEOs in the office, with the agents they direct. Sessions without presence do not appear as CEOs.

Update the mod later with:

```sh
crewboss mod update office
```

## Make your own office

Any repository with a `crewboss-mod.json` manifest and a `ui` folder containing an `index.html` using relative asset URLs and same-origin `/api/` calls can be mounted as a mod UI at `/mods/<mod>/`. Add the GitHub topic `crewboss-mod` so `crewboss mod search` finds it. The minimal manifest is:

```json
{
  "name": "my-office",
  "description": "Custom 3D office view.",
  "ui": "web"
}
```

Enable it in `crewboss.json` with `"mods": {"my-office": {"ui": true}}`.

## Credits

`web/vendor/` contains Three.js r160 and OrbitControls, used under the MIT license. See `web/vendor/THREE-LICENSE`.
