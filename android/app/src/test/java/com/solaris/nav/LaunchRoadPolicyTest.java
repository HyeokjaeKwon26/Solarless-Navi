package com.solaris.nav;
import org.junit.Test;
import static org.junit.Assert.*;

public class LaunchRoadPolicyTest {
    @Test public void expiredFutureAndFarNeverQualify(){
        long now=50000000L;
        assertTrue(LaunchRoadPolicy.usable(42,-71,now-43200000L,now));
        assertFalse(LaunchRoadPolicy.usable(42,-71,now-43200001L,now));
        assertFalse(LaunchRoadPolicy.usable(42,-71,now+1,now));
        assertFalse(LaunchRoadPolicy.usable(Double.NaN,-71,now,now));
        assertTrue(LaunchRoadPolicy.near(42,-71,42.001,-71.001));
        assertFalse(LaunchRoadPolicy.near(42,-71,42.01,-71));
        assertFalse(LaunchRoadPolicy.near(84,-71,84.0019,-71));
        assertTrue(LaunchRoadPolicy.mercatorY(42)<LaunchRoadPolicy.mercatorY(41));
    }
    @Test public void enforceLiveFixBudget(){
        assertTrue(LaunchRoadPolicy.fresh(2000000000L,30));
        assertFalse(LaunchRoadPolicy.fresh(2000000001L,5));
        assertFalse(LaunchRoadPolicy.fresh(-1,5));
        assertFalse(LaunchRoadPolicy.fresh(0,31));
        assertFalse(LaunchRoadPolicy.fresh(0,Float.NaN));
    }
}
