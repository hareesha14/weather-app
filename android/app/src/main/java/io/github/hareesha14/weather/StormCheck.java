package io.github.hareesha14.weather;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.location.Location;
import android.location.LocationManager;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * One storm-watch check, run about every 30 minutes by StormWatchJob (also when the app is closed).
 * Same rules as js/storm.js: pressure falling beyond its normal daily swing while the wind picks up,
 * thunderstorm signs, a fast pressure fall, strong gusts. The phone's own pressure sensor adds a
 * measured trend when the phone has one. Each kind of warning is sent at most once in 6 hours.
 */
public class StormCheck {
    static final String PREFS = "stormwatch";
    static final String CHANNEL = "storm";
    private static final String UA = "WeatherAnalysisApp/2.0 (personal weather app; https://github.com/hareesha14/weather-app)";

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE); }

    static class Sign { String kind, title, why; Sign(String k, String t, String w) { kind = k; title = t; why = w; } }

    /** Runs the check. Returns a short status line. Call off the main thread. */
    static String run(Context c, boolean fromUser) {
        SharedPreferences p = prefs(c);
        long now = System.currentTimeMillis();
        double lat = Double.longBitsToDouble(p.getLong("lat", Double.doubleToLongBits(0)));
        double lon = Double.longBitsToDouble(p.getLong("lon", Double.doubleToLongBits(0)));
        String place = p.getString("name", "home");
        Location loc = p.getBoolean("useGps", true) ? lastLocation(c) : null;
        if (loc != null) {
            float[] d = new float[1];
            Location.distanceBetween(lat, lon, loc.getLatitude(), loc.getLongitude(), d);
            if (d[0] > 1500) { lat = loc.getLatitude(); lon = loc.getLongitude(); place = "where you are"; }
        }
        if (lat == 0 && lon == 0) return save(c, now, "no place set yet", place);
        Float baro = readBarometer(c);
        String result;
        try {
            JSONObject fc = getJSON(String.format(Locale.US,
                "https://api.open-meteo.com/v1/forecast?latitude=%.3f&longitude=%.3f&timezone=auto&past_days=7&forecast_days=2"
                + "&current=temperature_2m&hourly=pressure_msl,wind_speed_10m,wind_gusts_10m,wind_direction_10m,precipitation_probability,weather_code,cape,cloud_cover",
                lat, lon));
            List<Sign> signs = evaluate(fc, baro, lat, lon, now, p);
            int sent = 0;
            for (Sign s : signs) {
                if (sent >= 2) break;
                long last = p.getLong("sent_" + s.kind, 0);
                if (fromUser || now - last > 6 * 3600_000L) {
                    notifyUser(c, s);
                    p.edit().putLong("sent_" + s.kind, now).apply();
                    sent++;
                }
            }
            result = signs.isEmpty() ? "all calm" : signs.get(0).title.toLowerCase(Locale.US);
        } catch (Exception e) {
            result = "could not reach the weather service";
        }
        return save(c, now, result, place);
    }

    private static String save(Context c, long now, String result, String place) {
        prefs(c).edit().putLong("lastCheckAt", now).putString("lastResult", result).putString("lastPlace", place).apply();
        return result;
    }

    // ---------- the rules ----------
    static List<Sign> evaluate(JSONObject fc, Float baro, double lat, double lon, long now, SharedPreferences p) throws Exception {
        JSONObject h = fc.getJSONObject("hourly");
        JSONArray time = h.getJSONArray("time");
        double[] P = arr(h, "pressure_msl"), WS = arr(h, "wind_speed_10m"), G = arr(h, "wind_gusts_10m"), WD = arr(h, "wind_direction_10m");
        double[] PP = arr(h, "precipitation_probability"), WC = arr(h, "weather_code"), CAPE = arr(h, "cape"), CC = arr(h, "cloud_cover");
        String cur = fc.getJSONObject("current").getString("time").substring(0, 13) + ":00";
        int i = -1;
        for (int k = 0; k < time.length(); k++) if (time.getString(k).equals(cur)) { i = k; break; }
        if (i < 24) i = Math.min(time.length() - 1, 7 * 24);
        int n = time.length();
        double[] tide = tide(P, time, i);
        double pt = Double.NaN, pa = Double.NaN;
        if (ok(P, i) && ok(P, i - 3)) pt = (P[i] - tide[hour(time, i)]) - (P[i - 3] - tide[hour(time, i - 3)]);
        if (ok(P, i) && ok(P, i + 3)) pa = (P[i + 3] - tide[hour(time, i + 3)]) - (P[i] - tide[hour(time, i)]);
        double fall = Math.min(Double.isNaN(pt) ? 0 : pt, Double.isNaN(pa) ? 0 : pa);
        double wNext = WS[i]; for (int d = 1; d <= 3; d++) if (ok(WS, i + d)) wNext = Math.max(wNext, WS[i + d]);
        double usual = 0; int cnt = 0; for (int d = 1; d <= 7; d++) if (ok(WS, i - 24 * d)) { usual += WS[i - 24 * d]; cnt++; }
        usual = cnt > 0 ? usual / cnt : Double.NaN;
        double gMax = 0; int gAt = i; for (int d = 1; d <= 6; d++) if (ok(G, i + d) && G[i + d] > gMax) { gMax = G[i + d]; gAt = i + d; }
        double pp = 0; for (int d = 1; d <= 3; d++) if (ok(PP, i + d)) pp = Math.max(pp, PP[i + d]);
        double cape = 0; for (int d = 1; d <= 6; d++) if (ok(CAPE, i + d)) cape = Math.max(cape, CAPE[i + d]);
        int thunderAt = -1; for (int d = 1; d <= 6 && i + d < n; d++) { int c = (int) Math.round(WC[i + d]); if (c == 95 || c == 96 || c == 99) { thunderAt = i + d; break; } }
        boolean clearNow = ok(CC, i) && CC[i] < 40;

        // The phone's own pressure sensor: compare with a reading about 3 hours ago at the same place.
        double baroFall = Double.NaN;
        if (baro != null) {
            JSONArray hist = new JSONArray(p.getString("baroHist", "[]"));
            JSONArray keep = new JSONArray();
            for (int k = 0; k < hist.length(); k++) {
                JSONObject o = hist.getJSONObject(k);
                long t = o.getLong("t");
                if (now - t > 12 * 3600_000L) continue;
                keep.put(o);
                float[] d = new float[1];
                Location.distanceBetween(lat, lon, o.getDouble("lat"), o.getDouble("lon"), d);
                double hrs = (now - t) / 3600_000.0;
                if (d[0] < 1000 && hrs >= 2.5 && hrs <= 3.5) {
                    int hNow = hour(time, i), hThen = (hNow - (int) Math.round(hrs) + 24) % 24;
                    baroFall = (baro - o.getDouble("p")) - (tide[hNow] - tide[hThen]);
                }
            }
            keep.put(new JSONObject().put("t", now).put("p", baro).put("lat", lat).put("lon", lon));
            while (keep.length() > 40) keep.remove(0);
            p.edit().putString("baroHist", keep.toString()).apply();
        }

        List<Sign> out = new ArrayList<>();
        String fallTxt = String.format(Locale.US, "%.1f hPa in 3 hours beyond its normal daily swing", Math.abs(fall));
        boolean windUp = (!Double.isNaN(usual) && wNext >= usual + 8) || gMax >= 35;
        if (fall <= -1.5 && windUp) {
            out.add(new Sign("storm", "Storm signs: pressure falling while the wind picks up",
                "Pressure is dropping " + fallTxt + ", and wind is rising to " + Math.round(wNext) + " km/h"
                + (Double.isNaN(usual) ? "" : " (usually about " + Math.round(usual) + " at this hour)")
                + (gMax > 0 ? ", gusts to " + Math.round(gMax) : "") + ". This pattern often comes before a storm or squall"
                + (clearNow ? ", even though the sky looks fairly clear now." : ".")));
        }
        if (!Double.isNaN(baroFall) && baroFall <= -1.5) {
            out.add(new Sign("baro", String.format(Locale.US, "Your phone measured a pressure drop of %.1f hPa", -baroFall),
                "Over the last 3 hours, after taking out the normal daily swing. A steady fall like this often comes before wind, cloud or rain"
                + (windUp ? ", and the wind is forecast to pick up." : ".")));
        }
        if (thunderAt >= 0 || (cape >= 1500 && pp >= 40)) {
            out.add(new Sign("thunder",
                thunderAt >= 0 ? "Thunderstorms possible from " + clock(time, thunderAt) : "Air is unstable: thunderstorms can build",
                (cape >= 1000 ? "The air has a lot of rising energy (CAPE " + Math.round(cape) + " J/kg), so tall storm clouds can grow fast. " : "")
                + "Rain chance up to " + Math.round(pp) + "% in the next 3 hours." + (clearNow ? " Storm clouds can build quickly from a clear sky on days like this." : "")));
        }
        boolean hasStorm = false; for (Sign s : out) if (s.kind.equals("storm")) hasStorm = true;
        if (out.isEmpty() && fall <= -2.5) {
            out.add(new Sign("pfall", "Pressure is falling fast", "Down " + fallTxt + ". A fall this quick often comes before wind, cloud or rain within the next half day."));
        }
        if (gMax >= 50 && !hasStorm) {
            out.add(new Sign("gust", "Strong gusts up to " + Math.round(gMax) + " km/h",
                "Expected around " + clock(time, gAt) + ", from the " + compass8(WD[gAt]) + ". Secure loose things outdoors."));
        }
        return out;
    }

    /** The normal twice-daily pressure swing, learnt from the past 7 days (as in js/rules.js). */
    static double[] tide(double[] P, JSONArray time, int i0) throws Exception {
        double[] cyc = new double[24]; int[] cnt = new int[24];
        for (int i = 12; i < Math.min(i0, P.length - 12); i++) {
            double m = 0; boolean bad = false;
            for (int k = i - 12; k < i + 12; k++) { if (Double.isNaN(P[k])) { bad = true; break; } m += P[k]; }
            if (bad) continue;
            m /= 24; int hr = hour(time, i); cyc[hr] += P[i] - m; cnt[hr]++;
        }
        int filled = 0; for (int c2 : cnt) if (c2 > 0) filled++;
        if (filled < 20) { for (int hh = 0; hh < 24; hh++) cyc[hh] = 1.2 * Math.cos((hh - 10) / 12.0 * 2 * Math.PI); return cyc; }
        for (int hh = 0; hh < 24; hh++) cyc[hh] = cnt[hh] > 0 ? cyc[hh] / cnt[hh] : 0;
        return cyc;
    }

    // ---------- helpers ----------
    private static double[] arr(JSONObject h, String k) {
        JSONArray a = h.optJSONArray(k);
        int n = a == null ? 0 : a.length();
        double[] out = new double[Math.max(n, h.optJSONArray("time") != null ? h.optJSONArray("time").length() : 0)];
        java.util.Arrays.fill(out, Double.NaN);
        for (int i = 0; i < n; i++) if (!a.isNull(i)) out[i] = a.optDouble(i, Double.NaN);
        return out;
    }
    private static boolean ok(double[] a, int i) { return i >= 0 && i < a.length && !Double.isNaN(a[i]); }
    private static int hour(JSONArray time, int i) throws Exception { return Integer.parseInt(time.getString(i).substring(11, 13)); }
    private static String clock(JSONArray time, int i) {
        try {
            int hh = hour(time, i); int mm = Integer.parseInt(time.getString(i).substring(14, 16));
            return (hh % 12 == 0 ? 12 : hh % 12) + (mm == 0 ? "" : ":" + String.format(Locale.US, "%02d", mm)) + (hh < 12 ? " am" : " pm");
        } catch (Exception e) { return "soon"; }
    }
    private static String compass8(double deg) {
        if (Double.isNaN(deg)) return "wind";
        String[] c = { "N", "NE", "E", "SE", "S", "SW", "W", "NW" };
        return c[(int) Math.round(((deg % 360) + 360) % 360 / 45) % 8];
    }

    static JSONObject getJSON(String url) throws Exception {
        HttpURLConnection con = (HttpURLConnection) new URL(url).openConnection();
        con.setConnectTimeout(20000); con.setReadTimeout(25000);
        con.setRequestProperty("User-Agent", UA);
        con.setRequestProperty("Accept", "application/json");
        try {
            int code = con.getResponseCode();
            if (code < 200 || code >= 300) throw new Exception("HTTP " + code);
            StringBuilder sb = new StringBuilder();
            try (BufferedReader br = new BufferedReader(new InputStreamReader(con.getInputStream(), "UTF-8"))) {
                String line; while ((line = br.readLine()) != null) sb.append(line);
            }
            return new JSONObject(sb.toString());
        } finally { con.disconnect(); }
    }

    private static Location lastLocation(Context c) {
        boolean fine = ContextCompat.checkSelfPermission(c, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        boolean coarse = ContextCompat.checkSelfPermission(c, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        if (!fine && !coarse) return null;
        LocationManager lm = (LocationManager) c.getSystemService(Context.LOCATION_SERVICE);
        if (lm == null) return null;
        Location best = null;
        for (String prov : new String[] { LocationManager.NETWORK_PROVIDER, LocationManager.GPS_PROVIDER, LocationManager.PASSIVE_PROVIDER }) {
            try {
                Location l = lm.getLastKnownLocation(prov);
                if (l != null && (best == null || l.getTime() > best.getTime())) best = l;
            } catch (Exception ignored) { } // no background location permission: use the home place
        }
        if (best != null && System.currentTimeMillis() - best.getTime() > 3 * 3600_000L) return null; // too old to trust
        return best;
    }

    /** One reading from the phone's pressure sensor, waiting at most 4 seconds. Null if there is none. */
    private static Float readBarometer(Context c) {
        SensorManager sm = (SensorManager) c.getSystemService(Context.SENSOR_SERVICE);
        Sensor s = sm != null ? sm.getDefaultSensor(Sensor.TYPE_PRESSURE) : null;
        if (s == null) return null;
        final float[] v = { Float.NaN };
        final CountDownLatch latch = new CountDownLatch(1);
        HandlerThread ht = new HandlerThread("baro"); ht.start();
        SensorEventListener l = new SensorEventListener() {
            int seen = 0;
            @Override public void onSensorChanged(SensorEvent e) { if (e.values.length > 0 && ++seen >= 3) { v[0] = e.values[0]; latch.countDown(); } }
            @Override public void onAccuracyChanged(Sensor sensor, int a) { }
        };
        sm.registerListener(l, s, 200_000, new Handler(ht.getLooper()));
        try { latch.await(4, TimeUnit.SECONDS); } catch (InterruptedException ignored) { }
        sm.unregisterListener(l);
        ht.quitSafely();
        return Float.isNaN(v[0]) ? null : v[0];
    }

    private static void notifyUser(Context c, Sign s) {
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(c, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return;
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Storm watch", NotificationManager.IMPORTANCE_HIGH);
            ch.setDescription("Warnings when storm signs show up, checked about every 30 minutes");
            nm.createNotificationChannel(ch);
        }
        Intent open = c.getPackageManager().getLaunchIntentForPackage(c.getPackageName());
        PendingIntent pi = open == null ? null : PendingIntent.getActivity(c, 1, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        NotificationCompat.Builder b = new NotificationCompat.Builder(c, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_weather)
            .setContentTitle(s.title)
            .setContentText(s.why)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(s.why))
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setContentIntent(pi);
        nm.notify(("storm." + s.kind).hashCode(), b.build());
    }
}
