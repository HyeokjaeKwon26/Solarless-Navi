package com.solaris.nav;

import org.junit.Test;
import java.nio.ByteBuffer;
import static org.junit.Assert.*;

public class LightMetricsTest {
    @Test public void yPlaneRespectsBufferOffsetAndPaddedStrides() {
        ByteBuffer y=ByteBuffer.allocate(64);
        y.position(2);
        for(int row=0;row<4;row++) for(int col=0;col<4;col++)
            y.put(2+row*12+2*col,(byte)(row==1 && col==1 ? 240:16));
        double[] result=LightMetrics.measure(y,4,4,12,2);
        assertNotNull(result);
        assertEquals(30,result[0],.00001);
        assertEquals(1.0/16,result[2],.00001);
        assertEquals(.25,result[3],.00001);
        assertEquals(.25,result[4],.00001);
        assertEquals(.25,result[5],.00001);
        assertEquals(2,y.position());
    }
    @Test public void flatAndTruncatedFramesDoNotInventHighlights(){
        assertNull(LightMetrics.measure(ByteBuffer.allocate(5),4,3,4,1));
        assertArrayEquals(new double[]{0,0,0,0,-1,-1},
            LightMetrics.measure(ByteBuffer.allocate(16),4,4,4,1),.00001);
    }
    @Test public void chargingDoesNotOverrideHeatOrPowerSaver(){
        assertFalse(LightMetrics.allowCamera(15,false,false,0));
        assertTrue(LightMetrics.allowCamera(15,true,false,0));
        assertFalse(LightMetrics.allowCamera(70,true,true,0));
        assertFalse(LightMetrics.allowCamera(70,true,false,3));
        assertFalse(LightMetrics.allowCamera(82,true,false,2));
        assertTrue(LightMetrics.allowCamera(82,true,false,1));
        assertTrue(LightMetrics.allowCamera(70,false,false,0));
    }
}
