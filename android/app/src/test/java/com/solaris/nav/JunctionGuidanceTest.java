package com.solaris.nav;

import org.json.JSONObject;
import org.junit.Test;
import static org.junit.Assert.*;

public class JunctionGuidanceTest {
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
