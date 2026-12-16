package com.solaris.nav;

import org.json.JSONArray;
import org.json.JSONObject;

// Match the foreground side-street evidence gate. Distances in metres.
final class SideBranch {
    private double x,y,lastOffset,first,moved,bearing,tangent;
    private int count;
    private long start,last;
    void reset(){count=0;last=start=0;moved=0;}
    private static double angle(double a,double b){return Math.abs((a-b+540)%360-180);}
    boolean observe(long at,double lon,double lat,double accuracy,double kmh,double offset,double heading,double road,boolean hold){
        double delta=angle(heading,road);
        if(hold||!(accuracy>0&&accuracy<=10&&kmh>=12&&offset>=Math.max(8,accuracy*1.4)&&offset<=45&&delta>=38&&delta<=135)){
            reset();return false;
        }
        double dt=(at-last)/1000.0,d=NavigationProgress.distance(lon,lat,x,y);
        if(count>0&&dt>=.45&&dt<=2.5&&d>=dt*2&&d<=dt*kmh/2+accuracy&&offset-lastOffset>=dt*2&&
                offset-lastOffset<=d+2&&angle(heading,bearing)<24&&angle(road,tangent)<25){
            count++;moved+=d;
        }else{count=1;start=at;moved=0;first=offset;}
        x=lon;y=lat;last=at;lastOffset=offset;bearing=heading;tangent=road;
        return count>=3&&at-start>=1900&&moved>=10&&offset-first>=9&&offset>=Math.max(24,accuracy*3);
    }
    static boolean pendingTurn(JSONArray turns,double at){
        for(int i=turns.length()-1;i>=0;i--){
            JSONObject t=turns.optJSONObject(i);
            if(t==null||!(t.optDouble("progressMeters")>at))continue;
            String type=t.optString("type");
            if(type.equals("arrive")||type.equals("depart")||type.equals("notification")||type.equals("new name"))continue;
            if(type.equals("continue")&&"straight".equals(t.optString("modifier","straight")))continue;
            return true;
        }
        return false;
    }
}
