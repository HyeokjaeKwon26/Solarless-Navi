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

    @PluginMethod public void saveZip(PluginCall call) {
        String data=call.getString("base64","");
        if (!data.startsWith("UEsDB") || data.length()>12*1024*1024) {
            call.reject("INVALID_ARCHIVE"); return;
        }
        Intent i=new Intent(Intent.ACTION_CREATE_DOCUMENT);
        i.addCategory(Intent.CATEGORY_OPENABLE);
        i.setType("application/zip");
        i.putExtra(Intent.EXTRA_TITLE,"SolarLess-Validation-"+System.currentTimeMillis()+".zip");
        startActivityForResult(call,i,"saveResult");
    }
    @ActivityCallback private void saveResult(PluginCall call, ActivityResult result) {
        if (call==null) return;
        JSObject response=new JSObject();
        if(result.getResultCode()!=Activity.RESULT_OK || result.getData()==null || result.getData().getData()==null) {
            response.put("saved",false);call.resolve(response);return;
        }
        android.net.Uri target=result.getData().getData();
        if (!"content".equals(target.getScheme())) { call.reject("INVALID_TARGET"); return; }
        getBridge().execute(() -> {
            try {
                try (OutputStream stream=getContext().getContentResolver().openOutputStream(target,"wt")) {
                    if (stream==null) throw new java.io.IOException();
                    stream.write(Base64.decode(call.getString("base64",""),Base64.NO_WRAP));
                }
                response.put("saved",true);call.resolve(response);
            } catch (Exception e) { call.reject("SAVE_FAILED"); }
        });
    }
}
