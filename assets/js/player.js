'use strict';
(function () {
    var configNode = document.getElementById('player_data'), mediaNode = document.getElementById('player');
    if (!configNode || !mediaNode || configNode.dataset.playerInitialized) return;
    configNode.dataset.playerInitialized = 'true';
var player_data = window.player_data = JSON.parse(configNode.textContent);
var seekSeconds = window.seekSeconds = [5, 10, 20, 30].indexOf(player_data.seek_seconds) !== -1 ? player_data.seek_seconds : 10;
var video_data = window.video_data = JSON.parse(document.getElementById('video_data').textContent);
// Native fragments remain in the no-JavaScript HTML. With the boundary owner
// available, it also needs to support previews outside an existing clip range.
if (video_data.clip && typeof window.InvidiousClipPlayer === 'function') {
    document.querySelectorAll('#player source[src]').forEach(function (source) {
        source.setAttribute('src',source.getAttribute('src').replace(/#t=[^#]*$/,''));
    });
}
var spoilerVideo = document.getElementById('player');
var spoilerOriginalPoster = spoilerVideo.dataset.spoilerPoster;
var spoilerChannel = spoilerVideo.dataset.spoilerChannel;
var spoilerPublished = spoilerVideo.dataset.spoilerPublished ? Number(spoilerVideo.dataset.spoilerPublished) : NaN;
if (window.InvidiousSpoilers) {
    window.InvidiousSpoilers.player(player_data, spoilerVideo.dataset.spoilerChannel,
        spoilerVideo.dataset.spoilerPublished ? Number(spoilerVideo.dataset.spoilerPublished) : NaN);
    if (player_data.spoiler_thumbnail_hidden) spoilerVideo.removeAttribute('poster');
}
const CONFIG = JSON.parse(document.getElementById('config').textContent);

var options = {
    liveui: true,
    playbackRates: [0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0],
    fontPercent: [0.5, 0.75, 1.25, 1.5, 1.75, 2, 3, 4],
    windowOpacity: ['0', '0.5', '1'],
    textOpacity: ['0.5', '1'],
    persistTextTrackSettings: false,
    controlBar: {
        children: [
            'playToggle',
            'volumePanel',
            'currentTimeDisplay',
            'timeDivider',
            'durationDisplay',
            'progressControl',
            'Spacer',
            ...(player_data.use_sabr || (video_data.params.quality === 'dash' && !video_data.params.listen) ? [] : ['audioTrackButton','qualitySelector']),
            'playbackRateMenuButton',
            'seekToLive',
            'fullscreenToggle'
        ]
    },
    html5: {
        preloadTextTracks: false,
        vhs: {
            overrideNative: true
        }
    }
};

// Shaka exposes a safe seek range even on broadcasts shorter than the
// default 30-second Video.js tracking threshold.
if (player_data.use_sabr) options.liveTracker = {trackingThreshold: 1, liveTolerance: 5};

if (player_data.aspect_ratio) {
    options.aspectRatio = player_data.aspect_ratio;
}

var embed_url = new URL(location);
embed_url.searchParams.delete('v');
var short_url = location.origin + '/' + video_data.id + embed_url.search;
embed_url = location.origin + '/embed/' + video_data.id + embed_url.search;

var save_player_pos_key = 'save_player_pos';
var completed_videos_key = 'completed_videos';
function clip_editing() { return !!(document.body && document.body.dataset.clipEditing === 'true'); }

videojs.Vhs.xhr.beforeRequest = function(options) {
    // set local if requested not videoplayback
    if (!options.uri.includes('videoplayback')) {
        if (!options.uri.includes('local=true'))
            options.uri += (options.uri.includes('?') ? '&' : '?') + 'local=true';
    }
    return options;
};

// Buffer limits
if (CONFIG.videojs.goal_buffer_length) {
    videojs.Vhs.GOAL_BUFFER_LENGTH = CONFIG.videojs.goal_buffer_length;
}
if (CONFIG.videojs.max_goal_buffer_length) {
    videojs.Vhs.MAX_GOAL_BUFFER_LENGTH = CONFIG.videojs.max_goal_buffer_length;
}

var player = window.player = videojs('player', options);
if (player_data.use_sabr) window.InvidiousShaka.install(player, video_data, player_data);
var playerWorkLife = new AbortController(), playerWorkActive = true, playerWorkEpoch = 0, playerAutoplayTimer;
function playerAvailable() { return !player.isDisposed() && !!player.el() && player.el().isConnected && window.InvidiousStorage.isCurrent(); }
function currentPlayerWork() { return playerWorkActive && playerAvailable(); }
function suspendPlayerWork(retiring) {
    playerWorkActive = false; playerWorkEpoch++;
    clearTimeout(automaticReloadTimer); clearTimeout(playerAutoplayTimer);
    if (cancelBufferRefreshRestore) cancelBufferRefreshRestore();
    if (speedRequest) speedRequest.abort();
    speedRequest = null; pendingSpeed = undefined;
    if (retiring !== true && playerAvailable()) player.pause();
}
window.addEventListener('pagehide',suspendPlayerWork,{signal:playerWorkLife.signal});
window.addEventListener('pageshow',function () { playerWorkActive = playerAvailable(); },{signal:playerWorkLife.signal});
window.addEventListener('browserprofilechange',suspendPlayerWork,{signal:playerWorkLife.signal});
player.one('dispose',function () {
    suspendPlayerWork(true); playerWorkLife.abort();
    if (window.InvidiousVerification && InvidiousVerification.dispose) InvidiousVerification.dispose();
});
if (!video_data.params.listen && video_data.params.quality === 'dash') {
    InvidiousStreamMenus.initializeQualitySelection(player, function () { return video_data.params; });
    InvidiousStreamMenus.initializeAudioSelection(player, function () { return video_data.params; });
}
if (video_data.params.controls) player.addClass('vjs-buffer-refreshable');

// Setting a source again disposes Video.js's previous source handler and its
// buffered media. load() alone can keep the old DASH segments around.
var cancelBufferRefreshRestore;
var automaticReloadTimer;
player.refreshBuffer = function () {
    if (!currentPlayerWork()) return;
    if (player_data.use_sabr) return player.shaka.refresh();
    var currentSource = player.currentSource();
    if (!currentSource || !currentSource.src) return;

    clearTimeout(automaticReloadTimer);
    if (cancelBufferRefreshRestore) cancelBufferRefreshRestore();

    var source = currentSource.src;
    var sources = player.currentSources().map(function (entry) {
        return Object.assign({}, entry, {selected: entry.src === source});
    });
    var position = player.currentTime();
    var isLive = !!video_data.live_now || player.duration() === Infinity ||
        (player.liveTracker && player.liveTracker.isLive());
    var wasPlaying = !player.paused() || !!player.error();
    var hadStarted = player.hasStarted();
    var rate = player.playbackRate();
    var volume = player.volume();
    var muted = player.muted();
    var oldLevels = Array.from(player.qualityLevels ? player.qualityLevels() : []);
    var quality = oldLevels.length ? InvidiousStreamMenus.qualitySelection(player) : null;
    var audio = Array.from(player.audioTracks()).find(function (track) { return track.enabled; });
    var selectedAudio = audio && {id: audio.id, label: audio.label, language: audio.language};
    if (selectedAudio) InvidiousStreamMenus.preserveAudioSelection(player);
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
        if (InvidiousStreamMenus.qualitySelection(player).revision !== quality.revision) {
            qualityRestored = true;
            return;
        }
        qualityRestored = InvidiousStreamMenus.restoreQualitySelection(player, quality);
    }

    function restoreAudio() {
        if (audioRestored) return;
        if (InvidiousStreamMenus.applyAudioPreference(player, video_data.params)) {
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
};

var refreshButton = new (videojs.getComponent('Button'))(player);
refreshButton.addClass('vjs-refresh-buffer');
refreshButton.controlText(player_data.refresh_buffer);
refreshButton.on('click', player.refreshBuffer);
var controlBar = player.getChild('controlBar');
controlBar.getChild('seekToLive').on('click', function () {
    if (player.paused()) player.play();
});
controlBar.addChild(refreshButton, {}, controlBar.children().indexOf(controlBar.getChild('Spacer')) + 1);

player.on('error', function () {
    if (!currentPlayerWork()) return;
    if (window.InvidiousVerification) window.InvidiousVerification.check();
    if (player_data.use_sabr || video_data.params.quality === 'dash') return;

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
});

if (video_data.params.quality === 'dash') {
    player.reloadSourceOnError({
        errorInterval: 10
    });
}

/**
 * Function for add time argument to url
 *
 * @param {String} url
 * @param {String} [base]
 * @param {'t' | 'start'} param
 * @returns {URL} urlWithTimeArg
 */
function addCurrentTimeToURL(url, base, param = 't') {
    var urlUsed = new URL(url, base);
    urlUsed.searchParams.delete('start');
    var currentTime = Math.ceil(player.currentTime());
    if (currentTime > 0)
        urlUsed.searchParams.set(param, currentTime);
    else if (urlUsed.searchParams.has('t'))
        urlUsed.searchParams.delete('t');
    return urlUsed;
}

/**
 * Global variable to save the last timestamp (in full seconds) at which the external
 * links were updated by the 'timeupdate' callback below.
 *
 * It is initialized to 5s so that the video will always restart from the beginning
 * if the user hasn't really started watching before switching to the other website.
 */
var timeupdate_last_ts = 5;

/**
 * Callback that updates the timestamp on all external links
 */
player.on('timeupdate', function () {
    // Only update once every second
    let current_ts = Math.floor(player.currentTime());
    if (current_ts != timeupdate_last_ts) timeupdate_last_ts = current_ts;
    else return;

    // YouTube links

    if (!video_data.live_now) {
        let elem_yt_watch = document.getElementById('link-yt-watch');
        if (elem_yt_watch) {
            let base_url_yt_watch = elem_yt_watch.getAttribute('data-base-url');
            elem_yt_watch.href = addCurrentTimeToURL(base_url_yt_watch);
        }

        let elem_yt_embed = document.getElementById('link-yt-embed');
        if (elem_yt_embed) {
            let base_url_yt_embed = elem_yt_embed.getAttribute('data-base-url');
            elem_yt_embed.href = addCurrentTimeToURL(base_url_yt_embed, undefined, 'start');
        }
    }

    // Invidious links

    let domain = window.location.origin;

    let elem_iv_embed = document.getElementById('link-iv-embed');
    if (elem_iv_embed) {
        let base_url_iv_embed = elem_iv_embed.getAttribute('data-base-url');
        elem_iv_embed.href = addCurrentTimeToURL(base_url_iv_embed, domain);
    }

    let elem_iv_other = document.getElementById('link-iv-other');
    if (elem_iv_other) {
        let base_url_iv_other = elem_iv_other.getAttribute('data-base-url');
        elem_iv_other.href = addCurrentTimeToURL(base_url_iv_other, domain);
    }

    let elem_iv_listen = document.getElementById('link-iv-listen');
    if (elem_iv_listen) {
        let base_url_iv_listen = elem_iv_listen.getAttribute('data-base-url');
        elem_iv_listen.href = video_data.clip && video_data.clip.url ? base_url_iv_listen : addCurrentTimeToURL(base_url_iv_listen, domain);
    }
});


var shareOptions = window.shareOptions = {
    socials: ['fbFeed', 'tw', 'reddit', 'email'],

    get url() {
        return video_data.clip && video_data.clip.url ? location.origin + video_data.clip.url : addCurrentTimeToURL(short_url);
    },
    title: player_data.title,
    description: player_data.description,
    image: player_data.thumbnail,
    get embedCode() {
        if (video_data.clip) return "";
        // Single quotes inside here required. HTML inserted as is into value attribute of input
        return "<iframe id='ivplayer' width='640' height='360' src='" +
            addCurrentTimeToURL(embed_url) + "' style='border:none;'></iframe>";
    }
};

if (location.pathname.startsWith('/embed/')) {
    var overlay_content = '<h1 data-dearrow-row><a rel="noopener noreferrer" target="_blank" href="' + location.origin + '/watch?v=' + video_data.id + '">' + player_data.spoiler_overlay + '</a></h1>';
    player.overlay({
        overlays: [
            { start: 'loadstart', content: overlay_content, end: 'playing', align: 'top'},
            { start: 'pause',     content: overlay_content, end: 'playing', align: 'top'}
        ]
    });
}

// Use the primary input rather than TouchEvent support (also exposed on desktops).
function isMobile() {
    return window.matchMedia('(pointer: coarse)').matches;
}
// The plugin's override bypasses its UA gate after our primary-pointer check.
if (isMobile()) player.mobileUi({ forceForTesting: true, fullscreen: { enterOnRotate: false, exitOnRotate: false }, touchControls: { seekSeconds: seekSeconds } });

// Enable VR video support
if (!video_data.params.listen && video_data.vr && video_data.params.vr_mode) {
    player.crossOrigin('anonymous');
    switch (video_data.projection_type) {
        case 'EQUIRECTANGULAR':
            player.vr({projection: 'equirectangular'});
        default: // Should only be 'MESH' but we'll use this as a fallback.
            player.vr({projection: 'EAC'});
    }
}

// Add markers
if (!video_data.clip && (video_data.params.video_start > 0 || video_data.params.video_end > 0)) {
    var markers = [{ time: video_data.params.video_start, text: 'Start' }];

    if (video_data.params.video_end < 0) {
        markers.push({ time: video_data.length_seconds - 0.5, text: 'End' });
    } else {
        markers.push({ time: video_data.params.video_end, text: 'End' });
    }

    player.markers({
        onMarkerReached: function (marker) {
            if (!clip_editing() && marker.text === 'End')
                player.loop() ? player.markers.prev('Start') : player.pause();
        },
        markers: markers
    });

    player.currentTime(video_data.params.video_start);
}

if (video_data.clip) {
    window.InvidiousClipPlayer(player, video_data.clip, player_data.clip_unavailable);
    player.markers({markers: [
        {time: video_data.clip.startTime, text: 'Start'},
        {time: video_data.clip.endTime, text: 'End'}
    ]});
}

// Device settings belong to this browser profile; account preferences remain synced.
var browserStorage = window.InvidiousStorage;
var volumeStorageKey = 'invidious_player_volume';
var initialVolume = 1;
if (!isMobile()) {
    var savedVolume = helpers.storage.get(volumeStorageKey);
    if (typeof savedVolume === 'number') initialVolume = savedVolume;
}
player.volume(initialVolume);
player.playbackRate(video_data.params.speed);

var preferenceStatus;
function storageStatus() {
    if (!preferenceStatus) {
        preferenceStatus = document.createElement('p');
        preferenceStatus.className = 'browser-save-status';
        preferenceStatus.setAttribute('role', 'status');
        player.el().insertAdjacentElement('afterend', preferenceStatus);
    }
    return preferenceStatus;
}

// Composite all caption backgrounds together so overlapping line fragments
// retain one opacity, independently of text and the caption window.
(function () {
    var display = player.getChild('textTrackDisplay');
    if (!display) return;
    var root = display.el(), update = display.updateDisplay, clear = display.clearDisplay;
    var backgrounds = document.createElement('div');
    backgrounds.className = 'invidious-caption-backgrounds';
    backgrounds.setAttribute('aria-hidden', 'true');
    root.classList.add('invidious-caption-composited');

    function drawBackgrounds() {
        if (player.isDisposed() || !root.isConnected) return;
        var settings = player.getChild('textTrackSettings');
        if (!settings) return;
        var values = settings.getValues(), origin = root.getBoundingClientRect(), boxes = [];
        root.querySelectorAll('.vjs-text-track-cue > div').forEach(function (text) {
            var radius = getComputedStyle(text).borderRadius;
            Array.from(text.getClientRects()).forEach(function (rect) {
                if (rect.width && rect.height) boxes.push({
                    left: rect.left - origin.left, top: rect.top - origin.top,
                    width: rect.width, height: rect.height, radius: radius
                });
            });
        });
        var fragments = document.createDocumentFragment();
        boxes.forEach(function (box) {
            var fragment = document.createElement('div');
            fragment.style.left = box.left + 'px'; fragment.style.top = box.top + 'px';
            fragment.style.width = box.width + 'px'; fragment.style.height = box.height + 'px';
            fragment.style.borderRadius = box.radius;
            fragments.appendChild(fragment);
        });
        backgrounds.style.color = values.backgroundColor || '#000';
        backgrounds.style.opacity = values.backgroundOpacity === undefined ? '1' : values.backgroundOpacity;
        backgrounds.replaceChildren(fragments);
        root.prepend(backgrounds);
    }

    display.clearDisplay = function () {
        backgrounds.replaceChildren();
        return clear.apply(this, arguments);
    };
    display.updateDisplay = function () {
        var result = update.apply(this, arguments);
        drawBackgrounds();
        return result;
    };
    // The display also changes height when the playback controls fade away.
    var resize = window.ResizeObserver ? new ResizeObserver(drawBackgrounds) : null;
    if (resize) resize.observe(root);
    if (document.fonts) document.fonts.addEventListener('loadingdone', drawBackgrounds);
    player.one('dispose', function () {
        if (resize) resize.disconnect();
        if (document.fonts) document.fonts.removeEventListener('loadingdone', drawBackgrounds);
        display.updateDisplay = update; display.clearDisplay = clear;
        backgrounds.remove(); root.classList.remove('invidious-caption-composited');
    });
})();

var captionSettings = player.getChild('textTrackSettings');
if (captionSettings) {
    captionSettings.setValues(helpers.storage.get('caption_settings') || {});
    captionSettings.updateDisplay();
    captionSettings.saveSettings = function () {
        if (!currentPlayerWork()) return;
        browserStorage.report(helpers.storage.set('caption_settings', this.getValues()), storageStatus());
    };
}

var lastPlaybackRate = video_data.params.speed;
var pendingSpeed, speedSaving = false, speedRequest;
function saveAccountSpeed() {
    if (speedSaving || pendingSpeed === undefined || !currentPlayerWork()) return;
    var speed = pendingSpeed;
    pendingSpeed = undefined;
    speedSaving = true;
    var generation = playerWorkEpoch, request = speedRequest = new AbortController();
    function current() { return currentPlayerWork() && generation === playerWorkEpoch && !request.signal.aborted; }
    fetch('/api/v1/auth/csrf', {credentials: 'same-origin',signal:request.signal}).then(function (response) {
        if (!current()) throw new Error();
        if (!browserStorage.checkResponse(response)) throw new Error();
        if (!response.ok) throw new Error();
        return response.json();
    }).then(function (data) {
        if (!current()) throw new Error();
        return fetch('/api/v1/auth/preferences', {method: 'PATCH', credentials: 'same-origin',
            signal:request.signal,
            headers: {'Content-Type': 'application/json', 'X-CSRF-Token': data.csrfToken},
            body: JSON.stringify({speed: speed})});
    }).then(function (response) {
        if (current() && browserStorage.checkResponse(response)) browserStorage.report(response.ok, storageStatus());
    }).catch(function () {
        if (current()) browserStorage.report(false, storageStatus());
    }).then(function () { speedSaving = false; if (speedRequest === request) speedRequest = null; if (current()) saveAccountSpeed(); });
}
player.on('ratechange', function () {
    if (!currentPlayerWork()) return;
    // Native source loading briefly resets rate to 1. The source selector
    // restores the existing rate; those intermediate events are not user edits.
    if (window.InvidiousStreamMenus && InvidiousStreamMenus.fallbackSelectionActive && InvidiousStreamMenus.fallbackSelectionActive(player)) return;
    var speed = player.playbackRate();
    if (speed === lastPlaybackRate || !browserStorage.isCurrent()) return;
    lastPlaybackRate = speed;
    video_data.params.speed = speed;
    if (browserStorage.scope === 'guest') browserStorage.report(browserStorage.guestSpeed(speed, video_data.preferences), storageStatus());
    else { pendingSpeed = speed; saveAccountSpeed(); }
});

var lastPlayerVolume = initialVolume;
player.on('volumechange', function () {
    if (isMobile() || !currentPlayerWork()) return;
    var volume = player.volume();
    // Muting also emits volumechange; it must not overwrite another tab's level.
    if (volume === lastPlayerVolume) return;
    lastPlayerVolume = volume;
    browserStorage.report(helpers.storage.set(volumeStorageKey, volume), storageStatus());
});

player.on('waiting', function () {
    if (player.playbackRate() > 1 && player.liveTracker.isLive() && player.liveTracker.atLiveEdge()) {
        console.info('Player has caught up to source, resetting playbackRate');
        player.playbackRate(1);
    }
});

if (video_data.premiere_timestamp && Math.round(new Date() / 1000) < video_data.premiere_timestamp) {
    player.getChild('bigPlayButton').hide();
}

if (!video_data.clip && !video_data.skip_playback_position && video_data.params.save_player_pos) {
    const url = new URL(location);
    const hasTimeParam = url.searchParams.has('t') || url.searchParams.has('start') || url.searchParams.has('time_continue');
    const rememberedTime = video_data.playback_sync ? (video_data.playback_position || 0) : get_video_time();
    let lastUpdated = 0;
    let lastAttemptAt = 0;
    let lastAttemptPosition;
    let acknowledged;
    let inFlight = false;
    let pending = false;
    let started = false;

    if (!hasTimeParam) {
        set_seconds_after_start(video_data.length_seconds > 0 && rememberedTime >= video_data.length_seconds ? 0 : rememberedTime);
    }

    // Startup seeks, pauses and source changes must not overwrite account progress.
    player.on('playing', function () { if (!clip_editing()) started = true; });

    function currentPosition() {
        if (clip_editing() || !playerAvailable()) return undefined;
        const raw = player.currentTime();
        if (!isFinite(raw) || raw < 0) return undefined;
        return player.ended() ? null : Math.floor(raw);
    }

    function flushPosition(useBeacon) {
        if (!started || clip_editing() || !playerAvailable() || !useBeacon && !currentPlayerWork()) return;
        const position = currentPosition();
        if (position === undefined || (position === acknowledged && !inFlight)) return;
        // Background delivery must still run if a normal request is in flight.
        if (useBeacon) {
            send_playback_position(position === null ? 'clear_progress' : 'set_progress',
                position === null ? undefined : position, true);
            return;
        }
        if (inFlight) { pending = true; return; }
        inFlight = true;
        lastAttemptAt = Date.now();
        lastAttemptPosition = position;
        const generation = playerWorkEpoch;
        send_playback_position(position === null ? 'clear_progress' : 'set_progress',
            position === null ? undefined : position, false, function (success) {
                inFlight = false;
                if (!currentPlayerWork() || generation !== playerWorkEpoch) { pending = false; return; }
                if (success) acknowledged = position;
                const followUp = pending;
                pending = false;
                // Retry failures at the next save opportunity, not in a tight loop.
                if (followUp && (success || (position !== null && currentPosition() === null))) flushPosition(false);
            });
    }

    player.on('timeupdate', function () {
        if (!started || clip_editing() || !currentPlayerWork()) return;
        const position = currentPosition();
        if (video_data.playback_sync) {
            if ((position === null && lastAttemptPosition !== null) || Date.now() - lastAttemptAt >= 15000) flushPosition(false);
        } else if (position != null && lastUpdated !== position) {
            save_video_time(position);
            lastUpdated = position;
        }
    });

    if (video_data.playback_sync) {
        player.on('pause', function () { flushPosition(false); });
        player.on('seeked', function () { flushPosition(false); });
        player.on('ended', function () { flushPosition(false); });
        window.addEventListener('pagehide', function () { flushPosition(true); },{signal:playerWorkLife.signal});
        document.addEventListener('visibilitychange', function () {
            if (document.visibilityState === 'hidden') flushPosition(true);
            else flushPosition(false);
        },{signal:playerWorkLife.signal});
        window.addEventListener('online', function () { flushPosition(false); },{signal:playerWorkLife.signal});
    } else {
        player.on('ended', function () {
            if (!started || clip_editing() || !currentPlayerWork()) return;
            clear_video_time();
            lastUpdated = 0;
        });
    }
}
else if (!video_data.clip && !video_data.skip_playback_position) remove_all_video_times();

if (!video_data.clip && !video_data.live_now && !(video_data.params.video_end > 0) &&
        (video_data.record_completion || (browserStorage.scope === 'guest' && video_data.params.save_player_pos))) {
    let started = false;
    let reached = false;
    let acknowledged = false;
    let inFlight = false;
    let backgroundSent = false;
    let retryAt = 0;

    function flushCompletion(useBeacon) {
        if (!reached || acknowledged || retryAt === Infinity || clip_editing() || !playerAvailable() || (!useBeacon && !currentPlayerWork())) return;
        if (useBeacon && video_data.record_completion) {
            if (backgroundSent) return;
            backgroundSent = true;
            send_playback_position('complete_progress', undefined, true);
            return;
        }
        if (inFlight || Date.now() < retryAt) return;
        retryAt = Date.now() + 15000;

        if (!video_data.record_completion) {
            const completed = helpers.storage.get(completed_videos_key) || {};
            delete completed[video_data.id];
            completed[video_data.id] = true;
            acknowledged = helpers.storage.set(completed_videos_key, completed);
            browserStorage.report(acknowledged, storageStatus());
            if (acknowledged) document.dispatchEvent(new Event('iv:library-change'));
            return;
        }

        inFlight = true;
        const generation = playerWorkEpoch;
        send_playback_position('complete_progress', undefined, false, function (success, status) {
            inFlight = false;
            if (!currentPlayerWork() || generation !== playerWorkEpoch) return;
            if (success) {
                acknowledged = true;
                document.dispatchEvent(new Event('iv:library-change'));
            } else if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
                retryAt = Infinity;
            }
        });
    }

    function checkCompletion() {
        if (!started || clip_editing() || !currentPlayerWork()) return;
        if (!reached) {
            if (player.seeking() || (player.paused() && !player.ended()) || (player.liveTracker && player.liveTracker.isLive())) return;
            const duration = player.duration();
            const position = player.currentTime();
            if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(position) || position < duration * 0.95) return;
            reached = true;
        }
        flushCompletion(false);
    }

    player.on('playing', function () {
        if (clip_editing()) return;
        started = true;
        checkCompletion();
    });
    player.on('timeupdate', checkCompletion);
    player.on('ended', checkCompletion);
    window.addEventListener('pagehide', function () { flushCompletion(true); }, {signal:playerWorkLife.signal});
    document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'hidden') flushCompletion(true);
        else {
            backgroundSent = false;
            flushCompletion(false);
        }
    }, {signal:playerWorkLife.signal});
    window.addEventListener('pageshow', function () { backgroundSent = false; }, {signal:playerWorkLife.signal});
    window.addEventListener('online', function () { flushCompletion(false); }, {signal:playerWorkLife.signal});
}

if (!player_data.use_sabr && video_data.params.autoplay) {
    var bpb = player.getChild('bigPlayButton');
    bpb.hide();

    player.ready(function () {
        playerAutoplayTimer = setTimeout(function () {
            if (!currentPlayerWork()) return;
            var promise = player.play();

            if (promise !== undefined) {
                promise.then(function () {
                }).catch(function (error) {
                    if (currentPlayerWork()) bpb.show();
                });
            }
        },1);
    });
}

var videoThumbnailsInitialized = false;
function enableVideoThumbnails() {
    if (player_data.spoiler_thumbnail_hidden || player.isDisposed()) return;
    if (player_data.use_sabr && !player.shaka.board) return;
    if (videoThumbnailsInitialized) {
        if (player.vttThumbnails.vttData && !player.vttThumbnails.thumbnailHolder) player.vttThumbnails.setupThumbnailElement();
        return;
    }
    videoThumbnailsInitialized = true;
    player.vttThumbnails({
        src: player_data.use_sabr ? '' : location.origin + '/api/v1/storyboards/' + video_data.id + '?height=90',
        showTimestamp: true
    });
    // The vendor installs its instance in a ready callback. Guard that instance,
    // after its callback, rather than attaching fields to the plugin function.
    player.ready(function () {
        var thumbnails = player.vttThumbnails, setupThumbnails = thumbnails.setupThumbnailElement;
        if (typeof setupThumbnails !== 'function') return;
        // Its VTT read has no cancellation API. A late response can populate
        // the cache but must not reinstall hidden hover images.
        thumbnails.setupThumbnailElement = function () {
            if (!player_data.spoiler_thumbnail_hidden && !player.isDisposed()) return setupThumbnails.apply(this,arguments);
        };
        if (player_data.use_sabr) player.shaka.thumbnails(thumbnails);
        if (player_data.spoiler_thumbnail_hidden) disableVideoThumbnails();
    });
}
function disableVideoThumbnails() {
    if (!videoThumbnailsInitialized || !player.vttThumbnails.detach) return;
    var data = player.vttThumbnails.vttData;
    player.vttThumbnails.detach();
    // Keep the page-local VTT data across suspension and resumption.
    if (data) player.vttThumbnails.vttData = data;
}
if (!player_data.spoiler_thumbnail_hidden) enableVideoThumbnails();
if (window.InvidiousSpoilers && InvidiousSpoilers.bindPlayer) {
    InvidiousSpoilers.bindPlayer(function (hidden) {
        if (player.isDisposed()) return;
        player_data.spoiler_thumbnail_hidden = hidden;
        player_data.thumbnail = hidden ? '' : spoilerOriginalPoster;
        if (window.shareOptions) shareOptions.image = player_data.thumbnail;
        if (player.poster() !== player_data.thumbnail) player.poster(player_data.thumbnail);
        player.el().classList.toggle('spoiler-thumbnails-hidden',hidden);
        if (hidden) disableVideoThumbnails();
        else enableVideoThumbnails();
    });
}

// Enable annotations
if (!video_data.params.listen && video_data.params.annotations) {
    addEventListener('load', function (e) {
        addEventListener('__ar_annotation_click', function (e) {
            if (!currentPlayerWork()) return;
            const url = e.detail.url,
                  target = e.detail.target,
                  seconds = e.detail.seconds;
            var path = new URL(url);

            if (path.href.startsWith('https://www.youtube.com/watch?') && seconds) {
                path.search += '&t=' + seconds;
            }

            path = path.pathname + path.search;

            if (target === 'current') {
                location.href = path;
            } else if (target === 'new') {
                open(path, '_blank', 'noopener,noreferrer');
            }
        },{signal:playerWorkLife.signal});

        var annotationGeneration = playerWorkEpoch;
        helpers.xhr('GET', '/api/v1/annotations/' + video_data.id, {
            responseType: 'text',
            timeout: 60000
        }, {
            on200: function (response) {
                if (!currentPlayerWork() || annotationGeneration !== playerWorkEpoch) return;
                var video_container = document.getElementById('player');
                videojs.registerPlugin('youtubeAnnotationsPlugin', youtubeAnnotationsPlugin);
                if (player.paused()) {
                    player.one('play', function (event) {
                        if (!currentPlayerWork() || annotationGeneration !== playerWorkEpoch) return;
                        player.youtubeAnnotationsPlugin({ annotationXml: response, videoContainer: video_container });
                    });
                } else {
                    player.youtubeAnnotationsPlugin({ annotationXml: response, videoContainer: video_container });
                }
            }
        });

    },{once:true,signal:playerWorkLife.signal});
}

function change_volume(delta) {
    if (isMobile()) return;
    const curVolume = player.volume();
    let newVolume = curVolume + delta;
    newVolume = helpers.clamp(newVolume, 0, 1);
    player.volume(newVolume);
}

function toggle_muted() {
    if (isMobile()) return;
    player.muted(!player.muted());
}

function skip_seconds(delta) {
    const duration = player.duration();
    const curTime = player.currentTime();
    let newTime = curTime + delta;
    newTime = helpers.clamp(newTime, 0, duration);
    player.currentTime(newTime);
}

function set_seconds_after_start(delta) {
    const start = video_data.params.video_start;
    player.currentTime(start + delta);
}

function save_video_time(seconds) {
    if (clip_editing()) return;
    const all_video_times = get_all_video_times();
    all_video_times[video_data.id] = seconds;
    browserStorage.report(helpers.storage.set(save_player_pos_key, all_video_times), storageStatus());
}

function playback_position_payload(position) {
    let payload = 'csrf_token=' + encodeURIComponent(video_data.csrf_token || '');
    if (position !== undefined)
        payload += '&position=' + encodeURIComponent(position);
    return payload;
}

function send_playback_position(action, position, useBeacon, done) {
    if (clip_editing() || !playerAvailable() || !useBeacon && !currentPlayerWork()) return;
    const url = '/watch_ajax?action=' + action + '&redirect=false&id=' + encodeURIComponent(video_data.id);
    const payload = playback_position_payload(position);

    if (useBeacon && navigator.sendBeacon) {
        const body = new Blob([payload], {type: 'application/x-www-form-urlencoded'});
        try {
            if (navigator.sendBeacon(url, body)) return;
        } catch (_) { /* Fall back when the browser rejects the beacon. */ }
    }
    if (useBeacon && window.fetch) {
        fetch(url, {
            method: 'POST', body: payload, keepalive: true,
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
        }).catch(function () {});
    } else {
        helpers.xhr('POST', url, {payload: payload}, {
            on200: function () { if (done) done(true); },
            onNon200: function (xhr) { if (done) done(false, xhr.status); },
            onError: function () { if (done) done(false); },
            onTimeout: function () { if (done) done(false); }
        });
    }
}

function save_server_video_time(seconds, useBeacon) {
    send_playback_position('set_progress', seconds, useBeacon);
}

function clear_server_video_time(useBeacon) {
    send_playback_position('clear_progress', undefined, useBeacon);
}

function get_video_time() {
    return get_all_video_times()[video_data.id] || 0;
}

function get_all_video_times() {
    return helpers.storage.get(save_player_pos_key) || {};
}

function clear_video_time() {
    const positions = get_all_video_times();
    if (positions[video_data.id] === undefined) return;
    delete positions[video_data.id];
    browserStorage.report(helpers.storage.set(save_player_pos_key, positions), storageStatus());
    document.dispatchEvent(new Event('iv:library-change'));
}

function remove_all_video_times() {
    helpers.storage.remove(save_player_pos_key);
    if (browserStorage.scope === 'guest' && !video_data.preferences.save_player_pos) {
        helpers.storage.remove(completed_videos_key);
    }
}

function set_time_percent(percent) {
    const duration = player.duration();
    const tracker = player.liveTracker;
    const newTime = tracker && tracker.isLive()
        ? tracker.seekableStart() + tracker.liveWindow() * (percent / 100)
        : duration * (percent / 100);
    player.currentTime(newTime);
}

function play()  { player.play(); }
function pause() { player.pause(); }
function stop()  { player.pause(); player.currentTime(0); }
function toggle_play() { player.paused() ? play() : pause(); }

const toggle_captions = (function () {
    let toggledTrack = null;
    function changed() { toggledTrack = null; }

    function bindChange(onOrOff) {
        player.textTracks()[onOrOff]('change',changed);
    }

    // Wrapper function to ignore our own emitted events and only listen
    // to events emitted by Video.js on click on the captions menu items.
    function setMode(track, mode) {
        bindChange('off');
        track.mode = mode;
        setTimeout(function () {
            if (currentPlayerWork()) bindChange('on');
        }, 0);
    }

    bindChange('on');
    return function () {
        if (toggledTrack !== null) {
            if (toggledTrack.mode !== 'showing') {
                setMode(toggledTrack, 'showing');
            } else {
                setMode(toggledTrack, 'disabled');
            }
            toggledTrack = null;
            return;
        }

        // Used as a fallback if no captions are currently active.
        // TODO: Make this more intelligent by e.g. relying on browser language.
        let fallbackCaptionsTrack = null;

        const tracks = player.textTracks();
        for (let i = 0; i < tracks.length; i++) {
            const track = tracks[i];
            if (track.kind !== 'captions') continue;

            if (fallbackCaptionsTrack === null) {
                fallbackCaptionsTrack = track;
            }
            if (track.mode === 'showing') {
                setMode(track, 'disabled');
                toggledTrack = track;
                return;
            }
        }

        // Fallback if no captions are currently active.
        if (fallbackCaptionsTrack !== null) {
            setMode(fallbackCaptionsTrack, 'showing');
            toggledTrack = fallbackCaptionsTrack;
        }
    };
})();

// For real-time updates to captions (if currently showing)
function update_captions() {
    if (captionSettings) captionSettings.saveSettings();
    if (document.body.querySelector('.vjs-text-track-cue')) {
        toggle_captions(); toggle_captions();
    }
}

function toggle_fullscreen() {
    // if fullscreen is handled by the browser
    if (document.fullscreenElement === document.querySelector('#player_html5_api')) {
        document.exitFullscreen();
        return;
    }
    // otherwise handle by videojs
    player.isFullscreen() ? player.exitFullscreen() : player.requestFullscreen();
}

function increase_playback_rate(steps) {
    const maxIndex = options.playbackRates.length - 1;
    const curIndex = options.playbackRates.indexOf(player.playbackRate());
    let newIndex = curIndex + steps;
    newIndex = helpers.clamp(newIndex, 0, maxIndex);
    player.playbackRate(options.playbackRates[newIndex]);
}

function increase_caption_size(steps) {
    const maxIndex = options.fontPercent.length - 1;
    const fontPercent = player.textTrackSettings.getValues().fontPercent || 1.25;
    const curIndex = options.fontPercent.indexOf(fontPercent);
    let newIndex = curIndex + steps;
    newIndex = helpers.clamp(newIndex, 0, maxIndex);
    player.textTrackSettings.setValues({ fontPercent: options.fontPercent[newIndex] });
    update_captions();
}

function toggle_caption_window() {
    const numOptions = options.windowOpacity.length;
    const windowOpacity = player.textTrackSettings.getValues().windowOpacity || '0';
    const curIndex = options.windowOpacity.indexOf(windowOpacity);
    const newIndex = (curIndex + 1) % numOptions;
    player.textTrackSettings.setValues({ windowOpacity: options.windowOpacity[newIndex] });
    update_captions();
}

function toggle_caption_opacity() {
    const numOptions = options.textOpacity.length;
    const textOpacity = player.textTrackSettings.getValues().textOpacity || '1';
    const curIndex = options.textOpacity.indexOf(textOpacity);
    const newIndex = (curIndex + 1) % numOptions;
    player.textTrackSettings.setValues({ textOpacity: options.textOpacity[newIndex] });
    update_captions();
}

addEventListener('keydown', function (e) {
    if (!currentPlayerWork()) return;
    // Keep page-wide playback shortcuts available without stealing keyboard
    // input from forms, links, player buttons, or open menus and dialogs.
    if (e.defaultPrevented || e.isComposing || e.target.isContentEditable ||
        e.target.closest('input, textarea, select, button, a, summary, [role="slider"], [role="menu"], dialog, [contenteditable="true"]') ||
        document.querySelector('dialog[open], .video-context[open], .vjs-menu-button-popup.vjs-menu-button-active')) return;
    let action = null;

    const code = e.keyCode;
    const decoratedKey =
        e.key
        + (e.altKey ? '+alt' : '')
        + (e.ctrlKey ? '+ctrl' : '')
        + (e.metaKey ? '+meta' : '')
        ;
    switch (decoratedKey) {
        case ' ':
        case 'k':
        case 'MediaPlayPause':
            action = toggle_play;
            break;

        case 'MediaPlay':  action = play; break;
        case 'MediaPause': action = pause; break;
        case 'MediaStop':  action = stop; break;

        case 'ArrowUp':
            action = change_volume.bind(this, 0.1);
            break;
        case 'ArrowDown':
            action = change_volume.bind(this, -0.1);
            break;

        case 'm':
            action = toggle_muted;
            break;

        case 'ArrowRight':
        case 'MediaFastForward':
            action = skip_seconds.bind(this, seekSeconds);
            break;
        case 'ArrowLeft':
        case 'MediaTrackPrevious':
            action = skip_seconds.bind(this, -seekSeconds);
            break;
        case 'l':
            action = skip_seconds.bind(this, seekSeconds);
            break;
        case 'j':
            action = skip_seconds.bind(this, -seekSeconds);
            break;

        case '0':
        case '1':
        case '2':
        case '3':
        case '4':
        case '5':
        case '6':
        case '7':
        case '8':
        case '9':
            // Ignore numpad numbers
            if (code > 57) break;

            const percent = (code - 48) * 10;
            action = set_time_percent.bind(this, percent);
            break;

        case 'c': action = toggle_captions; break;
        case 'f': action = toggle_fullscreen; break;

        case 'N':
        case 'MediaTrackNext':
            action = next_video;
            break;
        case 'P':
        case 'MediaTrackPrevious':
            // TODO: Add support to play back previous video.
            break;

        // TODO: More precise step. Now FPS is taken equal to 29.97
        // Common FPS: https://forum.videohelp.com/threads/81868#post323588
        // Possible solution is new HTMLVideoElement.requestVideoFrameCallback() https://wicg.github.io/video-rvfc/
        case ',': action = function () { pause(); skip_seconds(-1/29.97); }; break;
        case '.': action = function () { pause(); skip_seconds( 1/29.97); }; break;

        case '>': action = increase_playback_rate.bind(this, 1); break;
        case '<': action = increase_playback_rate.bind(this, -1); break;

        case '=': action = increase_caption_size.bind(this, 1); break;
        case '-': action = increase_caption_size.bind(this, -1); break;

        case 'w': action = toggle_caption_window; break;
        case 'o': action = toggle_caption_opacity; break;

        default:
            console.info('Unhandled key down event: %s:', decoratedKey, e);
            break;
    }

    if (action) {
        e.preventDefault();
        action();
    }
}, {signal:playerWorkLife.signal});

// Add support for controlling the player volume by scrolling over it. Adapted from
// https://github.com/ctd1500/videojs-hotkeys/blob/bb4a158b2e214ccab87c2e7b95f42bc45c6bfd87/videojs.hotkeys.js#L292-L328
(function () {
    const pEl = document.getElementById('player');

    var volumeHover = false;
    var volumeSelector = pEl.querySelector('.vjs-volume-menu-button') || pEl.querySelector('.vjs-volume-panel');
    if (volumeSelector !== null) {
        volumeSelector.onmouseover = function () { volumeHover = true; };
        volumeSelector.onmouseout = function () { volumeHover = false; };
    }

    function mouseScroll(event) {
        // When controls are disabled, hotkeys will be disabled as well
        if (isMobile() || !player.controls() || !volumeHover) return;

        event.preventDefault();
        var wheelMove = event.wheelDelta || -event.detail;
        var volumeSign = Math.sign(wheelMove);

        change_volume(volumeSign * 0.05); // decrease/increase by 5%
    }

    player.on('mousewheel', mouseScroll);
    player.on('DOMMouseScroll', mouseScroll);
}());

// Since videojs-share can sometimes be blocked, we defer it until last
if (player.share) player.share(shareOptions);

// show the preferred caption by default
if (!player_data.use_sabr && player_data.preferred_caption_found) {
    player.ready(function () {
        if (!video_data.params.listen && video_data.params.quality === 'dash') {
            // play.textTracks()[0] on DASH mode is showing some debug messages
            player.textTracks()[1].mode = 'showing';
        } else {
            player.textTracks()[0].mode = 'showing';
        }
    });
}

// Safari audio double duration fix
if (!video_data.clip && navigator.vendor === 'Apple Computer, Inc.' && video_data.params.listen) {
    player.on('loadedmetadata', function () {
        player.on('timeupdate', function () {
            if (!clip_editing() && player.remainingTime() < player.duration() / 2 && player.remainingTime() >= 2) {
                player.currentTime(player.duration() - 1);
            }
        });
    });
}

// Safari screen timeout on looped video playback fix
if (!video_data.clip && navigator.vendor === 'Apple Computer, Inc.' && !video_data.params.listen && video_data.params.video_loop) {
    player.loop(false);
    player.ready(function () {
        player.on('ended', function () {
            if (clip_editing()) return;
            player.currentTime(0);
            player.play();
        });
    });
}

// Watch on Invidious link
if (location.pathname.startsWith('/embed/')) {
    var redirect_element = document.createElement('a');
    var watchDestination = new URL(location.href);
    watchDestination.pathname = '/watch'; watchDestination.hash = ''; watchDestination.searchParams.set('v',video_data.id);
    redirect_element.href = watchDestination.pathname+watchDestination.search;
    redirect_element.className = 'vjs-control watch-on-invidious';
    redirect_element.target = '_blank'; redirect_element.rel = 'noopener noreferrer';
    var openWatchLabel = player_data.interface_labels && player_data.interface_labels.open_watch || 'Open watch page on Invidious';
    redirect_element.setAttribute('aria-label',openWatchLabel);
    redirect_element.title = openWatchLabel;
    redirect_element.append(document.createTextNode('Invidious'));
    var openSymbol = document.createElementNS('http://www.w3.org/2000/svg','svg'), openUse = document.createElementNS('http://www.w3.org/2000/svg','use');
    openSymbol.setAttribute('class','ui-icon'); openSymbol.setAttribute('viewBox','0 0 24 24'); openSymbol.setAttribute('aria-hidden','true'); openSymbol.setAttribute('focusable','false');
    openSymbol.setAttribute('fill','none'); openSymbol.setAttribute('stroke','currentColor'); openSymbol.setAttribute('stroke-width','2'); openSymbol.setAttribute('stroke-linecap','round'); openSymbol.setAttribute('stroke-linejoin','round');
    openUse.setAttribute('href',player_data.icon_sprite+'#external-link'); openSymbol.append(openUse); redirect_element.append(openSymbol);
    var watchLink = new (videojs.getComponent('Component'))(player,{el:redirect_element});
    watchLink.on('click',function () {
        if (player.isDisposed()) return;
        var destination = new URL(watchDestination.href);
        ['listen','local'].forEach(function (key) { destination.searchParams.set(key,String(video_data.params[key])); });
        destination.searchParams.set('speed',String(player.playbackRate()));
        if (!video_data.clip) destination = addCurrentTimeToURL(destination);
        redirect_element.href = destination.pathname+destination.search;
    });
    player.getChild('controlBar').addChild(watchLink);
}

addEventListener('DOMContentLoaded', function () {
    // Save time during redirection on another instance
    const changeInstanceLink = document.querySelector('#watch-on-another-invidious-instance > a');
    if (changeInstanceLink) changeInstanceLink.addEventListener('click', function () {
        changeInstanceLink.href = addCurrentTimeToURL(changeInstanceLink.href);
    });
});

// Retain the established shared-player callbacks for existing consumers.
Object.assign(window,{clip_editing,playerAvailable,currentPlayerWork,suspendPlayerWork,addCurrentTimeToURL,isMobile,storageStatus,saveAccountSpeed,enableVideoThumbnails,disableVideoThumbnails,change_volume,toggle_muted,skip_seconds,set_seconds_after_start,save_video_time,playback_position_payload,send_playback_position,save_server_video_time,clear_server_video_time,get_video_time,get_all_video_times,remove_all_video_times,set_time_percent,play,pause,stop,toggle_play,update_captions,toggle_fullscreen,increase_playback_rate,increase_caption_size,toggle_caption_window,toggle_caption_opacity,toggle_captions});
})();
