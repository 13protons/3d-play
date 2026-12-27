import { Canvas } from '@react-three/fiber';
import type { RaycasterParameters } from 'three';
import { useGraphicsStore } from '../state/graphics';
import { useModeStore } from '../state/mode';
import { useTrajectoriesStore } from '../state/trajectories';
import { MagnitudeStars } from './sky/MagnitudeStars';
import { RenderPipeline } from './RenderPipeline';
import { makeWebGPURenderer } from './webgpuRenderer';
import { Body } from './Body';
import { FlybyOverlay } from './FlybyOverlay'
import { ManeuverNodeOverlay } from './ManeuverNodeOverlay';
import { OrbitMarkers } from './OrbitMarkers';
import { OrbitPrediction } from './OrbitPrediction';
import { VehicleMarker } from './VehicleMarker';
import { VehicleOrbitPrediction } from './VehicleOrbitPrediction';
import { CameraRig } from './CameraRig';
import { RENDER_LAYERS } from './renderLayers';
import { PerfLogger } from './PerfLogger';
import { countRender } from './perfCounters';
import { PlanetTerrainTiles } from './terrain/PlanetTerrainTiles';

// Makes the 3px orbit line clickable within about 8px. An invisible wider line would do it
// too, but a transparent fat line makes three copy the whole frame.
const LINE_RAYCASTER = { params: { Line2: { threshold: 13 } } as RaycasterParameters }

export function Scene() {
  countRender('Scene');
  const bodies = useTrajectoriesStore((s) => s.bodies);
  const vehicles = useTrajectoriesStore((s) => s.vehicles);
  const active = useModeStore((s) => s.activeView === 'orbital');
  const resolutionCap = useGraphicsStore((s) => s.resolutionCap);
  const bodyIds = Object.keys(bodies);

  return (
    <Canvas
      camera={{
        position: [0, 2e7, 3e7],
        near: 1000,
        far: 1e15,
        fov: 50,
      }}
      // display: none doesn't stop R3F: a hidden canvas keeps rendering at full cost.
      frameloop={active ? 'always' : 'never'}
      dpr={[1, resolutionCap]}
      gl={makeWebGPURenderer({ antialias: false })}
      raycaster={LINE_RAYCASTER}
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        width: '100%',
        height: '100%',
      }}
    >
      <PerfLogger view='orbital' />
      <RenderPipeline withBloom withGodRays />
      <ambientLight intensity={0.04} />
      {/* Airless space: light the whole catalogue (≤ mag 6.5) fully — a limit above the faint
          cutoff + the fade band, so faint stars aren't left half-dimmed as they are at the naked-eye limit. */}
      <MagnitudeStars radius={1e14} limit={8} />
      <CameraRig />
      {bodyIds.map((id) => (
        <Body
          key={id}
          bodyId={id}
        />
      ))}
      {bodyIds.map((id) => (
        <PlanetTerrainTiles
          key={`terrain-${id}`}
          bodyId={id}
          renderLayer={RENDER_LAYERS.baseBody}
        />
      ))}
      {bodyIds.map((id) => (
        <OrbitPrediction
          key={`prediction-${id}`}
          bodyId={id}
        />
      ))}
      {Object.keys(vehicles).map((id) => (
        <VehicleMarker
          key={`vm-${id}`}
          vehicleId={id}
        />
      ))}
      {Object.keys(vehicles).map((id) => (
        <VehicleOrbitPrediction
          key={`vprediction-${id}`}
          vehicleId={id}
        />
      ))}
      {Object.keys(vehicles).map((id) => (
        <OrbitMarkers
          key={`orbitwp-${id}`}
          vehicleId={id}
        />
      ))}
      {Object.keys(vehicles).map((id) => (
        <group key={`flyby-${id}`}>
          <FlybyOverlay vehicleId={id} source="coasting" />
          <FlybyOverlay vehicleId={id} source="planned" />
        </group>
      ))}
      {Object.keys(vehicles).map((id) => (
        <ManeuverNodeOverlay
          key={`mnode-${id}`}
          vehicleId={id}
        />
      ))}
    </Canvas>
  );
}
