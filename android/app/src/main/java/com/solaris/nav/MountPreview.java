package com.solaris.nav;

import android.app.Activity;
import android.app.Dialog;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.drawable.GradientDrawable;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.nio.ByteBuffer;

/** Short, parked alignment session. No frames pass through the WebView or the journal. */
final class MountPreview extends Dialog implements SensorEventListener {
    private final boolean ko;
    private final Handler ui=new Handler(Looper.getMainLooper());
    private final Feed feed;
    private final SensorManager sensors;
    private final TextView angle, hint;
    private final Button save;
    private final int teal=0xff006e66, ink=0xff102338;
    private int yaw;
    private double gx,gy,gz;
    private volatile boolean closed;
    private boolean pending;
    private int[] pixels;
    long lastFrame;
    Integer result;
    String reason="cancel";

    private String t(String a,String b){return ko?a:b;}
    private int dp(int n){return Math.round(n*getContext().getResources().getDisplayMetrics().density);}
    private TextView label(int size,int color){
        TextView v=new TextView(getContext());
        v.setTextColor(color);v.setTextSize(size);
        v.setPadding(dp(4),dp(4),dp(4),dp(4));
        return v;
    }
    private Button button(String name,int bg,int text,View.OnClickListener action){
        Button b=new Button(getContext());b.setAllCaps(false);b.setText(name);
        b.setTextColor(text);b.setTextSize(15);b.setMinWidth(0);b.setMinHeight(dp(48));
        b.setPadding(dp(4),dp(4),dp(4),dp(4));
        GradientDrawable shape=new GradientDrawable();shape.setCornerRadius(dp(14));shape.setColor(bg);
        b.setBackground(shape);b.setOnClickListener(action);
        LinearLayout.LayoutParams params=new LinearLayout.LayoutParams(0,-2,1);
        params.setMargins(dp(3),dp(4),dp(3),dp(4));b.setLayoutParams(params);
        return b;
    }
    MountPreview(Activity host,boolean ko,int initial){
        super(host,android.R.style.Theme_Material_NoActionBar);
        this.ko=ko;
        yaw=initial;
        sensors=(SensorManager)host.getSystemService(Activity.SENSOR_SERVICE);
        Window win=getWindow();
        win.addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        win.setStatusBarColor(ink);win.setNavigationBarColor(ink);
        feed=new Feed();
        feed.setContentDescription(t("후면 카메라. 멀리 있는 도로 정면을 누르세요.","Rear view. Tap a distant point straight ahead."));
        ScrollView scroll=new ScrollView(getContext());
        scroll.setBackgroundColor(0xfff8faf7);
        LinearLayout controls=new LinearLayout(getContext());
        controls.setOrientation(LinearLayout.VERTICAL);
        controls.setPadding(dp(14),dp(10),dp(14),dp(12));
        scroll.addView(controls);
        TextView title=label(20,ink);title.setTypeface(null,android.graphics.Typeface.BOLD);
        title.setText(t("주차 중 카메라 맞추기","Align while parked"));controls.addView(title);
        TextView tip=label(14,ink);
        tip.setText(t("앞유리 너머 멀리 있는 차량 정면을 누르세요. 도로가 안 보이면 거치대를 옮기세요.",
            "Tap a distant point straight ahead of the car. If the road is hidden, move the mount."));
        controls.addView(tip);
        angle=label(17,teal);angle.setGravity(Gravity.CENTER);controls.addView(angle);
        LinearLayout keys=new LinearLayout(getContext());int gray=0xffe4eee9;
        keys.addView(button("−1°",gray,ink,v->change(yaw-1)));
        keys.addView(button("0°",gray,ink,v->change(0)));
        keys.addView(button("+1°",gray,ink,v->change(yaw+1)));
        controls.addView(keys);
        hint=label(13,0xff425568);hint.setText(t("후면 카메라 연결 중…","Opening rear camera…"));controls.addView(hint);
        LinearLayout actions=new LinearLayout(getContext());
        actions.addView(button(t("취소","Cancel"),0xffe7edf2,ink,v->cancel()));
        save=button(t("각도 적용","Apply angle"),teal,Color.WHITE,v->{
            if(lastFrame==0 || SystemClock.elapsedRealtime()-lastFrame>1800)return;
            result=yaw;reason="applied";dismiss();
        });
        save.setEnabled(false);save.setAlpha(.45f);
        actions.addView(save);controls.addView(actions);
        LinearLayout root=new LinearLayout(getContext()){
            @Override protected void onMeasure(int width,int height){
                boolean wide=MeasureSpec.getSize(width)>MeasureSpec.getSize(height);
                int orientation=wide?HORIZONTAL:VERTICAL;
                if(getOrientation()!=orientation)setOrientation(orientation);
                LinearLayout.LayoutParams a=(LinearLayout.LayoutParams)feed.getLayoutParams();
                LinearLayout.LayoutParams b=(LinearLayout.LayoutParams)scroll.getLayoutParams();
                a.width=wide?0:-1;a.height=wide?-1:0;
                b.width=wide?Math.min(dp(356),MeasureSpec.getSize(width)/2):-1;
                b.height=wide?-1:Math.min(dp(360),Math.round(MeasureSpec.getSize(height)*.56f));
                super.onMeasure(width,height);
            }
        };
        root.addView(feed,new LinearLayout.LayoutParams(-1,0,1));
        root.addView(scroll,new LinearLayout.LayoutParams(-1,-2));
        setContentView(root);
        change(initial);
    }

    @Override protected void onStart(){
        super.onStart();
        Sensor g=sensors.getDefaultSensor(Sensor.TYPE_GRAVITY);
        if(g==null)g=sensors.getDefaultSensor(Sensor.TYPE_ACCELEROMETER);
        if(g!=null)sensors.registerListener(this,g,SensorManager.SENSOR_DELAY_NORMAL);
    }
    @Override protected void onStop(){
        closed=true;
        sensors.unregisterListener(this);
        ui.removeCallbacksAndMessages(null);
        synchronized(this){pixels=null;}
        feed.clear();
        super.onStop();
    }
    @Override public void onAccuracyChanged(Sensor sensor,int accuracy){}
    @Override public void onSensorChanged(SensorEvent e){
        gx=e.values[0];gy=e.values[1];gz=e.values[2];feed.refreshGuide();
    }
    private void change(int next){
        yaw=Math.max(-45,Math.min(45,next));
        String direction=yaw==0?t("정면","Straight"):yaw>0?t("오른쪽","Right"):t("왼쪽","Left");
        angle.setText(String.format(java.util.Locale.ROOT,t("렌즈 방향  %s  %d°","Lens  %s  %d°"),direction,Math.abs(yaw)));
        feed.refreshGuide();
    }
    private void instructions(){
        hint.setText(t("민트색 원이 차량 정면입니다. 각도만 저장합니다.","Mint circle marks straight ahead. Only the angle is saved."));
    }

    // Only one in-flight Y buffer. Drop late frames instead of queuing them.
    synchronized void frame(ByteBuffer y,int w,int h,int stride,int step,int rotation,double focal){
        if(closed||pending||rotation<0)return;
        if(pixels==null||pixels.length!=w*h)pixels=new int[w*h];
        if(!MountProjection.fill(pixels,y,w,h,stride,step))return;
        pending=true;
        ui.post(()->{
            synchronized(MountPreview.this){
                if(closed)return;
                feed.accept(pixels,w,h,rotation,focal);
                pending=false;
            }
            if(lastFrame==0){save.setEnabled(true);save.setAlpha(1);instructions();}
            lastFrame=SystemClock.elapsedRealtime();
        });
    }
    private final class Feed extends View {
        private final Paint pen=new Paint(Paint.ANTI_ALIAS_FLAG|Paint.FILTER_BITMAP_FLAG);
        private final Matrix toScreen=new Matrix(),inverse=new Matrix();
        private final RectF bounds=new RectF();
        private Bitmap gray;
        private double[] guide;
        private final float[] point=new float[2];
        void refreshGuide(){
            if(gray!=null)guide=new SunWindow(0,-yaw,.001,gx,gy,gz)
                    .project(sensor,gray.getWidth(),gray.getHeight(),focal,gray.getWidth(),gray.getHeight());
            invalidate();
        }
        private int sensor;
        private double focal;
        Feed(){super(MountPreview.this.getContext());setBackgroundColor(0xff071521);}
        void clear(){gray=null;invalidate();}
        void accept(int[] p,int w,int h,int r,double f){
            if(gray==null||gray.getWidth()!=w||gray.getHeight()!=h)
                gray=Bitmap.createBitmap(w,h,Bitmap.Config.ARGB_8888);
            gray.setPixels(p,0,w,0,0,w,h);sensor=r;focal=f;refreshGuide();
        }
        private void cross(Canvas c,float x,float y,boolean active){
            int radius=dp(active?14:8);
            pen.setStyle(Paint.Style.STROKE);
            for(int i=0;i<2;i++){
                pen.setStrokeWidth(dp(i==0?4:2));pen.setColor(i==0?0xbb001414:active?0xff4fffe2:0xfff7faf9);
                if(active)c.drawCircle(x,y,radius,pen);
                else {c.drawLine(x-radius,y,x+radius,y,pen);c.drawLine(x,y-radius,x,y+radius,pen);}
            }
            pen.setStyle(Paint.Style.FILL);
        }
        @Override protected void onDraw(Canvas c){
            if(gray==null||getDisplay()==null)return;
            int rotation=MountProjection.rotation(sensor,getDisplay().getRotation());
            if(rotation<0)return;
            int w=gray.getWidth(),h=gray.getHeight();
            float scale=Math.min(getWidth()/(float)(rotation%180==0?w:h),getHeight()/(float)(rotation%180==0?h:w));
            toScreen.setTranslate(-w/2f,-h/2f);toScreen.postRotate(rotation);
            toScreen.postScale(scale,scale);toScreen.postTranslate(getWidth()/2f,getHeight()/2f);
            bounds.set(0,0,w,h);toScreen.mapRect(bounds);
            c.drawBitmap(gray,toScreen,pen);
            cross(c,getWidth()/2f,getHeight()/2f,false);
            if(guide!=null){
                point[0]=(float)(guide[0]*w);point[1]=(float)(guide[1]*h);toScreen.mapPoints(point);
                cross(c,point[0],point[1],true);
            }
            if(guideVisible==null || guideVisible!=(guide!=null)){
                guideVisible=guide!=null;
                if(guideVisible)instructions();
                else hint.setText(t("정면을 확인할 수 없습니다. 거치대를 세우거나 각도를 직접 조절하세요.",
                    "Forward guide unavailable. Stand the phone upright or set the angle manually."));
            }
        }
        private Boolean guideVisible;
        @Override public boolean performClick(){super.performClick();return true;}
        @Override public boolean onTouchEvent(MotionEvent e){
            if(e.getActionMasked()==MotionEvent.ACTION_UP && gray!=null &&
                    bounds.contains(e.getX(),e.getY())&&toScreen.invert(inverse)){
                float[] p={e.getX(),e.getY()};inverse.mapPoints(p);
                double next=MountProjection.yaw(p[0]-gray.getWidth()/2f,p[1]-gray.getHeight()/2f,sensor,focal,gx,gy,gz);
                if(Math.abs(next)<=45){
                    change((int)Math.round(next));instructions();
                }else hint.setText(t("렌즈를 정면에 더 가깝게 맞추세요.","Aim closer to straight ahead."));
                performClick();
            }
            return true;
        }
    }
}
