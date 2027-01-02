import { Suspense, useEffect, useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import { Vector3 } from 'three';
import type { ReactNode, RefObject } from 'react';
import type { Scene as WebGPUScene } from 'three/webgpu';
import type { AmbientLight, DirectionalLight, PointLight, Group, Mesh, MeshBasicMaterial, Object3D } from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import { useRenderRatio } from '../state/graphics';
import { useModeStore } from '../state/mode';
import { useTrajectoriesStore } from '../state/trajectories';
import { useVehicleStore } from '../state/vehicle';
import { Vessel } from './Vessel';
import { DistanceLabel } from './DistanceLabel';
import { followPivot, type Pivot } from './followPivot';
import { feltG, gShake } from './gShake';
import { allFinite } from './finite';
import type { BodyMeta, VehicleMeta } from '../state/trajectories';
import { evaluateCurve } from '../sim/curves';
import { evaluateCurveVelocity } from '../sim/curves';
import { computeFlightReferenceFrame, northAlongY, rotationAxisFromAxialTilt, surfaceFrame } from '../sim/vehicle/referenceFrame';
import {
  distantBodyApparentScale,
  DISTANT_BODY_APPARENT_SCALE,
  projectDistantSphere,
  type SunOccluder,
  sunCoverageFraction,
  type Vec3,
  VEHICLE_SUN_LIGHT_MAX_INTENSITY,
  vehicleSceneSunLightIntensity,
  vehicleSceneSunLightPosition,
} from './lighting';
import { lookAround, surroundings } from './surroundings';
import { BodyMaterial } from './BodyMaterial';
import { FLAME_COLOR, flameLight } from './flame';
import { Smoke } from './Smoke';
import { Loading } from './Loading';
import { WarmUp } from './WarmUp';
import { LAMP_COLOR, LAMPS, lampStrength, padLamps } from './padLamps';
import { PlacedModels } from './PlacedModels';
import { CraftDebugAxes } from './CraftDebugAxes';
import { craftOutline, SINGLE_BODY } from './craftShadow';
import { nearestOutside } from './nearestOutside';
import { aimShadow, BESIDE, castersRadius, craftShadowMap, sunPastShadowMaps, towardSun } from './sunShadows';
import { cameraUpLerpAlpha, turnCameraUp, surfaceCameraPosition } from './cameraSmoothing';
import { orbitOverGround } from './cameraClamp';
import { toBodyFixed } from '../sim/terrain/bodyFrame';
import { standingAt } from '../sim/terrain/tile';
import { groundUnder } from '../state/terrain';
import { bodySurfaceOrientationEuler, vehicleBodyTransform } from './rotation';
import { RENDER_LAYERS } from './renderLayers';
import { PlanetTerrainTiles } from './terrain/PlanetTerrainTiles';
import type { TerrainTilesHandle } from './terrain/PlanetTerrainTiles';
import { UNDER_TILES } from './terrain/terrainLodPolicy';
import { createBodySurfaceGeometry } from './bodySurfaceGeometry';
import { FrameDriver } from './FrameDriver'
import { PerfLogger } from './PerfLogger';
import { countRender } from './perfCounters';
import { VehicleSky } from './sky/VehicleSky';
import { RenderPipeline } from './RenderPipeline';
import { makeWebGPURenderer } from './webgpuRenderer';

const SUN_RENDER_DISTANCE = 5e8;

// How far the vehicle camera may orbit out from the craft, as a multiple of the
// parent body's radius. Tiny bodies cap on radius; larger ones hit the absolute
// distance cap below first. Surveying the whole system is the orbital map's job (V key).
// Falls back when there's no parent body.
const VEHICLE_VIEW_MAX_RADII = 0.4;
const VEHICLE_VIEW_MAX_DISTANCE_FALLBACK = 2e7;

// Absolute zoom-out cap, scene units == metres: keep the camera within 10 km of the craft so the
// sky-dome illusion holds — beyond this the planet starts reading as a ball and the camera-locked
// sky stops being convincing. Anything wider is the orbital map's job.
const VEHICLE_VIEW_MAX_DISTANCE = 10_000;

/** Metres that the camera stays clear of the craft's hull. `orbitOverGround` stops it at the ground. */
const VEHICLE_VIEW_CLEARANCE = 2.5;
/** For a craft not known yet. */
const VEHICLE_VIEW_MIN_DISTANCE = 4;

// Default camera standoff from the craft, scene units == metres. Tangent (horizontal,
// toward the south) and height (along radial-out) from the tracked point — the craft's
// centre of mass. ~62 m out at ~15° elevation: a ~24 m stack spans the frame from just
// under the top HUD to just above the nav ball, its widest part ~50 css px across, with
// the horizon in the upper quarter so a launch still reads as a launch. Well clear of
// the clamp to 2 m over the ground.
const VEHICLE_DEFAULT_STANDOFF = { tangent: 60, height: 16.7 };

/**
 * Walk up from vehicleParentId to root, collecting ancestors and their direct children.
 * Example: vehicle parentId='earth' -> returns ['earth', 'sun', 'moon']
 */
function getCelestialHierarchy(bodies: Record<string, BodyMeta>, vehicleParentId: string): string[] {
  const result = new Set<string>();
  const allBodies = Object.values(bodies);

  // Walk up from vehicleParentId to root, collecting ancestors
  let currentId: string | null = vehicleParentId;
  const ancestors: string[] = [];
  while (currentId) {
    ancestors.push(currentId);
    result.add(currentId);
    const body: BodyMeta | undefined = bodies[currentId];
    currentId = body?.parentId ?? null;
  }

  // Add all direct children of each ancestor
  for (const ancestorId of ancestors) {
    for (const body of allBodies) {
      if (body.parentId === ancestorId) {
        result.add(body.id);
      }
    }
  }

  return Array.from(result);
}

function VehicleBody({
  bodyId,
  vehicleId,
  visibleBodyIds,
  tilesRef,
}: {
  bodyId: string;
  vehicleId: string;
  visibleBodyIds: string[];
  /** The parent body's drawn ground. */
  tilesRef: RefObject<TerrainTilesHandle | null>;
}) {
  const spinGroupRef = useRef<Group>(null);
  const meshRef = useRef<Mesh>(null);
  const body = useTrajectoriesStore((s) => s.bodies[bodyId]);
  const isParent = useTrajectoriesStore((s) => s.vehicles[vehicleId]?.parentId === bodyId);
  const radius = body?.radius;
  const surfaceGeometry = useMemo(() => (radius != null ? createBodySurfaceGeometry(radius) : undefined), [radius]);

  useFrame(() => {
    if (useModeStore.getState().activeView !== 'vehicle') return;

    const mesh = meshRef.current;
    if (!mesh) return;
    mesh.layers.set(RENDER_LAYERS.baseBody);
    const spinGroup = spinGroupRef.current;

    const store = useTrajectoriesStore.getState();
    const { curves } = store;
    const t = store.getSimTime();

    const bodyCurve = curves[bodyId];
    const vehicleCurve = curves[vehicleId];
    if (!bodyCurve || !vehicleCurve) return;
    const bodyPos = evaluateCurve(bodyCurve, t);
    const vehiclePos = evaluateCurve(vehicleCurve, t);
    const vehicleDistance = Math.hypot(
      bodyPos[0] - vehiclePos[0],
      bodyPos[1] - vehiclePos[1],
      bodyPos[2] - vehiclePos[2],
    );
    const apparentScale = distantBodyApparentScale(
      vehicleDistance,
      body.radius,
      DISTANT_BODY_APPARENT_SCALE,
    );
    const renderBody =
      body.emissive ?
        projectDistantSphere(
          vehiclePos as Vec3,
          bodyPos as Vec3,
          body.radius * apparentScale,
          SUN_RENDER_DISTANCE,
        )
      : null;

    // Floating origin centered on vehicle. Keep placement on the rotating group
    // so spin/tilt changes texture orientation without rotating body position.
    const scenePosition: [number, number, number] =
      renderBody ?
        renderBody.position
      : [bodyPos[0] - vehiclePos[0], bodyPos[1] - vehiclePos[1], bodyPos[2] - vehiclePos[2]];
    const transform = vehicleBodyTransform(scenePosition);
    if (spinGroup) spinGroup.position.set(...transform.groupPosition);
    mesh.position.set(...transform.meshPosition);

    // Non-emissive bodies render at real positions; distant ones inflate in
    // place by the same perceptual factor as the sun (see lighting.ts).
    const scale = renderBody ? renderBody.radius / body.radius : apparentScale;
    spinGroup?.scale.setScalar(scale);

    if (spinGroup) {
      spinGroup.rotation.set(
        ...bodySurfaceOrientationEuler({
          rotationPhase: body.rotationPhase,
          angularVelocity: body.angularVelocity,
          simTime: t,
          axialTilt: body.axialTilt,
        }),
      );
    }

    // True-geometry covered fraction of the sun's disc (0 clear → 1 totality),
    // independent of the drawn exaggeration: the sun dims with its uncovered
    // photosphere area, so partial phases fade smoothly and totality goes dark.
    const sunCoverage =
      body.emissive ?
        sunCoverageFraction(
          vehiclePos as Vec3,
          bodyPos as Vec3,
          body.radius,
          visibleBodyIds
            .filter((id) => id !== bodyId)
            .map((id): SunOccluder | null => {
              const occluder = store.bodies[id];
              const occluderCurve = curves[id];
              if (!occluder || !occluderCurve) return null;
              return {
                id,
                position: evaluateCurve(occluderCurve, t) as Vec3,
                radius: occluder.radius,
              };
            })
            .filter((occluder): occluder is SunOccluder => occluder !== null),
        )
      : 0;

    mesh.scale.setScalar(spinGroup && isParent && tilesRef.current?.update(spinGroup) ? UNDER_TILES : 1);

    if (body.emissive && mesh.material && 'opacity' in mesh.material) {
      const material = mesh.material as MeshBasicMaterial;
      // Dim with coverage but keep a corona remnant: at totality the occluder's
      // depth-tested disc blacks out the centre and the ~12% leftover reads as
      // the corona ring around its silhouette.
      material.opacity = 1 - sunCoverage * 0.88;
      material.transparent = sunCoverage > 0;
    }
  });

  if (!body) return null;

  return (
    <group>
      <group ref={spinGroupRef}>
        <mesh
          ref={meshRef}
          geometry={surfaceGeometry}
        >
          <BodyMaterial body={body} rim={isParent ? 'none' : 'limb'} />
        </mesh>
        {isParent && !body.emissive && <PlacedModels body={body} />}
      </group>
      {isParent && !body.emissive && <PlanetTerrainTiles ref={tilesRef} body={body} craft />}
    </group>
  );
}

// How quickly the sun light chases its occlusion target (per second). ~6/s
// settles in a few tenths of a second: fast enough to read as entering shadow,
// slow enough not to pop in a single frame.
const SUN_LIGHT_EASE_RATE = 6;

const ORIGIN = new Vector3();

// Lights are on all layers, those of the shadow passes too: what one pass lacks, the materials first drawn after it lack for good.
function VehicleSunLight({ vehicleId, visibleBodyIds }: { vehicleId: string; visibleBodyIds: string[] }) {
  const lightRef = useRef<DirectionalLight>(null);
  const scene = useThree((s) => s.scene);

  useFrame((_, delta) => {
    if (useModeStore.getState().activeView !== 'vehicle') return;

    const light = lightRef.current;
    if (!light) return;
    light.layers.enableAll();

    const store = useTrajectoriesStore.getState();
    const { curves, bodies } = store;
    const t = store.getSimTime();
    const sun = Object.values(bodies).find((body) => body.emissive);
    const sunCurve = sun ? curves[sun.id] : undefined;
    const vehicleCurve = curves[vehicleId];
    if (!sun || !sunCurve || !vehicleCurve) return;

    const sunPos = evaluateCurve(sunCurve, t) as Vec3;
    const vehiclePos = evaluateCurve(vehicleCurve, t) as Vec3;
    const sunCoverage = sunCoverageFraction(
      vehiclePos,
      sunPos,
      sun.radius,
      visibleBodyIds
        .filter((id) => id !== sun.id)
        .map((id): SunOccluder | null => {
          const occluder = bodies[id];
          const occluderCurve = curves[id];
          if (!occluder || !occluderCurve) return null;
          return {
            id,
            position: evaluateCurve(occluderCurve, t) as Vec3,
            radius: occluder.radius,
          };
        })
        .filter((occluder): occluder is SunOccluder => occluder !== null),
    );
    const lightPosition = vehicleSceneSunLightPosition(vehiclePos, sunPos, SUN_RENDER_DISTANCE);
    light.position.set(...lightPosition);
    towardSun.copy(light.position).normalize();
    aimShadow(craftShadowMap, ORIGIN, castersRadius(scene));
    // Ease toward the coverage target so shadow entry/exit sweeps instead of
    // popping; partial eclipse phases dim the world proportionally.
    const target = vehicleSceneSunLightIntensity(sunCoverage);
    light.intensity += (target - light.intensity) * Math.min(1, delta * SUN_LIGHT_EASE_RATE);
    const parent = bodies[store.vehicles[vehicleId]?.parentId ?? ''];
    const parentCurve = parent && curves[parent.id];
    if (parentCurve) {
      const [x, y, z] = evaluateCurve(parentCurve, t);
      lookAround(parent, [vehiclePos[0] - x, vehiclePos[1] - y, vehiclePos[2] - z], towardSun, light.intensity / VEHICLE_SUN_LIGHT_MAX_INTENSITY);
    }
  });

  return (
    <directionalLight
      ref={lightRef}
      intensity={0}
      castShadow
      shadow-shadowNode={sunPastShadowMaps}
    />
  );
}

/** The light of the exhaust on the craft itself, weaker than on the ground, as the engine hides most of the flame. */
function FlameLight() {
  const ref = useRef<PointLight>(null);
  useFrame(() => {
    if (!ref.current) return;
    ref.current.layers.enableAll();
    ref.current.position.copy(flameLight.middle);
    ref.current.intensity = flameLight.candela.value / 20;
  });
  return <pointLight ref={ref} color={FLAME_COLOR as unknown as [number, number, number]} intensity={0} />;
}

/** The launch pad's floodlights, for craft; the pad works out its own. They are always there, as their number is part of every part's shader. */
function PadFloodlights() {
  const groupRef = useRef<Group>(null);
  useFrame(() => {
    groupRef.current?.children.forEach((light, i) => {
      light.layers.enableAll();
      light.position.copy(padLamps.places[i].value);
      (light as PointLight).intensity = lampStrength();
    });
  });
  return <group ref={groupRef}>{LAMPS.map((_, i) => <pointLight key={i} color={LAMP_COLOR as unknown as [number, number, number]} intensity={0} />)}</group>;
}

function VehicleAmbientLight() {
  const lightRef = useRef<AmbientLight>(null);

  // Render layers don't change after mount — set them once instead of per frame.
  useEffect(() => {
    lightRef.current?.layers.enableAll();
  }, []);

  return (
    <ambientLight
      ref={lightRef}
      intensity={0.04}
    />
  );
}

function VehicleMesh() {
  countRender('VehicleMesh');
  const groupRef = useRef<Group>(null);
  const flameRef = useRef<Mesh>(null);
  const vehicleId = useTrajectoriesStore((s) => s.playerVehicleId);
  const showRotationAxes = useModeStore((s) => s.showRotationAxes);
  const hasParts = useVehicleStore((s) => (vehicleId ? !!s.models[vehicleId]?.parts : false));

  // Read the high-frequency control state imperatively each frame instead of
  // subscribing to it (which would re-render this tree ~100x/s). Same pattern
  // the orbital Body uses to keep itself off React's render path.
  useFrame(() => {
    const group = groupRef.current;
    if (!group) return;
    setLayerRecursively(group, RENDER_LAYERS.vehicle);
    if (!vehicleId) return;
    const controls = useTrajectoriesStore.getState().vehicleControls[vehicleId];
    if (!controls) return;
    if (allFinite(controls.orientation)) {
      const [x, y, z, w] = controls.orientation;
      group.quaternion.set(x, y, z, w);
    }
    if (flameRef.current) flameRef.current.visible = controls.throttle > 0;
  });

  // Multi-part craft: Vessel assembles the parts and (when debug is on) hosts the
  // FlightDebugOverlay inside its oriented / CoM-pivoted / vehicle-layer group.
  if (hasParts && vehicleId) {
    return <Vessel vehicleId={vehicleId} />;
  }

  // shortcut: a point mass touches the ground with its centre, so this stands on that point and turns about
  // its foot; give the craft a length in VehicleStructure.singleBody when it should turn about its middle.
  return (
    <group ref={groupRef}>
      <mesh position={[0, 0, SINGLE_BODY.length / 2]} rotation={[Math.PI / 2, 0, 0]} castShadow receiveShadow>
        <cylinderGeometry args={[1.4, SINGLE_BODY.radius, SINGLE_BODY.length, 16]} />
        <meshStandardMaterial color='#cccccc' />
      </mesh>
      <mesh
        ref={flameRef}
        position={[0, 0, -1.5]}
        visible={false}
      >
        <sphereGeometry args={[1.5, 12, 8]} />
        <meshBasicMaterial color='#ff8a18' />
      </mesh>
      {showRotationAxes && vehicleId && <VehicleDebugAxes vehicleId={vehicleId} />}
    </group>
  );
}

/** Metres. Farther off, a stage is less than a pixel. */
const DRAWN_WITHIN = 30_000;

/** Every craft but the player's, where it flies beside that one: other craft, and pieces that were dropped. */
function NearbyCraft() {
  const debris = useTrajectoriesStore((s) => s.debris);
  const vehicles = useTrajectoriesStore((s) => s.vehicles);
  const playerId = useTrajectoriesStore((s) => s.playerVehicleId);
  return (
    <>
      {debris.map((id) => <CraftBeside key={id} id={id} name='Dropped stage' />)}
      {Object.values(vehicles).filter(({ id }) => id !== playerId).map(({ id, name }) => <CraftBeside key={id} id={id} name={name} />)}
    </>
  );
}

function CraftBeside({ id, name }: { id: string; name: string }) {
  const ref = useRef<Group>(null);
  useFrame(() => {
    const { curves, playerVehicleId, getSimTime } = useTrajectoriesStore.getState();
    const [own, player] = [curves[id], curves[playerVehicleId]];
    if (!ref.current || !own || !player) return;
    const t = getSimTime();
    const [x, y, z] = evaluateCurve(player, t);
    const [ownX, ownY, ownZ] = evaluateCurve(own, t);
    ref.current.position.set(ownX - x, ownY - y, ownZ - z);
    ref.current.visible = ref.current.position.length() < DRAWN_WITHIN;
  });
  return (
    <group ref={ref} visible={false} userData={{ [BESIDE]: true }}>
      <Vessel vehicleId={id} />
      <DistanceLabel name={name} />
    </group>
  );
}

/** Debug-only; isolated so its per-tick control subscription re-renders just the
 * axes, not the whole VehicleMesh tree. Not mounted during normal play. */
function VehicleDebugAxes({ vehicleId }: { vehicleId: string }) {
  const controls = useTrajectoriesStore((s) => s.vehicleControls[vehicleId]);
  return (
    <group scale={7}>
      <CraftDebugAxes
        length={3}
        aeroForceWorld={controls?.aeroForceWorld}
        orientation={controls?.orientation}
      />
    </group>
  );
}

/**
 * Enable the renderable layers on the main camera so the RenderPipeline's single
 * `pass` draws base body, terrain overlay, and vehicle into one coherent depth
 * buffer. This replaces the old manual per-layer multi-pass loop with its
 * inter-pass depth clears; the vehicle canvas uses a reversed-Z depth buffer so the
 * near vehicle and far planet coexist across the wide near/far range without
 * z-fighting (what the depth clear used to paper over).
 */
function EnableSceneLayers() {
  const camera = useThree((s) => s.camera);
  useEffect(() => {
    enableRenderableLayers(camera.layers);
  }, [camera]);
  return null;
}

function VehicleSceneContent() {
  const tilesRef = useRef<TerrainTilesHandle>(null);
  const playerVehicle = useTrajectoriesStore((s): VehicleMeta | undefined => s.vehicles[s.playerVehicleId]);
  const bodies = useTrajectoriesStore((s) => s.bodies);

  const visibleBodyIds = playerVehicle ? getCelestialHierarchy(bodies, playerVehicle.parentId) : [];

  return (
    <>
      <VehicleAmbientLight />
      <VehicleSky />
      <VehicleViewControls tilesRef={tilesRef} />
      {/* God-rays replace the lens flare: the same sun glow + terrain/planet
          occlusion the flare approximated, but anchored to the real sun and
          shadowed by the actual scene depth. */}
      <RenderPipeline
        withBloom
        withGodRays
        reversedDepth
        godRaysOrigin='vehicle'
      />
      <EnableSceneLayers />
      <VehicleMesh />
      <NearbyCraft />
      <Smoke />
      <WarmUp tilesRef={tilesRef} />
      {playerVehicle && (
        <VehicleSunLight
          vehicleId={playerVehicle.id}
          visibleBodyIds={visibleBodyIds}
        />
      )}
      <PadFloodlights />
      <FlameLight />
      {playerVehicle &&
        visibleBodyIds.map((id) => (
          // The others are far off, and may come later.
          <Suspense key={id} fallback={id === playerVehicle.parentId ? <Loading /> : null}>
            <VehicleBody
              bodyId={id}
              vehicleId={playerVehicle.id}
              visibleBodyIds={visibleBodyIds}
              tilesRef={tilesRef}
            />
          </Suspense>
        ))}
    </>
  );
}

const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)');

function VehicleViewControls({ tilesRef }: { tilesRef: RefObject<TerrainTilesHandle | null> }) {
  const controlsRef = useRef<OrbitControlsImpl>(null);
  const targetUpRef = useRef(new Vector3(0, 1, 0));
  const surfaceCameraInitializedRef = useRef(false);
  const keptPositionRef = useRef<Vector3 | null>(null);
  const pivotRef = useRef<Pivot | null>(null);
  const camera = useThree((s) => s.camera);

  // Cap zoom-out (reactive: re-evaluates if the parent changes), clamped to 10 km below.
  const parentRadius = useTrajectoriesStore((s) => {
    const vehicle = s.vehicles[s.playerVehicleId];
    const parent = vehicle ? s.bodies[vehicle.parentId] : undefined;
    return parent?.radius;
  });
  // Floor at the min so a tiny parent body (radius < ~6 m) can't push maxDistance below
  // minDistance, which leaves OrbitControls zoom in an undefined state.
  const maxDistance = Math.max(
    VEHICLE_VIEW_MIN_DISTANCE,
    Math.min(
      parentRadius != null ? parentRadius * VEHICLE_VIEW_MAX_RADII : VEHICLE_VIEW_MAX_DISTANCE_FALLBACK,
      VEHICLE_VIEW_MAX_DISTANCE,
    ),
  );

  useFrame((_, delta) => {
    const store = useTrajectoriesStore.getState();
    const vehicle = store.vehicles[store.playerVehicleId];
    if (!vehicle) return;
    const parent = store.bodies[vehicle.parentId];
    const vehicleCurve = store.curves[vehicle.id];
    const parentCurve = store.curves[vehicle.parentId];
    if (!parent || !vehicleCurve || !parentCurve) return;

    const t = store.getSimTime();
    const vehiclePosition = evaluateCurve(vehicleCurve, t) as Vec3;
    const parentPosition = evaluateCurve(parentCurve, t) as Vec3;
    const vehicleVelocity = evaluateCurveVelocity(vehicleCurve, t) as Vec3;
    const parentVelocity = evaluateCurveVelocity(parentCurve, t) as Vec3;
    const controls = store.vehicleControls[vehicle.id];
    const surfaceState = controls?.surfaceState ?? 'flying';
    const relativePosition: Vec3 = [
      vehiclePosition[0] - parentPosition[0],
      vehiclePosition[1] - parentPosition[1],
      vehiclePosition[2] - parentPosition[2],
    ];
    const relativeVelocity: Vec3 = [
      vehicleVelocity[0] - parentVelocity[0],
      vehicleVelocity[1] - parentVelocity[1],
      vehicleVelocity[2] - parentVelocity[2],
    ];
    const parentRotationAxis = rotationAxisFromAxialTilt(parent.axialTilt);
    const frame = computeFlightReferenceFrame({
      relativePosition,
      relativeVelocity,
      parentRadius: parent.radius,
      parentGm: parent.gm,
      parentAngularVelocity: parent.angularVelocity,
      parentRotationAxis,
      surfaceState,
    });

    // No camera co-rotation while landed: the sim co-rotates the vehicle with the
    // surface (worker.ts rotatingSurfaceState), and the planet/terrain render at
    // (bodyPos − vehiclePos) spun by the body's absolute orientation — the same
    // rotation the orbital view uses — so the crust point under the craft already
    // renders fixed at the scene origin. Rotating the camera too would double the
    // spin and make the ground appear to slide backwards (west). Sunrise still
    // happens: the sun direction sweeps across the fixed surface as the planet turns.

    const targetUp =
      frame.mode === 'surface' ?
        ([frame.radialOut[0], frame.radialOut[1], frame.radialOut[2]] as const)
      : ([0, northAlongY(parent.axialTilt), 0] as const);
    targetUpRef.current.set(targetUp[0], targetUp[1], targetUp[2]);
    if (surfaceState !== 'flying') {
      // Wall-clock-paced lerp can't keep up with sim-time-paced radialOut
      // rotation under warp, leaving a constant tilt lag. Snap once landed —
      // smoothing only matters during the orbital↔surface transition.
      camera.up.copy(targetUpRef.current).normalize();
    } else {
      turnCameraUp(camera.up, targetUpRef.current, cameraUpLerpAlpha(delta));
    }
    if (frame.mode === 'surface' && !surfaceCameraInitializedRef.current) {
      // Default to a low three-quarter view from the south (north toward screen-top),
      // at VEHICLE_DEFAULT_STANDOFF: close enough that the parts' baked detail (rib
      // rings, bell nozzles, heat shield) reads without orbiting in, and shallow
      // enough that the horizon lands in the upper quarter of the frame — at the old
      // ~51° elevation the horizon sat outside the 25° half-FOV at every distance, so
      // the craft floated on a featureless ground wash.
      const tangent = surfaceFrame(relativePosition, parentRotationAxis);
      const south: Vec3 = tangent ? [-tangent.north[0], -tangent.north[1], -tangent.north[2]] : [0, 0, 0];
      camera.position.set(
        ...surfaceCameraPosition(
          frame.radialOut,
          south,
          VEHICLE_DEFAULT_STANDOFF.tangent,
          VEHICLE_DEFAULT_STANDOFF.height,
        ),
      );
      surfaceCameraInitializedRef.current = true;
    }
    if (controlsRef.current) pivotRef.current = followPivot(pivotRef.current, controls, camera.position, controlsRef.current.target, delta);
    // Keep the camera outside the planet (its centre is at -relativePosition in this
    // vehicle-origin frame) so you can look around freely — even up at the sky — without
    // it dropping below the ground. Replaces the old flat tangent-plane clamp that
    // pinned the camera above the vehicle and made looking up impossible. Harmless when
    // flying (the camera is far from the planet centre, so it never engages).
    // By the drawn ground, which can be coarser and higher than the finest held; until there is any, by that.
    if (controlsRef.current) {
      const [x, y, z] = relativePosition;
      if (controls) {
        const { foot, nose, radius } = craftOutline(useVehicleStore.getState().models[vehicle.id], controls);
        controlsRef.current.minDistance = nearestOutside(camera.position, foot, nose, radius + VEHICLE_VIEW_CLEARANCE);
      }
      if (keptPositionRef.current) camera.position.copy(keptPositionRef.current);
      keptPositionRef.current = orbitOverGround(controlsRef.current, [-x, -y, -z], (out) => {
        const direction = toBodyFixed(out, parent, t);
        const drawn = tilesRef.current?.heightUnder(direction);
        if (drawn !== undefined) return parent.radius + drawn;
        const held = groundUnder(parent.id, direction);
        return parent.radius + (held ? standingAt(held, direction, parent.radius) : 0);
      }, surfaceState === 'flying');
      // Turned only after the controls have aimed it, which they do anew each frame. By sim time, so that a pause holds it still.
      if (controls && store.warpRate === 1 && !REDUCED_MOTION.matches) {
        const [up, aside] = gShake(feltG(controls), t);
        camera.rotateX(up);
        camera.rotateY(aside);
      }
    }
    if (frame.mode !== 'surface') {
      surfaceCameraInitializedRef.current = false;
    }
  });

  return (
    <OrbitControls
      ref={controlsRef}
      // It would slide the craft out of view, with no way back.
      enablePan={false}
      minDistance={VEHICLE_VIEW_MIN_DISTANCE}
      maxDistance={maxDistance}
    />
  );
}

export function VehicleScene({ children }: { children?: ReactNode }) {
  const active = useModeStore((s) => s.activeView === 'vehicle');
  const dpr = useRenderRatio();

  return (
    <div
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        width: '100%',
        height: '100%',
        display: active ? 'block' : 'none',
      }}
    >
      <Canvas
        camera={{
          // Same standoff as the surface default, so a scenario that starts in orbit
          // (where the surface initialization never runs) frames the craft just as
          // close.
          position: [0, VEHICLE_DEFAULT_STANDOFF.height, VEHICLE_DEFAULT_STANDOFF.tangent],
          near: 0.5,
          far: 1e9,
          fov: 50,
        }}
        frameloop='never'
        shadows='percentage'
        dpr={dpr}
        gl={makeWebGPURenderer({ reversedDepthBuffer: true, antialias: false, alpha: false })}
        onCreated={({ scene }) => { (scene as WebGPUScene).environmentNode = surroundings; }}
        style={{ width: '100%', height: '100%' }}
      >
        <FrameDriver active={active} />
        <PerfLogger view='vehicle' />
        <VehicleSceneContent />
        {children}
      </Canvas>
    </div>
  );
}

function enableRenderableLayers(layers: { enable: (layer: number) => void }) {
  layers.enable(RENDER_LAYERS.baseBody);
  layers.enable(RENDER_LAYERS.terrainOverlay);
  layers.enable(RENDER_LAYERS.vehicle);
}

function setLayerRecursively(object: Object3D, layer: number) {
  object.layers.set(layer);
  for (const child of object.children) setLayerRecursively(child, layer);
}
