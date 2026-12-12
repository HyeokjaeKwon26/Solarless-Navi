// Coordinates in metres, relative to a northbound split. The selected road runs straight.
module.exports = function motion(api, { angle, speed = 10, drift = 0, bend = 0, step = 1000, useHeading = true }) {
    const {state, guidance, junction} = api;
    const rad = Math.PI / 180;
    const point = (x, y) => [-71 + x / (111195 * Math.cos(42 * rad)), 42 + y / 111195];
    const location = point(0, 0);
    const arm = (360 + angle) % 360;
    const bearings = [0, arm, 180].sort((a, b) => a - b);
    const intersection = {location, bearings, entry:bearings.map(b => b !== 180), in:bearings.indexOf(180), out:0};
    const end = point(0, 1500);
    const route = {analyzed:{coordinates:[point(0,-120), location, end]}, maneuvers:[
        {location, type:'fork', modifier:'straight', junction:intersection}, {type:'arrive', location:end}
    ]};
    const model = guidance.model(route);
    let pass = null, evidence = {}, previous = {}, x = 0, y = 0;
    const stride = speed * step / 1000;
    for (let t = -Math.floor(90 / stride); t * step <= 50000; t++) {
        const distance = t * stride;
        const course = t <= 0 || drift ? 0 : angle + Math.sign(angle) * bend * Math.min(1, distance / 50);
        if (t > 0) {
            x += stride * Math.sin(course * rad);
            y += stride * Math.cos(course * rad);
        }
        const [lng, lat] = point(t > 0 && drift ? Math.sign(angle) * drift : x, t < 0 ? distance : y);
        const fix = {lat, lng, speedKmh:speed * 3.6, accuracy:10, timestamp:100000 + t * step,
            heading:useHeading ? (360 + course) % 360 : null};
        const candidate = guidance.match(route, fix, previous.snap);
        const {result, pending, recovering} = guidance.confirmMatch(candidate, fix, previous);
        previous = {snap:result.isSnapped ? result : previous.snap, result, pending, recovering};
        const next = guidance.next(route, result);
        const choice = next?.distanceFromCar <= 65 ? junction.choice(model, next) : null;
        const distanceMeters = Math.abs(lng + 71) * 111195 * Math.cos(lat * rad);
        const uncertain = ['ambiguous','reacquiring','motion-conflict'].includes(result.reason);
        pass = state.observeFork(pass, choice, {...fix, distanceMeters, matched:result.isSnapped, uncertain,
            followsRouteCourse:result.followsRouteCourse});
        evidence = state.evaluateOffRoute(evidence, {...fix, distanceMeters, uncertain, forkConfirmed:pass?.confirmed});
        if (evidence.shouldReroute) return t * step / 1000;
    }
    return null;
};
