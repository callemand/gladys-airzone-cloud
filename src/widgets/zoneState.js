// -----------------------------------------------------------------------------
// Last known thermostat state of every Airzone zone, fed by the polls.
//
// The Gladys features of a zone carry power, setpoint, room temperature and
// humidity, but not what the dashboard thermostat widget also needs: whether
// the zone is actually calling for air (heating / cooling / idle), the system
// mode on the zones that cannot change it, and the list of available modes.
// The polls already read all of that from Airzone: it is kept here, in memory,
// instead of costing a second request.
// -----------------------------------------------------------------------------

import { getLocalZoneAddress, getInstallationId } from '../devices/common.js';

const zones = new Map();
let changeListener = null;

// The fields whose change must be pushed to an open widget right away (the
// tiles bound to device features follow the published states on their own).
const WATCHED_FIELDS = ['power', 'mode', 'demand', 'setpoint', 'controlsMode'];

/**
 * Store the snapshot read by a poll (or written by a widget action).
 * @param {object} device the Gladys device, as sent with the poll
 * @param {object} snapshot the zone snapshot (readZoneSnapshot / readLocalZoneSnapshot)
 */
export function rememberZone(device, snapshot) {
  const previous = zones.get(device.external_id);
  const next = {
    ...(previous || {}),
    ...Object.fromEntries(Object.entries(snapshot).filter(([, value]) => value !== null)),
    // null is meaningful for these two: "unknown" must override a stale value
    demand: snapshot.demand,
    availableModes: snapshot.availableModes,
    device,
    updatedAt: Date.now(),
  };
  zones.set(device.external_id, next);
  const changed = !previous || WATCHED_FIELDS.some((field) => previous[field] !== next[field]);
  if (changed && changeListener) {
    changeListener(device.external_id);
  }
}

/**
 * Update some fields of a known zone (optimistic update after a command).
 * @param {string} externalId the device external id
 * @param {object} patch the fields to change
 */
export function patchZone(externalId, patch) {
  const current = zones.get(externalId);
  if (current) {
    rememberZone(current.device, { ...current, ...patch });
  }
}

/**
 * The last known state of a zone, or undefined before its first poll.
 * @param {string} externalId the device external id
 * @returns {object|undefined}
 */
export function getZone(externalId) {
  return zones.get(externalId);
}

/**
 * The zone that controls the operation mode of the system a zone belongs to
 * (the zone itself when it is the master one).
 * @param {string} externalId the device external id
 * @returns {object|undefined}
 */
export function findModeMaster(externalId) {
  const zone = zones.get(externalId);
  if (!zone) {
    return undefined;
  }
  if (zone.controlsMode) {
    return zone;
  }
  const sameSystem = (candidate) => {
    try {
      if (getInstallationId(candidate.device) !== getInstallationId(zone.device)) {
        return false;
      }
    } catch {
      return false;
    }
    const a = getLocalZoneAddress(candidate.device);
    const b = getLocalZoneAddress(zone.device);
    // Without system numbers, the installation is the best match available.
    return !a || !b || a.systemId === b.systemId;
  };
  return [...zones.values()].find((candidate) => candidate.controlsMode && sameSystem(candidate));
}

/**
 * Propagate a new system mode to every known zone of the same system.
 * @param {object} master the master zone
 * @param {number} mode the Gladys AC mode
 */
export function propagateMode(master, mode) {
  [...zones.values()]
    .filter((zone) => zone === master || findModeMaster(zone.device.external_id) === master)
    .forEach((zone) => patchZone(zone.device.external_id, { mode }));
}

/**
 * Register the function called when a watched field of a zone changes.
 * @param {(externalId: string) => void} listener
 */
export function onZoneChange(listener) {
  changeListener = listener;
}

/** Test helper: forget every zone. */
export function resetZones() {
  zones.clear();
  changeListener = null;
}
