package com.solaris.nav;
import org.json.*;
import java.util.*;

/** Compare only validated alternatives. Missing sun evidence never means safe. */
final class RecoveryPreference {
    static JSONObject choose(List<JSONObject> routes,JSONObject policy,long now)throws JSONException {
        Collections.sort(routes,(a,b)->Double.compare(a.optJSONObject("rawRoute").optDouble("duration",Double.MAX_VALUE),b.optJSONObject("rawRoute").optDouble("duration",Double.MAX_VALUE)));
        JSONObject base=routes.get(0),chosen=base;String mode=policy==null?"fastest":policy.optString("mode","fastest");
        String reason="fastest";double baseTime=base.getJSONObject("rawRoute").getDouble("duration");
        double budget=policy==null?0:Math.max(0,Math.min(1500,policy.optDouble("budgetSeconds",0)));
        if ("simple".equals(mode)) {
            Comfort baseline = new Comfort(base);
            double bestSaving = 0;
            for (JSONObject candidate : routes) {
                Comfort other = new Comfort(candidate);
                double saving = baseline.score - other.score;
                if (baseline.allWidths && other.allWidths && baseline.meters > 0 && other.meters > 0)
                    saving += (baseline.narrowMeters - other.narrowMeters) / 100;
                double extra = candidate.getJSONObject("rawRoute").getDouble("duration") - baseTime;
                double limit = Math.min(Math.min(budget,120), Math.min(baseTime*.2, saving*30));
                if (baseline.known && other.known && other.uturns <= baseline.uturns && saving >= 1
                    && saving > bestSaving && extra <= limit+.001) {
                    chosen = candidate;
                    bestSaving = saving;
                }
            }
            reason = chosen == base ? "no-comfort-benefit" : "easier-driving";
        } else if ("glareFree".equals(mode) || "shade".equals(mode)) {
            reason = "sun-evidence-unavailable";
            long createdAt = policy.optLong("createdAt",0);
            if (policy.optInt("schema") == 2 && now >= createdAt && now-createdAt <= 600000) {
                JSONArray cache = policy.optJSONArray("segments");
                double[] reference = exposure(base,cache,now);
                if (reference != null) {
                    int metric = "shade".equals(mode) ? 1 : 0;
                    double best = reference[metric];
                    boolean missing = false;
                    for (JSONObject candidate : routes) {
                        if (candidate == base) continue;
                        double extra = candidate.getJSONObject("rawRoute").getDouble("duration") - baseTime;
                        if (extra > Math.min(budget,baseTime*.35)) continue;
                        double[] score = exposure(candidate,cache,now);
                        if (score == null) { missing = true; continue; }
                        if (score[metric] < best && score[metric] <= reference[metric]*.9
                            && score[2] <= reference[2] && score[3] <= reference[3]) {
                            chosen = candidate;
                            best = score[metric];
                        }
                    }
                    if (chosen != base) reason = "cached-sun-comparison";
                    else if (!missing) reason = "no-sun-benefit";
                }
            }
        }
        chosen.put("recoveryPreference",mode).put("recoveryReason",reason);
        return chosen;
    }

    /** Same maneuver weights, close-turn distance and width eligibility as JourneyUpgrades. */
    private static final class Comfort {
        private static final Set<String> TURNS = new HashSet<>(Arrays.asList("turn","end of road","roundabout","rotary","roundabout turn"));
        private static final Set<String> BRANCHES = new HashSet<>(Arrays.asList("fork","merge","on ramp","off ramp"));
        private static final java.util.regex.Pattern WIDTH = java.util.regex.Pattern.compile("[0-9]+(?:\\.[0-9]+)?(?: ?m)?");
        int score, uturns;
        double narrowMeters, meters;
        boolean known, allWidths = true;
        Comfort(JSONObject route) throws JSONException {
            JSONArray steps = route.getJSONObject("rawRoute").getJSONArray("legs").getJSONObject(0).getJSONArray("steps");
            known = steps.length()>0 && steps.length()<=10000;
            double since = Double.POSITIVE_INFINITY;
            for (int i=0; i<steps.length(); i++) {
                JSONObject step = steps.getJSONObject(i), m = step.getJSONObject("maneuver");
                String type = m.optString("type"), mod = m.optString("modifier");
                boolean turn = TURNS.contains(type);
                boolean branch = BRANCHES.contains(type);
                boolean uturn = "uturn".equals(mod);
                if (type.isEmpty()) known = false;
                if (uturn) { uturns++; score += 8; }
                else if (turn) score++;
                if (branch) score += 2;
                if (uturn || turn || branch) {
                    if (since < 120) score += 2;
                    if ("sharp left".equals(mod) || "sharp right".equals(mod)) score++;
                    since = 0;
                }
                double distance = step.optDouble("distance",-1);
                if (!(distance>=0)) { since=Double.POSITIVE_INFINITY; allWidths=false; continue; }
                since += distance;
                meters += distance;
                JSONObject tags = step.optJSONObject("tags");
                String width = tags==null ? "" : tags.optString("width");
                if (WIDTH.matcher(width).matches()) {
                    double value = Double.parseDouble(width.replace("m","").trim());
                    if (value>0 && value<=50) {
                        if (value<4) narrowMeters += distance;
                        continue;
                    }
                }
                if (distance>0) allWidths=false;
            }
        }
    }
    static double[] exposure(JSONObject r,JSONArray cache,long now)throws JSONException {
        if(cache==null||cache.length()>512)return null;
        JSONArray coords=r.getJSONArray("coordinates");if(coords.length()>10000)return null;
        double total=r.getDouble("geometryMeters"),duration=r.getJSONObject("rawRoute").getDouble("duration"),done=0,risk=0,exposed=0,high=0,max=0;
        int samples=0;
        for(int i=1;i<coords.length();i++){
            JSONArray a=coords.getJSONArray(i-1),b=coords.getJSONArray(i);double ax=a.getDouble(0),ay=a.getDouble(1),bx=b.getDouble(0),by=b.getDouble(1);
            double length=NavigationProgress.distance(ax,ay,bx,by);if(length<.1)continue;
            int parts=(int)Math.ceil(length/30);if(samples+parts>1024)return null;samples+=parts;
            for(int p=0;p<parts;p++){
                double t=(p+.5)/parts,x=ax+(bx-ax)*t,y=ay+(by-ay)*t,at=now+duration*1000*(done+length*t)/total;
                JSONArray hit=null;double closest=Double.MAX_VALUE, bestTime=Double.MAX_VALUE;
                for(int j=0;j<cache.length();j++){
                    JSONArray c=cache.optJSONArray(j);if(c==null||c.length()!=7||Math.abs(at-c.optDouble(6))>120000)continue;
                    double cx=c.optDouble(0),cy=c.optDouble(1),dx=c.optDouble(2)-cx,dy=c.optDouble(3)-cy,cos=Math.cos(y*Math.PI/180);
                    double dot=((bx-ax)*cos*dx*cos+(by-ay)*dy),norm=Math.hypot((bx-ax)*cos,by-ay)*Math.hypot(dx*cos,dy);
                    if(norm<=0||dot/norm<.98)continue;
                    double u=((x-cx)*cos*dx*cos+(y-cy)*dy)/(dx*dx*cos*cos+dy*dy);if(u<0||u>1)continue;
                    double distance=NavigationProgress.distance(x,y,cx+u*dx,cy+u*dy);
                    double timeDelta = Math.abs(at-c.getDouble(6));
                    if(distance<2 && (distance<closest || (distance==closest && timeDelta<bestTime))){closest=distance;bestTime=timeDelta;hit=c;}
                }
                if(hit==null)return null;
                double seconds=duration*length/parts/total,g=hit.getDouble(4),shade=hit.getDouble(5);
                if(!NavigationProgress.finite(g)||!NavigationProgress.finite(shade)||g<0||g>1||shade<0||shade>1)return null;
                risk+=g*seconds;exposed+=(1-shade)*seconds;if(g>.45)high+=seconds;max=Math.max(max,g);
            }done+=length;
        }
        return samples>0?new double[]{risk,exposed,high,max}:null;
    }
}
