package com.solaris.nav;

import android.annotation.SuppressLint;
import android.content.Context;
import android.graphics.ImageFormat;
import android.hardware.camera2.*;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.media.Image;
import android.media.ImageReader;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.SystemClock;
import android.util.Size;
import com.getcapacitor.JSObject;
import java.util.Collections;

/** Selected rear camera only, with a single YUV output. The optional alignment view is process-local. */
final class ValidationCamera {
    private final HandlerThread thread = new HandlerThread("ValidationPhotometry");
    private final Handler handler;
    private CameraDevice device;
    private CameraCaptureSession session;
    private ImageReader reader;
    private volatile boolean closed;
    private boolean opening;
    private volatile String status = "opening";
    private volatile JSObject stats;
    private final SunSampleBuffer<JSObject> samples = new SunSampleBuffer<>();
    private boolean realtime;
    private int rotation;
    private volatile SunWindow target;
    private SunWindow sampled;
    private double sensorW,sensorH;
    private float focal;
    private double[] window;
    void aim(SunWindow aim) { target=aim; }
    private long lastFrame, lastResult;
    private double[] values;
    private Long exposure;
    private Integer iso;
    private long measuredAt;
    private final int interval;
    private final MountPreview preview;

    ValidationCamera(Context context, boolean charging) {
        this(context,charging,null);
    }

    ValidationCamera(Context context, boolean charging, MountPreview preview) {
        this.preview=preview;
        interval = preview!=null ? 125 : charging ? 500 : 1000;
        thread.start();
        handler = new Handler(thread.getLooper());
        handler.post(() -> open(context));
    }

    @SuppressLint("MissingPermission") // Runtime permission checked before creation; revocation is handled below.
    private void open(Context context) {
        if (closed) return;
        CameraManager manager = (CameraManager)context.getSystemService(Context.CAMERA_SERVICE);
        try {
            for (String id : manager.getCameraIdList()) {
                CameraCharacteristics c = manager.getCameraCharacteristics(id);
                if (!Integer.valueOf(CameraCharacteristics.LENS_FACING_BACK).equals(c.get(CameraCharacteristics.LENS_FACING))) continue;
                StreamConfigurationMap map = c.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
                Size[] sizes = map == null ? null : map.getOutputSizes(ImageFormat.YUV_420_888);
                Size size = null;
                if (sizes != null) for (Size s : sizes) {
                    int area = s.getWidth()*s.getHeight();
                    if (area > 1280*720) continue;
                    if (size == null || Math.abs(area-320*240) < Math.abs(size.getWidth()*size.getHeight()-320*240)) size = s;
                }
                if (size == null) continue;
                Integer angle = c.get(CameraCharacteristics.SENSOR_ORIENTATION);
                rotation = angle == null ? -1 : angle;
                android.util.SizeF sizeMm=c.get(CameraCharacteristics.SENSOR_INFO_PHYSICAL_SIZE);
                float[] focalLengths=c.get(CameraCharacteristics.LENS_INFO_AVAILABLE_FOCAL_LENGTHS);
                if(sizeMm!=null){sensorW=sizeMm.getWidth();sensorH=sizeMm.getHeight();}
                if(focalLengths!=null&&focalLengths.length>0)focal=focalLengths[0];
                realtime = Integer.valueOf(CameraCharacteristics.SENSOR_INFO_TIMESTAMP_SOURCE_REALTIME)
                    .equals(c.get(CameraCharacteristics.SENSOR_INFO_TIMESTAMP_SOURCE));
                reader = ImageReader.newInstance(size.getWidth(), size.getHeight(), ImageFormat.YUV_420_888, 2);
                reader.setOnImageAvailableListener(this::frame, handler);
                manager.openCamera(id, new CameraDevice.StateCallback() {
                    @Override public void onOpened(CameraDevice camera) {
                        opening=false;
                        if (closed) { camera.close(); thread.quitSafely(); return; }
                        device = camera;
                        configure();
                    }
                    @Override public void onError(CameraDevice camera, int error) { disconnected(camera); }
                    @Override public void onDisconnected(CameraDevice camera) { disconnected(camera); }
                }, handler);
                opening=true;
                return;
            }
        } catch (CameraAccessException | RuntimeException ignored) { /* fall through */ }
        fail();
    }

    @SuppressWarnings("deprecation")
    private void configure() {
        try {
            device.createCaptureSession(Collections.singletonList(reader.getSurface()), new CameraCaptureSession.StateCallback() {
                @Override public void onConfigured(CameraCaptureSession s) {
                    if (closed) { s.close(); return; }
                    session = s;
                    shoot();
                }
                @Override public void onConfigureFailed(CameraCaptureSession s) { s.close(); fail(); }
            }, handler);
        } catch (CameraAccessException | RuntimeException e) { fail(); }
    }

    private void shoot() {
        if (closed) return;
        try {
            CaptureRequest.Builder request = device.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
            request.addTarget(reader.getSurface());
            session.capture(request.build(), new CameraCaptureSession.CaptureCallback() {
                @Override public void onCaptureCompleted(CameraCaptureSession s, CaptureRequest request, TotalCaptureResult result) {
                    Long timestamp = result.get(CaptureResult.SENSOR_TIMESTAMP);
                    if (closed) return;
                    lastResult = timestamp == null ? -1 : timestamp;
                    exposure = result.get(CaptureResult.SENSOR_EXPOSURE_TIME);
                    iso = result.get(CaptureResult.SENSOR_SENSITIVITY);
                    Float actual=result.get(CaptureResult.LENS_FOCAL_LENGTH);
                    if(actual!=null)focal=actual;
                    publish();
                    handler.postDelayed(ValidationCamera.this::shoot, interval);
                }
                @Override public void onCaptureFailed(CameraCaptureSession s, CaptureRequest request, CaptureFailure failure) { fail(); }
            }, handler);
        } catch (CameraAccessException | RuntimeException e) { fail(); }
    }

    private void frame(ImageReader source) {
        if (closed) return;
        try (Image image = source.acquireLatestImage()) {
            if (image == null) return;
            Image.Plane y = image.getPlanes()[0];
            if(preview!=null){
                final int w=image.getWidth(),h=image.getHeight();
                double scale=sensorW>0&&sensorH>0 ? Math.max(w/sensorW,h/sensorH)*focal : 0;
                preview.frame(y.getBuffer(),w,h,y.getRowStride(),y.getPixelStride(),rotation,scale);
                status="active";
                return;
            }
            lastFrame = image.getTimestamp();
            measuredAt = System.currentTimeMillis() - (realtime ?
                (SystemClock.elapsedRealtimeNanos()-lastFrame)/1000000L : 0);
            values = LightMetrics.measure(y.getBuffer(), image.getWidth(), image.getHeight(), y.getRowStride(), y.getPixelStride());
            sampled=target;window=null;
            if(sampled!=null&&Math.abs(measuredAt-sampled.at)<=SunSampleBuffer.LIMIT_MS){
                double[] pos=sampled.project(rotation,sensorW,sensorH,focal,image.getWidth(),image.getHeight());
                window=SunWindow.sample(y.getBuffer(),image.getWidth(),image.getHeight(),y.getRowStride(),y.getPixelStride(),pos);
            }
            publish();
        } catch (RuntimeException ignored) { fail(); }
    }

    private void publish() {
        if (values == null || closed) return;
        JSObject data = new JSObject();
        data.put("at", measuredAt);
        data.put("clock", realtime ? "sensor" : "receipt");
        data.put("sensorRotation", rotation);
        data.put("target",sampled==null?"unaligned":Math.abs(measuredAt-sampled.at)>SunSampleBuffer.LIMIT_MS?"stale":
            window==null?"outside-or-unknown":"projected");
        if(window!=null){
            data.put("aimAt",sampled.at);
            String[] names={"sunX","sunY","sunClip","sunContrast","ringClip"};
            for(int i=0;i<names.length;i++)data.put(names[i],Math.round(window[i]*10000)/10000.0);
        }
        String[] keys = {"meanY","contrastY","brightFraction","centerBright","brightX","brightY"};
        for (int i=0;i<keys.length;i++) if (values[i]>=0) data.put(keys[i], Math.round(values[i]*10000)/10000.0);
        if (lastFrame == lastResult) {
            if (iso != null) data.put("iso", iso.intValue());
            if (exposure != null) data.put("exposureNs", exposure.longValue());
            if (iso!=null && iso>0 && exposure!=null && exposure>0)
                data.put("relativeY",Math.round(values[0]*1e9/iso/exposure*1000)/1000.0);
        }
        JSObject earlier = samples.offer(sampled, measuredAt, window != null, data);
        if (earlier != null) data.put("previousSun", earlier);
        stats = data;
        status = "active";
    }
    JSObject stats() { return closed ? null : stats; }
    private void disconnected(CameraDevice camera) {
        opening=false;
        camera.close();
        if(closed)thread.quitSafely();
        else fail();
    }
    String status() { return status; }
    private void fail() { status = "unavailable"; close(); }
    void close() {
        if (closed) return;
        closed = true;
        handler.post(() -> {
            if (session != null) session.close();
            if (device != null) device.close();
            if (reader != null) reader.close();
            samples.clear();
            stats = null;
            if(!opening)thread.quitSafely();
        });
    }
}
