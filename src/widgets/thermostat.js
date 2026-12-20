// -----------------------------------------------------------------------------
// Dashboard widget "Thermostat Airzone" (manifest widget key `thermostat`).
//
// A Home Assistant-like thermostat card for one Airzone zone, within the
// vocabulary Gladys renders for integration widgets (no HTML, no drag dial):
//
//   [ gauge: setpoint ]  [ room temperature ]  [ humidity ]     <- live tiles
//   Activity  Heating / Cooling / Idle / Off                     <- status
//   Mode      Heating / Cooling / Fan / Dry / Auto
//   Zone      On / Off
//   [ − ]  [ + ]  [ Turn off ]  [ Mode… ]                        <- buttons
//
// The tiles are bound to the zone's Gladys features, so they follow the
// published states in real time. The status rows and the buttons come from the
// last poll (src/widgets/zoneState.js); a change of power, mode, demand or
// setpoint nudges the open widgets to refresh.
// -----------------------------------------------------------------------------

import { AC_MODE, FEATURE_CODES, DEFAULT_TEMPERATURE_STEP } from '../constants.js';
import { findModeMaster, getZone, patchZone, propagateMode } from './zoneState.js';

export const THERMOSTAT_WIDGET_KEY = 'thermostat';

// What the zone is doing right now, like Home Assistant's hvac_action.
export const ACTIVITY = {
  OFF: 'off',
  IDLE: 'idle',
  HEATING: 'heating',
  COOLING: 'cooling',
  FAN: 'fan',
  DRYING: 'drying',
  UNKNOWN: 'unknown',
};

const TEXTS = {
  en: {
    setpoint: 'Setpoint',
    room: 'Temperature',
    humidity: 'Humidity',
    activity: 'Activity',
    mode: 'Mode',
    zone: 'Zone',
    on: 'On',
    off: 'Off',
    turnOn: 'Turn on',
    turnOff: 'Turn off',
    modeButton: 'Mode',
    modeField: 'Operation mode',
    waiting: 'Waiting for the first reading of this zone (up to one minute).',
    noZone: 'Choose an Airzone zone in the widget settings.',
    notReady: 'This zone has not been read yet, try again in a minute.',
    modeNotAvailable: 'The mode of this zone is set on the master zone, which is unknown.',
    activities: {
      off: 'Off',
      idle: 'Idle',
      heating: 'Heating',
      cooling: 'Cooling',
      fan: 'Fan',
      drying: 'Drying',
      unknown: 'Unknown',
    },
    modes: { 0: 'Auto', 1: 'Cooling', 2: 'Heating', 3: 'Dry', 4: 'Fan' },
    setpointDone: (value) => `Setpoint set to ${value} °C`,
    powerDone: (on) => (on ? 'Zone turned on' : 'Zone turned off'),
    modeDone: (label) => `Mode: ${label}`,
  },
  fr: {
    setpoint: 'Consigne',
    room: 'Température',
    humidity: 'Humidité',
    activity: 'Activité',
    mode: 'Mode',
    zone: 'Zone',
    on: 'Allumée',
    off: 'Éteinte',
    turnOn: 'Allumer',
    turnOff: 'Éteindre',
    modeButton: 'Mode',
    modeField: 'Mode de fonctionnement',
    waiting: 'En attente du premier relevé de cette zone (une minute au plus).',
    noZone: 'Choisissez une zone Airzone dans les réglages du widget.',
    notReady: "Cette zone n'a pas encore été relevée, réessayez dans une minute.",
    modeNotAvailable: 'Le mode de cette zone se règle sur la zone maître, inconnue pour le moment.',
    activities: {
      off: 'Arrêtée',
      idle: 'En attente',
      heating: 'Chauffe',
      cooling: 'Refroidit',
      fan: 'Ventile',
      drying: 'Déshumidifie',
      unknown: 'Inconnue',
    },
    modes: { 0: 'Auto', 1: 'Froid', 2: 'Chaud', 3: 'Déshumidification', 4: 'Ventilation' },
    setpointDone: (value) => `Consigne réglée à ${value} °C`,
    powerDone: (on) => (on ? 'Zone allumée' : 'Zone éteinte'),
    modeDone: (label) => `Mode : ${label}`,
  },
};

const ACTIVITY_STYLE = {
  [ACTIVITY.OFF]: { color: 'neutral', icon: 'power' },
  [ACTIVITY.IDLE]: { color: 'neutral', icon: 'pause-circle' },
  [ACTIVITY.HEATING]: { color: 'warning', icon: 'sun' },
  [ACTIVITY.COOLING]: { color: 'info', icon: 'cloud-snow' },
  [ACTIVITY.FAN]: { color: 'primary', icon: 'wind' },
  [ACTIVITY.DRYING]: { color: 'primary', icon: 'droplet' },
  [ACTIVITY.UNKNOWN]: { color: 'neutral', icon: 'help-circle' },
};

const MODE_ICONS = {
  [AC_MODE.AUTO]: 'refresh-cw',
  [AC_MODE.COOLING]: 'cloud-snow',
  [AC_MODE.HEATING]: 'sun',
  [AC_MODE.DRYING]: 'droplet',
  [AC_MODE.FAN]: 'wind',
};

/**
 * The texts in the user's language (English fallback).
 * @param {string} language ISO 639-1 code
 * @returns {object}
 */
function textsFor(language) {
  return TEXTS[(language || 'en').slice(0, 2)] || TEXTS.en;
}

/**
 * Format a temperature for a label, in the user's language.
 * @param {number} value the value
 * @param {string} language ISO 639-1 code
 * @returns {string}
 */
function formatNumber(value, language) {
  return Number(value).toLocaleString(language || 'en', { maximumFractionDigits: 1 });
}

/**
 * What a zone is doing, from its power, demand and mode (Home Assistant's
 * hvac_action rule). In auto mode, the room/setpoint gap tells heating from
 * cooling.
 * @param {object} zone the zone snapshot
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
 * The next setpoint after a −/+ tap, on the zone's step and within its range.
 * @param {object} zone the zone snapshot
 * @param {number} direction -1 or +1
 * @returns {number}
 */
export function nextSetpoint(zone, direction) {
  const step = zone.step || DEFAULT_TEMPERATURE_STEP;
  const raw = Math.round((zone.setpoint + direction * step) / step) * step;
  const min = Number.isFinite(zone.min) ? zone.min : -Infinity;
  const max = Number.isFinite(zone.max) ? zone.max : Infinity;
  return Math.round(Math.min(max, Math.max(min, raw)) * 10) / 10;
}

/**
 * Build the widget content of one zone.
 * @param {object} options `{ settings, language }` from onWidgetGet
 * @returns {object} the widget content
 */
export function buildThermostatContent({ settings = {}, language }) {
  const t = textsFor(language);
  const zoneId = settings.zone;
  if (!zoneId) {
    return { ttl_seconds: 300, components: [{ type: 'text', variant: 'caption', text: t.noZone }] };
  }
  const zone = getZone(zoneId);
  const activity = zone ? computeActivity(zone) : ACTIVITY.UNKNOWN;
  const style = ACTIVITY_STYLE[activity];

  const components = [
    {
      type: 'gauge',
      label: t.setpoint,
      device_feature: `${zoneId}:${FEATURE_CODES.TEMPERATURE}`,
      color: style.color,
    },
    {
      type: 'value',
      label: t.room,
      icon: 'thermometer',
      device_feature: `${zoneId}:${FEATURE_CODES.ROOM_TEMPERATURE}`,
    },
  ];
  if (settings.show_humidity !== false) {
    components.push({
      type: 'value',
      label: t.humidity,
      icon: 'droplet',
      device_feature: `${zoneId}:${FEATURE_CODES.HUMIDITY}`,
    });
  }

  if (!zone) {
    components.unshift({ type: 'text', variant: 'caption', text: t.waiting });
    return { ttl_seconds: 30, components };
  }

  const statusItems = [
    { label: t.activity, value: t.activities[activity], color: style.color, icon: style.icon },
  ];
  if (zone.mode !== null && zone.mode !== undefined) {
    statusItems.push({
      label: t.mode,
      value: t.modes[zone.mode] || String(zone.mode),
      icon: MODE_ICONS[zone.mode],
      color: 'neutral',
    });
  }
  statusItems.push({
    label: t.zone,
    value: zone.power ? t.on : t.off,
    icon: 'power',
    color: zone.power ? 'success' : 'neutral',
  });
  components.push({ type: 'status', items: statusItems });

  const step = formatNumber(zone.step || DEFAULT_TEMPERATURE_STEP, language);
  if (Number.isFinite(zone.setpoint)) {
    components.push(
      {
        type: 'button',
        label: `− ${step} °`,
        icon: 'minus',
        style: 'secondary',
        action: { key: 'setpoint_down' },
      },
      {
        type: 'button',
        label: `+ ${step} °`,
        icon: 'plus',
        style: 'secondary',
        action: { key: 'setpoint_up' },
      },
    );
  }
  components.push({
    type: 'button',
    label: zone.power ? t.turnOff : t.turnOn,
    icon: 'power',
    style: zone.power ? 'danger' : 'primary',
    action: { key: 'power' },
  });

  const master = findModeMaster(zoneId);
  const modes = master && Array.isArray(master.availableModes) ? master.availableModes : [];
  if (modes.length > 0) {
    const options = modes.map((mode) => ({
      value: String(mode),
      label: { en: TEXTS.en.modes[mode], fr: TEXTS.fr.modes[mode] },
    }));
    const current = String(master.mode);
    components.push({
      type: 'button',
      label: t.modeButton,
      icon: 'sliders',
      style: 'secondary',
      action: {
        key: 'mode',
        fields: [
          {
            key: 'mode',
            type: 'select',
            display: 'radio',
            required: true,
            label: { en: TEXTS.en.modeField, fr: TEXTS.fr.modeField },
            options,
            ...(options.some(({ value }) => value === current) ? { default: current } : {}),
          },
        ],
      },
    });
  }

  return { ttl_seconds: 60, components };
}

/**
 * Register the widget handlers on the SDK.
 * @param {import('@gladysassistant/integration-sdk').GladysIntegration} gladys
 * @param {object} deps
 * @param {(device: object, featureCode: string, value: number) => Promise<void>} deps.setFeature
 *   sends a command to Airzone exactly like a Gladys onSetValue would
 */
export function registerThermostatWidget(gladys, { setFeature }) {
  gladys.onWidgetGet(THERMOSTAT_WIDGET_KEY, async (options) => buildThermostatContent(options));

  gladys.onWidgetAction(THERMOSTAT_WIDGET_KEY, async (actionKey, params, { settings, values }) => {
    const t = TEXTS.en; // error messages, in the language of the integration logs
    const zone = getZone(settings?.zone);
    if (!zone) {
      throw new Error(t.notReady);
    }
    const zoneId = zone.device.external_id;

    if (actionKey === 'setpoint_down' || actionKey === 'setpoint_up') {
      const value = nextSetpoint(zone, actionKey === 'setpoint_up' ? 1 : -1);
      await setFeature(zone.device, FEATURE_CODES.TEMPERATURE, value);
      patchZone(zoneId, { setpoint: value });
      return {
        en: TEXTS.en.setpointDone(value),
        fr: TEXTS.fr.setpointDone(formatNumber(value, 'fr')),
      };
    }

    if (actionKey === 'power') {
      const on = !zone.power;
      await setFeature(zone.device, FEATURE_CODES.POWER, on ? 1 : 0);
      patchZone(zoneId, { power: on, ...(on ? {} : { demand: false }) });
      return { en: TEXTS.en.powerDone(on), fr: TEXTS.fr.powerDone(on) };
    }

    if (actionKey === 'mode') {
      const mode = Number(values?.mode);
      const master = findModeMaster(zoneId);
      if (!master) {
        throw new Error(t.modeNotAvailable);
      }
      if (!Number.isInteger(mode) || !(master.availableModes || []).includes(mode)) {
        throw new Error(`Unsupported mode "${values?.mode}"`);
      }
      await setFeature(master.device, FEATURE_CODES.MODE, mode);
      propagateMode(master, mode);
      return {
        en: TEXTS.en.modeDone(TEXTS.en.modes[mode]),
        fr: TEXTS.fr.modeDone(TEXTS.fr.modes[mode]),
      };
    }

    throw new Error(`Unknown action "${actionKey}"`);
  });
}
