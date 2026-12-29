package io.github.hareesha14.weather;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import java.io.File;
import java.io.FileWriter;
import org.json.JSONObject;

/**
 * Records an Analyse session on the phone itself, independent of the app screen.
 * It keeps the newest location and barometer reading and appends one reading to session.jsonl
 * every 2 minutes while you move, or every 10 minutes while you stay put (weather data itself only
 * changes every 15 to 60 minutes, so more often would only use battery). While moving it also adds
 * light route points (no weather reading) about every 500 m, so the route keeps its shape.
 * The app reads that file and does the weather analysis, so nothing is lost if the
 * screen is off, the app is in the background or the app view is restarted.
 */
public class RecorderService extends Service implements LocationListener, SensorEventListener {
    static final String PREFS = "recorder";
    static final String FILE = "session.jsonl";
    static final String CHANNEL = "tracking";
    static final int NOTIFICATION_ID = 7301;
    static volatile boolean running = false;

    private Handler handler;
    private LocationManager lm;
    private SensorManager sm;
    private PowerManager.WakeLock wakeLock;
    private Location best;
    private Location lastSampled;
    private long lastSampleAt = 0;
    private float baro = Float.NaN;
    private long baroAt = 0;
    private int intervalSec = 120;   // while moving
    private int stillSec = 600;      // while staying put
    private int routeM = 500;        // light route point spacing while moving (250 m in City mode)
    private boolean moving = false;
    private Location lastRoute;
    private long lastRouteAt = 0;

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences(PREFS, MODE_PRIVATE); }
    static File file(Context c) { return new File(c.getFilesDir(), FILE); }

    private final Runnable tick = new Runnable() {
        @Override public void run() {
            boolean nowMoving = isMoving();
            if (nowMoving != moving) { moving = nowMoving; requestUpdates(); }
            long due = (moving ? intervalSec : stillSec) * 1000L - 1500;
            if (lastSampleAt == 0 || System.currentTimeMillis() - lastSampleAt >= due) sample(false);
            handler.postDelayed(this, 30_000L);
        }
    };

    /** Moving if the newest fix is more than 150 m from the last reading, or the phone reports speed. */
    private boolean isMoving() {
        if (best == null) return false;
        boolean fresh = System.currentTimeMillis() - best.getTime() < 120_000;
        if (fresh && best.hasSpeed() && best.getSpeed() > 1.5f) return true;
        return lastSampled != null && best.distanceTo(lastSampled) > 150;
    }

    @Override public void onCreate() {
        super.onCreate();
        handler = new Handler(Looper.getMainLooper());
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        SharedPreferences p = prefs(this);
        if (!p.getBoolean("active", false)) { stopSelf(); return START_NOT_STICKY; }
        intervalSec = Math.max(30, p.getInt("interval", 120));
        stillSec = Math.max(intervalSec, p.getInt("still", 600));
        routeM = Math.max(100, p.getInt("routeM", 500));
        if (!goForeground()) { stopSelf(); return START_NOT_STICKY; }
        if (!running) {
            running = true;
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "weather:recorder");
            wakeLock.setReferenceCounted(false);
            wakeLock.acquire(30 * 60 * 1000L);
            startLocation();
            startBarometer();
            handler.postDelayed(tick, 3000); // first reading after a short moment, so a fix can arrive
        }
        return START_STICKY; // if the phone stops the service, ask to be restarted
    }

    private boolean goForeground() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Tracking", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("Shown while an Analyse session is running");
            nm.createNotificationChannel(ch);
        }
        Intent open = getPackageManager().getLaunchIntentForPackage(getPackageName());
        PendingIntent pi = open == null ? null : PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification n = new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_weather)
            .setContentTitle("Tracking")
            .setContentText("Reading the weather around you. Open the app to see changes or stop.")
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(pi)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build();
        try {
            ServiceCompat.startForeground(this, NOTIFICATION_ID, n,
                Build.VERSION.SDK_INT >= 29 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION : 0);
            return true;
        } catch (Exception e) {
            // e.g. restarted from the background without "Allow all the time" location
            return false;
        }
    }

    private void startLocation() {
        lm = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        if (lm == null) return;
        try {
            for (String prov : new String[] { LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER }) {
                if (!lm.getAllProviders().contains(prov)) continue;
                Location last = lm.getLastKnownLocation(prov);
                if (isBetter(last, best)) best = last;
            }
        } catch (SecurityException ignored) { }
        requestUpdates();
    }

    /** GPS every 15 s while moving; every 60 s while staying put, to save battery. */
    private void requestUpdates() {
        if (lm == null) return;
        try {
            lm.removeUpdates(this);
            for (String prov : new String[] { LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER }) {
                if (!lm.getAllProviders().contains(prov)) continue;
                long every = moving ? (prov.equals(LocationManager.GPS_PROVIDER) ? 15000 : 30000) : 60000;
                lm.requestLocationUpdates(prov, every, 0, this, Looper.getMainLooper());
            }
        } catch (SecurityException ignored) { }
    }

    private void startBarometer() {
        sm = (SensorManager) getSystemService(Context.SENSOR_SERVICE);
        Sensor s = sm != null ? sm.getDefaultSensor(Sensor.TYPE_PRESSURE) : null;
        if (s != null) sm.registerListener(this, s, 2_000_000);
    }

    private static boolean isBetter(Location l, Location cur) {
        if (l == null) return false;
        if (cur == null) return true;
        long dt = l.getTime() - cur.getTime();
        if (dt > 60_000) return true;   // much newer wins
        if (dt < -60_000) return false; // much older loses
        return l.getAccuracy() <= cur.getAccuracy() * 1.2f || dt > 0 && l.getAccuracy() < 100;
    }

    @Override public void onLocationChanged(Location l) {
        if (isBetter(l, best)) best = l;
        // Light route point when moving, so routes on a walk or drive keep their shape.
        Location ref = lastRoute != null && lastRouteAt > lastSampleAt ? lastRoute : lastSampled;
        long gap = routeM < 500 ? 30_000 : 60_000;
        if (ref != null && best != null && best.distanceTo(ref) > routeM
            && System.currentTimeMillis() - Math.max(lastSampleAt, lastRouteAt) > gap) sample(true);
    }
    @Override public void onProviderEnabled(String p) { }
    @Override public void onProviderDisabled(String p) { }
    @Override public void onStatusChanged(String p, int s, Bundle b) { }

    @Override public void onSensorChanged(SensorEvent e) {
        if (e.values != null && e.values.length > 0) { baro = e.values[0]; baroAt = System.currentTimeMillis(); }
    }
    @Override public void onAccuracyChanged(Sensor s, int a) { }

    private void sample(boolean routeOnly) {
        long now = System.currentTimeMillis();
        try {
            JSONObject o = new JSONObject();
            o.put("t", now);
            if (routeOnly) o.put("r", 1);
            else o.put("mv", moving ? 1 : 0);
            if (best != null) {
                o.put("lat", best.getLatitude());
                o.put("lon", best.getLongitude());
                o.put("acc", Math.round(best.getAccuracy()));
                o.put("lt", best.getTime());
                if (best.hasAltitude()) o.put("alt", Math.round(best.getAltitude()));
            }
            if (!Float.isNaN(baro) && now - baroAt < 60_000) o.put("b", Math.round(baro * 100) / 100.0);
            try (FileWriter w = new FileWriter(file(this), true)) { w.write(o.toString()); w.write('\n'); }
            if (routeOnly) { lastRoute = best; lastRouteAt = now; }
            else { prefs(this).edit().putLong("lastSampleAt", now).apply(); lastSampleAt = now; lastSampled = best; }
            if (wakeLock != null) wakeLock.acquire(30 * 60 * 1000L);
            RecorderPlugin.emitSample();
        } catch (Exception ignored) { }
    }

    @Override public void onDestroy() {
        running = false;
        if (handler != null) handler.removeCallbacks(tick);
        try { if (lm != null) lm.removeUpdates(this); } catch (Exception ignored) { }
        if (sm != null) sm.unregisterListener(this);
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
