package com.solaris.nav;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import static org.junit.Assert.*;

public class CongestionGuidanceTest {
    @Test public void closingDistanceIsInsufficientBeforeTurn() throws Exception {
        JSONArray t=new JSONArray("[{\"progressMeters\":120,\"type\":\"turn\"},{\"progressMeters\":136,\"type\":\"arrive\"}]");
        assertTrue(SideBranch.pendingTurn(t,106));
        assertFalse(SideBranch.pendingTurn(t,121));
    }
    @Test public void branchNeedsPersistentCourseAndMovement(){
        SideBranch b=new SideBranch();
        for(int i=0;i<4;i++)
            assertEquals(i>=2,b.observe(20000+i*1000,0,i*.000056,4,22,13+6*i,10,75,false));
        assertFalse(b.observe(24000,0,.00023,4,22,36,10,75,true));
        assertFalse(b.observe(25000,0,.00029,4,22,42,10,75,false));
        for(int i=0;i<4;i++)assertFalse(b.observe(30000+i*1000,0,i*.00006,4,22,13+6*i,74,75,false));
    }
    @Test public void voiceRateChangesTheAvailableSecondCue() throws Exception {
        JSONObject n=new JSONObject().put("text","Turn left onto the next road.").put("short","Turn left").put("distanceAfter",60);
        JSONObject t=new JSONObject().put("text","Turn right onto the long avenue.").put("short","Turn right").put("following",n);
        assertEquals("Turn right, then turn left.",ManeuverVoice.timed(t,3,18,10,"metric","en-US",false,1));
        assertTrue(ManeuverVoice.timed(t,2,65,10,"metric","en-US",false,1.5).contains("avenue"));
        assertTrue(ManeuverVoice.timed(t,2,65,10,"metric","en-US",false,.5).length()<
            ManeuverVoice.timed(t,2,65,10,"metric","en-US",false,1.5).length());
    }
}
