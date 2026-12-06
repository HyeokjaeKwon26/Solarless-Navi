package com.solaris.nav;
import org.junit.Test;
import static org.junit.Assert.*;
import org.json.*;
import java.util.*;
public class RecoveryPreferenceTest {
    private JSONObject route(double duration,int count)throws Exception {
        JSONArray steps=new JSONArray();for(int i=0;i<count;i++)steps.put(new JSONObject().put("distance",200).put("maneuver",new JSONObject().put("type","turn").put("modifier","left")));
        return new JSONObject().put("coordinates",new JSONArray("[[0,0],[0.001,0]]")).put("geometryMeters",111.195).put("rawRoute",new JSONObject().put("duration",duration).put("legs",new JSONArray().put(new JSONObject().put("steps",steps))));
    }
    private JSONObject policy(String mode)throws Exception{return new JSONObject().put("schema",2).put("mode",mode).put("budgetSeconds",300).put("createdAt",100000);}
    @Test public void bostonWireSelectsBestEligibleCandidateInEitherOrder()throws Exception {
        java.nio.file.Path fixtures=java.nio.file.Paths.get(System.getProperty("navigation.parity.fixtures")).getParent();
        JSONObject p=new JSONObject(new String(java.nio.file.Files.readAllBytes(fixtures.resolve("boston-recovery-wire.json")),java.nio.charset.StandardCharsets.UTF_8));
        List<JSONObject> routes=new ArrayList<>();
        for (int i=0;i<3;i++) {
            JSONObject route=route(100+i*4,2);
            // Route geometry is specified independently from the JS wire fixture.
            double lat=new double[]{42.34,42.341,42.342}[i];
            route.put("coordinates",new JSONArray().put(new JSONArray().put(-71.12).put(lat)).put(new JSONArray().put(-71.119).put(lat)));
            route.put("geometryMeters",NavigationProgress.distance(-71.12,lat,-71.119,lat));
            routes.add(route);
            assertNotNull(RecoveryPreference.exposure(route,p.getJSONArray("segments"),100000));
        }
        JSONObject expected=routes.get(2),base=routes.get(0);
        // Scores 40, 31.2, 30.24. Both alternatives beat the baseline by 10%.
        p.getJSONArray("segments").getJSONArray(2).put(4,.28);
        assertSame(expected,RecoveryPreference.choose(routes,p,100000));
        Collections.reverse(routes);
        assertSame(expected,RecoveryPreference.choose(routes,p,100000));
        p.remove("schema");
        assertSame(base,RecoveryPreference.choose(routes,p,100000));
    }
    @Test public void easierRouteRespectsExtraTimeAndUturnLimits()throws Exception{
        JSONObject a=route(100,5),b=route(115,2);assertSame(b,RecoveryPreference.choose(new ArrayList<>(Arrays.asList(a,b)),policy("simple"),100000));
        b=route(150,1);assertSame(a,RecoveryPreference.choose(new ArrayList<>(Arrays.asList(a,b)),policy("simple"),100000));
        b=route(110,1);b.getJSONObject("rawRoute").getJSONArray("legs").getJSONObject(0).getJSONArray("steps").getJSONObject(0).getJSONObject("maneuver").put("modifier","uturn");
        assertSame(a,RecoveryPreference.choose(new ArrayList<>(Arrays.asList(a,b)),policy("simple"),100000));
    }
    @Test public void comfortComparisonDistinguishesWidthBranchesAndCloseSharpTurns() throws Exception {
        JSONObject ordinary = route(100,2), alternative = route(115,2);
        List<JSONObject> routes = new ArrayList<>(Arrays.asList(ordinary,alternative));
        JSONArray steps = ordinary.getJSONObject("rawRoute").getJSONArray("legs").getJSONObject(0).getJSONArray("steps");
        JSONArray other = alternative.getJSONObject("rawRoute").getJSONArray("legs").getJSONObject(0).getJSONArray("steps");
        for (int i=0; i<2; i++) {
            steps.getJSONObject(i).put("tags",new JSONObject().put("width","3.5 m"));
            other.getJSONObject(i).put("tags",new JSONObject().put("width","6 m"));
        }
        assertSame(alternative,RecoveryPreference.choose(routes,policy("simple"),100000));
        other.getJSONObject(0).remove("tags");
        assertSame(ordinary,RecoveryPreference.choose(routes,policy("simple"),100000));
        steps.getJSONObject(0).put("distance",55).getJSONObject("maneuver").put("modifier","sharp left");
        steps.getJSONObject(1).getJSONObject("maneuver").put("type","off ramp");
        assertSame(alternative,RecoveryPreference.choose(routes,policy("simple"),100000));
        assertEquals("easier-driving",alternative.getString("recoveryReason"));
    }
    @Test public void missingExpiredOrReverseSunDataCannotBeUsed()throws Exception{
        JSONObject r=route(30,1),p=policy("glareFree");assertNull(RecoveryPreference.exposure(r,null,100000));
        p.put("segments",new JSONArray("[[0.001,0,0,0,0.1,0.9,100000]]"));assertNull(RecoveryPreference.exposure(r,p.getJSONArray("segments"),100000));
        p.put("segments",new JSONArray("[[0,0,0.001,0,0.1,0.9,100000]]"));assertNotNull(RecoveryPreference.exposure(r,p.getJSONArray("segments"),100000));
        assertNull(RecoveryPreference.exposure(r,p.getJSONArray("segments"),300000));
        assertEquals("sun-evidence-unavailable",RecoveryPreference.choose(new ArrayList<>(Arrays.asList(r)),p,800000).getString("recoveryReason"));
    }
    @Test public void parallelOrPartlyUnanalysedRoadCannotInheritSunEvidence()throws Exception{
        JSONObject r=route(30,1);assertNull(RecoveryPreference.exposure(r,new JSONArray("[[0,0.0001,0.001,0.0001,0,1,100000]]"),100000));
        assertNull(RecoveryPreference.exposure(r,new JSONArray("[[0,0,0.0003,0,0,1,100000]]"),100000));
    }
    @Test public void sunAlternativeRequiresComparableEvidenceAndMeaningfulBenefit()throws Exception{
        JSONObject a=route(100,1),b=route(110,1);b.put("coordinates",new JSONArray("[[0,0.001],[0.001,0.001]]"));
        JSONObject p=policy("glareFree").put("segments",new JSONArray("[[0,0,0.001,0,0.8,0.1,140000],[0,0.001,0.001,0.001,0.1,0.9,140000]]"));
        assertSame(b,RecoveryPreference.choose(new ArrayList<>(Arrays.asList(a,b)),p,100000));
        assertEquals("cached-sun-comparison",b.getString("recoveryReason"));p.put("budgetSeconds",0);
        assertSame(a,RecoveryPreference.choose(new ArrayList<>(Arrays.asList(a,b)),p,100000));
    }
}
