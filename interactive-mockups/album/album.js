const lizaPhoto = {url: '../friends-form/example-photo.jpg'};
const cakePhoto = {url: 'assets/cake.jpg'};
const trainPhoto = {url: 'assets/train.jpg'};
const demoStories = [
  {
    id: 'liza', sender: 'Лизы', recipient: 'Ольчику', title: 'До первого автобуса',
    message: 'Ольчик, помнишь, мы пропустили последний автобус? Ты дала мне левый наушник, и мы устроили концерт на остановке. Ты пела за солиста, я — за синтезатор. С тех пор на первых нотах я слышу твой смех. С днём рождения, родная!',
    photos: [lizaPhoto, trainPhoto, cakePhoto],
    audio: {kind: 'song', title: 'Heavy Wave', artist: 'Motorama', url: 'https://mmmotoramaaa.bandcamp.com/track/heavy-wave-2'},
  },
  {
    id: 'masha', sender: 'Маши', recipient: 'Ольчику', title: 'Торт на двоих', listTitle: 'Торт\nна двоих',
    message: 'Ольчик, на нашем первом торте крем поплыл раньше, чем мы зажгли свечку. Ты принесла две вилки и сказала, что тарелки только всё усложнят. На кухне до сих пор стоит та кривая формочка. Приезжай печь второй. С днём рождения!',
    photo: cakePhoto,
    audio: {kind: 'voice', duration: 18, url: 'assets/masha.m4a'},
  },
  {
    id: 'kolya', sender: 'Коли', recipient: 'Ольчику', title: 'Первый поезд к морю',
    message: 'Ты разбудила меня за одну остановку до моря и сунула в руку тёплый персик. Я так и не узнал, где ты его купила в шесть утра. Ольчик, с днём рождения! Давай следующим летом снова поедем в этом вагоне, у самого окна.',
    photo: trainPhoto,
    audio: {kind: 'song', title: 'Alps', artist: 'Motorama', url: 'https://mmmotoramaaa.bandcamp.com/track/alps'},
  },
];

const cover = document.getElementById('cover');
const contents = document.getElementById('stories');
const detail = document.getElementById('detail');
const storyList = document.getElementById('story-list');
const rowTemplate = document.getElementById('story-row');
const localAlbum = location.protocol !== 'file:' && location.pathname === '/album';
let albumStories = [];
let listPosition;

function storyRow(story, index) {
  const row = rowTemplate.content.firstElementChild.cloneNode(true);
  row.querySelector('a').href = '#story/' + story.id;
  const sender = row.querySelector('.sender');
  sender.textContent = senderSignature(story.sender);
  sender.hidden = !sender.textContent;
  row.querySelector('.title').textContent = story.listTitle || story.title?.trim() || 'История ' + (index + 1);
  const audio = story.audio;
  if (!audio) return row;
  row.querySelector('.audio-label').textContent = audio.kind === 'voice'
    ? 'Голосовушка · ' + formatDuration(audio.duration)
    : ['Песня', songTitle(audio)].filter(Boolean).join(' · ');
  return row;
}

function showPage() {
  const match = location.hash.match(/^#story\/(.+)$/);
  const onCover = !match && location.hash !== '#stories';
  if (localAlbum && !onCover && !cover.hidden) loadStories();
  const index = match ? albumStories.findIndex(story => story.id === match[1]) : -1;
  const page = onCover ? cover : index >= 0 ? detail : contents;
  const restore = page === contents && !detail.hidden && listPosition;
  if (page === detail && !contents.hidden) {
    listPosition = {top: window.scrollY, link: storyList.children[index].querySelector('a')};
  }
  for (const section of [cover, contents, detail]) section.hidden = section !== page;
  if (page === detail) {
    renderCard(albumStories[index], index);
  } else {
    stopCard();
    listPosition = null;
    if (page === contents) albumPhotos.preload(albumStories, storyList.children);
  }
  (restore?.link || page).focus({preventScroll: true});
  window.scrollTo(0, restore?.top || 0);
}

function setStories(records) {
  const stories = records.length ? records : demoStories;
  storyList.replaceChildren(...stories.map(storyRow));
  albumStories = stories;
  showPage();
}

async function loadStories() {
  albumStories = [];
  const item = document.createElement('li');
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  status.textContent = 'Загружаем истории…';
  item.append(status);
  storyList.replaceChildren(item);
  try {
    const response = await fetch('/api/stories');
    if (!response.ok) throw new Error('Album unavailable');
    const records = await response.json();
    if (!Array.isArray(records)) throw new Error('Unexpected story list');
    if (item.isConnected && !contents.hidden) setStories(records);
  } catch {
    status.textContent = 'Не удалось загрузить истории. ';
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'secondary';
    retry.textContent = 'Попробовать ещё раз';
    retry.onclick = loadStories;
    status.append(retry);
  }
}

history.scrollRestoration = 'manual';
window.addEventListener('pointerdown', () => detail.classList.add('pointer-focus'));
window.addEventListener('keydown', event => {
  if (['Tab', 'Enter', ' '].includes(event.key)) detail.classList.remove('pointer-focus');
});
window.addEventListener('hashchange', showPage);
if (localAlbum) showPage();
else setStories(demoStories);
