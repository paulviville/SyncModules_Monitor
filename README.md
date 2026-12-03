# SyncModules_Monitor

Monitoring client of SyncModules_Server, based on SyncModules_TUI: watch what the users of an instance see.

The client has its own three.js camera ( orbit controls ) but no CameraModule: nothing about it is sent.
Every CameraModule of the joined instance is listed; their GUI folders are read only ( cameras belong to their users ).
Other modules stay editable from the sidebar.

## Monitoring modes

- **Overview**: own camera, orbit controls.
- **Follow**: renders from the selected CameraModule ( its world transform ), with the fov / near / far of the client
  camera and the aspect of the window.
- **Grid**: renders from every CameraModule, `rows = round( sqrt( n ) )`, `columns = ceil( n / rows )`
  ( swapped when the window is taller than wide ), label in the top left corner of each tile.

The frustum helper of a camera is hidden while rendering from it; the others stay visible.

## Keys

| key | action |
| --- | --- |
| `1` `2` `3` | Overview / Follow / Grid |
| `←` `→` | follow the previous / next camera |
| `H` | hide / show the sidebar |
| `F` | fullscreen |

## Run

Serve the folder ( `npx serve .` ) and connect to the server ( `ws://localhost:3000` by default ).
