'use strict';
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { gzipSync } = require('node:zlib');
const playwright = require('playwright');
const root = path.resolve(__dirname, '../..');
const generated = process.env.FRONTEND_FIXTURES || path.join(__dirname, '.generated');
const artifacts = path.join(__dirname, 'artifacts');

const engines = (process.env.FRONTEND_BROWSERS || 'chromium,firefox').split(',');
const browsers = {};
const openContexts = new Set();
const accountProfile = require('node:crypto').createHmac('sha256', 'frontend-fixtures').update('browser-profile:v2:viewer@example.test').digest('hex');
fs.mkdirSync(artifacts, { recursive: true });
const queue = JSON.parse(fs.readFileSync(path.join(generated, 'queue.json')));

for (const engine of engines) {
    test(`${engine}: view counts stay visible across cards, history, clips and dynamic queues`, async () => {
        for (const [fixture, width] of [['view-counts-cards', 1440], ['view-counts-thin', 1280], ['view-counts-rtl', 1280]]) {
            const {page, context, errors, requests} = await pageFor(engine, {fixture, width, javascript: false});
            const countText = /(?: views| watching|مشاهدة)$/;
            const counts = page.locator('.media-item .media-meta > span').filter({hasText:countText});
            assert.equal(await counts.count(), 3);
            if (fixture !== 'view-counts-rtl') {
                assert.deepEqual(await counts.allTextContents(), ['106M views', '0 views', '12 watching']);
            } else assert.deepEqual(await counts.allTextContents(), ['106M مشاهدة', 'لا يوجد مشاهدة', '12 watching']);
            assert.equal(await page.locator('.media-item').nth(3).locator('.media-meta > span').filter({hasText:countText}).count(), 0);
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
            assert.ok(!requests.some(url => /^\/api\/v1\/videos\//.test(url)));
            assert.deepEqual(errors, []);
            await page.screenshot({path: path.join(artifacts, `${engine}-${fixture}.png`), fullPage: true});
            await context.close();
        }
        for (const fixture of ['view-counts-history', 'view-counts-clips']) {
            const {page, context, errors} = await pageFor(engine, {fixture, width: 1280, javascript: false});
            const counts = (await page.locator('.media-meta > span, p.media-meta').allTextContents()).flatMap(text => text.match(/\d+(?:\.\d+)?[KMB]? (?:views|watching)/g) || []);
            assert.deepEqual(counts, fixture === 'view-counts-history' ? ['1.2K views', '0 views'] : ['1.2K views']);
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
            assert.deepEqual(errors, []);
            await context.close();
        }
        const watch = await pageFor(engine, {fixture: 'view-counts-watch', width: 1280, javascript: false});
        assert.equal(await watch.page.locator('#views').textContent(), '12 watching');
        assert.match(await watch.page.locator('.recommendation').nth(0).textContent(), /0 views/);
        assert.match(await watch.page.locator('.recommendation').nth(1).textContent(), /1\.2K watching/);
        assert.doesNotMatch(await watch.page.locator('.recommendation').nth(2).textContent(), /\d+(?:\.\d+)?K? (?:views|watching)/);
        assert.deepEqual(watch.errors, []);
        await watch.context.close();
        const countedQueue = JSON.parse(fs.readFileSync(path.join(generated, 'view-counts-queue.json')));
        const {page, context, errors} = await pageFor(engine, {fixture: 'watch-dark', width: 1280, queue: countedQueue});
        await page.waitForFunction(() => document.querySelectorAll('.queue-row').length === 4);
        const queueText = await page.locator('.queue-meta').allTextContents();
        assert.equal(queueText.filter(text => text.includes('1.2K views')).length, 2);
        assert.equal(queueText.filter(text => text.includes('0 views')).length, 1);
        assert.ok(!queueText[3].includes('views'));
        const rows = page.locator('.queue-row');
        assert.equal(await rows.nth(0).locator('.queue-meta time').getAttribute('datetime'), '2020-01-02');
        assert.equal(await rows.nth(2).locator('.queue-meta time').count(), 0);
        assert.equal(await rows.nth(3).locator('.queue-meta time').getAttribute('datetime'), '2020-01-02');
        assert.deepEqual(errors, []);
        await context.close();
    });
}

async function assertQuietAiThumbnails(page, count, selector = '.ai-thumbnail') {
    assert.equal(await page.locator(selector).count(), count);
    const warnings = await page.locator(selector).evaluateAll(elements => elements.map(el => {
        const style = getComputedStyle(el);
        const box = el.getBoundingClientRect();
        const card = el.closest('.media-item, .recommendation');
        const overlays = card ? Array.from(card.querySelectorAll('.length, .playlist-position, .top-left-overlay button')) : [];
        const uncovered = Array.from(el.children).every(child => {
            const text = child.getBoundingClientRect();
            return overlays.every(overlay => {
                const badge = overlay.getBoundingClientRect();
                return badge.width === 0 || badge.height === 0 || text.right <= badge.left || text.left >= badge.right || text.bottom <= badge.top || text.top >= badge.bottom;
            });
        });
        return {
            background: style.backgroundColor, color: style.color,
            weights: [style.fontWeight, ...Array.from(el.children, child => getComputedStyle(child).fontWeight)],
            label: el.getAttribute('aria-label'), role: el.getAttribute('role'), uncovered,
            fits: el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1 &&
                Array.from(el.children).every(child => {
                    const text = child.getBoundingClientRect();
                    return text.left >= box.left - 1 && text.right <= box.right + 1 && text.top >= box.top - 1 && text.bottom <= box.bottom + 1;
                })
        };
    }));
    for (const warning of warnings) {
        assert.equal(warning.background, 'rgb(32, 35, 38)');
        assert.equal(warning.color, 'rgb(133, 140, 147)');
        assert.ok(warning.weights.every(weight => weight === '400'));
        assert.equal(warning.role, 'img');
        assert.match(warning.label, /(?:Likely|Possibly) AI-generated · AiSList (?:Blocklist|Warnlist)/);
        assert.equal(warning.fits, true, JSON.stringify(warning));
        assert.equal(warning.uncovered, true, JSON.stringify(warning));
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
}

for (const engine of engines) {
    test(`${engine}: original titles remain literal in watch, embed and custom clips`, async () => {
        const original = '原題 <日本語> & café';
        for (const fixture of ['original-title-watch', 'original-title-embed', 'original-title-clip']) {
            const {page, context, errors, requests} = await pageFor(engine, {fixture, javascript: false, width: fixture.includes('embed') ? 390 : 1280});
            const data = JSON.parse(await page.locator('#player_data').textContent());
            if (fixture !== 'original-title-clip') {
                assert.equal(data.title, original);
                assert.equal(await page.title(), original + ' - Invidious');
            } else {
                assert.notEqual(await page.locator('h1').textContent(), original);
                assert.equal(data.title, await page.locator('h1').textContent());
            }
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
            assert.ok(!requests.some(url => /oembed/.test(url)));
            assert.deepEqual(errors, []);
            await context.close();
        }
    });

    test(`${engine}: original-title setting defaults on and submits explicit on and off`, async () => {
        for (const enabled of [true, false]) {
            const {page, context, errors} = await pageFor(engine, {fixture: 'settings-browsing', route: 'preferences?section=browsing', javascript: false, width: 1280});
            const toggle = page.locator('#setting-show_original_title');
            assert.equal(await toggle.isChecked(), true);
            assert.equal(await page.locator('label[for=setting-show_original_title]').textContent(), 'Show original title');
            assert.match(await page.locator('#setting-show_original_title-help').textContent(), /DeArrow may still replace them/);
            if (enabled) await page.locator('[data-settings-panel]').screenshot({path: path.join(artifacts, `${engine}-original-title-setting.png`)});
            await toggle.setChecked(enabled);
            const posted = page.waitForRequest(request => request.method() === 'POST' && new URL(request.url()).pathname === '/preferences');
            await page.getByRole('button', {name: 'Save preferences', exact: true}).click();
            const fields = new URLSearchParams((await posted).postData());
            assert.equal(fields.get('section'), 'browsing');
            assert.ok(fields.get('browser_profile'));
            assert.equal(fields.get('show_original_title'), enabled ? 'on' : null);
            assert.deepEqual(errors, []);
            await context.close();
        }
    });

    test(`${engine}: DeArrow can replace an original title and reveal it again`, async () => {
        const {page, context, errors} = await pageFor(engine, {fixture: 'original-title-dearrow', dearrowTitle: 'Community title'});
        await page.waitForFunction(() => document.querySelector('h1').textContent === 'Community title');
        const heading = page.locator('h1');
        assert.equal(await heading.getAttribute('data-dearrow-original'), '原題 <日本語> & café');
        await heading.locator('..').locator('.dearrow-reveal').hover();
        assert.equal(await heading.textContent(), 'Community title');
        await heading.locator('..').locator('.dearrow-reveal').click();
        assert.equal(await heading.textContent(), '原題 <日本語> & café');
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: subscription sorting details, GET forms and desktop layouts work without JavaScript`, async () => {
        for (const fixture of ['avatars-manager-diary', 'subscriptions-relevance', 'subscriptions-most-watched', 'subscriptions-rtl', 'subscriptions-empty']) {
            const {page, context, errors, requests} = await pageFor(engine, {fixture, route: 'subscription_manager', width: 1280, javascript: false});
            assert.deepEqual(await page.locator('#subscription-sort option').evaluateAll(options => options.map(option => option.value)), ['alphabetical', 'latest', 'most_watched', 'relevance']);
            assert.equal(await page.locator('label[for="subscription-sort"]').isVisible(), true);
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
            if (fixture === 'subscriptions-empty') {
                assert.equal(await page.locator('.subscription-row').count(), 0);
            } else {
                assert.match(await page.locator('.subscription-row .subscription-statistics').first().textContent(), /Last upload:/);
                assert.match(await page.locator('.subscription-row .subscription-statistics').first().textContent(), fixture === 'subscriptions-most-watched' ? /1 video watched all time/ : /1 video watched in the last 90 days/);
                assert.match(await page.locator('.subscription-row .subscription-statistics').last().textContent(), /Last upload unknown/);
                assert.equal(await page.locator('.subscription-row script').count(), 0);
                assert.equal(await page.locator('form[action^="/subscription_ajax"]').count(), 3);
            }
            await page.selectOption('#subscription-sort', 'latest');
            await Promise.all([
                page.waitForURL(url => url.pathname === '/subscription_manager' && url.searchParams.get('sort_by') === 'latest'),
                page.locator('.collection-filters button').click()
            ]);
            assert.ok(!requests.some(url => /\/api\/v1\/(channels|videos)/.test(url)));
            assert.deepEqual(errors, []);
            await context.close();
        }
    });

    test(`${engine}: sorting keeps subscription removal working`, async () => {
        const {page, context, errors, requests} = await pageFor(engine, {fixture: 'subscriptions-relevance', route: 'subscription_manager'});
        await page.locator('[data-collection-action=unsubscribe] button').first().click();
        await page.waitForFunction(() => document.querySelectorAll('.subscription-row').length === 2);
        assert.equal(await page.locator('.subscription-row:visible').count(), 2);
        assert.ok(requests.some(url => url.startsWith('/subscription_ajax?action=remove_subscriptions')));
        assert.equal(await page.locator('#count').textContent(), '2');
        assert.deepEqual(errors, []);
        await context.close();
    });
}

before(async () => {
    for (const engine of engines) {
        // Firefox's temporary fullscreen banner intercepts clicks on the timestamps close button.
        const options = { headless: true };
        if (engine === 'firefox') options.firefoxUserPrefs = { 'full-screen-api.warning.timeout': 0 };
        browsers[engine] = await playwright[engine].launch(options);
    }
});
after(async () => { for (const browser of Object.values(browsers)) await browser.close(); });
afterEach(async () => { await Promise.all(Array.from(openContexts, context => context.close())); });

// Only playback and upstream responses are stubbed. Templates, CSS and UI scripts
// are production code. No request is allowed to escape this fixture origin.
const playerStub = `
window.video_data = JSON.parse(document.getElementById('video_data').textContent);
window.__ended = []; window.__time = 0; window.__paused = true;
window.player = {
 on: function(event, cb) { if (event === 'ended') window.__ended.push(cb); },
 off: function(event, cb) { if (event === 'ended') window.__ended = window.__ended.filter(f => f !== cb); },
 paused: function() { return window.__paused; },
 pause: function() { window.__paused = true; },
 play: function() { window.__paused = false; return Promise.resolve(); },
 currentTime: function(value) { if (value !== undefined) window.__time = value; return window.__time; }
};`;
const picture = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720"><defs><linearGradient id="sky" x2="1" y2="1"><stop stop-color="#213b6b"/><stop offset=".6" stop-color="#744287"/><stop offset="1" stop-color="#df9378"/></linearGradient></defs><path fill="url(#sky)" d="M0 0h1280v720H0z"/><circle cx="860" cy="230" r="92" fill="#f4ccaf"/><path d="m0 520 360-330 440 440 250-285 230 235v140H0z" fill="#1e253d"/><path d="m0 655 430-215 470 200 380-160v240H0z" fill="#131b2d"/></svg>`;

async function pageFor(engine, options = {}) {
    const context = await browsers[engine].newContext({
        viewport: { width: options.width || 1440, height: options.height || 1000 },
        javaScriptEnabled: options.javascript !== false,
        colorScheme: options.systemTheme || 'dark',
        reducedMotion: 'reduce',
        hasTouch: Boolean(options.touch),
        ...(options.mobileUserAgent ? { userAgent: 'Mozilla/5.0 (Linux; Android 15; Mobile) AppleWebKit/537.36 Chrome/140 Mobile Safari/537.36' } : {})
    });
    openContexts.add(context); context.on('close', () => openContexts.delete(context));
    if (options.initScript) await context.addInitScript(options.initScript);
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const errors = [];
    const requests = [];
    page.on('pageerror', error => errors.push(error.message));
    let queueCalls = 0;
    let transcriptCalls = 0;
    let chatCalls = 0;
    const chatWrites = [];
    const preferenceWrites = [];
    const fixture = options.fixture || 'watch-dark';
    const chatServer = {chat_show_timestamps:true,chat_user_blacklist:'',chat_word_blacklist:''}, timingServer = new Map();
    const fixtureScope = JSON.parse(fs.readFileSync(path.join(generated, fixture + '.html'), 'utf8')
        .match(/<script id="browser-profile"[^>]*>([\s\S]*?)<\/script>/)[1]).scope;
    await context.route('**/*', async route => {
        const url = new URL(route.request().url());
        requests.push(url.pathname + url.search);
        if (route.request().isNavigationRequest() || (route.request().headers().accept || '').includes('text/html')) {
            let body = fs.readFileSync(path.join(generated, (url.pathname.startsWith('/embed/') ? options.embedFixture || 'embed-mobile' : options.profile?.fixture || fixture) + '.html'), 'utf8');
            const scope = options.profile?.scope || fixtureScope;
            body = body.replace(/(<script id="browser-profile"[^>]*>)([\s\S]*?)(<\/script>)/, (_, start, data, end) =>
                start + JSON.stringify({...JSON.parse(data), scope}) + end);
            if (options.profile) {
                body = body.replace(/(<script id="video_data"[^>]*>)([\s\S]*?)(<\/script>)/, (_, start, data, end) => {
                    const original = JSON.parse(data);
                    const prefs = route.request().headers().cookie?.split('; ').find(c => c.startsWith('PREFS='));
                    const speed = options.profile.scope === 'guest' && prefs ? JSON.parse(decodeURIComponent(prefs.slice(6))).speed : options.profile.speeds?.[options.profile.scope];
                    return start + JSON.stringify({...original, chat_account: options.profile.scope !== 'guest',
                        params: {...original.params, speed: speed || original.params.speed}}) + end;
                });
            }
            if (url.searchParams.get('clip_preview') === '1') {
                body = body.replace(/(<script id="video_data"[^>]*>)([\s\S]*?)(<\/script>)/, (_, start, data, end) => {
                    const original = JSON.parse(data);
                    return start + JSON.stringify({...original, clip: {startTime: Number(url.searchParams.get('start')), endTime: Number(url.searchParams.get('end'))}, params: {...original.params, video_start: Number(url.searchParams.get('start')), video_end: Number(url.searchParams.get('end')), video_loop: true, autoplay: true, save_player_pos: false}}) + end;
                });
            }
            if (options.videoData) {
                body = body.replace(/(<script id="video_data"[^>]*>)([\s\S]*?)(<\/script>)/, (_, start, data, end) => {
                    const original = JSON.parse(data);
                    const updated = { ...original, ...options.videoData, params: { ...original.params, ...options.videoData.params } };
                    return start + JSON.stringify(updated).replace(/</g, '\\u003c') + end;
                });
            }
            if (options.playerData) {
                body = body.replace(/(<script id="player_data"[^>]*>)([\s\S]*?)(<\/script>)/, (_, start, data, end) => {
                    const original = JSON.parse(data);
                    return start + JSON.stringify({...original, ...options.playerData}).replace(/</g, '\\u003c') + end;
                });
            }
            if (options.dashManifest) {
                body = body.replace(/<source\b[^>]*>/g, '').replace('</video>', '<source src="/api/manifest/dash/id/fixture?local=true" type="application/dash+xml"></video>');
            }
            if (options.dearrowOriginal) body = body.replace(/(<[^>]+data-dearrow-id=[^>]+>)[^<]*(<\/)/g, (_, start, end) => start + options.dearrowOriginal + end);
            if (options.extraQuality) body = body.replace('</video>', '<source src="/latest_version?id=2isYuQZMbdU&itag=44" type="video/webm" label="high"></video>');
            if (options.sponsorblock) body = body.replace(/(<script id="player_data"[^>]*>)([\s\S]*?)(<\/script>)/, (_, start, data, end) => start + JSON.stringify({...JSON.parse(data), sponsorblock: {...JSON.parse(data).sponsorblock, ...options.sponsorblock}}).replace(/</g, '\\u003c') + end);
            return route.fulfill({ contentType: 'text/html', body,
                headers: {'set-cookie': 'IV_BROWSER_PROFILE_V2=' + scope + '; Path=/; SameSite=Lax; Secure'} });
        }
        if (url.pathname === '/preferences' && url.searchParams.get('format') === 'runtime') return route.fulfill({status:410,json:{error:'Reload to apply settings'}});
        if (url.pathname.startsWith('/api/v1/sponsorblock/')) return route.fulfill({ status: options.sponsorblockError ? 503 : 200, contentType: 'application/json', body: JSON.stringify({segments: options.sponsorblockSegments || []}) });
        if (url.pathname.startsWith('/api/v1/dearrow/')) {
            if (options.dearrowGate) await options.dearrowGate;
            if (options.dearrowError) return route.fulfill({ status: 503, body: '{}' });
            return route.fulfill({ contentType: 'application/json', body: JSON.stringify({title: options.dearrowMissing ? null : (options.dearrowTitle ?? 'A clear title <img src=x onerror=alert(1)>')}) });
        }
        if (url.pathname === '/api/v1/auth/playback') return route.fulfill({ contentType: 'application/json', body: JSON.stringify(options.playback || {positions: {}, watched: []}) });
        if (url.pathname === '/api/v1/auth/subscriptions') return route.fulfill({ contentType: 'application/json', body: '[]' });
        if (url.pathname === '/api/v1/auth/notifications') return route.fulfill({ contentType: 'text/event-stream', body: ': fixture\n\n' });
        if (url.pathname.startsWith('/api/v1/comments/') && options.comments) return route.fulfill({ contentType: 'application/json', body: JSON.stringify(options.comments) });
        if (/^\/api\/v1\/(playlists|mixes)\//.test(url.pathname)) {
            queueCalls++;
            if (options.queueError && queueCalls <= options.queueError) return route.fulfill({ status: 500, body: '{}' });
            let response = options.queue || queue;
            if (options.dearrowOriginal) response = {...response, playlistHtml: response.playlistHtml.replace(/(<[^>]+data-dearrow-id=[^>]+>)[^<]*(<\/)/g, (_, start, end) => start + options.dearrowOriginal + end)};
            return route.fulfill({ contentType: 'application/json', body: JSON.stringify(response) });
        }
        if (url.pathname.startsWith('/api/v1/transcripts/')) {
            transcriptCalls++;
            if (options.transcriptError && transcriptCalls <= options.transcriptError) return route.fulfill({ status: 500, body: '{}' });
            return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ transcript: { autoGenerated: url.searchParams.get('label').includes('Indonesian'), body: [
                { type: 'heading', startMs: 0, line: 'Introduction' },
                { type: 'regular', startMs: 80000, line: 'Finding the light <img src=x onerror=alert(1)>' },
                { type: 'regular', startMs: 225000, line: 'Color in motion' }
            ] } }) });
        }
        if (url.pathname.startsWith('/api/v1/live_chat/')) {
            chatCalls++;
            if (options.chatReply) {
                const reply = options.chatReply(url, chatCalls);
                if (reply.delay) await new Promise(resolve => setTimeout(resolve, reply.delay));
                return route.fulfill({contentType: 'application/json', body: JSON.stringify(reply.data)});
            }
            if (options.chatError && chatCalls <= options.chatError) return route.fulfill({status: 503, contentType: 'application/json', body: '{}'});
            if (options.chatUnavailable) return route.fulfill({status: 404, contentType: 'application/json', body: '{}'});
            if (options.chatMessages) return route.fulfill({contentType: 'application/json', body: JSON.stringify({messages: options.chatMessages, removedIds: [], continuation: null})});
            const offset = Number(url.searchParams.get('offset_ms') || 0);
            const second = Boolean(url.searchParams.get('continuation')) || offset >= 2000;
            const messages = second ? [
                {id: 'late', offsetMs: 2500, author: 'Supporter', text: 'Great stream', kind: 'paid', amount: '$5'}
            ] : [
                {id: 'early', offsetMs: 0, author: 'Viewer <img src=x onerror=alert(1)>', text: 'Hello <script>alert(1)</script>', kind: 'text', amount: ''},
                {id: 'middle', offsetMs: 1000, author: 'Member', text: 'Here!', kind: 'membership', amount: ''}
            ];
            return route.fulfill({contentType: 'application/json', body: JSON.stringify({messages, removedIds: [], continuation: second ? null : 'next'})});
        }
        if (url.pathname === '/api/v1/auth/csrf') return route.fulfill({contentType: 'application/json', body: '{"csrfToken":"fixture-token"}'});
        if (url.pathname === '/api/v1/auth/preferences' && route.request().method() === 'PATCH') {
            const body = JSON.parse(route.request().postData());
            preferenceWrites.push({body, csrf: route.request().headers()['x-csrf-token'], scope: options.profile?.scope});
            if (options.profile?.speeds && !options.preferenceError) options.profile.speeds[options.profile.scope] = body.speed;
            return route.fulfill({status: options.preferenceError ? 403 : 200, contentType: 'application/json', body: '{}'});
        }
        if (options.dashManifest && url.pathname.startsWith('/api/manifest/dash/')) {
            return route.fulfill({contentType:'application/dash+xml', body:options.dashManifest});
        }
        if (options.dashManifest && url.pathname.startsWith('/codec-media-')) {
            // Initial rendition choice precedes decoding. Keep media local and
            // fail immediately rather than requesting upstream video bytes.
            return route.abort('blockedbyclient');
        }
        if (url.pathname === '/api/v1/auth/chat_preferences' || url.pathname.startsWith('/api/v1/auth/chat_timing/')) {
            const method = route.request().method(), body = JSON.parse(route.request().postData() || '{}');
            if (method !== 'GET') chatWrites.push({path:url.pathname,method,body});
            if (url.pathname === '/api/v1/auth/chat_preferences') {
                if (method === 'PATCH') Object.assign(chatServer,body);
                return route.fulfill({contentType:'application/json',body:JSON.stringify(chatServer)});
            }
            if (method === 'PUT') timingServer.set(url.pathname,body.offsetMs);
            return route.fulfill({contentType:'application/json',body:JSON.stringify({offsetMs:timingServer.get(url.pathname)||0})});
        }
        if (url.pathname === '/js/silvermine-videojs-quality-selector.min.js' && !options.realPlayer) return route.fulfill({ contentType: 'application/javascript', body: '' });
        if (url.pathname === '/js/player.js' && !options.realPlayer) return route.fulfill({ contentType: 'application/javascript', body: playerStub });
        if (url.pathname.startsWith('/videojs/') && !options.realPlayer) return route.fulfill({ contentType: url.pathname.endsWith('.css') ? 'text/css' : 'application/javascript', body: '' });
        if (options.brokenAvatars && url.pathname.startsWith('/ggpht')) return route.fulfill({ status: 404, body: '' });
        if (url.pathname.startsWith('/vi/') || url.pathname.startsWith('/ggpht')) return route.fulfill({ contentType: 'image/svg+xml', body: picture });
        if (options.realPlayer && url.pathname === '/latest_version') {
            const useClip = fixture === 'clip-watch' || new URL(route.request().frame().url()).searchParams.get('clip_preview') === '1';
            const body = fs.readFileSync(path.join(generated, options.media || (useClip ? 'clip-fixture.webm' : 'fixture.webm')));
            const range = route.request().headers().range;
            const match = range && range.match(/bytes=(\d+)-(\d*)/);
            if (match) {
                const start = Number(match[1]);
                const end = match[2] ? Math.min(Number(match[2]), body.length - 1) : body.length - 1;
                return route.fulfill({ status: 206, contentType: 'video/webm', headers: { 'accept-ranges': 'bytes', 'content-range': `bytes ${start}-${end}/${body.length}` }, body: body.subarray(start, end + 1) });
            }
            return route.fulfill({ contentType: 'video/webm', headers: { 'accept-ranges': 'bytes' }, body });
        }
        if (options.storyboards && url.pathname.startsWith('/api/v1/storyboards/')) return route.fulfill({contentType:'text/vtt', body:'WEBVTT\n\n00:00.000 --> 00:04.000\nhttps://invidious.test/vi/fixture/preview.jpg#xywh=0,0,160,90\n'});
        if (url.pathname.startsWith('/api/v1/captions/')) return route.fulfill({ contentType: 'text/vtt', body: options.captionVtt || 'WEBVTT\n\n00:00.000 --> 00:04.000\nFixture captions\n' });
        if (/^\/(css|js|fonts|videojs|themes|icons)\//.test(url.pathname)) {
            const file = path.join(root, 'assets', url.pathname);
            if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
            return route.fulfill({ contentType: url.pathname.endsWith('.css') ? 'text/css' : url.pathname.endsWith('.js') ? 'application/javascript' : url.pathname.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream', body: fs.readFileSync(file) });
        }
        return route.fulfill({ contentType: 'application/json', body: '{}' });
    });
    await page.goto('https://invidious.test/' + (options.route || (fixture.startsWith('watch') ? 'watch?v=2isYuQZMbdU&list=PLfixture&index=2' : fixture.startsWith('preferences') ? 'preferences' : fixture.startsWith('search') ? 'search?q=light' : 'feed/popular')));
    return { page, context, errors, requests, chatWrites, preferenceWrites, queueCalls: () => queueCalls, transcriptCalls: () => transcriptCalls, chatCalls: () => chatCalls };
}

async function openPlayerAdvancedAction(page, label) {
    await page.evaluate(() => { player.hasStarted(true); player.userActive(true); });
    if (await page.locator('.vjs-mobile-settings').count()) {
        await page.locator('.vjs-mobile-settings').click();
        await page.locator('.mobile-player-settings').getByRole('button', {name:label,exact:true}).click();
    } else {
        await page.locator('.vjs-desktop-settings').click();
        const panel = page.locator('.player-settings-panel');
        await panel.getByRole('menuitem', {name:'Advanced',exact:true}).click();
        await panel.getByRole('menuitem', {name:label,exact:true}).click();
    }
}

async function openCaptionAppearance(page) {
    await page.evaluate(() => player.userActive(true));
    const mobile = await page.locator('.vjs-mobile-settings').count();
    await page.locator(mobile ? '.vjs-mobile-settings' : '.vjs-desktop-settings').click();
    const panel = page.locator(mobile ? '.mobile-player-settings' : '.player-settings-panel');
    await panel.getByRole(mobile ? 'button' : 'menuitem', {name:/^Captions/}).click();
    await panel.getByRole(mobile ? 'button' : 'menuitem', {name:/appearance/i}).click();
    return panel;
}

async function captionBackgroundPixels(page) {
    const points = await page.evaluate(() => {
        const rects = Array.from(document.querySelectorAll('.invidious-caption-backgrounds > div'), el => el.getBoundingClientRect());
        const [first, second] = rects;
        const left = Math.max(first.left, second.left), right = Math.min(first.right, second.right);
        const top = Math.max(first.top, second.top), bottom = Math.min(first.bottom, second.bottom);
        if (bottom - top < 2) throw new Error('Fixture must retain overlapping caption backgrounds');
        const x = Math.floor((left + right) / 2);
        return [{x, y:Math.floor(Math.min(first.top, second.top) + 10)}, {x, y:Math.floor((top + bottom) / 2)}];
    });
    // Keep the player layout while excluding chrome, glyphs, and fading controls.
    const screenshot = await page.screenshot({animations:'disabled', style:`
        #player { background:#90a0b0 !important; }
        #player > :not(.vjs-text-track-display) { opacity:0 !important; transition:none !important; }
        .vjs-text-track-cue > div { color:transparent !important; text-shadow:none !important; }
    `});
    return page.evaluate(async ({png, points}) => {
        const image = new Image(); image.src = 'data:image/png;base64,' + png; await image.decode();
        const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
        const context = canvas.getContext('2d'); context.drawImage(image, 0, 0);
        return points.map(({x,y}) => Array.from(context.getImageData(x,y,1,1).data).slice(0,3));
    }, {png:screenshot.toString('base64'), points});
}

async function waitForDeArrowRequest(requests, id) {
    const endpoint = '/api/v1/dearrow/' + id;
    const deadline = Date.now() + 10000;
    // Playwright emits the request event before the route records it.
    while (!requests.includes(endpoint) && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.ok(requests.includes(endpoint), `Timed out waiting for ${endpoint}`);
}

async function finishDeArrowPrefetch(page, requests, id, release) {
    await waitForDeArrowRequest(requests, id);
    const response = page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/dearrow/' + id);
    release();
    await (await response).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

for (const engine of engines) {
    test(`${engine}: native clip cards, tab, attribution and no-JavaScript library`, async () => {
        for (const fixture of ['clips-library', 'clips-rtl', 'channel-clips', 'clips-empty']) {
            const {page, context, errors} = await pageFor(engine, {fixture, width: 1280, javascript: false});
            if (fixture !== 'clips-empty') {
                assert.match(await page.locator('.media-item[data-kind=clip] h3').textContent(), /Moment <script>/);
                assert.equal(await page.locator('.media-item[data-kind=clip] script').count(), 0);
                assert.match(await page.locator('.media-item[data-kind=clip]').textContent(), /viewer/);
            }
            if (fixture === 'channel-clips') assert.equal(await page.locator('.channel-tabs [aria-current=page]').textContent(), 'Clips');
            if (fixture === 'clips-library') {
                const links = await page.locator('.sidebar-link').allTextContents();
                assert.ok(links.findIndex(x => x.includes('My Clips')) === links.findIndex(x => x.includes('Watch history')) + 1);
                assert.equal(await page.locator('a[href^="/delete_clip"]').count(), 1);
            }
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
            assert.deepEqual(errors, []); await context.close();
        }
    });
    test(`${engine}: native clip boundaries, loop toggle, canonical sharing and resume isolation`, async () => {
        const {page, context, errors, requests} = await pageFor(engine, {
            fixture:'clip-watch', realPlayer:true, route:'clip/IVCL' + 'a'.repeat(32),
            initScript: () => { localStorage.setItem('save_player_pos', JSON.stringify({'2isYuQZMbdU': 123})); Object.defineProperty(navigator, 'clipboard', {value: undefined}); }
        });
        await page.evaluate(() => { player.muted(true); player.play(); });
        await page.waitForFunction(() => player.currentTime() >= .5 && !player.paused());
        await page.evaluate(() => player.currentTime(0));
        await page.waitForFunction(() => player.currentTime() >= .5 && player.currentTime() < 1.5);
        await page.evaluate(() => player.currentTime(5.45));
        await page.waitForFunction(() => player.currentTime() >= .5 && player.currentTime() < 1.5);
        await page.locator('#clip-loop').uncheck();
        await page.evaluate(() => player.currentTime(5.45));
        await page.waitForFunction(() => player.paused());
        assert.ok(await page.evaluate(() => player.currentTime()) <= 5.5);
        assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('iv:browser:v2:guest:save_player_pos'))['2isYuQZMbdU']), 123);
        assert.equal(requests.some(url => /watch_ajax.*(set_progress|clear_progress)/.test(url)), false);
        assert.equal(requests.some(url => url.startsWith('/api/v1/playlists/')), false);
        assert.equal(await page.locator('#continue').count(), 0);
        assert.ok((await page.locator('#link-iv-listen').getAttribute('href')).includes('loop=0'));
        await page.locator('#share-video').click();
        assert.equal(await page.locator('#share-url').inputValue(), 'https://invidious.test/clip/IVCL' + 'a'.repeat(32));
        assert.equal(await page.locator('meta[property="og:url"]').getAttribute('content'), 'https://invidious.test/clip/IVCL' + 'a'.repeat(32));
        assert.equal(await page.locator('link[rel="canonical"]').getAttribute('href'), 'https://invidious.test/clip/IVCL' + 'a'.repeat(32));
        assert.equal(await page.locator('meta[name="twitter:player"]').count(), 0);
        assert.equal(await page.locator('#link-yt-embed, #link-iv-embed').count(), 0);
        assert.ok((await page.locator('#link-iv-listen').getAttribute('href')).startsWith('/clip/IVCL'));
        assert.equal(await page.locator('.watch-heading script').count(), 0);
        await openPlayerAdvancedAction(page, await page.evaluate(() => video_data.params.annotations ? player_data.hide_annotations : player_data.show_annotations));
        await page.waitForURL(url => url.searchParams.has('iv_load_policy'));
        assert.equal(new URL(page.url()).pathname, '/clip/IVCL' + 'a'.repeat(32));
        await page.screenshot({path:path.join(artifacts, `${engine}-native-clip.png`)});
        assert.deepEqual(errors, []); await context.close();
    });
    test(`${engine}: native clip SponsorBlock, audio settings and source refresh retain saved bounds`, async () => {
        const {page, context, errors} = await pageFor(engine, {
            fixture:'clip-watch', realPlayer:true, extraQuality:true,
            videoData:{params:{listen:true}},
            sponsorblock:{enabled:true,modes:{sponsor:'manual'}},
            sponsorblockSegments:[{id:'beyond-clip',category:'sponsor',start:1,end:7}]
        });
        await page.evaluate(() => { player.muted(true); player.play(); });
        await page.waitForFunction(() => player.currentTime() >= .5 && !player.seeking());
        await page.evaluate(() => { player.pause(); player.currentTime(2); });
        await page.waitForFunction(() => document.querySelector('.sb-overlay').classList.contains('sb-visible'));
        await page.getByRole('button', {name:'Skip (Enter)',exact:true}).click();
        await page.waitForFunction(() => player.currentTime() >= .5 && player.currentTime() < 1);
        await page.locator('#clip-loop').uncheck();
        await page.evaluate(() => player.currentTime(2));
        await page.waitForFunction(() => document.querySelector('.sb-overlay').classList.contains('sb-visible'));
        await page.getByRole('button', {name:'Skip (Enter)',exact:true}).click();
        await page.waitForFunction(() => player.paused() && player.currentTime() > 5.49 && player.currentTime() <= 5.5);
        await page.evaluate(() => { player.currentTime(3); player.refreshBuffer(); });
        await page.waitForFunction(() => !player.seeking() && Math.abs(player.currentTime() - 3) < .05);
        await page.evaluate(() => { player.src({src:'/latest_version?id=2isYuQZMbdU&itag=44',type:'video/webm'}); player.play(); });
        await page.waitForFunction(() => player.readyState() > 0 && !player.seeking() && player.currentTime() >= .5 && player.currentTime() < 5.5);
        await page.evaluate(() => player.currentTime(0));
        await page.waitForFunction(() => player.currentTime() >= .5 && player.currentTime() < 1);
        assert.deepEqual(errors, []); await context.close();
    });
}

async function openReplayChat(page) {
    await page.getByRole('button', {name: 'Show chat', exact: true}).click();
}

for (const engine of engines) {
    test(`${engine}: chat replay keeps fetched messages across pause and seeks`, async () => {
        const {page, context, errors, requests, chatCalls} = await pageFor(engine, {fixture: 'watch-chat', realPlayer: true});
        await openReplayChat(page);
        await page.locator('.chat-message').first().waitFor();
        assert.equal(await page.locator('.chat-message').count(), 1);
        assert.match(await page.locator('.chat-message').first().textContent(), /Hello <script>alert\(1\)<\/script>/);
        assert.equal(await page.locator('.chat-message script, .chat-message img').count(), 0);
        await page.evaluate(() => player.play());
        await page.waitForFunction(() => player.currentTime() >= 1.1);
        await page.getByText('Here!', {exact: true}).waitFor();
        await page.evaluate(() => player.pause());
        const pausedCount = await page.locator('.chat-message').count();
        await page.waitForTimeout(900);
        const callsBeforePause = chatCalls();
        await page.waitForTimeout(300);
        assert.equal(await page.locator('.chat-message').count(), pausedCount);
        await page.evaluate(() => player.currentTime(0.6));
        await page.getByText('Here!', {exact: true}).waitFor({state: 'detached'});
        await page.evaluate(() => player.currentTime(1.1));
        await page.getByText('Here!', {exact: true}).waitFor();
        assert.equal(chatCalls(), callsBeforePause);
        await page.evaluate(() => { player.play(); player.pause(); player.trigger('loadedmetadata'); });
        await page.waitForTimeout(100);
        assert.equal(chatCalls(), callsBeforePause);
        await page.evaluate(() => player.currentTime(2.7));
        await page.getByText('Great stream', {exact: true}).waitFor();
        assert.equal(await page.getByText('Here!', {exact: true}).count(), 1);
        assert.ok(requests.some(url => url.startsWith('/api/v1/live_chat/') && new URL(url, 'https://invidious.test').searchParams.has('continuation')));
        await page.evaluate(() => player.currentTime(0));
        await page.getByText('Great stream', {exact: true}).waitFor({state: 'detached'});
        await page.getByText('Hello <script>alert(1)</script>', {exact: true}).waitFor();
        assert.equal(chatCalls(), callsBeforePause);
        await page.setViewportSize({width: 1280, height: 844});
        assert.equal(await page.locator('#chat-panel').isVisible(), true);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: cached ranges are reused and distant seeks fetch near the playhead`, async () => {
        const message = (id, offsetMs) => ({id, offsetMs, author: 'Viewer', text: id, kind: 'text', amount: ''});
        const chatReply = (url) => {
            const offset = Number(url.searchParams.get('offset_ms'));
            if (url.searchParams.has('continuation')) return {data: {messages: [message('ahead', 60000)], removedIds: [], continuation: 'later'}};
            if (offset >= 100000) return {data: {messages: [message('distant', 120000)], removedIds: [], continuation: null}};
            return {data: {messages: [message('start', 0), message('near', 1000)], removedIds: [], continuation: 'next'}};
        };
        const {page, context, chatCalls, requests, errors} = await pageFor(engine, {fixture: 'watch-chat', realPlayer: true,
            videoData: {length_seconds: 180}, chatReply});
        await openReplayChat(page);
        await page.getByText('start', {exact: true}).waitFor();
        await page.waitForTimeout(950);
        assert.equal(chatCalls(), 2);
        await page.evaluate(() => {
            window.chatTestTime = 0;
            player.currentTime = function (value) {
                if (value !== undefined) window.chatTestTime = value;
                return window.chatTestTime;
            };
            player.currentTime(20);
            player.trigger('seeked');
        });
        await page.waitForTimeout(100);
        assert.equal(chatCalls(), 2);
        await page.evaluate(() => { player.currentTime(120); player.trigger('seeked'); });
        await page.getByText('distant', {exact: true}).waitFor();
        assert.equal(chatCalls(), 3);
        assert.ok(requests.some(url => url.startsWith('/api/v1/live_chat/') && Number(new URL(url, 'https://invidious.test').searchParams.get('offset_ms')) >= 100000));
        await page.evaluate(() => { player.currentTime(0); player.trigger('seeked'); });
        await page.getByText('start', {exact: true}).waitFor();
        assert.equal(chatCalls(), 3);
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: stale chat responses cannot replace a later seek`, async () => {
        const message = (id, offsetMs) => ({id, offsetMs, author: 'Viewer', text: id, kind: 'text', amount: ''});
        const chatReply = url => Number(url.searchParams.get('offset_ms')) < 100000 ?
            {delay: 350, data: {messages: [message('stale', 0)], removedIds: [], continuation: null}} :
            {data: {messages: [message('current', 120000)], removedIds: [], continuation: null}};
        const {page, context, chatCalls, errors} = await pageFor(engine, {fixture: 'watch-chat', realPlayer: true,
            videoData: {length_seconds: 180}, chatReply});
        await openReplayChat(page);
        await page.waitForTimeout(50);
        assert.equal(chatCalls(), 1);
        await page.evaluate(() => {
            window.chatTestTime = 120;
            player.currentTime = function (value) {
                if (value !== undefined) window.chatTestTime = value;
                return window.chatTestTime;
            };
            player.trigger('seeked');
        });
        await page.getByText('current', {exact: true}).waitFor();
        await page.waitForTimeout(400);
        assert.equal(await page.getByText('stale', {exact: true}).count(), 0);
        assert.equal(chatCalls(), 2);
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: removals and timing changes reuse cached replay`, async () => {
        const message = (id, offsetMs) => ({id, offsetMs, author: 'Viewer', text: id, kind: 'text', amount: ''});
        const chatReply = url => url.searchParams.has('continuation') ?
            {data: {messages: [message('ahead', 60000)], removedIds: ['deleted'], continuation: 'later'}} :
            {data: {messages: [message('kept', 0), message('deleted', 0)], removedIds: [], continuation: 'next'}};
        const {page, context, chatCalls, errors} = await pageFor(engine, {fixture: 'watch-chat', realPlayer: true,
            videoData: {length_seconds: 180}, chatReply});
        await openReplayChat(page);
        await page.getByText('kept', {exact: true}).waitFor();
        await page.waitForTimeout(950);
        assert.equal(await page.getByText('deleted', {exact: true}).count(), 0);
        const calls = chatCalls();
        await page.locator('[data-open-dialog=chat-settings-dialog]').click();
        await page.locator('#chat-timing').fill('-1');
        await page.locator('#chat-timing').press('Tab');
        await page.getByText('kept', {exact: true}).waitFor();
        assert.equal(await page.getByText('deleted', {exact: true}).count(), 0);
        assert.equal(chatCalls(), calls);
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: scrolling up exposes earlier cached chat without another request`, async () => {
        const chatMessages = Array.from({length: 151}, (_, index) => ({
            id: `old-${index}`, offsetMs: 0, author: `Viewer ${index}`, text: `Old message ${index}`, kind: 'text', amount: ''
        }));
        const {page, context, chatCalls, errors} = await pageFor(engine, {fixture: 'watch-chat', realPlayer: true, chatMessages});
        await openReplayChat(page);
        await page.waitForFunction(() => document.querySelectorAll('.chat-message').length === 120);
        assert.equal(await page.locator('[data-message-id="old-0"]').count(), 0);
        const calls = chatCalls();
        await page.locator('#chat-messages').evaluate(el => { el.scrollTop = 0; });
        await page.locator('[data-message-id="old-0"]').waitFor();
        assert.equal(await page.locator('.chat-message').count(), 120);
        assert.equal(chatCalls(), calls);
        await page.locator('#chat-sync').click();
        assert.equal(await page.locator('[data-message-id="old-0"]').count(), 0);
        assert.equal(await page.locator('[data-message-id="old-150"]').count(), 1);
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: chat cache evicts beyond 5000 messages and refetches evicted time`, async () => {
        const chatMessages = Array.from({length: 5001}, (_, index) => ({
            id: `bulk-${index}`, offsetMs: index, author: 'Viewer', text: `Bulk ${index}`, kind: 'text', amount: ''
        }));
        const {page, context, chatCalls, errors} = await pageFor(engine, {fixture: 'watch-chat', realPlayer: true, chatMessages});
        await openReplayChat(page);
        await page.locator('[data-message-id="bulk-250"]').waitFor();
        assert.equal(chatCalls(), 1);
        await page.evaluate(() => player.trigger('seeked'));
        await page.waitForTimeout(100);
        assert.equal(chatCalls(), 2);
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: ordinary VOD does not load chat replay`, async () => {
        const {page, context, requests, errors} = await pageFor(engine, {fixture: 'watch-single'});
        assert.equal(await page.locator('#chat-panel').count(), 0);
        assert.equal(await page.locator('.vjs-chat-control').count(), 0);
        assert.equal(requests.some(url => url.startsWith('/api/v1/live_chat/')), false);
        assert.deepEqual(errors, []);
        await context.close();
    });


    test(`${engine}: chat keeps 120 messages and lets readers resync scrolling`, async () => {
        const chatMessages = Array.from({length: 151}, (_, index) => ({
            id: `message-${index}`, offsetMs: index < 120 ? 0 : index < 150 ? 2500 : 3500,
            author: `Viewer ${index}`, text: `Message ${index} with enough words to wrap in a narrow panel`, kind: 'text', amount: ''
        }));
        const {page, context, errors} = await pageFor(engine, {fixture: 'watch-chat', realPlayer: true, chatMessages});
        await openReplayChat(page);
        await page.evaluate(() => { player.muted(true); player.play(); });
        await page.waitForFunction(() => player.currentTime() > 0.1);
        await page.evaluate(() => player.pause());
        await page.waitForFunction(() => document.querySelectorAll('.chat-message').length === 120);
        const list = page.locator('#chat-messages');
        const author = page.locator('.chat-message').first().locator('.chat-author');
        const body = page.locator('.chat-message').first().locator('.chat-text');
        const authorBox = await author.boundingBox();
        const bodyBox = await body.boundingBox();
        assert.ok(authorBox.width > 0 && bodyBox.width > 0);
        assert.ok(bodyBox.y >= authorBox.y - 1, 'Compact replay keeps author and message readable');
        await list.evaluate(el => { el.scrollTop = el.querySelector('[data-message-id="message-50"]').offsetTop - el.offsetTop; });
        await page.locator('#chat-sync').waitFor({state: 'visible'});
        const syncBox = await page.locator('#chat-sync').boundingBox();
        const scrollBox = await list.boundingBox();
        assert.ok(syncBox.x >= scrollBox.x - 1 && syncBox.x + syncBox.width <= scrollBox.x + scrollBox.width + 1);
        const readingIds = await list.locator('.chat-message').evaluateAll(rows=>rows.map(row=>row.dataset.messageId));
        const before = await page.locator('[data-message-id="message-50"]').boundingBox();
        const beforeList = await list.boundingBox();
        await page.evaluate(() => { player.muted(true); player.play(); });
        await page.waitForFunction(() => player.currentTime() >= 2.7);
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
        assert.deepEqual(await list.locator('.chat-message').evaluateAll(rows=>rows.map(row=>row.dataset.messageId)),readingIds);
        const after = await page.locator('[data-message-id="message-50"]').boundingBox();
        const afterList = await list.boundingBox();
        assert.ok(Math.abs((after.y - afterList.y) - (before.y - beforeList.y)) <= 2, JSON.stringify({before, after, beforeList, afterList, scrollTop: await list.evaluate(el => el.scrollTop)}));
        assert.equal(await page.locator('.chat-message').count(), 120);
        assert.equal(await page.locator('#chat-sync').isVisible(), true);
        await page.locator('#chat-sync').click();
        await page.locator('[data-message-id="message-149"]').waitFor();
        assert.equal(await page.locator('[data-message-id="message-0"]').count(), 0);
        assert.equal(await page.locator('#chat-sync').isVisible(), false);
        assert.equal(await list.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop <= 32), true);
        await page.waitForFunction(() => player.currentTime() >= 3.7);
        await page.locator('[data-message-id="message-150"]').waitFor();
        assert.equal(await page.locator('#chat-sync').isVisible(), false);
        assert.equal(await list.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop <= 32), true);
        assert.deepEqual(errors, []);
        await context.close();
    });


    test(`${engine}: chat replay errors can be retried`, async () => {
        const {page, context, errors, chatCalls} = await pageFor(engine, {fixture: 'watch-chat', realPlayer: true, chatError: 1});
        await openReplayChat(page);
        await page.locator('#chat-retry').waitFor({state: 'visible'});
        await page.locator('#chat-retry').click();
        await page.locator('.chat-message').first().waitFor();
        assert.equal(chatCalls(), 2);
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: unavailable chat replay has a clear state`, async () => {
        const {page, context, errors} = await pageFor(engine, {fixture: 'watch-chat', realPlayer: true, chatUnavailable: true});
        await openReplayChat(page);
        await page.locator('#chat-status').filter({hasText:/unavailable/i}).waitFor();
        assert.equal(await page.locator('#chat-retry').isVisible(), true);
        assert.deepEqual(errors, []);
        await context.close();
    });






    test(`${engine}: chat settings filter messages and persist for guests`, async () => {
        const chatMessages = [
            {id: 'keep', offsetMs: 0, author: 'Reader', authorChannelId: 'UCFullIdentifierThatMustWrapWithoutTruncation1234567890123456789012345678901234567890', text: 'Hello', kind: 'text', amount: ''},
            {id: 'blocked', offsetMs: 0, author: 'Blocked', authorChannelId: 'UCBlockedViewer', text: 'Welcome', kind: 'text', amount: ''},
            {id: 'handle', offsetMs: 0, author: 'Hidden', authorChannelId: 'UCOtherViewer', authorHandle: '@hidden', text: 'Welcome', kind: 'text', amount: ''},
            {id: 'spam', offsetMs: 0, author: 'Other', authorChannelId: 'UCOther', text: 'SpAm message', kind: 'text', amount: ''}
        ];
        const {page, context, errors} = await pageFor(engine, {fixture: 'watch-chat', realPlayer: true, chatMessages});
        await openReplayChat(page);
        await page.waitForFunction(() => document.querySelectorAll('.chat-message').length === 4);
        assert.equal(await page.locator('.chat-author-id').first().textContent(), chatMessages[0].authorChannelId);
        assert.ok(await page.locator('.chat-author-id').first().evaluate(el => el.scrollWidth <= el.clientWidth));
        await page.locator('[data-open-dialog=chat-settings-dialog]').click();
        await page.locator('#chat-hide-user-ids').check();
        assert.equal(await page.locator('.chat-author-id').first().isVisible(), false);
        await page.locator('#chat-show-timestamps').uncheck();
        await page.locator('#chat-font-scale').evaluate(el => { el.value = '150'; el.dispatchEvent(new Event('input', {bubbles: true})); });
        await page.locator('#chat-width').evaluate(el => { el.value = '640'; el.dispatchEvent(new Event('input', {bubbles: true})); });
        await page.locator('#chat-user-blacklist').fill('UCBlockedViewer @hidden');
        await page.locator('#chat-user-blacklist').press('Tab');
        await page.waitForFunction(() => document.querySelectorAll('.chat-message').length === 2);
        assert.equal(await page.locator('#chat-panel').evaluate(el => Math.round(parseFloat(getComputedStyle(el).fontSize))), 24);
        assert.ok((await page.locator('#chat-panel').boundingBox()).width <= 640);
        await page.locator('#chat-word-blacklist').fill('SPAM');
        await page.locator('#chat-word-blacklist').press('Tab');
        await page.waitForFunction(() => document.querySelectorAll('.chat-message').length === 1);
        await page.locator('#chat-word-blacklist').fill('/sp.m/');
        await page.locator('#chat-word-blacklist').press('Tab');
        await page.waitForFunction(() => document.querySelectorAll('.chat-message').length === 1);
        assert.equal(await page.locator('.chat-time').first().isVisible(), false);
        assert.equal(await page.locator('#chat-font-value').inputValue(), '150');
        await page.locator('#chat-word-blacklist').fill('/[/');
        await page.locator('#chat-word-blacklist').press('Tab');
        await page.locator('#chat-word-error').filter({hasText:'Invalid regular expression'}).waitFor();
        await page.locator('#chat-word-blacklist').fill('/sp.m/');
        await page.locator('[data-chat-save]').click();
        await page.waitForFunction(()=>document.querySelector('[data-chat-preferences]').getAttribute('aria-busy')!=='true'&&document.querySelector('[data-chat-save]').disabled);
        await page.locator('#chat-timing').fill('-1');
        await page.locator('#chat-timing').press('Tab');
        await page.locator('#chat-timing-form [type=submit]').click();
        await page.waitForFunction(()=>document.querySelector('#chat-timing-form').getAttribute('aria-busy')!=='true'&&document.querySelector('#chat-timing-form [type=submit]').disabled);
        await page.reload();
        await openReplayChat(page);
        await page.waitForFunction(() => document.querySelectorAll('.chat-message').length === 1);
        assert.equal(await page.locator('#chat-font-scale').inputValue(), '150');
        assert.equal(await page.locator('#chat-width').inputValue(), '640');
        assert.equal(await page.locator('#chat-timing').inputValue(), '-1');
        assert.equal(await page.locator('#chat-hide-user-ids').isChecked(), true);
        assert.equal(await page.locator('.chat-author-id').first().isVisible(), false);
        assert.equal(await page.locator('.chat-time').first().isVisible(), false);
        assert.equal(await page.evaluate(() => localStorage.getItem('chat-timing-v1-other')), null);
        assert.deepEqual(errors, []);
        await context.close();
    });


    test(`${engine}: signed-in chat display settings are independent by browser`, async () => {
        const fixture = fs.readFileSync(path.join(generated, 'watch-chat-account.html'), 'utf8');
        const original = JSON.parse(fixture.match(/<script id="video_data"[^>]*>([\s\S]*?)<\/script>/)[1]).preferences;
        const legacy = {...original, chat_font_scale: 150, chat_width_px: 640, chat_overlay_mode: true};
        const first = await pageFor(engine, {fixture: 'watch-chat-account', realPlayer: true,
            videoData: {preferences: legacy},
            initScript: `if (!localStorage.getItem('iv:browser:v2:${accountProfile}:chat-settings-v1')) localStorage.setItem('iv:browser:v2:${accountProfile}:chat-settings-v1', JSON.stringify({chat_hide_user_ids:true, chat_font_scale:50, chat_width_px:200, chat_overlay_mode:false}))`});
        const second = await pageFor(engine, {fixture: 'watch-chat-account', realPlayer: true,
            videoData: {preferences: legacy}});
        await openReplayChat(first.page);
        await openReplayChat(second.page);
        await first.page.locator('.chat-message').first().waitFor();
        await second.page.locator('.chat-message').first().waitFor();
        assert.equal(await first.page.locator('#chat-font-value').inputValue(), '75');
        assert.equal(await first.page.locator('#chat-width-value').inputValue(), '280');
        assert.equal(await first.page.locator('#chat-hide-user-ids').isChecked(), true);
        assert.deepEqual(await first.page.evaluate(()=>{const raw=helpers.storage.get('chat-settings-v1');return [raw.chat_font_scale,raw.chat_width_px];}),[50,200],'opening the editor does not rewrite historical local values');
        assert.equal(await second.page.locator('#chat-font-value').inputValue(), '100');
        assert.equal(await second.page.locator('#chat-width-value').inputValue(), '480');
        assert.equal(await second.page.locator('[id^=chat-overlay]').count(), 0);
        assert.equal(await second.page.locator('#chat-hide-user-ids').isChecked(), false);
        await first.page.locator('[data-open-dialog=chat-settings-dialog]').click();
        await first.page.locator('#chat-font-value').fill('125');
        await first.page.locator('#chat-width-value').fill('600');
        await first.page.locator('[data-chat-save]').click();
        await first.page.waitForFunction(()=>document.querySelector('[data-chat-preferences]').getAttribute('aria-busy')!=='true'&&document.querySelector('[data-chat-save]').disabled);
        const savedLocal = await first.page.evaluate(() => helpers.storage.get('chat-settings-v1'));
        assert.equal(savedLocal.chat_overlay_mode, false); assert.equal(savedLocal.chat_font_scale,125); assert.equal(savedLocal.chat_width_px,600);
        await first.page.reload();
        assert.equal(await first.page.locator('#chat-font-value').inputValue(), '125');
        assert.equal(await first.page.locator('#chat-width-value').inputValue(), '600');
        assert.equal(await first.page.locator('[id^=chat-overlay]').count(), 0);
        assert.equal(await second.page.locator('#chat-font-value').inputValue(), '100');
        assert.equal(await second.page.locator('#chat-width-value').inputValue(), '480');
        assert.equal(first.chatWrites.filter(write => write.path === '/api/v1/auth/chat_preferences').length, 0);
        assert.deepEqual(first.errors, []);
        assert.deepEqual(second.errors, []);
        await first.context.close();
        await second.context.close();
    });


    test(`${engine}: custom chat timing shifts messages and account changes are saved`, async () => {
        const chatMessages = [{id: 'timed', offsetMs: 500, author: 'Reader', authorChannelId: 'UCReader', text: 'Timed message', kind: 'text', amount: ''}];
        const {page, context, chatWrites, errors} = await pageFor(engine, {fixture: 'watch-chat-account', realPlayer: true, chatMessages,
            initScript: `localStorage.setItem('chat-settings-v1', JSON.stringify({chat_show_timestamps:false}));localStorage.setItem('iv:browser:v2:${accountProfile}:chat-settings-v1',JSON.stringify({chat_overlay_mode:true,chat_overlay_opacity:0}));`});
        await openReplayChat(page);
        assert.equal(await page.locator('#chat-show-timestamps').isChecked(), true);
        await page.evaluate(() => { player.muted(true); player.play(); });
        await page.waitForFunction(() => player.currentTime() > 0.1);
        await page.evaluate(() => { player.pause(); player.currentTime(0); });
        await page.locator('[data-open-dialog=chat-settings-dialog]').click();
        const timingRequest = page.waitForResponse(response => response.request().method()==='PUT' && new URL(response.url()).pathname.endsWith('/chat_timing/2isYuQZMbdU'));
        await page.locator('#chat-timing').fill('1');
        await page.locator('#chat-timing').press('Tab');
        await page.locator('#chat-timing-form [type=submit]').click();
        await timingRequest;
        await page.waitForFunction(()=>document.querySelector('#chat-timing-form').getAttribute('aria-busy')!=='true');
        assert.equal(await page.locator('.chat-message').count(), 0);
        await page.evaluate(() => player.currentTime(1.6));
        await page.locator('.chat-message').first().waitFor();
        assert.ok(chatWrites.some(write => write.path.endsWith('/2isYuQZMbdU') && write.body.offsetMs === 1000));
        await page.evaluate(() => player.currentTime(0));
        await page.waitForFunction(() => document.querySelectorAll('.chat-message').length === 0);
        const earlyRequest = page.waitForResponse(response => response.request().method()==='PUT' && new URL(response.url()).pathname.endsWith('/chat_timing/2isYuQZMbdU'));
        await page.locator('#chat-timing').fill('-1');
        await page.locator('#chat-timing').press('Tab');
        await page.locator('#chat-timing-form [type=submit]').click();
        await earlyRequest;
        await page.waitForFunction(()=>document.querySelector('#chat-timing-form').getAttribute('aria-busy')!=='true');
        await page.evaluate(() => { player.currentTime(0); });
        await page.locator('.chat-message').first().waitFor();
        assert.ok(chatWrites.some(write => write.path.endsWith('/2isYuQZMbdU') && write.body.offsetMs === -1000));
        const settingsRequest = page.waitForResponse(response => response.request().method()==='PATCH' && new URL(response.url()).pathname === '/api/v1/auth/chat_preferences');
        await page.locator('#chat-show-timestamps').uncheck();
        await page.locator('[data-chat-save]').click();
        await settingsRequest;
        await page.waitForFunction(()=>document.querySelector('[data-chat-preferences]').getAttribute('aria-busy')!=='true'&&document.querySelector('[data-chat-save]').disabled);
        assert.ok(chatWrites.some(write => write.path === '/api/v1/auth/chat_preferences' && write.body.chat_show_timestamps === false));
        const accountWrites = chatWrites.filter(write => write.path === '/api/v1/auth/chat_preferences').length;
        assert.equal(await page.locator('[id^=chat-overlay]').count(),0);
        assert.deepEqual(await page.evaluate(() => helpers.storage.get('chat-settings-v1').chat_overlay_mode), true);
        await page.waitForTimeout(500);
        assert.equal(chatWrites.filter(write => write.path === '/api/v1/auth/chat_preferences').length, accountWrites);
        assert.ok(chatWrites.filter(write => write.path === '/api/v1/auth/chat_preferences').every(write =>
            Object.keys(write.body).every(key => ['chat_show_timestamps', 'chat_user_blacklist', 'chat_word_blacklist'].includes(key))));
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: AI channel filter controls, status and empty results work without JavaScript`, async () => {
        for (const enabled of [false, true]) {
            for (const width of [1280, 1440, 1920]) {
                const fixture = `preferences-ai-filter-diary${enabled ? '' : '-paused'}`;
                const {page, context, errors, requests} = await pageFor(engine, {fixture, width, javascript: false});
                const root = page.locator('[data-settings-panel]');
                const master = root.locator('#setting-ai_filter_enabled');
                assert.equal(await root.locator('input[type=checkbox]').count(), 1);
                assert.equal(await master.isChecked(), enabled);
                assert.equal(await root.locator('.settings-matrix tbody tr').count(), 4);
                assert.equal(await root.locator('select').count(), 8);
                assert.equal(await root.locator('.ai-filter-paused').isVisible(), !enabled);
                assert.match(await root.textContent(), /community classifications.*may be incorrect/s);
                assert.match(await page.locator('#ai-filter-search-hint').textContent(), /within a channel or your subscriptions/);
                assert.match(await page.locator('#ai-filter-recommendations-hint').textContent(), /excluded from autoplay/);
                for (const kind of ['blocklist', 'warnlist']) {
                    for (const surface of ['feeds', 'search', 'recommendations', 'other_pages']) {
                        const field = `ai_${kind}_${surface}_action`;
                        const control = page.locator(`#setting-${field}`);
                        assert.equal(await page.locator(`label[for="setting-${field}"]`).count(), 1);
                        assert.equal(await control.isEnabled(), true);
                        assert.ok((await control.getAttribute('aria-describedby')).includes(`ai-filter-${surface}-hint`));
                        assert.deepEqual(await control.locator('option').evaluateAll(options => options.map(o => o.value)),
                            surface === 'other_pages' ? ['off', 'replace_thumbnail'] : ['off', 'hide', 'replace_thumbnail']);
                    }
                }
                assert.equal(await page.locator('#setting-ai_blocklist_feeds_action').inputValue(), 'hide');
                assert.equal(await page.locator('#setting-ai_blocklist_search_action').inputValue(), 'replace_thumbnail');
                assert.equal(await page.locator('#setting-ai_blocklist_recommendations_action').inputValue(), 'off');
                assert.equal(await page.locator('#setting-ai_warnlist_search_action').inputValue(), 'hide');
                assert.equal(await page.locator('#setting-ai_warnlist_other_pages_action').inputValue(), 'off');
                // Native checkbox and disclosure keyboard interactions work without scripts.
                await master.focus();
                await master.press('Space');
                assert.equal(await master.isChecked(), !enabled);
                await master.press('Space');
                assert.equal(await master.isChecked(), enabled);
                await master.press('Tab');
                assert.equal(await page.locator('#setting-ai_blocklist_feeds_action').evaluate(el => el === document.activeElement), true);
                const disclosure = root.locator('details');
                assert.equal(await disclosure.getAttribute('open'), null);
                const summary = disclosure.locator('summary');
                await summary.focus();
                await summary.press('Enter');
                assert.equal(await disclosure.getAttribute('open'), '');
                const statuses = await root.locator('.ai-list-status').allTextContents();
                assert.equal(statuses.length, 2);
                assert.match(statuses[0], /1 channel.*Last successful update:/s);
                assert.doesNotMatch(statuses[0], /Update overdue/);
                assert.match(statuses[1], /Update overdue or failed/);
                await summary.press('Enter');
                await master.uncheck();
                assert.equal(await master.isChecked(), false);
                await page.locator('#setting-ai_blocklist_feeds_action').selectOption('replace_thumbnail');
                await page.locator('#setting-ai_blocklist_search_action').selectOption('hide');
                await page.locator('#setting-ai_warnlist_other_pages_action').selectOption('replace_thumbnail');
                assert.equal(await page.locator('#setting-ai_blocklist_recommendations_action').inputValue(), 'off');
                assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
                if (width === 390 && enabled) {
                    await root.screenshot({path: path.join(artifacts, `${engine}-ai-filter-section-diary-390.png`)});
                }
                if (width === 1440 && enabled) {
                    await root.screenshot({path: path.join(artifacts, `${engine}-ai-filter-section-diary-1440.png`)});
                }
                const posted = page.waitForRequest(request => request.method() === 'POST' && new URL(request.url()).pathname === '/preferences');
                await page.getByRole('button', {name: 'Save preferences', exact: true}).click();
                const data = new URLSearchParams((await posted).postData());
                assert.equal(data.get('section'), 'ai-filter');
                assert.ok(data.get('browser_profile'));
                assert.equal(data.has('ai_filter_enabled'), false);
                assert.equal(data.get('ai_blocklist_feeds_action'), 'replace_thumbnail');
                assert.equal(data.get('ai_blocklist_search_action'), 'hide');
                assert.equal(data.get('ai_blocklist_recommendations_action'), 'off');
                assert.equal(data.get('ai_warnlist_other_pages_action'), 'replace_thumbnail');
                assert.ok(!requests.some(url => /aisloplist|raw\.githubusercontent/.test(url)));
                assert.deepEqual(errors, []);
                await context.close();
            }
        }
        const search = await pageFor(engine, {fixture: 'search-ai-empty', route: 'search?q=videos&page=2', width: 1280, javascript: false});
        assert.equal(await search.page.locator('.media-item').count(), 0);
        assert.equal(await search.page.getByRole('link', {name: 'Change AI channel filter settings'}).count(), 1);
        assert.ok(await search.page.getByRole('link', {name: /Next page/}).count() > 0);
        assert.match(await search.page.locator('p.h-box[role=status]').textContent(), /AI channel filter hid/);
        await search.page.screenshot({path: path.join(artifacts, `${engine}-ai-empty-390.png`), fullPage: true});
        assert.deepEqual(search.errors, []);
        await search.context.close();

        const watch = await pageFor(engine, {fixture: 'watch-ai-filter', javascript: false});
        assert.equal(await watch.page.locator('.recommendation').count(), 2);
        assert.equal(await watch.page.locator('.recommendation[data-channel-id="UCaaaaaaaaaaaaaaaaaaaaaa"]').count(), 0);
        const videoData = JSON.parse(await watch.page.locator('#video_data').textContent());
        assert.equal(videoData.next_video, 'aib00000000');
        assert.deepEqual(watch.errors, []);
        await watch.context.close();
    });

    test(`${engine}: AI channel filter global Off restores cards, recommendations and queue thumbnails`, async () => {
        for (const width of [1280, 1440]) {
            for (const surface of ['search', 'playlist', 'watch']) {
                const fixture = `${surface}-ai-paused-diary`;
                const {page, context, errors} = await pageFor(engine, {fixture, width, javascript: false});
                assert.equal(await page.locator('.ai-thumbnail').count(), 0);
                if (surface === 'watch') {
                    assert.equal(await page.locator('.recommendation').count(), 3);
                    assert.equal(JSON.parse(await page.locator('#video_data').textContent()).next_video, 'aia00000000');
                } else {
                    assert.equal(await page.locator('.media-item').count(), 3);
                    assert.equal(await page.locator('.media-item .thumbnail img').count(), 3);
                }
                assert.deepEqual(errors, []);
                await context.close();
            }
            const queue = JSON.parse(fs.readFileSync(path.join(generated, `queue-ai-paused-diary.json`)));
            const fixture = 'watch-dark';
            const {page, context, errors} = await pageFor(engine, {fixture, queue, width});
            await page.locator('.queue-row').first().waitFor({state: 'attached'});
            assert.equal(await page.locator('#playlist .ai-thumbnail').count(), 0);
            assert.equal(await page.locator('.queue-row').count(), 4);
            assert.equal(await page.locator('.queue-row img').count(), 4);
            assert.deepEqual(await page.locator('.queue-row').evaluateAll(rows => rows.map(row => row.dataset.index)), ['0', '1', '2', '3']);
            assert.deepEqual(errors, []);
            await context.close();
        }
        // Store the production guest cookies in a real browser, including after
        // pausing and resuming, to catch size limits as well as serialization.
        const cookies = JSON.parse(fs.readFileSync(path.join(generated, 'ai-preferences-cookies.json')));
        const {page, context} = await pageFor(engine, {fixture: 'preferences-ai-filter-diary-paused', javascript: false});
        for (const [state, value] of Object.entries(cookies)) {
            await context.addCookies([{name: 'PREFS', value, url: 'https://invidious.test', sameSite: 'Lax'}]);
            await page.reload();
            const stored = (await context.cookies()).find(cookie => cookie.name === 'PREFS');
            assert.equal(stored?.value, value, `guest ${state} cookie was not retained`);
            const preferences = JSON.parse(decodeURIComponent(stored.value.replace(/\+/g, '%20')));
            assert.equal(preferences.ai_filter_enabled, state !== 'paused');
            assert.equal(preferences.ai_blocklist_feeds_action, 'hide');
            assert.equal(preferences.ai_blocklist_search_action, 'replace_thumbnail');
        }
        await context.close();
    });

    test(`${engine}: AI channel filter replacement is quiet, keeps Discovery results while legacy thin preferences stay presentation-neutral`, async () => {
        for (const thin of [false, true]) {
            for (const width of [1280, 1440]) {
                const suffix = `diary${thin ? '-thin' : ''}`;
                for (const surface of ['search', 'watch']) {
                    const {page, context, errors, requests} = await pageFor(engine, {fixture: `${surface}-ai-thumbnails-${suffix}`, route: surface === 'search' ? 'search?q=videos' : 'watch?v=2isYuQZMbdU', width, javascript: false});
                    await assertQuietAiThumbnails(page, 2);
                    const cards = page.locator(surface === 'search' ? '.media-item' : '.recommendation');
                    assert.equal(await cards.count(), 3);
                    assert.equal(await cards.nth(0).locator('.thumbnail img').count(), 0);
                    assert.equal(await cards.nth(1).locator('.thumbnail img').count(), 0);
                    assert.match(await cards.nth(0).locator('.ai-thumbnail').textContent(), /Likely AI-generated.*AiSList Blocklist/);
                    assert.match(await cards.nth(1).locator('.ai-thumbnail').textContent(), /Possibly AI-generated.*AiSList Warnlist/);
                    assert.equal(await cards.nth(2).locator('.thumbnail img').count(), 1);
                    assert.ok(!requests.some(url => /\/vi\/ai[ab]00000000\//.test(url)));
                    if (surface === 'watch') {
                        const data = JSON.parse(await page.locator('#video_data').textContent());
                        assert.equal(data.next_video, 'aia00000000');
                    } else {
                        const title = cards.first().locator('[data-dearrow-row] a');
                        await title.focus();
                        assert.equal(await title.evaluate(el => el === document.activeElement), true);
                        assert.equal(await title.getAttribute('href'), '/watch?v=aia00000000');
                    }
                    if (width === 320 && !thin) await cards.first().screenshot({path: path.join(artifacts, `${engine}-ai-${surface}-diary.png`)});
                    assert.deepEqual(errors, []);
                    await context.close();
                }
            }
        }
    });

    test(`${engine}: AI channel filter other pages only replace thumbnails and retain every card`, async () => {
        const cases = [
            ['subscriptions', 'feed/subscriptions', 2, 3], ['history', 'feed/history', 1, 3],
            ['channel', 'channel/UCfixture', 2, 3], ['channel-search', 'channel/UCfixture/search?q=video', 2, 3],
            ['playlist', 'playlist?list=PLfixture', 2, 3], ['playlist', 'playlist?list=PLfixture', 2, 3, true],
            ['mix', 'mix?list=RDfixture', 2, 3], ['mix', 'mix?list=RDfixture', 2, 3, true]
        ];
        for (const [surface, route, replacements, total, thin] of cases) {
            const {page, context, errors, requests} = await pageFor(engine, {fixture: `${surface}-ai-thumbnails-diary${thin ? '-thin' : ''}`, route, width: 1280, javascript: false});
            assert.equal(await page.locator('.media-item').count(), total);
            await assertQuietAiThumbnails(page, replacements);
            assert.equal(await page.locator('.ai-thumbnail').locator('xpath=ancestor::a[1]').count(), replacements);
            assert.ok(!requests.some(url => /\/vi\/ai[ab]00000000\//.test(url)));
            if (surface === 'playlist') assert.deepEqual(await page.locator('.playlist-position').allTextContents(), ['1', '2', '3']);
            if (surface === 'history') assert.equal(await page.locator('[data-collection-action=remove]').count(), total);
            assert.deepEqual(errors, []);
            await context.close();
        }
        for (const fixture of ['clips-ai-thumbnails', 'channel-clips-ai-thumbnails']) {
            const {page, context, errors} = await pageFor(engine, {fixture, width: 1280, javascript: false});
            assert.equal(await page.locator('.media-item[data-kind=clip]').count(), 1);
            await assertQuietAiThumbnails(page, 1);
            assert.equal(await page.locator('.media-item[data-kind=clip] .thumbnail img').count(), 0);
            assert.deepEqual(errors, []);
            await context.close();
        }
    });

    test(`${engine}: AI channel filter watch queues preserve duplicate occurrences and advancement`, async () => {
        for (const thin of [false, true]) {
            for (const width of [1280, 1440]) {
                const queue = JSON.parse(fs.readFileSync(path.join(generated, `queue-ai-thumbnails-diary${thin ? '-thin' : ''}.json`)));
                const fixture = 'watch-dark';
                const {page, context, errors, requests} = await pageFor(engine, {fixture, queue, width});
                await page.locator('.queue-row').first().waitFor({state: 'attached'});
                await assertQuietAiThumbnails(page, 3, '#playlist .ai-thumbnail');
                assert.equal(await page.locator('.queue-row').count(), 4);
                assert.deepEqual(await page.locator('.queue-row').evaluateAll(rows => rows.map(row => row.dataset.index)), ['0', '1', '2', '3']);
                assert.equal(await page.locator('.queue-row[data-video-id="2isYuQZMbdU"]').count(), 2);
                assert.equal(await page.locator('.queue-row').nth(1).locator('img').count(), 0);
                assert.ok(!requests.some(url => /\/vi\/previous001\//.test(url)));
                assert.equal(await page.locator('#playlist [aria-current]').getAttribute('href'), '/watch?v=2isYuQZMbdU&list=PLfixture&index=2');
                const next = new URL(await page.locator('#queue-navigation [data-direction="next"]').getAttribute('href'), 'https://invidious.test');
                assert.equal(next.searchParams.get('v'), 'nextvideo01');
                assert.equal(next.searchParams.get('index'), '3');
                if (width === 320 && !thin) await page.locator('#playlist-panel').screenshot({path: path.join(artifacts, `${engine}-ai-queue-diary.png`)});
                assert.deepEqual(errors, []);
                await context.close();
            }
        }
    });

    test(`${engine}: one shared design and the color category submit without retired theme fields`, async () => {
        for (const javascript of [true, false]) {
            const { page, context, requests, errors } = await pageFor(engine, { fixture: 'preferences', javascript, width: 1280 });
            assert.equal(await page.locator('[name="theme"], [name^="theme_random"], .theme-picker, .theme-card').count(), 0);
            assert.equal(await page.locator('body').getAttribute('data-theme'), null);
            assert.equal(requests.some(url => /^\/themes\//.test(url)), false);
            assert.equal(await page.locator('link[href*="/css/foundation.css"]').count(), 1);
            assert.ok(!requests.some(url => url.includes('preview.webp') || url.includes('theme-picker')));
            await page.locator('#setting-dark_mode').selectOption('light');
            const posted = page.waitForRequest(request => request.method() === 'POST');
            await page.getByRole('button', { name: 'Save preferences', exact: true }).click();
            const data = new URLSearchParams((await posted).postData());
            assert.equal(data.get('dark_mode'), 'light');
            for (const key of ['theme', 'theme_random', 'theme_random_interval_hours', 'theme_random_next_at']) assert.equal(data.has(key), false);
            assert.deepEqual(errors, []);
            await context.close();
        }
    });
    test(`${engine}: Light, Dark and System palettes follow explicit modes and keyboard color selection`, async () => {
        for (const [mode, systemTheme, expected] of [['light', 'dark', 'light'], ['dark', 'light', 'dark'], ['auto', 'dark', 'dark'], ['auto', 'light', 'light']]) {
            const { page, context } = await pageFor(engine, { fixture: `browse-${mode}`, systemTheme });
            assert.equal(await page.locator('body').evaluate(el => getComputedStyle(el).colorScheme), expected);
            await page.locator('.header-account>summary').click();
            await page.locator('#toggle_theme').click();
            assert.equal(await page.locator('link[href*="/themes/"]').count(), 0);
            assert.equal(await page.locator('body').getAttribute('data-density'), null);
            await context.close();
        }
        const { page, context } = await pageFor(engine, { fixture: 'preferences' });
        await page.locator('#setting-dark_mode').focus();
        await page.keyboard.press('ArrowUp');
        assert.equal(await page.locator('#setting-dark_mode').inputValue(), 'light');
        await context.close();
    });
    test(`${engine}: shared player preserves actual playback, pause and rate on pointer and touch desktops`, async () => {
        for (const width of [1280, 1440]) {
            const { page, context, errors } = await pageFor(engine, { fixture: 'watch-light', realPlayer: true, width, touch: width === 1280 });
            await page.waitForFunction(() => window.player && typeof player.play === 'function');
            await page.evaluate(() => { player.muted(true); player.play(); });
            await page.waitForFunction(() => player.currentTime() > 0.1);
            await page.evaluate(() => { player.pause(); player.currentTime(1); player.playbackRate(1.5); });
            assert.equal(await page.evaluate(() => player.paused()), true);
            assert.equal(await page.evaluate(() => player.playbackRate()), 1.5);
            await page.waitForFunction(() => player.currentTime() >= 0.9);
            assert.deepEqual(errors, []);
            await context.close();
        }
    });
    test(`${engine}: actual Video.js player retains playback, seeking and controls`, async () => {
        for (const [fixture,width,height,touch] of [['watch-dark',1440,1000,false],['watch-dark',1280,900,true],['embed-mobile',320,700,true],['embed-mobile',390,844,true],['watch-dark',1920,1080,false]]) {
            const { page, context, errors } = await pageFor(engine, {fixture,route:fixture==='embed-mobile'?'embed/2isYuQZMbdU':undefined,realPlayer:true,touch,width,height});
            await page.waitForFunction(() => window.player && typeof player.play === 'function');
            await page.evaluate(() => { player.muted(true); player.play(); });
            await page.waitForFunction(() => player.currentTime() > 0.1, { timeout: 10000 });
            await page.evaluate(() => { player.pause(); player.currentTime(1); player.playbackRate(1.5); });
            assert.equal(await page.evaluate(() => player.paused()), true);
            assert.equal(await page.evaluate(() => player.playbackRate()), 1.5);
            await page.waitForFunction(() => player.currentTime() >= 0.9);
            assert.ok(await page.evaluate(() => player.currentTime() >= 0.9));
            assert.equal(await page.locator('.vjs-fullscreen-control').count(), 1);
            assert.equal(await page.locator('.vjs-remaining-time').count(), 0);
            assert.equal(await page.locator('button.vjs-captions-button').count(), 0);
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
            const playerBox = await page.locator('#player').boundingBox();
            const fullBox = await page.locator('.vjs-fullscreen-control').boundingBox();
            assert.ok(fullBox.width >= 32 && fullBox.height >= (touch ? 30 : 32));
            assert.ok(fullBox.x >= playerBox.x && fullBox.x + fullBox.width <= playerBox.x + playerBox.width + 1);
            assert.equal(await page.locator('.vjs-theater-control').isVisible(), fixture==='watch-dark'&&!touch);
            await page.screenshot({ path: path.join(artifacts, `${engine}-actual-player-${width}.png`) });
            if ([390, 1440].includes(width)) await page.screenshot({ path: path.join(artifacts, `${engine}-actual-player-${touch ? 'mobile' : 'desktop'}.png`) });
            assert.deepEqual(errors, []);
            await context.close();
        }
    });

    test(`${engine}: caption backgrounds honor appearance without darkening overlapping rows`, async () => {
        for (const [fixture,touch,width] of [['watch-single',false,1440],['embed-mobile',false,1280],['embed-mobile',true,390]]) {
            const {page, context, errors} = await pageFor(engine, {
                fixture, touch, width, height:fixture==='embed-mobile'?500:900, realPlayer:true,
                route:fixture==='embed-mobile'?'embed/2isYuQZMbdU':undefined,
                captionVtt:'WEBVTT\n\n00:00.000 --> 00:02.000\nFirst caption row\nSecond caption row\n\n00:02.000 --> 00:03.000 size:35%\nA long caption that wraps onto several lines when the player becomes narrow enough to need wrapping.\n'
            });
            await page.evaluate(async () => {player.muted(true); await player.play();});
            await page.waitForFunction(() => player.currentTime()>.1);
            const mobile = await page.locator('.vjs-mobile-settings').count();
            await page.locator(mobile ? '.vjs-mobile-settings' : '.vjs-desktop-settings').click();
            const selection = page.locator(mobile ? '.mobile-player-settings' : '.player-settings-panel');
            await selection.getByRole(mobile ? 'button' : 'menuitem', {name:/^Captions/}).click();
            await selection.getByRole(mobile ? 'button' : 'menuitemradio', {name:'English',exact:true}).click();
            await selection.getByRole('button', {name:'Close',exact:true}).click();
            await page.locator('.vjs-text-track-cue').waitFor();
            await page.evaluate(() => {player.pause();player.currentTime(.25);});
            await page.waitForFunction(() => !player.seeking() && Math.abs(player.currentTime()-.25)<.01);
            assert.equal(await page.locator('.vjs-captions-button').count(), 0);
            const chrome = await page.evaluate(() => {
                const bar = player.getChild('controlBar'), children = bar.children();
                return children[children.indexOf(bar.getChild('Spacer')) + 1].hasClass('vjs-refresh-buffer');
            });
            assert.equal(chrome, true);
            assert.equal(await page.locator('.invidious-caption-backgrounds').evaluate(el => el.style.opacity), '1');
            const opacities = touch ? ['1','0.5','0'] : fixture==='embed-mobile' ? ['1','0','0.5'] : ['0','0.5','1'];
            let geometry;
            for (const color of ['#000','#F00']) for (const opacity of opacities) {
                const panel = await openCaptionAppearance(page);
                await panel.locator('.vjs-font-percent select').selectOption('0.50');
                await panel.locator('.vjs-bg-color > select').selectOption(color);
                await panel.locator('.vjs-bg-opacity select').selectOption(opacity);
                await panel.locator('.vjs-done-button').click();
                await panel.getByRole('button', {name:'Close',exact:true}).click();
                const pixels = await captionBackgroundPixels(page);
                const rgb = color==='#000'?[0,0,0]:[255,0,0];
                const expected = rgb.map((value,i) => Math.round(value*Number(opacity)+[144,160,176][i]*(1-Number(opacity))));
                assert.deepEqual(pixels[0], pixels[1], `${fixture}: overlap has the same opacity`);
                assert.ok(pixels[0].every((value,i) => Math.abs(value-expected[i])<=1), JSON.stringify({fixture,color,opacity,pixels,expected}));
                const next = await page.locator('.vjs-text-track-cue > div').evaluate(el => Array.from(el.getClientRects(),rect=>({x:rect.x,y:rect.y,width:rect.width,height:rect.height})));
                if (geometry) assert.deepEqual(next, geometry, 'appearance modes preserve row spacing');
                geometry = next;
                if (color==='#000' && opacity==='0.5') {
                    await page.locator('#player').screenshot({path:path.join(artifacts,`${engine}-caption-backgrounds-semi-${touch?'touch':fixture}.png`)});
                }
            }
            await page.locator('#player').screenshot({path:path.join(artifacts,`${engine}-caption-backgrounds-${touch?'touch':fixture}.png`)});
            await page.reload();
            await page.waitForFunction(() => window.player && player.isReady_);
            assert.equal(await page.evaluate(() => player.getChild('textTrackSettings').getValues().backgroundOpacity), opacities[opacities.length-1]);
            assert.equal(await page.evaluate(() => player.getChild('textTrackSettings').getValues().backgroundColor), '#F00');
            await page.evaluate(async () => {player.muted(true);await player.play();});
            await page.evaluate(() => Array.from(player.textTracks()).forEach(track => {if (track.kind==='captions') track.mode='disabled';}));
            await page.locator('#player').focus();
            await page.keyboard.press('c');
            await page.waitForFunction(() => document.querySelectorAll('.invidious-caption-backgrounds > div').length===2);
            assert.equal(await page.locator('.invidious-caption-backgrounds').evaluate(el=>el.style.opacity), opacities[opacities.length-1]);
            await page.evaluate(() => {player.pause();player.currentTime(.25);});
            await page.keyboard.press('c');
            await page.waitForFunction(() => !document.querySelector('.invidious-caption-backgrounds > div'));
            await page.keyboard.press('c');
            await page.locator('.vjs-text-track-cue').waitFor();
            await page.evaluate(() => player.currentTime(2.25));
            await page.waitForFunction(() => document.querySelector('.vjs-text-track-cue')?.textContent.startsWith('A long caption'));
            await page.setViewportSize({width:touch?320:640,height:900});
            await page.waitForFunction(() => {
                const text = document.querySelector('.vjs-text-track-cue > div');
                const shapes = Array.from(document.querySelectorAll('.invidious-caption-backgrounds > div'), el=>el.getBoundingClientRect());
                return text.getClientRects().length>1 && Array.from(text.getClientRects()).every((rect,i) => shapes[i] && Math.abs(rect.x-shapes[i].x)<1 && Math.abs(rect.y-shapes[i].y)<1 && Math.abs(rect.width-shapes[i].width)<1);
            });
            await page.evaluate(() => player.currentTime(3.5));
            await page.waitForFunction(() => !document.querySelector('.invidious-caption-backgrounds > div'));
            assert.deepEqual(errors, []);
            await page.evaluate(() => player.dispose());
            await context.close();
        }
    });

    test(`${engine}: separate caption cues composite above windows and follow fullscreen geometry`, async () => {
        const {page, context, errors} = await pageFor(engine, {
            fixture:'watch-single', realPlayer:true,
            captionVtt:'WEBVTT\n\n00:00.000 --> 00:04.000\nFirst\n\n00:00.000 --> 00:04.000\nSecond\n'
        });
        await page.evaluate(async () => {
            player.muted(true); await player.play();
            Array.from(player.textTracks()).find(track=>track.label==='English').mode='showing';
        });
        await page.waitForFunction(() => document.querySelectorAll('.vjs-text-track-cue').length===2);
        await page.evaluate(() => {player.pause();player.currentTime(.3);});
        const panel = await openCaptionAppearance(page);
        await panel.locator('.vjs-font-percent select').selectOption('4.00');
        await panel.locator('.vjs-bg-color > select').selectOption('#F00');
        await panel.locator('.vjs-bg-opacity select').selectOption('0.5');
        await panel.locator('.vjs-window-color > select').selectOption('#00F');
        await panel.locator('.vjs-window-opacity select').selectOption('1');
        await panel.locator('.vjs-text-opacity select').selectOption('0.5');
        await panel.locator('.vjs-done-button').click();
        await panel.getByRole('button', {name:'Close',exact:true}).click();
        assert.equal(await page.locator('.vjs-text-track-cue > div').first().evaluate(el=>getComputedStyle(el).color), 'rgba(255, 255, 255, 0.5)');
        const textStyle = await page.addStyleTag({content:'.vjs-text-track-cue>div{color:transparent!important;text-shadow:none!important}'});
        const pixels = await captionBackgroundPixels(page);
        assert.deepEqual(pixels[0], pixels[1], 'separate overlapping cues have equal opacity');
        assert.ok(pixels[0].every((value,i)=>Math.abs(value-[128,0,127][i])<=1), JSON.stringify(pixels));
        await textStyle.evaluate(el=>el.remove());
        await page.locator('#player').screenshot({path:path.join(artifacts,`${engine}-caption-backgrounds-separate-cues.png`)});
        await page.evaluate(()=>player.userActive(true));
        await page.locator('.vjs-fullscreen-control').click();
        await page.waitForFunction(()=>player.isFullscreen());
        await page.waitForFunction(()=>{
            const texts=Array.from(document.querySelectorAll('.vjs-text-track-cue > div')).flatMap(el=>Array.from(el.getClientRects()));
            const shapes=Array.from(document.querySelectorAll('.invidious-caption-backgrounds > div'),el=>el.getBoundingClientRect());
            return texts.length===shapes.length && texts.every((rect,i)=>Math.abs(rect.x-shapes[i].x)<1&&Math.abs(rect.y-shapes[i].y)<1&&Math.abs(rect.width-shapes[i].width)<1);
        });
        await page.evaluate(()=>{player.exitFullscreen();});
        await page.waitForFunction(()=>!player.isFullscreen());
        const defaults = await openCaptionAppearance(page);
        await defaults.locator('.vjs-default-button').click();
        assert.equal(await page.locator('.invidious-caption-backgrounds').evaluate(el=>el.style.opacity), '1');
        assert.equal(await page.locator('.invidious-caption-backgrounds').evaluate(el=>el.style.color), 'rgb(0, 0, 0)');
        await defaults.locator('.vjs-done-button').click();
        await defaults.getByRole('button', {name:'Close',exact:true}).click();
        await page.evaluate(()=>player.dispose());
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: buffer refresh reloads the selected source and restores playback`, async () => {
        for (const fixture of ['watch-single', 'embed-mobile']) {
            const {page, context, errors, requests} = await pageFor(engine, {
                fixture, realPlayer: true, extraQuality: true,
                route: fixture === 'embed-mobile' ? 'embed/2isYuQZMbdU' : undefined
            });
            assert.equal(await page.locator('.vjs-desktop-settings').count(), 1);

            await page.evaluate(() => {
                player.muted(true); player.volume(.4); player.play();
            });
            await page.waitForFunction(() => player.currentTime() > .1);
            await page.evaluate(() => {
                player.pause(); player.currentTime(1);
                const selector = player.getChild('controlBar').getChild('qualitySelector');
                selector.items.find(item => item.source.label === 'high').handleClick();
                player.ready(() => player.load());
            });
            await page.waitForFunction(() => player.currentSource().label === 'high' && player.currentTime() >= .9, null, {timeout: 10000}).catch(async () => {
                throw new Error(JSON.stringify(await page.evaluate(() => ({
                    source: player.currentSource(), time: player.currentTime(), paused: player.paused(),
                    ready: player.readyState(), error: player.error()
                }))));
            });
            await page.evaluate(() => {
                player.playbackRate(1.5);
                player.hasStarted(true);
                const caption = Array.from(player.textTracks()).find(track => track.kind === 'captions');
                if (caption) caption.mode = 'showing';
            });
            const before = requests.filter(path => path.startsWith('/latest_version')).length;
            const source = await page.evaluate(() => player.currentSrc());
            await page.evaluate(() => { window.refreshEmptied = []; player.on('emptied', () => {
                window.refreshEmptied.push(player.tech({IWillNotUseThisInPlugins: true}).el().buffered.length);
            }); player.userActive(true); });
            await openPlayerAdvancedAction(page, 'Refresh video buffer');
            await page.waitForFunction(() => window.refreshEmptied.length && player.currentTime() >= .9 && player.readyState() >= 1);
            assert.equal(await page.evaluate(() => player.currentSrc()), source);
            assert.equal(await page.evaluate(() => player.currentSource().label), 'high');
            assert.ok(requests.filter(path => path.startsWith('/latest_version')).length > before);
            assert.ok((await page.evaluate(() => window.refreshEmptied)).includes(0));
            assert.equal(await page.evaluate(() => player.paused()), true);
            assert.equal(await page.evaluate(() => player.playbackRate()), 1.5);
            assert.equal(await page.evaluate(() => player.volume()), .4);
            assert.equal(await page.evaluate(() => player.muted()), true);
            assert.equal(await page.evaluate(() => Array.from(player.textTracks()).find(track => track.mode === 'showing').label), 'English');
            assert.deepEqual(errors, []);
            await context.close();
        }
    });

    test(`${engine}: mobile refresh is in settings on watch and embed players`, async () => {
        for (const fixture of ['watch-single', 'embed-mobile']) {
            const {page, context, requests, errors} = await pageFor(engine, {
                fixture, realPlayer: true, touch: true, width: fixture==='embed-mobile'?390:1280, height:844,
                route: fixture === 'embed-mobile' ? 'embed/2isYuQZMbdU' : undefined
            });
            assert.equal(await page.locator('.vjs-refresh-buffer').isVisible(), false);
            await page.evaluate(() => { player.muted(true); player.play(); });
            await page.waitForFunction(() => player.currentTime() > .1);
            const source = await page.evaluate(() => player.currentSrc());
            const before = requests.filter(path => path.startsWith('/latest_version')).length;
            await page.locator('.vjs-mobile-settings').tap();
            const panel = page.locator('.mobile-player-settings');
            const mediaRequest = page.waitForRequest(request => new URL(request.url()).pathname === '/latest_version');
            await panel.getByRole('button', {name: 'Refresh video buffer'}).tap();
            await mediaRequest;
            await panel.waitFor({state: 'hidden'});
            await page.waitForFunction(() => player.currentTime() > .1 && !player.paused());
            assert.equal(await page.evaluate(() => player.currentSrc()), source);
            assert.ok(requests.filter(path => path.startsWith('/latest_version')).length > before);
            if (fixture === 'watch-single') {
                await page.evaluate(() => { video_data.local_disabled = true; player.error({code: MediaError.MEDIA_ERR_DECODE}); player.userActive(true); });
                await page.locator('.vjs-mobile-settings').tap();
                const retry = page.waitForRequest(request => new URL(request.url()).pathname === '/latest_version');
                await page.locator('.mobile-player-settings').getByRole('button', {name: 'Refresh video buffer'}).tap();
                await retry;
                await page.waitForFunction(() => !player.error() && !player.paused());
            }
            assert.deepEqual(errors, []);
            await context.close();
        }
    });

    test(`${engine}: refresh can retry a player error and then refresh again`, async () => {
        const {page, context, requests, errors} = await pageFor(engine, {fixture: 'watch-single', realPlayer: true});
        await page.evaluate(() => { player.muted(true); player.play(); });
        await page.waitForFunction(() => player.currentTime() > .1);
        await page.evaluate(() => { video_data.local_disabled = true; player.error({code: MediaError.MEDIA_ERR_DECODE}); player.userActive(true); });
        assert.equal(await page.evaluate(() => player.error().code), 3);
        assert.equal(await page.locator('.vjs-desktop-settings').isVisible(),true);
        const before = requests.filter(path => path.startsWith('/latest_version')).length;
        const firstRequest = page.waitForRequest(request => new URL(request.url()).pathname === '/latest_version', {timeout: 5000}).then(() => true, () => false);
        await openPlayerAdvancedAction(page,'Refresh video buffer');
        assert.ok(await firstRequest);
        await page.waitForFunction(() => !player.error() && !player.paused() && player.currentTime() > .1);
        assert.ok(requests.filter(path => path.startsWith('/latest_version')).length > before);
        const secondRequest = page.waitForRequest(request => new URL(request.url()).pathname === '/latest_version');
        await openPlayerAdvancedAction(page,'Refresh video buffer');
        await secondRequest;
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: refresh restores DASH quality and audio after tracks are recreated`, async () => {
        const {page, context, errors} = await pageFor(engine, {
            fixture: 'watch-single', realPlayer: true, videoData: {params: {quality: 'dash'}}
        });
        await page.evaluate(() => {
            player.muted(true); player.play();
        });
        await page.waitForFunction(() => player.currentTime() > .1);
        await page.evaluate(() => {
            const levels = player.qualityLevels();
            [360, 720].forEach(height => {
                let enabled = height === 720;
                levels.addQualityLevel({id: String(height), height, bitrate: height * 1000,
                    enabled: value => value === undefined ? enabled : (enabled = value)});
            });
            InvidiousStreamMenus.selectManualQuality(player, Array.from(levels).find(level => level.height === 720));
            player.audioTracks().addTrack(new videojs.AudioTrack({id: 'en', kind: 'main', label: 'English', language: 'en'}));
            player.audioTracks().addTrack(new videojs.AudioTrack({id: 'id', kind: 'alternative', label: 'Indonesian', language: 'id', enabled: true}));
            player.one('loadstart', () => {
                Array.from(levels).forEach(level => levels.removeQualityLevel(level));
                [360, 720].forEach(height => {
                    let enabled = true;
                    levels.addQualityLevel({id: String(height), height, bitrate: height * 1000,
                        enabled: value => value === undefined ? enabled : (enabled = value)});
                });
                player.audioTracks().addTrack(new videojs.AudioTrack({id: 'en', kind: 'main', label: 'English', language: 'en', enabled: true}));
                player.audioTracks().addTrack(new videojs.AudioTrack({id: 'id', kind: 'alternative', label: 'Indonesian', language: 'id'}));
            });
            player.refreshBuffer();
        });
        await page.waitForFunction(() => player.readyState() >= 1 &&
            Array.from(player.qualityLevels()).length === 2 &&
            Array.from(player.qualityLevels()).find(level => level.height === 720).enabled &&
            !Array.from(player.qualityLevels()).find(level => level.height === 360).enabled &&
            Array.from(player.audioTracks()).some(track => track.id === 'id' && track.enabled));
        assert.deepEqual(errors, []);
        await context.close();
    });





    test(`${engine}: theater control preserves paused idle state and keyboard access`, async () => {
        const { page, context, errors } = await pageFor(engine, { realPlayer: true });
        await page.evaluate(() => { player.muted(true); player.play(); });
        await page.waitForFunction(() => player.currentTime() > 0.1);
        await page.evaluate(() => player.pause());
        const wide = page.locator('.vjs-theater-control');
        assert.match(await wide.getAttribute('title'),/theater/i);
        assert.equal(await page.locator('.watch-actions #wide-player').count(), 0);
        const before = await page.locator('#player-container').boundingBox();
        assert.equal(await wide.getAttribute('aria-pressed'), 'false');
        await wide.click();
        assert.equal(await wide.getAttribute('aria-pressed'), 'true');
        assert.ok((await page.locator('#player-container').boundingBox()).width > before.width);
        await wide.click();
        assert.equal(await wide.getAttribute('aria-pressed'), 'false');
        const wideBox = await wide.boundingBox();
        const fullBox = await page.locator('.vjs-fullscreen-control').boundingBox();
        assert.ok(wideBox.x + wideBox.width <= fullBox.x + 1);
        assert.ok(wideBox.width >= 32 && wideBox.height >= 32);
        await page.mouse.move(0, 0);
        await page.waitForFunction(() => !player.userActive(), null, { timeout: 6000 });
        await page.waitForFunction(() => getComputedStyle(player.controlBar.el()).opacity === '0');
        assert.equal(await page.evaluate(() => player.paused()), true);
        await page.mouse.move(before.x + 100, before.y + 100, { steps: 5 });
        await page.waitForFunction(() => getComputedStyle(player.controlBar.el()).opacity === '1');
        // Keyboard focus must keep the focused control accessible during inactivity.
        await page.keyboard.press('Tab');
        await wide.focus();
        await page.evaluate(() => player.userActive(false));
        assert.equal(await wide.isVisible(), true);
        await page.keyboard.press('Enter');
        assert.equal(await wide.getAttribute('aria-pressed'), 'true');
        assert.equal(await page.evaluate(() => player.paused()), true);
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: hierarchical player Settings keeps explicit speed choices and returns keyboard focus`, async () => {
        const {page, context, errors} = await pageFor(engine, {realPlayer:true});
        await page.evaluate(async()=>{player.muted(true);await player.play();player.pause();player.userActive(true);});
        const gear=page.locator('.vjs-desktop-settings'),panel=page.locator('.player-settings-panel');
        await gear.hover(); assert.equal(await panel.isVisible(),false);
        await gear.click(); await panel.getByRole('menuitem',{name:/^Playback speed,/}).click();
        await panel.getByRole('menuitemradio',{name:'1.5×',exact:true}).hover();
        assert.equal(await page.evaluate(()=>player.playbackRate()),1);
        await panel.getByRole('menuitemradio',{name:'1.5×',exact:true}).click();
        await page.waitForFunction(()=>player.playbackRate()===1.5);
        await panel.getByRole('menuitem',{name:/^Playback speed,/}).click();
        await page.mouse.move(0,0); assert.equal(await panel.isVisible(),true);
        assert.equal(await panel.getByRole('menuitemradio',{name:'1.5×',exact:true}).getAttribute('aria-checked'),'true');
        await panel.getByRole('menuitemradio',{name:'1.25×',exact:true}).click();
        await page.waitForFunction(()=>player.playbackRate()===1.25); await page.keyboard.press('Escape');
        assert.equal(await panel.isVisible(),false);
        assert.equal(await gear.evaluate(el=>document.activeElement===el),true);
        assert.equal(await page.evaluate(()=>player.paused()),true);
        assert.deepEqual(errors,[]); await context.close();
    });

    test(`${engine}: history search by title or channel`, async () => {
        const result = await pageFor(engine, { fixture: 'history-search', javascript: false });
        assert.equal(await result.page.locator('.media-item').count(), 1);
        assert.match(await result.page.locator('.media-item').textContent(), /Studio North/);
        assert.equal(await result.page.locator('#history-search').inputValue(), 'STUDIO north');
        assert.equal(await result.page.getByRole('link', { name: 'Clear search', exact: true }).getAttribute('href'), '/feed/history');
        await result.page.locator('#history-search').fill('Light & color');
        await Promise.all([
            result.page.waitForURL(url => url.pathname === '/feed/history' && url.searchParams.get('q') === 'Light & color'),
            result.page.locator('form[action="/feed/history"] button').click()
        ]);
        assert.equal(new URL(result.page.url()).searchParams.has('page'), false);
        assert.equal(result.requests.some(url => url.startsWith('/api/v1/videos/')), false);
        assert.deepEqual(result.errors, []);
        await result.context.close();
        const empty = await pageFor(engine, { fixture: 'history-no-matches', width: 1280 });
        assert.equal(await empty.page.locator('.media-item').count(), 0);
        assert.equal(await empty.page.locator('.history-group').count(), 0);
        assert.equal(await empty.page.getByText('No videos match your search.', { exact: true }).isVisible(), true);
        assert.equal(await empty.page.locator('#history-search').inputValue(), '<unmatched>');
        assert.deepEqual(empty.errors, []);
        await empty.context.close();
    });

    test(`${engine}: cached history titles and compact desktop playlist library`, async () => {
        const history = await pageFor(engine, { fixture: 'history', route: 'feed/history' });
        const cards = history.page.locator('.media-item');
        assert.match(await cards.nth(0).textContent(), /A journey through light/);
        assert.match(await cards.nth(1).textContent(), /Light <study> & color/);
        assert.match(await cards.nth(2).textContent(), /Watch date unknown/);
        assert.equal(await cards.nth(0).locator('a[href="/channel/UCfixture"]').count(), 1);
        assert.match(await cards.nth(0).textContent(), /2026-08-01/);
        assert.deepEqual(await history.page.locator('.history-group h2').allTextContents(), ['Today', 'Yesterday', 'Older']);
        assert.equal(await cards.nth(2).locator('img').count(), 1);
        assert.equal(history.requests.some(url => url.startsWith('/api/v1/videos/')), false);
        assert.deepEqual(history.errors, []);
        await history.page.screenshot({ path: path.join(artifacts, `history-${engine}.png`), fullPage: true });
        await history.page.route('**/watch_ajax?**', route => route.fulfill({ status: 500, body: '{}' }));
        await cards.nth(0).locator('.video-context>summary').press('Home');
        await cards.nth(0).locator('[data-collection-action=remove] button').click();
        await history.page.waitForFunction(()=>document.querySelector('[data-collection-status]').textContent===InvidiousUI.label('error'));
        assert.equal(await history.page.locator('.history-group').first().isVisible(), true);
        await history.page.route('**/watch_ajax?**', route => route.fulfill({ status: 200, body: '{}' }));
        await cards.nth(0).locator('.video-context>summary').press('Home');
        await cards.nth(0).locator('[data-collection-action=remove] button').click();
        await history.page.waitForFunction(() => document.querySelectorAll('.history-group').length === 2);
        assert.equal(await history.page.locator('.history-group h2').first().textContent(), 'Yesterday');
        await history.context.close();
        for (const fixture of ['history-empty', 'history-thin']) {
            const variant = await pageFor(engine, { fixture, width: 1280, javascript: false });
            assert.equal(await variant.page.locator('.media-item .thumbnail img').count(), fixture === 'history-empty' ? 0 : 3);
            assert.equal(await variant.page.locator('.history-group').count(), fixture === 'history-empty' ? 0 : 3);
            assert.deepEqual(variant.errors, []);
            await variant.context.close();
        }
        const library = await pageFor(engine, { fixture: 'playlist-library' });
        const image = library.page.locator('.playlist-library-card .thumbnail').first();
        assert.ok((await image.boundingBox()).width < 420);
        await library.page.setViewportSize({ width: 1280, height: 844 });
        assert.ok((await image.boundingBox()).width >= 240);
        assert.deepEqual(library.errors, []);
        await library.context.close();
    });

    test(`${engine}: mobile paused controls hide, wake on tap, and keep menus usable`, async () => {
        const { page, context, errors } = await pageFor(engine, {fixture:'embed-mobile',route:'embed/2isYuQZMbdU', realPlayer: true, touch: true, width: 390, height: 844 });
        await page.evaluate(() => { player.muted(true); player.play(); });
        await page.waitForFunction(() => player.currentTime() > 0.1);
        await page.evaluate(() => player.pause());
        await page.waitForFunction(() => !player.userActive(), null, { timeout: 6000 });
        await page.locator('.vjs-mobile-settings').waitFor({ state: 'hidden' });
        const box = await page.locator('#player').boundingBox();
        await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
        await page.waitForFunction(() => player.userActive());
        await page.locator('.vjs-mobile-settings').waitFor({ state: 'visible' });
        assert.equal(await page.locator('.vjs-mobile-settings').isVisible(), true);
        assert.equal(await page.evaluate(() => player.paused()), true);
        await page.locator('.vjs-mobile-settings').tap();
        assert.deepEqual(errors, []);
        const panel = page.locator('.mobile-player-settings');
        await panel.waitFor({state: 'visible'});
        const panelBox = await panel.boundingBox();
        assert.equal(panelBox.width, 390);
        assert.equal(panelBox.height, 844);
        await panel.getByRole('button', {name: /Playback speed/}).tap();
        await panel.getByRole('button', {name: '1.5x', exact: true}).tap();
        await page.waitForFunction(() => player.playbackRate() === 1.5);
        assert.equal(await page.evaluate(() => player.playbackRate()), 1.5);
        assert.equal(await page.evaluate(() => player.paused()), true);
        await page.setViewportSize({width: 844, height: 390});
        await page.waitForFunction(() => document.querySelector('.mobile-player-settings').getBoundingClientRect().height === 390);
        await page.screenshot({path: path.join(artifacts, `${engine}-player-mobile-menu.png`)});
        await panel.getByRole('button', {name: 'Close', exact: true}).tap();
        await panel.waitFor({state: 'hidden'});
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: mobile video taps toggle all controls while playing`, async () => {
        const { page, context, errors } = await pageFor(engine, {fixture:'embed-mobile',route:'embed/2isYuQZMbdU', realPlayer: true, touch: true, mobileUserAgent: true, width: 390, height: 844 });
        await page.evaluate(() => { player.muted(true); player.loop(true); player.play(); });
        await page.waitForFunction(() => player.currentTime() > 0.1);
        await page.waitForFunction(() => !player.userActive(), null, { timeout: 6000 });
        const box = await page.locator('#player').boundingBox();
        await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 3);
        await page.waitForFunction(() => player.userActive());
        await page.locator('.vjs-touch-overlay.show-play-toggle').waitFor({ state: 'attached' });
        await page.locator('.vjs-mobile-settings').waitFor({ state: 'visible' });
        assert.equal(await page.locator('.vjs-mobile-settings').isVisible(), true);
        await page.touchscreen.tap(box.x + box.width / 4, box.y + box.height / 3);
        await page.waitForFunction(() => !player.userActive());
        await page.locator('.vjs-mobile-settings').waitFor({ state: 'hidden' });
        await page.waitForFunction(() => getComputedStyle(document.querySelector('.vjs-touch-overlay .vjs-play-control')).opacity === '0');
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: queue selects a repeated occurrence, and keeps recommendations separate`, async () => {
        const {page,context,errors} = await pageFor(engine,{realPlayer:true});
        await page.locator('.queue-row a[aria-current]').waitFor();
        assert.equal(await page.locator('.queue-row:has([aria-current])').getAttribute('data-index'),'2');
        assert.equal(await page.locator('.queue-row [aria-current]').count(),1);
        assert.match(await page.locator('[data-direction=previous]').getAttribute('href'),/index=1/);
        assert.match(await page.locator('[data-direction=next]').getAttribute('href'),/index=3/);
        assert.equal(await page.locator('#queue-title').textContent(),'Light & motion <study>');
        assert.equal(await page.locator('#queue-title').getAttribute('title'),'Light & motion <study>');
        assert.equal(await page.locator('.recommendations a[href*="list="]').count(),0);
        await Promise.all([page.waitForURL(url=>url.searchParams.get('v')==='nextvideo01'),page.evaluate(()=>player.trigger('ended'))]);
        assert.equal(new URL(page.url()).searchParams.get('index'),'3');
        assert.equal(new URL(page.url()).searchParams.get('list'),'PLfixture');
        assert.deepEqual(errors,[]);await context.close();
    });

    test(`${engine}: queue failure is retryable and does not enable recommendation autoplay`, async () => {
        const {page,context,errors,queueCalls} = await pageFor(engine,{realPlayer:true,queueError:3});
        await page.locator('#queue-retry').waitFor({state:'visible'});
        const initial=page.url();await page.evaluate(()=>player.trigger('ended'));
        await page.waitForTimeout(100);assert.equal(page.url(),initial);assert.equal(queueCalls(),3);
        await page.locator('#queue-retry').click();await page.locator('.queue-row [aria-current]').waitFor();
        await page.evaluate(()=>get_playlist('PLfixture'));await page.waitForFunction(()=>document.querySelector('#playlist').getAttribute('aria-busy')==='false');
        assert.equal(queueCalls(),5);
        const navigations=[];page.on('request',request=>{if(request.isNavigationRequest())navigations.push(request.url());});
        await Promise.all([page.waitForURL(url=>url.searchParams.get('v')==='nextvideo01'),page.evaluate(()=>player.trigger('ended'))]);
        assert.equal(navigations.length,1);assert.equal(new URL(page.url()).searchParams.get('list'),'PLfixture');
        assert.deepEqual(errors,[]);await context.close();
    });

    test(`${engine}: missing, empty and ended queues never fall back to recommendation autoplay`, async () => {
        for (const response of [{playlistHtml:'<ol></ol>',nextVideo:null},{...queue,nextVideo:null}]) {
            const {page,context,errors}=await pageFor(engine,{realPlayer:true,queue:response});
            await page.waitForFunction(()=>document.querySelector('#playlist').getAttribute('aria-busy')==='false');
            assert.equal(await page.locator('[data-direction=next]').count(),0);assert.ok(await page.locator('#queue-status').textContent());
            const initial=page.url();await page.evaluate(()=>player.trigger('ended'));await page.waitForTimeout(100);
            assert.equal(page.url(),initial);assert.deepEqual(errors,[]);await context.close();
        }
    });

    test(`${engine}: transcript loads on demand, searches safely, seeks, caches, and retries`, async () => {
        const { page, context, errors, requests, transcriptCalls } = await pageFor(engine, { transcriptError: 1 });
        assert.equal(transcriptCalls(), 0);
        assert.equal(requests.some(url => url.startsWith('/js/transcript.js')), false);
        await page.locator('.watch-actions > .ui-menu > summary').click();
        await page.locator('#transcript-toggle').click();
        await page.waitForSelector('#transcript-retry:not([hidden])');
        await page.locator('#transcript-retry').click();
        await page.waitForSelector('.transcript-line');
        assert.equal(await page.locator('.transcript-line img').count(), 0);
        await page.locator('#transcript-search').fill('Finding');
        await page.waitForFunction(()=>document.querySelectorAll('.transcript-line').length===1);
        await page.locator('.transcript-line button').click();
        assert.equal(await page.evaluate(() => window.__time), 80);
        await page.locator('#transcript-search').fill('not present');
        await page.waitForFunction(()=>document.querySelector('#transcript-status').textContent==='No matching transcript lines.');
        await page.locator('#transcript-search').fill('');
        await page.locator('#transcript-language').selectOption({ index: 1 });
        await page.waitForFunction(() => document.getElementById('transcript-status').textContent.includes('Automatically'));
        await page.locator('#transcript-language').selectOption({ index: 0 });
        assert.equal(transcriptCalls(), 3);
        await page.getByRole('button', {name: 'Close transcript'}).click();
        assert.equal(await page.locator('#transcript-panel').isVisible(), false);
        assert.equal(await page.locator('.watch-actions > .ui-menu > summary').evaluate(el => el === document.activeElement), true);
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: desktop queue remains visible, scrollable and keyboard operable after viewport changes`, async () => {
        const {page,context,errors}=await pageFor(engine,{width:1280});
        await page.locator('.queue-row').first().waitFor();assert.equal(await page.locator('#playlist').isVisible(),true);
        assert.equal(await page.locator('#queue-toggle').count(),0);
        await page.locator('.queue-row a').first().focus();assert.equal(await page.locator('.queue-row a').first().evaluate(el=>el===document.activeElement),true);
        await page.evaluate(()=>{const list=document.querySelector('#playlist'),rows=list.querySelector('ol');for(let i=0;i<8;i++)rows.appendChild(rows.lastElementChild.cloneNode(true));list.scrollTop=180;});
        const scroll=await page.locator('#playlist').evaluate(el=>el.scrollTop);assert.ok(scroll>0);
        await page.setViewportSize({width:1440,height:900});await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
        assert.equal(await page.locator('#playlist').evaluate(el=>el.scrollTop),scroll);assert.deepEqual(errors,[]);await context.close();
    });

    test(`${engine}: System follows live appearance changes while other tabs retain their color mode`, async () => {
        for (const fixture of ['browse-auto']) {
            const { page, context, requests, errors } = await pageFor(engine, { fixture, systemTheme: 'dark' });
            const stylesheet = await page.locator('link[href*="/css/foundation.css"]').getAttribute('href');
            const scheme = () => page.locator('body').evaluate(el => getComputedStyle(el).colorScheme);
            assert.equal(await scheme(), 'dark');
            await page.emulateMedia({ colorScheme: 'light' });
            assert.equal(await scheme(), 'light');
            await page.evaluate(() => document.body.classList.add('extra-class'));
            for (const [mode, css] of [['light', 'light'], ['dark', 'dark'], ['', 'light']]) {
                if (await page.locator('.header-account').getAttribute('open') === null) await page.locator('.header-account>summary').click();
                await page.locator('#toggle_theme').click();
                assert.equal(await scheme(), css);
                assert.equal(await page.locator('#toggle_theme').getAttribute('data-mode'), mode || 'system');
                assert.equal(await page.locator('link[href*="/css/foundation.css"]').getAttribute('href'), stylesheet);
                assert.ok(await page.locator('body').evaluate(el => el.classList.contains('extra-class')));
            }
            assert.ok(requests.some(url => url === '/toggle_theme?redirect=false&mode='));
            await page.reload();
            assert.equal(await page.locator('#toggle_theme').getAttribute('data-mode'), 'system');
            await page.emulateMedia({ colorScheme: 'dark' });
            assert.equal(await scheme(), 'dark');
            const otherTab = await context.newPage();
            await otherTab.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<html></html>' }));
            await otherTab.goto('https://invidious.test/other-tab');
            await otherTab.evaluate(() => localStorage.setItem('iv:browser:v2:guest:dark_mode', JSON.stringify('light')));
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
            assert.equal(await scheme(), 'dark');
            assert.equal(await page.locator('#toggle_theme').getAttribute('data-mode'), 'system');
            await otherTab.evaluate(() => localStorage.setItem('iv:browser:v2:guest:dark_mode', JSON.stringify('')));
            await page.waitForFunction(() => document.body.classList.contains('no-theme'));
            assert.equal(await scheme(), 'dark');
            assert.deepEqual(errors, []);
            await context.close();
        }
    });

    test(`${engine}: signed-in color-mode controls submit CSRF by POST with and without JavaScript`, async () => {
        for (const javascript of [true, false]) {
            const { page, context, errors } = await pageFor(engine, { fixture: 'browse-signed-in', javascript });
            await page.locator('.header-account>summary').click();
            const request = page.waitForRequest(req => new URL(req.url()).pathname === '/toggle_theme');
            await page.locator('#toggle_theme').click();
            const sent = await request;
            assert.equal(sent.method(), 'POST');
            assert.equal(new URLSearchParams(sent.postData()).get('csrf_token'), 'fixture-token');
            assert.deepEqual(errors, []);
            await context.close();
        }
    });


    test(`${engine}: no-JavaScript watch retains ordinary navigation and retired thin preferences use unified browser imagery`, async () => {
        const nojs = await pageFor(engine, { javascript: false });
        assert.equal(await nojs.page.locator('#queue-title').isVisible(), true);
        assert.equal(await nojs.page.locator('#share-video').isVisible(), false);
        assert.equal(await nojs.page.locator('#transcript-panel').isVisible(), false);
        if (await nojs.page.locator('#description-box').getAttribute('open') === null) await nojs.page.locator('#description-box > summary').click();
        assert.equal(await nojs.page.locator('#descriptionWrapper').isVisible(), true);
        await nojs.context.close();
        const thin = await pageFor(engine, { fixture: 'watch-thin' });
        await thin.page.waitForSelector('.queue-row');
        assert.ok(await thin.page.locator('.queue-row img, .recommendation img').count() > 0);
        assert.deepEqual(thin.errors, []);
        await thin.context.close();
    });

    test(`${engine}: Description reveals the original links, music and metadata together without JavaScript`, async () => {
        const {page, context} = await pageFor(engine, {fixture: 'watch-description', javascript: false});
        assert.equal(await page.locator('#description-box > summary').count(), 1);
        assert.equal(await page.locator('#description-box footer').isVisible(), false);
        assert.equal(await page.getByText('Video details', {exact: true}).count(), 0);
        await page.locator('#description-box > summary').click();
        assert.match(await page.locator('#descriptionWrapper a').getAttribute('href'), /&t=0$/);
        assert.equal(await page.locator('#description-box .music-item').isVisible(), true);
        assert.match(await page.locator('#description-box > footer #license').innerText(), /Creative Commons Attribution/);
        assert.equal(await page.locator('#description-box > footer #family_friendly').isVisible(), true);
        assert.equal(await page.locator('#description-box > footer #genre').isVisible(), true);
        assert.equal(await page.locator('#timestamp-panel').isVisible(), false);
        await context.close();
    });


}

test('navigation honors feed order and selection while retaining account tools and access rules', () => {
    const html = fs.readFileSync(path.join(generated, 'navigation-subscribed.html'), 'utf8');
    const destinations = name => Array.from(fs.readFileSync(path.join(generated, name + '.html'), 'utf8').matchAll(/<a\b[^>]*href="([^"]+)"/g), match => match[1]);
    assert.deepEqual(destinations('navigation-subscribed'), ['/feed/trending','/feed/popular','/feed/subscriptions','/feed/playlists','/feed/history','/feed/clips','/preferences?section=appearance']);
    assert.deepEqual(destinations('navigation-selected'), ['/feed/trending','/feed/popular','/feed/history','/feed/clips','/preferences?section=appearance']);
    assert.deepEqual(destinations('navigation-guest'), ['/feed/trending','/feed/popular','/preferences?section=appearance']);
    assert.deepEqual(destinations('navigation-popular-disabled'), ['/feed/trending','/feed/subscriptions','/feed/playlists','/feed/history','/feed/clips','/preferences?section=appearance']);
    assert.match(html.match(/<a\b[^>]*href="\/feed\/subscriptions"[^>]*>/)[0], /aria-current=page/);
    assert.ok(!html.includes('/subscription_manager'));
    assert.ok(!html.includes('/channel/'));
    assert.ok(!html.includes('<img'));
});

test('UI asset inventory reports current CSS/JS, icons, fonts and vendor player assets', () => {
    const list = directory => fs.existsSync(path.join(root, directory)) ? fs.readdirSync(path.join(root, directory), {withFileTypes:true}).flatMap(entry => {
        const file = directory + '/' + entry.name;
        return entry.isDirectory() ? list(file) : entry.isFile() ? [file] : [];
    }).sort() : [];
    const measure = file => {
        const data = fs.readFileSync(path.join(root, file));
        return {bytes:data.length, gzipBytes:gzipSync(data, {level:9}).length};
    };
    const inventory = directories => Object.fromEntries(directories.flatMap(list).map(file => [file, measure(file)]));
    const total = files => Object.values(files).reduce((sum, file) => ({files:sum.files + 1,bytes:sum.bytes + file.bytes,gzipBytes:sum.gzipBytes + file.gzipBytes}), {files:0,bytes:0,gzipBytes:0});
    const current = inventory(['assets/css', 'assets/js']);
    const extra = inventory(['assets/icons', 'assets/fonts']);
    const vendor = inventory(['assets/videojs']);
    const report = {
        scope:'Current file sums at gzip level 9, not per-page transfer or deployed-server measurements. First-party CSS/JS, icons/fonts and vendor player assets are reported separately.',
        total:total(current), current,
        iconsAndFonts:{total:total(extra),files:extra}, vendorPlayer:{total:total(vendor),files:vendor}
    };
    assert.ok(Object.keys(current).length > 30 && Object.keys(vendor).length > 0);
    assert.ok(Object.values(current).every(file => Number.isFinite(file.bytes) && Number.isFinite(file.gzipBytes)));
    assert.equal(Object.keys(extra).some(file => /ionicons|diary/i.test(file)), false);
    fs.writeFileSync(path.join(artifacts, 'ui-asset-report.json'), JSON.stringify(report, null, 2) + '\n');
    console.log('UI asset inventory: ' + JSON.stringify({firstParty:report.total,iconsAndFonts:report.iconsAndFonts.total,vendorPlayer:report.vendorPlayer.total}));
});

for (const engine of engines) {
    test(`${engine}: video menus support keyboard dismissal and signed-out sign-in links`, async () => {
        const { page, context, errors } = await pageFor(engine, { fixture: 'browse-dark' });
        const menu = page.locator('.video-context').first();
        await menu.locator('summary').focus();
        await page.keyboard.press('ArrowDown');
        assert.equal(await menu.getAttribute('open'), '');
        await page.waitForFunction(() => document.querySelector('.video-context[open] .video-context-actions a') === document.activeElement);
        assert.equal(await menu.locator('a').first().evaluate(el => el === document.activeElement), true);
        assert.match(await menu.getByRole('link',{name:'Add to playlist',exact:true}).getAttribute('href'), /^\/login\?referer=/);
        await page.keyboard.press('Escape');
        assert.equal(await menu.getAttribute('open'), null);
        assert.equal(await menu.locator('summary').evaluate(el => el === document.activeElement), true);
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: block removes discovery cards only after success and Undo restores them`, async () => {
        let blocked=false;
        const { page, context } = await pageFor(engine, { fixture: 'd6-block-context-popular' });
        let fail = true;
        const changes = [];
        await page.route('**/blocked_channels?*', route => {
            changes.push(new URLSearchParams(route.request().postData()));
            if(!fail)blocked=changes.at(-1).get('action')==='block';
            return route.fulfill({ status: fail ? 400 : 200, contentType: 'application/json', body: JSON.stringify({blocked: changes.at(-1).get('action') === 'block'}) });
        });
        const menu = page.locator('.video-context').first();
        await menu.locator('summary').click();
        await menu.locator('[data-video-action=block]').click();
        await page.locator('#ui-notice .ui-retry').waitFor({ state: 'visible' });
        assert.equal(await page.locator('.media-item:visible').count(), 6);
        fail = false;
        await page.locator('#ui-notice .ui-retry').click();
        await page.locator('#video-actions-undo').waitFor({ state: 'visible' });
        assert.equal(await page.locator('#ui-notice').isVisible(), false);
        assert.equal(await page.locator('.media-item:visible').count(), 0);
        await page.locator('#video-actions-undo').click();
        await page.locator('.media-item').first().waitFor({ state: 'visible' });
        assert.equal(await page.locator('.media-item:visible').count(), 6);
        assert.deepEqual(changes.map(p => p.get('action')), ['block', 'block', 'unblock']);
        assert.equal(changes[1].get('csrf_token'), 'fixture-token');
        await context.close();
    });

    test(`${engine}: block notice disappears after five seconds and a new status resets the timer`, async () => {
        for (const undoBeforeExpiry of [false, true]) {
            let blocked=false;
            const {page, context, errors} = await pageFor(engine, {fixture:'d6-block-context-popular'});
            await page.clock.install();
            await page.route('**/blocked_channels?*', route => {blocked=new URLSearchParams(route.request().postData()).get('action')==='block';return route.fulfill({contentType:'application/json',body:JSON.stringify({blocked})});});
            const menu = page.locator('.video-context').first();
            await menu.locator('summary').click();
            await menu.locator('[data-video-action=block]').click();
            const notice = page.locator('#video-actions-notice');
            await page.locator('#video-actions-undo').waitFor({state: 'visible'});
            await page.clock.fastForward(4500);
            assert.equal(await notice.isVisible(), true, 'Undo must remain available before five seconds');

            if (undoBeforeExpiry) {
                await page.locator('#video-actions-undo').click();
                await page.waitForFunction(() => document.querySelector('#video-actions-notice span').textContent === document.getElementById('video-actions-config').dataset.unblocked);
                await page.clock.fastForward(600);
                assert.equal(await notice.isVisible(), true, 'Previous timer must not hide the new status');
                await page.clock.fastForward(4600);
            } else {
                await page.clock.fastForward(600);
            }
            await notice.waitFor({state: 'hidden'});
            assert.deepEqual(errors, []);
            await context.close();
        }
    });

    test(`${engine}: playlist creation retains the created playlist when adding fails`, async () => {
        for(const failureStatus of [400,500]) {
        const { page, context, errors } = await pageFor(engine, { fixture: 'browse-signed-in', width: 1280 });
        await page.route('**/video_actions', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ playlists: [{ id: 'IVexisting', title: 'Existing' }], defaultPlaylist: 'IVexisting' }) }));
        let creations = 0;
        await page.route('**/create_playlist?*', route => {
            creations++;
            const body = new URLSearchParams(route.request().postData());
            assert.equal(body.get('privacy'), 'Private');
            return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ playlistId: 'IVnew', title: 'New playlist' }) });
        });
        let saves = 0;
        await page.route('**/playlist_ajax?*', route => {
            saves++;
            assert.equal(new URL(route.request().url()).searchParams.get('playlist_id'), 'IVnew');
            return route.fulfill({ status: saves === 1 ? failureStatus : 200, contentType: 'application/json', body: '{}' });
        });
        const menu = page.locator('.video-context').first();
        await menu.locator('summary').click();
        await menu.locator('[data-video-action=playlist]').click();
        await page.waitForFunction(() => document.getElementById('video-playlist-select').value === 'IVexisting');
        await page.locator('#video-playlist-create-details > summary').click();
        await page.locator('#video-playlist-title').fill('New playlist');
        await page.locator('#video-playlist-create button').click();
        await page.waitForFunction(()=>document.querySelector('#video-playlist-select').value==='IVnew'&&document.querySelector('#video-playlist-save').dataset.pending!=='true'&&!document.querySelector('#video-playlist-create button').disabled);
        assert.equal(await page.locator('#video-playlist-select').inputValue(), 'IVnew');
        assert.equal(await page.locator('#video-playlist-dialog').getByRole('radio', {name: 'New playlist'}).isChecked(), true);
        if(failureStatus===400) {
        await page.locator('#video-playlist-save [type=submit]').click();
        await page.waitForFunction(() => document.getElementById('video-playlist-status').textContent === document.getElementById('video-actions-config').dataset.saved);
        assert.equal(creations, 1);
        assert.equal(saves, 2);
        } else {assert.equal(saves,1);assert.equal(creations,1);assert.equal(await page.locator('#video-playlist-save [type=submit]').isDisabled(),true);assert.equal(await page.locator('#video-playlist-status a[href="/playlist?list=IVnew"]').count(),1);}
        const box = await page.locator('#video-playlist-dialog').boundingBox();
        assert.ok(box.x >= 0 && box.x + box.width <= 1280);
        await page.keyboard.press('Escape');
        assert.equal(await menu.locator('summary').evaluate(el => el === document.activeElement), true);
        assert.deepEqual(errors, []);
        await context.close();
        }
    });

    test(`${engine}: search Filters owns the override and filtered-empty pages retain pagination`, async () => {
        const { page, context } = await pageFor(engine, { fixture: 'search-blocked' });
        await page.locator('#filters-collapse > summary').click();
        const toggle = page.locator('#filters input[type=checkbox][name=include_blocked]');
        assert.equal(await toggle.isChecked(), false);
        assert.equal(await page.locator('#filters input[name=page]').inputValue(), '1');
        assert.ok(await page.locator('a[href*="page=3"]').count() > 0);
        assert.ok(await page.locator('.no-results-error a[href*="include_blocked=1"]').count() > 0);
        await context.close();
        const included = await pageFor(engine, { fixture: 'search-included' });
        await included.page.locator('#filters-collapse > summary').click();
        assert.equal(await included.page.locator('#filters input[type=checkbox][name=include_blocked]').isChecked(), true);
        assert.match(await included.page.locator('a[href*="page=3"]').first().getAttribute('href'), /include_blocked=1/);
        await included.context.close();
    });

    test(`${engine}: members-only search controls work without JavaScript and retain pagination`, async () => {
        for (const javascript of [true, false]) {
            const { page, context, errors } = await pageFor(engine, { fixture: 'search-members-hidden', javascript });
            assert.equal(await page.locator('.media-item').count(), 1);
            assert.match(await page.locator('.media-item').innerText(), /Public video/);
            await page.locator('#filters-collapse > summary').click();
            const toggle = page.locator('#filters input[type=checkbox][name=show_member_videos]');
            assert.equal(await toggle.isChecked(), false);
            assert.equal(await page.locator('#filters input[type=checkbox][name=include_blocked]').isChecked(), true);
            assert.match(await page.locator('a[href*="page=3"]').first().getAttribute('href'), /show_member_videos=0/);
            const reset = page.locator('#filters a[href*="reset_member_videos=1"]');
            assert.doesNotMatch(await reset.getAttribute('href'), /[?&]show_member_videos=/);
            await toggle.check();
            await page.locator('#filters-apply button').click();
            await page.waitForURL(url => url.searchParams.getAll('show_member_videos').join(',') === '0,1');
            assert.deepEqual(new URL(page.url()).searchParams.getAll('show_member_videos'), ['0', '1']);
            assert.deepEqual(errors, []);
            await context.close();
        }
        const shown = await pageFor(engine, { fixture: 'search-members-shown' });
        assert.equal(await shown.page.locator('.media-item').count(), 2);
        assert.equal(await shown.page.locator('#filters input[type=checkbox][name=show_member_videos]').isChecked(), true);
        await shown.page.locator('#filters-collapse > summary').click();
        await shown.page.screenshot({ path: path.join(artifacts, engine + '-members-search.png') });
        await shown.page.setViewportSize({ width: 1280, height: 720 });
        assert.equal(await shown.page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
        await shown.context.close();
        const empty = await pageFor(engine, { fixture: 'search-members-empty', javascript: false });
        assert.match(await empty.page.locator('.no-results-error').innerText(), /Members-only videos were hidden/);
        assert.ok(await empty.page.locator('.no-results-error a[href*="show_member_videos=1"]').count());
        assert.ok(await empty.page.locator('a[href*="page=3"]').count());
        await empty.context.close();
    });

    test(`${engine}: blocking the next recommendation updates autoplay and Undo restores it`, async () => {
        let blocked=false;
        const { page, context, errors } = await pageFor(engine, { fixture: 'watch-actions' });
        await page.route('**/blocked_channels?*', route => {blocked=new URLSearchParams(route.request().postData()).get('action')==='block';return route.fulfill({contentType:'application/json',body:JSON.stringify({blocked})});});
        const first = page.locator('.recommendation').first();
        const videoId = await first.getAttribute('data-video-id');
        const channelId = await first.getAttribute('data-channel-id');
        const expected = await page.locator('.recommendation').evaluateAll((cards, channel) => cards.find(card => card.dataset.channelId !== channel)?.dataset.videoId || null, channelId);
        await first.locator('.video-context > summary').click();
        await first.locator('[data-video-action=block]').click();
        await page.locator('#video-actions-undo').waitFor({ state: 'visible' });
        assert.equal(await page.evaluate(() => video_data.next_video), expected);
        await page.locator('#video-actions-undo').click();
        await first.waitFor({ state: 'visible' });
        assert.equal(await page.evaluate(() => video_data.next_video), videoId);
        assert.deepEqual(errors, []);
        await context.close();
    });
}

for (const engine of engines) {
    test(`${engine}: blocking leaves subscribed and explicitly included search results visible`, async () => {
        for(const [kind,routePath,count] of [['subscriptions','feed/subscriptions',3],['playlist','playlist?list=IVfixture',6],['search','search?q=light&include_blocked=1',2]]){
            const fixture='d8-context-'+kind;let blocked=false;const writes=[];
            const {page,context,errors,requests}=await pageFor(engine,{fixture,route:routePath});
            const before=await page.locator('.media-item').evaluateAll(rows=>rows.map(row=>row.dataset.videoId));assert.equal(before.length,count);
            await page.route('**/blocked_channels?*',route=>{const fields=new URLSearchParams(route.request().postData());writes.push(Object.fromEntries(fields));blocked=fields.get('action')==='block';return route.fulfill({contentType:'application/json',body:JSON.stringify({blocked})});});
            const menu=page.locator('.video-context').first();await menu.locator('summary').click();await menu.locator('[data-video-action=block]').click();
            await page.waitForFunction(()=>document.querySelector('.video-context [data-video-action=unblock]')?.disabled===false);
            assert.equal(await page.locator('.media-item:visible').count(),count);assert.deepEqual(await page.locator('.media-item').evaluateAll(rows=>rows.map(row=>row.dataset.videoId)),before);
            assert.equal(writes.length,1);assert.equal(writes[0].ucid,'UC'+'a'.repeat(22));assert.ok(!requests.some(url=>url.includes('format=runtime')));
            await page.locator('#video-actions-undo').click();await page.waitForFunction(()=>document.querySelector('#video-actions-notice span').textContent===document.querySelector('#video-actions-config').dataset.unblocked&&document.querySelector('.video-context [data-video-action=block]')?.disabled===false);
            assert.deepEqual(writes.map(row=>row.action),['block','unblock']);assert.equal(await page.locator('.media-item:visible').count(),count);assert.deepEqual(await page.locator('.media-item').evaluateAll(rows=>rows.map(row=>row.dataset.videoId)),before);assert.deepEqual(errors,[]);await context.close();
        }
    });

    test(`${engine}: blocking the only remaining recommendation disables autoplay`, async () => {
        let blocked=false;
        const { page, context } = await pageFor(engine, { fixture: 'watch-actions' });
        await page.route('**/blocked_channels?*', route => {blocked=new URLSearchParams(route.request().postData()).get('action')==='block';return route.fulfill({contentType:'application/json',body:JSON.stringify({blocked})});});
        await page.locator('.recommendation').evaluateAll(cards => cards.slice(1).forEach(card => card.remove()));
        const menu = page.locator('.recommendation .video-context').first();
        await menu.locator('summary').click();
        await menu.locator('[data-video-action=block]').click();
        await page.locator('#video-actions-undo').waitFor({ state: 'visible' });
        assert.equal(await page.evaluate(() => video_data.next_video), null);
        assert.equal(await page.evaluate(() => window.__ended.includes(next_video)), false);
        await context.close();
    });

    test(`${engine}: video menus stay within desktop and enlarged viewports`, async () => {
        for (const fixture of ['browse-compact', 'watch-dark']) {
            const { page, context, errors } = await pageFor(engine, { fixture, width: 1280 });
            const menu = page.locator('.video-context').first();
            await menu.locator('summary').click();
            const panel = menu.locator('.video-context-actions');
            await panel.waitFor({ state: 'visible' });
            await page.waitForFunction(() => {
                var panel = document.querySelector('.video-context[open] .video-context-actions');
                if (!panel) return false;
                var box = panel.getBoundingClientRect();
                return box.x >= 0 && box.y >= 0 && box.right <= innerWidth && box.bottom <= innerHeight;
            });
            const box = await panel.boundingBox();
            assert.deepEqual(errors, []);
            assert.ok(box.x >= 0 && box.x + box.width <= 1280 && box.y >= 0 && box.y + box.height <= 1000, JSON.stringify({ box, style: await panel.getAttribute('style'), viewport: await page.evaluate(() => [innerWidth, innerHeight]) }));
            assert.deepEqual(await panel.evaluate(el => {
                var box = el.getBoundingClientRect();
                var overlaps = [];
                for (var y = box.top + 10; y < box.bottom - 10; y += 10) {
                    var hit = document.elementFromPoint(box.left + box.width / 2, y);
                    if (!el.contains(hit)) overlaps.push(hit ? hit.outerHTML.slice(0, 150) : 'outside viewport');
                }
                return overlaps;
            }), [], 'Thumbnail overlays must not cover the menu: ' + fixture);
            await panel.screenshot({ path: path.join(artifacts, `${engine}-${fixture}-video-menu.png`) });
            await context.close();
        }
    });

    test(`${engine}: control-bar transparency preserves opaque controls on bright and dark video`, async () => {
        const { page, context, errors } = await pageFor(engine, { realPlayer: true });
        for (const color of ['#eeeeee', '#111111']) {
            await page.evaluate(color => {
                var video = document.querySelector('video');
                player.hasStarted(true);
                player.pause();
                player.poster('');
                video.style.opacity = '0';
                player.el().style.backgroundColor = color;
                player.userActive(true);
                player.controlBar.el().style.opacity = '1';
            }, color);
            const bar = page.locator('.vjs-control-bar');
            await bar.waitFor({ state: 'visible' });
            assert.match(await bar.evaluate(el => getComputedStyle(el).backgroundImage), /linear-gradient/);
            assert.equal(await bar.evaluate(el=>getComputedStyle(el).opacity),'1');
            assert.equal(await page.locator('.vjs-fullscreen-control').evaluate(el => getComputedStyle(el).opacity), '1');
            await page.locator('#player-container').screenshot({ path: path.join(artifacts, `${engine}-transparent-controls-${color.slice(1)}.png`) });
        }
        assert.deepEqual(errors, []);
        await context.close();
    });
}

for (const engine of engines) {
    test(`${engine}: owned queue removes a specific occurrence and keeps playback running`, async () => {
        for (const [removePosition, fixture, currentIndex, currentRemoved, nextIndex] of [
            [0, 'queue-removed-before', 1, false, 2],
            [2, 'queue-removed-current', 2, true, 2],
            [3, 'queue-removed-next', 2, false, null]
        ]) {
            const initial = JSON.parse(fs.readFileSync(path.join(generated, 'queue-editable.json')));
            const { page, context, errors } = await pageFor(engine, { fixture: 'watch-owned', queue: initial, route: 'watch?v=2isYuQZMbdU&list=IVfixture&index=2', width: 1280 });
            await page.locator('.queue-remove').first().waitFor({ state: 'visible' });
            if (removePosition === 2) await page.locator('#playlist-panel').screenshot({ path: path.join(artifacts, `${engine}-editable-watch-queue.png`) });
            await page.evaluate(() => player.currentTime(123));
            let posts = 0;
            let fail = true;
            const gets = [];
            await page.route('**/api/v1/playlists/IVfixture?*', route => {
                gets.push(new URL(route.request().url()));
                const result=JSON.parse(fs.readFileSync(path.join(generated,fixture+'.json'),'utf8'));const rows=Array.from(result.playlistHtml.matchAll(/<li[^>]*data-index="([0-9]+)"[^>]*data-occurrence="([0-9]+)"/g));return route.fulfill({contentType:'application/json',body:JSON.stringify({...result,positions:Object.fromEntries(rows.map(row=>[row[2],Number(row[1])+1])),total:rows.length,currentOccurrence:'9007199254740995',currentRemoved:removePosition===2})});
            });
            await page.route('**/playlist_ajax?*', route => {
                posts++;
                const url = new URL(route.request().url());
                assert.equal(url.searchParams.get('action'), 'remove_video');
                assert.equal(url.searchParams.get('playlist_id'), 'IVfixture');
                assert.equal(url.searchParams.get('set_video_id'), String(9007199254740993n + BigInt(removePosition)));
                assert.equal(new URLSearchParams(route.request().postData()).get('csrf_token'), 'fixture-token');
                return route.fulfill({ status: fail ? 400 : 200, contentType: 'application/json', body: '{}' });
            });
            await page.locator('.queue-row').nth(removePosition).locator('.queue-remove').click();
            await page.locator('#queue-retry').waitFor({state:'visible'});
            assert.equal(await page.locator('.queue-remove:enabled').count(),0,'unknown removal cannot be dispatched again');
            assert.equal(await page.locator('.queue-row').count(), 4);
            assert.equal(await page.evaluate(() => window.__ended.filter(fn=>fn===playlist_ended_handler).length),0);
            fail = false;
            await page.locator('#queue-retry').click();
            await page.waitForFunction(() => document.querySelectorAll('.queue-row').length === 3);
            assert.equal(posts,1);
            assert.equal(await page.evaluate(() => player.currentTime()), 123);
            assert.equal(await page.evaluate(() => video_data.index), currentIndex);
            assert.equal(await page.evaluate(() => video_data.playlist_current_removed), currentRemoved);
            assert.equal(await page.locator('.queue-row [aria-current]').count(), currentRemoved ? 0 : 1);
            assert.equal(gets[0].searchParams.get('current_removed'),null,'read-back starts from the last confirmed occurrence');
            if (nextIndex === null) {
                assert.equal(await page.locator('#queue-navigation [data-direction=next]').count(), 0);
                assert.equal(await page.evaluate(() => window.__ended.filter(fn=>fn===playlist_ended_handler).length), 0);
            } else {
                assert.equal(new URL(await page.locator('#queue-navigation [data-direction=next]').getAttribute('href'), 'https://invidious.test').searchParams.get('index'), String(nextIndex));
                assert.equal(await page.evaluate(() => window.__ended.filter(fn=>fn===playlist_ended_handler).length),1);
            }
            assert.deepEqual(errors, []);
            await context.close();
        }
        const readonly = await pageFor(engine);
        await readonly.page.locator('.queue-row').first().waitFor();
        assert.equal(await readonly.page.locator('.queue-remove').count(), 0);
        await readonly.context.close();
    });

    test(`${engine}: mobile center play and control bars share visibility through play, pause, idle and seeking`, async () => {
        const { page, context, errors } = await pageFor(engine, {fixture:'embed-mobile',route:'embed/2isYuQZMbdU', realPlayer: true, touch: true, mobileUserAgent: true, width: 1280, height: 844 });
        await page.evaluate(() => { player.muted(true); player.loop(true); player.play(); });
        await page.waitForFunction(() => player.currentTime() > 0.1);
        await page.evaluate(() => { player.pause(); player.userActive(true); });
        const center = page.locator('.vjs-touch-overlay .vjs-play-control');
        await center.waitFor({ state: 'visible' });
        await page.waitForFunction(() => getComputedStyle(document.querySelector('.vjs-touch-overlay .vjs-play-control')).opacity === '1');
        // This is the reported bug: pressing the center Play button must not hide it alone.
        await center.tap();
        await page.waitForFunction(() => !player.paused());
        await page.waitForFunction(() => player.currentTime() > 0.2);
        async function sameVisibility(expected) {
            await page.waitForFunction(expected => {
                const nodes = [...document.querySelectorAll('.vjs-control-bar'), document.querySelector('.vjs-touch-overlay .vjs-play-control')];
                return nodes.every(el => getComputedStyle(el).opacity === expected);
            }, expected);
        }
        await sameVisibility('1');
        await page.locator('#player').screenshot({ path: path.join(artifacts, `${engine}-mobile-controls-together.png`) });
        const durations = await page.locator('.vjs-control-bar, .vjs-touch-overlay .vjs-play-control').evaluateAll(nodes => nodes.map(el => getComputedStyle(el).transition));
        assert.equal(new Set(durations).size, 1);
        // The plugin emits playing and removes its independent class; visibility stays tied.
        await page.evaluate(() => player.trigger('playing'));
        await sameVisibility('1');
        await page.evaluate(() => { document.activeElement.blur(); player.userActive(false); });
        await sameVisibility('0');
        const box = await page.locator('#player').boundingBox();
        await page.touchscreen.tap(box.x + box.width / 4, box.y + box.height / 3);
        await sameVisibility('1');
        await center.tap();
        await page.waitForFunction(() => player.paused());
        await sameVisibility('1');
        await page.waitForFunction(() => !player.userActive(), null, { timeout: 6000 });
        await sameVisibility('0');
        await page.touchscreen.tap(box.x + box.width / 4, box.y + box.height / 3);
        await sameVisibility('1');
        await page.touchscreen.tap(box.x + box.width * .85, box.y + box.height / 3);
        await page.touchscreen.tap(box.x + box.width * .85, box.y + box.height / 3);
        await page.locator('.mobile-seek-feedback').waitFor({state: 'visible'});
        assert.equal(await page.locator('.vjs-touch-overlay').evaluate(el => getComputedStyle(el).animationName), 'none');
        await sameVisibility('1');
        assert.deepEqual(errors, []);
        await context.close();
    });
}

for (const engine of engines) {
    test(`${engine}: playback shortcuts work from page content and respect interactive controls`, async () => {
        // Seeking to the end must not navigate to a playlist entry during this shortcut test.
        const { page, context, errors } = await pageFor(engine, { realPlayer: true, fixture: 'watch-single',
            route: 'watch?v=2isYuQZMbdU', videoData: {params: {continue: false}} });
        await page.waitForFunction(() => typeof player !== 'undefined');
        await page.evaluate(() => player.load());
        await page.waitForFunction(() => player.readyState() >= 1);
        await page.evaluate(() => {
            player.pause();
            player.volume(0.5);
            document.activeElement.blur();
        });
        await page.keyboard.press('Space');
        await page.waitForFunction(() => !player.paused());
        await page.keyboard.press('Space');
        await page.waitForFunction(() => player.paused());
        await page.keyboard.press('ArrowUp');
        assert.ok(Math.abs(await page.evaluate(() => player.volume()) - 0.6) < 0.01);
        await page.keyboard.press('ArrowDown');
        assert.ok(Math.abs(await page.evaluate(() => player.volume()) - 0.5) < 0.01);
        await page.evaluate(() => player.currentTime(1));
        await page.keyboard.press('ArrowRight');
        await page.waitForFunction(() => Math.abs(player.currentTime() - Math.min(11, player.duration())) < 0.1);
        await page.keyboard.press('ArrowLeft');
        assert.ok(await page.evaluate(() => player.currentTime()) < 2);
        const input = page.locator('input[name="q"]').first();
        await input.focus();
        await page.keyboard.press('Space');
        await page.keyboard.press('ArrowUp');
        assert.equal(await page.evaluate(() => player.paused()), true);
        assert.ok(Math.abs(await page.evaluate(() => player.volume()) - 0.5) < 0.01);
        const menu = page.locator('.video-context').first();
        await menu.locator('summary').focus();
        await page.keyboard.press('ArrowDown');
        await page.waitForFunction(() => document.activeElement.closest('.video-context-actions'));
        assert.ok(Math.abs(await page.evaluate(() => player.volume()) - 0.5) < 0.01);
        assert.deepEqual(errors, []);
        await context.close();
    });
}

for (const engine of engines) {
    test(`${engine}: DeArrow replaces titles safely, deduplicates queues, and exposes originals`, async () => {
        const {page, context, requests, errors} = await pageFor(engine, {fixture: 'watch-dearrow'});
        const replacement = 'A clear title <img src=x onerror=alert(1)>';
        await page.waitForFunction(() => document.querySelector('[data-dearrow-watch]').textContent.startsWith('A clear title'));
        assert.equal(await page.title(), replacement + ' - Invidious');
        assert.equal(await page.locator('[data-dearrow-watch] img').count(), 0);
        const heading = page.locator('[data-dearrow-watch]');
        const original = 'A journey through light, color, and motion';
        const reveal = heading.locator('..').locator('.dearrow-reveal');
        await heading.hover();
        assert.equal(await heading.textContent(), replacement);
        assert.equal(await heading.getAttribute('title'), replacement);
        const bounds = await reveal.boundingBox();
        await reveal.hover();
        assert.equal(await heading.textContent(), replacement);
        await reveal.click();
        assert.equal(await heading.textContent(), original);
        assert.equal(await heading.getAttribute('title'), original);
        assert.deepEqual(await reveal.boundingBox(), bounds);
        assert.equal(await page.locator('.dearrow-tooltip').count(), 0);
        await reveal.click();
        await page.mouse.move(0, 0);
        assert.equal(await heading.textContent(), replacement);
        await reveal.focus();
        assert.equal(await heading.textContent(), replacement);
        await page.keyboard.press('Enter');
        assert.equal(await heading.textContent(), original);
        await reveal.evaluate(el => el.blur());
        assert.equal(await heading.textContent(), original);
        await reveal.click();
        assert.equal(await heading.textContent(), replacement);
        assert.equal(await page.title(), replacement + ' - Invidious');
        await page.locator('.queue-row').first().waitFor();
        const id = '2isYuQZMbdU';
        const duplicate = page.locator('#playlist [data-dearrow-id="' + id + '"]').first();
        await duplicate.scrollIntoViewIfNeeded();
        await page.waitForFunction(() => document.querySelector('#playlist [data-dearrow-id="2isYuQZMbdU"]').textContent.startsWith('A clear title'));
        assert.equal(await duplicate.getAttribute('title'), replacement);
        assert.equal(requests.filter(url => url === '/api/v1/dearrow/' + id).length, 1);
        assert.equal(await page.locator('.queue-playing').count(), 1);
        assert.ok((await page.locator('.recommendation img').first().getAttribute('src')).startsWith('/vi/'));
        await page.evaluate(() => get_playlist('PLfixture'));
        await page.waitForFunction(() => document.querySelector('#playlist [data-dearrow-id="2isYuQZMbdU"]')?.textContent.startsWith('A clear title'));
        assert.equal(requests.filter(url => url === '/api/v1/dearrow/' + id).length, 1);
        assert.deepEqual(errors, []);
        await page.evaluate(() => {
            window.removedRecommendation = document.querySelector('.recommendation');
            window.removedRecommendation.remove();
        });
        await page.waitForFunction(() => !window.removedRecommendation.querySelector('[data-dearrow-id]').hasAttribute('data-dearrow-original'));
        await page.evaluate(() => document.querySelector('.recommendations').appendChild(window.removedRecommendation));
        const restored = page.locator('.recommendation').last().locator('h3 a');
        await restored.scrollIntoViewIfNeeded();
        await page.waitForFunction(() => window.removedRecommendation.querySelector('[data-dearrow-id]').textContent.startsWith('A clear title'));
        const restoredTitle = restored.locator('[data-dearrow-id]');
        assert.equal(await restored.locator('..').locator('.dearrow-reveal').count(), 1);
        await restored.locator('..').locator('.dearrow-reveal').hover();
        assert.equal(await restoredTitle.textContent(), replacement);
        await restored.locator('..').locator('.dearrow-reveal').click();
        assert.equal(await restoredTitle.textContent(), await restoredTitle.getAttribute('data-dearrow-original'));
        await restored.locator('..').locator('.dearrow-reveal').click();
        await page.mouse.move(0, 0);
        assert.equal(await restoredTitle.textContent(), replacement);
        await heading.scrollIntoViewIfNeeded();
        await page.screenshot({path: path.join(artifacts, `${engine}-dearrow-desktop.png`)});
        await context.close();
    });

    test(`${engine}: DeArrow icon stays fixed with wrapping, RTL and touch`, async () => {
        const {page, context, errors} = await pageFor(engine, {fixture: 'browse-dearrow', width: 390, touch: true});
        await page.waitForSelector('.dearrow-reveal');
        await page.evaluate(() => document.fonts.ready);
        const title = page.locator('[data-dearrow-id]').first();
        const row = title.locator('xpath=ancestor::*[@data-dearrow-row][1]');
        const button = row.locator('.dearrow-reveal');
        const replacement = await title.textContent();
        const original = await title.getAttribute('data-dearrow-original');
        assert.equal(await button.evaluate(el => !!el.closest('a')), false);
        const url = page.url();
        for (const direction of ['ltr', 'rtl']) {
            await page.evaluate(dir => document.documentElement.dir = dir, direction);
            await row.evaluate(el => el.style.fontSize = '24px');
            await button.scrollIntoViewIfNeeded();
            const before = await button.boundingBox();
            await button.tap();
            assert.equal(await title.textContent(), original);
            assert.equal(await button.getAttribute('aria-pressed'), 'true');
            assert.deepEqual(await button.boundingBox(), before);
            await button.blur();
            assert.equal(await title.textContent(), original);
            await button.tap();
            assert.equal(await title.textContent(), replacement);
            assert.deepEqual(await button.boundingBox(), before);
            assert.equal(page.url(), url);
            assert.equal(await row.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
        }
        await page.screenshot({path: path.join(artifacts, `${engine}-dearrow-diary-touch.png`)});
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: DeArrow targets stay fixed across title lengths and page layouts`, async () => {
        const layouts = [
            ['browse-dearrow', ['.media-grid [data-dearrow-id]']],
            ['search-dearrow', ['.media-rows [data-dearrow-id]']],
            ['history-dearrow', ['[data-dearrow-id]']],
            ['watch-dearrow', ['[data-dearrow-watch]', '#queue-current [data-dearrow-id]', '.queue-row [data-dearrow-id]', '.recommendation [data-dearrow-id]']]
        ];
        for (const [fixture, selectors] of layouts) {
            const longTitle = 'An original title with many more words to wrap across multiple lines. '.repeat(4);
            const {page, context, errors} = await pageFor(engine, {fixture, dearrowOriginal: longTitle, dearrowTitle: 'Short'});
            for (const selector of selectors) {
                const title = page.locator(selector).first();
                await title.scrollIntoViewIfNeeded();
                await page.waitForFunction(selector => document.querySelector(selector).dataset.dearrowOriginal !== undefined, selector);
                const original = await title.getAttribute('data-dearrow-original');
                const row = title.locator('xpath=ancestor::*[@data-dearrow-row][1]');
                const button = row.locator('.dearrow-reveal');
                assert.equal(await button.evaluate(el => !!el.closest('a')), false);
                assert.equal(await button.locator('svg').count(), 0);
                assert.equal(await button.evaluate(el => getComputedStyle(el, '::before').borderTopColor), 'rgb(64, 60, 255)');
                // A removable queue row has a separate action at its trailing edge.
                if (selector.startsWith('.queue-row')) await row.evaluate(el => {
                    const remove = document.createElement('button');
                    remove.className = 'queue-remove';
                    remove.textContent = '×';
                    el.appendChild(remove);
                });
                for (const direction of ['ltr', 'rtl']) {
                    await page.evaluate(dir => document.documentElement.dir = dir, direction);
                    await button.scrollIntoViewIfNeeded();
                    const before = await button.boundingBox();
                    await button.hover();
                    assert.equal(await title.textContent(), 'Short');
                    assert.deepEqual(await button.boundingBox(), before);
                    const url = page.url();
                    await button.click();
                    assert.equal(await title.textContent(), original);
                    assert.equal(await button.getAttribute('aria-label'), 'Show DeArrow title');
                    assert.equal(await button.getAttribute('aria-pressed'), 'true');
                    await page.mouse.move(0, 0);
                    await button.blur();
                    assert.equal(await title.textContent(), original);
                    assert.deepEqual(await button.boundingBox(), before);
                    await button.click();
                    assert.equal(await title.textContent(), 'Short');
                    assert.equal(await button.getAttribute('aria-label'), 'Show original title');
                    assert.equal(await button.getAttribute('aria-pressed'), 'false');
                    assert.deepEqual(await button.boundingBox(), before);
                    const link = row.locator('a').first();
                    if (await link.count()) {
                        await link.focus();
                        assert.equal(await title.textContent(), 'Short');
                        await page.keyboard.press('Tab');
                    } else {
                        await page.keyboard.press('Tab');
                        await button.focus();
                    }
                    assert.equal(await button.evaluate(el => el === document.activeElement), true);
                    assert.equal(await title.textContent(), 'Short');
                    await page.keyboard.press('Enter');
                    assert.equal(await title.textContent(), original);
                    await page.keyboard.press('Space');
                    await page.keyboard.press('Tab');
                    assert.equal(await title.textContent(), 'Short');
                    assert.equal(page.url(), url);
                }
            }
            assert.deepEqual(errors, []);
            await context.close();
        }
    });

    test(`${engine}: DeArrow keeps replacements on hover when original display is disabled`, async () => {
        const {page, context, errors} = await pageFor(engine, {fixture: 'browse-dearrow-no-original', width: 390});
        await page.waitForFunction(() => Array.from(document.querySelectorAll('[data-dearrow-id]')).some(el => el.textContent.startsWith('A clear title')));
        assert.equal(await page.locator('.dearrow-tooltip').count(), 0);
        assert.equal(await page.locator('[data-dearrow-id] img').count(), 0);
        assert.equal(await page.locator('.dearrow-reveal').count(), 0);
        const cardTitle = page.locator('[data-dearrow-id]').first();
        await cardTitle.hover();
        assert.equal(await cardTitle.textContent(), 'A clear title <img src=x onerror=alert(1)>');

        await page.screenshot({path: path.join(artifacts, `${engine}-dearrow-mobile.png`)});
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: DeArrow disabled, missing, failed and no-JavaScript modes retain originals`, async () => {
        for (const options of [{fixture: 'watch-dark'}, {fixture: 'watch-dearrow', javascript: false}, {fixture: 'watch-dearrow', dearrowError: true}, {fixture: 'watch-dearrow', dearrowMissing: true}]) {
            const {page, context, requests, errors} = await pageFor(engine, options);
            await page.waitForLoadState('networkidle');
            assert.equal(await page.locator('.dearrow-reveal').count(), 0);
            assert.equal(await page.locator('h1').first().textContent(), 'A journey through light, color, and motion');
            assert.equal(await page.locator('.dearrow-tooltip').count(), 0);
            if (options.fixture === 'watch-dark' || options.javascript === false) assert.ok(!requests.some(url => url.startsWith('/api/v1/dearrow/')));
            assert.deepEqual(errors, []);
            await context.close();
        }
    });

    test(`${engine}: DeArrow preference controls submit without JavaScript`, async () => {
        const {page, context} = await pageFor(engine, {fixture: 'settings-dearrow',route:'preferences?section=dearrow', javascript: false});
        assert.equal(await page.locator('#setting-dearrow_enabled').isChecked(), false);
        assert.equal(await page.locator('#setting-dearrow_show_original').isChecked(), true);
        await page.locator('#setting-dearrow_enabled').check();
        await page.locator('#setting-dearrow_show_original').uncheck();
        const posted = page.waitForRequest(request => request.method() === 'POST');
        await page.getByRole('button', {name: 'Save preferences', exact: true}).click();
        const body = new URLSearchParams((await posted).postData());
        assert.equal(body.get('dearrow_enabled'), 'on');
        assert.equal(body.has('dearrow_show_original'), false);
        await context.close();
    });
}

// Exercise the complete embed script without network or media dependencies.


for (const engine of engines) {
    test(`${engine}: Music ignores saved positions on watch and embed while honoring timestamps`, async () => {
        for (const [fixture, route] of [['watch-single', 'watch?v=2isYuQZMbdU'], ['embed-mobile', 'embed/2isYuQZMbdU']]) {
            for (const sync of [true, false]) {
                const separator = route.includes('?') ? '&' : '?';
                const {page, context, errors, requests} = await pageFor(engine, {
                    fixture, route: sync ? route : route + separator + 't=1',
                    realPlayer: true,
                    initScript: () => localStorage.setItem('iv:browser:v2:guest:save_player_pos',
                        JSON.stringify({'2isYuQZMbdU': 2, abcdefghijk: 123})),
                    videoData: {
                        skip_playback_position: true, playback_sync: sync, playback_position: 2,
                        params: {save_player_pos: true, video_start: sync ? 0 : 1}
                    }
                });
                await page.waitForFunction(() => window.player && player.isReady_);
                const startedAt = await page.evaluate(async () => {
                    player.muted(true);
                    await player.play();
                    player.pause();
                    return player.currentTime();
                });
                assert.ok(Math.abs(startedAt - (sync ? 0 : 1)) < 0.5, `${route} started at ${startedAt}`);
                const saved = await page.evaluate(() => {
                    player.trigger('playing');
                    player.currentTime(3);
                    for (const event of ['timeupdate', 'seeked', 'pause', 'ended']) player.trigger(event);
                    return helpers.storage.get('save_player_pos');
                });
                assert.deepEqual(saved, {'2isYuQZMbdU': 2, abcdefghijk: 123});
                assert.equal(requests.some(url => /watch_ajax.*(?:set_progress|clear_progress)/.test(url)), false);
                assert.deepEqual(errors, []);
                await context.close();
            }
        }
    });

    test(`${engine}: watch and embed record completion at 95% and clear resume at the end`, async () => {
        for (const [fixture, route] of [['watch-single', 'watch?v=2isYuQZMbdU'], ['embed-mobile', 'embed/2isYuQZMbdU']]) {
            const {page, context, errors} = await pageFor(engine, {fixture, route, realPlayer: true,
                videoData: {length_seconds: 100, record_completion: true, playback_sync: true, playback_position: 0,
                    csrf_token: 'fixture-csrf', params: {save_player_pos: true}}});
            await page.waitForFunction(() => window.player && player.isReady_);
            const updates = await page.evaluate(() => {
                const updates = [];
                helpers.xhr = (method, url, options, callbacks) => {
                    if (url.startsWith('/watch_ajax')) {
                        const action = new URL(url, location.origin).searchParams.get('action');
                        const position = new URLSearchParams(options.payload).get('position');
                        updates.push([action, position]);
                    }
                    if (callbacks.on200) callbacks.on200({});
                };
                // Keep the real player's event handlers and simulate the media clock.
                let time = 3, ended = false;
                player.currentTime = () => time;
                player.duration = () => 100;
                player.seeking = () => false;
                player.paused = () => false;
                player.ended = () => ended;
                player.trigger('playing');
                player.trigger('timeupdate');
                time = 94.99;
                player.trigger('seeked');
                player.trigger('timeupdate');
                time = 95;
                player.trigger('timeupdate');
                time = 99;
                player.trigger('pause');
                time = 100;
                ended = true;
                player.trigger('ended');
                ended = false;
                time = 3;
                player.trigger('seeked');
                return updates;
            });
            assert.deepEqual(updates, [
                ['set_progress', '3'],
                ['set_progress', '94'],
                ['complete_progress', null],
                ['set_progress', '99'],
                ['clear_progress', null],
                ['set_progress', '3']
            ]);
            assert.deepEqual(errors, []);
            await context.close();
        }
    });

    test(`${engine}: rejected progress beacon falls back to a keepalive request`, async () => {
        const { page, context } = await pageFor(engine, { fixture: 'watch-single', realPlayer: true });
        const request = await page.evaluate(async () => {
            navigator.sendBeacon = () => false;
            let captured = null;
            window.fetch = async (url, options) => { captured = { url, ...options }; return { ok: true }; };
            send_playback_position('set_progress', 123, true);
            await Promise.resolve();
            return captured && { url: captured.url, keepalive: captured.keepalive, method: captured.method,
                position: new URLSearchParams(captured.body).get('position') };
        });
        assert.deepEqual(request, {
            url: '/watch_ajax?action=set_progress&redirect=false&id=2isYuQZMbdU',
            keepalive: true, method: 'POST', position: '123'
        });
        await context.close();
    });

}

for (const engine of engines) {
    test(`${engine}: SponsorBlock modes, overlay, keyboard, ranges and replay`, async () => {
        const segments = [
            {id:'a', category:'sponsor', start:.5, end:1.5},
            {id:'b', category:'intro', start:2, end:2.5},
            {id:'c', category:'intro', start:2.5, end:3},
            {id:'d', category:'filler', start:0, end:4},
            {id:'e', category:'outro', start:3, end:3.8}
        ];
        const {page, context, errors} = await pageFor(engine, {realPlayer:true, sponsorblock: {enabled:true, modes:{sponsor:'manual', intro:'auto', filler:'disabled', outro:'marker'}}, sponsorblockSegments:segments});
        await page.waitForFunction(() => window.player && typeof player.play === 'function');
        await page.evaluate(async () => { player.muted(true); await player.play(); });
        await page.waitForFunction(() => player.duration() > 0 && document.querySelectorAll('.sb-range').length === 4);
        await page.evaluate(() => { player.pause(); player.currentTime(.7); });
        await page.waitForFunction(() => document.querySelector('.sb-overlay').classList.contains('sb-visible'));
        await page.waitForFunction(() => document.querySelector('.sb-overlay').innerText.includes('Sponsor'));
        assert.equal(await page.locator('.sb-range').first().evaluate(el => el.style.backgroundColor), 'rgb(76, 175, 80)');
        await page.evaluate(() => {
            const input = document.createElement('input'); input.id = 'sb-keyboard-test'; document.body.appendChild(input); input.focus();
        });
        await page.keyboard.press('Enter');
        assert.ok(await page.evaluate(() => player.currentTime() < 1.5));
        await page.evaluate(() => document.getElementById('sb-keyboard-test').remove());
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => player.currentTime() >= 1.5);
        await page.evaluate(() => player.currentTime(.8));
        await page.waitForFunction(() => document.querySelector('.sb-overlay').classList.contains('sb-visible'));
        await page.getByRole('button', {name:'Dismiss', exact:true}).click();
        assert.equal(await page.locator('.sb-overlay.sb-visible').count(), 0);
        await page.evaluate(() => player.trigger('timeupdate'));
        assert.equal(await page.locator('.sb-overlay.sb-visible').count(), 0);
        await page.evaluate(() => player.currentTime(1.8));
        await page.waitForTimeout(100);
        await page.evaluate(() => player.currentTime(.8));
        await page.getByRole('button', {name:'Skip (Enter)', exact:true}).click();
        await page.waitForFunction(() => player.currentTime() >= 1.5);
        await page.evaluate(() => player.currentTime(2.1));
        await page.waitForFunction(() => player.currentTime() >= 3);
        assert.match(await page.locator('.sb-notice').innerText(), /Skipped Intro/);
        assert.equal(await page.evaluate(() => player.paused()), true);
        await page.waitForTimeout(3200);
        assert.equal(await page.locator('.sb-notice.sb-visible').count(), 0);
        await page.evaluate(() => player.currentTime(2.1));
        await page.waitForFunction(() => document.querySelector('.sb-overlay').classList.contains('sb-visible'));
        assert.ok(await page.evaluate(() => player.currentTime() < 2.5));
        await page.getByRole('button', {name:'Skip (Enter)', exact:true}).click();
        await page.waitForFunction(() => player.currentTime() >= 2.5 && player.currentTime() < 3);
        await page.waitForFunction(() => document.querySelector('.sb-overlay').classList.contains('sb-visible'));
        await page.evaluate(() => document.activeElement.blur());
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => player.currentTime() >= 3);
        await page.screenshot({path:path.join(artifacts, `${engine}-sponsorblock-notice.png`)});
        await page.evaluate(() => player.currentTime(.8));
        await page.waitForFunction(() => document.querySelector('.sb-overlay').classList.contains('sb-visible'));
        await page.waitForFunction(() => document.querySelector('.sb-overlay').innerText.includes('Sponsor'));
        await page.screenshot({path:path.join(artifacts, `${engine}-sponsorblock-manual.png`)});
        assert.deepEqual(errors, []);
        await context.close();
    });
    test(`${engine}: SponsorBlock auto skips once per segment and resets on reload or another tab`, async () => {
        const options = {realPlayer:true, sponsorblock:{enabled:true,modes:{sponsor:'auto'}},
            sponsorblockSegments:[
                {id:'a',category:'sponsor',start:.5,end:1.2},
                {id:'b',category:'sponsor',start:1,end:1.5},
                {id:'c',category:'sponsor',start:2,end:2.5}
            ]};
        const {page, context, errors} = await pageFor(engine, options);
        async function ready(target) {
            await target.waitForFunction(() => window.player && typeof player.play === 'function');
            await target.evaluate(() => { player.muted(true); player.play(); });
            await target.waitForFunction(() => player.duration() > 0);
            await target.evaluate(() => player.pause());
        }
        async function replay(time, end) {
            await page.evaluate(t => player.currentTime(t), time);
            await page.waitForFunction(t => !player.seeking() && Math.abs(player.currentTime() - t) < .05, time);
            await page.evaluate(() => player.trigger('timeupdate'));
            await page.waitForFunction(() => document.querySelector('.sb-overlay').classList.contains('sb-visible'));
            await page.evaluate(() => { for (let i = 0; i < 10; i++) player.trigger('timeupdate'); });
            assert.ok(await page.evaluate(end => player.currentTime() < end, end));
        }
        await ready(page);
        await page.evaluate(() => player.currentTime(.6));
        await page.waitForFunction(() => player.currentTime() >= 1.5);
        await replay(.6, 1.2);
        await page.getByRole('button', {name:'Dismiss',exact:true}).click();
        await page.evaluate(() => player.trigger('timeupdate'));
        assert.equal(await page.locator('.sb-overlay:not(.sb-notice).sb-visible').count(), 0);
        await replay(1.3, 1.5);
        await page.evaluate(() => player.currentTime(2.1));
        await page.waitForFunction(() => player.currentTime() >= 2.5);
        await replay(2.1, 2.5);
        await page.reload();
        await ready(page);
        await page.evaluate(() => player.currentTime(.6));
        await page.waitForFunction(() => player.currentTime() >= 1.5);
        await replay(.6, 1.2);
        // Use the same browser context so accidental shared storage is observable.
        const other = await context.newPage();
        other.on('pageerror', error => errors.push(error.message));
        await other.goto(page.url());
        await ready(other);
        await other.evaluate(() => player.currentTime(.6));
        await other.waitForFunction(() => player.currentTime() >= 1.5);
        await other.close();
        assert.deepEqual(errors, []);
        await context.close();
    });
    test(`${engine}: SponsorBlock disabled avoids requests`, async () => {
        const {context, requests, errors} = await pageFor(engine, {realPlayer:true, sponsorblock:{enabled:true,modes:{sponsor:'disabled'}}});
        assert.equal(requests.some(url => url.startsWith('/api/v1/sponsorblock/')), false);
        assert.deepEqual(errors, []);
        await context.close();
    });
}

for (const engine of engines) {
    test(`${engine}: SponsorBlock overlap, end boundary and upstream failure`, async () => {
        const {page, context, errors} = await pageFor(engine, {realPlayer:true,
            sponsorblock:{enabled:true,modes:{sponsor:'manual',intro:'manual'}},
            sponsorblockSegments:[{id:'a',category:'sponsor',start:.5,end:1.8},{id:'b',category:'intro',start:.5,end:1.2}]});
        await page.waitForFunction(() => window.player && typeof player.play === 'function');
        await page.evaluate(() => { player.muted(true); player.play(); });
        await page.waitForFunction(() => player.duration() > 0);
        await page.evaluate(() => { player.pause(); player.currentTime(.6); });
        await page.waitForFunction(() => document.querySelector('.sb-overlay').innerText.includes('Intro'));
        await page.getByRole('button', {name:'Skip (Enter)',exact:true}).click();
        await page.waitForFunction(() => player.currentTime() >= 1.2 && document.querySelector('.sb-overlay').innerText.includes('Sponsor'));
        await page.getByRole('button', {name:'Skip (Enter)',exact:true}).click();
        await page.waitForFunction(() => player.currentTime() >= 1.8);
        await page.waitForFunction(() => !document.querySelector('.sb-overlay').classList.contains('sb-visible'));
        assert.deepEqual(errors, []);
        await context.close();
        for (const failure of [false,true]) {
            const result = await pageFor(engine, {realPlayer:true,sponsorblock:{enabled:true},sponsorblockError:failure});
            await result.page.waitForFunction(() => window.player && typeof player.play === 'function');
            await result.page.evaluate(() => { player.muted(true); player.play(); });
            await result.page.waitForFunction(() => player.currentTime() > .1);
            assert.equal(await result.page.locator('.sb-range, .sb-overlay.sb-visible').count(),0);
            assert.deepEqual(result.errors,[]);
            await result.context.close();
        }
    });
}

for (const engine of engines) {
    test(`${engine}: SponsorBlock respects clip end and loop in audio mode`, async () => {
        const {page, context, errors} = await pageFor(engine, {realPlayer:true,
            videoData:{params:{listen:true,video_end:2.5}},
            sponsorblock:{enabled:true,modes:{sponsor:'auto'}},
            sponsorblockSegments:[{id:'a',category:'sponsor',start:.5,end:3.8}]});
        await page.waitForFunction(() => window.player && typeof player.play === 'function');
        await page.evaluate(() => { player.muted(true); player.play(); });
        await page.waitForFunction(() => player.currentTime() > .1 && !player.seeking());
        await page.evaluate(() => { player.pause(); player.currentTime(.7); });
        await page.waitForFunction(() => player.currentTime() >= 2.49);
        assert.ok(await page.evaluate(() => player.currentTime() < 2.6));
        await page.evaluate(() => { player.loop(true); player.currentTime(.7); });
        await page.waitForFunction(() => document.querySelector('.sb-overlay').classList.contains('sb-visible'));
        assert.ok(await page.evaluate(() => player.currentTime() >= .5 && player.currentTime() < 1));
        await page.getByRole('button', {name:'Skip (Enter)',exact:true}).click();
        await page.waitForFunction(() => player.currentTime() < .5);
        await page.evaluate(() => {
            video_data.params.video_start = 1;
            window.sbSeekCount = 0;
            const currentTime = player.currentTime;
            player.currentTime = function (value) {
                if (value !== undefined) window.sbSeekCount++;
                return currentTime.apply(this, arguments);
            };
            player.currentTime(.7);
        });
        await page.waitForFunction(() => document.querySelector('.sb-overlay').classList.contains('sb-visible'));
        await page.getByRole('button', {name:'Skip (Enter)',exact:true}).click();
        await page.waitForFunction(() => player.currentTime() >= 1 && player.currentTime() < 1.1);
        await page.evaluate(() => { for (let i = 0; i < 10; i++) player.trigger('timeupdate'); });
        assert.ok(await page.evaluate(() => window.sbSeekCount <= 2));
        assert.deepEqual(errors, []);
        await context.close();
    });
}

for (const engine of engines) {
    test(`${engine}: audio-only playback hides video darkening`, async () => {
        const {page, context, errors} = await pageFor(engine, {
            fixture:'watch-single', realPlayer:true, videoData:{params:{listen:true}}
        });
        await page.evaluate(() => { player.hasStarted(true); player.userActive(true); });
        await page.locator('.vjs-desktop-settings').click();
        await page.getByRole('menuitem', {name:'Advanced', exact:true}).click();
        assert.equal(await page.locator('.player-darken').count(), 0);
        assert.deepEqual(errors, []);
        await context.close();
    });

    for (const touch of [false, true]) test(`${engine}: temporary video darkening on ${touch ? 'mobile' : 'desktop'}`, async () => {
        const {page, context, errors, preferenceWrites} = await pageFor(engine, {
            fixture:'watch-single', realPlayer:true, touch, width:touch ? 390 : 1280, height:844
        });
        const slider = page.getByRole('slider', {name:'Darken video'});
        const filter = () => page.locator('video.vjs-tech').evaluate(video => getComputedStyle(video).filter);
        async function openSettings() {
            await page.evaluate(() => { player.hasStarted(true); player.userActive(true); });
            await page.locator(touch ? '.vjs-mobile-settings' : '.vjs-desktop-settings').click();
            if (!touch) await page.getByRole('menuitem', {name:'Advanced', exact:true}).click();
            const more = page.locator('.player-settings-more > summary');
            assert.equal(await more.textContent(), 'More');
            if (!await slider.isVisible()) await more.click();
        }
        await openSettings();
        assert.equal(await slider.inputValue(), '0');
        assert.equal(await filter(), 'none');
        await slider.press('End');
        assert.equal(await slider.getAttribute('aria-valuetext'), '90%');
        assert.equal(await filter(), 'brightness(0.1)');
        await slider.press('ArrowLeft');
        assert.equal(await slider.inputValue(), '89');
        await slider.press('Home');
        assert.equal(await filter(), 'none');
        if (touch) await slider.tap();
        else await slider.click();
        const level = await slider.inputValue();
        assert.ok(Number(level) > 0 && Number(level) < 90);
        await slider.press('Escape');
        await page.evaluate(() => { player.currentTime(1); player.refreshBuffer(); player.trigger('fullscreenchange'); });
        await page.waitForFunction(() => player.readyState() >= 2 && !player.seeking());
        await openSettings();
        assert.equal(await slider.inputValue(), level);
        assert.equal(await filter(), 'brightness(' + (100 - Number(level)) / 100 + ')');
        assert.ok(await page.locator('.video-js, .vjs-control-bar, .vjs-text-track-display').evaluateAll(
            elements => elements.every(el => getComputedStyle(el).filter === 'none')));
        assert.deepEqual(preferenceWrites, []);
        await page.evaluate(() => {
            window.dispatchEvent(new PageTransitionEvent('pagehide', {persisted:true}));
            window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted:true}));
        });
        assert.equal(await filter(), 'none');
        if (await slider.isVisible()) await slider.press('Escape');
        await openSettings();
        assert.equal(await slider.inputValue(), '0');
        await slider.press('End');
        await page.reload();
        await openSettings();
        assert.equal(await slider.inputValue(), '0');
        assert.equal(await filter(), 'none');
        await slider.press('End');
        await page.goto('https://invidious.test/watch?v=abcdefghijk');
        assert.equal(await filter(), 'none');
        await page.goBack();
        assert.equal(await filter(), 'none');
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: mobile accumulated seeking commits once and restores playback`, async () => {
        const {page, context, errors} = await pageFor(engine, {fixture:'embed-mobile',route:'embed/2isYuQZMbdU',realPlayer: true, touch: true, width: 390, height: 844});
        await page.evaluate(() => { player.muted(true); player.play(); });
        await page.waitForFunction(() => player.currentTime() > .1 && player.getChild('TouchOverlay'));
        // Keep the real input surface and player event system, with a deterministic
        // long timeline so timing assertions do not depend on the four-second clip.
        await page.evaluate(() => {
            player.pause();
            window.seekState = {position: 40, playing: true, writes: []};
            player.currentTime = function (value) {
                if (value !== undefined) { seekState.position = value; seekState.writes.push(value); player.trigger('seeking'); }
                return seekState.position;
            };
            player.seekable = () => ({length: 1, start: () => 0, end: () => 120});
            player.paused = () => !seekState.playing;
            player.pause = () => { seekState.playing = false; player.trigger('pause'); };
            player.play = () => { seekState.playing = true; player.trigger('play'); return Promise.resolve(); };
        });
        const box = await page.locator('.vjs-touch-overlay').boundingBox();
        const tap = direction => page.touchscreen.tap(box.x + box.width * (direction === 'left' ? .15 : .85), box.y + box.height * .3);
        await tap('right'); await tap('right');
        assert.equal(await page.locator('.mobile-seek-feedback').textContent(), '+10 s');
        await tap('right');
        assert.equal(await page.locator('.mobile-seek-feedback').textContent(), '+20 s');
        assert.deepEqual(await page.evaluate(() => [seekState.playing, seekState.writes]), [false, []]);
        await tap('left');
        assert.equal(await page.locator('.mobile-seek-feedback').textContent(), '+10 s');
        await page.waitForFunction(() => seekState.writes.length === 1);
        assert.deepEqual(await page.evaluate(() => [seekState.position, seekState.playing]), [50, true]);
        await page.evaluate(() => { seekState.playing = false; seekState.position = 5; seekState.writes = []; });
        await tap('left'); await tap('left');
        assert.equal(await page.locator('.mobile-seek-feedback').textContent(), '−5 s');
        await page.waitForFunction(() => seekState.writes.length === 1);
        assert.deepEqual(await page.evaluate(() => [seekState.position, seekState.playing]), [0, false]);
        await page.evaluate(() => { seekState.position = 40; seekState.writes = []; });
        await tap('right'); await tap('right'); await tap('left');
        assert.equal(await page.locator('.mobile-seek-feedback').textContent(), '+0 s');
        await page.waitForTimeout(600);
        assert.deepEqual(await page.evaluate(() => seekState.writes), []);
        await page.evaluate(() => { seekState.position = 40; seekState.writes = []; player.userActive(true); });
        await tap('right'); await tap('right');
        await page.locator('.vjs-mobile-settings').tap();
        await page.waitForTimeout(600);
        assert.deepEqual(await page.evaluate(() => seekState.writes), []);
        assert.equal(await page.locator('.mobile-seek-feedback').textContent(), '');
        assert.deepEqual(errors, []);
        await context.close();
    });
}

for (const engine of engines) {
    test(`${engine}: mobile settings preserve playing, captions, sharing and SponsorBlock`, async () => {
        const {page, context, errors} = await pageFor(engine, {fixture:'embed-mobile',route:'embed/2isYuQZMbdU',realPlayer: true, touch: true, width: 390, height: 844,
            sponsorblock: {enabled: true, modes: {sponsor: 'manual'}},
            sponsorblockSegments: [{id: 'mobile', category: 'sponsor', start: 0, end: 3.8}]});
        await page.evaluate(() => { player.muted(true); player.loop(true); player.play(); });
        await page.waitForFunction(() => player.currentTime() > .1);
        const skip = page.locator('.sb-skip');
        await skip.waitFor({state: 'visible'});
        assert.match(await skip.getAttribute('aria-label'), /^Skip/);
        assert.ok((await skip.boundingBox()).width >= 44);
        assert.equal(await page.locator('.sb-overlay > span').first().isVisible(), false);
        await page.locator('.vjs-mobile-settings').tap();
        const panel = page.locator('.mobile-player-settings');
        assert.equal(await page.evaluate(() => player.paused()), false);
        assert.equal(await skip.isVisible(), false);
        await panel.getByRole('button', {name: /^Captions/}).tap();
        await panel.getByRole('button', {name: 'Caption appearance'}).tap();
        await page.screenshot({path: path.join(artifacts, `${engine}-mobile-caption-appearance.png`)});
        await panel.getByRole('button', {name: 'Back', exact: true}).focus();
        await page.keyboard.press('Shift+Tab');
        assert.equal(await panel.evaluate(el => el.contains(document.activeElement)), true);
        assert.equal(await page.evaluate(() => player.paused()), false);
        await panel.getByRole('button', {name: 'Back', exact: true}).tap();
        await panel.getByRole('button', {name: 'Share', exact: true}).tap();
        assert.ok(await panel.locator('input').count() > 0);
        await page.screenshot({path: path.join(artifacts, `${engine}-mobile-sharing.png`)});
        assert.equal(await page.evaluate(() => player.paused()), false);
        await page.keyboard.press('Escape');
        await panel.waitFor({state: 'hidden'});
        await page.waitForFunction(() => document.querySelector('.vjs-mobile-settings') === document.activeElement);
        assert.equal(await page.locator('.vjs-mobile-settings').evaluate(el => el === document.activeElement), true);
        await page.evaluate(() => { player.pause(); player.currentTime(.5); });
        await skip.waitFor({state: 'visible'});
        await skip.tap();
        await page.waitForFunction(() => player.currentTime() >= 3.8);
        assert.deepEqual(errors, []);
        await context.close();
    });
    test(`${engine}: embed mobile settings fill viewport and fullscreen`, async () => {
        const {page, context, errors} = await pageFor(engine, {fixture: 'embed-mobile', realPlayer: true, touch: true, width: 390, height: 844});
        await page.evaluate(() => { player.muted(true); player.play(); });
        await page.waitForFunction(() => player.currentTime() > .1);
        await page.locator('.vjs-mobile-settings').tap();
        const panel = page.locator('.mobile-player-settings');
        await panel.waitFor({state: 'visible'});
        assert.equal((await panel.boundingBox()).height, 844);
        await panel.getByRole('button', {name: 'Close', exact: true}).tap();
        await page.locator('.vjs-fullscreen-control').tap();
        await page.waitForFunction(() => player.isFullscreen());
        await page.locator('.vjs-mobile-settings').tap();
        await panel.waitFor({state: 'visible'});
        assert.equal(await panel.evaluate(el => Math.abs(el.getBoundingClientRect().height - innerHeight) < 1), true);
        await page.screenshot({path: path.join(artifacts, `${engine}-embed-mobile-settings.png`)});
        assert.deepEqual(errors, []);
        await context.close();
    });
}

for (const engine of engines) {
    test(`${engine}: mobile quality and track settings follow available options`, async () => {
        const {page, context, errors} = await pageFor(engine, {fixture:'embed-mobile',route:'embed/2isYuQZMbdU',realPlayer: true, touch: true, width: 390, height: 844, extraQuality: true});
        await page.evaluate(() => { player.muted(true); player.play(); });
        await page.waitForFunction(() => player.currentTime() > .1);
        await page.evaluate(() => { player.pause(); player.currentTime(1); player.userActive(true); });
        await page.waitForFunction(() => player.currentTime() >= .9 && !player.seeking());
        await page.locator('.vjs-mobile-settings').tap();
        const initialPanel = page.locator('.mobile-player-settings');
        await initialPanel.getByRole('button', {name: /^Quality/}).tap();
        await initialPanel.getByRole('button', {name: 'high', exact: true}).tap();
        await page.waitForFunction(() => player.currentTime() >= .9 && !player.seeking());
        assert.equal(await page.evaluate(() => player.paused()), true);
        await page.evaluate(() => player.play());
        await initialPanel.getByRole('button', {name: /^Quality/}).tap();
        await initialPanel.getByRole('button', {name: 'medium', exact: true}).tap();
        await page.waitForFunction(() => !player.paused() && player.currentTime() >= .9);
        await initialPanel.getByRole('button', {name: 'Close', exact: true}).tap();
        await page.evaluate(() => {
            player.pause(); player.userActive(true);
            // Synthetic renditions exercise the installed quality-level API without upstream DASH.
            video_data.params.quality = 'dash';
            [360, 720].forEach(height => {
                let enabled = true;
                player.qualityLevels().addQualityLevel({id: String(height), height, bitrate: height * 1000,
                    enabled: value => value === undefined ? enabled : (enabled = value)});
            });
            player.audioTracks().addTrack(new videojs.AudioTrack({id: 'en', kind: 'main', label: 'English', language: 'en', enabled: true}));
            player.audioTracks().addTrack(new videojs.AudioTrack({id: 'id', kind: 'alternative', label: 'Indonesian', language: 'id'}));
        });
        await page.locator('.vjs-mobile-settings').tap();
        const panel = page.locator('.mobile-player-settings');
        await panel.getByRole('button', {name: /^Quality/}).tap();
        await panel.getByRole('button', {name: /^720p/}).tap();
        assert.deepEqual(await page.evaluate(() => Array.from(player.qualityLevels()).map(level => level.enabled)), [false, true]);
        await panel.getByRole('button', {name: /^Quality/}).tap();
        await panel.getByRole('button', {name: 'Auto', exact: true}).tap();
        assert.deepEqual(await page.evaluate(() => Array.from(player.qualityLevels()).map(level => level.enabled)), [true, true]);
        await panel.getByRole('button', {name: /^Audio/}).tap();
        await panel.getByRole('button', {name: /Indonesian/}).tap();
        assert.equal(await page.evaluate(() => Array.from(player.audioTracks()).find(track => track.enabled).language), 'id');
        await panel.getByRole('button', {name: /^Captions/}).tap();
        await panel.getByRole('button', {name: 'English', exact: true}).tap();
        assert.equal(await page.evaluate(() => Array.from(player.textTracks()).find(track => track.mode === 'showing').label), 'English');
        assert.deepEqual(errors, []);
        await context.close();
    });
}

test('DASH player source keeps the complete rendition manifest', () => {
    const playerTemplate = fs.readFileSync(path.join(root, 'src/invidious/views/components/player.ecr'), 'utf8');
    assert.doesNotMatch(playerTemplate, /unique_res=1/);
    assert.match(playerTemplate, /\/api\/manifest\/dash\/id\/.*\?local=true/);
});

async function waitForCodecPlayer(page, condition) {
    try {
        await page.waitForFunction(condition, null, {timeout:10000});
    } catch (error) {
        const state = await page.evaluate(() => ({readyState:player.readyState(), time:player.currentTime(), paused:player.paused(),
            error:player.error(), preference:video_data.params, source:player.currentSource(),
            levels:Array.from(player.qualityLevels()).map(level => ({id:level.id, enabled:level.enabled})),
            selection:InvidiousStreamMenus.qualitySelection(player),
            codecs:['avc1.42E01E','av01.0.04M.08'].map(codec => [codec, MediaSource.isTypeSupported(`video/mp4; codecs="${codec}"`)])}));
        throw new Error(JSON.stringify(state), {cause:error});
    }
}

for (const engine of engines) {
    test(`${engine}: preferred video codec shares the playback category and saves without JavaScript`, async () => {
        const {page, context} = await pageFor(engine, {fixture:'settings-playback', route:'preferences?section=playback', width:1280, javascript:false});
        const codec = page.getByLabel('Preferred DASH video codec:', {exact:true});
        assert.deepEqual(await codec.locator('option').allTextContents(), ['Auto', 'AV1', 'H.264']);
        assert.equal(await codec.inputValue(), 'auto');
        assert.equal(await codec.evaluate(el => el.form === document.getElementById('setting-quality').form), true);
        assert.equal(await page.locator('#setting-video_codec-help').count(), 0);
        assert.equal(await page.locator('#setting-quality_sabr').inputValue(), 'av1');
        assert.equal(await codec.evaluate(el => el.compareDocumentPosition(document.getElementById('setting-quality_dash')) & Node.DOCUMENT_POSITION_FOLLOWING), 4);
        await codec.focus();
        assert.equal(await codec.evaluate(el => document.activeElement === el), true);
        await codec.selectOption('av1');
        await codec.scrollIntoViewIfNeeded();
        await page.screenshot({path:path.join(artifacts, `${engine}-preferred-codec-setting.png`)});
        const posted = page.waitForRequest(request => request.method() === 'POST' && new URL(request.url()).pathname === '/preferences');
        await page.getByRole('button', {name:'Save preferences', exact:true}).click();
        assert.equal(new URLSearchParams((await posted).postData()).get('video_codec'), 'av1');
        await context.close();
    });

    test(`${engine}: preferred codec reaches the initial DASH rendition selector on watch and embed`, async () => {
        const formats = [
            {itag:'h-1080', height:1080, fps:30, bitrate:200000, mimeType:'video/mp4; codecs="avc1.42E01E"'},
            {itag:'av-1080', height:1080, fps:30, bitrate:100000, mimeType:'video/mp4; codecs="av01.0.04M.08"'},
            {itag:'av-720', height:720, fps:30, bitrate:50000, mimeType:'video/mp4; codecs="av01.0.04M.08"'}
        ];
        const manifest = `<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT4S" minBufferTime="PT1S">
            <Period><AdaptationSet mimeType="video/mp4" contentType="video">
                <SegmentTemplate timescale="1" duration="1" startNumber="1" initialization="/codec-media-$RepresentationID$-init.mp4" media="/codec-media-$RepresentationID$-$Number$.m4s"/>
                ${formats.map(format => `<Representation id="${format.itag}" codecs="${format.mimeType.match(/"([^"]+)"/)[1]}" bandwidth="${format.bitrate}" width="${format.height * 16 / 9}" height="${format.height}" frameRate="30"/>`).join('')}
            </AdaptationSet></Period></MPD>`;
        const unsupportedManifest = manifest.replaceAll('av01.0.04M.08', 'av01.0.99M.08');
        for (const [route, codec, quality, expected, overriddenManifest] of [
            ['watch?v=2isYuQZMbdU','av1','auto','av-'], ['embed/2isYuQZMbdU','h264','auto','h-1080'],
            ['watch?v=2isYuQZMbdU','h264','720p','av-720'],
            ['watch?v=2isYuQZMbdU','av1','auto','h-1080',unsupportedManifest]
        ]) {
            const {page, context, errors, requests} = await pageFor(engine, {route, realPlayer:true, dashManifest:overriddenManifest || manifest,
                videoData:{params:{quality:'dash', quality_dash:quality, video_codec:codec}}, playerData:{stats_formats:formats}});
            if (overriddenManifest) {
                assert.equal(await page.evaluate(() => MediaSource.isTypeSupported('video/mp4; codecs="av01.0.99M.08"')), false);
            }
            await page.evaluate(() => { player.muted(true); player.play().catch(() => {}); });
            await waitForCodecPlayer(page, () => player.tech({IWillNotUseThisInPlugins:true}).vhs?.masterPlaylistController_?.initialMedia_);
            const initial = await page.evaluate(() => player.tech({IWillNotUseThisInPlugins:true}).vhs.masterPlaylistController_.initialMedia_.attributes.NAME);
            if (expected === 'av-') assert.match(initial, /^av-/);
            else assert.equal(initial, expected);
            await page.waitForFunction(() => player.qualityLevels().length > 0);
            const firstMedia = requests.find(url => url.startsWith('/codec-media-'));
            if (firstMedia) assert.ok(firstMedia.startsWith(`/codec-media-${expected}`));
            assert.deepEqual(errors, []);
            await context.close();
        }
    });

    test(`${engine}: preferred codec Auto and manual selections survive buffer refresh on mobile`, async () => {
        const formats = [
            {itag:'av', height:720, fps:30, bitrate:1000000, mimeType:'video/mp4; codecs="av01"'},
            {itag:'h', height:720, fps:30, bitrate:2000000, mimeType:'video/mp4; codecs="avc1"'}
        ];
        const {page, context, errors} = await pageFor(engine, {fixture:'watch-single', realPlayer:true, touch:true, width:1280, height:900,
            videoData:{params:{quality:'dash', quality_dash:'auto', video_codec:'av1'}}, playerData:{stats_formats:formats}});
        await page.evaluate(() => { player.muted(true); player.play(); });
        await page.waitForFunction(() => player.currentTime() > .1);
        await page.evaluate(() => {
            const levels = player.qualityLevels();
            function add() {
                ['av','h'].forEach((id, index) => {
                    let enabled = true;
                    levels.addQualityLevel({id, height:720, bandwidth:(index + 1) * 1000000,
                        enabled: value => value === undefined ? enabled : (enabled = value)});
                });
            }
            window.recreateCodecLevels = () => player.one('loadstart', () => {
                Array.from(levels).forEach(level => levels.removeQualityLevel(level)); add();
            });
            add(); player.hasStarted(true); player.userActive(true);
        });
        await page.locator('.vjs-mobile-settings').tap();
        const qualityRow = page.locator('.mobile-player-settings .mobile-setting-row').filter({hasText:'Quality'});
        assert.equal(await qualityRow.getAttribute('aria-label'), 'Quality, Auto');
        await qualityRow.tap();
        assert.equal(await page.locator('.mobile-player-settings').getByRole('button', {name:'Auto', exact:true}).getAttribute('aria-pressed'), 'true');
        await page.locator('.mobile-player-settings').getByRole('button', {name:'720p30 · H.264, 2 Mbps', exact:true}).tap();
        await page.locator('.mobile-player-settings').getByRole('button', {name:'Close', exact:true}).tap();
        await page.evaluate(() => { recreateCodecLevels(); player.refreshBuffer(); });
        await waitForCodecPlayer(page, () => player.readyState() >= 1 && player.qualityLevels().length === 2 &&
            Array.from(player.qualityLevels()).find(level => level.id === 'h').enabled && !Array.from(player.qualityLevels()).find(level => level.id === 'av').enabled);
        assert.equal(await page.evaluate(() => InvidiousStreamMenus.selectedQualityText(player)), '720p30 · H.264 · 2 Mbps');
        assert.equal(await page.evaluate(() => {
            InvidiousStreamMenus.selectAutoQuality(player);
            // A late metadata notification from the previous refresh must not
            // restore its manual snapshot over the user's newer Auto choice.
            player.trigger('loadedmetadata');
            return InvidiousStreamMenus.isAutoQuality(player);
        }), true);
        await page.evaluate(() => { recreateCodecLevels(); player.refreshBuffer(); });
        await waitForCodecPlayer(page, () => player.readyState() >= 1 && player.qualityLevels().length === 2 &&
            Array.from(player.qualityLevels()).find(level => level.id === 'av').enabled && !Array.from(player.qualityLevels()).find(level => level.id === 'h').enabled);
        assert.equal(await page.evaluate(() => InvidiousStreamMenus.selectedQualityText(player)), 'Auto');
        assert.deepEqual(errors, []);
        await context.close();
    });
}

for (const engine of engines) {
    test(`${engine}: rich stream menus rank video and audio variants consistently`, async () => {
        const videoFormats = [
            {itag:'v8', height:1080, fps:30, bitrate:8000000, contentLength:'800000000', mimeType:'video/mp4; codecs="avc1.640028"'},
            {itag:'v6', height:1080, fps:30, bitrate:6000000, contentLength:'600000000', mimeType:'video/mp4; codecs="avc3.640028"'},
            {itag:'v5', height:1080, fps:30, bitrate:5000000, contentLength:'500000000', mimeType:'video/mp4; codecs="av01.0.08M.08"'},
            {itag:'v3', height:1080, fps:30, bitrate:3000000, contentLength:'300000000', mimeType:'video/mp4; codecs="av01.0.08M.10"'},
            {itag:'v1', height:1080, fps:30, bitrate:1000000, contentLength:'100000000', mimeType:'video/mp4; codecs="av01.0.08M.08"'},
            {itag:'v60', height:720, fps:60, bitrate:4000000, contentLength:'350000000', mimeType:'video/mp4; codecs="avc1.640028"'},
            {itag:'v30', height:720, fps:30, bitrate:2000000, mimeType:'video/webm; codecs="vp09.00.31.08"'}
        ];
        const audioFormats = [
            {itag:'oa-h', bitrate:128000, contentLength:'12800000', audioTrack:{id:'en.4', displayName:'English original', audioIsDefault:true}},
            {itag:'oa-m', bitrate:96000, contentLength:'9600000', audioTrack:{id:'en.4', displayName:'English original', audioIsDefault:true}},
            {itag:'oa-l', bitrate:64000, contentLength:'6400000', audioTrack:{id:'en.4', displayName:'English original', audioIsDefault:true}},
            {itag:'os-h', bitrate:120000, contentLength:'12000000', isDrc:true, audioTrack:{id:'en.4', displayName:'English original', audioIsDefault:true}},
            {itag:'os-l', bitrate:60000, contentLength:'6000000', isDrc:true, audioTrack:{id:'en.4', displayName:'English original', audioIsDefault:true}},
            {itag:'fr-h', bitrate:100000, contentLength:'10000000', audioTrack:{id:'fr.3', displayName:'French', audioIsDefault:false}},
            {itag:'fr-l', bitrate:50000, contentLength:'5000000', audioTrack:{id:'fr.3', displayName:'French', audioIsDefault:false}}
        ];
        const setup = async page => {
            await page.evaluate(() => {
                [
                    ['0-','v3',1080,3000000], ['1-','v60',720,4000000], ['2-','v8',1080,8000000], ['3-','v1',1080,1000000],
                    ['4-','v30',720,2000000], ['5-','v5',1080,5000000], ['6-','v6',1080,6000000]
                ].forEach(([id,itag,height,bitrate]) => {
                    let enabled = true;
                    const tech = player.tech({IWillNotUseThisInPlugins:true});
                    tech.vhs = tech.vhs || {};
                    tech.vhs._testRepresentations = tech.vhs._testRepresentations || [];
                    tech.vhs._testRepresentations.push({id, playlist:{attributes:{NAME:itag}}});
                    tech.vhs.representations = () => tech.vhs._testRepresentations;
                    player.qualityLevels().addQualityLevel({id, height, bandwidth:bitrate,
                        enabled: value => value === undefined ? enabled : (enabled = value)});
                });
                [
                    ['oa-h','English original [128000k]',false], ['oa-m','English original [96000k]',true],
                    ['oa-l','English original [64000k]',false], ['os-h','English original [120000k] Stable Volume',false],
                    ['os-l','English original [60000k] Stable Volume',false], ['fr-h','French [100000k]',false],
                    ['fr-l','French [50000k]',false]
                ].forEach(([id,label,enabled]) => player.audioTracks().addTrack(new videojs.AudioTrack({id, kind:id.startsWith('fr') || id.startsWith('os') ? 'alternative' : 'main', label, language:id.startsWith('fr') ? 'fr' : 'en', enabled})));
                InvidiousStreamMenus.selectAudioTrack(player, Array.from(player.audioTracks()).find(track => track.id === 'oa-m'));
            });
        };

        const desktop = await pageFor(engine, {realPlayer:true, videoData:{params:{quality:'dash'}}, playerData:{stats_formats:videoFormats.concat(audioFormats)}});
        await setup(desktop.page);
        const desktopResult = await desktop.page.evaluate(() => {
            player.hasStarted(true); player.userActive(true);
            const quality = InvidiousStreamMenus.qualityOptions(player);
            const audio = InvidiousStreamMenus.audioOptions(player);
            const stableOnly = InvidiousStreamMenus.audioOptions({audioTracks: () => [
                new videojs.AudioTrack({id:'regular', kind:'main', label:'English original', language:'en', enabled:true}),
                new videojs.AudioTrack({id:'stable', kind:'alternative', label:'English Stable Volume', language:'en'})
            ]});
            const uncertain = InvidiousStreamMenus.audioOptions({audioTracks: () => [
                new videojs.AudioTrack({id:'unknown-high', kind:'main', label:'Original A', language:'zz'}),
                new videojs.AudioTrack({id:'unknown-active', kind:'main', label:'Original B', language:'zz', enabled:true})
            ]});
            const genericTracks = [
                new videojs.AudioTrack({id:'generic-regular', kind:'main', label:'Original', language:'en', enabled:true}),
                new videojs.AudioTrack({id:'generic-stable', kind:'alternative', label:'Stable Volume', language:'en'})
            ];
            const generic = InvidiousStreamMenus.audioOptions({
                audioTracks: () => genericTracks,
                tech: () => ({vhs:{playlists:{master:{mediaGroups:{AUDIO:{main:{
                    Original:{playlists:[{attributes:{NAME:'oa-h'}}]},
                    'Stable Volume':{playlists:[{attributes:{NAME:'os-h'}}]}
                }}}}}}})
            });
            return {
                quality: quality.map(option => [option.primary, option.secondary]),
                rankedQuality: InvidiousStreamMenus.rankedQualityLevels(player).map(entry => entry.level.id),
                audio: audio.map(option => option.divider ? `--${option.primary}--` : option.primary),
                stableOnly: stableOnly.map(option => option.divider ? `--${option.primary}--` : option.primary),
                stableSecondary: stableOnly.map(option => option.secondary),
                uncertain: uncertain.map(option => [option.primary, option.secondary, option.selected]),
                generic: generic.map(option => [option.primary, option.secondary]),
                formatting: [InvidiousStreamMenus.formatBytes(999), InvidiousStreamMenus.formatBytes(1200),
                    InvidiousStreamMenus.formatBytes(1e9), InvidiousStreamMenus.formatBitrate(128000),
                    InvidiousStreamMenus.formatBytes(0), InvidiousStreamMenus.formatBitrate(0),
                    InvidiousStreamMenus.formatBitrate(-1), InvidiousStreamMenus.formatBitrate('unknown')]
            };
        });
        assert.deepEqual(desktopResult.quality, [
            ['Auto',''], ['1080p30 · H.264','800 MB · 8 Mbps'], ['1080p30 · H.264','600 MB · 6 Mbps'],
            ['1080p30 · AV1','500 MB · 5 Mbps'], ['1080p30 · AV1','100 MB · 1 Mbps'],
            ['720p60 · H.264','350 MB · 4 Mbps'], ['720p30 · VP9','2 Mbps']
        ]);
        assert.equal(await desktop.page.locator('.vjs-rich-quality,.vjs-rich-audio').count(),0,'stream choices have one visible Settings owner without hidden bar menus');
        assert.deepEqual(desktopResult.rankedQuality, ['2-','6-','5-','0-','3-','1-','4-']);
        assert.deepEqual(desktopResult.formatting, ['999 B','1.2 kB','1 GB','128 kbps','','','','']);
        assert.deepEqual(desktopResult.audio, [
            'English original · High Bitrate', 'English original', 'English original · Low Bitrate',
            'English original · Stable Volume · High Bitrate', 'English original · Stable Volume · Low Bitrate',
            '--Dubbed Audio--', 'French'
        ]);
        assert.deepEqual(desktopResult.stableOnly, ['English original', 'English · Original Audio · Stable Volume']);
        assert.deepEqual(desktopResult.stableSecondary, ['', '']);
        assert.deepEqual(desktopResult.uncertain, [['Original B', '', true]]);
        assert.deepEqual(desktopResult.generic, [
            ['English original', '12.8 MB · 128 kbps'],
            ['English original · Stable Volume', '12 MB · 120 kbps']
        ]);
        assert.equal(await desktop.page.locator('.vjs-desktop-settings').count(), 1);
        await desktop.page.evaluate(() => player.userActive(true));
        await desktop.page.locator('.vjs-desktop-settings').click();
        const qualityPanel = desktop.page.locator('.player-settings-panel');
        await qualityPanel.getByRole('menuitem', {name:/^Quality/}).click();
        assert.deepEqual(await qualityPanel.locator('.stream-option-primary').allTextContents(), desktopResult.quality.map(option => option[0]));
        assert.equal(await qualityPanel.getByRole('menuitemradio', {name:'Auto',exact:true}).getAttribute('aria-checked'), 'true');
        await desktop.page.screenshot({path:path.join(artifacts, `${engine}-codec-quality-desktop.png`)});
        await qualityPanel.getByRole('menuitemradio', {name:'1080p30 · AV1, 500 MB · 5 Mbps', exact:true}).click();
        assert.equal(await desktop.page.evaluate(() => InvidiousStreamMenus.selectedText(InvidiousStreamMenus.qualityOptions(player))), '1080p30 · AV1');
        assert.equal(await desktop.page.evaluate(() => InvidiousStreamMenus.selectedQualityText(player)), '1080p30 · AV1 · 5 Mbps');
        assert.deepEqual(await desktop.page.evaluate(() => Array.from(player.qualityLevels()).map(level => level.enabled)), [false,false,false,false,false,true,false]);
        await desktop.page.evaluate(() => InvidiousStreamMenus.qualityOptions(player)[0].select());
        assert.equal(await desktop.page.evaluate(() => Array.from(player.qualityLevels()).every(level => level.enabled)), true);
        await desktop.page.evaluate(() => InvidiousStreamMenus.audioOptions(player)[0].select());
        assert.deepEqual(await desktop.page.evaluate(() => InvidiousStreamMenus.audioOptions(player).map(option => option.divider ? `--${option.primary}--` : option.primary)), [
            'English original · High Bitrate', 'English original · Low Bitrate',
            'English original · Stable Volume · High Bitrate', 'English original · Stable Volume · Low Bitrate',
            '--Dubbed Audio--', 'French'
        ]);
        await desktop.page.screenshot({path:path.join(artifacts, `${engine}-rich-stream-controls.png`)});
        assert.deepEqual(desktop.errors, []);
        await desktop.context.close();

        const mobile = await pageFor(engine, {realPlayer:true, touch:true, width:1280, height:900, videoData:{params:{quality:'dash'}}, playerData:{stats_formats:videoFormats.concat(audioFormats)}});
        await setup(mobile.page);
        await mobile.page.evaluate(() => {
            player.hasStarted(true); player.userActive(true);
            Array.from(player.qualityLevels()).forEach(level => { level.enabled = level.id === '0-'; });
        });
        await mobile.page.locator('.vjs-mobile-settings').tap();
        const audioRow = mobile.page.locator('.mobile-player-settings .mobile-setting-row').filter({hasText:'Audio'});
        assert.match(await audioRow.getAttribute('aria-label'), /^Audio, English original/);
        assert.equal(await audioRow.locator('.mobile-setting-value').getAttribute('title'), 'English original');
        assert.equal(await audioRow.locator('.mobile-setting-value').evaluate(el => getComputedStyle(el).textOverflow), 'ellipsis');
        const qualityRow = mobile.page.locator('.mobile-player-settings .mobile-setting-row').filter({hasText:'Quality'});
        assert.equal(await qualityRow.getAttribute('aria-label'), 'Quality, 1080p30 · AV1 · 3 Mbps');
        assert.equal(await qualityRow.locator('.mobile-setting-value').getAttribute('title'), '1080p30 · AV1 · 3 Mbps');
        await mobile.page.locator('.mobile-player-settings').getByRole('button', {name:/^Quality/}).tap();
        assert.deepEqual(await mobile.page.locator('.mobile-player-settings .stream-option-primary').allTextContents(), desktopResult.quality.map(option => option[0]));
        assert.deepEqual(await mobile.page.locator('.mobile-player-settings .stream-option-secondary').allTextContents(), desktopResult.quality.slice(1).map(option => option[1]));
        assert.equal(await mobile.page.locator('.mobile-player-settings button[aria-pressed="true"]').count(), 0);
        assert.equal(await mobile.page.locator('.mobile-player-settings').evaluate(el => el.scrollWidth <= el.clientWidth), true);
        await mobile.page.screenshot({path:path.join(artifacts, `${engine}-codec-quality-mobile.png`)});
        await mobile.page.locator('.mobile-player-settings').getByRole('button', {name:'1080p30 · AV1, 100 MB · 1 Mbps', exact:true}).tap();
        assert.deepEqual(await mobile.page.evaluate(() => Array.from(player.qualityLevels()).map(level => level.enabled)), [false,false,false,true,false,false,false]);
        assert.equal(await qualityRow.getAttribute('aria-label'), 'Quality, 1080p30 · AV1 · 1 Mbps');
        await qualityRow.tap();
        await mobile.page.locator('.mobile-player-settings').getByRole('button', {name:'Auto', exact:true}).tap();
        assert.equal(await mobile.page.evaluate(() => Array.from(player.qualityLevels()).every(level => level.enabled)), true);
        assert.equal(await qualityRow.getAttribute('aria-label'), 'Quality, Auto');
        assert.deepEqual(mobile.errors, []);
        await mobile.context.close();

        const embed = await pageFor(engine, {fixture:'embed-mobile', route:'embed/2isYuQZMbdU', realPlayer:true, touch:true, width:320, height:700, videoData:{params:{quality:'dash'}}, playerData:{stats_formats:videoFormats.concat(audioFormats)}});
        await setup(embed.page);
        await embed.page.evaluate(() => { player.hasStarted(true); player.userActive(true); });
        await embed.page.locator('.vjs-mobile-settings').tap();
        await embed.page.locator('.mobile-player-settings').getByRole('button', {name:/^Quality/}).tap();
        assert.deepEqual(await embed.page.locator('.mobile-player-settings .stream-option-primary').allTextContents(), desktopResult.quality.map(option => option[0]));
        assert.deepEqual(embed.errors, []);
        await embed.context.close();

        const preferred = await pageFor(engine, {realPlayer:true, videoData:{params:{quality:'dash', quality_dash:'720p'}}, playerData:{stats_formats:videoFormats}});
        await setup(preferred.page);
        const selectedFor = async preference => preferred.page.evaluate(value => {
            video_data.params.quality_dash = value;
            player.trigger('loadedmetadata');
            return Array.from(player.qualityLevels()).find(level => level.enabled).id;
        }, preference);
        assert.equal(await selectedFor('720p'), '1-');
        assert.equal(await selectedFor('best'), '2-');
        assert.equal(await selectedFor('worst'), '4-');
        assert.deepEqual(preferred.errors, []);
        await preferred.context.close();
    });
}

for (const engine of engines) {
    test(`${engine}: diagnostics are local, accessible and sanitize snapshots`, async () => {
        const {page, context, requests, errors} = await pageFor(engine, {realPlayer: true});
        await page.waitForFunction(() => !!player.statsForNerds);
        await page.evaluate(() => { player.hasStarted(true); player.userActive(true); });
        const result = await page.evaluate(() => {
            const video = player.el().querySelector('video');
            Object.defineProperty(video, 'readyState', {configurable:true, get:() => 4});
            video.getVideoPlaybackQuality = () => ({droppedVideoFrames:0,totalVideoFrames:0});
            player.currentTime = () => 5;
            player.buffered = () => ({length:2,start:i => [0,10][i],end:i => [4,20][i]});
            const gap = player.statsForNerds.snapshot();
            player.currentTime = () => 12;
            const ahead = player.statsForNerds.snapshot();
            const tech = player.tech({IWillNotUseThisInPlugins:true});
            tech.vhs = {stats:{bandwidth:9000000, mediaBytesTransferred:0,mediaTransferDuration:0}, playlists:{media:() => ({attributes:{NAME:'137',CODECS:'avc1.test',RESOLUTION:{width:1920,height:1080}}})}};
            const initial = player.statsForNerds.snapshot();
            tech.vhs.stats.mediaBytesTransferred = 1000; tech.vhs.stats.mediaTransferDuration = 10;
            const measured = player.statsForNerds.snapshot();
            tech.vhs.playlists.media = () => ({attributes:{NAME:'136',RESOLUTION:{width:1280,height:720}}});
            const switched = player.statsForNerds.snapshot();
            delete tech.vhs;
            video.getVideoPlaybackQuality = undefined;
            const originalSource = player.currentSource;
            player.currentSource = () => ({type:'application/x-mpegURL'});
            video_data.live_now = true;
            player.seekable = () => ({length:1,start:() => 0,end:() => 20});
            const native = player.statsForNerds.snapshot();
            video_data.live_now = false; video_data.params.listen = true;
            const audio = player.statsForNerds.snapshot();
            video_data.params.listen = false; player.currentSource = originalSource;
            return {gap,ahead,initial,measured,switched,native,audio};
        });
        assert.equal(result.gap.metrics.buffer, 0);
        assert.equal(result.ahead.metrics.buffer, 8);
        assert.equal(result.gap.metrics.frames, '0 / 0 (0%)');
        assert.equal(result.gap.metrics.bandwidth, null);
        assert.equal(result.initial.metrics.bandwidth, null);
        assert.equal(result.measured.metrics.bandwidth, 9);
        assert.equal(result.switched.metrics.quality, '1280 × 720');
        assert.equal(result.switched.metrics.codecs, null);
        assert.equal(result.native.metrics.frames, null);
        assert.equal(result.native.metrics.bandwidth, null);
        assert.equal(result.native.metrics.live, 8);
        assert.equal(result.native.mode, 'HLS');
        assert.equal(result.audio.mode, 'audio-only');
        assert.ok(!JSON.stringify(result).includes('https://'));
        await page.waitForLoadState('networkidle');
        const before = requests.length;
        await openPlayerAdvancedAction(page, 'Stats for nerds');
        const buffering = await page.evaluate(() => {
            player.paused = () => false; player.seeking = () => false;
            player.trigger('waiting');
            const initial = player.statsForNerds.snapshot().metrics.stalls;
            player.trigger('playing'); player.trigger('seeking'); player.trigger('waiting');
            const seeking = player.statsForNerds.snapshot().metrics.stalls;
            player.trigger('playing'); player.trigger('waiting');
            const stalled = player.statsForNerds.snapshot().metrics.stalls;
            player.trigger('pause'); player.trigger('waiting');
            const paused = player.statsForNerds.snapshot().metrics.stalls;
            player.trigger('loadstart');
            return {initial,seeking,stalled,paused,reset:player.statsForNerds.snapshot().metrics.stalls};
        });
        assert.ok(buffering.initial.startsWith('0 /'));
        assert.ok(buffering.seeking.startsWith('0 /'));
        assert.ok(buffering.stalled.startsWith('1 /'));
        assert.ok(buffering.paused.startsWith('1 /'));
        assert.ok(buffering.reset.startsWith('0 /'));
        await page.locator('.player-stats button', {hasText:'Details'}).click();
        await page.waitForTimeout(1100);
        assert.equal(await page.locator('.player-stats svg').count(), 2);
        await page.screenshot({path:path.join(artifacts, engine + '-stats-desktop.png')});
        await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {configurable:true,value:{writeText:() => Promise.reject(new Error('Denied'))}}));
        await page.locator('.player-stats button', {hasText:'Copy diagnostics'}).click();
        const copied = JSON.parse(await page.locator('.player-stats textarea').inputValue());
        assert.deepEqual(Object.keys(copied).sort(), ['availabilityReasons','metrics','mode','observationSeconds','playerVersion','version','videoId'].sort());
        await page.evaluate(() => player.statsForNerds.hide());
        const seconds = await page.evaluate(() => player.statsForNerds.snapshot().observationSeconds);
        await page.waitForTimeout(1100);
        assert.equal(await page.evaluate(() => player.statsForNerds.snapshot().observationSeconds), seconds);
        assert.deepEqual(requests.slice(before).filter(url => !/^\/icons\/lucide\.svg(?:\?|$)/.test(url)), [], 'Diagnostics may load only the shared local icon sprite');
        assert.deepEqual(errors, []);
        await context.close();
    });
    test(`${engine}: mobile and embed diagnostics fit and return to compact view`, async () => {
        for (const fixture of ['watch-single','embed-mobile']) {
            const {page,context,errors} = await pageFor(engine,{fixture,realPlayer:true,touch:true,width:fixture==='embed-mobile'?390:1280,height:844});
            await page.waitForFunction(() => !!player.statsForNerds);
        await page.evaluate(() => { player.hasStarted(true); player.userActive(true); });
            await page.locator('.vjs-mobile-settings').click();
            await page.locator('.mobile-player-settings button', {hasText:'Stats for nerds'}).click();
            assert.equal(await page.locator('.mobile-player-settings').isVisible(),false);
            await page.locator('.player-stats button', {hasText:'Details'}).click();
            assert.equal(await page.locator('.player-stats').evaluate(el => el.scrollWidth <= el.clientWidth + 1),true);
            await page.screenshot({path:path.join(artifacts, engine + '-stats-' + fixture + '.png')});
            await page.locator('.player-stats button', {hasText:'Close',exact:true}).click();
            assert.equal(await page.locator('.player-stats').isVisible(),true);
            assert.equal(await page.locator('.player-stats').evaluate(el => el.classList.contains('stats-expanded')),false);
            await page.locator('.player-stats button', {hasText:'Close',exact:true}).click();
            assert.equal(await page.locator('.player-stats').isVisible(),false);
            assert.deepEqual(errors,[]);
            await context.close();
        }
    });
}



for (const engine of engines) {

}

for (const engine of engines) {
    test(`${engine}: volume slider opens at full width and maps slider position to gain`, async () => {
        const {page} = await pageFor(engine, {realPlayer: true});
        await page.emulateMedia({reducedMotion: 'no-preference'});
        await page.waitForFunction(() => window.player && player.volume);
        await page.evaluate(() => { player.muted(true); return player.play(); });
        await page.evaluate(() => {
            const bar = document.querySelector('.vjs-volume-bar');
            document.querySelector('.vjs-mute-control').addEventListener('mouseenter', () => {
                requestAnimationFrame(() => { window.firstWidth = bar.getBoundingClientRect().width; });
            }, {once: true});
        });
        await page.locator('.vjs-mute-control').hover();
        await page.waitForFunction(() => window.firstWidth > 0);
        const bar = await page.locator('.vjs-volume-bar').boundingBox();
        assert.ok(bar.width >= 100);
        assert.equal(await page.evaluate(() => window.firstWidth), bar.width);
        await page.mouse.move(bar.x + bar.width - 1, bar.y + bar.height / 2);
        await page.mouse.down();
        for (const level of [0.95, 0.75, 0.5, 0.25, 0, 1]) {
            await page.mouse.move(bar.x + level * bar.width, bar.y + bar.height / 2);
            const [position, gain] = await page.evaluate(() => [player.volume(), player.el().querySelector('video').volume]);
            assert.ok(Math.abs(position - level) <= 1 / bar.width);
            assert.ok(Math.abs(gain - position ** 2) < 1e-6);
        }
        await page.mouse.up();
        await page.evaluate(() => { player.volume(.5); change_volume(.1); });
        assert.equal(await page.evaluate(() => player.el().querySelector('video').volume), .36);
        await page.evaluate(() => { player.volume(0); });
        await page.locator('.vjs-mute-control').click();
        assert.equal(await page.evaluate(() => player.volume()), .6);
    });

    test(`${engine}: browser volume is local, ignores legacy values and preserves speed`, async () => {
        const {page, context, errors} = await pageFor(engine, {realPlayer: true,
            videoData: {params: {volume: 12}}, route: 'watch?v=2isYuQZMbdU&volume=8',
            initScript: () => { if (!localStorage.getItem('seeded')) { localStorage.setItem('seeded', '1'); localStorage.setItem('invidious_player_volume', '0'); document.cookie = 'PREFS=' + encodeURIComponent(JSON.stringify({volume: 7, speed: 1})) + '; path=/; domain=.invidious.test'; } }});
        await page.waitForFunction(() => window.player && player.volume);
        assert.equal(await page.evaluate(() => player.volume()), 0);
        await page.evaluate(() => { player.muted(true); return player.play(); });
        await page.waitForFunction(() => player.readyState() >= 1);
        await page.evaluate(() => { player.pause(); player.volume(.37); player.playbackRate(1.5); });
        await page.waitForFunction(() => helpers.storage.get('invidious_player_volume') === .37);
        await page.waitForFunction(() => JSON.parse(decodeURIComponent(document.cookie.split('; ').find(c => c.startsWith('PREFS=')).slice(6))).speed === 1.5);
        assert.deepEqual(await page.evaluate(() => JSON.parse(decodeURIComponent(document.cookie.split('; ').find(c => c.startsWith('PREFS=')).slice(6)))), {speed: 1.5});
        await page.reload();
        await page.waitForFunction(() => window.player && player.volume);
        assert.equal(await page.evaluate(() => player.volume()), .37);
        await page.evaluate(() => player.muted(true));
        assert.equal(await page.evaluate(() => helpers.storage.get('invidious_player_volume')), .37);
        await page.evaluate(() => { helpers.storage.set('invidious_player_volume', .62); player.muted(false); });
        assert.equal(await page.evaluate(() => helpers.storage.get('invidious_player_volume')), .62);
        for (const value of ['garbage', '2', '-1', '', 'NaN']) {
            await page.evaluate(value => localStorage.setItem(helpers.storage.key('invidious_player_volume'), value), value);
            await page.reload();
            await page.waitForFunction(() => window.player && player.volume);
            assert.equal(await page.evaluate(() => player.volume()), 1);
        }
        assert.deepEqual(errors, []);
        await context.close();
        const blocked = await pageFor(engine, {realPlayer: true, initScript: () => {
            const get = Storage.prototype.getItem, set = Storage.prototype.setItem;
            Storage.prototype.getItem = function (key) { if (key.endsWith(':invidious_player_volume')) throw new Error('Storage blocked'); return get.call(this, key); };
            Storage.prototype.setItem = function (key, value) { if (key.endsWith(':invidious_player_volume')) throw new Error('Storage blocked'); return set.call(this, key, value); };
        }});
        await blocked.page.waitForFunction(() => window.player && player.volume);
        assert.equal(await blocked.page.evaluate(() => player.volume()), 1);
        await blocked.page.evaluate(() => player.volume(.5));
        assert.deepEqual(blocked.errors, []);
        await blocked.context.close();
    });

    test(`${engine}: mobile volume stays device controlled with neutral translucent controls`, async () => {
        for (const fixture of ['watch-dark', 'watch-light', 'embed-mobile']) {
            const {page, context, errors} = await pageFor(engine, {fixture, realPlayer: true, touch: true, width: fixture==='embed-mobile'?390:1280, height: 844,
                initScript: () => localStorage.setItem('invidious_player_volume', '.25')});
            await page.waitForFunction(() => window.player && player.volume);
            assert.equal(await page.evaluate(() => player.volume()), 1);
            await page.evaluate(() => { change_volume(-.5); toggle_muted(); });
            assert.equal(await page.evaluate(() => player.volume()), 1);
            assert.equal(await page.evaluate(() => helpers.storage.get('invidious_player_volume')), .25);
            assert.equal(await page.locator('.vjs-volume-panel').isVisible(), false);
            await page.evaluate(() => { player.muted(true); return player.play(); });
            await page.waitForFunction(() => player.currentTime() > .1);
            await page.locator('.vjs-mobile-settings').click();
            assert.equal(await page.locator('.mobile-player-settings').getByRole('button', {name: /Volume/}).count(), 0);
            await page.keyboard.press('Escape');
            for (const fullscreen of [false, true]) {
                if(fullscreen){await page.locator('.vjs-fullscreen-control').click();await page.waitForFunction(()=>player.isFullscreen());}
                {
                    assert.equal(await page.locator('#player').evaluate(el=>el.classList.contains('player-style-unified')),true);
                    assert.notEqual(await page.locator('.vjs-control-bar').first().evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0.5)');
                    assert.equal(await page.locator('.vjs-touch-overlay .vjs-play-control').evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0.15)');
                }
            }
            await page.evaluate(() => { player.pause(); player.userActive(true); });
            await page.locator('.vjs-mobile-settings').click();
            const panel = page.locator('.mobile-player-settings');
            async function checkSettingsSurface() {
                assert.equal(await panel.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0.5)');
                assert.equal(await panel.evaluate(el => getComputedStyle(el, '::backdrop').backgroundColor), 'rgba(0, 0, 0, 0)');
                assert.equal(await panel.locator('header').evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
                assert.equal(await panel.evaluate(el => getComputedStyle(el).opacity), '1');
                assert.equal(await panel.locator('button').first().evaluate(el => getComputedStyle(el).opacity), '1');
            }
            await checkSettingsSurface();
            for (const background of ['#eeeeee', '#111111']) {
                await page.evaluate(color => {
                    player.poster('');
                    player.el().querySelector('video').style.opacity = '0';
                    player.el().style.backgroundColor = color;
                }, background);
                await page.waitForTimeout(100);
                await page.screenshot({path: path.join(artifacts, `${engine}-${fixture}-settings-${background.slice(1)}.png`)});
            }
            for (const name of [/^Quality/, /^Audio/, /^Captions/, /^Speed/]) {
                const option = panel.getByRole('button', {name});
                if (await option.count()) {
                    await option.click();
                    await checkSettingsSurface();
                    await panel.getByRole('button', {name: 'Back', exact: true}).click();
                }
            }
            await page.keyboard.press('Escape');
            assert.deepEqual(errors, []);
            await context.close();
        }
    });

    test(`${engine}: channel playlists and Library covers keep shared desktop aspect ratios and destinations`, async () => {
        for(const fixture of ['channel-playlists-diary','library-diary']){
            const {page,context,errors}=await pageFor(engine,{fixture,javascript:false});
            for(const width of [1280,1440,1920]){
                await page.setViewportSize({width,height:1000});
                const covers=page.locator('.playlist-result-thumbnail,.playlist-library-card .thumbnail');assert.ok(await covers.count()>0);
                for(const cover of await covers.all()){const box=await cover.boundingBox();assert.ok(box.width>=160&&box.width<420);assert.ok(Math.abs(box.width/box.height-16/9)<.02);assert.match(await cover.getAttribute('href'),/^\/(playlist|mix)\?list=/);}
                assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
            }
            assert.deepEqual(errors,[]);await context.close();
        }
    });
}

for (const engine of engines) {
    test(`${engine}: channel search preserves scope, query, and numeric pagination`, async () => {
        const query = '<cats> & "dogs" + café';
        for (const [width, javascript] of [[1280, false], [1440, false], [1920, false], [1280, true], [1440, true], [1920, true]]) {
            const {page, context} = await pageFor(engine, {fixture: 'channel-search', route: 'channel/UCfixture/search', width, javascript});
            assert.equal(await page.getByRole('searchbox', {name: 'Search this channel', exact: true}).isVisible(), true);
            assert.equal(await page.locator('#channel-search').inputValue(), query);
            assert.equal(await page.locator('.channel-tabs [aria-current="page"]').textContent(), 'Search');
            assert.equal(await page.locator('.channel-sort a').count(), 0);
            assert.equal(await page.getByRole('link', {name: 'Back to channel videos'}).getAttribute('href'), '/channel/UCfixture');
            for (const [selector, number] of [['.page-next-container a', '3'], ['.page-prev-container a', '1']]) {
                const url = new URL(await page.locator(selector).first().getAttribute('href'), page.url());
                assert.equal(url.pathname, '/channel/UCfixture/search');
                assert.equal(url.searchParams.get('q'), query);
                assert.equal(url.searchParams.get('page'), number);
            }
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
            await page.locator('#channel-search').focus();
            const requestPromise = page.waitForRequest(request => request.isNavigationRequest());
            await page.keyboard.press('Enter');
            const request = await requestPromise;
            assert.equal(request.method(), 'GET');
            assert.equal(new URL(request.url()).searchParams.get('q'), query);
            await page.waitForURL(url=>url.pathname==='/channel/UCfixture/search'&&url.searchParams.get('q')===query,{waitUntil:'domcontentloaded'});
            await page.screenshot({path: path.join(artifacts, `${engine}-channel-search-${width}.png`)});
            await context.close();
        }
    });

    test(`${engine}: channel search privacy and empty results work without JavaScript`, async () => {
        const {page, context} = await pageFor(engine, {fixture: 'channel-search-private', route: 'channel/UCfixture/search', javascript: false});
        await page.locator('#channel-search').fill('linux & audio');
        const requestPromise = page.waitForRequest(request => request.isNavigationRequest());
        await page.locator('.scoped-search button').click();
        const request = await requestPromise;
        assert.equal(request.method(), 'POST');
        assert.equal(new URL(request.url()).search, '');
        assert.equal(new URLSearchParams(request.postData()).get('q'), 'linux & audio');
        await context.close();
        const empty = await pageFor(engine, {fixture: 'channel-search-empty', route: 'channel/UCfixture/search', javascript: false});
        assert.equal(await empty.page.locator('.status-panel[role=status]').isVisible(), true);
        assert.equal(await empty.page.locator('.page-next-container a').count(), 0);
        assert.equal(await empty.page.locator('.page-prev-container a').count(), 1);
        await empty.context.close();
    });
}

for (const engine of engines) {
    test(`${engine}: channel SponsorBlock editor supports desktop ordinary no-JavaScript forms`, async () => {
        for (const width of [1280, 1440]) {
            const {page, context, errors} = await pageFor(engine, {fixture:'sponsorblock-channels', width, javascript:false});
            assert.equal(await page.locator('#mode_sponsor').inputValue(), 'auto');
            assert.equal(await page.locator('#mode_intro').inputValue(), 'inherit');
            assert.match(await page.locator('#mode_intro option:checked').textContent(), /Use global/);
            await page.locator('#mode_sponsor').selectOption('marker');
            const requestPromise = page.waitForRequest(request => request.isNavigationRequest());
            await page.locator('button[value="save"]').click();
            const request = await requestPromise;
            assert.equal(request.method(), 'POST');
            assert.equal(new URLSearchParams(request.postData()).get('mode_sponsor'), 'marker');
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            await page.screenshot({path:path.join(artifacts, `${engine}-sponsorblock-channels-${width}.png`)});
            assert.deepEqual(errors, []);
            await context.close();
        }
    });
}

for (const engine of engines) {
    test(`${engine}: browser profiles restore guest and two accounts independently on watch and embed`, async () => {
        const bob = 'b'.repeat(64);
        const profile = {scope: 'guest', fixture: 'watch-chat', speeds: {[accountProfile]: 1.25, [bob]: 1.75}};
        const {page, context, errors, preferenceWrites} = await pageFor(engine, {profile, realPlayer: true, videoData: {params: {save_player_pos: true}}});
        async function ready() { await page.waitForFunction(() => window.player && player.getChild('textTrackSettings')); }
        async function snapshot() {
            await ready();
            return page.evaluate(() => ({volume: player.volume(), speed: player.playbackRate(),
                captions: player.getChild('textTrackSettings').getValues().fontPercent || 1,
                font: document.getElementById('chat-font-value')?.value,
                position: helpers.storage.get('save_player_pos')?.abcdefghijk,
                pages: helpers.sessionStorage.get('continuation_cache_profile-test')}));
        }
        async function change(volume, captions, font, speed) {
            await ready();
            await openReplayChat(page);
            await page.locator('[data-open-dialog="chat-settings-dialog"]').click();
            await page.locator('#chat-font-value').fill(String(font));
            await page.locator('[data-chat-save]').click();
            await page.waitForFunction(font => InvidiousStorage.local.get('chat-settings-v1')?.chat_font_scale === font, font);
            await page.locator('#chat-settings-dialog').getByRole('button', {name:'Close', exact:true}).click();
            await page.evaluate(({volume, captions, font, speed}) => {
                player.volume(volume);
                const settings = player.getChild('textTrackSettings');
                settings.setValues({fontPercent: captions}); settings.saveSettings();
                helpers.storage.set('save_player_pos', {abcdefghijk: font});
                helpers.sessionStorage.set('continuation_cache_profile-test', [null, String(font)]);
                player.playbackRate(speed);
            }, {volume, captions, font, speed});
            await page.waitForFunction(volume => helpers.storage.get('invidious_player_volume') === volume, volume);
        }
        await change(.3, 1.5, 125, .75);
        await page.waitForFunction(() => document.cookie.includes('PREFS='));
        profile.scope = accountProfile; profile.fixture = 'watch-chat-account';
        await page.reload();
        assert.deepEqual(await snapshot(), {volume: 1, speed: 1.25, captions: 1, font: '100', position: undefined, pages: undefined});
        const aliceSaved = page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/auth/preferences' && response.request().method() === 'PATCH');
        await change(.7, 2, 135, 1.5);
        await (await aliceSaved).finished();
        assert.equal(preferenceWrites.length, 1);
        assert.deepEqual(preferenceWrites[0], {body: {speed: 1.5}, csrf: 'fixture-token', scope: accountProfile});
        profile.scope = 'guest'; profile.fixture = 'watch-chat';
        await page.reload();
        assert.deepEqual(await snapshot(), {volume: .3, speed: .75, captions: 1.5, font: '125', position: 125, pages: [null, '125']});
        profile.scope = bob; profile.fixture = 'watch-chat-account';
        await page.reload();
        assert.deepEqual(await snapshot(), {volume: 1, speed: 1.75, captions: 1, font: '100', position: undefined, pages: undefined});
        const bobSaved = page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/auth/preferences' && response.request().method() === 'PATCH');
        await change(.9, 3, 145, 2);
        await (await bobSaved).finished();
        profile.scope = accountProfile;
        await page.reload();
        assert.deepEqual(await snapshot(), {volume: .7, speed: 1.5, captions: 2, font: '135', position: 135, pages: [null, '135']});
        await page.goto('https://invidious.test/embed/2isYuQZMbdU');
        const embed = await snapshot();
        assert.deepEqual([embed.volume, embed.speed, embed.captions], [.7, 1.5, 2]);
        assert.equal(await page.evaluate(() => localStorage.getItem('vjs-text-track-settings')), null);
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: stale browser tabs reload and delayed authenticated saves never write another profile`, async () => {
        const profile = {scope: accountProfile, fixture: 'watch-chat-account'};
        const {page, context, errors, preferenceWrites} = await pageFor(engine, {profile, realPlayer: true});
        await page.waitForFunction(() => window.player && player.playbackRate);
        let release, requested;
        const pending = new Promise(resolve => { requested = resolve; });
        const delay = new Promise(resolve => { release = resolve; });
        await page.route('**/api/v1/auth/csrf', async route => {
            requested(); await delay;
            await route.fulfill({contentType: 'application/json', body: '{"csrfToken":"old-account-token"}'}).catch(() => {});
        });
        await page.evaluate(() => player.playbackRate(1.5));
        await pending;
        profile.scope = 'b'.repeat(64);
        const other = await context.newPage();
        await other.goto('https://invidious.test/watch?v=2isYuQZMbdU');
        await page.waitForFunction(scope => window.InvidiousStorage?.scope === scope, profile.scope);
        release();
        await page.waitForTimeout(200);
        assert.deepEqual(preferenceWrites, []);
        assert.equal(await page.evaluate(() => helpers.storage.get('invidious_player_volume')), undefined);
        assert.equal((await context.cookies()).some(cookie => cookie.name === 'PREFS'), false);
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: failed account speed saves preserve guest preferences and denied browser saves report failure`, async () => {
        const profile = {scope: accountProfile, fixture: 'watch-chat-account'};
        const first = await pageFor(engine, {profile, realPlayer: true, preferenceError: true,
            initScript: () => { document.cookie = 'PREFS=' + encodeURIComponent('{"speed":0.75}') + '; Path=/'; }});
        await first.page.waitForFunction(() => window.player && player.playbackRate);
        await first.page.evaluate(() => player.playbackRate(1.5));
        await first.page.locator('.browser-save-status').filter({hasText: 'could not be saved'}).waitFor();
        assert.equal(first.preferenceWrites.length, 1);
        assert.equal(JSON.parse(decodeURIComponent((await first.context.cookies()).find(c => c.name === 'PREFS').value)).speed, .75);
        assert.deepEqual(first.errors, []);
        await first.context.close();
        const blocked = await pageFor(engine, {realPlayer: true, initScript: () => {
            Object.defineProperty(window, 'localStorage', {get() { throw new Error('Denied'); }});
            let proto = document, descriptor;
            while (proto && !(descriptor = Object.getOwnPropertyDescriptor(proto, 'cookie'))) proto = Object.getPrototypeOf(proto);
            Object.defineProperty(document, 'cookie', {get() { return descriptor.get.call(document); }, set() {}});
        }});
        await blocked.page.waitForFunction(() => window.player && player.volume);
        await blocked.page.evaluate(() => player.volume(.4));
        await blocked.page.locator('.browser-save-status').filter({hasText: 'could not be saved'}).waitFor();
        assert.equal(await blocked.page.evaluate(() => helpers.storage.get('invidious_player_volume')), .4);
        await blocked.page.reload();
        await blocked.page.waitForFunction(() => window.player && player.volume);
        assert.equal(await blocked.page.evaluate(() => player.volume()), 1);
        assert.deepEqual(blocked.errors, []);
        await blocked.context.close();
    });

    test(`${engine}: authenticated response headers invalidate stale saves when browser storage and cookie access are denied`, async () => {
        const profile = {scope: accountProfile, fixture: 'watch-chat-account'};
        const {page, context, errors, preferenceWrites} = await pageFor(engine, {profile, realPlayer: true, initScript: () => {
            Object.defineProperty(window, 'localStorage', {get() { throw new Error('Denied'); }});
            Object.defineProperty(document, 'cookie', {get() { throw new Error('Denied'); }, set() { throw new Error('Denied'); }});
        }});
        await page.waitForFunction(() => window.player && player.playbackRate);
        const changed = 'b'.repeat(64);
        await page.route('**/api/v1/auth/csrf', async route => {
            profile.scope = changed;
            await route.fulfill({contentType: 'application/json', headers: {'X-Invidious-Browser-Profile': changed}, body: '{"csrfToken":"changed-account"}'});
        });
        await page.evaluate(() => player.playbackRate(1.5));
        await page.waitForFunction(scope => window.InvidiousStorage?.scope === scope, changed);
        assert.deepEqual(preferenceWrites, []);
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: guest channel SponsorBlock saves inherit, reload, apply to watch and embed, and reset without account requests`, async () => {
        const id = 'UC' + 'a'.repeat(22);
        const profile = {scope: 'guest', fixture: 'sponsorblock-channels-guest-editor'};
        const {page, context, errors, requests} = await pageFor(engine, {profile, realPlayer: true, width: 390,
            route: 'preferences/sponsorblock/channels?channel=' + id,
            videoData: {channel_id: id}, sponsorblockSegments: [{id: 'guest', category: 'sponsor', start: .5, end: 2}]});
        assert.equal(await page.locator('#enabled').inputValue(), 'inherit');
        await page.selectOption('#enabled', 'true');
        await page.selectOption('#mode_sponsor', 'auto');
        await page.locator('.sponsorblock-channel-form button[value="save"]').click();
        assert.deepEqual(await page.evaluate(id => helpers.storage.get('sponsorblock_channel_overrides')[id], id),
            {name: '<Channel>', enabled: true, modes: {sponsor: 'auto'}});
        await page.reload();
        assert.equal(await page.locator('#enabled').inputValue(), 'true');
        assert.equal(await page.locator('#mode_intro').inputValue(), 'inherit');
        assert.equal(await page.locator('#sponsorblock-saved-channels a').first().textContent(), '<Channel>');
        assert.equal(await page.locator('#sponsorblock-saved-channels script').count(), 0);
        profile.fixture = 'watch-dark';
        for (const url of ['watch?v=2isYuQZMbdU', 'embed/2isYuQZMbdU']) {
            await page.goto('https://invidious.test/' + url);
            await page.evaluate(() => { player.muted(true); return player.play(); });
            await page.waitForFunction(() => window.player && player.readyState() >= 1);
            await page.evaluate(() => player.pause());
            await page.locator('.sb-range').waitFor();
            await page.evaluate(() => { player.currentTime(.6); player.trigger('timeupdate'); });
            await page.waitForFunction(() => player.currentTime() >= 2);
        }
        profile.fixture = 'sponsorblock-channels-guest-editor';
        await page.goto('https://invidious.test/preferences/sponsorblock/channels?channel=' + id);
        await page.selectOption('#enabled', 'false');
        await page.selectOption('#mode_sponsor', 'marker');
        await page.locator('.sponsorblock-channel-form button[value="save"]').click();
        profile.fixture = 'watch-dark';
        await page.goto('https://invidious.test/watch?v=2isYuQZMbdU');
        assert.equal(await page.locator('.sb-ranges').count(), 0);
        profile.fixture = 'sponsorblock-channels-guest-editor';
        await page.goto('https://invidious.test/preferences/sponsorblock/channels?channel=' + id);
        await page.locator('.sponsorblock-channel-form button[value="reset"]').click();
        assert.deepEqual(await page.evaluate(() => helpers.storage.get('sponsorblock_channel_overrides')), {});
        await page.reload();
        assert.equal(await page.locator('#enabled').inputValue(), 'inherit');
        assert.equal(await page.locator('#mode_sponsor').inputValue(), 'inherit');
        assert.ok(!requests.some(url => url.startsWith('/api/v1/auth/')));
        assert.deepEqual(errors, []);
        await context.close();
        const nojs = await pageFor(engine, {fixture: 'sponsorblock-channels-guest', javascript: false});
        assert.equal(await nojs.page.locator('#sponsorblock-controls').isVisible(), false);
        assert.match(await nojs.page.locator('[data-sb-browser-required]').textContent(), /Enable JavaScript/);
        await nojs.context.close();
    });
}

for (const engine of engines) {
    for (const width of [390, 1440]) {
        test(`${engine}: account thumbnail bars ignore local progress and update dynamic queues at ${width}px`, async () => {
            const page = await browsers[engine].newPage({viewport: {width, height: 900}});
            await page.setContent(`<script id="watched-config" type="application/json">{"account":true,"sync":true}</script>
                <div class="watched-indicator" data-id="partial" data-length="1000" hidden></div>
                <div class="watched-indicator" data-id="full" data-length="1000" hidden></div>
                <div class="watched-indicator" data-id="new" data-length="1000" hidden></div>`);
            await page.evaluate(() => {
                window.calls = 0;
                window.InvidiousStorage = {isCurrent: () => true};
                window.helpers = {
                    storage: {get: () => { throw new Error('Account bars must not read local storage'); }},
                    xhr: (method, url, options, callbacks) => {
                        window.calls++;
                        callbacks.on200({positions: {partial: 492, early: 3, late: 910}, watched: ['partial', 'full', 'new'], completed: ['full']});
                    }
                };
            });
            await page.addStyleTag({path: path.join(root, 'assets/css/foundation.css')});
            await page.addScriptTag({path: path.join(root, 'assets/js/watched_indicator.js')});
            assert.equal(await page.locator('[data-id="partial"]').evaluate(el => el.style.width), '49%');
            assert.deepEqual(await page.locator('[data-id="partial"]').evaluate(el => {
                const style = getComputedStyle(el);
                return {color: style.backgroundColor, height: style.height};
            }), {color:'rgb(36, 91, 214)',height:'3px'});
            assert.equal(await page.locator('[data-id="full"]').evaluate(el => el.style.width), '100%');
            assert.equal(await page.locator('[data-id="new"]').evaluate(el => el.hidden), true);
            await page.evaluate(() => document.body.insertAdjacentHTML('beforeend',
                '<span class="watched-indicator" data-id="partial" data-length="1000" hidden></span>' +
                '<span class="watched-indicator" data-id="early" data-length="1000" hidden></span>' +
                '<span class="watched-indicator" data-id="late" data-length="1000" hidden></span>'));
            await page.waitForFunction(() => document.querySelector('[data-id="early"]').style.width === '5%');
            assert.equal(await page.locator('[data-id="late"]').evaluate(el => el.style.width), '100%');
            assert.deepEqual(await page.locator('[data-id="partial"]').evaluateAll(els => els.map(el => el.style.width)), ['49%', '49%']);
            assert.equal(await page.evaluate(() => calls), 1);
            await page.close();
        });
    }
}

for (const engine of engines) {
    test(`${engine}: current chapter beside duration follows playback and seeking`, async () => {
        const {page, context, errors} = await pageFor(engine, {realPlayer:true,
            playerData:{chapters:[{start:0.5,title:'Intro <img src=x>'},{start:2,title:'日本語 & details'}]}});
        await page.evaluate(() => { player.muted(true); return player.play(); });
        await page.waitForFunction(() => document.querySelectorAll('.chapter-marker').length === 2);
        await page.evaluate(() => { player.pause(); player.userActive(true); player.currentTime(0.1); });
        const current = page.locator('.current-chapter');
        assert.equal(await current.innerText(), 'Timestamps');
        assert.equal(await current.getAttribute('aria-expanded'), 'false');
        assert.equal(await page.locator('#timestamp-panel').isVisible(), false);
        assert.equal(await page.locator('.video-js').evaluate(el => el.classList.contains('has-chapters')), true);
        await page.evaluate(() => player.currentTime(0.7));
        await page.waitForFunction(() => document.querySelector('.current-chapter').textContent === 'Intro <img src=x>');
        assert.equal(await current.isVisible(), true);
        assert.equal(await current.getAttribute('title'), 'Intro <img src=x>');
        assert.equal(await page.locator('.current-chapter img').count(), 0);
        assert.equal(await page.locator('.vjs-duration').evaluate(el => el.nextElementSibling.classList.contains('current-chapter')), true);
        const durationBox = await page.locator('.vjs-duration').boundingBox();
        const titleBox = await current.boundingBox();
        assert.ok(durationBox.width > 0 && titleBox.x >= durationBox.x + durationBox.width);
        await page.evaluate(() => player.currentTime(2.5));
        await page.waitForFunction(() => document.querySelector('.current-chapter').textContent === '日本語 & details');
        await page.evaluate(() => player.currentTime(0.1));
        await page.waitForFunction(() => document.querySelector('.current-chapter').textContent === 'Timestamps');
        await page.evaluate(() => player.duration(1.5));
        assert.equal(await page.locator('.video-js').evaluate(el => el.classList.contains('has-chapters')), false);
        assert.equal(await current.isVisible(), false);
        assert.deepEqual(errors, []);
        await context.close();

        const empty = await pageFor(engine, {realPlayer:true, playerData:{chapters:[]}});
        assert.equal(await empty.page.locator('.current-chapter').isVisible(), false);
        assert.equal(await empty.page.locator('.video-js').evaluate(el => el.classList.contains('has-chapters')), false);
        assert.deepEqual(empty.errors, []);
        await empty.context.close();
    });

    test(`${engine}: chapter sidebar opens by keyboard, seeks without resuming and returns focus`, async () => {
        const {page, context, errors} = await pageFor(engine, {realPlayer: true, fixture: 'd5-timestamps-only-light',
            route: 'watch?v=2isYuQZMbdU', width: 390, height: 844, touch: true});
        await page.evaluate(async () => { player.muted(true); await player.play(); player.pause(); player.userActive(true); });
        const toggle = page.locator('#timestamp-toggle');
        const panel = page.locator('#timestamp-panel');
        assert.equal(await page.locator('#watch-sidebar').isVisible(), false);
        await toggle.focus();
        await page.keyboard.press('Enter');
        assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
        assert.equal(await page.locator('#timestamp-heading').evaluate(el => el === document.activeElement), true);
        const heading = await page.locator('#timestamp-heading').boundingBox();
        assert.ok(heading.y >= 0 && heading.y < 844);
        await panel.getByRole('link', {name: /Finding the light/}).click();
        await page.waitForFunction(() => player.paused() && !player.seeking() && Math.abs(player.currentTime() - 2) < .1);
        await panel.locator('[data-chapter-start="2"][aria-current=true]').waitFor();
        assert.match(await panel.locator('[aria-current=true]').innerText(), /Finding the light/);
        assert.equal(await panel.isVisible(), true);
        await panel.getByRole('button', {name: 'Close timestamps'}).click();
        assert.equal(await page.locator('#watch-sidebar').isVisible(), false);
        assert.equal(await toggle.evaluate(el => el === document.activeElement), true);
        await page.keyboard.press('Space');
        await toggle.click();
        assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
        assert.equal(await page.locator('#watch-sidebar').isVisible(), false);
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: Timestamps stays usable in fullscreen beside Chat Replay and returns below Transcript`, async () => {
        const chapters = Array.from({length: 40}, (_, start) => ({start, title: `Chapter ${start}`}));
        const {page, context, errors} = await pageFor(engine, {realPlayer: true, fixture: 'watch-chat',
            route: 'watch?v=2isYuQZMbdU', media: 'watch-media/clip.webm', playerData: {chapters}});
        await page.evaluate(async () => { player.muted(true); await player.play(); player.pause(); player.currentTime(30); player.userActive(true); });
        await page.waitForFunction(() => player.currentTime() >= 29.9);
        await page.locator('.watch-actions > .ui-menu > summary').click();
        await page.locator('#transcript-toggle').click();
        await page.getByRole('button', {name: 'Show chat', exact: true}).click();
        await page.locator('.vjs-fullscreen-control').click();
        await page.waitForFunction(() => document.fullscreenElement === player.el());
        const toggle = page.locator('#timestamp-toggle');
        const panel = page.locator('#player > #timestamp-panel');
        await toggle.click();
        await panel.waitFor();
        const list = panel.locator('#timestamp-list');
        assert.match(await list.locator('[aria-current=true]').innerText(), /Chapter 30/);
        assert.ok(await list.evaluate(el => el.scrollTop > 0));
        const [panelBox, chatBox, seekBox] = await Promise.all([panel.boundingBox(), page.locator('#tool-chat').boundingBox(), page.locator('.vjs-progress-control').boundingBox()]);
        assert.ok(panelBox.x + panelBox.width <= chatBox.x + 1);
        assert.ok(panelBox.y + panelBox.height <= seekBox.y + 1);
        await page.evaluate(() => player.userActive(false));
        assert.equal(await page.locator('.vjs-fullscreen-control').isVisible(), true);
        await panel.getByRole('button', {name: 'Close timestamps'}).click();
        assert.equal(await page.evaluate(() => player.isFullscreen()), true);
        assert.equal(await toggle.evaluate(el => el === document.activeElement), true);
        await toggle.click();
        await list.evaluate(el => { el.scrollTop = 240; });
        await page.locator('.vjs-fullscreen-control').click();
        await page.locator('#transcript-panel + #timestamp-panel').waitFor();
        assert.equal(await page.locator('#timestamp-list').evaluate(el => el.scrollTop), 240);
        assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
        assert.equal(await page.locator('#transcript-panel').isVisible(), true);
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: chapter title fits desktop, touch and mobile embed controls`, async () => {
        const longTitle = 'A long chapter title that should be truncated before it covers any playback control';
        for (const [width, fixture, touch] of [[1280, 'watch-dark', true], [320, 'embed-mobile', true],
            [1440, 'watch-light', false], [390, 'watch-rtl', true]]) {
            const embed = fixture === 'embed-mobile';
            const {page, context, errors} = await pageFor(engine, {realPlayer:true, width, touch,
                fixture, route:embed ? 'embed/2isYuQZMbdU' : undefined,
                playerData:{chapters:[{start:0,title:'Start'},{start:2,title:longTitle}]}});
            await page.evaluate(() => { player.muted(true); return player.play(); });
            await page.waitForFunction(() => document.querySelectorAll('.chapter-marker').length === 2);
            await page.evaluate(() => { player.pause(); player.currentTime(2.5); player.userActive(true); });
            await page.waitForFunction(title => document.querySelector('.current-chapter').textContent === title, longTitle);
            const layout = await page.evaluate(() => {
                const title = document.querySelector('.current-chapter');
                const duration = document.querySelector('.vjs-duration');
                const controls = ['.vjs-mobile-settings, .vjs-desktop-settings', '.vjs-fullscreen-control', '.vjs-progress-control']
                    .map(selector => document.querySelector(selector));
                const label = title.querySelector('.chapter-label') || title;
                const box = el => el.getBoundingClientRect();
                const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
                return {title:box(title), duration:box(duration), controls:controls.map(box), rtl:getComputedStyle(title.parentElement).direction==='rtl',
                    overlap:controls.some(el => overlaps(box(title), box(el))),
                    titleAttribute:title.title, titleOverflow:getComputedStyle(label).textOverflow,
                    labelWidth:label.clientWidth, labelScrollWidth:label.scrollWidth,
                    rootWidth:player.el().clientWidth, rootScrollWidth:player.el().scrollWidth};
            });
            assert.ok(layout.duration.width > 0 && layout.title.width >= 40, `${fixture}: time and title readable ${JSON.stringify(layout)}`);
            assert.ok(layout.rtl ? layout.title.right <= layout.duration.left + 1 : layout.duration.right <= layout.title.left + 1, `${fixture}: title follows duration`);
            assert.equal(layout.overlap, false, `${fixture}: playback controls remain clear`);
            assert.ok(layout.controls.every(box => box.width > 0), `${fixture}: playback controls visible`);
            assert.equal(layout.titleAttribute, longTitle);
            assert.equal(layout.titleOverflow, 'ellipsis');
            assert.ok(layout.labelScrollWidth > layout.labelWidth, `${fixture}: long title is truncated`);
            assert.ok(layout.rootScrollWidth <= layout.rootWidth + 1, `${fixture}: no horizontal overflow`);
            assert.equal(await page.locator('#timestamp-toggle').count(), embed ? 0 : 1);
            await page.locator('#player').screenshot({path:path.join(artifacts, `${engine}-chapter-controls-${fixture}.png`)});
            if (!embed && width === 1280) {
                await page.evaluate(() => player.userActive(false));
                await page.waitForFunction(() => getComputedStyle(document.querySelector('.vjs-control-bar')).visibility === 'hidden');
                assert.equal(await page.locator('.current-chapter').isVisible(), false);
                await page.evaluate(() => player.userActive(true));
                await page.locator('.current-chapter').waitFor({state:'visible'});
                assert.equal(await page.locator('.current-chapter').isVisible(), true);
            }
            if (embed && width === 320) {
                await page.evaluate(() => player.currentTime(0.5));
                const track = page.locator('.vjs-progress-holder');
                const bounds = await track.boundingBox();
                await track.tap({position:{x:bounds.width * .75, y:bounds.height / 2}});
                await page.waitForFunction(() => player.currentTime() > 2);
            }
            assert.deepEqual(errors, [], fixture);
            await context.close();
        }
    });

    test(`${engine}: manual chapter markers and SponsorBlock hover priority`, async () => {
        const {page, context, errors} = await pageFor(engine, {realPlayer:true,
            playerData:{chapters:[{start:0.5,title:'Intro <img src=x>'},{start:2,title:'日本語 & details'}]},
            sponsorblock:{enabled:true,modes:{sponsor:'marker',intro:'disabled'}},
            sponsorblockSegments:[{id:'a',category:'sponsor',start:1,end:1.8},{id:'b',category:'sponsor',start:1.1,end:1.9}]});
        await page.evaluate(() => { player.muted(true); player.play(); });
        await page.waitForFunction(() => document.querySelectorAll('.chapter-marker').length === 2 && document.querySelectorAll('.sb-range').length === 2);
        await page.evaluate(() => { player.pause(); player.userActive(true); });
        const bar = page.locator('.vjs-progress-holder');
        const bounds = await bar.boundingBox();
        const duration = await page.evaluate(() => player.duration());
        const hover = async time => page.mouse.move(bounds.x + bounds.width * time / duration, bounds.y + bounds.height / 2);
        await hover(1.3);
        assert.equal(await page.locator('.chapter-tooltip > :first-child').innerText(), 'Sponsor');
        assert.equal(await page.locator('.chapter-tooltip > div').nth(1).innerText(), 'Intro <img src=x>');
        assert.equal(await page.locator('.chapter-tooltip img').count(), 0);
        await hover(2.5);
        assert.equal(await page.locator('.chapter-tooltip > div').nth(1).innerText(), '日本語 & details');
        assert.equal(await page.locator('.chapter-tooltip > :first-child').isVisible(), false);
        const progress = await page.locator('.vjs-progress-control').boundingBox();
        const nearbyY = bounds.y - progress.y > 2
            ? (progress.y + bounds.y) / 2
            : (bounds.y + bounds.height + progress.y + progress.height) / 2;
        assert.ok(nearbyY >= progress.y && nearbyY <= progress.y + progress.height);
        assert.ok(nearbyY < bounds.y || nearbyY > bounds.y + bounds.height);
        await page.mouse.move(bounds.x + bounds.width * 2.5 / duration, nearbyY);
        await page.waitForFunction(() => !document.querySelector('.chapter-tooltip').hidden);
        assert.equal(await page.locator('.chapter-tooltip > div').nth(1).innerText(), '日本語 & details');
        await hover(0.1);
        assert.equal(await page.locator('.chapter-tooltip').isVisible(), false);
        await bar.focus();
        await page.evaluate(() => { player.currentTime(2.5); });
        await page.mouse.move(0, 0);
        await page.waitForFunction(() => !document.querySelector('.chapter-tooltip').hidden);
        assert.equal(await page.locator('.chapter-tooltip > div').nth(1).innerText(), '日本語 & details');
        await page.evaluate(() => { player.duration(1.5); });
        assert.equal(await page.locator('.chapter-marker').count(), 0);
        assert.deepEqual(errors, []);
        await context.close();
    });
    test(`${engine}: manual chapters survive disabled and failed SponsorBlock`, async () => {
        for (const enabled of [false, true]) {
            const {page, context, errors} = await pageFor(engine, {realPlayer:true, width:1280, touch:true,
                playerData:{chapters:[{start:0,title:'Start'},{start:2,title:'Finish'}]},
                sponsorblock:{enabled}, sponsorblockError:true});
            await page.evaluate(() => { player.muted(true); player.play(); });
        await page.waitForFunction(() => document.querySelectorAll('.chapter-marker').length === 2);
            await page.evaluate(() => {
                player.pause(); player.currentTime(2.5);
                var bar = document.querySelector('.vjs-progress-holder'), rect = bar.getBoundingClientRect();
                var event = new Event('touchstart');
                Object.defineProperty(event, 'touches', {value:[{clientX:rect.left + rect.width * 2.5 / player.duration()}]});
                bar.dispatchEvent(event);
            });
            assert.equal(await page.locator('.chapter-tooltip > div').nth(1).innerText(), 'Finish');
            const tip = await page.locator('.chapter-tooltip').boundingBox();
            const playerBox = await page.locator('.video-js').boundingBox();
            assert.ok(tip.x >= playerBox.x && tip.x + tip.width <= playerBox.x + playerBox.width);
            assert.deepEqual(errors, []);
            await context.close();
        }
    });
}

for (const engine of engines) {
    test(`${engine}: manual chapters in embeds, player styles and thumbnail previews`, async () => {
        for (const style of ['youtube', 'invidious']) {
            const {page, context, errors} = await pageFor(engine, {realPlayer:true, fixture:'embed-mobile', route:'embed/2isYuQZMbdU', storyboards:true,
                playerData:{chapters:[{start:0,title:'Start'},{start:2,title:'Final section'}]}});
            assert.match(await page.evaluate(() => player.poster()), /maxres\.jpg$/);
            await page.evaluate(style => { player.el().classList.remove('player-style-youtube', 'player-style-invidious'); player.el().classList.add('player-style-' + style); player.muted(true); player.play(); }, style);
            await page.waitForFunction(() => document.querySelectorAll('.chapter-marker').length === 2);
            await page.evaluate(() => { player.pause(); player.userActive(true); });
            const bar = page.locator('.vjs-progress-holder');
            const bounds = await bar.boundingBox();
            await page.mouse.move(bounds.x + bounds.width * .65, bounds.y + bounds.height / 2);
            await page.waitForFunction(() => !document.querySelector('.chapter-tooltip').hidden);
            assert.equal(await page.locator('.chapter-tooltip > div').nth(1).innerText(), 'Final section');
            const preview = page.locator('.vjs-vtt-thumbnail-display');
            await preview.waitFor({state:'visible',timeout:3000});
            // A second move also exercises the preview's normal hover update.
            await page.mouse.move(bounds.x + bounds.width * .66, bounds.y + bounds.height / 2);
            await page.waitForFunction(() => {
                const tip = document.querySelector('.chapter-tooltip').getBoundingClientRect();
                const thumb = document.querySelector('.vjs-vtt-thumbnail-display').getBoundingClientRect();
                return tip.bottom <= thumb.top;
            });
            await bar.click({position:{x:bounds.width * .65,y:bounds.height / 2}});
            assert.ok(await page.evaluate(() => player.currentTime() > 2));
            await page.locator('.vjs-fullscreen-control').click();
            await page.waitForFunction(() => player.isFullscreen());
            await bar.focus();
            await page.keyboard.press('ArrowLeft');
            assert.ok(await page.evaluate(() => player.currentTime() < 2));
            await page.screenshot({path:path.join(artifacts, `${engine}-chapters-${style}.png`)});
            assert.deepEqual(errors, []);
            await context.close();
        }
    });
}

test('manual chapter template serializes titles safely for watch and embed', () => {
    const html = fs.readFileSync(path.join(generated, 'watch-chapters.html'), 'utf8');
    const payload = html.match(/<script id="player_data"[^>]*>([\s\S]*?)<\/script>/)[1];
    assert.equal(payload.includes('</script>'), false);
    assert.deepEqual(JSON.parse(payload).chapters, [{start:0,title:'</script><script>alert(1)</script>'},{start:2,title:'日本語 & details'}]);
    const embed = fs.readFileSync(path.join(generated, 'embed-mobile.html'), 'utf8');
    assert.equal(JSON.parse(embed.match(/<script id="player_data"[^>]*>([\s\S]*?)<\/script>/)[1]).chapters.length, 3);
    const fallback = fs.readFileSync(path.join(generated, 'watch-description.html'), 'utf8');
    assert.deepEqual(JSON.parse(fallback.match(/<script id="player_data"[^>]*>([\s\S]*?)<\/script>/)[1]).chapters,
        [{start: 0, title: 'Introduction'}, {start: 64, title: 'Middle'}, {start: 6005, title: 'Ending'}]);
});

for (const engine of engines) {
    for (const width of [1280, 1440]) {
        test(`${engine}: production thumbnail progress spans history, all card types and legacy thin preferences at ${width}px`, async () => {
            for (const thin of [false, true]) {
                const suffix = 'diary-' + (thin ? 'thin' : 'normal');
                const history = await pageFor(engine, {fixture: 'history-progress-' + suffix, route: 'feed/history', width,
                    playback: {positions: {'2isYuQZMbdU': 492, nextvideo01: 100}, watched: ['2isYuQZMbdU', 'previous001', 'nextvideo01'], completed: ['previous001']}});
                const partial = history.page.locator('.watched-indicator[data-id="2isYuQZMbdU"]');
                await partial.waitFor({state: 'visible'});
                assert.equal(await partial.evaluate(el => el.style.width), '49%');
                assert.equal(await history.page.locator('.watched-indicator[data-id="previous001"]').evaluate(el => el.style.width), '100%');
                assert.equal(await history.page.locator('.watched-indicator[data-id="nextvideo01"]').isVisible(), false);
                assert.equal(history.requests.filter(url => url === '/api/v1/auth/playback').length, 1);
                assert.equal(history.requests.some(url => url.startsWith('/api/v1/videos/')), false);
                assert.equal(await history.page.locator('.media-item .thumbnail img').count(),3);
                const remove=await history.page.locator('.media-item .video-context>summary').first().boundingBox(),bar=await partial.boundingBox();
                assert.ok(remove.x>=bar.x+bar.width || remove.y+remove.height<=bar.y || remove.x+remove.width<=bar.x,'actions leave progress unobstructed');
                assert.equal(await history.page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
                await history.page.screenshot({path: path.join(artifacts, `${engine}-history-progress-${width}-${thin}.png`), fullPage: true});
                assert.deepEqual(history.errors, []);
                await history.context.close();

                const cards = await pageFor(engine, {fixture: 'cards-progress-' + suffix, route: 'playlist?list=PLfixture', width,
                    playback: {positions: {progress001: 492}, watched: ['progress001']}});
                const indicators = cards.page.locator('.watched-indicator');
                await indicators.first().waitFor({state: 'visible'});
                assert.deepEqual(await indicators.evaluateAll(els => els.map(el => el.style.width)), ['49%', '49%', '49%', '49%']);
                for (const indicator of await indicators.all()) assert.equal(await indicator.isVisible(), true);
                assert.equal(await cards.page.locator('.media-item .thumbnail img').count(),4);
                assert.deepEqual(cards.errors, []);
                await cards.context.close();
            }
        });

        test(`${engine}: production queue and recommendation progress survives legacy thin preferences and refresh at ${width}px`, async () => {
            for (const thin of [false, true]) {
                const suffix = 'diary-' + (thin ? 'thin' : 'normal');
                const response = thin ? JSON.parse(fs.readFileSync(path.join(generated, 'queue-thin.json'))) : queue;
                const session = await pageFor(engine, {fixture: 'watch-progress-' + suffix, width, queue: response,
                    playback: {positions: {'2isYuQZMbdU': 120}, watched: []}});
                const duplicates = session.page.locator('.queue-row .watched-indicator[data-id="2isYuQZMbdU"]');
                await duplicates.first().waitFor({state: 'visible'});
                assert.deepEqual(await duplicates.evaluateAll(els => els.map(el => el.style.width)), ['50%', '13%']);
                const recommendation = session.page.locator('.recommendation .watched-indicator[data-length]:not([data-length="0"])').first();
                const metadata = await recommendation.evaluate(el => ({id: el.dataset.id, length: Number(el.dataset.length)}));
                await session.page.route('**/api/v1/auth/playback', route => route.fulfill({contentType: 'application/json', body: JSON.stringify({positions: {[metadata.id]: metadata.length / 2, '2isYuQZMbdU': 60}, watched: []})}));
                await session.page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted: true})));
                await recommendation.waitFor({state:'visible'});
                assert.equal(await recommendation.evaluate(el => el.style.width), '50%');
                await session.page.waitForFunction(() => document.querySelector('.queue-row .watched-indicator[data-id="2isYuQZMbdU"]').style.width === '25%');
                assert.ok(await session.page.locator('.queue-row img, .recommendation img').count()>0);
                assert.deepEqual(session.errors, []);
                await session.context.close();
            }
        });
    }

    test(`${engine}: history search and browser-local progress use existing saved positions`, async () => {
        const search = await pageFor(engine, {fixture: 'history-progress-search', route: 'feed/history?q=STUDIO+north', playback: {positions: {'2isYuQZMbdU': 492}, watched: []}});
        const indicator = search.page.locator('.watched-indicator');
        await indicator.waitFor({state: 'visible'});
        assert.equal(await indicator.evaluate(el => el.style.width), '49%');
        await search.context.close();
        const local = await pageFor(engine, {fixture: 'history', route: 'feed/history',
            playback: {positions: {'2isYuQZMbdU': 999}, watched: ['2isYuQZMbdU', 'previous001'], completed: ['previous001']},
            initScript: `localStorage.setItem('iv:browser:v2:${accountProfile}:save_player_pos', JSON.stringify({'2isYuQZMbdU':492}));`});
        const partial = local.page.locator('.watched-indicator[data-id="2isYuQZMbdU"]');
        await partial.waitFor({state: 'visible'});
        assert.equal(await partial.evaluate(el => el.style.width), '49%');
        await local.page.locator('.watched-indicator[data-id="previous001"]').waitFor({state: 'visible'});
        assert.equal(local.requests.filter(url => url === '/api/v1/auth/playback').length, 1);
        await local.page.evaluate(() => {
            const key = helpers.storage.key('save_player_pos');
            localStorage.setItem(key, JSON.stringify({'2isYuQZMbdU':250}));
            window.dispatchEvent(new StorageEvent('storage', {key, storageArea: localStorage}));
        });
        assert.equal(await partial.evaluate(el => el.style.width), '25%');
        assert.deepEqual(local.errors, []);
        await local.context.close();
    });
}

for (const engine of engines) {
    test(`${engine}: account forms are accessible and responsive`, async () => {
        for (const width of [360, 1280]) {
            for (const fixture of ['login-diary', 'signup-account', 'account-settings']) {
                const session = await pageFor(engine, {fixture, width, javascript: false});
                const page = session.page;
                assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${fixture} overflows at ${width}`);
                for (const input of await page.locator('input:not([type=hidden])').all()) {
                    const id = await input.getAttribute('id');
                    if (await input.getAttribute('name') === 'q') continue;
                    assert.ok(id && await page.locator(`label[for="${id}"]`).count(), 'Input needs an associated label');
                }
                assert.equal(await page.locator('input[type=password][value]').count(), 0);
                if (fixture === 'signup-account') {
                    await page.locator('#username').fill('valid.name-1');
                    assert.equal(await page.locator('#username').evaluate(el => el.checkValidity()), true);
                    await page.locator('#username').fill('invalid name');
                    assert.equal(await page.locator('#username').evaluate(el => el.checkValidity()), false);
                }
                if (fixture === 'account-settings') {
                    assert.equal(await page.locator('input[autocomplete=current-password]').count(), 2);
                    assert.equal(await page.locator('input[autocomplete=new-password]').count(), 2);
                }
                await page.screenshot({path: path.join(artifacts, `${engine}-${fixture}-${width}.png`), fullPage: true});
                assert.deepEqual(session.errors, []);
                await session.context.close();
            }
        }
    });
}

async function assertAvatarCardLayout(page) {
    // Firefox does not settle fonts.ready with page JavaScript disabled.
    // Poll from the test runner so the same geometry checks cover that mode.
    for (let attempt = 0; attempt < 50 && await page.evaluate(() => document.fonts.status) !== 'loaded'; attempt++) {
        await page.waitForTimeout(100);
    }
    assert.equal(await page.evaluate(() => document.fonts.status), 'loaded');
    const cards = await page.locator('.media-item .video-card-details:has(.channel-avatar), .media-item .media-details:has(.channel-avatar)').evaluateAll(elements => elements.map(el => {
        const rect = node => {
            const {x, y, width, height, right, bottom} = node.getBoundingClientRect();
            return {x, y, width, height, right, bottom};
        };
        const avatar = el.querySelector('.channel-avatar');
        const link = avatar.closest('a');
        return {
            details: rect(el), contentWidth: el.clientWidth-parseFloat(getComputedStyle(el).paddingLeft)-parseFloat(getComputedStyle(el).paddingRight), title: rect(el.querySelector('[data-dearrow-row]')),
            avatar: rect(avatar), name: rect(link.querySelector(':scope > [dir=auto]')),
            metadata: rect(el.querySelector('.media-meta') || el.lastElementChild),
            menu: el.querySelector('.video-context summary') ? rect(el.querySelector('.video-context summary')) : null,
            rtl: getComputedStyle(link).direction === 'rtl',
            channelLinks: Array.from(el.querySelectorAll('a[href^="/channel/"]')).filter(link=>!link.closest('.video-context')).length,
            avatarInNameLink: link.matches('.channel-attribution, .channel-attribution'),
            channelFocusable: link.tabIndex === 0 && link.getAttribute('aria-hidden') !== 'true',
            decorative: avatar.getAttribute('aria-hidden') === 'true'
        };
    }));
    assert.ok(cards.length > 0);
    for (const card of cards) {
        assert.ok(card.avatarInNameLink && card.channelFocusable && card.decorative);
        assert.equal(card.channelLinks, 1, 'one channel link per card');
        assert.ok(card.title.bottom <= card.avatar.y + 1, 'title above avatar and creator');
        assert.ok(Math.abs(card.title.width - card.contentWidth) <= 4, 'title uses full details width');
        assert.ok(Math.abs(card.metadata.width - card.contentWidth) <= 4, 'metadata has no avatar indentation');
        assert.ok(Math.abs(card.avatar.y + card.avatar.height / 2 - card.name.y - card.name.height / 2) <= 1, 'avatar centered beside creator');
        if (card.rtl) {
            assert.ok(card.name.right <= card.avatar.x, 'avatar precedes creator in RTL');
            if (card.menu) assert.ok(card.menu.right <= card.name.x, 'creator does not overlap menu in RTL');
        } else {
            assert.ok(card.avatar.right <= card.name.x, 'avatar precedes creator');
            if (card.menu) assert.ok(card.name.right <= card.menu.x, 'creator does not overlap menu');
        }
    }
}

for (const engine of engines) {
    test(`${engine}: Popular avatars learned during channel refreshes render without metadata lookups`, async () => {
        const expected = JSON.parse(fs.readFileSync(path.join(root, 'spec/invidious/channels/fixtures/popular_avatars/expected_avatars.json')));
        const entries = Object.entries(expected);
        for (const width of [1280, 1440]) {
            const {page, context, requests, errors} = await pageFor(engine, {fixture: `popular-avatars-diary`, route: 'feed/popular', width});
            const links = page.locator('.channel-attribution');
            assert.equal(await links.count(), 2);
            assert.deepEqual((await links.locator(':scope > span[dir=auto]').allTextContents()).map(text => text.trim()), ['Linus Tech Tips', 'MrBeast']);
            for (const [index, [id, avatar]] of entries.entries()) {
                assert.equal(await links.nth(index).getAttribute('href'), `/channel/${id}`);
                assert.equal(await links.nth(index).locator('img').getAttribute('src'), avatar);
            }
            await assertAvatarCardLayout(page);
            assert.ok(!requests.some(url => /\/api\/v1\/(channels|videos|comments)|avatar.*lookup/.test(url)));
            assert.deepEqual(errors, []);
            await context.close();
        }
        const {page, context, requests, errors} = await pageFor(engine, {fixture: 'popular-avatars-thin', route: 'feed/popular', width: 1280});
        assert.equal(await page.locator('.channel-avatar').count(),2);
        assert.ok(!requests.some(url=>/\/api\/v1\/(channels|videos|comments)/.test(url)));
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: channel avatars learned from comments and community posts render on another page without metadata lookups`, async () => {
        const expected = JSON.parse(fs.readFileSync(path.join(root, 'spec/invidious/comments/fixtures/expected_avatars.json')));
        const entries = Object.entries({...expected.modern, ...expected.community});
        {
            const {page, context, requests, errors} = await pageFor(engine, {fixture: `avatars-comments-diary`, route: 'feed/subscriptions', width: 1280});
            const links = page.locator('.channel-attribution');
            assert.equal(await links.count(), entries.length);
            for (const [index, [id, avatar]] of entries.entries()) {
                assert.equal(await links.nth(index).getAttribute('href'), `/channel/${id}`);
                assert.equal(await links.nth(index).locator('img').getAttribute('src'), avatar);
            }
            await assertAvatarCardLayout(page);
            assert.ok(!requests.some(url => /\/api\/v1\/(channels|videos|comments)|avatar.*lookup/.test(url)));
            assert.deepEqual(errors, []);
            await context.close();
        }
        const {page, context, requests, errors} = await pageFor(engine, {fixture: 'avatars-comments-thin', width: 1280});
        assert.equal(await page.locator('.channel-avatar').count(),entries.length);
        assert.ok(!requests.some(url=>/\/api\/v1\/(channels|videos|comments)/.test(url)));
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: comment avatar cache learning preserves modern and legacy comment rendering and thin mode`, async () => {
        for (const kind of ['modern', 'legacy']) {
            for (const thin of [false, true]) {
                const comments = JSON.parse(fs.readFileSync(path.join(generated, `comment-avatar-${kind}-${thin}.json`)));
                const {page, context, requests, errors} = await pageFor(engine, {
                    fixture: thin?'d6-comments-thin-light':'d6-comments-light', route: 'watch?v=2isYuQZMbdU', width: 1440, comments,
                    videoData: {comments_enabled: true, params: {comments: ['youtube', ''], thin_mode: thin}, preferences: {locale: 'en-US', thin_mode: thin}}
                });
                await page.waitForSelector('#comments .comment');
                const avatars = page.locator('#comments .comment-avatar img');
                assert.equal(await avatars.count(), thin ? 0 : kind === 'modern' ? 3 : 1);
                const urls = await avatars.evaluateAll(images => images.map(image => image.getAttribute('src')));
                assert.ok(urls.every(url => url.startsWith('/ggpht/')));
                assert.equal(await page.locator('#comments a[href^="/channel/"]').count(), kind === 'modern' ? 3 : 1);
                assert.equal(requests.filter(url => url.startsWith('/api/v1/comments/')).length, 1);
                assert.ok(!requests.some(url => /\/api\/v1\/(channels|videos)|avatar.*lookup/.test(url)));
                assert.deepEqual(errors, []);
                await context.close();
            }
        }
    });

    test(`${engine}: channel avatars learned from recommendations render on another page without metadata lookups`, async () => {
        const ids = ['UCX6OQ3DkcsbYNE6H8uQQuVA', 'UCIPPMRA040LQr5QPyJEbmXA'];
        const {page, context, requests, errors} = await pageFor(engine, {fixture: `avatars-recommendations-diary`, route: 'feed/subscriptions', width: 1280});
        const links = page.locator('.channel-attribution');
        assert.equal(await links.count(), 2);
        assert.deepEqual((await links.locator(':scope > span[dir=auto]').allTextContents()).map(text => text.trim()), ['MrBeast', 'MrBeast Gaming']);
        for (const [index, id] of ids.entries()) {
            assert.equal(await links.nth(index).getAttribute('href'), `/channel/${id}`);
            assert.match(await links.nth(index).locator('img').getAttribute('src'), /^\/ggpht\/.+=s88/);
        }
        await assertAvatarCardLayout(page);
        assert.ok(!requests.some(url => /\/api\/v1\/(channels|videos)|avatar.*lookup/.test(url)));
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: real modern recommendations preserve creator links, duration and collaboration labels`, async () => {
        const fixture = JSON.parse(fs.readFileSync(path.join(root, 'spec/invidious/frontend/fixtures/recommendation_avatar_lockups.json')));
        const {page, context, requests, errors} = await pageFor(engine, {fixture: `watch-recommendations-diary`, route: 'watch?v=2isYuQZMbdU', width: 1280});
        const cards = page.locator('.recommendation');
        assert.deepEqual(await cards.evaluateAll(nodes => nodes.map(node => node.dataset.videoId)), fixture.map(item => item.lockupViewModel.contentId));
        assert.deepEqual((await cards.locator('h3').allTextContents()).map(text => text.trim()), fixture.map(item => item.lockupViewModel.metadata.lockupMetadataViewModel.title.content));
        assert.deepEqual(await cards.locator('.duration').allTextContents(), ['15:41', '16:19', '20:14']);
        assert.equal(await cards.nth(0).getAttribute('data-channel-id'), 'UCX6OQ3DkcsbYNE6H8uQQuVA');
        assert.equal(await cards.nth(1).locator('.watch-video-channel a[href="/channel/UCIPPMRA040LQr5QPyJEbmXA"]').count(), 1);
        assert.equal(await cards.nth(2).getAttribute('data-channel-id'), '');
        assert.ok((await cards.nth(2).innerText()).includes('MrBeast 2 and MrBeast'));
        assert.equal(await cards.nth(2).locator('a[href^="/channel/"]').count(), 0);
        assert.ok(!requests.some(url => /\/api\/v1\/(channels|videos)|avatar.*lookup/.test(url)));
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: channel avatars recovered from a real playlist response render without metadata lookups`, async () => {
        const ids = ['UCfLdIEPs1tYj4ieEdJnyNyw', 'UCwppdrjsBPAZg5_cUwQjfMQ'];
        const {page, context, requests, errors} = await pageFor(engine, {fixture: `avatars-real-diary`, width: 1280});
        const links = page.locator('.channel-attribution');
        assert.equal(await links.count(), 2);
        assert.deepEqual((await links.locator(':scope > span[dir=auto]').allTextContents()).map(text => text.trim()), ['Lauv', 'Charlie Puth']);
        for (const [index, id] of ids.entries()) {
            assert.equal(await links.nth(index).getAttribute('href'), `/channel/${id}`);
            assert.match(await links.nth(index).locator('img').getAttribute('src'), /^\/ggpht\/.+=s88/);
        }
        await assertAvatarCardLayout(page);
        assert.ok(!requests.some(url => /\/api\/v1\/(channels|videos)|avatar.*lookup/.test(url)));
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: channel avatars use response URLs, cache URLs and local placeholders beside creator names below full-width titles`, async () => {
        for (const width of [1280, 1440, 1920]) {
            const { page, context, requests, errors } = await pageFor(engine, { fixture: `avatars-diary`, width });
            assert.equal(await page.locator('.channel-avatar').count(), 4);
            assert.equal(await page.locator('.channel-avatar img').count(), 3);
            assert.equal(await page.locator('.channel-avatar-36').count(),3);assert.equal(await page.locator('.channel-avatar-24').count(),1);
            const images = page.locator('.channel-avatar img');
            assert.match(await images.nth(0).getAttribute('src'), /\/ggpht\/direct=s88/);
            assert.match(await images.nth(1).getAttribute('src'), /\/ggpht\/cached=s88/);
            assert.equal(await images.nth(0).getAttribute('alt'), '');
            assert.equal(await images.nth(0).getAttribute('loading'), 'lazy');
            assert.deepEqual(await page.locator('.channel-avatar-initial').allTextContents(), ['A', 'C', 'U', 'C']);
            assert.equal(await images.nth(0).evaluate(img => {
                const rect = img.getBoundingClientRect();
                return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === img;
            }), true, 'real avatar covers the initial');
            const geometry = await page.locator('.channel-avatar').first().evaluate(el => ({ width: el.getBoundingClientRect().width, height: el.getBoundingClientRect().height, radius: getComputedStyle(el).borderRadius }));
            assert.deepEqual(geometry, { width: 36, height: 36, radius: '50%' });
            await assertAvatarCardLayout(page);
            const firstCard = page.locator('.media-item').first();
            assert.ok(await firstCard.locator('[data-dearrow-id]').evaluate(el => el.getBoundingClientRect().height > parseFloat(getComputedStyle(el).lineHeight)), 'long title wraps');
            assert.ok(await firstCard.locator('.channel-attribution>span[dir=auto]').evaluate(el=>getComputedStyle(el).textOverflow==='ellipsis'&&el.clientWidth<=el.parentElement.clientWidth),'long creator remains bounded with an ellipsis');
            assert.match(await page.locator('.channel-attribution>span[dir=auto]').first().textContent(), /<script> & details/);
            assert.equal(await page.locator('.media-item script').count(), 0);
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
            assert.ok(!requests.some(url => /\/api\/v1\/(channels|videos)|avatar.*lookup/.test(url)));
            if (width === 390) await page.screenshot({path: path.join(artifacts, `${engine}-avatars-diary-mobile.png`), fullPage: true});
            if (width === 1440) await page.screenshot({path: path.join(artifacts, `${engine}-avatars-diary-desktop.png`), fullPage: true});
            await firstCard.locator('[data-dearrow-row] > a').focus();
            await page.keyboard.press('Tab');
            assert.equal(await firstCard.locator('.channel-attribution').evaluate(el => el === document.activeElement), true);
            await page.keyboard.press('Tab');
            const summary = firstCard.locator('.video-context summary');
            assert.equal(await summary.evaluate(el => el === document.activeElement), true);
            await page.keyboard.press('Enter');
            await firstCard.locator('.video-context-actions').waitFor({state: 'visible'});
            await page.keyboard.press('Enter');
            assert.deepEqual(errors, []);
            await context.close();
        }
    });

    test(`${engine}: channel avatars fit compact rows, history and subscription manager without JavaScript`, async () => {
        for (const kind of ['search', 'playlist', 'history', 'manager']) {
            const {page, context, requests, errors} = await pageFor(engine, {fixture: `avatars-${kind}-diary`, width: 1280, javascript: false});
            const size=kind==='manager'?40:24;
            assert.ok(await page.locator(`.channel-avatar-${size}`).count() > 0);
            assert.equal(await page.locator('.channel-avatar').first().evaluate(el => el.getBoundingClientRect().width), size);
            assert.equal(await page.locator('.channel-avatar-initial').first().evaluate(el => parseFloat(getComputedStyle(el).fontSize)), size / 2);
            assert.equal(await page.locator('.channel-avatar-initial').first().textContent(), kind === 'manager' ? 'A' : kind === 'history' ? 'S' : 'A');
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
            if (kind === 'manager') {
                assert.equal(await page.locator('form[action^="/subscription_ajax"]').count(), 3);
                assert.equal(await page.locator('.deleted .channel-avatar img').count(), 0);
                assert.match(await page.locator('.channel-attribution').first().textContent(), /<script> & details/);
            } else {
                await assertAvatarCardLayout(page);
                const summary = page.locator('.media-item .video-context summary').first();
                if (await summary.count()) {
                    await summary.focus();
                    await page.keyboard.press('Enter');
                    assert.equal(await summary.evaluate(el => el.parentElement.open), true);
                }
            }
            assert.ok(!requests.some(url => /\/api\/v1\/(channels|videos)/.test(url)));
            assert.deepEqual(errors, []);
            await context.close();
        }
    });

    test(`${engine}: channel avatars preserve browser imagery with legacy thin preferences, channel ownership and RTL layout`, async () => {
        for (const fixture of ['avatars-thin', 'avatars-manager-thin', 'avatars-channel', 'avatars-rtl']) {
            const {page, context, requests, errors} = await pageFor(engine, {fixture, width: 1280});
            if (fixture.includes('thin')) {
                assert.equal(await page.locator('.channel-avatar').count(),fixture==='avatars-manager-thin'?3:4);
                assert.ok(!requests.some(url=>/\/api\/v1\/(channels|videos)/.test(url)));
            } else if (fixture === 'avatars-channel') {
                assert.equal(await page.locator('[data-channel-id=UCdirect] .channel-avatar').count(), 0);
                assert.equal(await page.locator('.channel-avatar').count(), 3);
            } else {
                assert.equal(await page.locator('html').getAttribute('dir'), 'rtl');
                await assertAvatarCardLayout(page);
            }
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
            assert.deepEqual(errors, []);
            await context.close();
        }
    });

    test(`${engine}: channel avatar initials preserve Unicode, stable colors and readable contrast`, async () => {
        const expected = ['Z', 'Z', 'É', 'É', 'Ж', 'ع', '山', 'कि', 'ß', '#', '#', '#', '#', 'B', 'C', 'D', 'E', 'F', 'A'];
        const luminance = color => {
            const channels = color.match(/[\d.]+/g).slice(0, 3).map(value => {
                const channel = Number(value) / 255;
                return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
            });
            return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
        };
        const colors = [];
        for (const mode of ['dark', 'light']) {
            const {page, context, requests, errors} = await pageFor(engine, {fixture: `avatar-initials-diary-${mode}`, width: 1280, javascript: false});
            assert.deepEqual(await page.locator('.channel-avatar-initial').allTextContents(), expected);
            assert.equal(await page.locator('.channel-avatar img').count(), 0);
            await assertAvatarCardLayout(page);
            const styles = await page.locator('.channel-avatar-initial').evaluateAll(elements => elements.map(el => {
                const initial = getComputedStyle(el), avatar = getComputedStyle(el.parentElement);
                return {text: initial.color, background: avatar.backgroundColor, font: initial.fontFamily, centered: initial.placeItems, direction: el.dir};
            }));
            assert.equal(styles[0].background, styles[1].background, 'uppercase and lowercase share a color');
            assert.equal(styles[2].background, styles[3].background, 'equivalent accents share a color');
            assert.equal(new Set(styles.map(style => style.background)).size, 6);
            for (const style of styles) {
                const foreground = luminance(style.text), background = luminance(style.background);
                assert.ok((Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05) >= 4.5, 'readable initial contrast');
                assert.match(style.font, /system-ui/);
                assert.equal(style.centered, 'center');
                assert.equal(style.direction, 'auto');
            }
            const backgrounds = styles.map(style => style.background);
            if (colors.length) assert.deepEqual(backgrounds, colors, 'colors stable across color modes');
            else colors.push(...backgrounds);
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
            assert.ok(!requests.some(url => url.startsWith('/ggpht') || /\/api\/v1\/(channels|videos)/.test(url)));
            if (mode === 'light') {
                await page.setViewportSize({width: 1440, height: 1000});
                await assertAvatarCardLayout(page);
                await page.screenshot({path: path.join(artifacts, `${engine}-avatar-initials-diary.png`), fullPage: true});
            }
            assert.deepEqual(errors, []);
            await context.close();
        }
    });

    test(`${engine}: failed avatar images keep placeholders and never retry metadata`, async () => {
        const {page, context, requests, errors} = await pageFor(engine, {fixture: `avatars-diary`, width: 1440, brokenAvatars: true});
        await page.waitForFunction(() => Array.from(document.querySelectorAll('.channel-avatar img')).every(img => img.hidden));
        assert.equal(await page.locator('.channel-avatar-initial:visible').count(), 4);
        assert.deepEqual(await page.locator('.channel-avatar-initial').allTextContents(), ['A', 'C', 'U', 'C']);
        await assertAvatarCardLayout(page);
        const before = requests.length;
        await page.waitForTimeout(100);
        assert.equal(requests.length, before);
        assert.ok(!requests.some(url => /\/api\/v1\/(channels|videos)/.test(url)));
        assert.deepEqual(errors, []);
        await context.close();
    });
}

async function assertMaskedPlayerThumbnails(page, requests) {
    assert.equal(await page.locator('.video-js .spoiler-poster-reveal').count(), 0);
    assert.equal(await page.evaluate(() => player.poster()), '');
    assert.equal(await page.evaluate(() => shareOptions.image), '');
    assert.equal(await page.locator('.video-js .vjs-vtt-thumbnail-display').count(), 0);
    assert.ok(!requests.some(url => url.startsWith('/api/v1/storyboards/')));
}

async function assertPlayerThumbnailsStayMaskedThroughPause(page, requests) {
    await page.evaluate(async () => { player.muted(true); await player.play(); });
    await page.waitForFunction(() => !player.paused() && player.currentTime() > 0);
    await assertMaskedPlayerThumbnails(page, requests);
    await page.evaluate(() => { player.pause(); });
    await page.waitForFunction(() => player.paused());
    await assertMaskedPlayerThumbnails(page, requests);
}

for (const engine of engines) {
    test(`${engine}: channel spoilers hide recent and unknown uploads and reveal thumbnails without navigation`, async () => {
        const {page, context, errors} = await pageFor(engine, {fixture: 'spoiler-cards-original', width: 1440});
        const cards = page.locator('.media-item');
        assert.match(await cards.nth(0).locator('[data-spoiler-title]').textContent(), /^Title hidden$/);
        assert.match(await cards.nth(1).locator('[data-spoiler-title]').textContent(), /^Original <title> 1$/);
        assert.match(await cards.nth(2).locator('[data-spoiler-title]').textContent(), /upload date unknown/);
        assert.match(await cards.nth(2).locator('.spoiler-placeholder').textContent(), /upload date unknown/);
        assert.equal(await cards.nth(0).locator('.thumbnail img').count(), 0);
        const before = page.url();
        await cards.nth(0).locator('[data-spoiler-thumbnail]').click();
        assert.equal(page.url(), before);
        assert.equal(await cards.nth(0).locator('.thumbnail img').count(), 1);
        const icon = cards.nth(0).locator('.spoiler-title-reveal');
        await icon.hover();
        assert.equal(await cards.nth(0).locator('[data-spoiler-title]').textContent(), 'Title hidden');
        assert.equal(await cards.nth(0).locator('[data-spoiler-title]').getAttribute('title'), 'Title hidden');
        await icon.focus();
        await page.keyboard.press('Enter');
        assert.equal(await cards.nth(0).locator('[data-spoiler-title]').textContent(), 'Original <title> 0');
        assert.equal(await cards.nth(0).locator('[data-spoiler-title]').getAttribute('title'), 'Original <title> 0');
        await icon.click();
        assert.equal(await cards.nth(0).locator('[data-spoiler-title]').textContent(), 'Title hidden');
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
        await page.screenshot({path: path.join(artifacts, `${engine}-channel-spoilers-desktop.png`)});
        await page.reload();
        assert.equal(await cards.nth(0).locator('.thumbnail img').count(), 0);
        await cards.nth(0).locator('.thumbnail > a').focus();
        await page.keyboard.press('Enter');
        await cards.nth(0).locator('.thumbnail img').waitFor();
        assert.equal(page.url(), before);
        assert.equal(await cards.nth(0).locator('.thumbnail img').count(), 1);
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: channel spoilers prefetch without revealing and cycle through cached or unavailable titles`, async () => {
        for (const lookup of [{}, {dearrowMissing: true}, {dearrowError: true}]) {
            let release;
            const dearrowGate = new Promise(resolve => { release = resolve; });
            const unavailable = lookup.dearrowMissing || lookup.dearrowError;
            const {page, context, errors, requests} = await pageFor(engine, {fixture: 'spoiler-cards-dearrow', dearrowTitle: 'Clear <title>', dearrowGate, ...lookup});
            const title = page.locator('[data-spoiler-title]').first();
            const button = page.locator('.spoiler-title-reveal').first();
            await title.scrollIntoViewIfNeeded();
            await finishDeArrowPrefetch(page,requests,'00000000000',release).catch(async error=>{throw new Error(JSON.stringify({message:error.message,lookup,requests,geometry:await title.boundingBox(),state:await page.evaluate(()=>({viewport:[innerWidth,innerHeight],scroll:[scrollX,scrollY],dearrow:window.InvidiousDeArrow?.readState(),profile:window.InvidiousStorage?.scope}))}));});
            assert.equal(await title.textContent(), 'Title hidden');
            assert.equal(await title.getAttribute('data-dearrow-original'), null);
            assert.equal(await button.isEnabled(), true);
            await button.hover();
            await button.focus();
            assert.equal(await title.textContent(), 'Title hidden');
            await button.click();
            await page.waitForFunction(() => document.querySelector('[data-spoiler-title]').textContent !== 'Title hidden');
            assert.equal(await title.textContent(), unavailable ? 'Original <title> 0' : 'Clear <title>');
            if (!unavailable) {
                await button.click();
                assert.equal(await title.textContent(), 'Original <title> 0');
            }
            await button.click();
            assert.equal(await title.textContent(), 'Title hidden');
            assert.equal(requests.filter(url => url === '/api/v1/dearrow/00000000000').length, 1);
            assert.equal(await title.locator('img, script').count(), 0);
            assert.deepEqual(errors, []);
            await context.close();
        }
    });

    test(`${engine}: channel spoilers share a pending prefetch with clicks and dynamic duplicate titles`, async () => {
        let release;
        const dearrowGate = new Promise(resolve => { release = resolve; });
        const {page, context, errors, requests} = await pageFor(engine, {fixture: 'spoiler-cards-indefinite-dearrow', dearrowTitle: 'Prefetched title', dearrowGate});
        const title = page.locator('[data-spoiler-title]').first();
        const button = page.locator('.spoiler-title-reveal').first();
        await waitForDeArrowRequest(requests, '00000000000');
        await button.click();
        assert.equal(await button.isDisabled(), true);
        assert.equal(await title.textContent(), 'Title hidden');
        await title.evaluate(element => {
            const row = element.closest('[data-dearrow-row]');
            const duplicate = row.cloneNode(true);
            duplicate.id = 'prefetch-duplicate';
            duplicate.querySelectorAll('button').forEach(button => button.remove());
            row.after(duplicate);
        });
        const duplicate = page.locator('#prefetch-duplicate [data-spoiler-title]');
        const duplicateButton = page.locator('#prefetch-duplicate .spoiler-title-reveal');
        await duplicateButton.waitFor();
        await finishDeArrowPrefetch(page, requests, '00000000000', release);
        await page.waitForFunction(() => document.querySelector('[data-spoiler-title]').textContent === 'Prefetched title');
        assert.equal(await button.isEnabled(), true);
        assert.equal(await duplicate.textContent(), 'Title hidden');
        await duplicateButton.click();
        await page.waitForFunction(() => document.querySelector('#prefetch-duplicate [data-spoiler-title]').textContent === 'Prefetched title');
        assert.equal(requests.filter(url => url === '/api/v1/dearrow/00000000000').length, 1);
        await duplicateButton.click();
        assert.equal(await duplicate.textContent(), 'Original <title> 0');
        assert.equal(await title.textContent(), 'Prefetched title');
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: channel spoilers prefetch hidden cards only within the viewport margin`, async () => {
        const {page, context, errors, requests} = await pageFor(engine, {fixture: 'spoiler-cards-indefinite-dearrow', dearrowTitle: 'Near viewport title'});
        const id = 'p'.repeat(11);
        await page.locator('[data-spoiler-title]').first().evaluate((element, id) => {
            const row = element.closest('[data-dearrow-row]').cloneNode(true);
            row.id = 'prefetch-offscreen';
            row.querySelectorAll('button').forEach(button => button.remove());
            row.querySelector('[data-spoiler-title]').dataset.dearrowId = id;
            row.style.cssText = 'position:absolute;left:20px;width:300px;top:' + (innerHeight + 400) + 'px';
            document.body.appendChild(row);
        }, id);
        const title = page.locator('#prefetch-offscreen [data-spoiler-title]');
        await page.locator('#prefetch-offscreen .spoiler-title-reveal').waitFor({state: 'attached'});
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.ok(!requests.includes('/api/v1/dearrow/' + id));
        await page.locator('#prefetch-offscreen').evaluate(row => { row.style.top = (innerHeight + 100) + 'px'; });
        await waitForDeArrowRequest(requests, id);
        assert.equal(await title.textContent(), 'Title hidden');
        assert.equal(requests.filter(url => url === '/api/v1/dearrow/' + id).length, 1);
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: channel spoilers preserve no-JavaScript masking and account settings`, async () => {
        const {page, context, errors} = await pageFor(engine, {fixture: 'spoiler-cards-original', javascript: false});
        assert.equal(await page.locator('[data-spoiler-title]').first().textContent(), 'Title hidden');
        assert.equal(await page.locator('[data-spoiler-title]').first().getAttribute('title'), 'Title hidden');
        assert.equal(await page.locator('.spoiler-title-reveal').count(), 0);
        assert.match(await page.locator('.spoiler-placeholder').nth(1).textContent(), /upload date unknown/);
        assert.deepEqual(errors, []);
        await context.close();
        const editor = await pageFor(engine, {fixture: 'spoiler-editor-account', javascript: false, width: 1280});
        assert.equal(await editor.page.locator('[name="hide_title"]').isChecked(), true);
        assert.equal(await editor.page.locator('[name="hide_thumbnail"]').isChecked(), true);
        assert.equal(await editor.page.locator('[name="reveal_after_days"]').inputValue(), '7');
        assert.equal(await editor.page.locator('.spoiler-channel-form').getAttribute('method'), 'post');
        assert.equal(await editor.page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
        assert.deepEqual(editor.errors, []);
        await editor.context.close();
    });

    test(`${engine}: channel spoilers save guest rules and apply before initial rendering`, async () => {
        const {page, context, errors} = await pageFor(engine, {fixture: 'spoiler-editor-guest', width: 390});
        await page.locator('[name="hide_title"]').check();
        await page.locator('[name="hide_thumbnail"]').check();
        await page.locator('[name="reveal_after_days"]').fill('7');
        await page.locator('.spoiler-channel-form [value="save"]').click();
        const saved = await page.evaluate(() => window.InvidiousStorage.local.get('channel_spoiler_settings'));
        const id = Object.keys(saved)[0];
        assert.equal(saved[id].reveal_after_days, 7);
        assert.equal(saved[id].name, 'Studio <North>');
        await page.reload();
        assert.equal(await page.locator('[name="hide_title"]').isChecked(), true);
        await context.route('**/feed/popular', route => route.fulfill({contentType: 'text/html', body: fs.readFileSync(path.join(generated, 'spoiler-cards-guest.html'))}));
        await page.goto('https://invidious.test/feed/popular');
        assert.equal(await page.locator('[data-spoiler-title]').first().textContent(), 'Title hidden');
        assert.equal(await page.locator('[data-spoiler-thumbnail]').first().locator('img').count(), 0);
        assert.match(await page.locator('[data-spoiler-title]').nth(2).textContent(), /upload date unknown/);
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: channel spoilers mask watch posters, browser titles and dynamic queue occurrences`, async () => {
        const queue = JSON.parse(fs.readFileSync(path.join(generated, 'queue-spoiler.json')));
        let release;
        const dearrowGate = new Promise(resolve => { release = resolve; });
        const {page, context, errors, requests} = await pageFor(engine, {fixture: 'watch-spoiler-dearrow', realPlayer: true,
            route: 'watch?v=2isYuQZMbdU&list=PLfixture', queue, dearrowGate, dearrowTitle: 'Clear watch title', videoData: {params: {continue: false}}});
        await finishDeArrowPrefetch(page, requests, '2isYuQZMbdU', release);
        assert.equal(await page.title(), 'Title hidden - Invidious');
        assert.equal(await page.locator('meta[property="og:title"]').getAttribute('content'), 'Title hidden');
        assert.equal(await page.locator('meta[property="og:image"]').getAttribute('content'), '');
        assert.equal(await page.evaluate(() => player_data.title), 'Title hidden');
        assert.equal(await page.evaluate(() => player.paused()), true);
        await assertMaskedPlayerThumbnails(page, requests);
        const heading = page.locator('.watch-heading > [data-dearrow-row] > .spoiler-title-reveal');
        await heading.click();
        await page.waitForFunction(() => document.title === 'Clear watch title - Invidious');
        assert.equal(await page.evaluate(() => player_data.title), 'Clear watch title');
        await heading.click();
        assert.equal(await page.title(), 'A journey through light, color, and motion - Invidious');
        await heading.click();
        assert.equal(await page.title(), 'Title hidden - Invidious');
        const rows = page.locator('#playlist .queue-row');
        await rows.first().waitFor();
        assert.equal(await rows.count(), 2);
        assert.match(await rows.first().locator('[data-spoiler-title]').textContent(), /upload date unknown/);
        await waitForDeArrowRequest(requests, '00000000000');
        await rows.first().locator('.spoiler-title-reveal').click();
        await page.waitForFunction(() => document.querySelector('#playlist [data-spoiler-title]').textContent === 'Clear watch title');
        assert.equal(await rows.first().locator('[data-spoiler-title]').textContent(), 'Clear watch title');
        assert.match(await rows.last().locator('[data-spoiler-title]').textContent(), /upload date unknown/);
        assert.equal(requests.filter(url => url === '/api/v1/dearrow/00000000000').length, 1);
        const thumbnail = rows.first().locator('[data-spoiler-thumbnail]');
        const watchURL = page.url();
        assert.equal(await thumbnail.locator('img').count(), 0);
        await thumbnail.click();
        assert.equal(await thumbnail.locator('img').count(), 1);
        assert.equal(await rows.last().locator('[data-spoiler-thumbnail] img').count(), 0);
        assert.equal(page.url(), watchURL);
        await page.screenshot({path: path.join(artifacts, `${engine}-channel-spoilers-watch.png`)});
        await assertPlayerThumbnailsStayMaskedThroughPause(page, requests);
        assert.deepEqual(errors, []);
        await context.close();
    });
}

for (const engine of engines) {
    test(`${engine}: DeArrow cycles embed titles without affecting playback`, async () => {
        const {page, context, errors} = await pageFor(engine, {fixture: 'embed-dearrow', embedFixture: 'embed-dearrow',
            route: 'embed/2isYuQZMbdU', realPlayer: true, width: 390, dearrowTitle: 'Clear embed title'});
        await page.evaluate(() => player.load());
        await page.waitForFunction(() => player.readyState() >= 1);
        const overlay = page.locator('.vjs-overlay:visible').first();
        const button = overlay.locator('.dearrow-reveal');
        const title = overlay.locator('[data-dearrow-watch]');
        await button.waitFor();
        const original = await title.getAttribute('data-dearrow-original');
        const url = page.url();
        assert.equal(await button.evaluate(el => getComputedStyle(el, '::before').borderTopColor), 'rgb(64, 60, 255)');
        await button.hover();
        await button.focus();
        assert.equal(await title.textContent(), 'Clear embed title');
        await button.click();
        await page.mouse.move(0, 0);
        await button.blur();
        assert.equal(await title.textContent(), original);
        assert.equal(await page.title(), original + ' - Invidious');
        await button.press('Space');
        assert.equal(await title.textContent(), 'Clear embed title');
        assert.equal(await page.title(), 'Clear embed title - Invidious');
        assert.equal(await page.evaluate(() => player.paused()), true);
        assert.equal(page.url(), url);
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: channel spoilers keep embed overlays hidden until the DeArrow button is activated`, async () => {
        let release;
        const dearrowGate = new Promise(resolve => { release = resolve; });
        const {page, context, errors, requests} = await pageFor(engine, {fixture: 'embed-spoiler', embedFixture: 'embed-spoiler', dearrowGate,
            route: 'embed/2isYuQZMbdU', realPlayer: true, width: 390, dearrowTitle: 'Clear embed title',
            videoData: {params: {continue: false}}});
        await finishDeArrowPrefetch(page, requests, '2isYuQZMbdU', release);
        assert.equal(await page.title(), 'Title hidden - Invidious');
        assert.equal(await page.evaluate(() => player_data.title), 'Title hidden');
        await assertMaskedPlayerThumbnails(page, requests);
        await page.evaluate(() => player.load());
        await page.waitForFunction(() => player.readyState() >= 1);
        const button = page.locator('.vjs-overlay:visible .spoiler-title-reveal').first();
        await button.waitFor();
        assert.equal(await button.evaluate(el => getComputedStyle(el, '::before').borderTopColor), 'rgb(64, 60, 255)');
        await button.hover();
        await button.focus();
        assert.equal(await page.locator('.vjs-overlay:visible [data-spoiler-title]').first().textContent(), 'Title hidden');
        await button.click();
        await page.waitForFunction(() => document.title === 'Clear embed title - Invidious');
        assert.equal(await page.evaluate(() => player.paused()), true);
        await assertPlayerThumbnailsStayMaskedThroughPause(page, requests);
        assert.deepEqual(errors, []);
        await context.close();
    });

    test(`${engine}: channel spoilers mask a guest watch title and poster before player setup`, async () => {
        const id = JSON.parse(fs.readFileSync(path.join(generated, 'watch-spoiler-guest.html'), 'utf8')
            .match(/<script id="channel-spoiler-config"[^>]*>([\s\S]*?)<\/script>/)[1]).page.channel;
        const {page, context, errors, requests} = await pageFor(engine, {fixture: 'watch-spoiler-guest', realPlayer: true,
            route: 'watch?v=2isYuQZMbdU', initScript: `localStorage.setItem('iv:browser:v2:guest:channel_spoiler_settings', JSON.stringify({[${JSON.stringify(id)}]:{name:'Channel',hide_title:true,hide_thumbnail:true,reveal_after_days:7}}));`});
        assert.equal(await page.title(), 'Title hidden - Invidious');
        assert.equal(await page.evaluate(() => player_data.title), 'Title hidden');
        await assertMaskedPlayerThumbnails(page, requests);
        assert.equal(await page.locator('meta[property="og:title"]').getAttribute('content'), 'Title hidden');
        assert.equal(await page.locator('meta[property="og:image"]').getAttribute('content'), '');
        assert.deepEqual(errors, []);
        await context.close();
    });
}

for (const engine of engines) {
    test(`${engine}: channel spoilers reveal indefinite rules with explicit or omitted delays in Diary`, async () => {
        for (const fixture of ['spoiler-cards-indefinite-original', 'spoiler-cards-indefinite-dearrow', 'spoiler-cards-legacy-original', 'spoiler-cards-legacy-dearrow']) {
            const replacement = !fixture.endsWith('original');
            const {page, context, errors, requests} = await pageFor(engine, {fixture, width: 390, dearrowTitle: 'Clear replacement'});
            const titles = page.locator('[data-spoiler-title]');
            assert.equal(await titles.count(), 4);
            for (const label of await titles.allTextContents()) assert.match(label, /^Title hidden/);
            assert.equal(await page.locator('.spoiler-title-reveal').count(), 4);
            if (replacement) {
                await waitForDeArrowRequest(requests, '00000000000');
            } else assert.equal(requests.filter(url => url.startsWith('/api/v1/dearrow/')).length, 0);
            const first = titles.first(), button = page.locator('.spoiler-title-reveal').first();
            await button.hover();
            assert.equal(await first.textContent(), 'Title hidden');
            await button.click();
            await page.waitForFunction(() => !document.querySelector('[data-spoiler-title]').textContent.startsWith('Title hidden'));
            assert.equal(await first.textContent(), replacement ? 'Clear replacement' : 'Original <title> 0');
            if (replacement) { await button.click(); assert.equal(await first.textContent(), 'Original <title> 0'); }
            await button.click();
            assert.equal(await first.textContent(), 'Title hidden');
            assert.equal(requests.filter(url => url === '/api/v1/dearrow/00000000000').length, replacement ? 1 : 0);
            const thumbnail = page.locator('[data-spoiler-thumbnail]').first();
            const before = page.url();
            await thumbnail.click();
            assert.equal(page.url(), before);
            assert.equal(await thumbnail.locator('img').count(), 1);
            await page.reload();
            assert.equal(await first.textContent(), 'Title hidden');
            assert.equal(await thumbnail.locator('img').count(), 0);
            await thumbnail.locator('..').focus();
            await page.keyboard.press('Enter');
            await thumbnail.locator('img').waitFor();
            assert.equal(page.url(), before);
            if (fixture === 'spoiler-cards-indefinite-dearrow') await page.screenshot({path: path.join(artifacts, `${engine}-spoilers-indefinite-diary.png`)});
            await thumbnail.click();
            await page.waitForURL(url => url.pathname === '/watch');
            assert.deepEqual(errors, []);
            await context.close();
        }
    });

    test(`${engine}: channel spoilers leave watch navigation responsive with whitespace in titles`, async () => {
        let releaseDeArrow;
        const dearrowGate = new Promise(resolve => { releaseDeArrow = resolve; });
        const {page, context, errors, requests} = await pageFor(engine, {
            fixture: 'spoiler-cards-inactive', realPlayer: true, dearrowGate, dearrowTitle: 'Community  title ',
            initScript: () => {
                window.titleMutations = 0;
                const observer = new MutationObserver(records => {
                    window.titleMutations += records.filter(record => record.target.nodeName === 'TITLE').length;
                    // Break a regression's loop so it fails the assertion without wedging the browser.
                    if (window.titleMutations >= 12) {
                        observer.disconnect();
                        window.InvidiousSpoilers.dispose();
                    }
                });
                observer.observe(document, {childList: true, subtree: true});
            }
        });
        const previousURL = page.url();
        await context.route('**/watch?v=2isYuQZMbdU', route => route.fulfill({
            contentType: 'text/html', path: path.join(generated, 'watch-spoiler-whitespace.html')
        }));
        try {
            await page.goto('https://invidious.test/watch?v=2isYuQZMbdU');
            assert.ok(await page.evaluate(() => window.titleMutations < 12), 'original title mutations must settle');
            const title = page.locator('head > title').first();
            assert.equal(await title.textContent(), 'Original title  - Invidious');
            assert.equal(await page.title(), 'Original title - Invidious');

            await finishDeArrowPrefetch(page, requests, '2isYuQZMbdU', releaseDeArrow);
            assert.ok(await page.evaluate(() => window.titleMutations < 12), 'replacement title mutations must settle');
            assert.equal(await title.textContent(), 'Community  title  - Invidious');
            assert.equal(await page.title(), 'Community title - Invidious');
            await page.locator('.watch-heading .dearrow-reveal').click();
            assert.equal(await title.textContent(), 'Original title  - Invidious');
            assert.ok(await page.evaluate(() => window.titleMutations < 12), 'restored title mutations must settle');
            await page.goBack();
            assert.equal(page.url(), previousURL);
            assert.deepEqual(errors, []);
        } finally {
            releaseDeArrow();
            await context.close();
        }
    });

    test(`${engine}: channel spoilers keep indefinite watch, embed and duplicate queue reveals functional`, async () => {
        const queue = JSON.parse(fs.readFileSync(path.join(generated, 'queue-spoiler-indefinite.json')));
        const watch = await pageFor(engine, {fixture: 'watch-spoiler-indefinite', queue, realPlayer: true, dearrowTitle: 'Clear indefinite title'});
        assert.equal(await watch.page.title(), 'Title hidden - Invidious');
        await assertMaskedPlayerThumbnails(watch.page, watch.requests);
        const button = watch.page.locator('.watch-heading > [data-dearrow-row] > .spoiler-title-reveal');
        await button.click();
        await watch.page.waitForFunction(() => document.title === 'Clear indefinite title - Invidious');
        await button.click();
        assert.equal(await watch.page.title(), 'A journey through light, color, and motion - Invidious');
        await button.click();
        assert.equal(await watch.page.title(), 'Title hidden - Invidious');
        const rows = watch.page.locator('#playlist .queue-row');
        await rows.first().waitFor();
        assert.equal(await rows.count(), 2);
        await rows.first().locator('.spoiler-title-reveal').click();
        await watch.page.waitForFunction(() => document.querySelector('#playlist [data-spoiler-title]').textContent === 'Clear indefinite title');
        assert.match(await rows.last().locator('[data-spoiler-title]').textContent(), /^Title hidden/);
        assert.deepEqual(watch.errors, []);
        await watch.context.close();
        const embed = await pageFor(engine, {fixture: 'embed-spoiler-indefinite', embedFixture: 'embed-spoiler-indefinite',
            route: 'embed/2isYuQZMbdU', realPlayer: true, dearrowMissing: true});
        assert.equal(await embed.page.title(), 'Title hidden - Invidious');
        await assertMaskedPlayerThumbnails(embed.page, embed.requests);
        await embed.page.evaluate(() => player.load());
        const reveal = embed.page.locator('.vjs-overlay:visible .spoiler-title-reveal').first();
        await reveal.click();
        await embed.page.waitForFunction(() => document.title === 'A journey through light, color, and motion - Invidious');
        await reveal.click();
        assert.equal(await embed.page.title(), 'Title hidden - Invidious');
        assert.deepEqual(embed.errors, []);
        await embed.context.close();
    });

    test(`${engine}: channel spoilers skip inactive work and batch large subtree insertions`, async () => {
        const initScript = `window.spoilerScans=0; const originalQuery=Element.prototype.querySelectorAll;
            Element.prototype.querySelectorAll=function(selector){if(selector==='[data-spoiler-title], [data-spoiler-thumbnail]') window.spoilerScans++; return originalQuery.call(this,selector);};`;
        for (const fixture of ['spoiler-cards-inactive', 'spoiler-cards-indefinite-original']) {
            const {page, context, errors, requests} = await pageFor(engine, {fixture, initScript});
            if (fixture.endsWith('inactive')) {
                assert.equal(await page.locator('#channel-spoiler-config').count(),0);
                assert.equal(await page.locator('[data-spoiler-title], [data-spoiler-thumbnail]').count(),0);
                assert.equal(await page.evaluate(()=>window.InvidiousSpoilers),undefined);
                assert.ok(!requests.some(url => /^\/api\/v1\/(videos|dearrow)\//.test(url)));
            }
            const scans = await page.evaluate(async () => {
                window.spoilerScans = 0;
                const parent = document.createElement('div'); document.body.appendChild(parent);
                for (let index = 0; index < 1000; index++) parent.appendChild(document.createElement('div'));
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                return window.spoilerScans;
            });
            assert.equal(scans, fixture.endsWith('inactive') ? 0 : 1);
            assert.deepEqual(errors, []);
            await context.close();
        }
    });

    test(`${engine}: channel spoilers apply blank-delay guest rules after a manual refresh`, async () => {
        const fixture = 'spoiler-cards-guest';
        const body = fs.readFileSync(path.join(generated, fixture + '.html'), 'utf8');
        const id = body.match(/data-spoiler-channel="([^"]+)"/)[1];
        const {page, context, errors} = await pageFor(engine, {fixture});
        assert.equal(await page.evaluate(() => typeof window.InvidiousSpoilers.scan), 'function');
        await page.evaluate(()=>window.activationDocument=document);
        const second = await context.newPage();
        await second.goto('https://invidious.test/feed/popular');
        await second.evaluate(id => localStorage.setItem('iv:browser:v2:guest:channel_spoiler_settings', JSON.stringify({[id]:{name:'Channel',hide_title:true,hide_thumbnail:true,reveal_after_days:null}})), id);
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(resolve)));
        assert.equal(await page.locator('.spoiler-title-reveal').count(),0);
        assert.equal(await page.evaluate(()=>document===activationDocument),true);
        await page.reload();
        await page.waitForFunction(()=>document.querySelectorAll('.spoiler-title-reveal').length===4);
        assert.equal(await page.locator('.spoiler-title-reveal').count(), 4);
        assert.equal(await page.locator('[data-spoiler-title]').first().textContent(), 'Title hidden');
        await page.locator('[data-spoiler-thumbnail]').first().click();
        assert.equal(await page.locator('[data-spoiler-thumbnail]').first().locator('img').count(), 1);
        assert.deepEqual(errors, []);
        await context.close();
    });
}

for (const engine of engines) {
    test(`${engine}: preferred audio settings save without JavaScript and include regional choices`, async () => {
        const {page,context,errors} = await pageFor(engine,{fixture:'settings-playback',route:'preferences?section=playback',width:1280,javascript:false});
        const select = page.getByLabel('Preferred audio track:',{exact:true});
        assert.equal(await select.inputValue(),'original');
        const options = await select.locator('option').evaluateAll(nodes => nodes.map(node => ({value:node.value,text:node.textContent})));
        assert.deepEqual(options.slice(0,2),[{value:'original',text:'Original Audio'},{value:'original_stable',text:'Original Audio (Stable Volume)'}]);
        assert.ok(options.some(option => option.value === 'pt-BR' && option.text === 'Portuguese (Brazil)'));
        assert.ok(options.some(option => option.value === 'es-ES' && option.text === 'Spanish (Spain)'));
        assert.equal(options.some(option => option.text.includes('auto-generated')),false);
        assert.deepEqual(options.slice(2).map(option => option.text.toLowerCase()),options.slice(2).map(option => option.text.toLowerCase()).sort());
        assert.match(await page.locator('#setting-preferred_audio-help').textContent(),/original audio if your choice is unavailable/);
        await select.focus(); assert.equal(await select.evaluate(el => document.activeElement === el),true);
        await select.selectOption('pt-BR');
        await select.scrollIntoViewIfNeeded();
        await page.screenshot({path:path.join(artifacts,`${engine}-preferred-audio-setting.png`)});
        const posted = page.waitForRequest(request => request.method() === 'POST' && new URL(request.url()).pathname === '/preferences');
        await page.getByRole('button',{name:'Save preferences',exact:true}).click();
        assert.equal(new URLSearchParams((await posted).postData()).get('preferred_audio'),'pt-BR');
        assert.deepEqual(errors,[]); await context.close();
    });

    test(`${engine}: preferred audio selects late DASH tracks and preserves manual choices on watch and embed`, async () => {
        const formats = [
            {itag:140,bitrate:128000,audioTrack:{id:'en-US.4',displayName:'English original',audioIsDefault:true}},
            {itag:140,bitrate:120000,isDrc:true,audioTrack:{id:'en-US.4',displayName:'English original',audioIsDefault:true}},
            {itag:140,bitrate:96000,audioTrack:{id:'id.3',displayName:'Indonesian',audioIsDefault:false}}
        ];
        for (const embed of [false,true]) {
            const {page,context,errors} = await pageFor(engine,{fixture:embed ? 'embed-mobile' : 'watch-single',
                route:embed ? 'embed/2isYuQZMbdU' : 'watch?v=2isYuQZMbdU', realPlayer:true,
                videoData:{params:{quality:'dash',preferred_audio:'id'}},playerData:{stats_formats:formats}});
            await page.evaluate(() => {
                player.audioTracks().addTrack(new videojs.AudioTrack({id:'regular',kind:'main',label:'English original [128000k]',language:'en-US',enabled:true}));
            });
            await page.waitForFunction(() => Array.from(player.audioTracks()).find(track => track.id === 'regular').enabled);
            await page.evaluate(() => {
                player.audioTracks().addTrack(new videojs.AudioTrack({id:'dub',kind:'alternative',label:'Indonesian [96000k]',language:'id'}));
                player.audioTracks().addTrack(new videojs.AudioTrack({id:'stable',kind:'alternative',label:'English original Stable Volume [120000k]',language:'en-US'}));
            });
            await page.waitForFunction(() => Array.from(player.audioTracks()).find(track => track.id === 'dub').enabled);
            await page.evaluate(() => {
                InvidiousStreamMenus.audioOptions(player).find(option => option.track?.id === 'stable').select();
                player.trigger('loadedmetadata');
            });
            await page.waitForFunction(() => Array.from(player.audioTracks()).find(track => track.id === 'stable').enabled);
            await page.evaluate(() => {
                player.one('loadstart',() => {
                    const list=player.audioTracks();
                    Array.from(list).forEach(track => list.removeTrack(track));
                    list.addTrack(new videojs.AudioTrack({id:'new-regular',kind:'main',label:'English original [128000k]',language:'en-US',enabled:true}));
                    list.addTrack(new videojs.AudioTrack({id:'new-dub',kind:'alternative',label:'Indonesian [96000k]',language:'id'}));
                    list.addTrack(new videojs.AudioTrack({id:'new-stable',kind:'alternative',label:'English original Stable Volume [120000k]',language:'en-US'}));
                });
                player.refreshBuffer();
            });
            await page.waitForFunction(() => Array.from(player.audioTracks()).some(track => track.id === 'new-stable' && track.enabled));
            assert.deepEqual(errors,[]); await context.close();
        }
    });

    test(`${engine}: preferred audio-only sources keep track identity when switching quality`, async () => {
        for (const embed of [false,true]) {
            const fixture = `${embed ? 'embed' : 'watch'}-audio-id`;
            const {page,context,errors} = await pageFor(engine,{fixture,embedFixture:fixture,
                route:embed ? 'embed/2isYuQZMbdU' : 'watch?v=2isYuQZMbdU', realPlayer:true});
            await page.evaluate(() => player.load());
            await page.waitForFunction(() => player.currentSource().src.includes('audio_track=id.3'));
            let source = new URL(await page.evaluate(() => player.currentSource().src), 'https://invidious.test');
            assert.equal(source.searchParams.get('is_drc'),'false');
            assert.equal(source.searchParams.get('audio_track'),'id.3');
            await page.evaluate(() => {
                const menu=player.controlBar.getChild('qualitySelector');
                const low=menu.items.find(item => item.source.label === '64000k');
                low.handleClick();
            });
            await page.waitForFunction(() => player.currentSource().label === '64000k');
            source = new URL(await page.evaluate(() => player.currentSource().src), 'https://invidious.test');
            assert.equal(source.searchParams.get('audio_track'),'id.3');
            assert.equal(source.searchParams.get('is_drc'),'false');
            assert.deepEqual(errors,[]); await context.close();
        }
    });
}

for (const engine of engines) {
    test(`${engine}: seek interval settings submit all choices without JavaScript`, async () => {
        const {page, context, errors} = await pageFor(engine, {fixture:'settings-playback', route:'preferences?section=playback', width:1280, javascript:false});
        const select = page.getByLabel('Seek interval:', {exact:true});
        assert.equal(await select.inputValue(), '10');
        assert.deepEqual(await select.locator('option').evaluateAll(nodes => nodes.map(node => [node.value, node.textContent.trim()])),
            ['5','10','20','30'].map(value => [value, `${value} seconds`]));
        await select.selectOption('30');
        await select.scrollIntoViewIfNeeded();
        await page.screenshot({path:path.join(artifacts, `${engine}-seek-interval-setting.png`)});
        const posted = page.waitForRequest(request => request.method() === 'POST' && new URL(request.url()).pathname === '/preferences');
        await page.getByRole('button', {name:'Save preferences', exact:true}).click();
        assert.equal(new URLSearchParams((await posted).postData()).get('seek_seconds'), '30');
        assert.deepEqual(errors, []); await context.close();
    });

    test(`${engine}: seek intervals use video seconds for keyboard media keys and mobile taps`, async () => {
        for (const seconds of [5,10,20,30]) {
            const {page, context, errors} = await pageFor(engine, {fixture:'watch-single', route:'watch?v=2isYuQZMbdU',
                realPlayer:true, touch:true, mobileUserAgent:true, width:1280, height:900,
                playerData:{seek_seconds:seconds}, videoData:{params:{continue:false}}});
            await page.waitForFunction(() => typeof player !== 'undefined' && player.getChild('TouchOverlay'));
            // Synthetic timeline keeps the fixture's short media from truncating larger jumps.
            // Production keyboard/touch handlers, batch timer and player state remain active.
            await page.evaluate(() => {
                player.pause(); player.hasStarted(true); player.userActive(true);
                let position = 100;
                player.currentTime = value => value === undefined ? position : (position = value);
                player.duration = () => 240;
                player.seekable = () => ({length:1, start:() => 0, end:() => 240});
                document.activeElement.blur();
            });
            for (const speed of [.5,2]) {
                await page.evaluate(speed => player.playbackRate(speed), speed);
                for (const [key, direction] of [['ArrowRight',1],['ArrowLeft',-1],['l',1],['j',-1],['MediaFastForward',1],['MediaTrackPrevious',-1]]) {
                    await page.evaluate(() => player.currentTime(100));
                    await page.evaluate(key => document.body.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles:true})), key);
                    assert.equal(await page.evaluate(() => player.currentTime()), 100 + direction * seconds, `${seconds}s at ${speed}x: ${key}`);
                }
                await page.evaluate(() => player.currentTime(239));
                await page.keyboard.press('ArrowRight'); assert.equal(await page.evaluate(() => player.currentTime()), 240);
                await page.evaluate(() => player.currentTime(1));
                await page.keyboard.press('j'); assert.equal(await page.evaluate(() => player.currentTime()), 0);
                await page.evaluate(() => player.currentTime(100));
                // Exercise the production touch handler on the desktop layout;
                // mobile website geometry is outside this overhaul's scope.
                const box = await page.locator('.vjs-touch-overlay').boundingBox();
                assert.ok(box && box.width > 0 && box.height > 0,'touch surface must have real hit-testable geometry');
                const tap = direction => page.touchscreen.tap(box.x + box.width * (direction > 0 ? .85 : .15), box.y + box.height / 3);
                await tap(1); await tap(1);
                await page.waitForFunction(seconds => document.querySelector('.mobile-seek-feedback').textContent === `+${seconds} s`, seconds);
                await tap(1); await tap(-1);
                await page.waitForFunction(seconds => player.currentTime() === 100 + seconds && document.querySelector('.mobile-seek-feedback').textContent === '', seconds);
                assert.equal(await page.evaluate(() => player.paused()), true);
            }
            assert.deepEqual(errors, []); await context.close();
        }
    });
}

for(const engine of engines) {
    test(`${engine}: D8 contextual actions keep one delegated owner after repeated script setup`,async()=>{
        let blocked=false;const writes=[];
        const {page,context,errors}=await pageFor(engine,{fixture:'d6-block-context-popular'});
        await page.route('**/blocked_channels?*',route=>{const fields=new URLSearchParams(route.request().postData());writes.push(Object.fromEntries(fields));blocked=fields.get('action')==='block';return route.fulfill({contentType:'application/json',body:JSON.stringify({blocked})});});
        for(let i=0;i<2;i++)await page.addScriptTag({path:path.join(root,'assets/js/video-actions.js')});
        const menu=page.locator('.video-context').first();await menu.locator('summary').click();await menu.locator('[data-video-action=block]').click();
        await page.locator('#video-actions-undo').waitFor({state:'visible'});assert.equal(writes.length,1);assert.equal(await page.locator('.media-item:visible').count(),0);
        await page.locator('#video-actions-undo').click();await page.waitForFunction(()=>document.querySelectorAll('.media-item:not([hidden])').length===6&&document.querySelector('#video-actions-notice span').textContent===document.querySelector('#video-actions-config').dataset.unblocked);
        assert.deepEqual(writes.map(row=>row.action),['block','unblock']);assert.deepEqual(errors,[]);await context.close();
    });
}
