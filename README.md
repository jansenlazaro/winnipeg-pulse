# Winnipeg Pulse

A live map of Winnipeg: traffic speeds, buses, highway cameras, road closures and
collision calls, all read from free, open data. Nothing is stored.

![Winnipeg Pulse on desktop: a dark map of Winnipeg with bus route badges, traffic station arrows and clustered incident markers, beside a panel showing traffic flow, bus, camera and incident counts, current weather and a list of highway events](docs/screenshot.png)

What the map shows:

- **Traffic**: speeds at the City's radar count stations, against each station's usual free-flow speed
- **Transit**: buses, stop departures, service advisories and detours
- **Cameras**: provincial highway camera snapshots around the city
- **Incidents**: lane closures, collision calls and highway events
- **Weather**: current conditions and alerts

It works on desktop and on phones.

## Run it

Requires Node.js 22.9 or newer. There is no build step and no database.

1. Clone the repository and install the dependencies:

   ```bash
   git clone https://github.com/jansenlazaro/winnipeg-pulse.git
   cd winnipeg-pulse
   npm install
   ```

2. Start the server:

   ```bash
   npm start
   ```

3. Open <http://localhost:3000>.

`npm run dev` does the same and restarts the server when a file changes.

## Add the free API keys (optional)

Traffic, lane closures, collision calls, bus detours, weather and the base map
need no key. Two free keys unlock the rest. A layer without its key says so
instead of showing placeholder data.

1. Copy the example file:

   ```bash
   cp .env.example .env
   ```

2. Fill in one or both keys in `.env`:

   | Variable | Unlocks | Where to get it |
   | --- | --- | --- |
   | `WINNIPEG_TRANSIT_API_KEY` | Buses, stop departures, service advisories | Sign up at <https://api.winnipegtransit.com> |
   | `MB511_API_KEY` | Highway cameras and highway events | Create an account at <https://www.manitoba511.ca>, then request a key at <https://www.manitoba511.ca/developers/doc> |

3. Restart the server.

`.env.example` lists the other optional settings, such as `PORT`.

## Deploy

The app is one plain Node service (`node server/index.js`) with a health check at
`/healthz`, so it runs on any Node host. A [Railway](https://railway.com)
definition is included in `.railway/railway.ts`. With the
[Railway CLI](https://docs.railway.com/cli):

```bash
railway login
railway init --name winnipeg-pulse
railway config apply
railway variable set WINNIPEG_TRANSIT_API_KEY=... MB511_API_KEY=... --service web
railway up --service web
railway domain --service web
```

## Data sources

| Layer | Source | Key |
| --- | --- | --- |
| Traffic | City of Winnipeg, [Real-Time Midblock Traffic Data](https://data.winnipeg.ca/d/bh78-7qpb) | No |
| Incidents | City of Winnipeg, [Lane Closures](https://data.winnipeg.ca/d/h367-iifg) | No |
| Incidents | City of Winnipeg, [WFPS Call Logs](https://data.winnipeg.ca/d/yg42-q284) | No |
| Incidents, Cameras | [Manitoba 511 API](https://www.manitoba511.ca/developers/doc) | Yes |
| Transit | [Winnipeg Transit Open Data Web Service](https://api.winnipegtransit.com) | Yes |
| Transit | City of Winnipeg, [Accessibility Disruptions](https://data.winnipeg.ca/d/fxq5-ign2) (bus detours) | No |
| Weather | Environment and Climate Change Canada, [MSC GeoMet](https://api.weather.gc.ca) | No |
| Base map | [OpenFreeMap](https://openfreemap.org) vector tiles, drawn with [MapLibre GL JS](https://maplibre.org) | No |

Worth knowing:

- **Bus positions are estimates.** Winnipeg Transit publishes arrival
  predictions, not GPS positions. The server places each bus between its stops
  from those predictions. Buses take a few minutes to fill in after a start.
- **Collision calls are approximate.** They are fire and paramedic calls located
  to the neighbourhood only.
- **Cameras are highway cameras.** They are Manitoba 511 snapshots, not City
  traffic cameras.
- **Sources update at their own pace.** The browser asks for fresh data every
  60 seconds, but traffic readings come in 15-minute bins and weather is cached
  for 5 minutes.

## Attribution

Contains information licensed under the Open Government Licence – Winnipeg, the
OpenMB Information and Data Use Licence, and the Environment and Climate Change
Canada Data Servers End-use Licence. Map data © OpenStreetMap contributors.

- Base map: [OpenFreeMap](https://openfreemap.org) © [OpenMapTiles](https://www.openmaptiles.org), data from [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors
- City of Winnipeg open data: <https://data.winnipeg.ca>
- Manitoba 511 / OpenMB: <https://www.manitoba511.ca>
- Environment and Climate Change Canada: <https://api.weather.gc.ca>
- Winnipeg Transit: <https://api.winnipegtransit.com>

## Licence

The code is under the [MIT License](LICENSE). The data belongs to its sources and
keeps their licences, listed above.
