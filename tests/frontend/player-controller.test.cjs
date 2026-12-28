'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {EventEmitter} = require('node:events');

const source = fs.readFileSync(path.join(__dirname, '../../assets/js/player-controller.js'), 'utf8');

for (const sabr of [false, true]) {
    test((sabr ? 'Shaka' : 'Video.js') + ' controller preserves refresh state and respects page lifetime', () => {
        const player = new EventEmitter();
        player.one = player.once;
        let active = true, paused = true, error = null;
        player.currentTime = () => 12.5;
        player.paused = () => paused;
        player.error = () => error;
        const calls = [];
        const result = Promise.resolve();
        const adapter = {
            install(target) {
                assert.equal(target, player);
                return {
                    refresh({position, resume}) { calls.push([position, resume]); return result; },
                    suspend() { calls.push('suspend'); },
                    recover() { calls.push('recover'); },
                    dispose() { calls.push('dispose'); }
                };
            }
        };
        const window = sabr ? {InvidiousShaka: adapter} : {InvidiousVideoJS: adapter};
        vm.runInNewContext(source, {window});
        window.InvidiousPlayback(player, {}, {use_sabr: sabr}, () => active);
        assert.equal(player.refreshBuffer(), result);
        paused = false;
        player.playback.refresh();
        paused = true;
        error = {code: 2};
        player.emit('error');
        player.refreshBuffer();
        active = false;
        player.playback.suspend();
        player.refreshBuffer();
        player.emit('error');
        active = true;
        player.refreshBuffer();
        player.emit('dispose');
        player.playback.suspend();
        player.refreshBuffer();
        player.emit('error');
        assert.deepEqual(calls, [[12.5, false], [12.5, true], 'recover', [12.5, true],
            'suspend', [12.5, true], 'dispose']);
    });
}
