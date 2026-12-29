package io.github.hareesha14.weather;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.hardware.Sensor;
import android.hardware.SensorManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileReader;
import java.io.FileWriter;
import org.json.JSONObject;

/** JS side of the session recorder: Capacitor.Plugins.Recorder */
@CapacitorPlugin(
    name = "Recorder",
    permissions = {
        @Permission(alias = "location", strings = { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION }),
        @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
    }
)
public class RecorderPlugin extends Plugin {
    private static RecorderPlugin instance;

    @Override public void load() { instance = this; }
    @Override protected void handleOnDestroy() { if (instance == this) instance = null; }

    /** Called by the service after each reading; the app then reads the new lines. */
    static void emitSample() {
        RecorderPlugin p = instance;
        if (p != null) p.notifyListeners("sample", new JSObject());
    }

    @PluginMethod
    public void start(PluginCall call) {
        if (getPermissionState("location") != PermissionState.GRANTED) { requestPermissionForAlias("location", call, "afterLocation"); return; }
        afterLocation(call);
    }

    @PermissionCallback
    private void afterLocation(PluginCall call) {
        if (getPermissionState("location") != PermissionState.GRANTED) { call.reject("Location is not allowed", "NOT_AUTHORIZED"); return; }
        // Android 13+: the "Tracking" notification needs notification permission.
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "afterNotifications"); return;
        }
        begin(call);
    }

    @PermissionCallback
    private void afterNotifications(PluginCall call) { begin(call); }

    private void begin(PluginCall call) {
        Context c = getContext();
        long now = System.currentTimeMillis();
        RecorderService.file(c).delete();
        RecorderService.prefs(c).edit()
            .putBoolean("active", true).putLong("startedAt", now).putLong("lastSampleAt", 0)
            .putInt("interval", call.getInt("intervalSec", 120)).putInt("still", call.getInt("stillSec", 600))
            .putInt("routeM", call.getInt("routeM", 500)).apply();
        try {
            ContextCompat.startForegroundService(c, new Intent(c, RecorderService.class));
        } catch (Exception e) {
            RecorderService.prefs(c).edit().putBoolean("active", false).apply();
            call.reject("Could not start tracking: " + e.getMessage(), "START_FAILED"); return;
        }
        JSObject r = new JSObject(); r.put("startedAt", now); call.resolve(r);
    }

    /** Starts the service again for a session that is still active (e.g. after the phone stopped it). */
    @PluginMethod
    public void resume(PluginCall call) {
        Context c = getContext();
        if (!RecorderService.prefs(c).getBoolean("active", false)) { call.resolve(); return; }
        if (getPermissionState("location") != PermissionState.GRANTED) { call.reject("Location is not allowed", "NOT_AUTHORIZED"); return; }
        try { ContextCompat.startForegroundService(c, new Intent(c, RecorderService.class)); call.resolve(); }
        catch (Exception e) { call.reject("Could not restart tracking: " + e.getMessage(), "START_FAILED"); }
    }

    /** City / Long trip switch during a session: new reading times and route spacing, same session file. */
    @PluginMethod
    public void setIntervals(PluginCall call) {
        Context c = getContext();
        android.content.SharedPreferences p = RecorderService.prefs(c);
        p.edit().putInt("interval", call.getInt("intervalSec", p.getInt("interval", 120)))
            .putInt("still", call.getInt("stillSec", p.getInt("still", 600)))
            .putInt("routeM", call.getInt("routeM", p.getInt("routeM", 500))).apply();
        if (p.getBoolean("active", false)) {
            try { ContextCompat.startForegroundService(c, new Intent(c, RecorderService.class)); } catch (Exception ignored) { }
        }
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        Context c = getContext();
        RecorderService.prefs(c).edit().putBoolean("active", false).apply();
        c.stopService(new Intent(c, RecorderService.class));
        call.resolve();
    }

    @PluginMethod
    public void status(PluginCall call) {
        Context c = getContext();
        android.content.SharedPreferences p = RecorderService.prefs(c);
        JSObject r = new JSObject();
        r.put("active", p.getBoolean("active", false));
        r.put("running", RecorderService.running);
        r.put("startedAt", p.getLong("startedAt", 0));
        r.put("lastSampleAt", p.getLong("lastSampleAt", 0));
        r.put("interval", p.getInt("interval", 120));
        r.put("still", p.getInt("still", 600));
        SensorManager sm = (SensorManager) c.getSystemService(Context.SENSOR_SERVICE);
        r.put("barometer", sm != null && sm.getDefaultSensor(Sensor.TYPE_PRESSURE) != null);
        r.put("bgLocation", Build.VERSION.SDK_INT < 29 || ContextCompat.checkSelfPermission(c, Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED);
        PowerManager pm = (PowerManager) c.getSystemService(Context.POWER_SERVICE);
        r.put("batteryUnrestricted", pm != null && pm.isIgnoringBatteryOptimizations(c.getPackageName()));
        call.resolve(r);
    }

    /** Lines of the session file from index `from` (0-based). */
    @PluginMethod
    public void read(PluginCall call) {
        int from = Math.max(0, call.getInt("from", 0));
        int max = call.getInt("max", 3000);
        JSArray out = new JSArray();
        int i = 0;
        File f = RecorderService.file(getContext());
        if (f.exists()) {
            try (BufferedReader br = new BufferedReader(new FileReader(f))) {
                String line;
                while ((line = br.readLine()) != null) {
                    if (line.isEmpty()) continue;
                    if (i >= from && out.length() < max) { try { out.put(new JSONObject(line)); } catch (Exception ignored) { } }
                    i++;
                }
            } catch (Exception e) { call.reject("Could not read the session: " + e.getMessage()); return; }
        }
        JSObject r = new JSObject(); r.put("samples", out); r.put("total", i); r.put("next", Math.min(i, from + out.length()));
        call.resolve(r);
    }

    @PluginMethod
    public void openBatterySettings(PluginCall call) {
        Context c = getContext();
        try {
            Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + c.getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK); c.startActivity(i);
        } catch (Exception e) {
            try { Intent i = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS); i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK); c.startActivity(i); } catch (Exception ignored) { }
        }
        call.resolve();
    }

    @PluginMethod
    public void openAppSettings(PluginCall call) {
        Context c = getContext();
        Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + c.getPackageName()));
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try { c.startActivity(i); } catch (Exception ignored) { }
        call.resolve();
    }
}
