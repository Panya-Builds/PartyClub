import { describe, expect, it } from 'vitest'
import { driftAction, targetPosition } from './sync'

describe('playback synchronization helpers', () => {
  it('accounts for time elapsed since the server sent a playing position', () => {
    const event = { action: 'play' as const, position: 18, rate: 1.5, paused: false, sequence: 3, server_time: '2026-01-01T00:00:00.000Z' }
    expect(targetPosition(event, Date.parse('2026-01-01T00:00:02.000Z'))).toBe(21)
  })

  it('does not advance a paused position', () => {
    const event = { action: 'pause' as const, position: 18, rate: 1.5, paused: true, sequence: 4, server_time: '2026-01-01T00:00:00.000Z' }
    expect(targetPosition(event, Date.parse('2026-01-01T00:01:00.000Z'))).toBe(18)
  })

  it('uses a seek for large drift and rate correction for small drift', () => {
    expect(driftAction(2, 4)).toBe('seek')
    expect(driftAction(2, 2.5)).toBe('adjust')
    expect(driftAction(2, 2.05)).toBe('none')
  })
})
