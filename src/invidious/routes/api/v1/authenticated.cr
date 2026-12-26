module Invidious::Routes::API::V1::Authenticated
  # The notification APIs cannot be extracted yet!
  # They require the *local* notifications constant defined in invidious.cr
  #
  # def self.notifications(env)
  #   env.response.content_type = "text/event-stream"

  #   topics = env.params.body["topics"]?.try &.split(",").uniq.first(1000)
  #   topics ||= [] of String

  #   Invidious::Helpers.create_notification_stream(env, topics, connection_channel)
  # end

  # Cookie clients obtain a session-bound token before mutating API requests.
  def self.get_csrf(env)
    env.response.content_type = "application/json"
    return Errors.error_json(403, "A browser session is required.") if env.request.headers.has_key?("Authorization")
    session = env.get("session").as(String)
    {csrfToken: Invidious::Helpers::Tokens.generate_response(session, {"POST;PUT;PATCH;DELETE:*"}, HMAC_KEY, 1.hour)}.to_json
  end

  def self.get_preferences(env)
    env.response.content_type = "application/json"
    user = env.get("user").as(User)
    env.response.headers["X-Invidious-Account-Profile"] = Invidious::BrowserProfiles.account_scope(user.email)
    user.preferences.to_json
  end

  def self.set_preferences(env)
    env.response.content_type = "application/json"
    user = env.get("user").as(User)

    begin
      user.preferences = Preferences.from_json(env.request.body || "{}")
    rescue
    end

    Invidious::Database::Users.update_preferences(user)
    Invidious::Database::PlaybackPositions.clear(user.email) unless user.preferences.save_player_pos

    env.response.status_code = 204
  end

  def self.patch_preferences(env)
    env.response.content_type = "application/json"
    user = env.get("user").as(User)
    begin
      data = Mobile.read_json(env)
      Invidious::NativePreferences.validate_patch(data)
    rescue
      return Errors.error_json(400, "Invalid preference patch. Use supported Mobivious settings with valid types and values.")
    end
    names = {} of String => String
    # Channel extraction can involve upstream IO; do it before locking preferences.
    begin
      data["sponsorblock_channel_overrides"]?.try(&.as_h).try &.each do |id, entry|
        next if entry.raw.nil?
        fields = entry.as_h
        next if fields["enabled"]?.try(&.raw).nil? && (fields["modes"]?.try(&.as_h).try(&.empty?) != false)
        names[id] = user.preferences.sponsorblock_channel_overrides[id]?.try(&.name) || Invidious::Channels::Channels.get_channel(id).author
      end
      data["channel_spoiler_settings"]?.try(&.as_h).try &.each do |id, entry|
        next if entry.raw.nil?
        fields = entry.as_h
        next unless fields["hide_title"].as_bool || fields["hide_thumbnail"].as_bool
        names[id] = user.preferences.channel_spoiler_settings[id]?.try(&.name) || names[id]? || Invidious::Channels::Channels.get_channel(id).author
      end
    rescue
      return Errors.error_json(502, "Could not load this channel. Please try again.")
    end
    raw = ""
    PG_DB.transaction do |tx|
      conn = tx.connection
      stored = JSON.parse(conn.query_one("SELECT preferences FROM users WHERE email = $1 FOR UPDATE", user.email, as: String)).as_h
      if data.has_key?("ai_filter_enabled") || data.keys.any? { |key| Invidious::NativePreferences::AI_ACTIONS.includes?(key) }
        # Freeze effective legacy/default choices before applying a sparse edit.
        effective = JSON.parse(Preferences.from_json(stored.to_json).to_json).as_h
        (["ai_filter_enabled"] + Invidious::NativePreferences::AI_ACTIONS).each { |key| stored[key] = effective[key] }
      end
      Invidious::SponsorBlock.merge_patch(stored, data.reject { |key, _| key == "channel_spoiler_settings" }, names)
      if rules = data["channel_spoiler_settings"]?
        Invidious::ChannelSpoilers.merge_patch(stored, rules, names)
      end
      Preferences.remove_retired_theme_fields(stored)
      raw = stored.to_json
      conn.exec("UPDATE users SET preferences = $1 WHERE email = $2", raw, user.email)
      if data["save_player_pos"]?.try(&.as_bool) == false
        conn.exec("DELETE FROM playback_positions WHERE email = $1", user.email)
      end
    end
    raw
  rescue ex : ArgumentError
    Errors.error_json(400, ex.message || "Invalid channel rules")
  end

  def self.set_chat_preferences(env)
    env.response.content_type = "application/json"
    user = env.get("user").as(User)
    begin
      data = JSON.parse(env.request.body.try(&.gets_to_end) || "{}").as_h
      Invidious::ChatPreferences.validate_patch(data)
    rescue
      return Errors.error_json(400, "Invalid chat settings")
    end
    begin
      user.preferences = Invidious::ChatPreferences.save_account(user.email, data)
      user.preferences.to_json
    rescue ArgumentError
      Errors.error_json(400, "Invalid chat settings")
    rescue Invidious::Database::Users::PreferenceConflict
      Errors.error_json(409, "Chat settings changed; try again")
    end
  end

  def self.get_chat_timing(env)
    env.response.content_type = "application/json"
    id = env.params.url["id"]
    return Errors.error_json(400, "Invalid video id") unless validate_video_id(id)
    {offsetMs: Invidious::Database::ChatTimingOffsets.select(env.get("user").as(User).email, id)}.to_json
  end

  def self.set_chat_timing(env)
    env.response.content_type = "application/json"
    id = env.params.url["id"]
    return Errors.error_json(400, "Invalid video id") unless validate_video_id(id)
    begin
      offset = JSON.parse(env.request.body.try(&.gets_to_end) || "{}")["offsetMs"].as_i
      raise "Invalid timing" unless (-3_600_000..3_600_000).includes?(offset)
    rescue
      return Errors.error_json(400, "Invalid timing")
    end
    Invidious::Database::ChatTimingOffsets.upsert(env.get("user").as(User).email, id, offset)
    {offsetMs: offset}.to_json
  end

  def self.export_invidious(env)
    env.response.content_type = "application/json"
    user = env.get("user").as(User)

    return Invidious::User::Export.to_invidious(user)
  end

  def self.import_invidious(env)
    user = env.get("user").as(User)

    begin
      body = if raw_body = env.request.body
               raw_body.gets_to_end
             else
               "{}"
             end
      Invidious::User::Import.from_invidious(user, body)
      env.response.status_code = 204
    rescue ex : InfoException
      return Errors.error_json(400, ex)
    rescue ex
      return Errors.error_json(500, ex)
    end
  end

  def self.get_history(env)
    env.response.content_type = "application/json"
    user = env.get("user").as(User)

    page = env.params.query["page"]?.try &.to_i?.try &.clamp(1, Int32::MAX)
    page ||= 1

    max_results = env.params.query["max_results"]?.try &.to_i?.try &.clamp(0, MAX_ITEMS_PER_PAGE)
    max_results ||= user.preferences.max_results
    max_results ||= CONFIG.default_user_preferences.max_results

    start_index = (page.to_i64 - 1) * max_results
    if env.params.query["details"]? == "true" && env.params.query["organized"]? == "true"
      today = Invidious::History.today(user.preferences.timezone)
      entries = Invidious::History.organize(Invidious::Database::WatchHistory.entries(user), user.watched, env.params.query["q"]? || "", today)
      return Invidious::JSONify::APIv1::VideoMetadata.enrich_json({
        entries:  Invidious::History.page(entries, page, max_results),
        total:    entries.size,
        hasMore:  max_results > 0 && start_index + max_results < entries.size,
        today:    today,
        timezone: Invidious::History.timezone(user.preferences.timezone) || "UTC",
      }.to_json, env.get("preferences").as(Preferences).locale)
    end
    if start_index < user.watched.size
      watched = user.watched.reverse[start_index.to_i, max_results]
    end
    watched ||= [] of String

    if env.params.query["details"]? == "true"
      entries = Invidious::Database::WatchHistory.select_all(user.email).to_h { |entry| {entry.video_id, entry} }
      cached = Invidious::Database::WatchHistory.cached(watched)
      detailed = watched.map do |id|
        entry = entries[id]? || Invidious::Database::WatchHistory::Entry.new(id)
        if fallback = cached[id]?
          entry.title ||= fallback.title
          entry.channel_name ||= fallback.channel_name
          entry.channel_id ||= fallback.channel_id
          entry.release_date ||= fallback.release_date
          entry.length_seconds ||= fallback.length_seconds
        end
        entry
      end
      return Invidious::JSONify::APIv1::VideoMetadata.enrich_json(detailed.to_json, env.get("preferences").as(Preferences).locale)
    end

    return watched.to_json
  end

  def self.mark_watched(env)
    user = env.get("user").as(User)

    if !user.preferences.watch_history
      return Errors.error_json(409, "Watch history is disabled in preferences.")
    end

    # Sanity checks
    id = env.params.url["id"]
    unless validate_video_id(id)
      return Errors.error_json(400, InvalidVideoID.new(id))
    end

    recorded = case env.params.query["event"]?
               when "visit"
                 Invidious::Database::WatchHistory.record(user, id)
               when "complete"
                 Invidious::Database::WatchHistory.complete(user, id)
               when nil
                 Invidious::Database::Users.mark_watched(user, id)
               else
                 return Errors.error_json(400, "Invalid watch history event.")
               end
    unless recorded
      return Errors.error_json(409, "Watch history is disabled in preferences.")
    end
    env.response.status_code = 204
  end

  def self.mark_unwatched(env)
    user = env.get("user").as(User)

    if !user.preferences.watch_history
      return Errors.error_json(409, "Watch history is disabled in preferences.")
    end

    video_id = env.params.url["id"]
    unless video_id && validate_video_id(video_id)
      return Errors.error_json(400, InvalidVideoID.new(video_id))
    end

    Invidious::Database::Users.mark_unwatched(user, video_id)
    env.response.status_code = 204
  end

  def self.clear_history(env)
    user = env.get("user").as(User)

    Invidious::Database::Users.clear_watch_history(user, clear_positions: true)
    env.response.status_code = 204
  end

  def self.get_playback_positions(env)
    env.response.content_type = "application/json"
    env.response.headers["Cache-Control"] = "private, no-store"
    user = env.get("user").as(User)
    positions = Invidious::PlaybackProgress.select_all(user.email)
    {
      positions:     positions.to_h { |entry| {entry[:video_id], entry[:position_seconds]} },
      watched:       user.watched,
      completed:     Invidious::Database::WatchHistory.completed_ids(user.email),
      historyEvents: true,
    }.to_json
  end

  def self.get_playback_position(env)
    env.response.content_type = "application/json"
    env.response.headers["Cache-Control"] = "private, no-store"
    user = env.get("user").as(User)
    id = env.params.url["id"]

    return Errors.error_json(400, "Invalid video id.") unless id.match(/^[a-zA-Z0-9_-]{11}$/)

    if position = Invidious::PlaybackProgress.select(user.email, id)
      return {
        videoId:   position[:video_id],
        position:  position[:position_seconds],
        updatedAt: position[:updated_at].to_unix,
      }.to_json
    end

    Errors.error_json(404, "Playback position does not exist.")
  rescue ex : Invidious::PlaybackProgress::MetadataUnavailable
    Errors.error_json(503, ex)
  end

  def self.set_playback_position(env)
    user = env.get("user").as(User)
    id = env.params.url["id"]

    return Errors.error_json(409, "Saving playback position is disabled in preferences.") unless user.preferences.save_player_pos
    return Errors.error_json(400, "Invalid video id.") unless id.match(/^[a-zA-Z0-9_-]{11}$/)

    position = env.params.json["position"]?
    unless position.is_a?(Int64) && position >= 0 && position <= Int32::MAX
      return Errors.error_json(400, "Invalid playback position.")
    end

    Invidious::PlaybackProgress.save(user.email, id, position.to_i32)
    env.response.status_code = 204
  rescue ex : Invidious::PlaybackProgress::MetadataUnavailable
    Errors.error_json(503, ex)
  end

  def self.delete_playback_position(env)
    user = env.get("user").as(User)
    id = env.params.url["id"]

    return Errors.error_json(400, "Invalid video id.") unless id.match(/^[a-zA-Z0-9_-]{11}$/)

    Invidious::Database::PlaybackPositions.delete(user.email, id)
    env.response.status_code = 204
  end

  def self.clear_playback_positions(env)
    user = env.get("user").as(User)
    Invidious::Database::PlaybackPositions.clear(user.email)
    env.response.status_code = 204
  end

  def self.feed(env)
    env.response.content_type = "application/json"

    user = env.get("user").as(User)
    locale = env.get("preferences").as(Preferences).locale

    max_results = env.params.query["max_results"]?.try &.to_i?
    max_results ||= user.preferences.max_results
    max_results ||= CONFIG.default_user_preferences.max_results

    page = env.params.query["page"]?.try &.to_i?
    page ||= 1

    videos, notifications = Invidious::User::Users.get_subscription_feed(user, max_results, page)

    Invidious::JSONify::APIv1::VideoMetadata.build(env.get("preferences").as(Preferences).locale) do |json|
      json.object do
        json.field "notifications" do
          json.array do
            notifications.each do |video|
              video.to_json(locale, json)
            end
          end
        end

        json.field "videos" do
          json.array do
            videos.each do |video|
              video.to_json(locale, json)
            end
          end
        end
      end
    end
  end

  def self.get_subscriptions(env)
    env.response.content_type = "application/json"
    user = env.get("user").as(User)
    include_stats = env.params.query["include_stats"]? == "true"
    if include_stats && !Invidious::Helpers::Tokens.scopes_include_scope(env.get("scopes").as(Array(String)), "GET:history")
      return Errors.error_json(403, "Channel sorting requires history read permission.")
    end

    subscriptions = Invidious::Database::Channels.select(user.subscriptions)
    now = Time.utc
    stats = include_stats ? Invidious::Database::SubscriptionManager.select(user, user.preferences.show_member_videos, now) : nil

    Invidious::JSONify::APIv1::VideoMetadata.build(env.get("preferences").as(Preferences).locale) do |json|
      json.array do
        subscriptions.each do |subscription|
          json.object do
            json.field "author", subscription.author
            json.field "authorId", subscription.id
            if data = stats.try &.[subscription.id]?
              json.field "subscriptionStats" do
                json.object do
                  json.field "latestUpload", data.latest_upload.try(&.to_unix)
                  json.field "allTimeWatched", data.all_time_watched
                  json.field "recentWatched", data.recent_watched
                  json.field "relevance", data.relevance(now)
                end
              end
            end
          end
        end
      end
    end
  end

  def self.search_subscriptions(env)
    env.response.content_type = "application/json"
    user = env.get("user").as(User)
    locale = env.get("preferences").as(Preferences).locale
    page = (env.params.query["page"]?.try(&.to_i?) || 1).clamp(1, Int32::MAX)
    # Dedicated scope: query operators cannot switch to public/channel search.
    videos = Invidious::Search::Processors.subscriptions(env.params.query["q"]? || "", user, page)
    Invidious::JSONify::APIv1::VideoMetadata.build(env.get("preferences").as(Preferences).locale) do |json|
      json.array do
        videos.each &.to_json(locale, json)
      end
    end
  end

  def self.subscribe_channel(env)
    env.response.content_type = "application/json"
    user = env.get("user").as(User)

    ucid = env.params.url["ucid"]

    if !user.subscriptions.includes? ucid
      Invidious::Channels::Channels.get_channel(ucid)
      Invidious::Database::Users.subscribe_channel(user, ucid)
    end

    env.response.status_code = 204
  end

  def self.unsubscribe_channel(env)
    env.response.content_type = "application/json"
    user = env.get("user").as(User)

    ucid = env.params.url["ucid"]

    Invidious::Database::Users.unsubscribe_channel(user, ucid)

    env.response.status_code = 204
  end

  def self.list_playlists(env)
    env.response.content_type = "application/json"
    user = env.get("user").as(User)

    created = Invidious::Database::Playlists.select_like_iv(user.email).map do |playlist|
      fields = JSON.parse(playlist.to_json(0)).as_h
      fields.merge!(Invidious::NativePlaylists.metadata(playlist, user.email))
      JSON::Any.new(fields)
    end
    Invidious::JSONify::APIv1::VideoMetadata.enrich_json((created + Database::SavedPlaylists.list(user.email)).to_json, env.get("preferences").as(Preferences).locale)
  end

  def self.create_playlist(env)
    env.response.content_type = "application/json"
    user = env.get("user").as(User)

    title = env.params.json["title"]?.try &.as(String).delete("<>").byte_slice(0, 150).scrub("")
    if !title
      return Errors.error_json(400, "Invalid title.")
    end

    privacy = env.params.json["privacy"]?.try { |p| PlaylistPrivacy.parse(p.as(String).downcase) }
    if !privacy
      return Errors.error_json(400, "Invalid privacy setting.")
    end

    if Invidious::Database::Playlists.count_owned_by(user.email) >= 100
      return Errors.error_json(400, "User cannot have more than 100 playlists.")
    end

    begin
      playlist = Invidious::Playlists::Playlists.create_playlist(title, privacy, user)
    rescue ex : InfoException
      return Errors.error_json(400, ex)
    end
    env.response.headers["Location"] = "#{HOST_URL}/api/v1/auth/playlists/#{playlist.id}"
    env.response.status_code = 201
    {
      "title"      => title,
      "playlistId" => playlist.id,
    }.to_json
  end

  def self.update_playlist_attribute(env)
    env.response.content_type = "application/json"
    user = env.get("user").as(User)

    plid = env.params.url["plid"]?
    if !plid || plid.empty?
      return Errors.error_json(400, "A playlist ID is required")
    end

    playlist = Invidious::Database::Playlists.select(id: plid)
    if !playlist || playlist.author != user.email && playlist.privacy.private?
      return Errors.error_json(404, "Playlist does not exist.")
    end

    if !plid.starts_with?("IV") || playlist.author != user.email
      return Errors.error_json(403, "Only owned playlists can be edited.")
    end

    title = env.params.json["title"].try &.as(String).delete("<>").byte_slice(0, 150).scrub("") || playlist.title
    privacy = env.params.json["privacy"]?.try { |p| PlaylistPrivacy.parse(p.as(String).downcase) } || playlist.privacy
    description = env.params.json["description"]?.try &.as(String).delete("\r") || playlist.description

    if title != playlist.title ||
       privacy != playlist.privacy ||
       description != playlist.description
      updated = Time.utc
    else
      updated = playlist.updated
    end

    Invidious::Database::Playlists.update(plid, title, privacy, description, updated)

    env.response.status_code = 204
  end

  def self.delete_playlist(env)
    env.response.content_type = "application/json"
    user = env.get("user").as(User)

    plid = env.params.url["plid"]

    if !plid.starts_with?("IV") || Database::SavedPlaylists.exists?(user.email, plid)
      Database::SavedPlaylists.delete(user.email, plid)
      env.response.status_code = 204
      return
    end

    playlist = Invidious::Database::Playlists.select(id: plid)
    if !playlist || playlist.author != user.email && playlist.privacy.private?
      return Errors.error_json(404, "Playlist does not exist.")
    end

    if !plid.starts_with?("IV") || playlist.author != user.email
      return Errors.error_json(403, "Only owned playlists can be edited.")
    end

    Invidious::Database::Playlists.delete(plid)

    env.response.status_code = 204
  end

  def self.insert_video_into_playlist(env)
    env.response.content_type = "application/json"
    user = env.get("user").as(User)

    plid = env.params.url["plid"]

    playlist = Invidious::Database::Playlists.select(id: plid)
    if !playlist || playlist.author != user.email && playlist.privacy.private?
      return Errors.error_json(404, "Playlist does not exist.")
    end

    if !plid.starts_with?("IV") || playlist.author != user.email
      return Errors.error_json(403, "Only owned playlists can be edited.")
    end

    if playlist.index.size >= CONFIG.playlist_length_limit
      return Errors.error_json(400, "Playlist cannot have more than #{CONFIG.playlist_length_limit} videos")
    end

    video_id = env.params.json["videoId"].try &.as(String)
    # Sanity checks
    unless video_id && validate_video_id(video_id)
      return Errors.error_json(400, InvalidVideoID.new(video_id))
    end

    begin
      video = get_video(video_id)
    rescue ex : NotFoundException
      return Errors.error_json(404, ex)
    rescue ex
      return Errors.error_json(500, ex)
    end

    # Only an error was extracted (no metadata): there is nothing to add
    if video.error_only?
      return Errors.error_json(500, InfoException.new(HTML.unescape(video.subreason || video.reason || "Video unavailable")))
    end

    playlist_video = PlaylistVideo.new({
      title:          video.title,
      id:             video.id,
      author:         video.author,
      ucid:           video.ucid,
      length_seconds: video.length_seconds,
      published:      video.published,
      plid:           plid,
      live_now:       video.live_now,
      members_only:   video.members_only,
      index:          Random::Secure.rand(0_i64..Int64::MAX),
    })

    outcome, position = Invidious::Database::Playlists.append_video(plid, user.email, playlist_video)
    return Errors.error_json(404, "Playlist does not exist.") if outcome == :missing
    return Errors.error_json(403, "Only owned playlists can be edited.") if outcome == :forbidden
    return Errors.error_json(400, "Playlist cannot have more than #{CONFIG.playlist_length_limit} videos") if outcome == :full

    if count = Invidious::Videos::ViewCounts.from_item(video)
      playlist_video.views = count.value
      playlist_video.view_count_precision = count.precision
      playlist_video.view_count_type = count.kind
    end

    env.response.headers["Location"] = "#{HOST_URL}/api/v1/auth/playlists/#{plid}/videos/#{playlist_video.index.to_u64.to_s(16).upcase}"
    env.response.status_code = 201

    JSON.build do |json|
      playlist_video.to_json(json, index: position, locale: env.get("preferences").as(Preferences).locale)
    end
  end

  def self.delete_video_in_playlist(env)
    env.response.content_type = "application/json"
    user = env.get("user").as(User)

    plid = env.params.url["plid"]
    index = env.params.url["index"].to_i64(16)

    playlist = Invidious::Database::Playlists.select(id: plid)
    if !playlist || playlist.author != user.email && playlist.privacy.private?
      return Errors.error_json(404, "Playlist does not exist.")
    end

    if !plid.starts_with?("IV") || playlist.author != user.email
      return Errors.error_json(403, "Only owned playlists can be edited.")
    end

    if !playlist.index.includes? index
      return Errors.error_json(404, "Playlist does not contain index")
    end

    case Invidious::Database::Playlists.remove_video(plid, user.email, index)
    when :missing   then return Errors.error_json(404, "Playlist does not exist.")
    when :forbidden then return Errors.error_json(403, "Only owned playlists can be edited.")
    when :conflict  then return Errors.error_json(404, "Playlist does not contain index")
    end

    env.response.status_code = 204
  end

  # Invidious::Routing.patch "/api/v1/auth/playlists/:plid/videos/:index"
  # def modify_playlist_at(env)
  # TODO
  # end

  def self.get_tokens(env)
    env.response.content_type = "application/json"
    user = env.get("user").as(User)

    tokens = Invidious::Database::SessionIDs.select_all(user.email).select(&.[:session].starts_with?("v1:"))

    JSON.build do |json|
      json.array do
        tokens.each do |token|
          json.object do
            json.field "session", token[:session]
            json.field "issued", token[:issued].to_unix
          end
        end
      end
    end
  end

  def self.register_token(env)
    user = env.get("user").as(User)
    # Used by template bellow.
    # ameba:disable Lint/UselessAssign
    locale = env.get("preferences").as(Preferences).locale

    case env.request.headers["Content-Type"]?
    when "application/x-www-form-urlencoded"
      scopes = env.params.body.select { |k, _| k.match(/^scopes\[\d+\]$/) }.map { |_, v| v }
      callback_url = env.params.body["callbackUrl"]?
      expire = env.params.body["expire"]?.try &.to_i?
    when "application/json"
      scopes = env.params.json["scopes"].as(Array).map(&.as_s)
      callback_url = env.params.json["callbackUrl"]?.try &.as(String)
      expire = env.params.json["expire"]?.try &.as(Int64)
    else
      return Errors.error_json(400, "Invalid or missing header 'Content-Type'")
    end

    if callback_url && callback_url.empty?
      callback_url = nil
    end

    if callback_url
      callback_url = URI.parse(callback_url)
    end

    if sid = env.get?("sid").try &.as(String)
      env.response.content_type = "text/html"

      # Used by template bellow.
      # ameba:disable Lint/UselessAssign
      csrf_token = Invidious::Helpers::Tokens.generate_response(sid, {":authorize_token"}, HMAC_KEY, use_nonce: true)
      env.set "account_surface", true
      Invidious::Authentication.no_store(env)
      env.response.headers["Referrer-Policy"] = "no-referrer"
      return templated "user/authorize_token"
    else
      env.response.content_type = "application/json"

      superset_scopes = env.get("scopes").as(Array(String))

      authorized_scopes = [] of String
      scopes.each do |scope|
        if Invidious::Helpers::Tokens.scopes_include_scope(superset_scopes, scope)
          authorized_scopes << scope
        end
      end

      access_token = Invidious::Helpers::Tokens.generate_token(user.email, authorized_scopes, expire, HMAC_KEY, env.get("session").as(String))

      if callback_url
        access_token = URI.encode_www_form(access_token)

        if query = callback_url.query
          query = HTTP::Params.parse(query.not_nil!)
        else
          query = HTTP::Params.new
        end

        query["token"] = access_token
        callback_url.query = query.to_s

        env.redirect callback_url.to_s
      else
        access_token
      end
    end
  end

  def self.unregister_token(env)
    env.response.content_type = "application/json"

    scopes = env.get("scopes").as(Array(String))

    session = env.params.json["session"]?.try &.as(String)
    session ||= env.get("session").as(String)

    # Allow tokens to revoke other tokens with correct scope
    if session == env.get("session").as(String)
      Invidious::Database::SessionIDs.delete(sid: session, email: env.get("user").as(User).email)
    elsif Invidious::Helpers::Tokens.scopes_include_scope(scopes, "GET:tokens")
      Invidious::Database::SessionIDs.delete(sid: session, email: env.get("user").as(User).email)
    else
      return Errors.error_json(400, "Cannot revoke session #{session}")
    end

    env.response.status_code = 204
  end

  def self.notifications(env)
    env.response.content_type = "text/event-stream"

    raw_topics = env.params.body["topics"]? || env.params.query["topics"]?
    topics = raw_topics.try &.split(",").uniq!.first(1000)
    topics ||= [] of String

    Invidious::Helpers.create_notification_stream(env, topics, CONNECTION_CHANNEL)
  end
end
