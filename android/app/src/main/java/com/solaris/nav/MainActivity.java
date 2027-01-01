package com.solaris.nav;

import android.app.PictureInPictureParams;
import android.content.res.Configuration;
import android.os.Build;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    static volatile boolean foreground;
    private long launchTime;
    LaunchRoadView launchRoads;
    long launchElapsedMs() {
        return Math.max(0,android.os.SystemClock.elapsedRealtime()-launchTime);
    }
    private boolean driving;
    private boolean resumed;

    // Scope the timeout override to the visible driving window. Never wake
    // a locked screen or keep another app awake while navigation is in PiP.
    void setDriving(boolean active) {
        runOnUiThread(() -> {
            driving = active;
            updateScreenTimeout();
        });
    }

    private void updateScreenTimeout() {
        int flag = android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON;
        boolean pip = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && isInPictureInPictureMode();
        if (driving && resumed && !pip) getWindow().addFlags(flag);
        else getWindow().clearFlags(flag);
    }

    @Override public void onResume() {
        super.onResume(); foreground = true;
        resumed = true;
        updateScreenTimeout();
        NativeGuidance.get(this).setBackground(false);
    }
    @Override public void onPause() {
        if (launchRoads != null) launchRoads.stop();
        resumed = false;
        updateScreenTimeout();
        foreground = false; NativeGuidance.get(this).setBackground(true);
        LocationForegroundService.flushLastLocation(this);
        DriveJournal.get(this).flush();
        super.onPause();
    }
    @Override
    public void onCreate(Bundle savedInstanceState) {
        launchTime = android.os.SystemClock.elapsedRealtime();
        registerPlugin(PipPlugin.class);
        registerPlugin(AppUpdatePlugin.class);
        registerPlugin(VoiceInputPlugin.class);
        registerPlugin(FieldValidationPlugin.class);
        super.onCreate(savedInstanceState);
        if (savedInstanceState == null && !LocationForegroundService.isRunning()) {
            launchRoads = new LaunchRoadView(this);
            launchRoads.start();
        }
        // Identify ordinary map-resource requests to public tile providers.
        android.webkit.WebSettings webSettings = getBridge().getWebView().getSettings();
        String agent = webSettings.getUserAgentString();
        if (!agent.contains("SolarLessNavi")) webSettings.setUserAgentString(agent + " SolarLessNavi/Android");
    }

    @Override
    public void onUserLeaveHint() {
        super.onUserLeaveHint();
        PipPlugin.handleUserLeaveHint(this);
    }

    @Override
    public void onPictureInPictureModeChanged(boolean isInPictureInPictureMode, Configuration newConfig) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig);
        }
        updateScreenTimeout();
        PipPlugin.dispatchModeChanged(isInPictureInPictureMode);
    }
}
