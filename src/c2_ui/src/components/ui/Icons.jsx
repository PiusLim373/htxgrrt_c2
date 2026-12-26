// One line-icon set for the C2 pages: 24-unit grid, stroked in currentColor. No emoji.

function Svg({ size = 16, children, ...rest }) {
  return (
    <svg
      width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...rest}
    >
      {children}
    </svg>
  )
}

// A battery filled to level (0-100); charging: a lightning bolt instead of the fill.
export const BatteryIcon = ({ level = 0, charging = false, ...p }) => (
  <Svg {...p}>
    <rect x="2" y="7" width="18" height="10" rx="2" />
    <path d="M22 11v2" />
    {charging
      ? <path d="M12.6 8.2 8.4 12.6h3l-1.2 3.4 4.4-4.6h-3z" fill="currentColor" stroke="none" />
      : level > 0 && <rect x="4.5" y="9.5" width={Math.max(1, 13 * level / 100)} height="5" rx="0.5" fill="currentColor" stroke="none" />}
  </Svg>
)

// A quadruped standing: body on top, head forward, legs as "< <".
export const StandingIcon = (p) => (
  <Svg {...p}>
    <rect x="3" y="7" width="14" height="5" rx="1.5" />
    <path d="M17 9h2.5l1.5-2" />
    <path d="M7.5 12 5 15.5 7.5 19" />
    <path d="M15.5 12 13 15.5 15.5 19" />
  </Svg>
)

// Localized: a pin on the map.
export const MapPinIcon = (p) => (
  <Svg {...p}>
    <path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z" />
    <circle cx="12" cy="10" r="2.3" />
  </Svg>
)

export const PauseIcon = (p) => (
  <Svg {...p}>
    <path d="M9 5v14M15 5v14" />
  </Svg>
)

export const PlayIcon = (p) => (
  <Svg {...p}>
    <path d="M7 4.5v15l12-7.5z" />
  </Svg>
)

// A lightning bolt: send to a charger
export const BoltIcon = (p) => (
  <Svg {...p}>
    <path d="M13 2 4 14h7l-1 8 9-12h-7z" />
  </Svg>
)
// On to the next one
export const SkipIcon = (p) => (
  <Svg {...p}>
    <path d="m6 5 9 7-9 7zM18.5 5v14" />
  </Svg>
)

export const RobotIcon = (p) => (
  <Svg {...p}>
    <rect x="4" y="8" width="16" height="11" rx="2" />
    <path d="M12 8V4M9 13h.01M15 13h.01" />
  </Svg>
)

export const StopIcon = (p) => (
  <Svg {...p}>
    <rect x="5.5" y="5.5" width="13" height="13" rx="1.5" fill="currentColor" />
  </Svg>
)

export const CheckIcon = (p) => (
  <Svg {...p}>
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </Svg>
)

export const XIcon = (p) => (
  <Svg {...p}>
    <path d="M6 6l12 12M18 6 6 18" />
  </Svg>
)

// Focus on the robot.
export const TargetIcon = (p) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="7" />
    <circle cx="12" cy="12" r="2.5" fill="currentColor" />
    <path d="M12 1v4M12 19v4M1 12h4M19 12h4" />
  </Svg>
)

// The lidar scan: a radar sweep; slashed when hidden.
export const LidarIcon = ({ off = false, ...p }) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="9" />
    <circle cx="12" cy="12" r="4.5" strokeDasharray="2 2.2" />
    <path d="M12 12 18.4 5.6" />
    <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" />
    {off && <path d="M3 3l18 18" />}
  </Svg>
)

// Follow the robot's map.
export const FollowIcon = (p) => (
  <Svg {...p}>
    <path d="M12 3 19 20l-7-4-7 4z" />
  </Svg>
)

export const CameraIcon = (p) => (
  <Svg {...p}>
    <path d="M4 8h3l1.5-2.5h7L17 8h3v11H4z" />
    <circle cx="12" cy="13.5" r="3.3" />
  </Svg>
)

export const WarnIcon = (p) => (
  <Svg {...p}>
    <path d="M12 3.5 22 20H2z" />
    <path d="M12 10v4.5" />
    <circle cx="12" cy="17.3" r="0.6" fill="currentColor" />
  </Svg>
)

// The same sign, solid: on a robot that needs someone, as on its map marker (drawWarnSign)
export const WarnSignIcon = (p) => (
  <Svg {...p}>
    <path d="M12 3.5 22 20H2z" fill="currentColor" />
    <path d="M12 10v4.5" stroke="#1B1328" />
    <circle cx="12" cy="17.3" r="0.6" fill="#1B1328" stroke="#1B1328" />
  </Svg>
)

// Maps out of date: two sheets with a sync arrow.
export const MapsIcon = (p) => (
  <Svg {...p}>
    <path d="M3 6.5 9 4l6 2.5L21 4v13.5L15 20l-6-2.5L3 20z" />
    <path d="M9 4v13.5M15 6.5V20" />
  </Svg>
)

export const ChevronIcon = ({ up = false, ...p }) => (
  <Svg {...p} strokeWidth="2.4">
    <path d={up ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6'} />
  </Svg>
)

// Relocalize: set the robot's pose again.
export const RelocalizeIcon = (p) => (
  <Svg {...p}>
    <path d="M20 12a8 8 0 1 1-2.4-5.7" />
    <path d="M20 4v4h-4" />
    <circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none" />
  </Svg>
)

// Go through links: dots joined by a path.
export const LinksIcon = (p) => (
  <Svg {...p}>
    <circle cx="5" cy="18" r="2" />
    <circle cx="12" cy="7" r="2" />
    <circle cx="19" cy="16" r="2" />
    <path d="M6.2 16.3 10.8 8.8M13.3 8.6l4.6 5.8" />
  </Svg>
)

// Placed by auto match: can't be moved by hand.
export const LockIcon = (p) => (
  <Svg {...p}>
    <rect x="5" y="11" width="14" height="9" rx="1.8" />
    <path d="M8 11V8a4 4 0 0 1 8 0v3" />
  </Svg>
)

// Released from a station: an open padlock.
export const UnlockIcon = (p) => (
  <Svg {...p}>
    <rect x="5" y="11" width="14" height="9" rx="1.8" />
    <path d="M8 11V8a4 4 0 0 1 7.6-1.7" />
  </Svg>
)

// Open in a new tab: a square with an arrow out.
export const ExternalIcon = (p) => (
  <Svg {...p}>
    <path d="M14 4h6v6" />
    <path d="M20 4 11 13" />
    <path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
  </Svg>
)

// Four tiles: every map side by side.
export const GridIcon = (p) => (
  <Svg {...p}>
    <rect x="3" y="3" width="7.5" height="7.5" rx="1" />
    <rect x="13.5" y="3" width="7.5" height="7.5" rx="1" />
    <rect x="3" y="13.5" width="7.5" height="7.5" rx="1" />
    <rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1" />
  </Svg>
)

// Stacked sheets: maps laid on top of each other.
export const LayersIcon = (p) => (
  <Svg {...p}>
    <path d="M12 3 2 8l10 5 10-5z" />
    <path d="m2 12 10 5 10-5" />
    <path d="m2 16 10 5 10-5" />
  </Svg>
)

// One sheet: a single map.
export const SheetIcon = (p) => (
  <Svg {...p}>
    <rect x="4" y="4" width="16" height="16" rx="1.5" />
  </Svg>
)

// A window with a right-hand panel: show the side panel.
export const PanelIcon = (p) => (
  <Svg {...p}>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M15 4v16" />
  </Svg>
)

// Push the panel away to the right: hide it.
export const PanelHideIcon = (p) => (
  <Svg {...p}>
    <path d="M4 12h11" />
    <path d="m11 8 4 4-4 4" />
    <path d="M20 4v16" />
  </Svg>
)

// A floppy disk: save.
export const SaveIcon = (p) => (
  <Svg {...p}>
    <path d="M5 3h11l4 4v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 1-2z" />
    <path d="M8 3v5h7V3" />
    <rect x="7" y="13" width="10" height="6" rx="1" />
  </Svg>
)

// Rows: the list view.
export const ListIcon = (p) => (
  <Svg {...p}>
    <path d="M9 6h11" />
    <path d="M9 12h11" />
    <path d="M9 18h11" />
    <circle cx="4.5" cy="6" r="1" fill="currentColor" />
    <circle cx="4.5" cy="12" r="1" fill="currentColor" />
    <circle cx="4.5" cy="18" r="1" fill="currentColor" />
  </Svg>
)

// Three dots: more actions.
export const MoreIcon = (p) => (
  <Svg {...p}>
    <circle cx="5" cy="12" r="1.3" fill="currentColor" />
    <circle cx="12" cy="12" r="1.3" fill="currentColor" />
    <circle cx="19" cy="12" r="1.3" fill="currentColor" />
  </Svg>
)

// An open eye: names are shown (press to hide).
export const EyeIcon = (p) => (
  <Svg {...p}>
    <path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12z" />
    <circle cx="12" cy="12" r="3" />
  </Svg>
)

// A struck-out eye: names are hidden (press to show).
export const EyeOffIcon = (p) => (
  <Svg {...p}>
    <path d="M10.6 5.6A10 10 0 0 1 12 5.5c6.5 0 10 6.5 10 6.5a17 17 0 0 1-3 3.8" />
    <path d="M6.6 6.6C3.6 8.5 2 12 2 12s3.5 6.5 10 6.5a9.7 9.7 0 0 0 5.4-1.6" />
    <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
    <path d="m3 3 18 18" />
  </Svg>
)

export const PlusIcon = (p) => (
  <Svg {...p}>
    <path d="M12 5v14M5 12h14" />
  </Svg>
)

export const TrashIcon = (p) => (
  <Svg {...p}>
    <path d="M4 7h16M10 11v6M14 11v6M6 7l1 12.5a1.5 1.5 0 0 0 1.5 1.5h7a1.5 1.5 0 0 0 1.5-1.5L18 7M9 7V4.5a.5.5 0 0 1 .5-.5h5a.5.5 0 0 1 .5.5V7" />
  </Svg>
)

// Turn on screen: an arc with its arrow head.
export const RotateIcon = (p) => (
  <Svg {...p}>
    <path d="M20 12a8 8 0 1 1-2.6-5.9" />
    <path d="M20 4v5h-5" />
  </Svg>
)

export const RotateLeftIcon = (p) => (
  <Svg {...p}>
    <path d="M4 12a8 8 0 1 0 2.6-5.9" />
    <path d="M4 4v5h5" />
  </Svg>
)

// Move by hand: four arrows.
export const MoveIcon = (p) => (
  <Svg {...p}>
    <path d="M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3" />
  </Svg>
)

export const CopyIcon = (p) => (
  <Svg {...p}>
    <rect x="9" y="9" width="11" height="11" rx="2" />
    <path d="M5 15H4a1 1 0 0 1-1-1V5a2 2 0 0 1 2-2h9a1 1 0 0 1 1 1v1" />
  </Svg>
)

export const PasteIcon = (p) => (
  <Svg {...p}>
    <path d="M8 5H6a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1h-2" />
    <rect x="8" y="3" width="8" height="4" rx="1" />
    <path d="M12 11v6M9 14l3 3 3-3" />
  </Svg>
)

// Match again: two chasing arrows.
export const RefreshIcon = (p) => (
  <Svg {...p}>
    <path d="M20 11a8 8 0 0 0-14.3-4.3L4 8.5M4 13a8 8 0 0 0 14.3 4.3l1.7-1.8" />
    <path d="M4 4v4.5h4.5M20 20v-4.5h-4.5" />
  </Svg>
)

export const SunIcon = (p) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
  </Svg>
)

export const MoonIcon = (p) => (
  <Svg {...p}>
    <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />
  </Svg>
)

export const SearchIcon = (p) => (
  <Svg {...p}>
    <circle cx="11" cy="11" r="6.5" />
    <path d="m16 16 4.5 4.5" />
  </Svg>
)

export const ClockIcon = (p) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7.5V12l3 2" />
  </Svg>
)

export const InfoIcon = (p) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 11v5M12 8h.01" />
  </Svg>
)

export const ErrorIcon = (p) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="m9 9 6 6M15 9l-6 6" />
  </Svg>
)

export const FlagIcon = (p) => (
  <Svg {...p}>
    <path d="M5 21V4M5 4h11l-2 4 2 4H5" />
  </Svg>
)

export const DownloadIcon = (p) => (
  <Svg {...p}>
    <path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 20h14" />
  </Svg>
)

// A video camera: a robot's live view.
export const VideoIcon = (p) => (
  <Svg {...p}>
    <rect x="2.5" y="6" width="13" height="12" rx="2" />
    <path d="m15.5 10.5 6-3.5v10l-6-3.5" />
  </Svg>
)

export const VideoOffIcon = (p) => (
  <Svg {...p}>
    <rect x="2.5" y="6" width="13" height="12" rx="2" />
    <path d="m15.5 10.5 6-3.5v10l-6-3.5" />
    <path d="M3 3l18 18" />
  </Svg>
)

export const ExpandIcon = (p) => (
  <Svg {...p}>
    <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
  </Svg>
)

// Something that can be dragged.
export const GripIcon = (p) => (
  <Svg {...p}>
    <path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01" strokeWidth="3" />
  </Svg>
)
