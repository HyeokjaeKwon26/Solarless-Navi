package com.solaris.nav;

import org.junit.Test;
import static org.junit.Assert.*;

public class VerticalImpulseTest {
    private VerticalImpulse steady(){
        VerticalImpulse v=new VerticalImpulse();
        for(long at=1000;at<3000;at+=40)v.observe(at,0,0,9.81);
        return v;
    }

    @Test public void pairReportedOnceAndThenRefractory(){
        VerticalImpulse v=steady();
        v.observe(3000,0,0,12.6);
        v.observe(3080,0,0,8.1);
        assertEquals(3000,v.pendingAt(3150));
        assertEquals(2.79,v.consumePeak(),.02);
        assertEquals(0,v.pendingAt(3200));
        v.observe(3200,0,0,13);
        v.observe(3280,0,0,7);
        assertEquals(0,v.pendingAt(3300));
        for(long at=3320;at<5000;at+=40)v.observe(at,0,0,9.81);
        v.observe(5000,0,0,7.2);
        v.observe(5120,0,0,11.8);
        assertEquals(5000,v.pendingAt(5200));
        assertEquals(0,v.pendingAt(7500));
    }

    @Test public void lateralMotionGapsAndResetDoNotProduceCandidates(){
        VerticalImpulse v=steady();
        v.observe(3000,4,0,9.81);
        v.observe(3080,-4,0,9.81);
        assertEquals(0,v.pendingAt(3200));
        v.observe(3200,0,0,13);
        v.observe(4520,0,0,7);
        assertEquals(0,v.pendingAt(4600));
        v.reset();
        assertEquals(0,v.pendingAt(4600));
    }

    @Test public void mountedInLandscapeWorksWithoutKeepingRawSamples(){
        VerticalImpulse v=new VerticalImpulse();
        for(long at=1000;at<3000;at+=40)v.observe(at,9.81,0,0);
        v.observe(3000,12.5,0,0);
        v.observe(3080,7.8,0,0);
        assertEquals(3000,v.pendingAt(3200));
        v.reset();
        assertEquals(0,v.pendingAt(3200));
    }
}
