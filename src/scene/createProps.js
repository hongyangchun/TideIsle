import * as THREE from 'three';
import { createArchitecture } from './createArchitecture.js';
import { createVegetationAndEcology } from './createVegetation.js';

/**
 * Builds and orchestrates all handcrafted procedural island props:
 * - Sprint 2 sculpted architecture (lighthouse, keeper's cottage, coastal fishing village,
 *   arched creek footbridge, lookout deck, upgraded jetty/boats, campfire camp & tide-pool details)
 * - Sprint 2 layered tropical vegetation & micro-ecology (rebuilt wind-swayed coconut palms,
 *   broadleaf canopy trees, banana plants, ferns, flowering shrubs, multi-blade grass & reeds,
 *   water lilies, hanging vines, grounded boulders, seagulls, butterflies, dragonflies & fireflies)
 */
export function createProps({ textures = null, quality = null, beamMode = null } = {}) {
  const group = new THREE.Group();
  group.name = 'IslandProps';
  const disposables = [];

  const architecture = createArchitecture(textures, disposables, quality, { beamMode });
  const ecology = createVegetationAndEcology(textures, disposables);

  group.add(architecture.group, ecology.group);

  function update(elapsedTime, celestial, tideLevel = 0) {
    architecture.update(elapsedTime, celestial, tideLevel);
    ecology.update(elapsedTime, celestial);
  }

  function dispose() {
    for (const item of disposables) {
      if (item && typeof item.dispose === 'function') {
        item.dispose();
      }
    }
  }

  return { group, update, dispose };
}
