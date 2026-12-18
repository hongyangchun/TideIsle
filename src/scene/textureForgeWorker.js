import { computeForgeJobData } from './textureForge.js';

/**
 * Off-main-thread texture-forge upgrade worker.
 * Receives { id, name, size, albedoOnly }, generates PBR pixel arrays with pure JS,
 * and transfers the resulting ArrayBuffers back to the main thread.
 */
self.onmessage = (event) => {
  const { id, name, size, albedoOnly } = event.data || {};
  try {
    const t0 = performance.now();
    const data = computeForgeJobData(name, size, { albedoOnly });
    const ms = performance.now() - t0;
    const transfer = [];
    if (data.albedo?.buffer) transfer.push(data.albedo.buffer);
    if (data.normal?.buffer) transfer.push(data.normal.buffer);
    if (data.orm?.buffer) transfer.push(data.orm.buffer);
    self.postMessage({ id, name, size, albedoOnly, data, ms }, transfer);
  } catch (err) {
    self.postMessage({ id, error: String((err && err.message) || err) });
  }
};
