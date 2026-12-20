// -----------------------------------------------------------------------------
// What a zone is doing right now (Home Assistant's hvac_action), from its power,
// its demand and its mode. Shared by the zone device (the operating-state
// feature read by the Gladys thermostat card) and the dashboard widget.
// -----------------------------------------------------------------------------

import { AC_MODE } from '../constants.js';

export const ACTIVITY = {
  OFF: 'off',
  IDLE: 'idle',
  HEATING: 'heating',
  COOLING: 'cooling',
  FAN: 'fan',
  DRYING: 'drying',
  UNKNOWN: 'unknown',
};

// Gladys THERMOSTAT_OPERATING_STATE (server/utils/constants.js).
export const OPERATING_STATE = {
  IDLE: 0,
  HEATING: 1,
  COOLING: 2,
};

/**
 * What a zone is doing. In auto mode, the room/setpoint gap tells heating from
 * cooling.
 * @param {object} zone `{ power, demand, mode, roomTemperature, setpoint }`
 * @returns {string} an ACTIVITY value
 */
export function computeActivity(zone) {
  if (!zone.power) return ACTIVITY.OFF;
  if (zone.demand === null || zone.demand === undefined) return ACTIVITY.UNKNOWN;
  if (!zone.demand) return ACTIVITY.IDLE;
  switch (zone.mode) {
    case AC_MODE.HEATING:
      return ACTIVITY.HEATING;
    case AC_MODE.COOLING:
      return ACTIVITY.COOLING;
    case AC_MODE.FAN:
      return ACTIVITY.FAN;
    case AC_MODE.DRYING:
      return ACTIVITY.DRYING;
    case AC_MODE.AUTO:
      if (Number.isFinite(zone.roomTemperature) && Number.isFinite(zone.setpoint)) {
        return zone.roomTemperature < zone.setpoint ? ACTIVITY.HEATING : ACTIVITY.COOLING;
      }
      return ACTIVITY.UNKNOWN;
    default:
      return ACTIVITY.UNKNOWN;
  }
}

/**
 * The Gladys operating state of a zone, or null when unknown. Gladys only knows
 * idle / heating / cooling: drying runs the cooling coil (cooling), ventilation
 * neither heats nor cools (idle).
 * @param {object} zone the zone snapshot
 * @returns {number|null}
 */
export function toOperatingState(zone) {
  switch (computeActivity(zone)) {
    case ACTIVITY.HEATING:
      return OPERATING_STATE.HEATING;
    case ACTIVITY.COOLING:
    case ACTIVITY.DRYING:
      return OPERATING_STATE.COOLING;
    case ACTIVITY.OFF:
    case ACTIVITY.IDLE:
    case ACTIVITY.FAN:
      return OPERATING_STATE.IDLE;
    default:
      return null;
  }
}
