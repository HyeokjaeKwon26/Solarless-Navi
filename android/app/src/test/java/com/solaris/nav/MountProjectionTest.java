package com.solaris.nav;

import java.nio.ByteBuffer;
import org.junit.Test;
import static org.junit.Assert.*;

public class MountProjectionTest {
    @Test public void tappedPointRecoversLensDirectionAcrossPitchAndRoll(){
        for(int angle:new int[]{0,90,180,270})for(double[] g:new double[][]{
                {0,9.8,0},{9.8,0,0},{-9.8,0,0},{1,9.5,2},{-1,9.5,-2}}){
            for(int yaw:new int[]{-12,0,12}){
                double[] uv=new SunWindow(1,-yaw,.01,g[0],g[1],g[2]).project(angle,5,4,3,320,240);
                assertNotNull(uv);
                assertEquals(yaw,MountProjection.yaw(320*(uv[0]-.5),240*(uv[1]-.5),angle,192,g[0],g[1],g[2]),.001);
            }
        }
        assertTrue(MountProjection.yaw(-50,0,0,200,0,9.8,0)>0);
        assertTrue(Double.isNaN(MountProjection.yaw(0,0,90,300,0,0,9.8)));
        assertTrue(Double.isNaN(MountProjection.yaw(0,0,90,0,0,9.8,0)));
    }
    @Test public void rotatesTheRearFeedWithoutMirroring(){
        assertEquals(90,MountProjection.rotation(90,0));
        assertEquals(0,MountProjection.rotation(90,1));
        assertEquals(180,MountProjection.rotation(90,3));
        assertEquals(270,MountProjection.rotation(0,1));
        assertEquals(-1,MountProjection.rotation(-1,0));
    }
    @Test public void onlyLuminanceIsCopiedWithPadding(){
        ByteBuffer y=ByteBuffer.wrap(new byte[]{11,0,111,64,1,0,2,127,0,-1});
        y.position(1);
        int[] out=new int[4];
        assertTrue(MountProjection.fill(out,y,2,2,6,2));
        assertArrayEquals(new int[]{0xff000000,0xff404040,0xff7f7f7f,0xffffffff},out);
        y.limit(9);
        assertFalse(MountProjection.fill(out,y,2,2,6,2));
    }
}
