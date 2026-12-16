package com.solaris.nav;

/** Background fallback uses route separation and dwell, never polls for places. */
final class TemporaryStop {
    private boolean held, anchored, leaving;
    private long last, approach=-1, dwell=-1, release=-1, leavingSince;
    private double startLon,startLat,lon,lat,leaveLon,leaveLat;
    TemporaryStop(boolean initial){ held=initial; }
    boolean observe(long at,double x,double y,double accuracy,double speed,double offset,
                    boolean matched,boolean controlled,boolean nearEnd){
        if(at<=last||!(accuracy>0&&accuracy<=25)||!NavigationProgress.finite(speed))return held;
        if(at-last>5000){approach=dwell=-1;leaving=false;}
        last=at;
        if(held){
            if(!anchored){lon=x;lat=y;anchored=true;}
            boolean back=matched&&offset<7&&speed>=5;
            boolean far=NavigationProgress.distance(x,y,lon,lat)>85;
            if(speed<8&&!back&&!far){leaving=false;return true;}
            if(!leaving){leaving=true;leavingSince=at;leaveLon=x;leaveLat=y;return true;}
            if(at-leavingSince<750||accuracy>20||(!far&&NavigationProgress.distance(x,y,leaveLon,leaveLat)<1.2&&!(back&&speed>=8)))return true;
            release=at;held=leaving=false;approach=dwell=-1;
            return false;
        }
        if(matched&&offset<=6&&speed>=8&&accuracy<=12){approach=at;startLon=x;startLat=y;release=-1;}
        if(speed>4.5||accuracy>10||!(offset>=Math.max(9,accuracy*1.65)&&offset<75)||
            nearEnd||controlled||(release>=0&&at-release<25000)){dwell=-1;return false;}
        if(dwell<0||NavigationProgress.distance(x,y,lon,lat)>15){dwell=at;lon=x;lat=y;}
        if(approach>=0&&at-approach<=45000&&offset>=12&&at-dwell>=10000&&
            NavigationProgress.distance(x,y,startLon,startLat)>=10){
            held=anchored=true;lon=x;lat=y;
        }
        return held;
    }
}
