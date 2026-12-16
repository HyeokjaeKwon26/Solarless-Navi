(function (root) {
    'use strict';
    let identity = null, pending = null, generation = 0, revision = 0;
    let identityPresentation = '', pendingPresentation = '';
    let blockedRoute = null, recovering = false;
    const nextRevision = () => (revision = Math.max(revision + 1, Date.now() * 1000));
    const plugin = () => root.Capacitor?.Plugins?.Pip;
    function sync(route, options = {}) {
        if (!route || recovering || route === blockedRoute || !plugin()?.setGuidanceRoute) return;
        try{root.ServiceHealth?.shared.check('native-guidance');}catch{return;}
        const language = root.TTSVoice.getLanguage();
        const unitSystem = root.NavigationUnits.system();
        const muted = root.TTSVoice.isMuted();
        const presentation = JSON.stringify([language, unitSystem, muted, !!options.stopped, options.destination, options.avoidTolls, options.mode, options.budget, options.analysisAt, root.RoadPack?.graph?.pack?.savedAt || 0]);
        if ((identity === route && identityPresentation === presentation) || (pending === route && pendingPresentation === presentation)) return;
        const token = ++generation;
        pending = route; pendingPresentation = presentation;
        const model = root.NavigationGuidance.model(route);
        const turns = model.maneuvers.map((m, index) => {
            const evidence=root.JunctionPreview?.cuesFor(model,m,root.RoadPack?.graph);
            const make=turn=>root.NavigationGuidance.voiceCue(turn,language,root.TTSVoice.getManeuverText,turn===m?evidence:undefined);
            const names=turn=>[turn.name,turn.ref,turn.destinations];
            const plan=make(m);
            const parts=(text,turn)=>root.NavigationGuidance.speechSegments(text,language,names(turn));
            const expanded=(text,turn)=>text&&parts(text,turn).map(p=>p.text).join('');
            const next=model.maneuvers[index+1];
            let following=null;
            if(next&&next.type!=='arrive'){
                const {basic:text,short}=make(next);
                following={short,distanceAfter:Math.max(0,next.progressMeters-m.progressMeters),text:expanded(text,next),segments:parts(text,next)};
            }
            return {type:m.type,modifier:m.modifier,short:plan.short,
                priorGap:index&&model.maneuvers[index-1].type!=='depart'?m.progressMeters-model.maneuvers[index-1].progressMeters:null,
                progressMeters:m.progressMeters,text:expanded(plan.basic,m),segments:parts(plan.basic,m),
                prepare:expanded(plan.prepare,m),pass:expanded(plan.pass,m),passGap:plan.passGap,lane:plan.lane,following,
                complex:root.NavigationGuidance.complexTurn({...m,following}),branch:root.JunctionPreview?.choice(model,m)};
        });
        plugin().setGuidanceRoute({ route: { revision: nextRevision(), coordinates: model.coordinates, turns, language, unitSystem, muted, stopped:!!options.stopped,
            controls:(root.RoadControls?.onRoute(route)||[]).filter(c=>['stop','signal','all','yield'].includes(c.kind)).slice(0,2000).map(c=>c.at),
            destination: options.destination || model.coordinates.at(-1), avoidTolls: options.avoidTolls === true,
            preference: root.RecoveryPreference?.snapshot(options.candidates||[route],options.mode,options.budget,Date.now(),options.analysisAt) || null,
            nearbyRoads: root.NearbyRoads?.nativeSnapshot(root.RoadPack?.graph) || null } })
            .then(() => { if (generation === token) { identity = route; identityPresentation = presentation; root.ServiceHealth?.shared.success('native-guidance'); } })
            .catch(() => { if(generation===token)root.ServiceHealth?.shared.failure('native-guidance',0); })
            .finally(() => { if (generation === token && pending === route) pending = null; });
    }
    function clear(force = false) {
        if (!force && !identity && !pending && !blockedRoute) return;
        generation++; identity = null; pending = null; blockedRoute = null;
        if (plugin()?.clearGuidanceRoute) plugin().clearGuidanceRoute({ revision: nextRevision() }).catch(() => {});
    }
    function invalidate() { generation++; identity = null; pending = null; }
    async function recovery(destination, previousRoute) {
        if (!plugin()?.getGuidanceRecovery || !destination) return null;
        const token=generation; recovering=true;
        let state,timer;
        try { state = await Promise.race([plugin().getGuidanceRecovery(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('RECOVERY_BRIDGE_TIMEOUT')),2000);})]); }
        finally {clearTimeout(timer);recovering=false;}
        if(token!==generation)return null;
        revision = Math.max(revision, Number(state.revision) || 0);
        const target = state.destination;
        if (!state.route || !Array.isArray(target) || root.PublicTraffic.distance(target, [destination.lng,destination.lat]) > 5) return null;
        blockedRoute = previousRoute;
        return state;
    }
    root.NativeNavigation = { sync, clear, invalidate, recovery };
})(window);
