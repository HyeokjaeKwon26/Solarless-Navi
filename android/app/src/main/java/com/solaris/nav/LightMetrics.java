package com.solaris.nav;

import java.nio.ByteBuffer;

/** Frame-local Y plane statistics. Never retain pixels or Android image objects. */
final class LightMetrics {
    private LightMetrics() {}

    static double[] measure(ByteBuffer plane, int width, int height, int stride, int step) {
        if (width < 2 || height < 2 || step < 1 || stride < 1 ||
            (long)(height - 1) * stride + (long)(width - 1) * step >= plane.remaining()) return null;
        int count = 0, high = 0, center = 0, centerHigh = 0;
        long sum = 0, squares = 0, sx = 0, sy = 0;
        int offset = plane.position();
        for (int y = 0; y < height; y += Math.max(1, height / 60)) {
            for (int x = 0; x < width; x += Math.max(1, width / 80)) {
                int v = plane.get(offset + stride * y + step * x) & 255;
                boolean middle = x >= width/4 && x < width*3/4 && y >= height/4 && y < height*3/4;
                count++;
                if (middle) center++;
                sum += v;
                squares += v*v;
                if (v >= 235) {
                    high++; sx += x; sy += y;
                    if (middle) centerHigh++;
                }
            }
        }
        double mean = (double)sum/count;
        return new double[]{mean, Math.sqrt(Math.max(0, (double)squares/count-mean*mean)),
            (double)high/count, (double)centerHigh/Math.max(1,center),
            high==0 ? -1 : (double)sx/high/width, high==0 ? -1 : (double)sy/high/height};
    }

    static boolean allowCamera(int capacity, boolean charging, boolean powerSave, int thermal) {
        return !powerSave && thermal < 3 && (charging || capacity < 0 || capacity > 15);
    }
}
