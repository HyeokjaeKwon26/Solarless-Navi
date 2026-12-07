const descriptions = [
    ['검색 결과에서 도시와 주소를 확인한 다음 지도에서 도착 지점을 조정하세요. 목적지가 없다면 검색창을 아래로 내려 자유 주행을 시작하세요.',
     'Check the city and address, then adjust the destination on the map. Pull the search sheet down to start free drive.'],
    ['예상 주행시간과 강한 눈부심이 이어지는 구간을 함께 확인하세요. 지도 위 두 선은 서로 다른 경로입니다.',
     'Compare drive times and stretches of strong glare. The two lines on the map trace different routes.'],
    ['출발 시간을 바꾸면 해를 마주 보는 시간이 얼마나 달라지는지 확인하세요. 막대가 낮을수록 예상 눈부심 시간이 짧습니다.',
     'Compare different departure times. A shorter bar means less time facing strong glare.'],
    ['도로번호와 이름을 따로 보여줍니다. 이 예시에서는 Clarendon Street로 우회전한 다음 MA 9로 한 번 더 우회전합니다.',
     'See the route number and street name separately. Here, turn right onto Clarendon Street, then right again onto MA 9.'],
    ['앞의 교차로를 위성사진으로 본 모습입니다. 기울인 사진 위에 주행 경로와 다음 회전 방향을 표시합니다.',
     'See the same intersection with the route and upcoming turns overlaid on tilted satellite imagery.'],
    ['분홍 점선이 대안입니다. ‘변경’을 눌러야 경로가 바뀝니다. ‘유지’를 누르거나 25초가 지나면 원래 경로를 따라갑니다.',
     'Pink dashes mark the alternative. Only Switch changes the route. Keep or 25 seconds without a response leaves guidance unchanged.']
];
const buttons = [...document.querySelectorAll('[data-file]')];
const example = document.querySelector('#example');
const language = document.querySelector('#language');
const words = [...document.querySelectorAll('[data-en]')].map(el => [el, el.textContent]);
const title = document.title;
const phone = document.querySelector('.phone');
const alt = phone.alt;
let en = new URLSearchParams(location.search).get('lang') === 'en';
let active = 1;
function select(index) {
    active = index;
    buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === index)));
    const button = buttons[index];
    const name = button.querySelector('b').textContent;
    const path = 'screenshots/' + button.dataset.file + '.png';
    example.querySelector('a').href = path;
    example.querySelector('img').src = path;
    example.querySelector('img').alt = name;
    example.querySelector('strong').textContent = name;
    example.querySelector('p').textContent = descriptions[index][Number(en)];
}
function translate() {
    document.documentElement.lang = en ? 'en' : 'ko';
    document.title = en ? 'SolarLess Navi · Sun-aware Android navigation' : title;
    language.textContent = en ? 'KO' : 'EN';
    language.setAttribute('aria-label', en ? '한국어' : 'English');
    phone.alt = en ? phone.dataset.alt : alt;
    for (const [el, ko] of words) el.textContent = en ? el.dataset.en : ko;
    select(active);
}
buttons.forEach((button, index) => button.addEventListener('click', () => select(index)));
language.addEventListener('click', () => {
    en = !en;
    const url = new URL(location.href);
    if (en) url.searchParams.set('lang', 'en');
    else url.searchParams.delete('lang');
    history.replaceState(null, '', url);
    translate();
});
translate();
