package com.solaris.nav;

import org.junit.Test;
import static org.junit.Assert.*;

public class NavigationLocationPolicyTest {
    @Test public void preciseGpsWinsUntilStale() {
        NavigationLocationPolicy f = new NavigationLocationPolicy();
        assertTrue(f.accept(true, 5000, 4, 20));
        assertFalse(f.accept(false, 8900, 56, 0));
        assertFalse(f.accept(true, 4600, 3, 7));
        assertTrue(f.accept(false, 9000, 23, 0));
        assertTrue(f.accept(true, 9000, 5, 10));
        assertEquals(250, f.intervalMs());
    }
    @Test public void relaxOnlyAfterConfirmedStillness() {
        NavigationLocationPolicy f = new NavigationLocationPolicy();
        for(int t=0;t<=12000;t+=250)assertTrue(f.accept(true,t,5,0.1f));
        assertEquals(1000, f.intervalMs());
        assertTrue(f.accept(true,13000,4,1));
        assertEquals(250, f.intervalMs());
        for(int t=13250;t<=30000;t+=250)assertTrue(f.accept(true,t,5,-1));
        assertEquals(250, f.intervalMs());
    }
}
