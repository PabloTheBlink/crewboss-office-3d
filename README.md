# crewboss-office-3d

A standalone 3D office UI for **crewboss 0.4**. It shows each team as its own room with its goal and headline metric, each persistent member as a character inside their team's room (working at a desk when running or resting in the room's rest area otherwise), main sessions as CEOs in the executive office, and tasks, recurring schedules, reports, runs, and memory around the office. The same panels remain available as a plain page when WebGL is unavailable. The UI is a static folder served by `crewboss serve`; it calls the engine's same-origin `/api/` endpoints.

![The crewboss office: team rooms, tasks on the whiteboard and main sessions in the executive office](docs/office.png)

An agent or member that asks a question or is blocked raises a hand, with a floating marker and the message in its bubble, until somebody answers it.

## Teams & Members (crewboss 0.4)

Requires `crewboss` 0.4 (`/api/teams`, `/api/members`, `/api/tasks`, `/api/runs`, `/api/watches`, `/api/proposals`).

- **Team rooms in 3D:** one room/area per team, labelled with the team name, goal, and headline metric (latest vs previous from the team's metric watch). Paused teams are dimmed visually and badged `PAUSED`. Clicking a room sign or floor opens the team's activity panel.
- **Member characters:** every member appears as a character inside their team's room, with the team lead marked by a golden collar and floating emblem. When a member has a running run (`task`, `member`, `team`, or `agent` with its `member_id`), they sit at a desk and type; otherwise they rest in their room's rest area. Hovering a member shows their role, current work, and last run summary; clicking opens their member panel.
- **Team activity view:** reachable from the first HUD button (labelled with the team's name when there is one team, or `Teams` when several). Shows the team's profile (status, lead, goal, metric latest vs previous with on-demand check, daily brief time, rules, pause/resume, and run round), its members, oldest-to-newest conversation posting to `/api/teams/:id/messages` with a `thinking…` indicator, pending role proposals with approve/reject actions, watches, and live activity split into **Needs you**, **In progress**, **Keeping an eye on**, and **Paused & done**.
- **Members & Agents panel:** lists all members grouped by team with live working/resting/paused state and last run summary, lists configured personas (`/api/personas`), and includes a form to start ad-hoc agent runs (`POST /api/runs`). Clicking any member opens their detail view with role, current work, assigned tasks, mailbox conversation (`/api/members/:id/messages`), recent runs, pause/resume, and run shift.
- **Unified Tasks & Recurring schedule:** one-off tasks appear as post-its on the whiteboard and in the Tasks panel (assigned to members); recurring tasks appear on the wall calendar under the clock and in the Recurring panel grouped by team, with status badges, next check times, conversation replies, wake, pause/resume, and run now.
- **Presence & Runs:** live main sessions (`/api/presence`) appear as CEOs in the Direction glass office, highlighting the agents they direct on hover. The Runs panel covers all run kinds (`agent`, `task`, `team`, `member`) with live run events and replies.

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
