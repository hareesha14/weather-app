package io.github.hareesha14.weather;

import android.content.Context;
import android.hardware.Sensor;
import android.hardware.SensorManager;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** JS side of storm watch: Capacitor.Plugins.StormWatch */
@CapacitorPlugin(name = "StormWatch")
public class StormWatchPlugin extends Plugin {

    @PluginMethod
    public void configure(PluginCall call) {
        Context c = getContext();
        boolean enabled = call.getBoolean("enabled", false);
        double lat = call.getDouble("lat", 0.0), lon = call.getDouble("lon", 0.0);
        StormCheck.prefs(c).edit()
            .putBoolean("enabled", enabled)
            .putLong("lat", Double.doubleToLongBits(lat)).putLong("lon", Double.doubleToLongBits(lon))
            .putString("name", call.getString("name", "home"))
            .putBoolean("useGps", call.getBoolean("useGps", true))
            .apply();
        if (enabled) StormWatchJob.schedule(c); else StormWatchJob.cancel(c);
        call.resolve();
    }

    @PluginMethod
    public void status(PluginCall call) {
        Context c = getContext();
        android.content.SharedPreferences p = StormCheck.prefs(c);
        JSObject r = new JSObject();
        r.put("enabled", p.getBoolean("enabled", false));
        r.put("lastCheckAt", p.getLong("lastCheckAt", 0));
        r.put("lastResult", p.getString("lastResult", ""));
        r.put("lastPlace", p.getString("lastPlace", ""));
        SensorManager sm = (SensorManager) c.getSystemService(Context.SENSOR_SERVICE);
        r.put("barometer", sm != null && sm.getDefaultSensor(Sensor.TYPE_PRESSURE) != null);
        call.resolve(r);
    }

    /** Runs a check now (from Settings), and shows any warning even if it was sent recently. */
    @PluginMethod
    public void checkNow(PluginCall call) {
        final Context c = getContext().getApplicationContext();
        new Thread(() -> {
            String res = StormCheck.run(c, true);
            JSObject r = new JSObject(); r.put("result", res); call.resolve(r);
        }).start();
    }
}
