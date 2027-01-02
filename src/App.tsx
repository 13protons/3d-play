import { lazy, Suspense, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Navigate, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { useModeStore } from './state/mode';
import { useTrajectoriesStore } from './state/trajectories';
import { loadBodyResolveMeta, startSim, startSimWithScenario, stopSim } from './state/bridge';
import { loadScene } from './state/scenarioStorage';
import { loadShip } from './state/shipStorage';
import { resolveScene } from './data/sceneDraft';
import { MainMenu } from './ui/MainMenu';
import { ClockTrouble } from './ui/ClockTrouble';
import { Credits } from './ui/Credits';
import { HudTestPage } from './ui/HudTestPage';
import { Flight } from './modes/Flight';
import { SceneList } from './modes/SceneList';
import { SceneEditor } from './modes/SceneEditor';
import { creditsPath, editorPath, shipTestMission, isKnownScenarioId, mainPath, missionPath, spikeEarthPath, spikeDawnPath, spikeAtmospherePath, spikePartsPath, spikeAudioPath, testHudPath } from './appRoutes';

// Lazy so the TSL spike deps stay out of the main flight bundle.
const EarthSpikePage = lazy(() => import('./spike/EarthSpike').then((m) => ({ default: m.EarthSpikePage })));
const DawnSpikePage = lazy(() => import('./spike/DawnSpike').then((m) => ({ default: m.DawnSpikePage })));
const AtmosphereSpikePage = lazy(() => import('./spike/AtmosphereSpike').then((m) => ({ default: m.AtmosphereSpikePage })));
const AudioSpikePage = lazy(() => import('./spike/AudioSpike').then((m) => ({ default: m.AudioSpikePage })));
const PartsSandboxPage = lazy(() => import('./parts/Sandbox').then((m) => ({ default: m.PartsSandboxPage })));

export default function App() {
  return (
    <Routes>
      <Route
        path='/'
        element={
          <Navigate
            to={mainPath}
            replace
          />
        }
      />
      <Route
        path={mainPath}
        element={<MainRoute />}
      />
      <Route
        path={creditsPath}
        element={<Credits />}
      />
      <Route
        path={testHudPath}
        element={<HudTestPage />}
      />
      <Route
        path={spikeEarthPath}
        element={
          <Suspense
            fallback={
              <div style={{ position: 'absolute', inset: 0, background: '#000', color: '#888', padding: 16 }}>
                LOADING EARTH SPIKE
              </div>
            }
          >
            <EarthSpikePage />
          </Suspense>
        }
      />
      <Route
        path={spikeDawnPath}
        element={
          <Suspense
            fallback={
              <div style={{ position: 'absolute', inset: 0, background: '#000', color: '#888', padding: 16 }}>
                LOADING DAWN SPIKE
              </div>
            }
          >
            <DawnSpikePage />
          </Suspense>
        }
      />
      <Route
        path={spikeAtmospherePath}
        element={
          <Suspense
            fallback={
              <div style={{ position: 'absolute', inset: 0, background: '#000', color: '#888', padding: 16 }}>
                LOADING ATMOSPHERE SPIKE
              </div>
            }
          >
            <AtmosphereSpikePage />
          </Suspense>
        }
      />
      <Route
        path={spikePartsPath}
        element={
          <Suspense
            fallback={
              <div style={{ position: 'absolute', inset: 0, background: '#000', color: '#888', padding: 16 }}>
                LOADING PARTS SANDBOX
              </div>
            }
          >
            <PartsSandboxPage />
          </Suspense>
        }
      />
      <Route
        path={spikeAudioPath}
        element={
          <Suspense
            fallback={
              <div style={{ position: 'absolute', inset: 0, background: '#000', color: '#888', padding: 16 }}>
                LOADING LISTENING ROOM
              </div>
            }
          >
            <AudioSpikePage />
          </Suspense>
        }
      />
      <Route
        path={editorPath}
        element={<SceneList />}
      />
      <Route
        path='/editor/:sceneId'
        element={<SceneEditor />}
      />
      <Route
        path='/play/:id'
        element={<PlayRoute prepare={prepareScene} />}
      />
      <Route
        path='/fly/:id'
        element={<PlayRoute prepare={prepareShip} />}
      />
      <Route
        path='/mission/:scenarioId'
        element={<MissionRoute />}
      />
      <Route
        path='*'
        element={<NotFound />}
      />
    </Routes>
  );
}

function MainRoute() {
  const navigate = useNavigate();
  const enterMenu = useModeStore((s) => s.enterMenu);

  useEffect(() => {
    stopSim();
    enterMenu();
  }, [enterMenu]);

  return <MainMenu onLaunch={(scenarioId) => navigate(missionPath(scenarioId))} />;
}

function MissionRoute() {
  const { scenarioId } = useParams();
  const enterFlight = useModeStore((s) => s.enterFlight);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');

  useEffect(() => {
    if (!scenarioId || !isKnownScenarioId(scenarioId)) return;
    const missionScenarioId = scenarioId;

    let cancelled = false;

    async function launchMission() {
      setStatus('loading');
      stopSim();
      try {
        await startSim(missionScenarioId);
        if (!cancelled) {
          enterFlight(missionScenarioId);
          setStatus('ready');
        }
      } catch (error) {
        if (!cancelled) {
          console.error(error);
          setStatus('failed');
        }
      }
    }

    void launchMission();

    return () => {
      cancelled = true;
      stopSim();
    };
  }, [enterFlight, scenarioId]);

  if (!scenarioId || !isKnownScenarioId(scenarioId)) {
    return (
      <NotFound
        title='Unknown mission'
        detail={scenarioId ? `No mission exists for ${scenarioId}.` : undefined}
      />
    );
  }

  if (status === 'failed') {
    return (
      <NotFound
        title='Mission failed to load'
        detail={`Could not load ${scenarioId}.`}
      />
    );
  }

  if (status === 'loading') return <LoadingMission scenarioId={scenarioId} />;

  return <Flight />;
}

/** Loads what is to be flown, and returns how to start it. */
type Prepare = (id: string) => Promise<() => Promise<unknown>>;

async function prepareScene(id: string) {
  const draft = loadScene(id);
  if (!draft) throw new Error(`No saved scene: ${id}`);
  const meta = await loadBodyResolveMeta(Object.keys(draft.bodies));
  return () => startSimWithScenario(resolveScene(draft, meta));
}

async function prepareShip(id: string) {
  const ship = loadShip(id);
  if (!ship) throw new Error(`No saved ship: ${id}`);
  return () => startSim(shipTestMission, ship);
}

/** Flies something the player made. */
function PlayRoute({ prepare }: { prepare: Prepare }) {
  const { id } = useParams();
  const enterFlight = useModeStore((s) => s.enterFlight);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');

  useEffect(() => {
    if (!id) return;
    let cancelled = false;

    async function start() {
      setStatus('loading');
      stopSim();
      try {
        const launch = await prepare(id!);
        if (cancelled) return;
        await launch();
        if (!cancelled) {
          enterFlight(id!);
          setStatus('ready');
        }
      } catch (error) {
        if (!cancelled) {
          console.error(error);
          setStatus('failed');
        }
      }
    }

    void start();
    return () => {
      cancelled = true;
      stopSim();
    };
  }, [enterFlight, id, prepare]);

  if (status === 'failed') {
    return <NotFound title='Flight failed to load' detail={`Could not fly ${id}.`} />;
  }
  if (status === 'loading') return <LoadingMission scenarioId={id ?? ''} />;
  return <Flight />;
}

function LoadingMission({ scenarioId }: { scenarioId: string }) {
  const waitingForTerrain = useTrajectoriesStore((s) => s.waitingForTerrain);
  return (
    <Shell>
      <div style={{ opacity: 0.6, fontSize: 11 }}>{waitingForTerrain ? 'LOADING TERRAIN' : 'LOADING MISSION'}</div>
      <div style={{ marginBottom: 24 }}>{scenarioId}</div>
      <ClockTrouble />
      <BackToMain />
    </Shell>
  );
}

function NotFound({ title = 'Not found', detail }: { title?: string; detail?: string }) {
  return (
    <Shell>
      <div style={{ fontSize: 28, marginBottom: 8 }}>{title}</div>
      {detail && <div style={{ opacity: 0.65, marginBottom: 24 }}>{detail}</div>}
      <BackToMain />
    </Shell>
  );
}

function BackToMain() {
  const navigate = useNavigate();
  return (
    <button
      onClick={() => navigate(mainPath)}
      style={{
        padding: '10px 20px',
        background: 'rgba(100,180,255,0.15)',
        color: 'white',
        border: '1px solid rgba(100,180,255,0.4)',
        borderRadius: 6,
        cursor: 'pointer',
        fontFamily: 'monospace',
      }}
    >
      Back to main
    </button>
  );
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        height: '100vh',
        background: '#0a0a12',
        color: 'white',
        fontFamily: 'monospace',
      }}
    >
      {children}
    </div>
  );
}
