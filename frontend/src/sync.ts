export type PlaybackEvent = { action: 'play' | 'pause' | 'seek' | 'rate'; position: number; rate: number; paused: boolean; sequence: number; server_time?: string }

export function targetPosition(event: PlaybackEvent, receivedAt = Date.now()): number {
  if (event.paused || !event.server_time) return event.position
  const eventTime = new Date(event.server_time).getTime()
  const elapsed = Number.isFinite(eventTime) ? Math.max(0, receivedAt - eventTime) / 1000 : 0
  return event.position + elapsed * event.rate
}

export function driftAction(current: number, target: number): 'seek' | 'adjust' | 'none' {
  const drift = Math.abs(current - target)
  if (drift > 1.25) return 'seek'
  if (drift > 0.18) return 'adjust'
  return 'none'
}
