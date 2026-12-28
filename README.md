# HTXGRRT C2

Fleet command and control for HTXGRRT robots: maps, route graphs, and sending robots to points of interest.

- `src/c2_ui`: web UI (React) and its server
- `src/c2_fleet`: fleet backend (FastAPI): robot handshake and status, MQTT commands, route planning
- `app/`: docker compose (MongoDB, Mosquitto, c2_fleet, c2_ui), host network

## Get it

```bash
git clone https://github.com/PiusLim373/htxgrrt_c2.git
cd htxgrrt_c2
```

## Set up

Needs Docker (with compose), Node 22 and rsync.

```bash
docker pull ghcr.io/piuslim373/c2_ui_image:0.1.0
docker pull ghcr.io/piuslim373/c2_fleet_image:0.1.0

# Settings (per machine): set C2_DATA_DIR, C2_UID / C2_GID (id -u / id -g)
cp app/.env.example app/.env

# The images hold dependencies only: this puts the UI bundle, its server and c2_fleet into app/
# (rerun after any source change)
devops/build_app.sh
```

## Run

```bash
docker compose -f app/c2-compose.yaml --env-file app/.env up -d
```

Open `http://<this-pc>:3010`. Robots reach C2 over MQTT (port 1883): set `C2_IP` on the robot to this PC's IP.

After `build_app.sh`, a UI change shows on reload; server or c2_fleet changes need
`docker compose -f app/c2-compose.yaml restart c2_ui c2_fleet`.

## Use

**1. Add a robot.** Settings → + Add robot, with the robot's IP.

![Add a robot](docs/01_add_robot.png)

**2. Maps.** Maps and Graphs → Map Manager: import a map from a robot or upload one. Click a map to edit it.

![Map Manager](docs/02_maps.png)

**3. Graphs.** Graph Manager → + New graph, then open it in the Path Editor: place Points of Interest, Home and
Map Switch pairs, link them, and Save. Activate the graph (⋯ menu) to send it to the robots.

![Path Editor](docs/03_path_editor.png)

**4. Send a goal.** Dashboard: click a Point of Interest or Home, pick the robot, then Go to or Go through links.

![Send a goal](docs/04_send_goal.png)

## Assistant

The chat button in the left panel opens the assistant: it answers from C2's live data, proposes commands for robots,
missions and schedules (sent only after you confirm; a pause is sent at once) and shows on screen how things are done.

- When a mission needs an operator, it explains what went wrong and offers Retry, Go to next skill and Cancel.
  Intrusion and fire alerts are decided on the Missions page only, where the photos are.
- It shows pictures in the chat: a robot's camera now, and the photos and alerts of missions. The LLM gets them too, so
  they go to the `C2_LLM_URL` server. It can also open a robot's live camera on the Dashboard.
- The LLM reads its instructions slowly the first time. C2 has it do that in the background once the model is loaded, and
  again within about a minute after you change a file of `app/c2_llm/`.
- It has no tools to edit workflows, maps or graphs, or to delete anything. `server/test/assistantMissions.test.js`
  lists every tool it has, so a new one can't slip in.

- It needs an [Ollama](https://ollama.com) server with a model that supports tools and images. Set `C2_LLM_*` in
  `app/.env` (see `.env.example`), then `docker compose -f app/c2-compose.yaml --env-file app/.env up -d c2_ui`.
- `app/c2_llm/` holds its instructions, read again for every message: `system_prompt.txt` (who it is), `rules.md` (how
  it behaves), `knowledge.md` (C2's words and pages) and `guides.json` (the on-screen guides).
- A guide's step names a UI element by its `data-guide`. Rename one in the UI and `npm test` fails until the guide follows.

## Mock robots (testing)

Fake robots that speak C2's robot interface (handshake, MQTT status and commands) with simple
motion, no ROS. Each runs in its own container with its own IP and serves a fault page (pause,
fall, fail goal, localization lost, map switch fails, network lost, stack restart, battery, 5x
speed) on `http://<ip>:3001`, which is also C2's Robot UI link for it.

```bash
docker buildx build --builder default -f devops/c2_mock.Dockerfile \
    -t ghcr.io/piuslim373/c2_mock_image:0.1.0 --load src/c2_mock   # once

devops/spawn_mocks.sh up 3 --register   # mock_01..03 at 172.30.0.11..13, added to the fleet
devops/spawn_mocks.sh logs 1            # follow mock_01
devops/spawn_mocks.sh down --unregister # remove them and delete mock_* from C2
```

C2 must run on the same PC. If the mocks cannot reach it, the script prints the firewall rule to
add (`sudo ufw allow from 172.30.0.0/24 to any port 1883,3010 proto tcp`). A mock boots paused
and unlocalized, like a real robot: relocalize and unpause it from the Dashboard. The Dashboard's
lidar scan and "Go to" route line come from rosbridge, so mocks show neither.

Tests: `docker run --rm -v $PWD/src/c2_mock:/src -w /src ghcr.io/piuslim373/c2_mock_image:0.1.0 python -m pytest -q -p no:cacheprovider`
