package com.solaris.nav;

import android.content.Context;
import android.location.Location;
import android.util.AtomicFile;
import org.json.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.Executors;

/** Route snapshot survives WebView suspension; bounded recovery uses existing fixes. */
final class NativeGuidance {
    private static NativeGuidance instance;
    private final Context context;
    private NavigationProgress progress;
    private JSONArray turns = new JSONArray();
    private int[] phases = new int[0];
    private String language = "en-US";
    private String unitSystem = "metric";
    private boolean muted, background, uncertain;
    private long lastVoice, revision, lastLocationAt;
    private double[][] coordinates;
    private JSONObject snapshot;
    private final BackgroundRecovery recovery = new BackgroundRecovery();
    private final ForkPass fork = new ForkPass();
    private final SideBranch branch=new SideBranch();
    private boolean resumedRoute, uncertainSpoken;
    private long uncertainSince;
    private final java.util.concurrent.ExecutorService routing = Executors.newSingleThreadExecutor();
    private Location latest;
    private long lastRecoveryCheck, arrivalSince;
    private boolean arrived;
    private TemporaryStop stop=new TemporaryStop(false);
    private final java.util.concurrent.ExecutorService io = Executors.newSingleThreadExecutor();
    static synchronized NativeGuidance get(Context context) {
        if (instance == null) instance = new NativeGuidance(context.getApplicationContext());
        return instance;
    }
    private NativeGuidance(Context context) {
        this.context = context;
        muted = context.getSharedPreferences("guidance", 0).getBoolean("muted", false);
        NavigationSpeech.get(context);
        try {
            AtomicFile file = new AtomicFile(new File(context.getFilesDir(), "navigation-snapshot.json"));
            JSONObject snapshot = new JSONObject(new String(file.readFully(), StandardCharsets.UTF_8));
            long age = System.currentTimeMillis() - snapshot.optLong("savedAt");
            if (age >= 0 && age < 12 * 3600000L) { load(snapshot); revision=snapshot.optLong("revision"); }
        } catch (Exception ignored) { }
    }
    private synchronized void load(JSONObject snapshot) throws JSONException {
        JSONArray coordinates = snapshot.getJSONArray("coordinates");
        if (coordinates.length() < 2 || coordinates.length() > 100000) throw new JSONException("Route size invalid");
        double[][] points = new double[coordinates.length()][2];
        for (int i = 0; i < points.length; i++) {
            points[i][0] = coordinates.getJSONArray(i).getDouble(0); points[i][1] = coordinates.getJSONArray(i).getDouble(1);
            if (!NavigationProgress.finite(points[i][0]) || !NavigationProgress.finite(points[i][1]) || Math.abs(points[i][0]) > 180 || Math.abs(points[i][1]) > 90) throw new JSONException("Coordinates invalid");
        }
        JSONArray candidateTurns = snapshot.getJSONArray("turns");
        if (candidateTurns.length() > 10000) throw new JSONException("Too many turns");
        for (int i = 0; i < candidateTurns.length(); i++) {
            JSONObject turn = candidateTurns.getJSONObject(i);
            double meters = turn.optDouble("progressMeters", Double.NaN);
            if (!NavigationProgress.finite(meters) || meters < 0) throw new JSONException("Invalid turn position");
        }
        NavigationProgress candidateProgress = new NavigationProgress(points);
        JSONObject nearby = snapshot.optJSONObject("nearbyRoads");
        if (nearby != null) {
            JSONArray edges = nearby.optJSONArray("edges");
            if (edges != null && edges.length() <= 12000) {
                double[][] values = new double[edges.length()][6];
                for (int i=0;i<values.length;i++) {
                    for(int j=0;j<6;j++) {
                        values[i][j]=edges.getJSONArray(i).getDouble(j);
                        if(!NavigationProgress.finite(values[i][j])) throw new JSONException("Invalid nearby road");
                    }
                    if(Math.abs(values[i][0])>180||Math.abs(values[i][2])>180||Math.abs(values[i][1])>85||Math.abs(values[i][3])>85) throw new JSONException("Invalid nearby coordinates");
                }
                JSONArray links=nearby.optJSONArray("successors");
                int[][] successors=null;
                if(links!=null) {
                    if(links.length()!=values.length) throw new JSONException("Invalid road connections");
                    successors=new int[values.length][];
                    int total=0;
                    for(int i=0;i<values.length;i++) {
                        JSONArray row=links.getJSONArray(i); total+=row.length();
                        if(total>120000) throw new JSONException("Too many road connections");
                        successors[i]=new int[row.length()];
                        for(int j=0;j<row.length();j++) {
                            int id=row.getInt(j);
                            if(id<0||id>=values.length) throw new JSONException("Invalid road connection");
                            successors[i][j]=id;
                        }
                    }
                }
                candidateProgress.setNearbyRoads(values, nearby.optLong("expiresAt"), successors);
            }
        }
        stop=new TemporaryStop(snapshot.optBoolean("stopped",false));
        progress=candidateProgress; this.coordinates=points; this.snapshot=snapshot; recovery.reset(); arrived=false; arrivalSince=0;
        turns = candidateTurns; phases = new int[turns.length()];fork.reset();branch.reset();resumedRoute=false;uncertainSince=0;uncertainSpoken=false;
        lastLocationAt = 0; uncertain = false;
        language = snapshot.optString("language", "en-US");
        unitSystem = "imperial".equals(snapshot.optString("unitSystem")) ? "imperial" : "metric";
    }
    synchronized void configure(JSONObject snapshot) throws JSONException {
        long incoming = snapshot.optLong("revision");
        if (incoming <= revision) return;
        load(snapshot); revision = incoming;
        if(background)NavigationSpeech.get(context).stop();
        final byte[] bytes = snapshot.put("savedAt", System.currentTimeMillis()).toString().getBytes(StandardCharsets.UTF_8);
        io.execute(() -> {
            AtomicFile file = new AtomicFile(new File(context.getFilesDir(), "navigation-snapshot.json"));
            FileOutputStream out = null;
            try { out = file.startWrite(); out.write(bytes); file.finishWrite(out); }
            catch (IOException e) { if (out != null) file.failWrite(out); }
        });
    }
    synchronized void setBackground(boolean value) { if (background && !value) { NavigationSpeech.get(context).stop(); recovery.reset();fork.reset();branch.reset(); } background = value; }
    synchronized JSONObject recoveryState() throws JSONException {
        JSONObject result=new JSONObject().put("revision",revision).put("arrived",arrived);
        if(snapshot!=null&&snapshot.has("rawRoute"))result.put("route",snapshot.getJSONObject("rawRoute")).put("destination",snapshot.optJSONArray("destination"))
            .put("recoveredAt",snapshot.optLong("recoveredAt")).put("solarAnalysisPending",true).put("preferenceReason",snapshot.optString("recoveryReason"));
        return result;
    }
    synchronized void setMuted(boolean value) { muted = value; context.getSharedPreferences("guidance", 0).edit().putBoolean("muted", value).apply(); if (value) NavigationSpeech.get(context).stop(); }
    synchronized void clear(long incoming) {
        if (incoming <= revision) return;
        revision = incoming; clearState();
    }
    synchronized void clear() {
        revision = Math.max(revision + 1, System.currentTimeMillis() * 1000);
        clearState();
    }
    private void clearState() {
        progress = null; turns = new JSONArray(); phases = new int[0];
        snapshot=null; coordinates=null; latest=null; arrived=false; recovery.reset();
        NavigationSpeech.get(context).stop();
        io.execute(() -> new AtomicFile(new File(context.getFilesDir(), "navigation-snapshot.json")).delete());
    }
    static synchronized void repeatAfterInterruption() {
        if (instance != null) { java.util.Arrays.fill(instance.phases, 0); instance.lastVoice = 0; }
    }
    synchronized String notificationText() {
        if (!background || progress == null) return "Navigation location is active";
        if(arrived)return language.startsWith("ko")?"목적지 부근 도착 · 앱에서 종료 확인":"Near destination · open app to finish";
        if(uncertain)return language.startsWith("ko")?"위치 확인 중 · 정확한 위치에서 경로 복구":"Checking position · recovery requires a reliable fix";
        if(snapshot!=null&&snapshot.has("rawRoute")){
            String reason=snapshot.optString("recoveryReason");boolean ko=language.startsWith("ko");
            if("easier-driving".equals(reason))return ko?"운전하기 편한 경로로 복구":"Recovered using easier-driving preference";
            if("sun-evidence-unavailable".equals(reason))return ko?"햇빛 분석 자료 부족 · 최단 시간 경로로 복구":"Sun estimates unavailable · fastest recovery route";
            if("no-sun-benefit".equals(reason))return ko?"햇빛 회피 효과가 충분한 대안 없음 · 최단 시간 경로":"No qualifying sun-saving alternative · fastest route";
            if("fewer-turns".equals(reason))return ko?"회전 적은 복구 경로":"Recovery route with fewer turns";
            if("cached-sun-comparison".equals(reason))return ko?"저장 분석으로 복구 · 복귀 후 갱신":"Recovery using cached sun estimates · refresh on return";
            return ko?"일반 경로 복구 · 선호 개선 확인 안 됨":"Ordinary recovery · preference benefit unverified";
        }
        return language.startsWith("ko")?"화면 꺼짐 주행 안내":"Background turn guidance";
    }
    synchronized void onLocation(Location location) {
        if (!background || progress == null) return;
        long now = System.currentTimeMillis();
        if (location.getTime() <= lastLocationAt || location.getTime()-now>2000 ||
            now-location.getTime()>NavigationProgress.SIGNAL_GAP_MS) return;
        lastLocationAt = location.getTime();
        latest=new Location(location);
        double speed = location.hasSpeed() ? Math.max(0, location.getSpeed()) : 0;
        if(arrived) {
            double[] end=coordinates[coordinates.length-1];
            if(!location.hasAccuracy()||location.getAccuracy()*1.62>25||now-location.getTime()>10000)return;
            if(NavigationProgress.distance(location.getLongitude(),location.getLatitude(),end[0],end[1])<=60)return;
            arrived=false;arrivalSince=0; // Passing the arrival area must not permanently suppress guidance.
        }
        double at = progress.match(location.getLongitude(), location.getLatitude(), location.hasAccuracy() ? location.getAccuracy() * 1.62 : Double.NaN,
            location.hasBearing() ? location.getBearing() : Double.NaN, speed, location.getTime(), now);
        boolean matched=NavigationProgress.finite(at);
        double accuracy=location.hasAccuracy()?location.getAccuracy()*1.62:Double.NaN;
        JSONObject upcoming=null;
        boolean nearTurn=false;
        if(matched){
            int lo=0,hi=turns.length();
            while(lo<hi){int mid=(lo+hi)>>>1;if(turns.optJSONObject(mid).optDouble("progressMeters")<at-8)lo=mid+1;else hi=mid;}
            JSONObject turn=turns.optJSONObject(lo);
            nearTurn=turn!=null&&turn.optDouble("progressMeters")-at<=65;
            if(nearTurn)upcoming=turn.optJSONObject("branch");
        }
        boolean observeRecovery=!matched&&now-lastRecoveryCheck>=1000;
        if(observeRecovery)lastRecoveryCheck=now;
        double offset=matched?progress.matchedOffset:observeRecovery?BackgroundRecovery.distanceToPath(location.getLongitude(),location.getLatitude(),coordinates):Double.NaN;
        double[] endpoint=coordinates[coordinates.length-1];
        boolean controlled=false;
        JSONArray signals=snapshot.optJSONArray("controls");
        if(signals!=null&&speed<=1.25)for(int i=0;i<Math.min(2000,signals.length());i++){
            double delta=signals.optDouble(i)-progress.position();
            if(delta>=-18&&delta<=60){controlled=true;break;}
        }
        if(stop.observe(location.getTime(),location.getLongitude(),location.getLatitude(),accuracy,speed*3.6,
                offset,matched,controlled,NavigationProgress.distance(location.getLongitude(),location.getLatitude(),endpoint[0],endpoint[1])<75)){
            if(!uncertain)NavigationSpeech.get(context).stop();
            recovery.reset();fork.reset();branch.reset();uncertain=true;uncertainSince=now;uncertainSpoken=true;arrivalSince=0;
            return;
        }
        boolean wrongFork=(matched||observeRecovery)&&(upcoming!=null||fork.active())&&fork.observe(upcoming,location.getLongitude(),location.getLatitude(),
            accuracy,speed,offset,location.getTime(),progress.positionAmbiguous()||now-location.getTime()>10000||location.getTime()>now+2000,
            location.hasBearing()?location.getBearing():Double.NaN,progress.followsRouteCourse);
        if(matched||observeRecovery)wrongFork|=branch.observe(location.getTime(),location.getLongitude(),location.getLatitude(),
            accuracy,speed*3.6,offset,location.hasBearing()?location.getBearing():Double.NaN,progress.nearestHeading,
            nearTurn||progress.followsRouteCourse||progress.positionAmbiguous()||now-location.getTime()>4000||location.getTime()>now+2000);
        if(wrongFork||(!matched&&recovery.pending())||(matched&&recovery.pending()&&offset>accuracy)){
            if(wrongFork&&recovery.mayRequest(now))requestRecovery(location,now);
            return;
        }
        if (!matched) {
            if (!uncertain) {
                NavigationSpeech.get(context).stop();
                uncertainSince=now;uncertainSpoken=false;
            }
            uncertain = true; arrivalSince=0;
            if(observeRecovery) {
                if(recovery.observe(offset,accuracy,speed,location.getTime(),now)) requestRecovery(location,now);
                else if(!muted&&!uncertainSpoken&&now-uncertainSince>=4000){
                    uncertainSpoken=true;
                    NavigationSpeech.get(context).speak(language.startsWith("ko")?"위치가 정확하지 않습니다. 확인되면 다시 안내합니다.":"Position uncertain. Guidance will resume when your location is clear.",language,true);
                }
            }
            return;
        }
        recovery.reset();
        // A short signal blink must not repeat a turn phase that already played.
        if (uncertain && now-uncertainSince>=6000)java.util.Arrays.fill(phases,0);
        uncertain = false;
        JSONObject endTurn=turns.optJSONObject(turns.length()-1);
        double[] end=coordinates[coordinates.length-1];
        boolean nearEnd=endTurn!=null&&"arrive".equals(endTurn.optString("type"))&&endTurn.optDouble("progressMeters",Double.MAX_VALUE)-at<30&&
            NavigationProgress.distance(location.getLongitude(),location.getLatitude(),end[0],end[1])<25&&speed<2;
        if(nearEnd&&SideBranch.pendingTurn(turns,at))nearEnd=false;
        if(nearEnd) { if(arrivalSince==0)arrivalSince=now; if(now-arrivalSince>=10000) {
            arrived=true;NavigationSpeech.get(context).stop();
            if(!muted)NavigationSpeech.get(context).speak(language.startsWith("ko")?"목적지 부근입니다. 안전한 곳에서 도착 위치를 확인하세요.":"Near your destination. Check the arrival point when safe.",language,true);
            return;
        } } else arrivalSince=0;
        if(muted)return;
        for (int i = 0; i < turns.length(); i++) {
            JSONObject turn = turns.optJSONObject(i);
            if (turn == null || "arrive".equals(turn.optString("type")) || "depart".equals(turn.optString("type"))) continue;
            double distance = turn.optDouble("progressMeters", -1000) - at;
            if (distance < -8 || turn.optDouble("progressMeters")<progress.skipTo) continue;
            String speechKey=revision+":"+i;
            NavigationSpeech.get(context).updateTurn(speechKey,true);
            int phase = NavigationProgress.phase(distance, speed, turn.optBoolean("complex", false));
            if(resumedRoute && phase==0)phase=1;
            boolean pass=ManeuverVoice.passWindow(turn,distance,location.hasBearing()&&accuracy<=10&&speed*3.6>=8);
            int milestone=phase*2+(phase==2&&pass?1:0);
            if (milestone<=phases[i] || (phase!=3 && now-lastVoice<2500))return;
            String text=ManeuverVoice.timed(turn,phase,distance,speed,unitSystem,language,pass,NavigationSpeech.get(context).speechRate());
            if(resumedRoute)text=(language.startsWith("ko")?"새 경로입니다. ":"New route. ")+text;
            if (NavigationSpeech.get(context).speakTurn(text,language,true,null,speechKey)) {
                phases[i]=milestone;lastVoice=now;resumedRoute=false;
                try { DriveJournal.get(context).append("voice", new JSONObject().put("text", text).put("source", "native-background").put("timestamp", now)); } catch (JSONException ignored) { }
            }
            return;
        }
        NavigationSpeech.get(context).updateTurn("",true);
    }
    private void requestRecovery(Location origin,long now) {
        JSONArray target=snapshot==null?null:snapshot.optJSONArray("destination");
        if(target==null||target.length()!=2)return;
        final double[] start={origin.getLongitude(),origin.getLatitude()},end={target.optDouble(0),target.optDouble(1)};
        if(!NavigationProgress.finite(end[0])||!NavigationProgress.finite(end[1])||Math.abs(end[0])>180||Math.abs(end[1])>85)return;
        final long token=recovery.begin(now),routeRevision=revision;
        if(!muted)NavigationSpeech.get(context).speak(language.startsWith("ko")?"경로를 벗어났습니다. 새 경로를 찾는 중입니다.":"Off route. Finding a new route.",language,true);
        final String lang=language,units=unitSystem;
        final boolean toll=snapshot.optBoolean("avoidTolls");
        final JSONObject preference=snapshot.optJSONObject("preference");
        final double bearing=origin.hasBearing()?origin.getBearing():Double.NaN;
        routing.execute(()->{
            JSONObject replacement=null;
            try {
                JSONObject body=RecoveryHttp.fetch(start,end,bearing,toll);JSONArray candidates=body.getJSONArray("routes");
                java.util.List<JSONObject> valid=new java.util.ArrayList<>();
                for(int i=0;i<Math.min(3,candidates.length());i++)try{JSONObject single=new JSONObject().put("code",body.optString("code")).put("waypoints",body.getJSONArray("waypoints")).put("routes",new JSONArray().put(candidates.getJSONObject(i)));valid.add(RecoveryRoute.parse(single,start,end,lang));}catch(JSONException ignored){}
                if(!valid.isEmpty())replacement=RecoveryPreference.choose(valid,preference,System.currentTimeMillis());
            } catch(Exception ignored) { }
            final JSONObject result=replacement;
            new android.os.Handler(android.os.Looper.getMainLooper()).post(()->{
                synchronized(NativeGuidance.this) {
                    long current=System.currentTimeMillis();
                    if(!background||revision!=routeRevision||!recovery.current(token))return;
                    boolean fresh=latest!=null&&recovery.accepts(token,background,routeRevision,revision,now,latest.getTime(),current,
                        NavigationProgress.distance(start[0],start[1],latest.getLongitude(),latest.getLatitude()));
                    recovery.finish(token,current,result!=null&&fresh);
                    if(result==null||!fresh)return;
                    try {
                        result.put("destination",new JSONArray(end)).put("avoidTolls",toll).put("language",lang).put("unitSystem",units).put("preference",preference)
                            .put("revision",Math.max(revision+1,current*1000)).put("recoveredAt",current);
                        Location resumeFix=latest;
                        NavigationSpeech.get(context).stop(); configure(result);resumedRoute=true;lastVoice=0;
                        DriveJournal.get(context).append("native-recovery",new JSONObject().put("timestamp",current).put("solarAnalysisPending",true));
                        DriveJournal.get(context).append("route",new JSONObject().put("coordinates",result.getJSONArray("coordinates")).put("maneuvers",result.getJSONArray("maneuvers")).put("distanceMeters",result.getDouble("geometryMeters")).put("nativeRecovery",true));
                        // Re-match the latest fix on the new geometry before speaking a turn.
                        if(resumeFix!=null)onLocation(resumeFix);
                    }catch(JSONException ignored) { }
                }
            });
        });
    }
}
