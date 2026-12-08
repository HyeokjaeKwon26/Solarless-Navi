package com.solaris.nav;

// Use elapsed time so a wall-clock change cannot shorten the stop interval.
final class UpdateMotion {
    private long stoppedSince = -1;
    private long lastFix = -1;

    synchronized void observe(long elapsedMs, float speedMps) {
        if (elapsedMs < 0 || elapsedMs <= lastFix || !(speedMps >= 0)) return;
        if (speedMps > 0.5f) stoppedSince = -1;
        else if (stoppedSince < 0 || elapsedMs - lastFix > 15000) stoppedSince = elapsedMs;
        lastFix = elapsedMs;
    }

    synchronized boolean blocked(long now, boolean active) {
        if (lastFix < 0) return false; // Web GPS may be the only source.
        if (now - lastFix > 15000) return active;
        return stoppedSince < 0 || now - stoppedSince < 10000;
    }
}
