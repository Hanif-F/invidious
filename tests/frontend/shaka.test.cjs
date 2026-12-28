'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const playwright = require('playwright');
const generated = path.join(__dirname, '.generated');
const media = path.join(generated, 'watch-media');
const assets = path.resolve(__dirname, '../../assets');

// Replace only the external YouTube session. Use upstream's real Shaka
// initialization, manifest loading, MSE playback and the fork's controls.
// Feed the real SABR parser and networking plugin a small UMP response
// containing the local fMP4 fragments for every advertised stream.
async function sabrFixture() {
    const {googlevideo: {ump, protos}} = await import('../../assets/js/sabr/googlevideo/googlevideo.bundle.min.js');
    const buffer = new ump.CompositeBuffer(), writer = new ump.UmpWriter(buffer);
    const formats = [];
    let headerId = 0;
    for (const [i, itag] of [133,134,140,141,142].entries()) {
        const init = fs.readFileSync(path.join(media, 'init-stream'+i+'.m4s'));
        const chunks = [1,2,3,4].map(n => fs.readFileSync(path.join(media,'chunk-stream'+i+'-0000'+n+'.m4s')));
        const index = Buffer.alloc(32 + chunks.length * 12);
        index.writeUInt32BE(index.length);
        index.write('sidx',4);
        index.writeUInt32BE(1000,16);
        index.writeUInt16BE(chunks.length,30);
        chunks.forEach((part, j) => {
            index.writeUInt32BE(part.length,32+j*12);
            index.writeUInt32BE(1000,36+j*12);
        });
        formats.push({itag, last_modified_ms:'1234', approx_duration_ms:4000, init_range:{start:0,end:init.length-1},
            index_range:{start:init.length,end:init.length+index.length-1},
            ...(i < 2 ? {mime_type:'video/mp4; codecs="avc1.640016"',width:320*(i+1),height:180*(i+1),fps:12,bitrate:180000*(i+1)}
                : {mime_type:'audio/mp4; codecs="mp4a.40.2"',language:i===3?'id':'en',is_original:i!==3,
                    is_drc:i===4,is_dubbed:i===3,bitrate:64000,audio_sample_rate:48000,audio_channels:1,
                    audio_track:{display_name:i===3?'Indonesian':'English'}})});
        [Buffer.concat([init,index]), ...chunks].forEach((part, segmentNum) => {
            const header = protos.MediaHeader.encode({headerId:++headerId,formatId:{itag,lastModified:'1234'},
                segmentNum,isInitializationSegment:segmentNum===0}).finish();
            writer.write(protos.UMPPartId.MEDIA_HEADER,header);
            writer.write(protos.UMPPartId.MEDIA,Buffer.concat([Buffer.from([headerId]),part]));
            writer.write(protos.UMPPartId.MEDIA_END,Buffer.from([headerId]));
        });
    }
    return {formats,body:Buffer.concat(buffer.chunks)};
}

function session({formats, kind}) {
    window.addEventListener('sabr-libs-loaded', function () {
        window.Innertube = {create: async () => ({session: {}, actions: {execute: async () => ({})}})};
        window.YT = {VideoInfo: class {
            constructor() {
                this.basic_info = {duration: 4};
                this.playability_status = {status: 'OK'};
                this.streaming_data = {adaptive_formats: formats, server_abr_streaming_url: formats.length ? 'https://rr1.googlevideo.com/videoplayback' : undefined};
                if (kind === 'live') {
                    this.basic_info = {is_live:true};
                    this.streaming_data = {hls_manifest_url: location.origin+'/d7-hls/manifest.m3u8', adaptive_formats:[]};
                }
                if (kind === 'error') this.playability_status = {status:'ERROR',reason:'Synthetic playback error'};
                this.captions = {caption_tracks: [{language_code: 'en', name: {text: 'English'},
                    base_url: 'https://www.youtube.com/api/timedtext?v=fixture', vss_id: 'en'}]};
                this.storyboards = {type: 'PlayerStoryboardSpec', boards: [{template_url: 'https://i.ytimg.com/sb/id/$M.jpg',
                    columns: 2, rows: 2, thumbnail_width: 160, thumbnail_height: 90, thumbnail_count: 4, storyboard_count: 1, interval: 1000}]};
            }
            async toDash() { return (await fetch('/d5-media/manifest.mpd')).text(); }
        }};
    });
}

for (const name of (process.env.FRONTEND_BROWSERS || 'chromium,firefox').split(',')) {
    for (const kind of ['watch', 'embed', 'mobile', 'audio', 'clip', 'live', 'short-live', 'error', 'resume', 'stable', 'dub', 'region', 'transcript']) test(name + ' Shaka ' + kind, async t => {
        const browser = await playwright[name].launch();
        t.after(() => browser.close());
        const mobile = kind === 'mobile';
        const embed = kind === 'embed';
        const page = await browser.newPage({hasTouch: mobile, viewport: mobile ? {width:390,height:844} : {width:1024,height:640}});
        page.setDefaultTimeout(20000);
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        page.on('console', message => { if (message.type() === 'error') t.diagnostic(message.text().slice(0, 300)); });
        const fixture = await sabrFixture();
        const shortLive = kind === 'short-live';
        await page.addInitScript(session, {kind: shortLive ? 'live' : kind, formats:embed ? [] : fixture.formats});
        let liveStart;
        await page.route('**/*', route => {
            const url = new URL(route.request().url());
            assert.equal(url.origin, 'https://invidious.test');
            const file = url.pathname;
            if (route.request().isNavigationRequest()) {
                let html = fs.readFileSync(path.join(generated, (embed ? 'embed' : 'watch')+'-sabr.html'),'utf8');
                if (kind === 'transcript') html = html.replace(/(<select id="transcript-language">)[^]*?<\/select>/, '$1</select>')
                    .replace('id="transcript-toggle"', 'id="transcript-toggle" hidden');
                if (kind === 'resume') html = html.replace('"playback_sync": false','"playback_sync": true')
                    .replace('"playback_position": null','"playback_position": 1.3').replace('"save_player_pos": false','"save_player_pos": true')
                    .replace('"skip_playback_position": true','"skip_playback_position": false').replace('data-preload="false"','data-preload="true"');
                if (kind === 'live' || shortLive) html = html.replace('data-preload="false"', 'data-preload="true"');
                if (kind === 'error') html = html.replace('data-dash-available="false"','data-dash-available="true"');
                const preferred = {stable:'original_stable', dub:'id', region:'id-ID'}[kind];
                if (preferred) html = html.replaceAll('"preferred_audio": "original"', '"preferred_audio": "'+preferred+'"');
                if (kind === 'audio') html = html.replace('data-listen="false"', 'data-listen="true"').replace('"listen": false','"listen": true');
                if (kind === 'clip') html = html.replace('"clip": null','"clip": {"startTime":1,"endTime":2.5}');
                if (kind === 'watch') html = html.replace(/("sponsorblock":\s*\{\s*"enabled": )false/, '$1true')
                    .replace(/"sponsor": "manual"/g,'"sponsor": "auto"');
                return route.fulfill({contentType:'text/html',body:html});
            }
            if (file.startsWith('/api/v1/transcripts/') && url.searchParams.get('lang') === 'en')
                return route.fulfill({json:{transcript:{body:[{startMs:1500,line:'Sample transcript'}]}}});
            if (file.startsWith('/api/v1/sponsorblock/')) return route.fulfill({json:{segments:[{id:'promo',category:'sponsor',start:2,end:3}]}});

            if (file === '/proxy/videoplayback') return route.fulfill({contentType:'application/vnd.yt-ump',body:fixture.body});
            if (file === '/d7-hls/manifest.m3u8') {
                liveStart ??= Date.now();
                const first = Math.min(30, Math.floor((Date.now() - liveStart) / 1000));
                const segments = fs.readFileSync(path.join(media,'hls','live.m3u8'),'utf8').match(/#EXTINF:.*\nlive.*\.ts/g);
                const body = '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:1\n#EXT-X-MEDIA-SEQUENCE:' +
                    first + '\n' + segments.slice(first, first + (shortLive ? 12 : 40)).join('\n') + '\n';
                return route.fulfill({contentType:'application/x-mpegURL',body});
            }
            if (file.startsWith('/d7-hls/')) return route.fulfill({
                contentType:file.endsWith('m3u8')?'application/x-mpegURL':'video/mp2t',path:path.join(media,'hls',path.basename(file))});
            if (file.startsWith('/d5-media/')) {
                const body = fs.readFileSync(path.join(media, path.basename(file)));
                if (file.endsWith('.mpd')) return route.fulfill({contentType:'application/dash+xml',
                    body:body.toString().replaceAll('="/d5-media/', '="https://invidious.test/d5-media/')});
                return route.fulfill({contentType:'video/mp4', body});
            }
            if (file === '/proxy/api/timedtext') return route.fulfill({contentType:'text/vtt',body:'WEBVTT\n\n00:00:00.000 --> 00:00:03.900\nTest caption\n'});
            if (fs.existsSync(path.join(assets,file)) && fs.statSync(path.join(assets,file)).isFile())
                return route.fulfill({path:path.join(assets,file)});
            return route.fulfill({contentType:'application/json', body:'[]'});
        });
        await page.goto('https://invidious.test/'+(embed?'embed/2isYuQZMbdU?quality=sabr':'watch?v=2isYuQZMbdU&quality=sabr'));
        assert.deepEqual(errors, []);
        assert.equal(await page.locator('video').count(), 1);
        if (kind === 'resume') {
            await page.waitForFunction(() => player.currentTime() > 1 && player.readyState() >= 2);
            assert.ok(await page.evaluate(() => player.paused() && Math.abs(player.currentTime()-1.3)<0.2));
            assert.deepEqual(errors, []);
            return;
        }
        if (kind === 'live' || shortLive) {
            await page.waitForFunction(() => player.readyState() >= 2 || document.querySelector('.sabr-error-display'));
            assert.equal(await page.locator('.sabr-error-display').count(), 0);
            assert.ok(await page.evaluate(() => player.paused() && !!player.shaka.metrics().track));
            await page.locator('.vjs-big-play-button').click();
            await page.waitForFunction(() => !player.paused() && player.hasStarted());
        } else {
            assert.equal(await page.evaluate(() => SABRPlayer.getPlayer()), null);
            await page.locator('.sabr-click-to-play').click();
        }
        if (kind === 'error') {
            const link = page.locator('.sabr-error-display a');
            assert.match(await link.getAttribute('href'), /quality=dash/);
            assert.match(await page.locator('.sabr-error-display').innerText(), /Synthetic playback error/);
            assert.deepEqual(errors, []);
            return;
        }
        await page.waitForFunction(() => window.player && player.currentTime() > 0.05 || document.querySelector('.sabr-error-display'));
        assert.equal(await page.locator('.sabr-error-display').allTextContents().then(a => a.join('')), '');
        await page.evaluate(() => player.pause());
        assert.equal(await page.evaluate(() => player.statsForNerds.snapshot().mode), kind === 'audio' ? 'SABR audio-only' : 'SABR');
        if (kind === 'transcript') {
            await page.locator('.watch-actions > .ui-menu > summary').click();
            await page.locator('#transcript-toggle').click();
            await page.getByText('Sample transcript').waitFor();
            await page.locator('.transcript-time').click();
            await page.waitForFunction(() => Math.abs(player.currentTime() - 1.5) < 0.1);
            assert.deepEqual(errors, []);
            return;
        }
        if (['stable','dub','region'].includes(kind)) {
            const selected = await page.evaluate(() => player.playback.audioOptions().find(a => a.selected).primary);
            assert.equal(selected, {stable:'English (Stable Volume)', dub:'Indonesian', region:'English'}[kind]);
            assert.deepEqual(errors, []);
            return;
        }
        if (shortLive) {
            const bar = page.locator('.vjs-progress-holder');
            const live = page.locator('.vjs-seek-to-live-control');
            assert.ok(await bar.isVisible() && await live.isVisible());
            const box = await bar.boundingBox();
            await bar.click({position:{x:box.width / 3, y:box.height / 2}});
            await page.waitForFunction(() => !player.seeking() && player.currentTime() < player.seekable().end(0) - 3);
            await live.click();
            await page.waitForFunction(() => !player.paused() && Math.abs(player.currentTime() - player.seekable().end(0)) < 2);
            assert.deepEqual(errors, []);
            return;
        }
        if (kind === 'live') {
            await page.waitForFunction(() => player.seekable().end(0) - player.currentTime() > 5.5);
            const paused = await page.evaluate(() => player.currentTime());
            // Wake controls after the inactivity timeout. Video.js ignores the first mousemove.
            await page.locator('.video-js').hover({position:{x:50, y:50}});
            await page.locator('.video-js').hover({position:{x:100, y:80}});
            await page.locator('.vjs-play-control').click();
            await page.waitForFunction(time => player.currentTime() > time + 0.2, paused);
            assert.ok(await page.evaluate(time => player.currentTime() < time + 2, paused));
            assert.equal(await page.evaluate(() => player.liveTracker.atLiveEdge()), false);
            const bar = page.locator('.vjs-progress-holder');
            const box = await bar.boundingBox();
            await bar.click({position:{x:box.width / 3, y:box.height / 2}});
            await page.waitForFunction(() => !player.seeking() && !player.paused() && player.currentTime() < player.seekable().end(0) - 15);
            await page.evaluate(() => player.pause());
            const behind = await page.evaluate(() => ({time:player.currentTime(), end:player.seekable().end(0)}));
            await page.waitForFunction(end => player.seekable().end(0) > end + 1, behind.end);
            await page.locator('.vjs-play-control').click();
            await page.waitForFunction(time => player.currentTime() > time + 0.2, behind.time);
            assert.ok(await page.evaluate(time => player.currentTime() < time + 2, behind.time));
            const live = page.locator('.vjs-seek-to-live-control');
            const gear = await page.locator('.vjs-desktop-settings').boundingBox();
            const button = await live.boundingBox();
            assert.ok(Math.abs(button.x + button.width - gear.x) < 2);
            await page.evaluate(() => player.pause());
            await live.click();
            await page.waitForFunction(() => !player.seeking() && !player.paused() &&
                Math.abs(player.currentTime() - SABRPlayer.getPlayer().seekRange().end) < 2);
            assert.deepEqual(errors, []);
            return;
        }
        if (kind === 'clip') {
            await page.evaluate(() => player.currentTime(3.8));
            await page.waitForFunction(() => player.currentTime() > 2 && player.currentTime() <= 2.5);
            assert.deepEqual(errors, []);
            return;
        }
        if (kind === 'audio') {
            assert.equal(await page.evaluate(() => SABRPlayer.getPlayer().getVariantTracks().some(t => t.height)), false);
            assert.equal(await page.evaluate(() => player.playback.audioOptions().length), 3);
            const selected = await page.evaluate(async () => {
                const manual = player.playback.qualityOptions()[1];
                manual.select();
                await player.refreshBuffer();
                return [manual.primary, player.playback.qualityOptions().find(q => q.selected).primary];
            });
            assert.equal(selected[1], selected[0]);
            await page.evaluate(async () => {
                player.playback.qualityOptions()[0].select();
                await player.refreshBuffer();
            });
            assert.ok(await page.evaluate(() => player.playback.qualityOptions()[0].selected));
            assert.deepEqual(errors, []);
            return;
        }
        if (kind === 'watch') {
            assert.match(await page.evaluate(() => player.statsForNerds.snapshot().metrics.requests), /^[1-9]\d* \/ 0 \/ 0 \/ 0$/);
            await page.evaluate(() => document.activeElement.blur());
            const muted = await page.evaluate(() => player.muted());
            await page.keyboard.press('m');
            assert.equal(await page.evaluate(() => player.muted()), !muted);
            await page.keyboard.press('m');
            await page.evaluate(() => player.currentTime(2.2));
            await page.waitForFunction(() => player.currentTime() >= 3);
            await page.locator('.vjs-theater-control').click();
            assert.equal(await page.locator('video').count(),1);
        }
        if (kind === 'watch') {
            assert.match(await page.evaluate(() => playback_url('/watch?v=next', true)), /quality=sabr/);
            assert.doesNotMatch(await page.evaluate(() => {
                const url = location.href;
                history.replaceState(null, '', '?quality=dash');
                const next = playback_url('/watch?v=next', true);
                history.replaceState(null, '', url);
                return next;
            }), /quality=sabr/);
        }
        const gear = page.locator(mobile ? '.vjs-mobile-settings' : '.vjs-desktop-settings');
        await gear.click();
        const panel = page.locator(mobile ? '.mobile-player-settings' : '.player-settings-panel');
        assert.match(await panel.innerText(),/Quality/);
        await page.keyboard.press('Escape');
        const result = await page.evaluate(() => {
            const q = player.playback.qualityOptions(), a = player.playback.audioOptions();
            return {quality:q.map(t => t.primary), audio:a.map(t => t.primary), caption:player.textTracks()[0]?.label,
                same: SABRPlayer.getVideoElement() === player.tech({IWillNotUseThisInPlugins:true}).el(),
                board:player.vttThumbnails.getStyleForTime(2.1).background};
        });
        assert.equal(result.same,true);
        assert.equal(result.quality.length,3);
        assert.equal(result.audio.length,3);
        assert.equal(result.caption,'English');
        assert.match(result.board,/0.jpg/);
        await page.evaluate(() => player.playback.audioOptions().find(a => a.primary.includes('Indonesian')).select());
        await page.waitForFunction(() => player.playback.audioOptions().some(a => a.selected && a.primary.includes('Indonesian')));
        await page.evaluate(() => {
            player.playback.qualityOptions()[1].select();
            player.volume(0.42);
            player.playbackRate(1.5);
            player.currentTime(1);
            player.textTracks()[0].mode = 'showing';
        });
        await page.waitForFunction(() => player.textTracks()[0].cues?.length && player.playback.qualityOptions()[1].selected);
        await page.evaluate(async () => {
            const refreshing = player.refreshBuffer();
            player.playbackRate(1.25);
            await refreshing;
        });
        await page.waitForFunction(() => document.querySelector('video').playbackRate === 1.5);
        await page.waitForFunction(() => player.currentTime() > 0.8 && player.textTracks()[0]?.mode === 'showing');
        assert.equal(await page.evaluate(() => player.playback.audioOptions().some(a => a.selected && a.primary.includes('Indonesian'))),true);
        assert.deepEqual(await page.evaluate(() => [player.volume(), player.playbackRate(), player.paused()]), [0.42,1.5,true]);
        assert.deepEqual(errors, []);
    });
}
