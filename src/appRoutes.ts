export const mainPath = '/main';
export const editorPath = '/editor';
export const creditsPath = '/credits';
export const testHudPath = '/_test/hud';

export function editorScenePath(sceneId: string): string {
  return `/editor/${encodeURIComponent(sceneId)}`;
}

export function playScenePath(sceneId: string): string {
  return `/play/${encodeURIComponent(sceneId)}`;
}

/** Flies a ship the player saved. */
export function flyShipPath(shipId: string): string {
  return `/fly/${encodeURIComponent(shipId)}`;
}

/** The mission a player's own ship starts in: on the pad, with an orbit to reach. */
export const shipTestMission = 'mercury-orbit';

/**
 * Built-in scenarios usable as a starting body set for a new scene. Excludes
 * `jpl-ecliptic` scenarios, whose stored axes don't match the editor's y-up
 * orbital-element conventions.
 */
export const editorBaseScenarios = [
  { id: 'sun-earth-moon', label: 'Sun-Earth-Moon' },
  { id: 'inner-solar-system', label: 'Inner Solar System' },
  { id: 'two-stage-ascent', label: 'Two-Stage Ascent' },
] as const;
export const spikeEarthPath = '/_spike/earth';
export const spikeDawnPath = '/_spike/dawn';
export const spikeAtmospherePath = '/_spike/atmosphere';
export const spikePartsPath = '/_spike/parts';
export const spikeAudioPath = '/_spike/audio';

export const scenarios = [
  { id: 'moon-landing', label: 'Mission: Land on the Moon' },
  { id: 'moon-orbit', label: 'Mission: Orbit the Moon' },
  { id: 'sun-earth-moon', label: 'Launch: Sun-Earth-Moon' },
  { id: 'inner-solar-system', label: 'Launch: Inner Solar System' },
  { id: 'full-solar-system', label: 'Launch: Full Solar System' },
  { id: 'two-stage-ascent', label: 'Launch: Two-Stage Ascent' },
  { id: 'finned-rocket', label: 'Launch: Finned Rocket' },
  { id: 'mercury-first-stage', label: 'Launch: Mercury Kit, First Stage' },
  { id: 'mercury-orbit', label: 'Launch: Mercury Kit, Orbit' },
  { id: 'mountain-valley', label: 'Launch: Mountain Valley' },
  { id: 'river-bank', label: 'Launch: River Bank' },
  { id: 'lake-shore', label: 'Launch: Lake Shore' },
] as const;

export const mainMenuLinks = [
  { label: 'HUD Playground', path: testHudPath },
  { label: 'Earth Spike', path: spikeEarthPath },
  { label: 'Dawn Spike', path: spikeDawnPath },
  { label: 'Atmosphere Spike', path: spikeAtmospherePath },
  { label: 'Parts Sandbox', path: spikePartsPath },
  { label: 'Listening Room', path: spikeAudioPath },
  { label: 'Credits', path: creditsPath },
] as const;

export type ScenarioId = (typeof scenarios)[number]['id'];

export type AppRoute =
  | { type: 'main' }
  | { type: 'test-hud' }
  | { type: 'mission'; scenarioId: ScenarioId }
  | { type: 'not-found'; scenarioId?: string };

export function isKnownScenarioId(scenarioId: string): scenarioId is ScenarioId {
  return scenarios.some((scenario) => scenario.id === scenarioId);
}

export function missionPath(scenarioId: string): string {
  return `/mission/${scenarioId}`;
}

export function parseAppRoute(pathname: string): AppRoute {
  if (pathname === mainPath) return { type: 'main' };
  if (pathname === testHudPath) return { type: 'test-hud' };

  const missionMatch = pathname.match(/^\/mission\/([^/]+)$/);
  if (missionMatch) {
    const scenarioId = decodeURIComponent(missionMatch[1]);
    return isKnownScenarioId(scenarioId) ? { type: 'mission', scenarioId } : { type: 'not-found', scenarioId };
  }

  return { type: 'not-found' };
}
