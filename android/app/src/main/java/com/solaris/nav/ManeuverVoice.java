package com.solaris.nav;

import org.json.JSONObject;
import java.util.Locale;

final class ManeuverVoice {
    static boolean passWindow(JSONObject turn,double distance,boolean reliable){
        double gap=turn.optDouble("passGap");
        return reliable&&turn.has("pass")&&distance>gap+6&&distance<gap+45;
    }
    private static String lower(String text){return text.isEmpty()?text:text.substring(0,1).toLowerCase(Locale.US)+text.substring(1);}
    private static double seconds(String s,double rate){
        int ko=0,words=0;boolean word=false;
        for(int i=0;i<s.length();i++){
            char c=s.charAt(i);
            if(c>='가'&&c<='힣')ko++;
            boolean token=c>='a'&&c<='z'||c>='A'&&c<='Z'||c>='0'&&c<='9';
            if(token&&!word)words++;
            word=token;
        }
        return .35+(ko/4.6+words/2.55+(ko>0&&words>0?.25:0))/Math.max(.5,Math.min(1.5,rate));
    }
    static String timed(JSONObject turn,int phase,double distance,double speed,String units,String lang,boolean pass,double rate){
        String text=message(turn,phase,distance,speed,units,lang,pass);
        JSONObject next=turn.optJSONObject("following");
        if(next==null||!turn.has("short")||turn.isNull("short")||phase<2||speed*3.6<8||phase==2&&(pass||distance>70&&turn.has("lane")))return text;
        double gap=next.optDouble("distanceAfter"),window=Math.max(2,distance/speed-.45);
        if(!(gap>0&&gap<=180)||seconds(text,rate)<=window)return text;
        String brief=turn.optString("short","");
        if(!brief.isEmpty()&&next.has("short")&&!next.isNull("short")&&gap<=speed*8){
            String after=next.optString("short");
            String pair=lang.startsWith("ko")?brief+". 이어서 "+after+".":brief+", then "+lower(after)+".";
            if(seconds(pair,rate)<=window+gap*.5/speed)return pair;
        }
        String basic=turn.optString("text");
        String first=phase==3?basic:turn.optString("prepare",basic);
        return phase==3&&!brief.isEmpty()&&seconds(first,rate)>window?brief+".":first;
    }
    static String message(JSONObject turn,int phase,double distance,double speed,String units,String lang,boolean pass){
        boolean ko=lang.startsWith("ko");
        String basic=turn.optString("text");
        JSONObject legacy=turn.optJSONObject("execute");
        String sentence=phase==3&&legacy!=null?legacy.optString("text",basic):phase==3?basic:turn.optString("prepare",basic);
        if(pass&&phase<3)return turn.optString("pass");
        if(phase==1){
            String d=GuidanceUnits.spokenDistance(distance,units,lang);
            String preview=ko?d+" 앞에서 "+sentence:"In "+d+", "+lower(sentence);
            JSONObject following=turn.optJSONObject("following");
            if(following!=null&&!turn.optString("short","").isEmpty()&&!following.optString("short","").isEmpty()
                    &&following.optDouble("distanceAfter")>=8&&following.optDouble("distanceAfter")<=25){
                String action=following.optString("short");
                preview+=ko?" 이어서 바로 "+action+".":" Then immediately "+lower(action)+".";
            }
            return preview;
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
