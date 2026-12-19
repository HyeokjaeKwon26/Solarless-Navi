package com.solaris.nav;

/** Camera thread only. Retain one set of numeric statistics, never a frame buffer.
 * A capture arriving too late must not erase a good sample from the same GPS aim.
 * Use target identity so even a repeated timestamp cannot cross a reset. */
final class SunSampleBuffer<T> {
    static final int LIMIT_MS = 1200;
    private SunWindow aim;
    private long time, savedAt;
    private T last;

    void clear() {
        aim = null;
        last = null;
    }

    T offer(SunWindow target, long at, boolean projected, T value) {
        if (target == null || target != aim || at < time) clear();
        time = at;
        if (target == null) return null;
        long age = at - target.at;
        if (age >= 0 && age <= LIMIT_MS && projected) {
            aim = target;
            last = value;
            savedAt = at;
        } else if (age > LIMIT_MS && aim == target && at - savedAt <= LIMIT_MS) {
            return last;
        } else {
            clear();
        }
        return null;
    }
}
