# Playback, media and chat

[Documentation index](README.md)

Watch and embed pages use the same Video.js controls for both playback engines. Classic playback uses Video.js sources supplied by Invidious Companion. Select **SABR** in **Preferences → Playback** or add `quality=sabr` to a watch or embed URL to use Shaka Player.

## Playback controller

On watch and embed pages, [player.js](../assets/js/player.js) creates one Video.js player. The [controller](../assets/js/player-controller.js) installs the adapter selected by the server and exposes it through `player.playback`. The template loads only the selected adapter. The shared UI continues to use Video.js for ordinary media operations, controls and events.

- Desktop and mobile Settings read `qualityOptions()` and `audioOptions()`. Each selectable item supplies its own `select()` callback. Mobile requests compact labels. The [classic adapter](../assets/js/player-videojs.js) maps progressive component items or DASH tracks to these options. Shaka maps its variants and audio tracks to the same format.
- `diagnostics()` provides active stream metadata and transfer counters. The statistics panel measures common media state and formats the results.
- `refresh()` captures the playhead and resume intent. Classic playback resets its sources and restores tracks as they appear. Shaka reloads through the SABR loader. The existing `player.refreshBuffer()` entry point calls the same controller.
- Page suspension cancels pending classic retries and restoration listeners. Player disposal releases the selected adapter. The existing Shaka bridge remains available to the SABR integration.

## SABR and Companion

The SABR player obtains its own player response in the browser. Requests go through the instance's `/proxy` route. Shaka uses SABR for on-demand video, can fall back to a DASH manifest and plays live manifests through the same proxy. This requires JavaScript. Disabling DASH in `disable_proxy` also disables SABR.

Keep Companion configured for classic playback, downloads and server-side stream data. When Companion returns no streams, Invidious can render Shaka in place and try Companion again on reload. With no Companion configured, the server uses `/next` for metadata and redirects playable on-demand videos without streams to `quality=sabr`. Browser playback cannot supply the server's raw stream URLs.

For an active livestream, watch and embed pages switch to Shaka when the backend supplies no HLS manifest URL, even if it lists adaptive formats. This overrides a classic quality choice for that request only. The URL and saved preferences stay unchanged. Raw requests, playback errors and instances that disable DASH or livestreams skip this fallback. A supplied HLS URL is used without probing it for playback errors.

The [Shaka adapter](../assets/js/player-shaka.js) passes the existing media element to upstream's loader and maps track choices, captions, previews, diagnostics and refresh to the shared controls. The shared player owns shortcuts, saved progress, clips and volume. Keep these integrations outside the SABR manifest parser, segment handlers and proxy when updating upstream. The [browser tests](../tests/frontend/shaka.test.cjs) use generated local media and synthetic YouTube responses.

## Streams and controls

The player supports adaptive DASH, upstream HLS where available, supported combined streams and audio-only listening. A detailed video response exposes `adaptiveFormats`, `formatStreams`, captions, DASH/HLS URLs and available audio metadata. Separate adaptive video/audio tracks must be played together by a capable player; downloading one does not produce a combined movie automatically.

Quality menus include resolution, FPS, codec and bitrate where known. Codec preference accepts Auto, AV1 or H.264 and applies to DASH. Resolution presets select resolution first, then codec/FPS/bitrate. Auto keeps the bandwidth selector within the preferred playable codec and falls back when unavailable. Manual selection overrides the preference for that video; choosing Auto restores it. Large resolution/FPS groups abbreviate manual options while retaining representative codec bitrate extremes; Auto still considers the full playable list.

Audio menus retain track identity/language and distinguish original/DRC or Stable Volume variants. An itag alone may not uniquely identify an audio track. Missing metadata should not be invented as a language/bitrate/codec guarantee. Physical decoding and browser fullscreen behavior require device checks beyond synthetic fixture tests.

The Preferred audio track setting selects Original Audio, Original Audio (Stable Volume), or a language, including regional variants. It applies to DASH, SABR and audio-only playback on watch/embed pages. Missing choices fall back to regular original audio; a general language can match regional tracks, while a specific variant must match exactly. Manual audio choices override the saved preference for the current video and survive buffer refreshes. Audio-only quality changes retain the selected language and processing variant. `/latest_version` accepts optional `audio_track` (the complete upstream track ID, or empty for legacy audio) and `is_drc=true|false` selectors alongside `itag`; these resolve against server metadata before Companion delegation. A vanished variant falls back to original audio. Requests without these selectors retain existing behavior.

With a fine pointer, player volume persists per browser profile, independently from account preference JSON. It defaults to 100%, and mute resets between visits. Coarse-pointer players use website volume 100% and device volume controls. Guest speed changes update guest preferences. Account speed uses a CSRF-protected sparse PATCH. Current persistence uses browser profile storage.

The fine-pointer player has one Settings hierarchy for quality/codec, audio, captions,
playback speed, enhancement destinations and advanced actions. Advanced contains
buffer refresh, diagnostics and the Automatic mini player preference. Existing
selection callbacks still own source changes; opening Settings, changing utility
tabs or changing layouts keeps the same media element. Caption appearance uses
the existing Video.js settings and profile storage. Failed, empty or unresolved
caption loads offer an explicit retry; an unresolved load is reported after eight
seconds and does not automatically refetch.

Watch places creator information, actions and details below the player. Below
960 CSS px, the tools and comments stack underneath. Phone layouts add shortcuts
for available sections, including Queue, Timestamps, Transcript, Chat Replay,
Up Next and Comments. Wider layouts can place tools beside the player. Transcript
content loads on demand.
Standard/Theater mode persists in this browser profile across videos and sessions.
Automatic docking defaults off. When enabled, a started player docks after its
original space scrolls out of view; that space stays reserved. Its controls offer
play/pause, mute, return and dismissal for the current video. Fullscreen, native
picture-in-picture, audio-only playback and clip preview suspend docking.

## Watch and embed query options

[video_preferences.cr](../src/invidious/videos/video_preferences.cr) resolves query values, saved preferences and instance defaults. Boolean video options normally accept `true` or `1`; explicit `false`/`0` disables where parsed. Site rendering overrides use their own rules.

| Query | Meaning |
| --- | --- |
| `v`, `list`, `index` | Watch video, optional playlist and zero-based ordinal context |
| `occurrence` | Optional decimal 64-bit owned-playlist entry identity, resolved with visibility and video checks; duplicate entries retain separate identities |
| `t`, `time_continue`, `start` | Start time, in that precedence; accepts the time forms supported by `decode_time` |
| `end` | End boundary; default is unrestricted |
| `autoplay`, `preload`, `loop` | Start/loading/repeat behavior |
| `continue`, `continue_autoplay` | Next-video continuation and autoplay policy |
| `listen`, `local` | Audio-only and instance proxy preference |
| `quality`, `quality_dash`, `video_codec` | Playback mode, DASH resolution and DASH codec |
| `quality_sabr` | Preferred SABR codec, one of `av1` (default), `vp9` or `h264` |
| `quality_sabr_resolution` | `auto`, `best`, `worst` or a listed resolution such as `720p` |
| `preferred_audio` | Initial audio choice: `original`, `original_stable`, or a supported language tag |
| `speed` | Playback rate, optionally suffixed `x` |
| `subtitles` | Comma-separated preferred caption languages |
| `comments` | Comma-separated comment-source priority |
| `related_videos`, `extend_desc`, `vr_mode`, `save_player_pos` | Page/player feature overrides |
| `player_style` | Legacy/native-compatible value; the browser uses the unified player design |
| `iv_load_policy` | Annotation policy; enabled value is 1 in this parser |
| `controls` | Numeric player control switch, enabled at values >=1 |
| `raw` | Numeric raw mode switch, enabled at 1 |
| `region` | Optional fetch region; not automatically inherited from every page preference |
| `hl`, `dark_mode`, `thin_mode` | Locale/color overrides. Thin mode applies to ordinary API HTML. |

Server restrictions override requests: disabled DASH falls back to the alternate configured quality path, and disabled local proxy cannot be enabled by the query. Do not use URL overrides as authorization or durable account updates.

`/watch/:id`, `/shorts/:id`, `/live/:id`, `/w/:id`, `/v/:id`, `/e/:id` normalize compatible links. `/clip/:clip` distinguishes native/YouTube clips. `/embed/:id` renders the embeddable player, with `/embed/` handling compatible redirects/series. Private playlist access is owner-checked, including embed redirects and indexes. Native clip embeds are not implemented.

Embeds use a full-size media surface and the shared player Settings without site
navigation. Open on Invidious is an ordinary new-window link that preserves
playlist/occurrence context, the known playhead and current speed/listening/proxy
choices; clip previews retain their bounds. The original video element remains
in place across Settings, media selection, masking and buffer refresh. Hidden
thumbnails have a bounded Reveal control above the control bar.

Playlist/mix embeds own one cancelable next-item read and one ended handler.
Failed continuation offers an explicit Retry; it does not automatically repeat
the read. Decimal occurrence-sized cursors retain their exact values and explicit
video series retain duplicates. Looping and bounded previews do not advance the
queue. Cached-page return waits for canonical profile state before rearming;
departure, a profile change or player disposal retires pending work. The shared
player also cancels delayed reloads and speed writes on departure while retaining
its permitted final progress delivery.

On a private instance, an embed denied at entry shows a script-free sign-in
action in a new window. If access expires during playback, the page checks the
existing local health route with HEAD and offers sign-in or verification as
appropriate. It pauses and disposes framed playback before showing recovery,
retaining the last known position in page memory. Recovery never repeats a write
or fetches video metadata. Outages and unrelated authorization failures do not
prove that instance login has expired.

## Keyboard and mobile input

Page-wide shortcuts avoid focused inputs, links/buttons, menus, dialogs and editable content.

| Key | Action |
| --- | --- |
| Space or `k` | Play/pause |
| `m` | Mute |
| Up/down arrows | Volume ±10% |
| Left/right arrows | Seek by the selected interval in video seconds |
| `j` / `l` | Seek by the selected interval in video seconds |
| Top-row `0`–`9` | Seek to 0%–90%; numeric keypad ignored |
| `c` / `f` | Captions/fullscreen |
| Shift+`n` (`N`) | Next video when available |
| `,` / `.` | Pause and step approximately one 29.97-FPS frame backward/forward |
| `<` / `>` | Step playback rate |
| `-` / `=` | Caption size |
| `w` / `o` | Cycle caption window/text opacity |
| Enter | Active manual SponsorBlock skip prompt, when focus permits |

The existing `P` previous-video branch is a TODO; do not expect previous-video keyboard navigation. With a fine pointer, the wheel changes volume while hovering over the volume control. The coarse-pointer player uses a scrollable Settings dialog. Double-tapping an outer third queues signed seek steps. Subsequent taps accumulate and commit after 500 ms of inactivity while preserving playback state. These enhancements need JavaScript.

Playback preferences offer a Seek interval of 5, 10 (default), 20 or 30 seconds.
The shared player configuration supplies `seek_seconds` to watch, embed and clips,
including mobile tap batches and existing fixed-distance media-key actions.
Every jump uses video timeline seconds at any playback speed and keeps existing
seek bounds. Chapter jumps, frame steps, percentage shortcuts and queue navigation
retain their own behavior. See [preferences](preferences.md) for storage and sync.

## Captions, transcripts, chapters and annotations

Captions expose available labels/language codes and VTT track responses. Selected untranslated tracks use the configured Companion's private caption endpoint with a generated request check; public API URLs and attachment filenames stay unchanged. Without Companion, or for translation requests, the existing timedtext/Innertube backend remains in use. Empty/header-only, malformed and failed upstream responses return an error instead of a silent caption track. A modern Companion with captions enabled is required for the Companion path. Transcript selection uses its dedicated API; translation support differs by backend. The transcript UI supports text/timestamp navigation when upstream supplies data.

Manual chapter boundaries come from labeled description lines such as `1:23 Introduction` or `1:02:03 Finale`. Two distinct valid timestamps are sufficient; neither a zero timestamp nor ten-second sections is required. Automatic YouTube chapters and comment timestamps do not supply these chapters. The UI shows current chapter, ticks and combined SponsorBlock hover labels.

On the watch page, a timestamp link to the current video in a comment or description seeks, scrolls to the player, and starts playback when the player is available. The watch heading identifies videos carrying YouTube's AI badge.

Storyboards provide sprite thumbnails and VTT references for seek previews. Legacy annotations are fetched from the archive path and optionally cached. They may be missing independently of video playback. VR applies only to supported projection metadata and capable players. See [API](api.md) for selectors and response representations.

Missing, null or incorrectly shaped storyboard containers/renderers produce an
empty storyboard list. This includes newly ended livestream recordings whose
preview metadata is not available yet; their video metadata and stream URLs stay
usable. An unavailable requested preview returns 404. Unexpected video metadata
serialization failures are logged and return an HTTP 500 JSON error, rather than
an empty successful response.

## Queue, recommendations and clips

Watch pages load playlist/mix queues using existing JSON/HTML endpoints. Current item state is occurrence-aware, so duplicate video IDs remain distinct. Owners can remove a local playlist occurrence. Removing the playing occurrence leaves its successor eligible rather than skipping it. Loading failures expose retry/end/empty states. Next-video continuation, recommendation autoplay and loop choices are separate preferences.

Recommendations respect supported manual blocks, member visibility and AI discovery-hide choices before autoplay selection. AI replacement preserves eligibility; library/queue AI actions never remove/reorder entries. Public playlist/mix JSON remains unfiltered and includes membership metadata; personalized HTML queues and native clients apply supported display settings.

Native clips use immutable stored boundaries and a local timeline while still depending on the source media. An unavailable/out-of-range source shows an unavailable clip without deleting its record. [Native clips](native-clips.md) covers bounded playback/editor behavior.

## Resume and synchronization

`save_player_pos` defaults false. With account sync enabled, the browser reads/writes `/api/v1/auth/playback/:id` and uses account state for resume/progress. Periodic saving runs at a 15-second interval with serialized ordinary requests; lifecycle/background delivery attempts improve persistence. Failed saves must not be treated as acknowledged. Operating-system termination can still prevent delivery.

`GET /api/v1/auth/playback` returns `{positions: {videoId: seconds}, watched: [videoId], completed: [videoId]}` once per signed-in page and refreshes on return. Thumbnail bars use a saved position with a known duration, then fall back to a completion mark. A rounded position of at least 91% displays a full bar. Playback records completion when it reaches 95%, and Mark as watched records it explicitly. Account completion follows the watch-history preference, including when position sync is off. Apply migration 27 before starting an upgraded server. Existing history entries start without completion marks.

Positions retain at most 1000 videos per account and expire after 365 days. Playback clears the resume position at the end. Turning sync off clears account positions, and clearing watch history clears both positions and completion marks. A missing single position returns 404 and writes while sync is off return 409.

Without account sync, existing profile-local fallback is available. Guests with position saving enabled also store completion marks in their browser profile. Local state is never silently copied from guest to account. Switching accounts invalidates stale tabs/callbacks. Physical mobile process-unload behavior remains a manual test, described in [frontend test notes](../tests/frontend/README.md#playback-sync).

Videos with the `Music` genre start at the beginning on watch pages and embeds unless the link specifies a timestamp. The web player skips saved positions, and the authenticated playback API treats Music as having no saved position. A valid Music save returns 204. Bulk reads omit legacy positions until their eligibility can be verified. Native apps can still use positions stored on the device.

## Archived chat replay

Replay is read-only and offered when `liveChatReplay` is true and the video is neither live nor upcoming. The public replay API returns messages, removals and an opaque continuation, with an offset in milliseconds. Initial requests obtain a replay continuation; subsequent requests reuse it. Invalid IDs, negative offsets, oversized continuations or offsets beyond duration are rejected. No replay returns 404; upstream failures return 503 without requiring playback to stop.

On wider layouts with the **Show chat** player control, the button opens synchronized replay beside the video. The Chat size preference adjusts that column up to half the player width. On phones, the **Chat Replay** shortcut opens or focuses the inline section below the video details. Touch players without the in-player control also use the inline section. Settings → Chat replay and the panel's contextual control open the editor for timestamps, font size, width and filters. Font size, chat width, and hide-user-ID choices stay in the current browser profile. Signed-in viewers save timestamps, blacklists, and per-video timing through the existing authenticated APIs. Guests save supported choices in their browser profile. Web saves preserve native overlay fields. Positive offsets delay chat relative to video. Zero clears the stored offset. For native filter restrictions, see the [native chat contract](mobile-api.md#archive-chat-replay).

## Downloads and delivery

Browser `/download` and public native catalogs respect download restrictions and the selected source. Native `GET /api/v1/videos/:id/downloads` returns `{video, allowed, reason, choices}` for finite separate audio/video tracks and captions. It excludes combined `formatStreams`, active/upcoming/live-only segments and restricted IDs. Select a catalog key through `/download?key=...`; the server re-fetches metadata, verifies restrictions and resolves that exact track. It does not silently replace a removed track. Caption selections use the catalog label.

Media URLs can pass through `/videoplayback`, manifest rewrite routes or `/companion/*`; external public companion paths are separately configured. Image/storyboard routes use fixed upstream hosts. Proxy destinations/redirects are validated; a downloader cannot supply an arbitrary server redirect target. A proxy-disabled deployment may intentionally expose direct media URLs and cannot satisfy all locally proxied download workflows.

Downloads do not server-side mux/transcode separate tracks into a new file. Native app offline playback/export workflows described in the existing mobile guide belong to that external client, not this Crystal server.

### Companion media playback

With `public_url` omitted, Invidious’s built-in proxy forwards
`/companion/videoplayback` requests to Companion. Invidious skips HTTP gzip on
this route so byte-range headers and bodies pass through without recompression.
Companion `e415e90` includes the upstream fixes for truncated media responses
and inclusive byte ranges.

## Desktop layout and docking

The Theater mode control is available from 960 CSS px and retains its choice
across videos and sessions in the current browser profile. Automatic mini player
is an optional Advanced player setting, disabled by default, and docks from
1100 CSS px. Replay chat and other utility sections stay in place during docking.

**Darken video** reduces picture brightness by up to 90% while keeping player
controls and caption overlays readable. Find it under Settings → Advanced on
desktop or directly in Settings on mobile. Leaving or reloading the page resets
the slider to 0%. Audio-only playback hides the slider.

Transcript follows inside its own scrolling region. Manual interaction/search disables following until explicitly re-enabled.

## Diagnostics

Stats for nerds is opt-in from the fine-pointer Settings → Advanced menu or coarse-pointer Settings dialog. It shows available timing, buffering, rendition, codec/frame and network/player measurements, with unavailable values left unknown. Copy diagnostics creates an allowlisted local JSON snapshot. Disable stops observation. Return from native fullscreen or PiP to inline playback to inspect the HTML overlay.
