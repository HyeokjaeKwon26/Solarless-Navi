package com.solaris.nav;

final class LaunchRoadPolicy {
    static boolean usable(double lat, double lng, long time, long now) {
        return Math.abs(lat) <= 85 && Math.abs(lng) <= 180 && time > 0 && now >= time && now-time <= 43200000L;
    }
    static boolean fresh(long ageNanos, float accuracy) {
        return ageNanos >= 0 && ageNanos <= 2000000000L && accuracy > 0 && accuracy <= 30;
    }
    static boolean near(double lat, double lng, double y, double x) {
        return Math.abs(y-lat) < .002 && Math.abs(x-lng) < .0025 &&
            Math.abs(mercatorY(lat)-mercatorY(y)) < 330;
    }
    static double mercatorY(double lat) {
        return -Math.log(Math.tan(Math.PI/4 + Math.toRadians(lat)/2))*16777216/(2*Math.PI);
    }
}
