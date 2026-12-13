# SyncModules_Monitor

Monitoring client of SyncModules_Server, based on SyncModules_TUI: watch what the users of an instance see.

The client has its own three.js camera ( orbit controls ) but no CameraModule: nothing about it is sent.
Every CameraModule of the joined instance is listed. Viewport controls ( orbit ) only move the client camera, in Overview:
Follow and Grid never move a CameraModule. The sidebar is an override: every module, cameras included, can be moved or
deleted from its GUI folder.

## Monitoring modes

- **Overview**: own camera, orbit controls.
- **Follow**: renders from the selected CameraModule ( its world transform ), with the fov / near / far of the client
  camera and the aspect of the window.
- **Grid**: renders from every CameraModule, `rows = round( sqrt( n ) )`, `columns = ceil( n / rows )`
  ( swapped when the window is taller than wide ), label in the top left corner of each tile.
  `grid`: `all` cameras, or a `subset` picked with one checkbox per camera ( `grid cameras` folder, removed when back to
  `all` ). The subset starts with every current camera, cameras joining later are not added to it.

The frustum helper of a camera is hidden while rendering from it; the others stay visible.

## Record / Replay

Records every change of the modules of the joined instance and replays it to the whole instance.

- **Record** ( `ModulesLogger` ): `record` takes a snapshot ( registry and module states ) and starts the clock, then every
  change that is a command of its module is stored as `{ t, moduleUUID, change, data }` ( ms since the start ).
  Local changes ( `ObjectModule.changes`, `PingModule.changes` ) are skipped. `stop` keeps the log, `save json` downloads it,
  `clear recording` drops it.
- **Replay** ( `ModulesReplayer` ): `load recording` takes the last recording, `load json` a saved file. `play` applies the
  snapshot ( first time ) then each event at its time, scaled by `speed`. Events are applied here and **sent to the instance**:
  every client sees the replay. `pause`, `restart` ( clock at 0, paused, modules back to the snapshot: modules created by the
  log are removed, removed ones are added back ), `loop` restarts and plays at the end. No rewind. `clear replay` drops the log,
  the modules stay as they are.
- No recording while a replay plays, no replay while recording.
- Modules the log does not know are left as they are. Live users still in the instance can change the replayed modules
  ( their own camera ... ) at the same time.

Log file: `{ version, recordedAt, duration, snapshot: { registry, modules: [ { UUID, type, state } ] }, events: [ { t, moduleUUID, change, data } ] }`.
Files ( `FileModule`, meshes, glTF ) are stored whole: logs can be large.

## Keys

| key | action |
| --- | --- |
| `1` `2` `3` | Overview / Follow / Grid |
| `←` `→` | follow the previous / next camera |
| `H` | hide / show the sidebar |
| `F` | fullscreen |

## Run

Serve the folder ( `npx serve .` ) and connect to the server ( `ws://localhost:3000` by default ).
