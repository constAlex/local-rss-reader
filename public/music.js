const $ = (id) => document.getElementById(id);
const STORE = 'music';
const SAVE_EVERY_S = 5;

const audio = new Audio();
audio.preload = 'none';

let episodes = [];
let current = null;
let resumeAt = 0;
let savedAt = 0;

const recall = () => {
  try {
    return JSON.parse(localStorage.getItem(STORE)) ?? {};
  } catch {
    return {};
  }
};
const remember = (change) => localStorage.setItem(STORE, JSON.stringify({ ...recall(), ...change }));

function clock(seconds) {
  const s = Math.floor(seconds);
  const parts = [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60];
  if (parts[0] === 0) parts.shift();
  return parts.map((n, i) => (i ? String(n).padStart(2, '0') : n)).join(':');
}

function status(message = '') {
  $('music-status').textContent = message;
  $('music-status').hidden = !message;
}

function renderTime() {
  const time = audio.currentTime || resumeAt;
  const known = Number.isFinite(audio.duration);
  $('music-seek').disabled = !known;
  $('music-seek').max = known ? audio.duration : 1;
  $('music-seek').value = known ? time : 0;
  $('music-seek').setAttribute('aria-valuetext', clock(time));
  $('music-time').textContent = known ? `${clock(time)} / ${clock(audio.duration)}` : time ? clock(time) : '';
}

function renderPlaying() {
  $('music-play').textContent = audio.paused ? 'Play' : 'Pause';
}

function select(episode, at = 0) {
  current = episode;
  resumeAt = at;
  audio.src = episode.audio;
  $('music-episode').value = String(episodes.indexOf(episode));
  $('music-page').href = episode.page;
  $('music-page').hidden = false;
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: episode.title, artist: 'Music For Programming' });
  }
  remember({ audio: episode.audio, time: at });
  status();
  renderTime();
}

async function play() {
  status('Loading…');
  try {
    await audio.play();
  } catch (err) {
    // AbortError only means another mix was picked before this one started.
    if (err.name !== 'AbortError') status('This mix could not be played.');
  }
}

function start(episode) {
  if (!episode) return;
  select(episode);
  play();
}

function random() {
  const others = episodes.filter((episode) => episode !== current);
  start(others[Math.floor(Math.random() * others.length)]);
}

export function toggleMusic() {
  if (!episodes.length) load();
  else if (!audio.paused) audio.pause();
  else if (current) play();
  else start(episodes[0]);
}

audio.addEventListener('loadedmetadata', () => {
  if (resumeAt) audio.currentTime = resumeAt;
  resumeAt = 0;
  renderTime();
});
audio.addEventListener('timeupdate', () => {
  renderTime();
  if (!audio.paused && Math.abs(audio.currentTime - savedAt) > SAVE_EVERY_S) {
    savedAt = audio.currentTime;
    remember({ time: savedAt });
  }
});
audio.addEventListener('play', renderPlaying);
audio.addEventListener('playing', () => status());
audio.addEventListener('waiting', () => status('Loading…'));
audio.addEventListener('pause', () => {
  renderPlaying();
  status();
  if (audio.currentTime) remember({ time: audio.currentTime });
});
audio.addEventListener('ended', random);
audio.addEventListener('error', () => {
  renderPlaying();
  status('This mix could not be played.');
});

$('music-play').onclick = toggleMusic;
$('music-latest').onclick = () => start(episodes[0]);
$('music-random').onclick = random;
$('music-episode').onchange = (event) => start(episodes[Number(event.target.value)]);
$('music-seek').oninput = (event) => (audio.currentTime = Number(event.target.value));
$('music-volume').oninput = (event) => {
  audio.volume = Number(event.target.value);
  remember({ volume: audio.volume });
};

async function load() {
  status('Loading…');
  try {
    const res = await fetch('/api/music');
    const data = await res.json();
    if (!res.ok || !data.length) throw new Error();
    episodes = data;
  } catch {
    status('Music is unavailable. Press Play to try again.');
    return;
  }
  $('music-episode').append(...episodes.map((episode, i) => new Option(episode.title, String(i))));
  for (const id of ['music-episode', 'music-latest', 'music-random']) $(id).disabled = false;
  status();
  const { audio: last, time } = recall();
  const episode = episodes.find((e) => e.audio === last);
  if (episode) select(episode, time);
}

audio.volume = recall().volume ?? 0.7;
$('music-volume').value = audio.volume;
load();
