package com.solaris.nav;

import org.junit.Test;
import static org.junit.Assert.*;

public class SunSampleBufferTest {
    private final SunWindow a = new SunWindow(10000, 2, 15, 0, 9.81, 0);
    private final SunSampleBuffer<String> q = new SunSampleBuffer<>();

    @Test public void laterStaleCaptureDoesNotDisplaceFreshMeasurement() {
        assertNull(q.offer(a, 10100, true, "first"));
        assertNull(q.offer(a, 10696, true, "second"));
        assertEquals("second", q.offer(a, 11215, false, "late"));
        assertEquals("second", q.offer(a, 11215, false, "late metadata"));
        assertNull(q.offer(a, 11900, false, "expired"));
    }

    @Test public void noReuseAfterLossOfAimOrAChangeOfTarget() {
        q.offer(a, 10800, true, "ok");
        assertNull(q.offer(null, 11000, false, "lost"));
        assertNull(q.offer(a, 11300, false, "late"));
        q.offer(a, 10800, true, "ok");
        SunWindow next = new SunWindow(10000, 2, 15, 0, 9.81, 0);
        assertNull(q.offer(next, 11300, false, "different GPS fix"));
        q.offer(a, 10800, true, "ok");
        assertNull(q.offer(a, 11100, false, "outside"));
        assertNull(q.offer(a, 11300, false, "late"));
    }

    @Test public void noFutureOrOutOfOrderProjection() {
        assertNull(q.offer(a, 9999, true, "early"));
        assertNull(q.offer(a, 11201, true, "invalid"));
        assertNull(q.offer(a, 11200, true, "boundary"));
        assertEquals("boundary", q.offer(a, 11201, false, "late"));
        q.clear();
        assertNull(q.offer(a, 11202, false, "closed"));
    }
}
