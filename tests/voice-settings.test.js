const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const settings=require('../js/voice-settings');
test('voice settings bound invalid values and retain language-specific stable IDs',()=>{
    assert.deepEqual(settings.normalize(null),{koVoice:'',enVoice:'',rate:1,pitch:1,unifiedVoice:true});
    assert.deepEqual(settings.normalize({koVoice:'engine:ko',enVoice:'engine:en',rate:9,pitch:-2}),{koVoice:'engine:ko',enVoice:'engine:en',rate:1.5,pitch:.75,unifiedVoice:true});
    assert.equal(settings.normalize({unifiedVoice:false}).unifiedVoice,true);
    assert.equal(settings.normalize({unifiedVoice:'false'}).unifiedVoice,true);
    assert.equal(settings.normalize({rate:NaN,pitch:Infinity}).rate,1);
    assert.equal(settings.normalize({rate:'0.7',pitch:Infinity}).pitch,1);
    const voices=[{id:'engine:en',lang:'en-GB'},{id:'engine:ko',lang:'ko-KR'}],config={koVoice:'engine:ko',enVoice:'engine:en'};
    assert.equal(settings.selected(config,'en-US',voices).id,'engine:en');
    assert.equal(settings.selected(config,'ko-KR',voices).id,'engine:ko');
    assert.equal(settings.selected({...config,enVoice:'engine:ko'},'en-US',voices),null);
    assert.equal(settings.selected(config,'en-US',voices.slice(1)),null);
});
test('English previews use the English voice and Korean guidance keeps its speaker with legacy settings',async()=>{
    const voices=[{voiceURI:'ko2',lang:'ko-KR'},{voiceURI:'en2',lang:'en-GB'}],spoken=[];
    const root={navigator:{language:'ko-KR'},console,Date,SpeechSynthesisUtterance:function(text){this.text=text;},
        VoiceSettings:{get:()=>({koVoice:'web:ko2',enVoice:'web:en2',rate:.8,pitch:1.2,unifiedVoice:false})},
        NavigationGuidance:require('../js/navigation-guidance'),
        speechSynthesis:{getVoices:()=>voices,cancel(){},resume(){},speak:v=>spoken.push(v)}};
    root.window=root;vm.createContext(root);vm.runInContext(fs.readFileSync('js/tts-voice.js','utf8'),root);
    assert.equal(await root.TTSVoice.previewLanguage('en-US'),true);
    assert.equal(root.TTSVoice.getLanguage(),'ko-KR');assert.equal(spoken[0].voice.voiceURI,'en2');
    spoken.length=0;await root.TTSVoice.preview();
    assert.deepEqual(spoken.map(v=>v.voice.voiceURI),['ko2']);
    assert.ok(spoken.every(v=>v.rate===.8&&v.pitch===1.2));
    root.TTSVoice.toggleMute();assert.equal(await root.TTSVoice.previewLanguage('ko-KR'),false);
});

test('unified mixed Korean guidance keeps the selected voice and expanded English roads',async()=>{
    const voices=[{voiceURI:'ko2',lang:'ko-KR'},{voiceURI:'en2',lang:'en-US'}],spoken=[];
    let config={koVoice:'web:ko2',enVoice:'web:en2',rate:.8,pitch:1.2,unifiedVoice:true};
    const root={navigator:{language:'ko-KR'},console,Date,SpeechSynthesisUtterance:function(text){this.text=text;},
        VoiceSettings:{get:()=>config},NavigationGuidance:require('../js/navigation-guidance'),
        speechSynthesis:{getVoices:()=>voices,cancel(){},resume(){},speak:v=>spoken.push(v)}};
    root.window=root;vm.createContext(root);vm.runInContext(fs.readFileSync('js/tts-voice.js','utf8'),root);
    await root.TTSVoice.preview();
    assert.equal(spoken.length,1);assert.equal(spoken[0].voice.voiceURI,'ko2');
    assert.match(spoken[0].text,/Lee Street/);assert.match(spoken[0].text,/Harvard Avenue/);
    assert.equal(spoken[0].lang,'ko-KR');assert.equal(spoken[0].rate,.8);assert.equal(spoken[0].pitch,1.2);
    spoken.length=0;config={...config,unifiedVoice:false};await root.TTSVoice.preview();
    assert.deepEqual(spoken.map(v=>v.voice.voiceURI),['ko2']);
    spoken.length=0;config={...config,unifiedVoice:true};await root.TTSVoice.previewLanguage('en-US');
    assert.equal(spoken.length,1);assert.equal(spoken[0].voice.voiceURI,'en2');
});

test('web speech never uses network defaults and does not queue half a mixed instruction',async()=>{
    const spoken=[];let voices=[{voiceURI:'cloud-ko',lang:'ko-KR',localService:false},{voiceURI:'local-ko',lang:'ko-KR',localService:true},{voiceURI:'cloud-en',lang:'en-US',localService:false}];
    let config={koVoice:'web:cloud-ko',enVoice:'web:cloud-en',rate:1,pitch:1,unifiedVoice:true};
    const root={navigator:{language:'ko-KR'},console,Date,SpeechSynthesisUtterance:function(text){this.text=text;},
        VoiceSettings:{get:()=>config},NavigationGuidance:require('../js/navigation-guidance'),
        speechSynthesis:{getVoices:()=>voices,cancel(){},resume(){},speak:v=>spoken.push(v)}};
    root.window=root;vm.createContext(root);vm.runInContext(fs.readFileSync('js/tts-voice.js','utf8'),root);
    assert.equal(await root.TTSVoice.preview(),true);assert.equal(spoken.length,1);assert.equal(spoken[0].voice.voiceURI,'local-ko');
    spoken.length=0;config={...config,unifiedVoice:false};assert.equal(await root.TTSVoice.preview(),true);assert.deepEqual(spoken.map(v=>v.voice.voiceURI),['local-ko']);
    spoken.length=0;
    voices=voices.filter(v=>!v.localService);config={...config,unifiedVoice:true};assert.equal(await root.TTSVoice.preview(),false);assert.equal(spoken.length,0);
});
test('legacy native fallback selects an installed voice by catalogue index',async()=>{
    const spoken=[],voices=[{voiceURI:'cloud',lang:'ko-KR',localService:false},{voiceURI:'local',lang:'ko-KR',localService:true}];
    const root={navigator:{language:'ko-KR'},console,Date,NavigationGuidance:require('../js/navigation-guidance'),
        VoiceSettings:{get:()=>({rate:1,pitch:1,unifiedVoice:true,koVoice:'',enVoice:''})},
        Capacitor:{Plugins:{TextToSpeech:{stop:async()=>{},getSupportedVoices:async()=>({voices}),speak:async v=>spoken.push(v)}}}};
    root.window=root;vm.createContext(root);vm.runInContext(fs.readFileSync('js/tts-voice.js','utf8'),root);
    assert.equal(await root.TTSVoice.preview(),true);assert.equal(spoken.length,1);assert.equal(spoken[0].voice,1);
});

test('known road abbreviations expand Av without changing Saint or Doctor names',()=>{
    const guidance=require('../js/navigation-guidance');
    const parts=guidance.speechSegments('잠시 후 Harvard Av. 방면으로 우회전','ko-KR',['Harvard Av.']);
    assert.equal(parts.find(p=>p.lang==='en-US').text,'Harvard Avenue');
    const saint=guidance.speechSegments('St. Louis Rd.에서 좌회전','ko-KR',['St. Louis Rd.']);
    assert.equal(saint.find(p=>p.lang==='en-US').text,'St. Louis Road');
});
