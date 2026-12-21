import * as THREE from 'three';
import { createArchitecture } from './createArchitecture.js';
import { createVegetationAndEcology } from './createVegetation.js';
import { createLifeAmbience } from './createLifeAmbience.js';

/**
 * Builds and orchestrates all handcrafted procedural island props:
 * - Sprint 2 sculpted architecture (lighthouse, keeper's cottage, coastal fishing village,
 *   arched creek footbridge, lookout deck, upgraded jetty/boats, campfire camp & tide-pool details)
 * - Sprint 2 layered tropical vegetation & micro-ecology (rebuilt wind-swayed coconut palms,
 *   broadleaf canopy trees, banana plants, ferns, flowering shrubs, multi-blade grass & reeds,
 *   water lilies, hanging vines, grounded boulders, seagulls, butterflies, dragonflies & fireflies)
 * - F5 living ambience (perched gulls, migratory V-flock, tide-pool anemones/snails,
 *   near-shore fish schools and the default-off dolphin pod)
 */
export function createProps({ textures = null, quality = null, beamMode = null, storyModes = null } = {}) {
  const group = new THREE.Group();
  group.name = 'IslandProps';
  const disposables = [];

  const architecture = createArchitecture(textures, disposables, quality, { beamMode, storyModes });
  const ecology = createVegetationAndEcology(textures, disposables);
  const life = createLifeAmbience({ quality });

  group.add(architecture.group, ecology.group, life.group);

  function update(elapsedTime, celestial, tideLevel = 0) {
    architecture.update(elapsedTime, celestial, tideLevel);
    ecology.update(elapsedTime, celestial);
    life.update(elapsedTime, celestial, tideLevel);
  }

  function dispose() {
    life.dispose();
    for (const item of disposables) {
      if (item && typeof item.dispose === 'function') {
        item.dispose();
      }
    }
  }

  return { group, update, dispose, getLifeState: life.getLifeState, story: architecture.story };
}
