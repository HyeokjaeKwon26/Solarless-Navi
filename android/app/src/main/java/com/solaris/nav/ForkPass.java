package com.solaris.nav;

import org.json.JSONArray;
import org.json.JSONObject;

/** A legal fork must first be approached on the selected route. Uses existing fixes only. */
final class ForkPass {
    private JSONObject node;
    private long last, armed, since;
    private double lastArm, range, fromRange, fromOffset, alignedArm;
    private int count;
    void reset(){node=null;count=0;}
    boolean active(){return node!=null;}
    private static double delta(double a,double b){return (a-b+900)%360-180;}
    private double[] relative(JSONObject n,double x,double y){
        JSONArray p=n.optJSONArray("location");
        if(p==null)return new double[]{Double.NaN,Double.NaN};
        double dx=(x-p.optDouble(0))*111195*Math.cos(Math.toRadians(y)),dy=(y-p.optDouble(1))*111195;
        return new double[]{Math.hypot(dx,dy),Math.toDegrees(Math.atan2(dx,dy))};
    }
    boolean observe(JSONObject next,double lon,double lat,double accuracy,double speed,double offset,long at,boolean ambiguous){
        return observe(next,lon,lat,accuracy,speed,offset,at,ambiguous,Double.NaN);
    }
    boolean observe(JSONObject next,double lon,double lat,double accuracy,double speed,double offset,long at,boolean ambiguous,double bearing){
        return observe(next,lon,lat,accuracy,speed,offset,at,ambiguous,bearing,false);
    }
    boolean observe(JSONObject next,double lon,double lat,double accuracy,double speed,double offset,long at,boolean ambiguous,double bearing,boolean followsRouteCourse){
        if(ambiguous||!NavigationProgress.finite(accuracy)||accuracy<=0||accuracy>18||!NavigationProgress.finite(speed)||speed*3.6<8||!NavigationProgress.finite(offset)){reset();return false;}
        if(node!=null&&(at<=last||at-last>3500||at-armed>25000))reset();
        if(next!=null&&next.optDouble("reach")>=25){
            double[] p=relative(next,lon,lat);
            if(p[0]>=8&&p[0]<=60&&Math.abs(delta(p[1],next.optDouble("incoming")+180))<=23){
                node=next;armed=last=at;count=0;alignedArm=Double.NaN;return false;
            }
        }
        if(node==null)return false;
        double[] p=relative(node,lon,lat);
        if(p[0]>node.optDouble("reach")){reset();return false;}
        JSONArray arms=node.optJSONArray("arms");
        if(arms==null||arms.length()==0){reset();return false;}
        double arm=arms.optDouble(0);
        for(int i=1;i<arms.length();i++)if(Math.abs(delta(p[1],arms.optDouble(i)))<Math.abs(delta(p[1],arm)))arm=arms.optDouble(i);
        // Keep the motion test in sync with RouteState.observeFork in the WebView.
        double error=delta(p[1],arm),separation=delta(arm,node.optDouble("out"));
        double side=Math.signum(separation),course=delta(bearing,arm);
        boolean hasCourse=bearing>=0&&bearing<360;
        boolean straight=Math.abs(error)<=Math.min(18,Math.abs(separation)*.38)
            &&p[0]*Math.abs(Math.sin(Math.toRadians(error)))<=Math.max(5,accuracy);
        boolean nearExit=hasCourse&&p[0]<=25&&side*error>=0&&side*error<=10&&side*course>=side*error-2&&side*course<=20;
        boolean aligned=alignedArm==arm||(p[0]>=5&&p[0]<=50&&(straight||nearExit));
        alignedArm=aligned?arm:Double.NaN;
        boolean bending=aligned&&hasCourse&&Math.abs(separation)<=70&&side*error>=0&&side*error<=30
            &&side*course>=side*error-4&&side*course<=45;
        boolean diverging=!hasCourse||(!followsRouteCourse&&Math.abs(course)<=45
            &&side*delta(bearing,node.optDouble("out"))>=Math.min(25,Math.abs(separation)*.55));
        boolean outside=offset>Math.max(9,accuracy*1.35)&&p[0]>=14&&diverging&&(straight||bending);
        boolean continuous=outside&&count>0&&arm==lastArm&&p[0]>range+.3;
        if(!continuous){since=at;fromRange=p[0];fromOffset=offset;}
        double travel=p[0]-fromRange;
        double growth=travel*Math.sin(Math.toRadians(Math.min(90,Math.abs(separation))))*.28;
        count=outside?(continuous?count+1:1):0;
        last=at;range=p[0];lastArm=arm;
        return continuous&&at-since>=1000&&travel>=2&&offset-fromOffset>=Math.max(.55,Math.min(4,growth));
    }
}
