package com.solaris.nav;

import org.json.JSONObject;
import org.junit.Test;
import static org.junit.Assert.*;

public class JunctionGuidanceTest {
    @Test public void pairedApproachKeepsBothDirectionsBeforeTheRamp() throws Exception {
        JSONObject second=new JSONObject().put("short","Turn left").put("distanceAfter",14.6);
        JSONObject turn=new JSONObject().put("text","Keep left.").put("short","Keep left").put("following",second);
        assertTrue(ManeuverVoice.message(turn,1,150,7,"metric","en",false).contains("Then immediately turn left"));
        second.put("distanceAfter",90);
        assertFalse(ManeuverVoice.message(turn,1,150,7,"metric","en",false).contains("Then immediately"));
    }
    @Test public void steadyGpsBiasDoesNotCountAsMovementOntoTheRamp() throws Exception {
        for(int side:new int[]{-1,1})for(double bearing:new double[]{0,Double.NaN}){
            JSONObject node=new JSONObject("{\"location\":[0,0],\"incoming\":0,\"out\":0,\"arms\":["+((360+side*12)%360)+"],\"reach\":145}");
            ForkPass pass=new ForkPass();
            assertFalse(pass.observe(node,0,-20./111195,10,10,0,1000,false,bearing));
            for(int i=1;i<=13;i++)
                assertFalse(pass.observe(null,side*16./111195,i*10./111195,10,10,16,3000+i*1000,false,bearing));
        }
    }
    @Test public void outwardRampRequiresConsistentMotionAndAtLeastOneSecond() throws Exception {
        for(int side:new int[]{-1,1})for(int hz:new int[]{1,4}){
            JSONObject node=new JSONObject("{\"location\":[0,0],\"incoming\":0,\"out\":0,\"arms\":["+((360+side*12)%360)+"],\"reach\":145}");
            ForkPass pass=new ForkPass();
            assertFalse(pass.observe(node,0,-20./111195,10,10,0,1000,false,0));
            double x=0,y=0;
            int firstOutside=-1,detected=-1;
            for(int i=1;i<=7*hz;i++){
                double course=side*(12+20*Math.min(1,i/(5.*hz)));
                x+=10.*Math.sin(Math.toRadians(course))/hz;
                y+=10.*Math.cos(Math.toRadians(course))/hz;
                if(Math.abs(x)>13.5&&firstOutside<0)firstOutside=i;
                if(pass.observe(null,x/111195,y/111195,10,10,Math.abs(x),3000+i*1000/hz,false,(course+360)%360)){
                    detected=i;break;
                }
            }
            assertTrue(firstOutside>=0);
            assertTrue(detected>=firstOutside+hz&&detected<=6*hz);
        }
    }
    @Test public void forkRequiresApproachAndTwoReliableDivergingFixes() throws Exception {
        JSONObject node=new JSONObject("{\"location\":[0,0],\"incoming\":0,\"out\":0,\"arms\":[45],\"reach\":145}");
        ForkPass pass=new ForkPass();
        assertFalse(pass.observe(node,0,-.00027,10,10,0,1000,false));
        assertFalse(pass.observe(null,.00014,.00014,10,10,15.6,3000,false));
        assertTrue(pass.observe(null,.00021,.00021,10,10,23.4,4000,false));
        assertFalse(pass.observe(null,.00028,.00028,30,10,31.2,5000,false));
        assertFalse(pass.observe(null,.00035,.00035,10,10,39,6000,false));
        assertFalse(pass.observe(node,0,-.00027,10,10,0,10000,false));
        assertFalse(pass.observe(null,.00014,.00014,10,10,15.6,11000,true));
        assertFalse(pass.observe(null,.00021,.00021,10,10,23.4,12000,false));
    }
    @Test public void nativeVoiceDistinguishesDecimalAndWholeAndRestrictsOrdinalToApproach() throws Exception {
        JSONObject turn=new JSONObject().put("text","Turn right onto Lee Street.").put("prepare","Keep right.")
            .put("pass","Pass the first right, then turn right onto Lee Street.").put("passGap",35);
        assertTrue(ManeuverVoice.message(turn,1,965.6064,10,"imperial","en-US",false).startsWith("In zero point six miles, "));
        assertTrue(ManeuverVoice.message(turn,1,9656.064,10,"imperial","en-US",false).startsWith("In six miles, "));
        assertTrue(ManeuverVoice.message(turn,1,965.6064,10,"imperial","ko-KR",false).startsWith("영 점 육 마일"));
        assertTrue(ManeuverVoice.passWindow(turn,55,true));
        assertFalse(ManeuverVoice.passWindow(turn,35,true));
        assertFalse(ManeuverVoice.passWindow(turn,55,false));
        assertEquals(turn.getString("pass"),ManeuverVoice.message(turn,2,55,10,"imperial","en-US",true));
        turn.put("following",new JSONObject().put("text","Turn left.").put("distanceAfter",25));
        assertTrue(ManeuverVoice.message(turn,3,8,10,"imperial","en-US",false).contains("Then immediately turn left."));
    }
}
