'use strict';

window.InvidiousVideoJS = {install: function (player, video_data, player_data, currentPlayerWork) {
    var menus = window.InvidiousStreamMenus;
    var dash = video_data.params.quality === 'dash';
    function componentMenus() { return video_data.params.quality !== 'dash' || video_data.params.listen; }
    if (!componentMenus()) {
        menus.initializeQualitySelection(player, function () { return video_data.params; });
        menus.initializeAudioSelection(player, function () { return video_data.params; });
    }
    if (dash) player.reloadSourceOnError({errorInterval: 10});

    function componentOptions(name, mobile) {
        var component = player.getChild('controlBar').getChild(name);
        if (!component || !component.items) return [];
        var quality = name === 'qualitySelector';
        return component.items.map(function (item) {
            var label = item.options_.label;
            var description = quality && !mobile ? menus.sourceDescription(item.source) : {};
            return {
                label, primary: description.primary || label, secondary: description.secondary,
                selected: quality ? item.source.src === player.currentSource().src : item.selected(),
                select: function () {
                    if (!quality) return item.handleClick();
                    if (!mobile) return menus.selectFallbackSource(player, item);
                    if (item.source.src === player.currentSource().src) return;
                    // The mobile menu stays open. A delayed desktop pause on
                    // canplay would interrupt an immediate tap on Play.
                    var paused = player.paused();
                    if (player.hasStarted()) {
                        player.one('loadeddata', function () { player.hasStarted(true); player.userActive(true); });
                    }
                    item.handleClick();
                    if (paused) player.ready(function () { if (currentPlayerWork()) player.load(); });
                }
            };
        });
    }

    function diagnostics() {
        var source = player.currentSource() || {};
        var tech = player.tech({IWillNotUseThisInPlugins: true}), vhs = tech && tech.vhs;
        var stats = vhs && vhs.stats, media = vhs && vhs.playlists && vhs.playlists.media();
        var attrs = media && media.attributes || {}, id;
        if (!vhs && source.src) { try { id = new URL(source.src, location.href).searchParams.get('itag'); } catch (_) {} }
        if (media) id = attrs.NAME || (media.id && String(media.id));
        var format = (player_data.stats_formats || []).find(function (f) { return id != null && String(f.itag) === String(id); }) || {};
        var mode = video_data.params.listen ? 'audio-only' : /dash/i.test(source.type || '') ? 'DASH' : /mpegurl/i.test(source.type || '') ? 'HLS' : 'progressive';
        // Only use active playlist or exactly matched format metadata.
        var codecMatch = (format.mimeType || '').match(/codecs="([^"]+)"/);
        return {
            mode, version: videojs.VERSION, stats,
            quality: vhs ? (attrs.RESOLUTION ? attrs.RESOLUTION.width + ' × ' + attrs.RESOLUTION.height : format.height ? format.height + 'p' : null) : source.label,
            codecs: attrs.CODECS || (codecMatch && codecMatch[1]),
            fps: format.fps || attrs['FRAME-RATE'],
            bitrate: format.bitrate || attrs.BANDWIDTH,
            bandwidth: stats && stats.mediaBytesTransferred > 0 && stats.mediaTransferDuration > 0 ? stats.bandwidth : null
        };
    }

    // Setting a source again disposes Video.js's previous source handler and its
    // buffered media. load() alone can keep the old DASH segments around.
    var cancelBufferRefreshRestore;
    var automaticReloadTimer;
    function refresh(state) {
        var currentSource = player.currentSource();
        if (!currentSource || !currentSource.src) return;

        clearTimeout(automaticReloadTimer);
        if (cancelBufferRefreshRestore) cancelBufferRefreshRestore();

        var source = currentSource.src;
        var sources = player.currentSources().map(function (entry) {
            return Object.assign({}, entry, {selected: entry.src === source});
        });
        var position = state.position;
        var isLive = !!video_data.live_now || player.duration() === Infinity ||
            (player.liveTracker && player.liveTracker.isLive());
        var wasPlaying = state.resume;
        var hadStarted = player.hasStarted();
        var rate = player.playbackRate();
        var volume = player.volume();
        var muted = player.muted();
        var oldLevels = Array.from(player.qualityLevels ? player.qualityLevels() : []);
        var quality = oldLevels.length ? menus.qualitySelection(player) : null;
        var audio = Array.from(player.audioTracks()).find(function (track) { return track.enabled; });
        var selectedAudio = audio && {id: audio.id, label: audio.label, language: audio.language};
        if (selectedAudio) menus.preserveAudioSelection(player);
        var caption = Array.from(player.textTracks()).find(function (track) {
            return (track.kind === 'captions' || track.kind === 'subtitles') && track.mode === 'showing';
        });
        var selectedCaption = caption && {id: caption.id, label: caption.label, language: caption.language};
        var levels = player.qualityLevels ? player.qualityLevels() : null;
        var audioTracks = player.audioTracks();
        var textTracks = player.textTracks();
        var metadataLoaded = false;
        var qualityRestored = !quality;
        var audioRestored = !selectedAudio;
        var captionsRestored = !selectedCaption;
        var timeout;

        function matches(track, selected) {
            if (selected.id && track.id) return track.id === selected.id;
            return track.label === selected.label && track.language === selected.language;
        }

        function restoreQuality() {
            // Once restored, the shared selection state handles later renditions.
            // Metadata arriving late must not overwrite a newer manual/Auto choice.
            if (qualityRestored || !quality || !levels || !levels.length) return;
            if (menus.qualitySelection(player).revision !== quality.revision) {
                qualityRestored = true;
                return;
            }
            qualityRestored = menus.restoreQualitySelection(player, quality);
        }

        function restoreAudio() {
            if (audioRestored) return;
            if (menus.applyAudioPreference(player, video_data.params)) {
                audioRestored = true;
                return;
            }
            var replacement = Array.from(audioTracks).find(function (track) { return matches(track, selectedAudio); });
            if (!replacement) return;
            replacement.enabled = true;
            audioRestored = true;
        }

        function restoreCaptions() {
            if (captionsRestored) return;
            var replacement = Array.from(textTracks).find(function (track) { return matches(track, selectedCaption); });
            if (!replacement) return;
            replacement.mode = 'showing';
            captionsRestored = true;
        }

        function cleanup() {
            player.off('loadedmetadata', onMetadata);
            player.off('error', cleanup);
            player.off('dispose', cleanup);
            if (levels) levels.off('addqualitylevel', onQualityLevel);
            audioTracks.off('addtrack', onAudioTrack);
            textTracks.off('addtrack', onTextTrack);
            clearTimeout(timeout);
            if (cancelBufferRefreshRestore === cleanup) cancelBufferRefreshRestore = null;
        }

        function finish() {
            if (metadataLoaded && qualityRestored && audioRestored && captionsRestored) cleanup();
        }

        function onQualityLevel() { restoreQuality(); finish(); }
        function onAudioTrack() { restoreAudio(); finish(); }
        function onTextTrack() { restoreCaptions(); finish(); }
        function onMetadata() {
            metadataLoaded = true;
            if (hadStarted) player.hasStarted(true);
            var seekable = player.seekable();
            if (isLive && player.liveTracker && seekable.length && Number.isFinite(seekable.end(seekable.length - 1))) {
                player.liveTracker.seekToLiveEdge();
            } else if (!isLive && Number.isFinite(position) && position >= 0) {
                var duration = player.duration();
                player.currentTime(Number.isFinite(duration) ? Math.min(position, Math.max(0, duration - 0.25)) : position);
            }
            player.playbackRate(rate);
            player.volume(volume);
            player.muted(muted);
            restoreQuality();
            restoreAudio();
            restoreCaptions();
            if (!selectedCaption) Array.from(textTracks).forEach(function (track) {
                if (track.kind === 'captions' || track.kind === 'subtitles') track.mode = 'disabled';
            });
            if (!wasPlaying) player.pause();
            finish();
        }

        cancelBufferRefreshRestore = cleanup;
        player.on('loadedmetadata', onMetadata);
        player.on('error', cleanup);
        player.on('dispose', cleanup);
        if (levels) levels.on('addqualitylevel', onQualityLevel);
        audioTracks.on('addtrack', onAudioTrack);
        textTracks.on('addtrack', onTextTrack);
        timeout = setTimeout(cleanup, 15000);

        player.error(null);
        player.src(sources);
        if (wasPlaying) {
            var attempt = player.play();
            if (attempt) attempt.catch(function () {});
        } else {
            // Explicitly start loading when preload="none" and playback is paused.
            player.ready(function () { if (currentPlayerWork()) player.load(); });
        }
    }

    function suspend() {
        clearTimeout(automaticReloadTimer);
        if (cancelBufferRefreshRestore) cancelBufferRefreshRestore();
    }

    function recover() {
        var localNotDisabled = (
            !player.currentSrc().includes('local=true') && !video_data.local_disabled
        );
        var reloadMakesSense = (
            player.error().code === MediaError.MEDIA_ERR_NETWORK ||
            player.error().code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED
        );

        if (localNotDisabled) {
            // add local=true to all current sources
            player.src(player.currentSources().map(function (source) {
                source.src += '&local=true';
                return source;
            }));
        } else if (reloadMakesSense) {
            automaticReloadTimer = setTimeout(function () {
                automaticReloadTimer = null;
                if (!currentPlayerWork()) return;
                console.warn('An error occurred in the player, reloading...');

                // After load() all parameters are reset. Save them
                var currentTime = player.currentTime();
                var playbackRate = player.playbackRate();
                var paused = player.paused();

                player.load();

                if (currentTime > 0.5) currentTime -= 0.5;

                player.currentTime(currentTime);
                player.playbackRate(playbackRate);
                if (!paused) player.play();
            }, 5000);
        }
    }

    return {
        qualityOptions: mobile => componentMenus() ? componentOptions('qualitySelector', mobile) : menus.classic.qualityOptions(player),
        audioOptions: mobile => componentMenus() ? componentOptions('audioTrackButton', mobile) : menus.classic.audioOptions(player),
        selectedQualityText: options => componentMenus() ? menus.selectedText(options) || player.currentSource().label : menus.classic.selectedQualityText(player),
        thumbnailSource: () => location.origin + '/api/v1/storyboards/' + video_data.id + '?height=90',
        diagnostics, refresh, suspend, dispose: suspend,
        recover: dash ? null : recover
    };
}};
