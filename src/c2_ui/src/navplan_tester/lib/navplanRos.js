// View-only robot streams for the C2 page (from goaway_ui's navplan tester). Commands
// (relocalize, navplan) go through c2_fleet from phase 3, never from the browser.
import { Topic } from 'roslib'
import { ros } from '../../services/rosbridge'
import { decodeLaserScanCdr } from '../../lib/rosCdr'

// Epoch ms: never 0, and well inside JS's 2^53 safe-integer range.
export function nextNavplanId() {
  return Date.now()
}

/**
 * The 2D scan AMCL localizes against, for overlaying on the map.
 *
 * cbor-raw is load-bearing. rosbridge shares one ROS subscription per topic between all
 * clients, and the first subscriber fixes it as raw or decoded. Lichtblick shows
 * /utlidar/scan and always asks for cbor-raw, so asking for anything else here means
 * whichever page opens second gets nothing. See lib/rosCdr.js.
 *
 * Points are in base_footprint, so drawing them on a map needs the robot's map pose.
 */
export function subscribeLaserScan(onScan) {
  const topic = new Topic({
    ros,
    name: '/utlidar/scan',
    messageType: 'sensor_msgs/LaserScan',
    compression: 'cbor-raw',
    throttle_rate: 150,
    queue_length: 1,
  })
  let warned = false
  topic.subscribe((msg) => {
    try {
      onScan(decodeLaserScanCdr(msg.bytes))
    } catch (err) {
      // Once, not per scan
      if (!warned) console.error('[navplanRos] /utlidar/scan decode failed:', err)
      warned = true
    }
  })
  return () => topic.unsubscribe()
}
