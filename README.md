# crewboss-office-3d

A standalone 3D office UI for the crewboss agent orchestrator. It shows running agents at desks, main sessions as CEOs, and tasks, routines, reports, runs, and memory around the office. The same panels remain available as a plain page when WebGL is unavailable. The UI is a static folder served by `crewboss serve`; it calls the engine's same-origin `/api/` endpoints.

> Screenshot placeholder: add a capture of the 3D office here.

## Install

Install the package globally:

```sh
npm i -g crewboss-office-3d
```

Or clone this repository and use its `web` folder directly. No build or runtime dependencies are needed.

## Use with crewboss

Set the UI folder in `crewboss.json`:

```json
{
  "ui": "<path to crewboss-office-3d>/web"
}
```

For a global npm installation, the folder is:

```sh
$(npm root -g)/crewboss-office-3d/web
```

You can also select the folder when starting the server:

```sh
crewboss serve --ui <path>
```

Open the URL printed by `crewboss serve`, including its access token. Presence hooks report main sessions to the engine; sessions that send presence appear as CEOs in the office, with the agents they direct. Sessions without presence do not appear as CEOs.

## Make your own office

Any static folder with an `index.html` that calls the crewboss `/api/` can be served with the `ui` setting or `crewboss serve --ui`. This repository is one example of that UI contract.

## Credits

`web/vendor/` contains Three.js r160 and OrbitControls, used under the MIT license. See `web/vendor/THREE-LICENSE`.
