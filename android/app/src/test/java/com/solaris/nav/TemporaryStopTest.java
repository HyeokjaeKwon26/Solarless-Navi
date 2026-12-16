package com.solaris.nav;

import org.json.JSONObject;
import org.junit.Test;
import static org.junit.Assert.*;

public class TemporaryStopTest {
    @Test public void separatedDwellAndHandoffNeedNewMovement(){
        for(boolean controlled:new boolean[]{true,false}){
            TemporaryStop stop=new TemporaryStop(false);
            assertFalse(stop.observe(1000,0,0,4,16,0,true,false,false));
            for(int i=2;i<=14;i++)assertEquals(!controlled&&i>=12,
                stop.observe(i*1000,0,.00014,4,1,15,true,controlled,false));
            assertEquals(!controlled,stop.observe(15000,0,.00016,4,10,17,true,false,false));
            assertFalse(stop.observe(16000,0,.0002,4,12,21,false,false,false));
        }
        TemporaryStop inherited=new TemporaryStop(true);
        assertTrue(inherited.observe(1000,0,0,4,0,0,true,false,false));
        assertTrue(inherited.observe(2000,0,.00008,4,15,1,true,false,false));
        assertFalse(inherited.observe(3000,0,.00015,4,20,2,true,false,false));
    }
    @Test public void briefCuesKeepBothDirectionsAndDoNotAlterPreview() throws Exception {
        JSONObject t=new JSONObject().put("text","At the fork, keep right.").put("short","Keep right")
            .put("following",new JSONObject().put("short","Keep left").put("text","At the fork, keep left.").put("distanceAfter",50));
        assertEquals("Keep right, then keep left.",ManeuverVoice.message(t,3,20,14,"imperial","en-US",false));
        assertTrue(ManeuverVoice.message(t,2,60,14,"imperial","en-US",false).contains("feet"));
    }
    @Test public void noRewindAtRestAndNoStaleTurnOnReturn() {
        NavigationProgress p=new NavigationProgress(new double[][]{{0,0},{.01,0}});
        double start=p.match(.0006,0,4,90,0,1000,1000);
        assertEquals(start,p.match(.00055,0,4,90,0,2000,2000),.01);
        assertTrue(Double.isNaN(p.match(.002,0,4,90,10,20000,20000)));
        double rejoined=p.match(.0021,0,4,90,10,21000,21000);
        assertTrue(p.skipTo>rejoined);
    }
}
