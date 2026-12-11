import { buildFeatureSnapshot, readFeatureResponses } from '../../shared/feature-snapshot.js';
import { sendCommand, withRole } from './game.js';

/**
 * Reads the feature center through the existing account lease. The loader is
 * deliberately limited to the commands captured from the live protocol and
 * never sends a game write command.
 */
export async function loadFeatureSnapshot(account, options = {}) {
  let reads = { responses: {}, errors: [] };
  const role = await withRole(account, async (agent, currentRole) => {
    reads = await readFeatureResponses(currentRole, (command, body, timeout) => (
      sendCommand(agent, command, body, timeout)
    ), { timeoutMs: options.timeoutMs || 15_000 });
    return currentRole;
  }, {
    timeout: options.connectTimeoutMs || 20_000,
    source: '功能中心只读',
    leaseWaitMs: options.leaseWaitMs || 0,
  });
  return buildFeatureSnapshot({
    role,
    responses: reads.responses,
    responseErrors: reads.errors,
    resourceConfig: options.resourceConfig,
    mainlinePolicy: options.mainlinePolicy,
    saltPolicy: options.saltPolicy,
    now: options.now,
  });
}
