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
import android.net.Uri;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

@CapacitorPlugin(name="FieldValidation", permissions={
    @Permission(alias="rear", strings={Manifest.permission.CAMERA})
})
public class FieldValidationPlugin extends Plugin implements SensorEventListener {
    private final Handler main = new Handler(Looper.getMainLooper());
    // Diagnostic only, once per changed maneuver. No screenshots or pixel reads.
    @PluginMethod
    public void arrowFrame(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) { call.resolve(); return; }
        main.post(() -> observeDraw(call));
    }

    @androidx.annotation.RequiresApi(23)
    private void observeDraw(PluginCall call) {
        if (!visible()) { call.resolve(); return; }
        android.webkit.WebView view = getBridge().getWebView();
        if (view == null || !view.isShown()) { call.resolve(); return; }
        class Frame implements android.view.ViewTreeObserver.OnDrawListener, Runnable {
            boolean finished;
            long drawn, ready;
            @Override public void onDraw() {
                if (drawn != 0 || finished) return;
                drawn = System.currentTimeMillis();
                main.post(this);
            }
            @Override public void run() {
                if (finished) return;
                finished = true;
                main.removeCallbacks(this);
                android.view.ViewTreeObserver observer = view.getViewTreeObserver();
                if (observer.isAlive()) observer.removeOnDrawListener(this);
                JSObject result = new JSObject();
                if (drawn > 0) result.put("readyAt",ready).put("drawAt",drawn);
                call.resolve(result);
            }
        }
        Frame frame = new Frame();
        main.postDelayed(frame, 1500);
        view.postVisualStateCallback(0, new android.webkit.WebView.VisualStateCallback() {
            @Override public void onComplete(long requestId) {
                if (frame.finished || !view.isShown()) return;
                frame.ready = System.currentTimeMillis();
                view.getViewTreeObserver().addOnDrawListener(frame);
                view.postInvalidateOnAnimation();
            }
        });
    }
    private final Runnable timeout = this::stopSensors;
    private SensorManager sensors;
    private ValidationCamera camera;
    private boolean running, luxAvailable, charging;
    private MountPreview preview;
    private ValidationCamera previewCamera;
    private long previewStart;
    private final Runnable supervise=new Runnable(){
        @Override public void run(){
            if(preview==null)return;
            long now=SystemClock.elapsedRealtime();
            try{
                if(!visible()||getPermissionState("rear")!=PermissionState.GRANTED)endPreview("paused");
                else if(now-previewStart>=45000)endPreview("timeout");
                else if(previewCamera==null||"unavailable".equals(previewCamera.status())||
                        (preview.lastFrame==0?now-previewStart>8000:now-preview.lastFrame>2500))endPreview("unavailable");
                else if(now-powerCheck>=3000&&!powerAllowsCamera())endPreview("power");
                else main.postDelayed(this,500);
            }catch(RuntimeException e){endPreview("unavailable");}
        }
    };
    private void endPreview(String reason){
        if(preview==null)return;
        preview.result=null;preview.reason=reason;
        releasePreview();
        MountPreview old=preview;preview=null;
        old.dismiss();
    }
    private void releasePreview(){
        main.removeCallbacks(supervise);
        if(previewCamera!=null)previewCamera.close();
        previewCamera=null;
    }
    @PluginMethod public void cancelPreview(PluginCall call){
        main.post(()->{endPreview("cancel");call.resolve();});
    }
    @PluginMethod public void previewRear(PluginCall call){
        main.post(()->{
            try{
                if(!visible()||running||preview!=null||!Boolean.TRUE.equals(call.getBoolean("parked"))||
                        getPermissionState("rear")!=PermissionState.GRANTED){call.reject("NOT_READY");return;}
                if(!powerAllowsCamera()){call.reject("POWER");return;}
                int current=call.getInt("yaw",0);
                MountPreview panel=new MountPreview(getActivity(),Boolean.TRUE.equals(call.getBoolean("ko")),current);
                panel.setOnDismissListener(dialog->{
                    if(preview==panel){releasePreview();preview=null;}
                    JSObject answer=new JSObject();
                    answer.put("reason",panel.reason);
                    if(panel.result!=null)answer.put("yaw",panel.result.intValue());
                    call.resolve(answer);
                });
                panel.show();
                preview=panel;previewStart=SystemClock.elapsedRealtime();
                previewCamera=new ValidationCamera(getContext().getApplicationContext(),charging,panel);
                main.postDelayed(supervise,500);
            }catch(RuntimeException e){
                if(preview!=null)endPreview("unavailable");
                else call.reject("UNAVAILABLE");
            }
        });
    }
    private String cameraStatus;
    private long powerCheck;
    private JSObject light, pose, pressure;
    private boolean gravityAvailable, impulseActive;
    private final VerticalImpulse impulse=new VerticalImpulse();

    private void configureImpulse(boolean active) {
        if(active==impulseActive)return;
        Sensor acc=sensors.getDefaultSensor(Sensor.TYPE_ACCELEROMETER);
        if(acc==null)return;
        sensors.unregisterListener(this,acc);
        impulse.reset();
        impulseActive=active && sensors.registerListener(this,acc,40000,main);
        if(!gravityAvailable&&!impulseActive)subscribe(Sensor.TYPE_ACCELEROMETER);
    }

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
    private boolean powerAllowsCamera() {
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
        return LightMetrics.allowCamera(percent,charging,power.isPowerSaveMode(),thermal);
    }
    private void checkPower() {
        if (!powerAllowsCamera()) {
            if(camera!=null)camera.close();
            camera=null;
            cameraStatus="power";
        }
    }

    // No background service, stored permission preference or passive recorder.
    // Every read needs an active, visible navigation heartbeat from the WebView.
    @PluginMethod public void read(PluginCall call) {
        main.post(() -> {
            endPreview("paused");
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
                    gravityAvailable=subscribe(Sensor.TYPE_GRAVITY);
                    if(!gravityAvailable)subscribe(Sensor.TYPE_ACCELEROMETER);
                    subscribe(Sensor.TYPE_PRESSURE);
                    cameraStatus="off";
                    powerCheck=-30000;
                }
                configureImpulse(Boolean.TRUE.equals(call.getBoolean("impulses")));
                result.put("impulses",impulseActive);
                long peakAt=impulse.pendingAt(System.currentTimeMillis());
                if(peakAt>0) {
                    JSObject peak=new JSObject();
                    peak.put("at",peakAt);
                    peak.put("peak",impulse.consumePeak());
                    result.put("impulse",peak);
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
                if(camera!=null){
                    SunWindow target=null;
                    JSObject aim=call.getObject("aim");
                    if(aim!=null&&pose!=null&&pose.optBoolean("gravity")){
                        long at=aim.optLong("at",0);
                        if(Math.abs(at-pose.optLong("at",0))<=1500)
                            target=new SunWindow(at,aim.optDouble("yaw"),aim.optDouble("altitude"),
                                pose.optDouble("x"),pose.optDouble("y"),pose.optDouble("z"));
                    }
                    camera.aim(target);
                }
                result.put("lightAvailable",luxAvailable);
                result.put("cameraState",camera==null?cameraStatus:camera.status());
                if (light!=null) result.put("light",light);
                if (pose!=null) result.put("pose",pose);
                if (pressure!=null) result.put("pressure",pressure);
                JSObject image=camera==null?null:camera.stats();
                if(image!=null)result.put("image",image);
                call.resolve(result);
            } catch (RuntimeException e) { stopSensors(); call.reject("VALIDATION_UNAVAILABLE"); }
        });
    }
    @Override public void onSensorChanged(SensorEvent event) {
        if (!running) return;
        long at=System.currentTimeMillis()-(SystemClock.elapsedRealtimeNanos()-event.timestamp)/1000000L;
        float[] v=event.values;
        if(event.sensor.getType()==Sensor.TYPE_ACCELEROMETER && impulseActive) {
            impulse.observe(at,v[0],v[1],v[2]);
            if(gravityAvailable)return;
        }
        JSObject out=new JSObject();
        out.put("at",at);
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
        endPreview("paused");
        running=false;
        main.removeCallbacks(timeout);
        if(sensors!=null)sensors.unregisterListener(this);
        if(camera!=null)camera.close();
        camera=null;
        light=null; pose=null; pressure=null;
        impulseActive=false; impulse.reset();
    }
    @Override protected void handleOnPause() { stopSensors(); }
    @Override protected void handleOnDestroy() { stopSensors(); }

    @Override public void load() {
        // Also clean up after a picker was abandoned during process termination.
        File cache = getContext().getCacheDir();
        getBridge().execute(() -> ValidationZip.cleanCache(cache, System.currentTimeMillis()));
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
        File staging;
        try {
            staging = zip.stage(getContext().getCacheDir());
        } catch (IOException | RuntimeException e) {
            call.reject("STAGE_FAILED"); return;
        }
        call.getData().put("staged", staging.getName());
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
                writeZip(call, zip, target);
            } catch (IOException | RuntimeException e) {
                call.reject("STAGE_FAILED");
            } finally {
                if (staging != null) staging.delete();
            }
        });
    }

    private void writeZip(PluginCall call, ValidationZip zip, Uri target) {
        ContentResolver resolver = getContext().getContentResolver();
        try {
            zip.save(new ValidationZip.Destination() {
                @Override public OutputStream write() throws IOException {
                    return resolver.openOutputStream(target, "wt");
                }
                @Override public InputStream read() throws IOException {
                    return resolver.openInputStream(target);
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
        call.resolve(response);
    }
}
