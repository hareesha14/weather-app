package io.github.hareesha14.weather;

import android.content.Context;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Reads the phone's own air-pressure sensor (barometer), if it has one.
 * Readings are station pressure at the phone's height, in hPa.
 * JS: Capacitor.Plugins.Barometer.isAvailable() / start() / getLatest() / stop()
 */
@CapacitorPlugin(name = "Barometer")
public class BarometerPlugin extends Plugin implements SensorEventListener {
    private SensorManager sm;
    private Sensor sensor;
    private volatile float latest = Float.NaN;
    private volatile long latestAt = 0;
    private boolean running = false;

    @Override
    public void load() {
        sm = (SensorManager) getContext().getSystemService(Context.SENSOR_SERVICE);
        sensor = sm != null ? sm.getDefaultSensor(Sensor.TYPE_PRESSURE) : null;
    }

    @PluginMethod
    public void isAvailable(PluginCall call) {
        JSObject r = new JSObject();
        r.put("available", sensor != null);
        call.resolve(r);
    }

    @PluginMethod
    public void start(PluginCall call) {
        if (sensor == null) { call.reject("No pressure sensor on this phone", "UNAVAILABLE"); return; }
        if (!running) {
            // About one reading every 2 seconds is plenty; values are averaged by the sensor anyway.
            sm.registerListener(this, sensor, 2_000_000);
            running = true;
        }
        call.resolve();
    }

    @PluginMethod
    public void getLatest(PluginCall call) {
        JSObject r = new JSObject();
        if (Float.isNaN(latest)) { r.put("pressure", null); r.put("time", null); }
        else { r.put("pressure", (double) latest); r.put("time", latestAt); }
        call.resolve(r);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        stopSensor();
        call.resolve();
    }

    private void stopSensor() {
        if (running && sm != null) sm.unregisterListener(this);
        running = false;
    }

    @Override
    protected void handleOnDestroy() { stopSensor(); }

    @Override
    public void onSensorChanged(SensorEvent e) {
        if (e.values != null && e.values.length > 0) { latest = e.values[0]; latestAt = System.currentTimeMillis(); }
    }

    @Override
    public void onAccuracyChanged(Sensor s, int accuracy) { }
}
