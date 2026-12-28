'use strict';

// Both adapters expose menu options with their native selection callbacks.
// Keep the public Video.js object and its synchronous refresh entry point.
window.InvidiousPlayback = function (player, video, data, currentPlayerWork) {
    const adapter = data.use_sabr ? window.InvidiousShaka : window.InvidiousVideoJS;
    const engine = adapter.install(player, video, data, currentPlayerWork);
    let disposed = false;

    function refresh() {
        if (disposed || !currentPlayerWork()) return;
        return engine.refresh({
            position: player.currentTime(),
            resume: !player.paused() || !!player.error()
        });
    }

    player.on('error', function () {
        if (disposed || !currentPlayerWork()) return;
        if (window.InvidiousVerification) window.InvidiousVerification.check();
        if (engine.recover) engine.recover();
    });
    player.one('dispose', function () {
        disposed = true;
        engine.dispose();
    });
    player.refreshBuffer = refresh;
    player.playback = {
        refresh,
        suspend: function () {
            if (!disposed && engine.suspend) engine.suspend();
        },
        qualityOptions: engine.qualityOptions,
        audioOptions: engine.audioOptions,
        selectedQualityText: engine.selectedQualityText,
        diagnostics: engine.diagnostics,
        thumbnailSource: engine.thumbnailSource,
        thumbnails: engine.thumbnails
    };
};
