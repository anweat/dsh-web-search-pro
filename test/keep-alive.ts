import { after } from 'node:test'

/**
 * Keep this test file's event loop alive until its tests are done.
 *
 * The budget timers in src/login-profile.ts are unref'd on purpose, so they never hold a host process open. Tests that
 * hand them a promise that never settles therefore leave the loop with nothing referenced: on Node 22 the file then ends
 * with "Promise resolution is still pending but the event loop has already resolved" and every later test is cancelled
 * (Node 24 happens to keep the loop alive). One referenced timer, cleared after the file's last test, covers it.
 */
export function keepEventLoopAlive(): void {
  const timer = setInterval(() => {}, 60_000)
  after(() => clearInterval(timer))
}
