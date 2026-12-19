package com.solaris.nav;

import java.nio.ByteBuffer;

/** Forward-facing mount. The gravity vector supplies pitch/roll, the driver supplies yaw.
 * Work only in the frame callback; no images, crops or grids survive it. */
final class SunWindow {
    final long at;
    final double x,y,altitude,azimuth,gx,gy,gz;
    SunWindow(long at, double sunYaw, double altitude, double gx, double gy, double gz) {
        this.at=at;
        this.gx=gx; this.gy=gy; this.gz=gz;
        this.altitude=altitude; this.azimuth=sunYaw;
        x=Math.sin(Math.toRadians(sunYaw))*Math.cos(Math.toRadians(altitude));
        y=Math.sin(Math.toRadians(altitude));
    }

    double[] project(int rotation, double sensorW, double sensorH, double focal, int width, int height) {
        double flat=Math.hypot(gx,gy), g=Math.hypot(flat,gz);
        if (!(flat>4 && g>8 && g<12 && altitude>0 && altitude<90 && Math.abs(azimuth)<90 &&
              sensorW>0 && sensorH>0 && focal>0 && width>0 && height>0) ||
              rotation<0 || rotation>=360 || rotation%90!=0) return null;
        double f=Math.cos(Math.toRadians(azimuth))*Math.cos(Math.toRadians(altitude));
        double z=(flat*f-gz*y)/g, v=(flat*y+gz*f)/g;
        if (!(z>.1)) return null;
        double right=(x*gy+v*gx)/flat, down=(x*gx-v*gy)/flat;
        for(int i=0;i<rotation/90;i++){
            double old=right; right=down; down=-old;
        }
        double scale=Math.max(width/sensorW,height/sensorH)*focal/z;
        double u=.5+scale*right/width, w=.5+scale*down/height;
        return u>=.08&&u<=.92&&w>=.08&&w<=.92 ? new double[]{u,w}:null;
    }

    static double[] sample(ByteBuffer data,int width,int height,int stride,int step,double[] pos){
        if(pos==null||width<16||height<16||stride<=0||step<=0||
            (long)(height-1)*stride+(long)(width-1)*step>=data.remaining())return null;
        int r=Math.max(2,Math.min(width,height)/16), cx=(int)(width*pos[0]), cy=(int)(height*pos[1]);
        int n=0,b=0,ring=0,clipped=0,hot=0,outer=0;
        for(int y=Math.max(0,cy-2*r);y<Math.min(height,cy+2*r);y+=Math.max(1,r/12)){
            for(int x=Math.max(0,cx-2*r);x<Math.min(width,cx+2*r);x+=Math.max(1,r/12)){
                int d=(x-cx)*(x-cx)+(y-cy)*(y-cy);
                if(d>4*r*r)continue;
                int value=data.get(data.position()+y*stride+x*step)&255;
                if(d<=r*r){n++;b+=value;if(value>=235)clipped++;}
                else {ring++;outer+=value;if(value>=235)hot++;}
            }
        }
        if(n==0||ring==0)return null;
        return new double[]{pos[0],pos[1],(double)clipped/n,(double)b/n-(double)outer/ring,(double)hot/ring};
    }
}
