import { Fragment, useState } from 'react'
import { degFromYaw } from '../../navplan_tester/lib/quat'
import { atWaypoint, returnLine, battery, navBadge, robotAlerts } from '../../lib/c2Status'
import { stopsReached } from '../../lib/c2Steps'
import { C2PinGlyph } from '../ui/C2PinGlyph'
import { BatteryIcon, CameraIcon, ChevronIcon, ExternalIcon, FlagIcon, MapPinIcon, MapsIcon, RelocalizeIcon, StandingIcon } from '../ui/Icons'
import { RelocalizeSteps } from './RelocalizeSteps'
import { RobotControls } from './RobotControls'
import { DetailRow, Hint, NavBadge, Note, Reading, RobotWarn, RUN_TONE, Spinner, TEXT_TONE, TONE } from './ui'

// The selected robot's card: pose and state, Pause and Cancel, what stops a route, its run, and
// its own actions. Routes are sent from a pin on the map; c2_fleet plans and runs them.

const LOC_TONE = { not_started: TEXT_TONE.warn, pending: TEXT_TONE.busy, localized: TEXT_TONE.ok, failed: TEXT_TONE.bad, localization_lost: TEXT_TONE.bad }
const PLAN_TONE = { accepted: TEXT_TONE.busy, executing: TEXT_TONE.ok, completed: TEXT_TONE.ok, rejected: TEXT_TONE.bad, cancelled: TEXT_TONE.warn, errored: TEXT_TONE.bad }
const ALERT_ICON = { maps: MapsIcon, walking: StandingIcon, localized: MapPinIcon }

function RunBlock({ run, reached, navState, navPath, segmentText, mapLabel, robotMap }) {
  const busy = RUN_TONE[run.state] === 'busy'
  const tone = run.state === 'executing' ? TEXT_TONE.ok : TEXT_TONE[RUN_TONE[run.state]] ?? 'var(--text-h)'
  const stops = run.stops ?? []
  // Stops reached: from the robot's pose here, or as c2_fleet counts them across route parts
  const done = Math.max(stopsReached(run, reached), Math.min(run.stop_index ?? 0, stops.length))
  const active = busy
  const waiting = run.state === 'waiting'
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, minWidth: 0 }}>
        <span className="c2-ellipsis" style={{ flex: 1, color: 'var(--text-h)' }}>
          {run.origin === 'traffic' ? 'Moved by C2 to' : run.origin === 'return' ? 'Returning to' : run.mode === 'to' ? 'Go to' : 'Through links to'} {run.target?.name}
        </span>
        {run.priority != null && run.priority !== 50 && (
          <Hint text="Route priority (0 to 100, default 50)">
            <span className="val-mono" style={{ fontSize: 10, color: 'var(--text-dim)' }}>P{run.priority}</span>
          </Hint>
        )}
        {run.state !== 'executing' && (
          <span style={{ color: tone, fontWeight: 600, display: 'inline-flex', alignItems: 'center' }}>
            {busy && <Spinner size={9} />}{run.state}
          </span>
        )}
      </div>
      {stops.length > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <div style={{ flex: 1, height: 4, borderRadius: 2, background: 'var(--border)', overflow: 'hidden' }}>
            <div style={{ width: `${(100 * done) / stops.length}%`, height: '100%', background: tone, transition: 'width 0.3s' }} />
          </div>
          <span className="val-mono" style={{ fontSize: 10, color: 'var(--text-dim)', whiteSpace: 'nowrap' }}>
            {done}/{stops.length} stops
          </span>
        </div>
      )}
      {active && segmentText && <Note>{segmentText}</Note>}
      {navState === 'map_switching' && <Note color={TEXT_TONE.busy}><Spinner size={8} />Switching map</Note>}
      {run.state === 'recovering' && <Note color={TEXT_TONE.busy}>Map switch did not localize: C2 is relocalizing and resending</Note>}
      {active && run.mode === 'to' && !navPath?.length && <Note>Waiting for the robot's planned path…</Note>}
      {run.message && (run.state === 'errored' || run.state === 'rejected' || !active) && (
        <Note color={run.state === 'errored' || run.state === 'rejected' ? TEXT_TONE.bad : waiting ? TEXT_TONE.warn : undefined}>{run.message}</Note>
      )}
      {run.photo && (
        <Note color={run.photo.state === 'failed' ? TEXT_TONE.bad : run.photo.state === 'done' ? TEXT_TONE.ok : undefined}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            {run.photo.state === 'taking' ? <Spinner size={8} /> : <CameraIcon size={12} />}
            {run.photo.state === 'taking' ? 'Taking photos…'
              : run.photo.state === 'done' ? `${run.photo.count} photo${run.photo.count === 1 ? '' : 's'} saved`
                : `Photos failed: ${run.photo.message}`}
          </span>
        </Note>
      )}
      {stops.length > 0 && (
        <details>
          <summary className="val-mono" style={{ fontSize: 10, color: 'var(--text-dim)', cursor: 'pointer' }}>Stops</summary>
          {stops.map((p, i) => (
            <Fragment key={`${p.id}:${i}`}>
              {(i === 0 || stops[i - 1].map !== p.map) && (
                <div className="val-mono" style={{ fontSize: 10, color: 'var(--text-dim)', marginTop: 4, padding: '2px 4px', borderBottom: '1px solid var(--border)' }}>
                  {mapLabel(p.map)}{p.map === robotMap ? ' · robot here' : ''}
                </div>
              )}
              <div className="val-mono" style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, padding: '2px 4px', opacity: i < done ? 0.45 : 1 }}>
                <span style={{ width: 18, textAlign: 'right' }}>{i + 1}.</span>
                <C2PinGlyph type={p.type} size={12} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</span>
              </div>
            </Fragment>
          ))}
        </details>
      )}
    </div>
  )
}

function Alert({ alert, d }) {
  const Icon = ALERT_ICON[alert.key]
  // fix 'ui' has no button here: the Robot UI tool below flashes instead
  const fix = alert.fix === 'relocalize' && d.reloc === 'idle' && !d.relocBlocked ? { label: 'Relocalize', run: d.onStartReloc } : null
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
      <span className="c2-attention" style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 9, fontSize: 12, lineHeight: 1.35, color: TEXT_TONE.warn }}>
        <Icon size={17} style={{ flexShrink: 0 }} />{alert.text}
      </span>
      {fix && (
        <button className="btn-icon" style={{ flexShrink: 0, fontSize: 11, padding: '5px 9px', border: 'none', background: 'var(--border)', color: 'var(--text-h)' }} onClick={fix.run}>
          {fix.label}
        </button>
      )}
    </div>
  )
}

function Tool({ hint, disabled, onClick, children, expanded, attention, guide }) {
  return (
    <Hint text={hint} style={{ flex: 1 }}>
      <button data-guide={guide} className={attention ? 'c2-tool c2-tool-attention' : 'c2-tool'} disabled={disabled} onClick={onClick} aria-expanded={expanded}>{children}</button>
    </Hint>
  )
}

// d: the props the Dashboard builds for the selected robot (see Dashboard.jsx).
export function RobotDetails({ d }) {
  const [open, setOpen] = useState(false)
  const { fleetRobot, status, live, mapLabel } = d
  const pose = live && d.robot?.position ? d.robot : null
  const waypoint = live ? atWaypoint(fleetRobot) : null
  const yaw = pose ? `${Math.round(degFromYaw(pose.yaw)) % 360}°` : null
  const locStatus = status?.localization_status ?? ''
  const planStatus = status?.current_navplan_status ?? ''
  const batt = battery(live, status?.battery_percentage, status?.navigation_state)
  const alerts = robotAlerts({ live, navState: d.navState, checks: d.checks, mapsOk: fleetRobot.maps_ok })
  const uiAlert = d.uiUrl ? alerts.find((a) => a.fix === 'ui') : null
  // Outline in the badge's colour; grey when the badge has none (offline, unknown)
  const tone = navBadge(live, d.navState).tone
  const edge = tone ? TONE[tone] : 'var(--text-dim)'
  return (
    <div
      className="npt-card"
      style={{
        borderColor: edge, overflow: 'hidden', transition: 'border-color 0.3s, box-shadow 0.3s',
        boxShadow: tone ? `0 0 14px color-mix(in srgb, ${edge} 30%, transparent)` : 'none',
      }}
    >
      <div style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 11 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-h)', whiteSpace: 'nowrap' }}>{fleetRobot.robot_id}</span>
          {d.cameraButton}
          <span className="c2-ellipsis" style={{ flex: 1, fontSize: 11, color: 'var(--text-dim)' }}>
            {d.robotMap ? mapLabel(d.robotMap) : live ? 'no map' : 'no status'}
          </span>
          {batt && (
            <Hint text={batt.charging ? "Battery, charging" : "Battery"}>
              <span
                className={batt.tone === 'bad' ? 'val-mono c2-attention' : 'val-mono'}
                style={{ alignSelf: 'center', display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, color: batt.tone ? TEXT_TONE[batt.tone] : 'var(--text-h)' }}
              >
                <BatteryIcon size={18} level={batt.level} charging={batt.charging} />{batt.text}
              </span>
            </Hint>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <Reading label="WAYPOINT" value={waypoint} clip />
          </div>
          <RobotWarn warnings={d.warnings} size={18} />
          <NavBadge live={live} navState={d.navState} />
        </div>
        <div style={{ display: 'flex', gap: 14 }}>
          <Reading label="X" value={pose?.position.x.toFixed(2)} unit="m" />
          <Reading label="Y" value={pose?.position.y.toFixed(2)} unit="m" />
          <Reading label="YAW" value={yaw} />
        </div>

        <RobotControls robot={fleetRobot} busy={d.rowBusy} onPause={d.onPause} onCancel={d.onCancel} onRelease={d.onRelease} onCharge={d.onCharge} chargeBlock={d.chargeBlock} />
        {d.rowResult && <Note color={d.rowResult.ok ? TEXT_TONE.ok : TEXT_TONE.bad}>{d.rowResult.message}</Note>}

        {alerts.map((a) => <Alert key={a.key} alert={a} d={d} />)}

        {fleetRobot.mission && (
          <button className="ms-on-robot" title="Open the mission" onClick={() => d.onOpenMission(fleetRobot.mission.mission_id)}>
            <FlagIcon size={14} style={{ flexShrink: 0, color: fleetRobot.mission.need ? TEXT_TONE.warn : 'var(--accent-bright)' }} />
            <span style={{ flex: 1, minWidth: 0 }}>
              <span className="c2-ellipsis" style={{ display: 'block', color: 'var(--text-h)', fontWeight: 600 }}>{fleetRobot.mission.label}</span>
              <span className="c2-ellipsis" style={{ display: 'block', fontSize: 11, color: fleetRobot.mission.need ? TEXT_TONE.warn : 'var(--text-dim)' }}>
                {fleetRobot.mission.need ? 'Request Intervention' : fleetRobot.mission.state === 'paused' ? 'Paused' : fleetRobot.mission.step}
              </span>
            </span>
            <span className="val-mono" style={{ fontSize: 10, color: 'var(--text-dim)' }}>{fleetRobot.mission.done}/{fleetRobot.mission.total}</span>
          </button>
        )}
        {d.run && (
          <RunBlock
            run={d.run} reached={d.reached} navState={d.navState} navPath={d.navPath}
            segmentText={d.segmentText} mapLabel={mapLabel} robotMap={d.robotMap}
          />
        )}
        {!d.running && returnLine(fleetRobot) && <Note>{returnLine(fleetRobot)}</Note>}
        {!d.run && d.running && <Note>A route is running.</Note>}
        {d.photoJob && (
          <Note color={d.photoJob.phase === 'failed' ? TEXT_TONE.bad : d.photoJob.phase === 'done' ? TEXT_TONE.ok : undefined}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              {d.photoJob.phase === 'taking' ? <Spinner size={8} /> : <CameraIcon size={12} />}{d.photoJob.message}
            </span>
          </Note>
        )}
        {d.result && <Note color={d.result.ok ? TEXT_TONE.ok : TEXT_TONE.bad}>{d.result.message}</Note>}
      </div>

      {d.reloc !== 'idle' ? (
        <RelocalizeSteps
          state={d.reloc} posePin={d.posePin} mapLabel={mapLabel} placeHint={d.placeHint}
          blocker={d.relocBlock} onCancel={d.onCancelReloc} onSend={d.onSendReloc}
        />
      ) : (
        <>
          <div style={{ display: 'flex', borderTop: '1px solid var(--border)' }}>
            <Tool guide="dashboard.relocalize" hint={d.relocBlock ?? 'Show C2 where the robot really is, on its map'} disabled={d.relocBlocked} onClick={d.onStartReloc}>
              <RelocalizeIcon size={14} />Relocalize
            </Tool>
            <Tool
              hint={uiAlert ? `${uiAlert.text}: open ${d.uiUrl} to fix it` : d.uiUrl ? `Open ${d.uiUrl} in a new tab` : 'This robot has no UI address'}
              disabled={!d.uiUrl} onClick={d.onOpenUi} attention={!!uiAlert}
            >
              <ExternalIcon size={14} />Robot UI
            </Tool>
            <Tool onClick={() => setOpen((v) => !v)} expanded={open}>
              Details<ChevronIcon size={12} up={open} />
            </Tool>
          </div>
          <div className="npt-reveal" aria-hidden={!open} style={{ gridTemplateRows: open ? '1fr' : '0fr' }}>
            <div style={{ overflow: 'hidden', minHeight: 0 }}>
              <div className="npt-reveal-body" style={{ padding: '8px 12px 10px', borderTop: '1px solid var(--border)', opacity: open ? 1 : 0 }}>
                <DetailRow label="MAP" value={live && d.robotMap ? `${mapLabel(d.robotMap)} · ${d.robotMap.slice(0, 8)}` : ''} />
                <DetailRow label="WAYPOINT ID" value={live ? fleetRobot.at_waypoint?.id : ''} />
                <DetailRow label="ROBOT MODE" value={live ? status?.robot_mode : ''} />
                <DetailRow label="LOCALIZATION" value={live ? locStatus : ''} tone={LOC_TONE[locStatus]} />
                <DetailRow label="NAVPLAN" value={live && status?.current_navplan_id ? String(status.current_navplan_id) : ''} />
                <DetailRow label="PLAN STATUS" value={live ? planStatus : ''} tone={PLAN_TONE[planStatus]} />
                <DetailRow
                  label="PROGRESS"
                  value={live && status?.navplan_waypoint_index >= 0 ? `waypoint ${status.navplan_waypoint_index + 1} / ${status.navplan_waypoint_count}` : ''}
                />
                <DetailRow label="SEGMENT" value={live ? d.segmentText : ''} />
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
