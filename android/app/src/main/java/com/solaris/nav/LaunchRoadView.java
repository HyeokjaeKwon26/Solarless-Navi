package com.solaris.nav;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.RectF;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Base64;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import androidx.core.content.ContextCompat;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

// Display only. No location from this surface is forwarded to routing or tracking.
final class LaunchRoadView extends View implements LocationListener {
    private static final String PREFIX = "data:image/webp;base64,";
    private final MainActivity host;
    private final LocationManager locations;
    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
    private final float density;
    private double lat, lng;
    private boolean closed, korean;
    private Bitmap image;
    private Location point;
    private long firstDraw = -1, pointDraw = -1;

    private final RectF target = new RectF();
    LaunchRoadView(Context activity) {
        super(activity);
        host = (MainActivity) activity;
        setOnClickListener(v -> stop());
        locations = (LocationManager) activity.getSystemService(Context.LOCATION_SERVICE);
        density = getResources().getDisplayMetrics().density;
    }

    private static boolean allowed(Context c) {
        return ContextCompat.checkSelfPermission(c, Manifest.permission.ACCESS_FINE_LOCATION)
            == PackageManager.PERMISSION_GRANTED;
    }
    private static File file(Context c) {
        return new File(c.getNoBackupFilesDir(), "launch-roads-v1.json");
    }
    // Called on the Capacitor plugin thread, serialized with the initial read.
    static synchronized void store(Context c, String value) {
        File f = file(c);
        if (!allowed(c) || value == null || value.length() > 101000) {
            f.delete();
            return;
        }
        try (FileOutputStream out = new FileOutputStream(f)) {
            out.write(value.getBytes(StandardCharsets.UTF_8));
        } catch (Exception invalid) { f.delete(); }
    }
    private static synchronized JSONObject read(Context c) {
        File f = file(c);
        if (!f.exists()) return null;
        try (FileInputStream in = new FileInputStream(f)) {
            if (!allowed(c) || f.length() > 101000) throw new IllegalArgumentException();
            byte[] data = new byte[(int) f.length()];
            new java.io.DataInputStream(in).readFully(data);
            JSONObject obj = new JSONObject(new String(data, StandardCharsets.UTF_8));
            if (!LaunchRoadPolicy.usable(obj.getDouble("lat"), obj.getDouble("lng"),
                    obj.getLong("timestamp"), System.currentTimeMillis()) ||
                    !obj.getString("image").startsWith(PREFIX)) throw new IllegalArgumentException();
            return obj;
        } catch (Exception invalid) { f.delete(); return null; }
    }
    void start() {
        new Thread(() -> {
            try {
                JSONObject o = read(host);
                if (o == null) return;
                byte[] bytes = Base64.decode(o.getString("image").substring(PREFIX.length()), Base64.DEFAULT);
                BitmapFactory.Options opts = new BitmapFactory.Options();
                opts.inJustDecodeBounds = true;
                BitmapFactory.decodeByteArray(bytes, 0, bytes.length, opts);
                if (opts.outWidth != 512 || opts.outHeight != 768 || !"image/webp".equals(opts.outMimeType)) return;
                Bitmap bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
                if (bitmap != null) host.runOnUiThread(() -> show(o, bitmap));
            } catch (Exception ignored) { /* The WebView remains usable. */ }
        }, "launch-roads").start();
    }
    private void show(JSONObject o, Bitmap bitmap) {
        if (closed || host.isFinishing() || host.isDestroyed() || !allowed(host)) return;
        image = bitmap;
        lat = o.optDouble("lat");
        lng = o.optDouble("lng");
        korean = o.optBoolean("ko");
        try {
            if (ContextCompat.checkSelfPermission(host, Manifest.permission.ACCESS_FINE_LOCATION)
                    != PackageManager.PERMISSION_GRANTED) return;
            locations.requestLocationUpdates(LocationManager.PASSIVE_PROVIDER, 0, 0, this, Looper.getMainLooper());
            onLocationChanged(locations.getLastKnownLocation(LocationManager.GPS_PROVIDER));
            onLocationChanged(locations.getLastKnownLocation(LocationManager.NETWORK_PROVIDER));
        } catch (RuntimeException ignored) { /* No passive provider available. */ }
        if (closed) return;
        host.addContentView(this, new ViewGroup.LayoutParams(-1, -1));
        postDelayed(this::stop, 6200);
    }
    void handoff(boolean live) {
        if (closed || (!live && point != null)) return;
        if (Build.VERSION.SDK_INT < 23 || getParent() == null) { stop(); return; }
        afterPaint(live);
    }
    @androidx.annotation.RequiresApi(23)
    private void afterPaint(boolean live) {
        host.getBridge().getWebView().postVisualStateCallback(1, new WebView.VisualStateCallback() {
            @Override public void onComplete(long id) { if (live || point == null) stop(); }
        });
    }
    long previewMs() { return firstDraw; }
    long pointMs() { return pointDraw; }
    void stop() {
        if (closed) return;
        closed = true;
        try { locations.removeUpdates(this); } catch (RuntimeException ignored) { }
        if (getParent() instanceof ViewGroup) ((ViewGroup)getParent()).removeView(this);
        image = null;
        point = null;
    }
    @Override public void onLocationChanged(Location fix) {
        if (closed || fix == null || (point != null && point.getElapsedRealtimeNanos() >= fix.getElapsedRealtimeNanos())) return;
        long age = SystemClock.elapsedRealtimeNanos() - fix.getElapsedRealtimeNanos();
        if (!LaunchRoadPolicy.fresh(age, fix.getAccuracy())) return;
        if (!LaunchRoadPolicy.near(lat, lng, fix.getLatitude(), fix.getLongitude())) { stop(); return; }
        point = fix;
        postDelayed(() -> { if (point == fix) stop(); }, 5000 - age / 1000000);
        invalidate();
    }
    @Override public void onStatusChanged(String provider, int status, Bundle extras) { }
    @Override public void onProviderEnabled(String provider) { }
    @Override public void onProviderDisabled(String provider) { }
    @Override protected void onDraw(Canvas c) {
        if (closed || image == null || !allowed(host)) return;
        float x = getWidth()/2f, y = getHeight()/2f;
        float d = density;
        float dx = 0, dy = 0;
        if (point != null) {
            dx = (float)((point.getLongitude()-lng)*16777216/360)*d;
            dy = (float)(LaunchRoadPolicy.mercatorY(point.getLatitude())-LaunchRoadPolicy.mercatorY(lat))*d;
        }
        c.drawColor(image.getPixel(0, 0));
        target.set(x-256*d-dx, y-384*d-dy, x+256*d-dx, y+384*d-dy);
        c.drawBitmap(image, null, target, paint);
        if (firstDraw < 0) firstDraw = host.launchElapsedMs();
        if (point != null) {
            if (pointDraw < 0) pointDraw = host.launchElapsedMs();
            paint.setColor(Color.WHITE);
            c.drawCircle(x, y, d*18, paint);
            paint.setColor(Color.rgb(0,129,190));
            c.drawCircle(x, y, d*15, paint);
        }
        String text = point == null ? (korean ? "최근 위치 · 저장 지도" : "Last known area · Saved map")
            : (korean ? "현재 위치 · 저장 지도" : "Current location · Saved map");
        setContentDescription(text);
        label(c, text, x, 42*d, 14*d);
        label(c, "OpenFreeMap · OpenMapTiles · © OpenStreetMap contributors", x, getHeight()-17*d, 10*d);
    }
    private void label(Canvas canvas, String text, float x, float y, float size) {
        paint.setTextAlign(Paint.Align.CENTER);
        paint.setTextSize(size);
        float w = paint.measureText(text);
        if (w > getWidth()*.88f) paint.setTextSize(size*getWidth()*.88f/w);
        float r = paint.measureText(text)/2 + 10*density;
        paint.setColor(0xf5ffffff);
        canvas.drawRoundRect(x-r,y-size*1.36f,x+r,y+size*.66f,size,size,paint);
        paint.setColor(0xff063c43);
        canvas.drawText(text, x, y, paint);
    }
}
