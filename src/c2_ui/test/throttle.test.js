import { mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { createThrottle } from '../src/lib/c2Throttle.js'

test('pokes faster than the wait still fire, once per wait', () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  let n = 0
  const t = createThrottle(300, () => { n += 1 })
  for (let i = 0; i < 10; i++) { t.poke(); mock.timers.tick(100) }
  assert.equal(n, 3)
  t.cancel()
  mock.timers.reset()
})

test('cancel drops a pending call', () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  let n = 0
  const t = createThrottle(300, () => { n += 1 })
  t.poke(); t.cancel(); mock.timers.tick(1000)
  assert.equal(n, 0)
  mock.timers.reset()
})
