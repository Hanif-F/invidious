# Channel titles and thumbnails

Open **Settings → Channel title and thumbnail settings** (`/preferences/spoilers/channels`), or the contextual Settings destination in a channel/watch menu. Select a channel by ID or `/channel/UC…` URL, choose
**Hide title**, **Hide thumbnail**, or both, then save.

The optional **Reveal after this many days since upload** field is shared by both
switches. Enter `7` to hide selected content for the first seven days after upload.
Leave it blank to hide indefinitely. Reset, or turn both switches off, to remove
the rule. These settings cover video cards, search, feeds, history, playlists,
mixes, recommendations, queues, clips, and watch/embed titles and player posters.

Upload age uses available publication metadata and existing local caches. Missing
or synthetic dates remain unknown: the placeholder explicitly says **upload date
unknown**. There are no additional YouTube lookups. Clip age uses the source
video's publication date, rather than the clip creation date. Date-only metadata
uses midnight UTC; exact timestamps retain their precision. Expiry is checked
when loading content, without a background timer changing an open page.

Click a hidden thumbnail on a video card or queue entry to reveal its original
image. Click again to open the video. On watch and embed players, the poster,
share image, and scrubbing previews stay hidden while the rule applies.
Playback and autoplay remain available.

The title uses the shared title-cycle icon. With DeArrow enabled and a
replacement available, clicks cycle **Hidden → DeArrow → Original → Hidden**.
Otherwise they cycle **Hidden → Original → Hidden**. A hidden title stays hidden
while its replacement loads; hover and keyboard focus alone never reveal it.
With DeArrow enabled, hidden card titles prefetch replacements within 200 pixels
of the viewport, and watch/embed titles fetch immediately. Prefetching keeps
titles hidden and caches the result for the first click. Clicking before the
request finishes waits for that same request.
The explicit cycle is available even when the global original-title switch is
off. Reveals are per displayed occurrence and reset on navigation or reload.

Signed-in settings are account preferences used for initial rendering.
Guest settings use this browser's isolated guest storage and require
JavaScript. Reveal interactions also require JavaScript. Account saves never copy
guest settings. Storage errors are reported on the guest settings page.

Account JSON/YAML preferences and existing full preferences GET/PUT and
export/import include `channel_spoiler_settings`, a map keyed by channel ID. Each
entry has `name`, `hide_title`, `hide_thumbnail`, and nullable positive integer
`reveal_after_days`. Empty and invalid entries are discarded. Other preference
saves preserve the map. No database migration is required. Public video metadata keeps its existing behavior. Native apps can use the
[sparse preference and cache-only publication APIs](mobile-api.md#native-channel-title-and-thumbnail-settings).

Blank delays serialize explicitly as `null`; omitted delays in older saved rules
also mean indefinite hiding. Both forms retain the same title and card reveal controls.
The browser controller receives only hiding switches and delays, without channel
names. Each document uses the settings and upload-age clock captured at load.
Saving rules in another tab does not update an open document, including after
focus changes or cached Back/Forward returns; refresh it to apply saved changes.
Explicit reveals remain local to each displayed occurrence. Empty rules install
no masking observers/scans and trigger no publication-date cache reads. Account
pages without channel rules omit masking-only assets and metadata. Guest pages
retain the controller so initial browser-local rules can apply. Editors preserve
their drafts until an explicit save, discard, or refresh. If a save cannot be
confirmed, the editor reads the saved rules automatically before allowing further changes.

Date fallback reads only missing publication dates in a batch. Account lookups
include matching channels only; guest lookups use the optional browser marker
because guest channel rules are stored locally. Known dates and inactive rules
require no fallback reads. Results and misses are retained for the request;
the database returns publication fields rather than full cached video JSON.

An active channel thumbnail rule takes precedence over an AI warning image;
explicit reveal shows the original thumbnail. Existing filters that remove a
video still apply. Browser-tab titles, player overlays, share titles, notifications,
and accessibility labels respect title hiding. The setting changes presentation,
not access to video metadata or descriptions.
