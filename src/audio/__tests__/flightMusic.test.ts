import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CUES, MusicDirector, fallTime, type FlightMoment } from '../flightMusic'

const pad: FlightMoment = { surface: 'landed', bodyId: 'earth', orbiting: false, arriving: false, away: false, burning: false, secondsToGround: Infinity }
const climb: FlightMoment = { ...pad, surface: 'flying', burning: true }
const orbit: FlightMoment = { ...pad, surface: 'flying', orbiting: true }
const coast: FlightMoment = { ...pad, surface: 'flying', away: true }
const falling: FlightMoment = { ...climb, secondsToGround: 60 }
const landed = pad
const crashed: FlightMoment = { ...pad, surface: 'crashed' }

/** Flies each leg for its seconds and tells what started and stopped, and when. A piece ends when a leg says so. */
function fly(legs: [FlightMoment, number, 'ends'?][]) {
  const director = new MusicDirector()
  const log: string[] = []
  let now = 0
  for (const [moment, seconds, ends] of legs) {
    for (let t = 0; t < seconds; t += 0.25) {
      now += 0.25
      const { stop, start } = director.step(moment, 0.25)
      if (stop !== undefined) log.push(`${Math.round(now)} stop`)
      if (start) log.push(`${Math.round(now)} ${start.file.split('.')[0]}`)
    }
    if (ends) director.ended()
  }
  return log
}

describe('flight music', () => {
  it('has a file for every cue', () => {
    for (const { file } of Object.values(CUES)) expect(existsSync(`public/audio/${file}`), file).toBe(true)
  })

  it('follows a flight from the pad to orbit', () => {
    expect(fly([[pad, 30], [climb, 300, 'ends'], [climb, 60], [orbit, 210, 'ends'], [orbit, 130]])).toEqual(['37 affirmations', '390 clair-de-lune', '720 gymnopedie-1'])
  })

  it('fades the launch music just before orbit, and starts the next the moment it is reached, mid-burn', () => {
    const arriving = { ...climb, arriving: true }
    expect(fly([[pad, 1], [climb, 100], [arriving, 4], [{ ...orbit, burning: true }, 20], [orbit, 20]])).toEqual(['8 affirmations', '101 stop', '105 clair-de-lune'])
  })

  it('clears quickly for an orbit nobody saw coming', () => {
    expect(fly([[pad, 1], [climb, 100], [orbit, 20]])).toEqual(['8 affirmations', '101 stop', '102 clair-de-lune'])
  })

  it('stays silent on the pad, and when the craft only settles there', () => {
    expect(fly([[{ ...climb, burning: false }, 1], [pad, 5], [climb, 2], [pad, 200]])).toEqual([])
  })

  it('starts with the background music in a mission that begins in space', () => {
    expect(fly([[orbit, 10]])).toEqual(['7 gymnopedie-1'])
    expect(fly([[coast, 10]])).toEqual(['7 drift'])
  })

  it('keeps playing through a burn', () => {
    expect(fly([[orbit, 30], [{ ...orbit, burning: true }, 60], [orbit, 30]])).toEqual(['7 gymnopedie-1'])
  })

  it('celebrates an orbit round each new body, once', () => {
    const moon = { ...orbit, bodyId: 'moon' }
    expect(fly([[orbit, 30], [coast, 30], [{ ...moon, burning: true }, 10], [moon, 210, 'ends'], [{ ...moon, burning: true }, 10], [moon, 130]])).toEqual([
      '7 gymnopedie-1', '30 stop', '37 drift', '60 stop', '61 clair-de-lune', '400 gymnopedie-1',
    ])
  })

  it('lets the orbit piece finish before the coast', () => {
    expect(fly([[pad, 1], [climb, 300, 'ends'], [orbit, 20], [coast, 50, 'ends'], [coast, 10]])).toEqual(['8 affirmations', '301 clair-de-lune', '378 drift'])
  })

  it('goes quiet on the way down, then plays the approach and the landing', () => {
    const descent = { ...climb, burning: false, secondsToGround: 900 }
    expect(fly([[orbit, 30], [descent, 60], [falling, 60], [climb, 60], [landed, 30]])).toEqual([
      '7 gymnopedie-1', '35 stop', '97 affirmations', '210 stop', '217 bach-prelude-1',
    ])
  })

  it('does not start the landing over when the craft bounces', () => {
    expect(fly([[orbit, 30], [falling, 60], [landed, 1], [falling, 2], [landed, 10]]).filter((line) => line.includes('bach'))).toHaveLength(1)
  })

  it('does not start the launch music over when a launch is aborted', () => {
    expect(fly([[pad, 1], [climb, 40], [falling, 40], [landed, 10]])).toEqual(['8 affirmations', '81 stop', '88 bach-prelude-1'])
  })

  it('plays the crash and landing music once', () => {
    for (const after of [crashed, landed]) expect(fly([[pad, 1], [climb, 40], [after, 130, 'ends'], [after, 300]])).toHaveLength(3)
  })

  it('takes no dip or turn on the way up for a final approach', () => {
    expect(fly([[pad, 1], [climb, 310, 'ends'], [falling, 30], [climb, 60], [orbit, 30]])).toEqual(['8 affirmations', '401 clair-de-lune'])
  })

  it('lets a piece that ends while it fades delay nothing', () => {
    const director = new MusicDirector()
    const starts: string[] = []
    const run = (flight: FlightMoment, seconds: number) => {
      for (let t = 0; t < seconds; t += 0.25) {
        const { start } = director.step(flight, 0.25)
        if (start) starts.push(start.file)
      }
    }
    run(orbit, 10)
    run(coast, 2)
    director.ended()
    run(coast, 10)
    expect(starts).toEqual(['gymnopedie-1.mid', 'drift.mid'])
  })

  it('does not celebrate falling into an orbit without a burn', () => {
    const home: FlightMoment = { ...orbit, bodyId: 'moon' }
    expect(fly([[home, 20, 'ends'], [{ ...coast, bodyId: 'moon' }, 30], [orbit, 30]])).toEqual(['7 gymnopedie-1', '27 drift', '50 stop', '57 gymnopedie-1'])
  })

  it('cuts dead for a crash', () => {
    expect(fly([[pad, 1], [climb, 40], [crashed, 60]])).toEqual(['8 affirmations', '41 stop', '48 chopin-prelude-4'])
  })
})

describe('fallTime', () => {
  it('matches a fall on the Moon', () => {
    // 1.62 m/s² from 1000 m at rest: 35 s.
    expect(fallTime(1000, 1e-9, 0, 1_737_400, 4.9028e12)).toBeCloseTo(35.1, 0)
  })

  it('is far longer for a craft nearly in orbit', () => {
    expect(fallTime(15_000, 5, 1670, 1_752_400, 4.9028e12)).toBeGreaterThan(500)
    expect(fallTime(15_000, -5, 0, 1_752_400, 4.9028e12)).toBe(Infinity)
  })
})
