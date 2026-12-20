import test from 'node:test';
import assert from 'node:assert/strict';

import { validateWidgetContent } from '@gladysassistant/integration-sdk';

import { readZoneSnapshot } from '../src/devices/zone.js';
import { readLocalZoneSnapshot } from '../src/devices/zoneLocal.js';
import { AC_MODE } from '../src/constants.js';
import {
  ACTIVITY,
  buildThermostatContent,
  computeActivity,
  nextSetpoint,
  registerThermostatWidget,
} from '../src/widgets/thermostat.js';
import { getZone, onZoneChange, rememberZone, resetZones } from '../src/widgets/zoneState.js';
import { LOCAL_ZONE_STATUS, REGULAR_ZONE_STATUS, ZONE_STATUS } from './fixtures.js';

const MASTER = {
  external_id: 'ext:airzone-cloud:zone:zone-1',
  name: 'Salon',
  params: [
    { name: 'installationId', value: 'inst-1' },
    { name: 'systemId', value: '1' },
    { name: 'zoneId', value: '1' },
  ],
};
const SLAVE = {
  external_id: 'ext:airzone-cloud:zone:zone-2',
  name: 'Chambre',
  params: [
    { name: 'installationId', value: 'inst-1' },
    { name: 'systemId', value: '1' },
    { name: 'zoneId', value: '2' },
  ],
};

test('cloud snapshot: mode, available modes, demand from air_active', () => {
  const snapshot = readZoneSnapshot({ ...ZONE_STATUS, air_active: true });
  assert.equal(snapshot.power, true);
  assert.equal(snapshot.mode, AC_MODE.HEATING);
  assert.equal(snapshot.controlsMode, true);
  assert.deepEqual(snapshot.availableModes, [
    AC_MODE.COOLING,
    AC_MODE.HEATING,
    AC_MODE.FAN,
    AC_MODE.DRYING,
  ]);
  assert.equal(snapshot.demand, true);
  assert.equal(snapshot.setpoint, 21);
  assert.equal(snapshot.roomTemperature, 19.5);
  assert.equal(snapshot.step, 0.5);
  // Airzone sends null instead of false
  assert.equal(readZoneSnapshot({ ...ZONE_STATUS, air_active: null }).demand, false);
  // field absent: unknown
  assert.equal(readZoneSnapshot(ZONE_STATUS).demand, null);
  // a non-master zone still knows the system mode
  const slave = readZoneSnapshot(REGULAR_ZONE_STATUS);
  assert.equal(slave.mode, AC_MODE.COOLING);
  assert.equal(slave.controlsMode, false);
});

test('local snapshot: demand from air_demand / floor_demand', () => {
  const snapshot = readLocalZoneSnapshot({ ...LOCAL_ZONE_STATUS, air_demand: 0, floor_demand: 1 });
  assert.equal(snapshot.power, true);
  assert.equal(snapshot.mode, AC_MODE.HEATING);
  assert.equal(snapshot.demand, true);
  assert.equal(snapshot.min, 16);
  assert.equal(snapshot.max, 30);
  assert.equal(readLocalZoneSnapshot(LOCAL_ZONE_STATUS).demand, null);
});

test('computeActivity follows the Home Assistant hvac_action rule', () => {
  assert.equal(computeActivity({ power: false, demand: true }), ACTIVITY.OFF);
  assert.equal(computeActivity({ power: true, demand: false, mode: 2 }), ACTIVITY.IDLE);
  assert.equal(
    computeActivity({ power: true, demand: true, mode: AC_MODE.HEATING }),
    ACTIVITY.HEATING,
  );
  assert.equal(
    computeActivity({ power: true, demand: true, mode: AC_MODE.COOLING }),
    ACTIVITY.COOLING,
  );
  assert.equal(
    computeActivity({
      power: true,
      demand: true,
      mode: AC_MODE.AUTO,
      roomTemperature: 25,
      setpoint: 22,
    }),
    ACTIVITY.COOLING,
  );
  assert.equal(computeActivity({ power: true, demand: null, mode: 2 }), ACTIVITY.UNKNOWN);
});

test('nextSetpoint steps and clamps', () => {
  const zone = { setpoint: 21, step: 0.5, min: 16, max: 21.5 };
  assert.equal(nextSetpoint(zone, -1), 20.5);
  assert.equal(nextSetpoint(zone, 1), 21.5);
  assert.equal(nextSetpoint({ ...zone, setpoint: 21.5 }, 1), 21.5);
});

test('content fits the Gladys widget vocabulary and budget', () => {
  resetZones();
  // no zone chosen / not polled yet
  assert.deepEqual(
    validateWidgetContent(buildThermostatContent({ settings: {}, language: 'fr' })),
    [],
  );
  const waiting = buildThermostatContent({
    settings: { zone: MASTER.external_id },
    language: 'fr',
  });
  assert.deepEqual(validateWidgetContent(waiting), []);

  rememberZone(MASTER, readZoneSnapshot({ ...ZONE_STATUS, air_active: true }));
  rememberZone(SLAVE, readZoneSnapshot({ ...REGULAR_ZONE_STATUS, air_active: false }));
  for (const zone of [MASTER, SLAVE]) {
    for (const language of ['fr', 'en']) {
      const content = buildThermostatContent({ settings: { zone: zone.external_id }, language });
      assert.deepEqual(validateWidgetContent(content), [], `${zone.name} ${language}`);
      assert.ok(content.components.length <= 8);
    }
  }
  const master = buildThermostatContent({ settings: { zone: MASTER.external_id }, language: 'fr' });
  const status = master.components.find((c) => c.type === 'status');
  assert.deepEqual(
    status.items.map(({ label, value }) => [label, value]),
    [
      ['Activité', 'Chauffe'],
      ['Mode', 'Chaud'],
      ['Zone', 'Allumée'],
    ],
  );
  assert.ok(master.components.some((c) => c.type === 'button' && c.action?.key === 'mode'));
  // − / + carry the sign on their icon, the step in their label
  const steps = master.components.filter((c) => c.action?.key?.startsWith('setpoint_'));
  assert.deepEqual(
    steps.map((c) => [c.icon, c.label]),
    [
      ['minus', '0,5 °C'],
      ['plus', '0,5 °C'],
    ],
  );
  // no Mode button on a zone that is not the master one
  const slave = buildThermostatContent({ settings: { zone: SLAVE.external_id }, language: 'fr' });
  assert.ok(!slave.components.some((c) => c.type === 'button' && c.action?.key === 'mode'));
  assert.equal(slave.components.find((c) => c.type === 'status').items[0].value, 'Arrêtée');
});

test('widget actions send commands and update the zone', async () => {
  resetZones();
  const handlers = {};
  const fakeGladys = {
    onWidgetGet: (key, cb) => (handlers.get = cb),
    onWidgetAction: (key, cb) => (handlers.action = cb),
  };
  const sent = [];
  registerThermostatWidget(fakeGladys, {
    setFeature: async (device, code, value) => sent.push([device.external_id, code, value]),
  });
  let nudges = 0;
  onZoneChange(() => (nudges += 1));
  rememberZone(MASTER, readZoneSnapshot({ ...ZONE_STATUS, air_active: true }));
  rememberZone(SLAVE, readZoneSnapshot({ ...REGULAR_ZONE_STATUS, power: true, air_active: false }));

  await handlers.action('setpoint_up', {}, { settings: { zone: SLAVE.external_id } });
  await handlers.action('power', {}, { settings: { zone: SLAVE.external_id } });
  // the mode is only changed from the master zone
  await assert.rejects(
    handlers.action('mode', {}, { settings: { zone: SLAVE.external_id }, values: { mode: '2' } }),
  );
  await handlers.action(
    'mode',
    {},
    { settings: { zone: MASTER.external_id }, values: { mode: '1' } },
  );

  assert.deepEqual(sent, [
    [SLAVE.external_id, 'temperature', 25.5],
    [SLAVE.external_id, 'power', 0],
    [MASTER.external_id, 'mode', AC_MODE.COOLING],
  ]);
  assert.equal(getZone(SLAVE.external_id).power, false);
  // the new system mode reaches the other zones of the system
  assert.equal(getZone(SLAVE.external_id).mode, AC_MODE.COOLING);
  assert.ok(nudges >= 3);
  await assert.rejects(
    handlers.action('mode', {}, { settings: { zone: MASTER.external_id }, values: { mode: '0' } }),
  );
});
