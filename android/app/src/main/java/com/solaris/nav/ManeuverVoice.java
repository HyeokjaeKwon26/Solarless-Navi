package com.solaris.nav;

import org.json.JSONObject;
import java.util.Locale;

final class ManeuverVoice {
    static boolean passWindow(JSONObject turn,double distance,boolean reliable){
        double gap=turn.optDouble("passGap");
        return reliable&&turn.has("pass")&&distance>gap+6&&distance<gap+45;
    }
    private static String lower(String text){return text.isEmpty()?text:text.substring(0,1).toLowerCase(Locale.US)+text.substring(1);}
    static String message(JSONObject turn,int phase,double distance,double speed,String units,String lang,boolean pass){
        boolean ko=lang.startsWith("ko");
        String basic=turn.optString("text");
        JSONObject legacy=turn.optJSONObject("execute");
        String sentence=phase==3&&legacy!=null?legacy.optString("text",basic):phase==3?basic:turn.optString("prepare",basic);
        if(pass&&phase<3)return turn.optString("pass");
        if(phase==1){
            String d=GuidanceUnits.spokenDistance(distance,units,lang);
            return ko?d+" 앞에서 "+sentence:"In "+d+", "+lower(sentence);
        }
        if(phase==2&&distance>70&&turn.has("lane"))return sentence+" "+turn.optString("lane");
        JSONObject next=turn.optJSONObject("following");
        if(phase==3&&turn.has("short")){
            double threshold=Math.min(90,speed*5);
            String brief=turn.optString("short");
            if(next!=null&&next.has("short")&&next.optDouble("distanceAfter")>0&&next.optDouble("distanceAfter")<=threshold){
                String after=next.optString("short");
                return ko?brief+". 이어서 "+after+".":brief+", then "+lower(after)+".";
            }
            if((next==null||next.optDouble("distanceAfter")>180)&&turn.optDouble("priorGap")>0&&turn.optDouble("priorGap")<=threshold)
                return brief+".";
        }
        if(next==null)return sentence;
        double gap=next.optDouble("distanceAfter");
        if(!(gap>0&&gap<=180))return sentence;
        boolean soon=gap<=Math.max(16,Math.min(55,speed*3));
        String d=GuidanceUnits.spokenDistance(gap,units,lang),action=next.optString("text");
        return ko?sentence+" 이어서 "+(soon?"바로 ":d+" 더 가서 ")+action:
            sentence+" Then "+(soon?"immediately ":"in "+d+", ")+lower(action);
    }
}
