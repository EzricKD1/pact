// Keeps the web version on the phone, so that it opens at once and without a network. dev/site.mts fills it in.
//
// How a new version arrives: the browser itself fetches this file again each time Pact opens, never from
// a cache. When it changed, the new worker first gets all the new version needs, then takes over without
// asking anyone; until then the old one keeps answering, complete. The next page is the new one. Nothing here
// can hold that back: the old worker isn't asked, and one that can't fill its shelf leaves the network to answer.
/* global self, caches */
const { base, build, core, rest, face } = JSON.parse('{"base":"/pact/ios","core":["/pact/ios/_expo/static/js/web/index-233161616d1ec5a965d1c6b4a4b2f490.js","/pact/ios/assets/site/fonts/ArchivoWide-ExtraBold.3c28a7aebb7adee7fc85d6d1a4d8d268.woff2","/pact/ios/assets/site/fonts/ArchivoSemiWide-Bold.4aae0508fc2651a8ac00b74709b49958.woff2","/pact/ios/assets/site/fonts/Geist_400Regular.18676323d6a00c98da2b8c0f4850f9bb.woff2","/pact/ios/assets/site/fonts/Geist_500Medium.64b118f4443ca0570f285d9f5d00110e.woff2","/pact/ios/assets/site/fonts/Geist_600SemiBold.79fa61a374e3d98dfb8f72bb126b5dc6.woff2"],"rest":[],"face":{"id":"9c81d8bf13c1","files":["/pact/ios/face/blaze_face_short_range.tflite","/pact/ios/face/vision.js","/pact/ios/face/vision_wasm_internal.js","/pact/ios/face/vision_wasm_internal.wasm"]},"build":"22dbad74bbdb"}');
const APP = `pact-ios-app-${build}`;
const FACE = `pact-ios-face-${face.id}`;
const PAGE = `${base}/`;

const good = (r) => r.status === 200 && !r.redirected && r.type === "basic";
const look = (path, shelf) => caches.match(path, { ignoreVary: true, cacheName: shelf }).catch(() => undefined);
async function get(path, options) {
  const r = await fetch(path, options);
  if (!good(r)) throw new Error(`${r.status} for ${path}`);
  return r;
}

async function fill() {
  // straight from the site, and only if it is the page this worker was made with
  const page = await get(`${PAGE}?${build}`, { cache: "reload" });
  if (!(await page.clone().text()).includes(`"${build}"`)) throw new Error("The site is changing: next time");
  const shelf = await caches.open(APP);
  // most files are the same from one version to the next: those don't travel again
  // (and a "not found" from before they were all there may still be in the browser's own cache)
  const put = async (path) => shelf.put(path, (await look(path)) ?? (await get(path).catch(() => get(path, { cache: "reload" }))));
  await Promise.all(core.map(put));
  await Promise.all(rest.map((path) => put(path).catch(() => {}))); // a missing one is asked for when it is needed
  await shelf.put(PAGE, page); // last: with the page there, everything is
}

self.addEventListener("install", (e) => {
  self.skipWaiting();
  // a phone without room left does without: better the new version from the network than the old one for ever
  e.waitUntil(fill().catch((error) => (error.name === "QuotaExceededError" ? caches.delete(APP) : Promise.reject(error))));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    (async () => {
      const mine = (await caches.keys()).filter((name) => name.startsWith("pact-ios-") && name !== APP && name !== FACE);
      // the version before stays: a page still open may ask for one of its screens
      const full = [];
      for (const name of mine) if (await look(PAGE, name)) full.push(name);
      for (const name of mine) if (name !== full.at(-1) || !(await look(PAGE, APP))) await caches.delete(name);
      await self.clients.claim();
    })(),
  );
});

// the scanner's files: 4 MB that hardly ever change, so they have a shelf of their own
const coming = new Map();
function bring(path) {
  if (!coming.has(path)) coming.set(path, get(path).then(async (r) => (await caches.open(FACE)).put(path, r)).finally(() => coming.delete(path)));
  return coming.get(path);
}
/** Ahead of time. The first and lightest one tells how fast the network is: on a slow one, the rest can wait for another day. */
async function scanner() {
  for (const path of face.files) {
    if (await look(path, FACE)) continue;
    const t0 = Date.now();
    await bring(path);
    if (Date.now() - t0 > 1000) return;
  }
}
self.addEventListener("message", (e) => {
  if (e.data === "scanner") e.waitUntil(scanner().catch(() => {}));
});

const soon = (ms) => new Promise((done) => setTimeout(done, ms));
/** Any address in the app is this one page. Whatever happens to the shelf, it opens, and the shelf is filled again. */
async function page(e) {
  const kept = await Promise.race([look(PAGE, APP), soon(3000)]);
  if (kept) return kept;
  e.waitUntil(fill().catch(() => {}));
  return fetch(PAGE, { cache: "no-cache" });
}
async function file(e, path, shelf) {
  if (coming.has(path)) await coming.get(path).catch(() => {});
  const kept = await look(path, shelf);
  if (kept) return kept;
  const r = await fetch(e.request);
  if (good(r)) {
    const copy = r.clone();
    e.waitUntil(caches.open(shelf ?? APP).then((s) => s.put(path, copy)).catch(() => {}));
  }
  return r;
}

self.addEventListener("fetch", (e) => {
  const { method, mode, headers, url } = e.request;
  const { origin, pathname } = new URL(url);
  // the rest is none of our business: the server's answers, videos asked for piece by piece, other pages
  if (method !== "GET" || origin !== self.location.origin || !pathname.startsWith(PAGE) || headers.has("range")) return;
  if (mode === "navigate") {
    if (!/\.\w+$/.test(pathname)) e.respondWith(page(e));
  } else if (pathname.startsWith(`${base}/_expo/`) || pathname.startsWith(`${base}/assets/`)) e.respondWith(file(e, pathname));
  else if (face.files.includes(pathname)) e.respondWith(file(e, pathname, FACE));
});
