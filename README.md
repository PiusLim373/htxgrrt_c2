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
