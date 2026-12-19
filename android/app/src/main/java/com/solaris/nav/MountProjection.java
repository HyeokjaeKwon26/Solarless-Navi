package com.solaris.nav;

import java.nio.ByteBuffer;

/** Pixel coordinates in the unmirrored rear-camera buffer. Same lens model as SunWindow. */
final class MountProjection {
    private MountProjection() {}

    static int rotation(int sensor, int display) {
        if(sensor<0 || sensor>=360 || sensor%90!=0 || display<0 || display>3)return -1;
        return (sensor+360-display*90)%360;
    }

    // Invert the sensor rotation, roll and pitch. A point left of the lens axis
    // on a level phone means the camera faces to the RIGHT of the car.
    static double yaw(double u,double v,int rotation,double focalPx,double gx,double gy,double gz) {
        double flat=Math.hypot(gx,gy),g=Math.hypot(flat,gz);
        if (!(flat>4 && g>8 && g<12 && focalPx>0) ||
                rotation<0 || rotation>=360 || rotation%90!=0)return Double.NaN;
        double right=u/focalPx,down=v/focalPx;
        for(int i=0;i<rotation/90;i++){
            double old=right;right=-down;down=old;
        }
        double x=(right*gy+down*gx)/flat;
        double vertical=(right*gx-down*gy)/flat;
        double forward=(flat+gz*vertical)/g;
        return forward>0?-Math.toDegrees(Math.atan2(x,forward)):Double.NaN;
    }

    // A temporary monochrome view, read directly from the same Y plane as validation.
    static boolean fill(int[] pixels, ByteBuffer data,int w,int h,int stride,int step) {
        if(w<1||h<1||stride<1||step<1||(long)w*h!=pixels.length||
                (long)(h-1)*stride+(long)(w-1)*step>=data.remaining())return false;
        for(int y=0,k=0;y<h;y++){
            int start=data.position()+y*stride;
            for(int x=0;x<w;x++)pixels[k++]=0xff000000|(data.get(start+x*step)&255)*0x010101;
        }
        return true;
    }
}
