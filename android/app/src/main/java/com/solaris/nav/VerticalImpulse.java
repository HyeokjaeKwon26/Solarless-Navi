package com.solaris.nav;

/** Foreground validation only. A paired impulse can also be a pothole or phone movement. */
final class VerticalImpulse {
    private long last, started, firstAt, peakAt, quietUntil;
    private double gx,gy,gz,first;
    private long readyAt;
    private double readyPeak;

    void reset() {
        last=started=firstAt=peakAt=quietUntil=readyAt=0;
        first=readyPeak=0;
    }

    void observe(long at,double x,double y,double z) {
        if (last==0 || at-last>200 || at<=last) {
            reset();
            gx=x;gy=y;gz=z;last=started=at;
            return;
        }
        double norm=Math.sqrt(gx*gx+gy*gy+gz*gz);
        double dt=at-last;
        last=at;
        double vertical=(x*gx+y*gy+z*gz)/Math.max(1,norm)-norm;
        double a=dt/(850+dt);
        gx+=a*(x-gx);gy+=a*(y-gy);gz+=a*(z-gz);
        if (at-started<1000 || at<quietUntil || norm<8 || norm>11.6 || Math.abs(vertical)>12) {
            firstAt=0;
            return;
        }
        if (at-firstAt>620) firstAt=0;
        if (firstAt!=0 && at-firstAt>=40 && vertical*first<0 && Math.abs(vertical)>=1.25) {
            readyAt=Math.abs(vertical)>Math.abs(first)?at:peakAt;
            readyPeak=Math.max(Math.abs(vertical),Math.abs(first));
            quietUntil=at+1250;
            firstAt=0;
        } else if (Math.abs(vertical)>=1.85 && (firstAt==0 || Math.abs(vertical)>Math.abs(first))) {
            if (firstAt==0) firstAt=at;
            first=vertical;peakAt=at;
        }
    }

    long pendingAt(long now) {
        return readyAt>0 && now>=readyAt && now-readyAt<=2000 ? readyAt : 0;
    }

    double consumePeak() {
        readyAt=0;
        return Math.round(readyPeak*100)/100.0;
    }
}
