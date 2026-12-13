# Changelog

## 0.5.0

- Replace API polling across the 3D office scene and all web panels with a single shared SSE client (`web/stream.js`) connected to `GET /api/stream`, updating member desk/rest state, run panels, threads, and raised-hand question signals in place.
- Close the SSE stream when the tab is hidden and reopen it with `Last-Event-ID` on visibilitychange, keeping only a single 5-minute safety refresh in `web/office.js` for non-stream state (CEO presence, watch metrics, and external edits).
- Convert the repository into the `office` crewboss mod (`crewboss-mod.json` with `"name": "office"` and `"ui": "web"`) mounted at `/mods/office/` and embedded inside the crewboss panel shell, with relative asset paths, same-origin `/api/` calls, iframe-safe full-height layout, and inline note-delete confirmation.
- Update README for `crewboss mod add <source>` and `"mods": {"office": {"ui": true}}` (removing the removed top-level `ui` key instructions).

## 0.4.0

- Port the 3D office and web panels to crewboss 0.4 breaking APIs (`/api/teams`, `/api/members`, unified `/api/tasks`, `/api/runs`, `/api/watches`, `/api/proposals`) and remove all pre-0.4 concepts and endpoints.
- Render one room per team (dimmed when paused), labelled with the team name, goal, and headline metric (latest vs previous from the team's metric watch).
- Render each team member as a persistent character inside their team's room with the lead marked visually: seated and typing at a desk when running any `task`/`member`/`team`/`agent` run with their `member_id`, and resting in their room's rest area otherwise. Hovering or clicking a member shows their role, current work, and last run summary.
- Add Team Activity View (`/api/teams/:id`, `/api/teams/:id/messages`) with goal, metric latest vs previous, members list, pending role proposals (approve/reject), watches, conversation with `thinking…` indicator, and activity sections (**Needs you**, **In progress**, **Keeping an eye on**, **Paused & done**).
- Add Members & Agents panel (`/api/members`, `/api/members/:id`, `/api/members/:id/messages`, `/api/personas`, `POST /api/runs`) and unify one-off and recurring tasks under `/api/tasks` (mapping wall calendar and Recurring panel to `GET /api/tasks?recurring=true`).
- Update Runs views to support `agent|task|team|member` kinds, `member_id`, and `ended_at`.

## 0.3.0

- Add Dot activity view panel (first HUD button, labelled with the dot's name when there is one dot or `Dots` when several) with profile header (name, mode, daily brief time, rules), oldest-to-newest conversation with user/dot styling and question/error markers, reply box posting to `/api/dots/:id/messages` with a `thinking…` indicator until a newer outgoing reply arrives, and responsibilities split into **Needs you**, **In progress** (including the dot's own turn), and **Keeping an eye on** with Pause/Resume and Run now actions.
- Group the Duties panel by owning dot (dot name as section header, unowned duties under `No dot`) and hide hidden home duties if returned by the API.
- Add a single distinct Dot marker in the 3D office Direction area that pulses while the dot is answering or any of its responsibilities is running or waiting for reply, opening the dot panel on click.
- Hide all dot UI quietly when connected to an older `crewboss` server without `/api/dots`.

## 0.2.0

- Add Duties panel with status badges (`active`, `waiting for reply`, `paused`, `done`), waiting-for-reply priority sorting and highlight, relative next-check times, last run summaries, and duty creation.
- Add Duty detail panel with goal, settings, recent runs (time, status, summary, actions), oldest-to-newest conversation with user/duty styling and question/error markers, reply form, Pause/Resume, Run now, and in-page delete confirmation.
- Add a modest Duties console in the 3D office with one marker per active duty that pulses while waiting for reply or while a run is in progress, plus HUD links for duties needing attention.
- Hide the Duties panel and 3D console quietly when connected to an older `crewboss` server without `/api/duties`.
- Add crewboss mod installation, update, and custom office instructions.

## 0.1.0

- Release the 3D office as a standalone static UI for crewboss.
- Serve Three.js r160 and OrbitControls from the included vendor files.
- Include the office logic tests and package documentation.
