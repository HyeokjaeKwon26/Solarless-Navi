// Run with node tools/check-search-typos.cjs. All names, branches and coordinates
// are synthetic. This checks ranking when the answer exists in local candidates.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const window = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../js/geocoder.js'), 'utf8'), {window});

const cases = [
    ['Golden Lantern', 'Salem', 'Maple Street', '01970'],
    ['Harbor Market', 'Watertown', 'Broadway Avenue', '02472'],
    ['Silver Library', 'Somerville', 'Highland Avenue', '02143'],
    ['Central Bakery', 'Brookline', 'Beacon Street', '02446'],
    ['Bayside Pharmacy', 'Quincy', 'Hancock Street', '02169'],
    ['Greenwood Dental', 'Arlington', 'Massachusetts Avenue', '02474'],
    ['Sunrise Coffee', 'Cambridge', 'Harvard Street', '02138'],
    ['Bright Dental', 'Newton', 'Washington Street', '02458'],
    ['Riverside School', 'Waltham', 'Winter Street', '02451'],
    ['Village Theater', 'Belmont', 'Concord Avenue', '02478']
];
const origin = {lat:42.36, lng:-71.07};
// Each correct branch competes against a closer one in a different city.
const places = cases.flatMap(([name, city, road, zip], i) => [city, 'Boston'].map((town, j) => ({
    shortTitle:name, displayName:[name, (130+i)+' '+road, town, 'MA', j?'02111':zip].join(', '),
    lat:j?42.36:42.4+i*.01, lng:-71.07+i*.001, road, houseNumber:String(130+i), saved:'recent'
})));

function* variations(word) {
    const s = word.toLowerCase();
    for (let i=0; i<s.length; i++) {
        const left = s.slice(0,i), right = s.slice(i+1);
        if (right && s[i] !== right[0]) yield ['transpose', left+right[0]+s[i]+right.slice(1)];
        yield ['delete', left+right];
        yield ['insert', left+'z'+s[i]+right];
        yield ['replace', left+'z'+right];
    }
}

const counts = {};
function check(group, query, target) {
    const hits = window.Geocoder.instantPlaces(query, origin, places);
    if (target) {
        assert.equal(hits[0]?.displayName, target.displayName, query);
        assert.ok(hits[0].correction, 'Missing spelling warning for '+query);
    } else {
        assert.equal(hits.length, 0, 'Unexpected match for '+query);
    }
    counts[group] = (counts[group] || 0) + 1;
}

function changeDigit(value, i) {
    const digits = String(value).split('');
    digits[i] = (Number(digits[i])+1)%10;
    return digits.join('');
}

for (const [i,[name, city, road, zip]] of cases.entries()) {
    const [first, last] = name.split(' '), target = places[i*2];
    const [street, suffix] = road.split(' '), number = target.houseNumber;
    for (const [type, word] of variations(last)) check('name-'+type, [first,word,city].join(' '), target);
    for (const [type, word] of variations(street)) check('street-'+type, [number,word,suffix,city,zip].join(' '), target);
    for (let j=0; j<zip.length; j++) check('zip-guard', [number,road,city,changeDigit(zip,j)].join(' '));
    for (let j=0; j<number.length; j++) check('house-guard', [changeDigit(number,j),road,city,zip].join(' '));
}
console.table(counts);
