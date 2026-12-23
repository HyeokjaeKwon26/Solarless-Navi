package com.solaris.nav;

/** Provider arbitration runs before native guidance, the journal and the WebView. */
final class NavigationLocationPolicy {
    private long last = -1, lastGps = -1, preciseGps = -1, stillSince = -1;
    private boolean slow;
    boolean accept(boolean gps, long atMs, float accuracy, float speed) {
        if (atMs < 0 || atMs < last || (gps && atMs == lastGps)) return false;
        if (gps) lastGps = atMs;
        if (!gps && preciseGps >= 0 && atMs - preciseGps < 4000) return false;
        boolean reliable = gps && accuracy > 0 && accuracy <= 15;
        if (reliable) preciseGps = atMs;
        if (!reliable || !(speed >= 0 && speed <= 0.7f) || atMs - last > 4500) {
            stillSince = -1;
            slow = false;
        } else {
            if (stillSince < 0) stillSince = atMs;
            slow = atMs - stillSince >= 12000;
        }
        last = atMs;
        return true;
    }
    long intervalMs() { return slow ? 1000L : 250L; }
}
