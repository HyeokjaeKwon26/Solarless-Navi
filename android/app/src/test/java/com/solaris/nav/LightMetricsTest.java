package com.solaris.nav;

import org.junit.Test;
import java.nio.ByteBuffer;
import static org.junit.Assert.*;

public class LightMetricsTest {
    @Test public void solarTargetHonorsDeviceRotationAndExcludesBacklight() {
        SunWindow aim=new SunWindow(1,10,5,0,9.81,0);
        double[] p=aim.project(0,5,4,3,320,240),r=aim.project(90,5,4,3,320,240);
        assertTrue(p[0]>.5&&p[1]<.5&&r[0]<.5&&r[1]<.5);
        assertNull(new SunWindow(1,150,5,0,9.8,0).project(90,5,4,3,320,240));
        assertNull(aim.project(0,0,4,3,320,240));
        assertNull(new SunWindow(1,0,5,0,0,9.8).project(0,5,4,3,320,240));
    }
    @Test public void localizedSaturationDiffersFromBroadBrightSky() {
        ByteBuffer y=ByteBuffer.allocate(160*128);
        double[] p={.5,.5};
        for(int i=0;i<128;i++)for(int j=0;j<128;j++)
            y.put(i*160+j,(byte)(Math.hypot(i-64,j-64)<=8?245:70));
        double[] v=SunWindow.sample(y,128,128,160,1,p);
        assertEquals(1,v[2],0);assertEquals(175,v[3],0);assertEquals(0,v[4],0);
        assertNull(SunWindow.sample(y,128,128,160,2,p));
        assertNull(SunWindow.sample(y,128,128,160,1,null));
    }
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
