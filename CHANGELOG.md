# Changelog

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
