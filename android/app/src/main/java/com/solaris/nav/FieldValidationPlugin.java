package com.solaris.nav;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.net.Uri;
import android.os.Environment;
import android.provider.MediaStore;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

@CapacitorPlugin(name="FieldValidation", permissions={
    @Permission(alias="rear", strings={Manifest.permission.CAMERA})
})
public class FieldValidationPlugin extends Plugin implements SensorEventListener {
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable timeout = this::stopSensors;
    private SensorManager sensors;
    private ValidationCamera camera;
    private boolean running, luxAvailable, charging;
    private String cameraStatus;
    private long powerCheck;
    private JSObject light, pose, pressure;

    @PluginMethod public void enableRear(PluginCall call) {
        if (getPermissionState("rear") == PermissionState.GRANTED) permissionResult(call);
        else requestPermissionForAlias("rear", call, "permissionResult");
    }
    @PermissionCallback private void permissionResult(PluginCall call) {
        JSObject result=new JSObject();
        result.put("granted",getPermissionState("rear")==PermissionState.GRANTED);
        call.resolve(result);
    }

    private boolean subscribe(int type) {
        Sensor sensor=sensors.getDefaultSensor(type);
        return sensor!=null && sensors.registerListener(this, sensor, 200000, main);
    }
    private boolean visible() {
        return MainActivity.foreground && (Build.VERSION.SDK_INT<24 || !getActivity().isInPictureInPictureMode());
    }
    private void checkPower() {
        powerCheck=SystemClock.elapsedRealtime();
        Intent battery=getContext().registerReceiver(null,new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
        int percent=-1;
        if (battery!=null) {
            int scale=battery.getIntExtra(BatteryManager.EXTRA_SCALE,100);
            if (scale>0) percent=battery.getIntExtra(BatteryManager.EXTRA_LEVEL,-1)*100/scale;
            charging=battery.getIntExtra(BatteryManager.EXTRA_PLUGGED,0)>0;
        }
        PowerManager power=(PowerManager)getContext().getSystemService(Context.POWER_SERVICE);
        int thermal=Build.VERSION.SDK_INT>=29 ? power.getCurrentThermalStatus() : 0;
        if (!LightMetrics.allowCamera(percent,charging,power.isPowerSaveMode(),thermal)) {
            if(camera!=null)camera.close();
            camera=null;
            cameraStatus="power";
        }
    }

    // No background service, stored permission preference or passive recorder.
    // Every read needs an active, visible navigation heartbeat from the WebView.
    @PluginMethod public void read(PluginCall call) {
        main.post(() -> {
            JSObject result=new JSObject();
            if (!visible() || !Boolean.TRUE.equals(call.getBoolean("active"))) {
                stopSensors(); result.put("paused",true); call.resolve(result); return;
            }
            try {
                main.removeCallbacks(timeout);
                main.postDelayed(timeout, 12000);
                if (!running) {
                    sensors=(SensorManager)getContext().getSystemService(Context.SENSOR_SERVICE);
                    running=true;
                    luxAvailable=subscribe(Sensor.TYPE_LIGHT);
                    if (!subscribe(Sensor.TYPE_GRAVITY)) subscribe(Sensor.TYPE_ACCELEROMETER);
                    subscribe(Sensor.TYPE_PRESSURE);
                    cameraStatus="off";
                    powerCheck=-30000;
                }
                boolean request=Boolean.TRUE.equals(call.getBoolean("camera"));
                if (!request || getPermissionState("rear")!=PermissionState.GRANTED) {
                    if (camera!=null) camera.close();
                    camera=null;
                    cameraStatus=request?"denied":"off";
                } else {
                    if (SystemClock.elapsedRealtime()-powerCheck>=10000 || "off".equals(cameraStatus)) {
                        cameraStatus="ready";
                        checkPower();
                    }
                    if (camera==null && "ready".equals(cameraStatus))
                        camera=new ValidationCamera(getContext().getApplicationContext(),charging);
                }
                result.put("lightAvailable",luxAvailable);
                result.put("cameraState",camera==null?cameraStatus:camera.status());
                if (light!=null) result.put("light",light);
                if (pose!=null) result.put("pose",pose);
                if (pressure!=null) result.put("pressure",pressure);
                if (camera!=null && camera.stats()!=null) result.put("image",camera.stats());
                call.resolve(result);
            } catch (RuntimeException e) { stopSensors(); call.reject("VALIDATION_UNAVAILABLE"); }
        });
    }
    @Override public void onSensorChanged(SensorEvent event) {
        if (!running) return;
        JSObject out=new JSObject();
        out.put("at",System.currentTimeMillis()-(SystemClock.elapsedRealtimeNanos()-event.timestamp)/1000000L);
        float[] v=event.values;
        switch (event.sensor.getType()) {
            case Sensor.TYPE_LIGHT:
                out.put("lux",(double)v[0]);
                out.put("maximum",(double)event.sensor.getMaximumRange());
                light=out; break;
            case Sensor.TYPE_PRESSURE:
                out.put("hPa",(double)v[0]); pressure=out; break;
            default:
                out.put("gravity",event.sensor.getType()==Sensor.TYPE_GRAVITY);
                out.put("x",(double)v[0]);out.put("y",(double)v[1]);out.put("z",(double)v[2]);
                pose=out;
        }
    }
    @Override public void onAccuracyChanged(Sensor sensor,int accuracy) {}
    @PluginMethod public void stop(PluginCall call) {
        main.post(() -> {stopSensors();call.resolve();});
    }
    private void stopSensors() {
        running=false;
        main.removeCallbacks(timeout);
        if(sensors!=null)sensors.unregisterListener(this);
        if(camera!=null)camera.close();
        camera=null;
        light=null; pose=null; pressure=null;
    }
    @Override protected void handleOnPause() { stopSensors(); }
    @Override protected void handleOnDestroy() { stopSensors(); }

    @Override public void load() {
        // Also clean up after a picker was abandoned during process termination.
        File cache = getContext().getCacheDir();
        getBridge().execute(() -> ValidationZip.cleanCache(cache, System.currentTimeMillis()));
    }

    @PluginMethod public void exportOptions(PluginCall call) {
        JSObject options = new JSObject();
        options.put("downloads", Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q);
        call.resolve(options);
    }

    @PluginMethod public void saveZip(PluginCall call) {
        // Capacitor serializes the full activity call twice in onSaveInstanceState.
        // Remove the payload before launching any activity, even for small trips.
        String data = call.getString("base64", "");
        call.getData().remove("base64");
        if (!data.startsWith("UEsDB") || data.length() > 12 * 1024 * 1024) {
            call.reject("INVALID_ARCHIVE"); return;
        }
        ValidationZip zip;
        try {
            zip = new ValidationZip(Base64.decode(data, Base64.NO_WRAP));
            if (zip.bytes.length != call.getInt("bytes", -1) || !zip.digest.equals(call.getString("sha256"))) {
                call.reject("INVALID_ARCHIVE"); return;
            }
        } catch (IOException | IllegalArgumentException e) {
            call.reject("INVALID_ARCHIVE"); return;
        }
        String name = "SolarLess-Validation-" + System.currentTimeMillis() + ".zip";
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && !Boolean.TRUE.equals(call.getBoolean("picker"))) {
            saveDownload(call, zip, name);
            return;
        }
        File staging;
        try {
            staging = zip.stage(getContext().getCacheDir());
        } catch (IOException | RuntimeException e) {
            call.reject("STAGE_FAILED"); return;
        }
        call.getData().put("staged", staging.getName());
        call.getData().put("filename", name);
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("application/zip");
        intent.putExtra(Intent.EXTRA_TITLE, name);
        getActivity().runOnUiThread(() -> {
            try {
                startActivityForResult(call, intent, "saveResult");
            } catch (RuntimeException e) {
                staging.delete();
                call.reject("PICKER_FAILED");
            }
        });
    }

    @androidx.annotation.RequiresApi(Build.VERSION_CODES.Q)
    private void saveDownload(PluginCall call, ValidationZip zip, String name) {
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        values.put(MediaStore.MediaColumns.MIME_TYPE, "application/zip");
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/SolarLess");
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri target;
        try {
            target = getContext().getContentResolver().insert(
                MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), values);
        } catch (RuntimeException e) {
            call.reject("DOWNLOAD_UNAVAILABLE"); return;
        }
        if (target == null) { call.reject("DOWNLOAD_UNAVAILABLE"); return; }
        writeZip(call, zip, target, true, name);
    }

    @ActivityCallback private void saveResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        getBridge().execute(() -> {
            File staging = null;
            try {
                staging = ValidationZip.staged(getContext().getCacheDir(), call.getString("staged", ""));
                if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
                    JSObject response = new JSObject();
                    response.put("saved", false);
                    call.resolve(response); return;
                }
                Uri target = result.getData().getData();
                if (target == null || !"content".equals(target.getScheme())) {
                    call.reject("INVALID_TARGET"); return;
                }
                ValidationZip zip = ValidationZip.restore(staging, call.getString("sha256"));
                writeZip(call, zip, target, false, call.getString("filename"));
            } catch (IOException | RuntimeException e) {
                call.reject("STAGE_FAILED");
            } finally {
                if (staging != null) staging.delete();
            }
        });
    }

    private void writeZip(PluginCall call, ValidationZip zip, Uri target, boolean pending, String name) {
        ContentResolver resolver = getContext().getContentResolver();
        try {
            zip.save(new ValidationZip.Destination() {
                @Override public OutputStream write() throws IOException {
                    return resolver.openOutputStream(target, pending ? "w" : "wt");
                }
                @Override public InputStream read() throws IOException {
                    return resolver.openInputStream(target);
                }
                @Override public void publish() throws IOException {
                    if (pending && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        ContentValues ready = new ContentValues();
                        ready.put(MediaStore.MediaColumns.IS_PENDING, 0);
                        if (resolver.update(target, ready, null, null) != 1) throw new IOException("Cannot publish");
                    }
                }
                @Override public void discardPending() {
                    // Never delete any user-selected document, only our own new, unpublished row.
                    if (pending) resolver.delete(target, null, null);
                }
            });
        } catch (IOException | RuntimeException e) {
            call.reject("ZIP_NOT_VERIFIED"); return;
        }
        JSObject response = new JSObject();
        response.put("saved", true);
        response.put("verified", true);
        response.put("bytes", zip.bytes.length);
        response.put("sha256", zip.digest);
        if (pending) response.put("name", name);
        call.resolve(response);
    }
}
