package com.solaris.nav;

import android.content.Context;
import android.content.SharedPreferences;
import android.media.*;
import android.os.*;
import android.speech.tts.*;
import java.util.Locale;
import java.util.List;
import java.util.ArrayList;
import java.util.Collections;
import org.json.JSONArray;
import org.json.JSONObject;
import org.json.JSONException;
import com.getcapacitor.JSObject;

/** Single TTS owner for foreground and background. Never forces Bluetooth routing. */
final class NavigationSpeech implements AudioManager.OnAudioFocusChangeListener {
    private static NavigationSpeech instance;
    private final AudioManager audio;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final AudioAttributes attributes = new AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build();
    private AudioFocusRequest focus;
    private TextToSpeech tts;
    private final SharedPreferences preferences;
    private String engine = "";
    private boolean ready, backgroundOwner;
    private long deniedUntil;
    private boolean transientLoss;
    private final Runnable resumeOwner = () -> {
        if (MainActivity.foreground) PipPlugin.dispatchSpeechResume();
        else NativeGuidance.repeatAfterInterruption();
    };
    private String denial = "";
    String denialReason() { return denial; }
    long retryMs() { return Math.max(0, deniedUntil - SystemClock.elapsedRealtime()); }
    private boolean deny(String reason, long delay) {
        denial = reason;
        deniedUntil = SystemClock.elapsedRealtime() + delay;
        return false;
    }
    private String currentId = "";
    private long sequence;
    private String currentGroup = "";
    interface ValidationListener { void event(JSObject row); }
    private ValidationListener validation;
    private String validationText, validationLanguage;
    String validationGroup() { return currentGroup; }
    void setValidationListener(ValidationListener listener) {
        validation=listener;
        if(listener==null){validationText=null;validationLanguage=null;}
    }
    private boolean languageFallback;
    private boolean voiceFallback;
    private boolean onDeviceVoiceUnavailable;
    private final SpeechPlayback playback = new SpeechPlayback();
    private final SpeechTurnPolicy turns = new SpeechTurnPolicy();
    private String spokenTurnKey = "";
    private final Runnable playbackWatchdog = () -> { if(playback.timeout(SystemClock.elapsedRealtime())) stop(); };
    private void watchPlayback() {
        main.removeCallbacks(playbackWatchdog);
        if(playback.active())main.postDelayed(playbackWatchdog,Math.max(1,playback.deadline()-SystemClock.elapsedRealtime()));
    }
    JSObject playbackStatus() { JSObject result=new JSObject();result.put("playback",playback.snapshot());return result; }
    void updateTurn(String key, boolean fromBackground) {
        turns.update(key,fromBackground);
        if(backgroundOwner==fromBackground && !spokenTurnKey.isEmpty() && !spokenTurnKey.equals(key)) {
            playback.cancel("turn-changed",SystemClock.elapsedRealtime()); stop();
        }
    }
    boolean speakTurn(String text,String language,boolean fromBackground,JSONArray segments,String key) {
        if(!turns.accepts(key,fromBackground)){denial="turn-changed";return false;}
        return speak(text,language,fromBackground,segments,settings(),key);
    }
    private JSObject lastPreview = new JSObject();
    boolean onDeviceVoiceUnavailable() { return onDeviceVoiceUnavailable; }
    boolean usedLanguageFallback() { return languageFallback; }
    boolean usedVoiceFallback() { return voiceFallback; }
    static synchronized NavigationSpeech get(Context context) {
        if (instance == null) instance = new NavigationSpeech(context.getApplicationContext());
        return instance;
    }
    private NavigationSpeech(Context context) {
        playback.setListener(row -> {
            if(!spokenTurnKey.isEmpty()) DriveJournal.get(context).append("turn-playback", row);
            if(validation!=null) {
                try {
                    JSObject event=new JSObject();
                    event.put("source","android-"+row.optString("source"));
                    event.put("group",currentGroup);
                    event.put("status",row.optString("event"));
                    event.put("timestamp",System.currentTimeMillis());
                    event.put("elapsedMs",row.optLong("elapsedMs"));
                    event.put("lang",validationLanguage);
                    if("requested".equals(row.optString("event")))event.put("text",validationText);
                    validation.event(event);
                } catch(RuntimeException ignored) { /* Diagnostics must never interrupt speech. */ }
            }
        });
        preferences = context.getSharedPreferences("solarless_speech", Context.MODE_PRIVATE);
        audio = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
        tts = new TextToSpeech(context, status -> {
            ready = status == TextToSpeech.SUCCESS;
            if (ready) { engine = tts.getDefaultEngine(); tts.setAudioAttributes(attributes); }
        });
        tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
            @Override public void onStart(String id) { main.post(() -> {
                if(!playback.owns(id))return;
                if(!playback.start(id,SystemClock.elapsedRealtime())) { stop(); return; }
                watchPlayback();
            }); }
            @Override public void onDone(String id) { main.post(() -> {
                if(playback.done(id,SystemClock.elapsedRealtime())) { main.removeCallbacks(playbackWatchdog);spokenTurnKey="";release(); }
            }); }
            @Override public void onError(String id) { main.post(() -> {
                if(playback.error(id,SystemClock.elapsedRealtime()))stop();
            }); }
        });
    }
    synchronized float speechRate(){
        try{return new SpeechPreferences(new JSONObject(preferences.getString("settings","{}"))).rate;}
        catch(JSONException ex){return 1f;}
    }
    private SpeechPreferences settings() {
        SpeechPreferences saved;
        try { saved = new SpeechPreferences(new JSONObject(preferences.getString("settings", "{}"))); }
        catch (JSONException error) { saved = new SpeechPreferences(null); }
        if (!ready) return saved;
        SpeechPreferences local = saved.offline(choices(voices(true)));
        if (!local.koVoice.equals(saved.koVoice) || !local.enVoice.equals(saved.enVoice))
            preferences.edit().putString("settings",local.json().toString()).apply();
        return local;
    }
    private String voiceId(Voice voice) { return "android:" + engine + ":" + voice.getName(); }
    private List<Voice> voices() { return voices(false); }
    private List<Voice> voices(boolean includeNetwork) {
        List<Voice> list = new ArrayList<>();
        if (!ready || tts.getVoices() == null) return list;
        for (Voice voice : tts.getVoices()) {
            String language = voice.getLocale().getLanguage();
            if ((language.equals("ko") || language.equals("en")) && (includeNetwork || !voice.isNetworkConnectionRequired()) &&
                (voice.getFeatures() == null || !voice.getFeatures().contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED))) list.add(voice);
        }
        Collections.sort(list, (a,b) -> {
            int network = Boolean.compare(a.isNetworkConnectionRequired(), b.isNetworkConnectionRequired());
            return network != 0 ? network : a.getName().compareTo(b.getName());
        });
        return list;
    }
    private List<SpeechPreferences.Choice> choices(List<Voice> list) {
        List<SpeechPreferences.Choice> out = new ArrayList<>();
        for (Voice voice : list) out.add(new SpeechPreferences.Choice(voiceId(voice),voice.getLocale().toLanguageTag(),voice.isNetworkConnectionRequired()));
        return out;
    }
    private Voice chosen(String id, String language, List<Voice> list) {
        SpeechPreferences.Choice selected = SpeechPreferences.selected(id, language, choices(list));
        if (selected != null) for (Voice voice : list) if (voiceId(voice).equals(selected.id)) return voice;
        return null;
    }
    JSObject speechSettings() {
        SpeechPreferences value = settings();
        List<Voice> list = voices();
        JSONArray available = new JSONArray();
        for (Voice voice : list) {
            JSObject item = new JSObject(); item.put("id", voiceId(voice)); item.put("name", voice.getName());
            item.put("lang", voice.getLocale().toLanguageTag()); item.put("networkRequired", voice.isNetworkConnectionRequired());
            item.put("quality", voice.getQuality()); item.put("latency", voice.getLatency()); available.put(item);
        }
        JSObject result = new JSObject(); result.put("ready", ready); result.put("engine", engine);
        result.put("settings", value.json()); result.put("voices", available); return result;
    }
    JSObject saveSpeechSettings(JSONObject input) {
        if (!ready) throw new IllegalStateException("TTS_NOT_READY");
        SpeechPreferences next = new SpeechPreferences(input).offline(choices(voices(true))), previous = settings();
        List<Voice> list = voices();
        for (String language : new String[]{"ko-KR", "en-US"}) {
            String id = next.forLanguage(language);
            if (!id.isEmpty() && !id.equals(previous.forLanguage(language)) && chosen(id, language, list) == null)
                throw new IllegalArgumentException("VOICE_UNAVAILABLE");
        }
        if (!preferences.edit().putString("settings", next.json().toString()).commit()) {
            preferences.edit().putString("settings", previous.json().toString()).apply();
            throw new IllegalStateException("VOICE_SAVE_FAILED");
        }
        // Stop queued parts from the previous selection before the next fix
        // repeats guidance using the newly persisted settings, also in PiP.
        stop();
        deniedUntil=0;
        NativeGuidance.repeatAfterInterruption();
        return speechSettings();
    }
    boolean speak(String text, String language) { return speak(text, language, false); }
    boolean speak(String text, String language, boolean fromBackground) {
        return speak(text, language, fromBackground, null);
    }
    boolean speak(String text, String language, boolean fromBackground, JSONArray segments) {
        return speak(text, language, fromBackground, segments, settings());
    }
    private boolean speak(String text, String language, boolean fromBackground, JSONArray segments, SpeechPreferences config) {
        return speak(text,language,fromBackground,segments,config,"");
    }
    private boolean speak(String text, String language, boolean fromBackground, JSONArray segments, SpeechPreferences config, String turnKey) {
        languageFallback = false;
        voiceFallback = false;
        onDeviceVoiceUnavailable = false;
        if (retryMs() > 0) return false;
        main.removeCallbacks(resumeOwner);
        denial = "";
        if (!ready || audio == null) return deny("engine-starting", 600);
        if (text == null || text.isEmpty()) return deny("empty", 0);
        if (audio.getMode() == AudioManager.MODE_IN_CALL || audio.getMode() == AudioManager.MODE_IN_COMMUNICATION)
            return deny("call", 2000);
        if (transientLoss) return deny("focus-transient", 2000);
        int result;
        if (Build.VERSION.SDK_INT >= 26) {
            if (focus == null) focus = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                .setAudioAttributes(attributes).setOnAudioFocusChangeListener(this, main).setWillPauseWhenDucked(true).build();
            result = audio.requestAudioFocus(focus);
        } else result = audio.requestAudioFocus(this, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK);
        if (result != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return deny("focus", 2000);
        List<SpeechPlan.Part> parts = SpeechPlan.utterances(text, language, segments);
        if (parts.isEmpty()) { release(); return deny("empty", 0); }
        playback.cancel("replaced",SystemClock.elapsedRealtime());
        backgroundOwner = fromBackground;
        if(validation!=null){validationText=text;validationLanguage=language;}
        currentGroup = "nav-" + (++sequence) + "-";
        currentId = currentGroup + (parts.size() - 1);
        spokenTurnKey=turnKey==null?"":turnKey;
        playback.begin(currentGroup,currentId,SystemClock.elapsedRealtime(),fromBackground);
        validationText=null;
        List<Voice> availableVoices = voices();
        tts.setSpeechRate(config.rate); tts.setPitch(config.pitch);
        JSONArray reported = new JSONArray();
        SpeechDispatch.Result dispatched = SpeechDispatch.run(parts, language, config, choices(availableVoices), new SpeechDispatch.Engine() {
            public boolean language(String tag) { return tts.setLanguage(Locale.forLanguageTag(tag)) >= 0; }
            public String currentVoice() { Voice v = tts.getVoice(); return v == null ? "" : voiceId(v); }
            public boolean voice(String id) {
                for (Voice v : availableVoices) if (voiceId(v).equals(id)) return tts.setVoice(v) == TextToSpeech.SUCCESS;
                return false;
            }
            public boolean speak(SpeechPlan.Part part, int index) {
                // One engine call, one local speaker and no per-street language switch.
                reported.put(currentVoice());
                return tts.speak(part.text, index == 0 ? TextToSpeech.QUEUE_FLUSH : TextToSpeech.QUEUE_ADD, null, currentGroup + index) == TextToSpeech.SUCCESS;
            }
        });
        languageFallback = dispatched.languageFallback; voiceFallback = dispatched.voiceFallback;
        onDeviceVoiceUnavailable = dispatched.unavailable;
        lastPreview = new JSObject(); lastPreview.put("engine", engine);
        lastPreview.put("requestedVoice", config.forLanguage(language)); lastPreview.put("reportedVoices", reported);
        lastPreview.put("utterances", parts.size()); lastPreview.put("languageRanges", 0);
        lastPreview.put("rate", config.rate); lastPreview.put("pitch", config.pitch);
        if (!dispatched.accepted) {
            playback.error(currentId,SystemClock.elapsedRealtime()); stop();
            return deny(onDeviceVoiceUnavailable ? "voice-missing" : "engine-error", onDeviceVoiceUnavailable ? 10000 : 2000);
        }
        else watchPlayback();
        return dispatched.accepted;
    }
    JSObject comparePreview(boolean useDefault) {
        SpeechPreferences current = settings();
        lastPreview = new JSObject();
        JSONArray segments = new JSONArray();
        try {
            segments.put(new JSONObject().put("text", "잠시 후 ").put("lang", "ko-KR"));
            segments.put(new JSONObject().put("text", "Lee Street").put("lang", "en-US"));
            segments.put(new JSONObject().put("text", "에서 우회전하세요. 이어서 ").put("lang", "ko-KR"));
            segments.put(new JSONObject().put("text", "Harvard Avenue").put("lang", "en-US"));
            segments.put(new JSONObject().put("text", " 방면으로 좌회전하세요.").put("lang", "ko-KR"));
        } catch (JSONException ignored) { }
        boolean accepted = speak("미리 듣기", "ko-KR", false, segments, current.comparison(useDefault));
        lastPreview.put("accepted", accepted); lastPreview.put("comparison", useDefault ? "default" : "selected");
        lastPreview.put("voiceFallback", voiceFallback);
        return lastPreview;
    }
    void stopForeground() { if (!backgroundOwner && !transientLoss) stop(); }
    void stop() {
        main.removeCallbacks(resumeOwner);
        playback.cancel("cancelled",SystemClock.elapsedRealtime());main.removeCallbacks(playbackWatchdog);
        spokenTurnKey="";currentId="";currentGroup="";if(tts!=null)tts.stop();release();
    }
    private void release() {
        transientLoss = false;
        if (audio == null) return;
        if (Build.VERSION.SDK_INT >= 26 && focus != null) audio.abandonAudioFocusRequest(focus);
        else audio.abandonAudioFocus(this);
    }
    @Override public void onAudioFocusChange(int change) {
        if (android.os.Looper.myLooper() != main.getLooper()) {
            main.post(() -> onAudioFocusChange(change));
            return;
        }
        if (change < 0) {
            playback.cancel("audio-focus-lost",SystemClock.elapsedRealtime());
            if (change == AudioManager.AUDIOFOCUS_LOSS) {
                stop();
                deny("focus", 2000);
                main.postDelayed(resumeOwner, 2000);
                return;
            }
            // Keep the focus callback but discard the interrupted utterance.
            transientLoss = true;
            main.removeCallbacks(playbackWatchdog);
            spokenTurnKey="";currentId="";currentGroup="";
            if(tts!=null)tts.stop();
            deny("focus-transient", 2000);
        }
        if (change == AudioManager.AUDIOFOCUS_GAIN && transientLoss) {
            transientLoss=false;
            deniedUntil=0;
            denial="";
            release();
            resumeOwner.run();
        }
    }
}
