# Gladys Airzone Cloud integration

External integration for [Gladys Assistant](https://gladysassistant.com) that
controls your **Airzone ducted air conditioning** zones through the
[Airzone Cloud](https://airzonecloud.com) service.

Built from the official
[`integration-template-js`](https://github.com/GladysAssistant/integration-template-js)
template with the JavaScript SDK
[`@gladysassistant/integration-sdk`](https://github.com/GladysAssistant/integration-sdk-js).

## What it does

- Logs in to Airzone Cloud with the email / password filled in the integration
  settings (the password is a `secret` config field, never sent back to the
  frontend).
- Lists every zone and air-quality sensor of the Airzone Cloud account
  (installations and groups are flattened) and publishes them as **discovered
  devices**: the user creates them from the Gladys Discovery screen.
- Each **zone** (`az_zone`) exposes these features:

  | Feature          | Category / type                           | Mapping                                                                                                |
  | ---------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------ |
  | Power            | `air-conditioning` / `binary`             | Airzone `power`                                                                                        |
  | Mode             | `air-conditioning` / `mode`               | Airzone `mode` (cool / heat / fan / dry / auto)                                                        |
  | Temperature      | `air-conditioning` / `target-temperature` | Airzone `setpoint`, bounded by the zone range                                                          |
  | Room temperature | `temperature-sensor` / `decimal`          | Airzone `local_temp` (read-only, history kept)                                                         |
  | Humidity         | `humidity-sensor` / `decimal`             | Airzone `humidity` (read-only, history kept)                                                           |
  | Operating state  | `thermostat` / `operating-state`          | Airzone `air_active` / `rad_active` (local: `air_demand`…), 0 idle / 1 heating / 2 cooling (read-only) |

  The **Mode** feature is exposed only on the master zone (the one that reports
  `mode_available`).

- A dashboard **widget** `thermostat` (Gladys >= 5.2) shows one zone like a
  thermostat card: setpoint gauge colored by the activity, room temperature and
  humidity (live tiles bound to the features), activity / mode / power rows, and
  − / + / power / mode buttons (mode on the master zone only). The rows come
  from the last poll, kept in memory (`src/widgets/zoneState.js`): a change
  nudges the open widgets with `requestWidgetRefresh`.

- Each **air-quality sensor** (`az_airqsensor`) is published as its own device
  with these read-only sensors (history kept):

  | Feature           | Category / type                | Mapping                      |
  | ----------------- | ------------------------------ | ---------------------------- |
  | Temperature       | `temperature-sensor` / decimal | Airzone `aq_temp`            |
  | Humidity          | `humidity-sensor` / decimal    | Airzone `humidity`           |
  | CO2               | `co2-sensor` / integer (ppm)   | Airzone `aq_co2`             |
  | PM2.5 / PM10      | `pm25-sensor` / `pm10-sensor`  | Airzone `aqpm2_5` / `aqpm10` |
  | TVOC              | `voc-sensor` / decimal (ppb)   | Airzone `aq_tvoc`            |
  | Pressure          | `pressure-sensor` / decimal    | Airzone `aq_pressure` (hPa)  |
  | Air quality index | `airquality-sensor` / aqi      | Airzone `aq_score` (0-100)   |

- Zones are **polled every minute** and the states are pushed back to Gladys.
- Two channels: the **local API** of the webserver (`POST /api/v1/hvac`) when its
  address is configured, the **cloud API** otherwise and as a fallback. Discovery
  always goes through the cloud: it owns the device identity, and it gives the
  system/zone numbers the local API addresses (stored as device params).
- Requests go through a scheduler capping the parallelism, and a rate-limited
  request (HTTP 429) is retried with a backoff applied to the whole account.
- User commands are written back with `PATCH /devices/{id}` (`{ param, value, installation_id }`).
- The Airzone `installationId` is stored as a device param: Gladys sends the
  params back with every poll / set-value command, and the status / command
  endpoints require it.
- When the Airzone session expires (HTTP 401), the client refreshes the token
  once (falling back to a full login) and retries the request.

## Project structure

```
.
├─ index.js                          # SDK bootstrap + event wiring
├─ src/
│  ├─ airzone/client.js              # Airzone Cloud API client (fetch) + session
│  ├─ airzone/localClient.js         # Airzone LOCAL API client (webserver, LAN)
│  ├─ airzone/scheduler.js           # request parallelism cap + global backoff
│  ├─ devices/index.js               # device type registry + command dispatch
│  ├─ devices/common.js              # external ids, feature selectors, params
│  ├─ devices/zone.js                # zone device type (features, poll, commands)
│  ├─ devices/zoneLocal.js           # local API <-> Gladys states of a zone
│  ├─ devices/airQualitySensor.js    # air-quality sensor device type
│  ├─ devices/activity.js            # zone activity (hvac_action) + operating state
│  ├─ widgets/thermostat.js          # dashboard widget "Airzone thermostat"
│  ├─ widgets/zoneState.js           # last polled state of every zone (for the widget)
│  ├─ constants.js                   # Airzone constants (+ AC modes, poll frequency)
│  └─ config.js                      # config defaults + normalization
├─ test/                             # node:test unit + end-to-end tests
├─ gladys-assistant-integration.json # manifest (name, config schema, image…)
├─ Dockerfile                        # Node 24 Alpine, read-only rootfs ready
├─ .github/workflows/ci.yml          # lint, format check and tests
├─ .github/workflows/release.yml     # UI-driven release: bump + tag + build
└─ .github/workflows/build.yml       # multi-arch build (git tag or called by release)
```

## Test it locally

Two levels, from the fastest to the most faithful.

### 1. Against your real Airzone, without Gladys nor Docker

`npm run dev` starts a stand-in for the Gladys host API (REST + WebSocket), spawns
the integration against it, prints everything it publishes (devices, states,
transport badges, connection status) and polls every discovered device on a loop —
like the Gladys scheduler does.

```bash
npm install

# cloud only
AIRZONE_EMAIL="you@example.com" AIRZONE_PASSWORD="secret" npm run dev

# local API too (the webserver address of your installation)
AIRZONE_EMAIL="you@example.com" AIRZONE_PASSWORD="secret" \
AIRZONE_LOCAL_HOST="192.168.1.42" npm run dev

# send one command 5 s after startup, to check a write end to end
AIRZONE_EMAIL="..." AIRZONE_PASSWORD="..." AIRZONE_LOCAL_HOST="192.168.1.42" \
DEV_SET="temperature=21" npm run dev
```

Other knobs: `AIRZONE_LOCAL_PORT` (3000), `DEV_POLL_SECONDS` (15), `DEV_PORT`
(1444), `LOG_LEVEL` (debug), `AIRZONE_VERBOSE=false`.

Before that, a bare `curl` tells you whether the local API is enabled on your
webserver at all — and gives you the system/zone numbers of every zone:

```bash
curl -s -X POST http://192.168.1.42:3000/api/v1/version
curl -s -X POST http://192.168.1.42:3000/api/v1/hvac \
  -H 'Content-Type: application/json' -d '{"systemID":1,"zoneID":0}'
```

### 2. Inside your own Gladys, with the branch code

Gladys can install an integration from a **Docker image** instead of the store
(the "dev" install path, selector `ext-dev-<name>`):

```bash
docker build -t gladys-airzone-cloud:dev .
```

Then install it in Gladys by image (`gladys-airzone-cloud:dev`). The supervisor
tries to pull the image, logs a warning when it cannot, and starts the local one.
Rebuild + restart the integration to pick up a change.

## Run it locally

```bash
npm install
GLADYS_HOST_API_URL="http://localhost:1443" \
GLADYS_INTEGRATION_TOKEN="<token>" \
GLADYS_INTEGRATION_SELECTOR="airzone-cloud" \
LOG_LEVEL=debug \
npm start
```

The three `GLADYS_*` variables are injected by the Gladys supervisor when the
integration runs inside its sandboxed container. The SDK reads them
automatically.

## Tests

```bash
npm test
```

The test suite needs no network and no Airzone account: unit tests cover the
zone conversion, the API client and the value mappings, and an end-to-end test
boots the real integration process against a fake Gladys host (WebSocket +
REST) and a fake Airzone Cloud API, then exercises discovery, polling and
commands.

## Notes

Airzone Cloud is a reverse-engineered cloud API (the one used by the official
mobile app), the same approach as the Home Assistant `airzone_cloud`
integration. It requires an Airzone webserver (Airzone Cloud) associated with
your account and Internet access from your Gladys instance.

## License

Apache-2.0
