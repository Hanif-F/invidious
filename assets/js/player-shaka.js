'use strict';

// Video.js owns the page, controls, text tracks and persisted settings. Only
// Shaka attaches a source to the underlying HTMLMediaElement in SABR mode.
window.InvidiousShaka = (function () {
    let configure;

    function install(player, video, data, currentPlayerWork) {
        const container = document.getElementById('sabr-player-container');
        const media = player.tech({IWillNotUseThisInPlugins: true}).el();
        const menus = window.InvidiousStreamMenus;
        const params = video.params;
        let engine, refreshing, pendingPlay = false, pendingSeek;
        let captionTracks = [], codecs = [];
        player.el().appendChild(container);
        player.addClass('iv-shaka');
        const bridge = player.shaka = {qualityOptions, audioOptions, refresh, thumbnails, metrics};

        // Shaka attaches MediaSource directly. With an empty Video.js source
        // cache, play() would wait forever for another loadstart on resume.
        player.currentSrc = () => media.currentSrc;
        // MSE can expose buffered data outside the sliding DVR window, or
        // beyond the presentation delay Shaka uses for safe live playback.
        player.seekable = function () {
            const range = engine && engine.isLive() && engine.seekRange();
            return range && range.end > range.start
                ? videojs.createTimeRanges(range.start, range.end) : media.seekable;
        };
        // A timestamp, saved position or clip can seek before Shaka has
        // attached its MediaSource. Apply the last request after its start seek.
        const seek = player.currentTime, play = player.play;
        player.currentTime = function (seconds) {
            if (seconds !== undefined && !media.readyState && Number.isFinite(seconds)) {
                pendingSeek = seconds;
                return this;
            }
            return seek.apply(this, arguments);
        };
        player.play = function () {
            if (!engine && !media.readyState) {
                pendingPlay = true;
                if (window.SABRReleaseStartGate) window.SABRReleaseStartGate();
                return Promise.resolve();
            }
            return play.apply(this, arguments);
        };
        // Shaka can set the element rate to zero while buffering. Keep the
        // user's choice stable across those events and manifest reloads.
        let options = {speed: params.speed || 1};
        player.playbackRate = function (value) {
            if (value === undefined) return options.speed;
            if (!Number.isFinite(value) || value <= 0) return;
            options.speed = value;
            if (engine) engine.trickPlay(value);
            else media.playbackRate = value;
            player.trigger('ratechange');
        };
        window.SABRPagePlayer = {hasPendingPlay: () => pendingPlay, attach: function () {}};

        configure = function (settings) {
            settings.speed = options.speed;
            options = settings;
            settings.mediaElement = media;
            settings.controls = false; // only one keyboard handler and control bar
            settings.onPlayerCreated = observeRequests;
            settings.onMediaLoaded = loaded;
            settings.endTime = undefined; // owned by the shared markers/clip controller
            settings.poster = data.thumbnail;
            container.dataset.poster = data.thumbnail || '';
            settings.loop = player.loop();
            if (pendingSeek !== undefined) settings.startTime = pendingSeek;
            if (pendingPlay) settings.autoplay = true;
            settings.preferredAudio = preferredAudio;
        };

        function preferredAudio(formats, original) {
            const preference = params.preferred_audio;
            if (!preference || preference === 'original') return;
            const stable = preference === 'original_stable';
            const tag = stable ? original : preference.toLowerCase().replace(/_/g, '-');
            const choices = formats.filter(f => f.language && !!f.is_drc === stable &&
                !f.is_voice_boost && !f.is_descriptive && !f.is_secondary);
            const match = choices.find(f => f.language.toLowerCase() === tag.toLowerCase()) ||
                (!stable && !tag.includes('-') && choices.find(f => f.language.toLowerCase().split('-')[0] === tag));
            if (match) return {videoId: video.id, language: match.language, role: stable ? 'drc' : '',
                label: '', channelCount: 0};
        }

        // Observe the first segments as well as retries. A filter installed
        // after load() misses all requests for many short videos.
        function observeRequests(instance) {
            const counts = bridge.requests = {mediaRequests: 0, mediaRequestsErrored: 0,
                mediaRequestsTimedout: 0, mediaRequestsAborted: 0};
            const segment = shaka.net.NetworkingEngine.RequestType.SEGMENT;
            instance.addEventListener('downloadcompleted', event => {
                if (event.requestType === segment) counts.mediaRequests++;
            });
            instance.addEventListener('downloadfailed', event => {
                if (event.requestType !== segment) return;
                counts.mediaRequests++;
                if (event.aborted) counts.mediaRequestsAborted++;
                else if (event.error && event.error.code === shaka.util.Error.Code.TIMEOUT) counts.mediaRequestsTimedout++;
                else counts.mediaRequestsErrored++;
            });
        }

        function loaded(instance, captions, boards, formats, settings) {
            if (player.isDisposed()) return;
            engine = instance;
            // Like a normal source refresh, restore the snapshot applied by
            // the loader, even if the rate changed while it was fetching.
            const previousRate = options.speed;
            options = settings;
            if (previousRate !== options.speed) player.trigger('ratechange');
            if (pendingSeek !== undefined) {
                const target = pendingSeek;
                pendingSeek = undefined;
                if (media.readyState) player.currentTime(target);
                else player.one('loadedmetadata', () => player.currentTime(target));
            }
            if (pendingPlay && !options.autoplay && currentPlayerWork()) play.call(player).catch(() => {});
            pendingPlay = false;
            codecs = Array.from(new Set(formats.map(f => codec(f.mime_type)).filter(Boolean)));
            if (!video.live_now && media.duration > 0 && isFinite(media.duration)) video.length_seconds = media.duration;
            // Without Companion the server has no caption list. The transcript
            // endpoint can use a language directly from the SABR response.
            const language = document.getElementById('transcript-language');
            if (language && !language.options.length && captions.length) {
                captions.forEach(c => {
                    const item = new Option(c.label || c.language, c.id || c.language);
                    item.dataset.lang = c.language;
                    item.dataset.auto = String((c.id || '').startsWith('a.'));
                    language.add(item);
                });
                document.getElementById('transcript-toggle').hidden = false;
                document.getElementById('transcript-shortcut').hidden = false;
            }
            if (!params.listen) {
                syncCaptions(captions);
                if (boards.length) {
                    bridge.board = boards[0];
                    window.enableVideoThumbnails();
                }
            }
            player.trigger('playerSourcesChanged');
        }

        function syncCaptions(captions) {
            // The caption retry control can replace a failed track.
            captionTracks = Array.from(player.textTracks()).filter(t => t.kind === 'captions' && t.id.startsWith('sabr-'));
            const active = captionTracks.find(t => t.mode === 'showing');
            const preferences = captionTracks.length ? (active ? [active.label] : []) : options.preferredCaptions;
            captionTracks.forEach(t => player.removeRemoteTextTrack(t));
            captionTracks = [];
            for (const caption of captions) {
                let url;
                try { url = new URL(caption.url); } catch (_) { continue; }
                if (!SABRHelpers.isGoogleVideoURL(url)) continue;
                const src = SABRHelpers.proxyUrl(url, {}).href;
                const el = player.addRemoteTextTrack({kind: 'captions', src, label: caption.label,
                    language: caption.language, id: 'sabr-' + (caption.id || caption.language)}, true);
                captionTracks.push(el.track);
            }
            for (const name of preferences || []) {
                const key = name.toLowerCase();
                const selected = captionTracks.find(t => [t.label, t.language].some(s => s.toLowerCase() === key)) ||
                    captionTracks.find(t => t.language.toLowerCase().split('-')[0] === key);
                if (selected) { selected.mode = 'showing'; break; }
            }
        }

        function thumbnails(plugin) {
            const b = bridge.board;
            const interval = b.interval || media.duration / b.thumbnailCount;
            const count = b.columns * b.rows;
            if (!(interval > 0 && count > 0 && b.thumbnailCount > 0)) return;
            // Derive tile geometry on demand, including long videos, without
            // requiring the Companion-only storyboard endpoint.
            plugin.vttData = [];
            plugin.getStyleForTime = function (time) {
                const index = Math.min(Math.floor(time / interval), b.thumbnailCount - 1);
                const url = new URL(b.templateUrl.replace('$M', String(Math.floor(index / count))), location.origin);
                if (url.origin !== location.origin) return;
                const x = index % b.columns * b.thumbnailWidth;
                const y = Math.floor(index % count / b.columns) * b.thumbnailHeight;
                return {background: 'url("' + url.href + '") no-repeat -' + x + 'px -' + y + 'px',
                    width: b.thumbnailWidth + 'px', height: b.thumbnailHeight + 'px'};
            };
            plugin.setupThumbnailElement();
        }

        function codec(type) {
            if (/vp0?9/i.test(type)) return 'vp9';
            if (/av01/i.test(type)) return 'av1';
            if (/avc[13]/i.test(type)) return 'h264';
        }

        function qualityOptions() {
            if (!engine) return [];
            const tracks = engine.getVariantTracks(), active = tracks.find(t => t.active);
            if (!active) return [];
            const auto = engine.getConfiguration().abr.enabled;
            const items = [{primary: data.stream_labels.auto || 'Auto', selected: auto,
                select: () => engine.configure('abr.enabled', true)}];
            tracks.filter(t => t.originalAudioId === active.originalAudioId || params.listen)
                .filter(t => !params.listen || (t.language === active.language && t.label === active.label))
                .sort((a, b) => b.bandwidth - a.bandwidth).forEach(t => {
                    const rate = menus.formatBitrate(t.videoBandwidth || t.audioBandwidth || t.bandwidth);
                    const family = codec(t.videoCodec || t.codecs);
                    const title = t.height ? t.height + 'p' + (Math.round(t.frameRate) || '') : rate;
                    items.push({primary: [title, family && family.toUpperCase()].filter(Boolean).join(' · '),
                        secondary: t.height ? rate : t.audioCodec, selected: !auto && t.active,
                        select: function () {
                            engine.configure('abr.enabled', false);
                            engine.selectVariantTrack(t, true);
                        }});
                });
            // Shaka selects a codec family at load time. A family change
            // needs a new manifest, unlike a switch between resolutions.
            const current = codec(active.videoCodec || active.codecs);
            if (current && !params.listen) codecs.filter(c => c !== current).forEach(c => {
                items.push({primary: c.toUpperCase(), select: () => refresh(c)});
            });
            return items;
        }

        function audioOptions() {
            if (!engine) return [];
            const unique = new Map();
            for (const t of engine.getAudioTracks()) {
                const key = [t.label, t.language, t.channelsCount, t.spatialAudio].join('/');
                if (!unique.has(key) || t.active) unique.set(key, t);
            }
            return Array.from(unique.values(), t => ({
                primary: t.label || t.language || data.mobile_labels.audio,
                secondary: [t.language, t.channelsCount && t.channelsCount + 'ch'].filter(Boolean).join(' · '),
                selected: t.active,
                select: () => engine.selectAudioTrack(Object.assign({}, t, {codecs: null}))
            }));
        }

        async function refresh(family, state) {
            if (refreshing || !currentPlayerWork()) return;
            if (!engine) {
                if (window.SABRReleaseStartGate) window.SABRReleaseStartGate();
                else if (container.querySelector('.sabr-error-display')) location.reload();
                return;
            }
            refreshing = true;
            try {
                const next = SABRPlayer.getReloadOptions();
                next.startTime = state ? state.position : player.currentTime();
                next.autoplay = state ? state.resume : !player.paused() || !!player.error();
                next.startPaused = !next.autoplay;
                if (family) next.codecPreference = family;
                container.querySelectorAll('.sabr-error-display').forEach(el => el.remove());
                player.error(null);
                await SABRPlayer.loadVideo(video.id, container, next);
            } catch (error) {
                if (!player.isDisposed()) container.appendChild(SABRPlayer.createErrorDisplay([error.message]));
            } finally { refreshing = false; }
        }

        function metrics() {
            if (!engine) return {};
            const track = engine.getVariantTracks().find(t => t.active) || {};
            const stats = engine.getStats();
            return {track, stats, version: shaka.Player.version};
        }

        function diagnostics() {
            const {track, stats, version} = metrics();
            const mode = params.listen ? 'SABR audio-only' : 'SABR';
            if (!stats) return {mode, version: videojs.VERSION};
            return {
                mode, version: version || videojs.VERSION,
                quality: track.height ? track.height + 'p' : track.label,
                codecs: track.codecs || stats.currentCodecs,
                fps: track.frameRate,
                bitrate: track.bandwidth || stats.streamBandwidth,
                bandwidth: stats.estimatedBandwidth,
                stats: Object.assign({mediaBytesTransferred: stats.bytesDownloaded}, bridge.requests)
            };
        }

        function dispose() {
            engine = null;
            if (window.SABRPlayer) SABRPlayer.dispose().catch(console.warn);
        }

        return {
            qualityOptions, audioOptions, diagnostics, dispose, thumbnails,
            selectedQualityText: options => menus.selectedText(options),
            thumbnailSource: () => bridge.board ? '' : null,
            refresh: state => refresh(undefined, state)
        };
    }
    return {install, configure: settings => configure(settings)};
})();
