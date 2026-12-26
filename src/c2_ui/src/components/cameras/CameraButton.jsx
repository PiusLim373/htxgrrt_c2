import { isOpen } from '../../lib/cameras'
import { IconBtn } from '../dashboard/ui'
import { VideoIcon } from '../ui/Icons'

// Beside a robot's name: opens or closes its camera in the right panel.
export function CameraButton({ robot, cams }) {
  const open = isOpen(cams.state, robot.robot_id)
  const blocked = !robot.cameras?.length ? 'This robot has no cameras' : !robot.online ? 'Robot is offline' : null
  return (
    <IconBtn
      size={24} active={open} disabled={!open && Boolean(blocked)}
      hint={open ? 'Close its camera' : blocked ?? 'Show its camera'}
      label={`Camera of ${robot.robot_id}`}
      onClick={() => cams.toggle(robot.robot_id)}
    >
      <VideoIcon size={14} />
    </IconBtn>
  )
}
