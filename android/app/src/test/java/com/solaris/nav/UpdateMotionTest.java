package com.solaris.nav;

import org.junit.Test;
import static org.junit.Assert.*;

public class UpdateMotionTest {
    @Test public void motionStaleFixAndStopAreDistinctFromRunningService() {
        UpdateMotion m = new UpdateMotion();
        assertFalse(m.blocked(0, false));
        m.observe(1000, 12);
        assertTrue(m.blocked(25000, true));
        m.observe(26000, 0);
        m.observe(27000, 0.5f);
        assertTrue(m.blocked(35999, true));
        assertFalse(m.blocked(36000, true));
        m.observe(37000, 0.6f);
        m.observe(35000, 0);
        assertTrue(m.blocked(47000, false));
        assertFalse(m.blocked(53000, false));
        assertTrue(m.blocked(53000, true));
    }

    @Test public void gapsDoNotCountAsTimeStopped() {
        UpdateMotion m = new UpdateMotion();
        m.observe(100, 0);
        m.observe(20000, 0);
        assertTrue(m.blocked(21000, true));
        assertFalse(m.blocked(30000, true));
    }
}
