# Weather analysis (personal web app)

An installable web app (PWA) that explains the weather instead of listing numbers:
what is happening now and why, what to expect in the coming hours, garden advice,
Start/Stop analysis sessions, and an Explore view for any place and date.

- Runs entirely in the browser. No server, no API keys.
- Home place, garden zones and sessions are stored only on the phone (localStorage).
- `?demo=1` loads built-in sample data for testing without a connection.

## Data and credits
- Weather, air quality, history, elevation, geocoding: [Open-Meteo.com](https://open-meteo.com) (CC BY 4.0, non-commercial use).
- Satellite imagery: NASA GIBS / Worldview.
- Radar: [RainViewer](https://www.rainviewer.com) (personal use).
- Map tiles and reverse geocoding: © OpenStreetMap contributors.
- Coastlines: Natural Earth (public domain), via world-atlas.
- Map library: Leaflet (BSD-2-Clause). Font: Outfit (SIL OFL) from Google Fonts.

## Android app
The same app, wrapped with [Capacitor](https://capacitorjs.com). In Analyse, the phone's own recorder service
(`RecorderService.java`) takes a reading every 30 seconds (position, phone barometer) with the screen off, shown by a
small "Tracking" notification, and writes it to a file. The app reads that file and analyses it, so a session survives
the screen going off or the app view being closed, and keeps analysing when you stay in one place.

- Download the newest build: https://github.com/hareesha14/weather-app/releases/latest/download/weather-app.apk
- Built for free by GitHub Actions (`.github/workflows/android.yml`) on every push to `main`.
- The web app stays at the repo root for GitHub Pages; `tools/copy-www.mjs` copies it into the Android build.
- Signing: the key is made once by the workflow and stored encrypted in `android/signing/`, opened with the
  repository secret `APP_SIGNING_PASSWORD`. Keep that secret as it is, or later builds won't install over the app.
- Native extras: the session recorder (`RecorderService.java`, `RecorderPlugin.java`) and phone notifications
  (`@capacitor/local-notifications`).
