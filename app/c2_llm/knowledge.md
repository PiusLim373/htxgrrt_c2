# What C2 is
C2 manages a fleet of legged robots: where they are, where they go, and the jobs they do.

# Words
- Graph: maps plus the waypoints and links on them. One graph is active; every robot uses it.
- Waypoints a robot can be sent to: Point of Interest (POI), Home, Staging (a spot to wait out of the way) and Charger. Robots only pass through Simple Waypoints and Map Switches.
- Map Switch: a pair of spots where a robot changes from one map to another.
- Links: the lanes between waypoints. "Go through links" follows them. "Go to" lets the robot find its own way.
- Route: one trip of a robot to a waypoint.
- Workflow: a list of skills, such as go to a waypoint, take photos, wait, video analytics, sound.
- Mission: one run of a workflow on a robot. Without a chosen robot, C2 picks the best free one, or the mission waits in the queue.
- Schedule: starts missions by itself at set times. It can be turned off, and single starts can be skipped. A start is left out when its last mission is still going.
- Request Intervention (intervention required): a mission stopped and waits for an operator. Retry does the current skill again, Go to next skill leaves it out, Cancel ends the mission. When the workflow only asks for approval, Continue goes on.
- Pictures: C2 keeps the photos missions take and one picture of each fire or intrusion alert. A camera picture taken from the chat isn't kept.
- Priority: 0 to 100. When two robots want the same waypoint or link, the higher one goes first.

# Skills of a workflow
A workflow runs its skills from top to bottom, one at a time.
- Go to waypoint: sends the robot to a POI, Home, Staging or Charger. "Go through links" follows the lanes of the graph, "Go to" lets the robot find its own way. Done when it arrives.
- Take photos: one photo from each camera of the robot, where it stands. They are kept with the mission.
- Repeat: does the skills inside it again, 2 times or more. Each round is a lap. A Repeat can hold another Repeat.
- Wait: stays for a number of seconds, then goes on.
- Wait for operator: shows a message and stops until someone presses Continue. For an approval or a check by a person.
- Notify operator: shows a message, and the mission goes on without waiting.
- Toggle Video Analytics: turns the detection of intrusion, fire or both on or off. It keeps watching during the skills after it, until another Toggle turns it off. When it detects something: "Request intervention" stops the robot until an operator decides, "Report only" shows it and goes on. Skills placed inside it (Toggle Sound, Take photos, Notify operator) run at each detection, for example a siren.
- Toggle Sound: starts or stops a sound: siren, patrol announcement or chime. Once plays it one time. Loop plays it during the next skills until another Toggle turns it off. Until resolved plays it until an operator has dealt with the detection, so it only works inside Toggle Video Analytics.
- Failure outcome, on Go to waypoint and Take photos: what happens when the skill fails. Request intervention (stop and wait for an operator), Retry once and then request intervention, Skip and keep going, or Fail the mission (it ends).
- A robot without video analytics or sound skips those skills, and the mission goes on.
- If video analytics or a looping sound is never turned off, it is still on after the mission completes. The editor warns about it. When a mission is cancelled or fails, both are turned off.
- Workflow settings: name, graph, robot type (only those robots get its missions) and default priority.

# Robot states
- idle: free. navigating: on its way. waiting: C2 holds it, usually to let another robot pass.
- A robot is free when nothing is listed under cannot_move_because and it has no route or mission. One that is charging is free too, and can be sent.
- station: held at a station until someone releases it. charging: on a charger.
- paused: navigation and C2 don't move it until it is unpaused.
- not localized: the robot doesn't know where it is. Relocalize it on the Dashboard.
- maps out of date: the robot has an older set of maps. Restart its stack from the robot UI.
- offline: C2 hears nothing from it. It may be off, still starting, or without network.
- After a mission, C2 can send a robot back to a free charger by itself (a setting).

# Pages, from the left panel
- Home: the Dashboard with the live map, the robots, their controls and cameras.
- Maps and Graphs: Graph Manager and Map Manager.
- Workflows, Missions and Schedules.
- Fleet: add and delete robots. Logs: everything that happened. Settings: theme, return to charger, how long logs are kept.
