require "./search_history_checks"
require "./playlist_rss_checks"
require "./ai_native_checks"
require "./channel_spoiler_native_checks"

def check_mobile_security
  CONFIG.login_enabled = true
  PG_DB.exec("DELETE FROM auth_rate_limits")
  password = "a separate mobile account password"
  store = Invidious::Database::Accounts
  sid = store.register("MobileAlice", password, Preferences.from_json(%({"save_player_pos":true,"dark_mode":"dark"})))
  email = Invidious::Database::SessionIDs.select_email(sid).not_nil!
  login = security_request("POST", "/api/v1/mobile/login", body: {username: "mobilealice", password: password}.to_json)
  check(login.response.status_code == 200, "Native sign-in failed")
  check(login.response.cookies.empty?, "Native sign-in issued a browser cookie")
  check(login.response.headers["Cache-Control"] == "private, no-store", "Native credentials may be cached")
  data = JSON.parse(login.get("test_result").as(String))
  login_time = Time.utc.to_unix
  token = data["accessToken"].as_s
  check_music_playback(token, email, sid)
  check_mobile_history_events(token, email, sid)
  check_mobile_dearrow(token, email, sid)
  check_mobile_sponsorblock(token, email, sid)
  check_mobile_preferences(token, email, sid)
  check_mobile_ai(token, email, sid)
  check_mobile_channel_spoilers(token, email, sid)
  check_mobile_blocking(token, email, sid)
  check_mobile_search_history(token, email)
  check_mobile_playlist_rss(token, email, sid)
  session = JSON.parse(token)["session"].as_s
  check(data["username"] == "MobileAlice", "Native sign-in returned internal account owner")
  check((data["expiresAt"].as_i64 - login_time - 30.days.total_seconds).abs < 3, "Native lifetime differs from 30 days")
  check(PG_DB.query_one("SELECT expires_at IS NOT NULL FROM session_ids WHERE id = $1", session, as: Bool), "Native database session has no expiry")
  check(security_request("GET", "/api/v1/auth/preferences", bearer: token).response.status_code == 200, "Native scopes reject preferences")
  check(security_request("GET", "/api/v1/auth/tokens", bearer: token).response.status_code == 403, "Native token gained token-manager access")
  expired_signature = JSON.parse(token).as_h
  expired_signature["expire"] = JSON::Any.new(Time.utc.to_unix - 1)
  expired_signature["signature"] = JSON::Any.new(Invidious::Helpers::Tokens.sign_token(HMAC_KEY, expired_signature))
  check(security_request("GET", "/api/v1/auth/preferences", bearer: expired_signature.to_json).response.status_code == 403, "Expired signature survived a valid database session")
  check(!Invidious::Helpers::Tokens.scopes_include_scope(JSON.parse(token)["scopes"].as_a.map(&.as_s), "POST:tokens/register"), "Native token can mint tokens")
  unknown = security_request("POST", "/api/v1/mobile/login", body: {username: "MissingMobile", password: "wrong"}.to_json)
  wrong = security_request("POST", "/api/v1/mobile/login", body: {username: "MobileAlice", password: "wrong"}.to_json)
  check(unknown.response.status_code == 401 && unknown.get("test_result") == wrong.get("test_result"), "Native login reveals account existence")
  check(security_request("POST", "/api/v1/mobile/login", body: "{}").response.status_code == 400, "Malformed native login accepted")
  check(security_request("POST", "/api/v1/mobile/login", body: "x" * 16_385).response.status_code == 400, "Oversized native login accepted")

  stored = JSON.parse(Invidious::Database::Users.preference_json(email)).as_h
  stored["future_setting"] = JSON.parse(%({"untouched":true}))
  Preferences::RETIRED_THEME_FIELDS.each { |key| stored[key] = JSON::Any.new("legacy") }
  PG_DB.exec("UPDATE users SET preferences = $1, watched = ARRAY['aaaaaaaaaaa','bbbbbbbbbbb','ccccccccccc'] WHERE email = $2", stored.to_json, email)
  Invidious::Database::PlaybackPositions.upsert(email, "aaaaaaaaaaa", 50)
  patch = security_request("PATCH", "/api/v1/auth/preferences", bearer: token, body: %({"save_player_pos":false,"watch_history":false}))
  check(patch.response.status_code == 200, "Native settings merge failed")
  after = JSON.parse(Invidious::Database::Users.preference_json(email)).as_h
  check(Preferences::RETIRED_THEME_FIELDS.none? { |key| after.has_key?(key) }, "Native sparse save retained obsolete theme fields")
  response = JSON.parse(patch.get("test_result").as(String)).as_h
  check(Preferences::RETIRED_THEME_FIELDS.none? { |key| response.has_key?(key) }, "Native sparse response exposed obsolete theme fields")
  check(after["future_setting"] == stored["future_setting"] && after["dark_mode"] == stored["dark_mode"], "Native settings destroyed unrelated preferences")
  check(Invidious::Database::PlaybackPositions.select_all(email).empty?, "Disabling positions failed to clear saved positions")
  {"visit", "complete"}.each do |event|
    check(security_request("POST", "/api/v1/auth/history/disabledvid?event=#{event}", bearer: token).response.status_code == 409,
      "A disabled history preference accepted #{event}")
  end
  { %({"theme":"dark"}), %({"watch_history":"false"}), "{}" }.each do |invalid|
    check(security_request("PATCH", "/api/v1/auth/preferences", bearer: token, body: invalid).response.status_code == 400, "Invalid preference patch accepted")
    check(JSON.parse(Invidious::Database::Users.preference_json(email)).as_h == after, "Rejected patch changed preferences")
  end
  PG_DB.exec("INSERT INTO watch_history (email, video_id, title, channel_name, length_seconds) VALUES ($1,'bbbbbbbbbbb','Saved title','Saved channel',123)", email)
  legacy = security_request("GET", "/api/v1/auth/history?page=1&max_results=2", bearer: token)
  check(JSON.parse(legacy.get("test_result").as(String)) == JSON.parse(%(["ccccccccccc","bbbbbbbbbbb"])), "Existing history API changed")
  detailed = security_request("GET", "/api/v1/auth/history?details=true&page=1&max_results=2", bearer: token)
  entries = JSON.parse(detailed.get("test_result").as(String)).as_a
  check(entries.size == 2 && entries[0]["video_id"] == "ccccccccccc" && entries[0]["title"]?.nil?, "Unavailable history entry was discarded or reordered")
  check(entries[1]["title"] == "Saved title" && entries[1]["length_seconds"] == 123, "Saved history metadata was lost")
  huge = security_request("GET", "/api/v1/auth/history?details=true&page=2147483647", bearer: token)
  check(JSON.parse(huge.get("test_result").as(String)).as_a.empty?, "Large history pagination overflowed")
  PG_DB.exec("UPDATE session_ids SET expires_at = now() - interval '1 second' WHERE id = $1", session)
  check(security_request("GET", "/api/v1/auth/preferences", bearer: token).response.status_code == 403, "Expired native database session survived")
  fresh = store.authenticate_mobile("MobileAlice", password).not_nil![:accessToken]
  refreshed_sid = store.change(email, sid, password, new_password: "a changed mobile account password").not_nil!
  check(Invidious::Database::SessionIDs.select_email(JSON.parse(fresh)["session"].as_s).nil?, "Credential change did not revoke native token")
  token = store.authenticate_mobile("MobileAlice", "a changed mobile account password").not_nil![:accessToken]
  check(security_request("POST", "/api/v1/auth/tokens/unregister", bearer: token, body: "{}").response.status_code == 204, "Native logout failed")
  check(Invidious::Database::SessionIDs.select_email(JSON.parse(token)["session"].as_s).nil?, "Native logout left token alive")
  11.times { store.throttle("auth-user:ratemobile", 10, 900) }
  limited = security_request("POST", "/api/v1/mobile/login", body: {username: "RateMobile", password: "wrong"}.to_json)
  check(limited.response.status_code == 429 && limited.response.headers["Retry-After"].to_i > 0, "Native login bypassed shared throttle")
  CONFIG.login_enabled = false
  check(security_request("POST", "/api/v1/mobile/login", body: {username: "MobileAlice", password: password}.to_json).response.status_code == 403, "Native sign-in bypassed login switch")
  CONFIG.login_enabled = true
  legacy_sid = store.register("Legacy Mobile !", password, Preferences.from_json("{}"))
  legacy_email = Invidious::Database::SessionIDs.select_email(legacy_sid).not_nil!
  PG_DB.exec("UPDATE users SET password = $1, credential_version = 1 WHERE email = $2", Crypto::Bcrypt::Password.create("old", cost: 4).to_s, legacy_email)
  check(store.authenticate_mobile("legacy mobile !", "old") != nil, "Native login rejected legacy credentials")

  race_sid = store.register("MobileRace", password, Preferences.from_json("{}"))
  race_email = Invidious::Database::SessionIDs.select_email(race_sid).not_nil!
  outcomes = Channel(String?).new(3)
  3.times do
    spawn { outcomes.send(store.authenticate_mobile("MobileRace", password).try(&.[:accessToken])) }
  end
  check(store.change(race_email, race_sid, password, new_password: "a changed racing mobile password") != nil, "Concurrent credential change failed")
  3.times do
    if issued = outcomes.receive
      check(Invidious::Database::SessionIDs.select_email(JSON.parse(issued)["session"].as_s).nil?, "A concurrently issued native token escaped credential revocation")
    end
  end
  puts "Native sign-in, least privilege, expiry, revocation, settings preservation and history API passed"
end

def check_mobile_history_events(token, email, sid)
  visit, legacy = {"historyevt1", "historyevt2"}
  path = "/api/v1/auth/history/#{visit}"
  reader = Invidious::Helpers::Tokens.generate_token(email, ["GET:playback"], nil, HMAC_KEY, sid)
  check(security_request("POST", "#{path}?event=visit", bearer: reader).response.status_code == 403, "History event bypassed the write scope")
  check(security_request("POST", "#{path}?event=unknown", bearer: token).response.status_code == 400, "Invalid history event accepted")
  check(security_request("POST", "#{path}?event=visit", bearer: token).response.status_code == 204, "Visit was rejected")
  response = security_request("GET", "/api/v1/auth/playback", bearer: token)
  payload = JSON.parse(response.get("test_result").as(String))
  check(payload["historyEvents"].as_bool && payload["watched"].as_a.any?(&.== visit) && payload["completed"].as_a.none?(&.== visit), "A visit was not advertised or implied completion")
  PG_DB.exec("UPDATE watch_history SET latest_watched = '2025-01-01' WHERE email=$1 AND video_id=$2", email, visit)
  2.times do
    check(security_request("POST", "#{path}?event=complete", bearer: token).response.status_code == 204, "Completion was rejected")
  end
  entry = Invidious::Database::WatchHistory.select_all(email).find(&.video_id.==(visit)).not_nil!
  check(entry.completed && entry.latest_watched == "2025-01-01", "Completion did not preserve the original visit date")
  check(security_request("POST", "/api/v1/auth/history/#{legacy}", bearer: token).response.status_code == 204, "Legacy mark watched was rejected")
  check(Invidious::Database::WatchHistory.completed_ids(email).to_set == {visit, legacy}.to_set, "Explicit and legacy completion marks did not agree")
  check(security_request("DELETE", path, bearer: token).response.status_code == 204, "Removal was rejected")
  check(Invidious::Database::WatchHistory.completed_ids(email) == [legacy], "Removing history kept a completion mark")
ensure
  user = Invidious::Database::Users.select!(email: email)
  {visit, legacy}.each { |id| Invidious::Database::Users.mark_unwatched(user, id) if id }
end

def check_music_playback(token, email, sid)
  positions = Invidious::Database::PlaybackPositions
  videos = Invidious::Database::Videos
  music, ordinary, empty, cold, new_music = {"musicresume", "otherresume", "emptyresume", "coldresume1", "newmusicvid"}
  raw = JSON.parse(File.read("mocks/video/regular_mrbeast.player.json")).as_h
  raw.merge!(JSON.parse(File.read("mocks/video/regular_mrbeast.next.json")).as_h)
  info = Invidious::Videos::Parser.parse_video_info(music, raw)
  info["version"] = JSON::Any.new(Video::SCHEMA_VERSION.to_i64)
  info["streamingData"] = JSON.parse(%({"formats":[{"itag":18,"mimeType":"video/mp4","quality":"medium","url":"https://fixture.googlevideo.com/videoplayback"}],
    "adaptiveFormats":[{"itag":140,"mimeType":"audio/mp4","bitrate":128000,"url":"https://fixture.googlevideo.com/videoplayback"}]}))
  {music => "  mUsIc  ", ordinary => "Entertainment", empty => "", new_music => "Music"}.each do |id, genre|
    video = Video.new({id: id, info: info.dup, updated: Time.utc})
    video.genre = genre
    videos.insert(video)
  end
  {music, ordinary, cold}.each { |id| positions.upsert(email, id, 42) }
  music_timestamp = positions.select(email, music).not_nil![:updated_at]
  ordinary_timestamp = positions.select(email, ordinary).not_nil![:updated_at]
  path = "/api/v1/auth/playback"

  {"/watch?v=", "/embed/"}.each do |page|
    separator = page.starts_with?("/watch") ? "&" : "?"
    {nil, sid}.each do |browser_sid|
      response = security_request("GET", "#{page}#{music}#{separator}save_player_pos=1&t=30&quality=medium&listen=1", sid: browser_sid)
      check(response.response.status_code == 200, "Music playback route #{page} returned #{response.response.status_code}")
      data = JSON.parse(response.get("test_result").as(String).match(/<script id="video_data"[^>]*>(.*?)<\/script>/m).not_nil![1])
      check(data["skip_playback_position"].as_bool && !data["playback_sync"].as_bool && data["playback_position"].raw.nil?, "Music route sent saved progress")
      check(data["record_completion"].as_bool == !!browser_sid, "Completion must follow account history even when Music skips resume")
      check(data["params"]["listen"].as_bool && data["params"]["video_start"].as_f == 30, "Music route lost audio-only playback or the explicit timestamp")
    end
    response = security_request("GET", "#{page}#{ordinary}#{separator}quality=medium", sid: sid)
    data = JSON.parse(response.get("test_result").as(String).match(/<script id="video_data"[^>]*>(.*?)<\/script>/m).not_nil![1])
    check(!data["skip_playback_position"].as_bool && data["playback_sync"].as_bool && data["playback_position"].as_i == 42, "Ordinary video lost saved progress")
  end
  bulk = security_request("GET", path, bearer: token)
  payload = JSON.parse(bulk.get("test_result").as(String))
  check(payload["positions"] == JSON.parse(%({"#{ordinary}":42})), "Bulk playback exposed Music or an unclassified legacy position")
  check(payload["watched"].as_a.includes?(JSON::Any.new(music)), "Music playback failed to record watch history")
  check(payload["completed"].as_a.empty?, "Opening watch pages must not return completed videos")
  check(positions.select(email, music).not_nil![:resume_eligible] == false, "Bulk playback failed to record Music's eligibility")
  check(positions.select(email, ordinary).not_nil![:resume_eligible] == true, "Bulk playback failed to record ordinary eligibility")
  check(positions.select(email, music).not_nil![:updated_at] == music_timestamp, "Genre classification modified Music's timestamp")
  check(positions.select(email, ordinary).not_nil![:updated_at] == ordinary_timestamp, "Genre classification modified the ordinary timestamp")
  check(security_request("GET", "#{path}/#{music}", bearer: token).response.status_code == 404, "Single playback read exposed Music")

  csrf = Invidious::Helpers::Tokens.generate_response(sid, {":watch_ajax"}, HMAC_KEY)
  completion_path = "/watch_ajax?action=complete_progress&redirect=false&id=#{music}"
  check(security_request("POST", completion_path, sid: sid).response.status_code == 400, "Completion accepted a missing CSRF token")
  completion_body = URI::Params.encode({"csrf_token" => csrf})
  2.times do
    completion = security_request("POST", completion_path, sid: sid, body: completion_body, content_type: "application/x-www-form-urlencoded")
    check(completion.response.status_code == 200, "Completion did not acknowledge")
  end
  completed = security_request("GET", path, bearer: token)
  check(JSON.parse(completed.get("test_result").as(String))["completed"].as_a == [JSON::Any.new(music)], "Bulk playback must return completion independently of Music resume")

  body = URI::Params.encode({"csrf_token" => csrf, "position" => "99"})
  ajax = security_request("POST", "/watch_ajax?action=set_progress&redirect=false&id=#{music}", sid: sid, body: body, content_type: "application/x-www-form-urlencoded")
  check(ajax.response.status_code == 200, "Music save from an older browser tab did not acknowledge")
  {music, new_music, ordinary, empty}.each do |id|
    check(security_request("PUT", "#{path}/#{id}", bearer: token, body: %({"position":99})).response.status_code == 204, "Valid playback save did not acknowledge")
  end
  check(positions.select(email, music).not_nil![:position_seconds] == 42, "A save overwrote the archived Music position")
  check(positions.select(email, new_music).nil?, "Music save inserted a new row")
  check(positions.select(email, cold).not_nil![:resume_eligible].nil?, "Bulk read verified an uncached row")

  {music, ordinary, empty}.each { |id| videos.delete(id) }
  check(security_request("GET", "#{path}/#{music}", bearer: token).response.status_code == 404, "Music position reappeared after cache eviction")
  {ordinary, empty}.each do |id|
    result = security_request("GET", "#{path}/#{id}", bearer: token)
    check(result.response.status_code == 200 && JSON.parse(result.get("test_result").as(String))["position"].as_i == 99, "Verified position lost after cache eviction")
  end
  bulk = security_request("GET", path, bearer: token)
  check(JSON.parse(bulk.get("test_result").as(String))["positions"] == JSON.parse(%({"#{ordinary}":99,"#{empty}":99})), "Bulk positions regressed after cache eviction")
  # Exercise the SABR-era minimal error record deterministically, without a
  # request to YouTube for an invented video ID.
  error_info = {"version" => JSON::Any.new(Video::SCHEMA_VERSION.to_i64), "reason" => JSON::Any.new("Fixture metadata unavailable")}
  videos.insert(Video.new({id: cold, info: error_info, updated: Time.utc}))
  check(security_request("GET", "#{path}/#{cold}", bearer: token).response.status_code == 503, "Unclassified cold position was exposed when metadata failed")
  check(positions.select(email, cold).not_nil![:resume_eligible].nil?, "Error-only metadata classified a cold position")
  check(security_request("PUT", "#{path}/#{cold}", bearer: token, body: %({"position":99})).response.status_code == 503, "Failed genre lookup acknowledged a save")
  check(positions.select(email, cold).not_nil![:position_seconds] == 42, "Failed lookup overwrote existing unclassified progress")
  puts "Music playback eligibility, web routes, legacy entries, cache eviction, and metadata failures passed"
ensure
  {music, ordinary, empty, cold, new_music}.each do |id|
    next unless id
    positions.try &.delete(email, id)
    videos.try &.delete(id)
  end
  user = Invidious::Database::Users.select!(email: email)
  {music, ordinary}.each do |id|
    Invidious::Database::Users.mark_unwatched(user, id) if id
  end
end

def check_mobile_preferences(token, email, sid)
  check_mobile_seek_interval(token, email, sid)
  check_mobile_original_titles(token, email, sid)
  path = "/api/v1/auth/preferences"
  before = JSON.parse(Invidious::Database::Users.preference_json(email)).as_h
  before["future_native_settings"] = JSON.parse(%({"preserve":[1,2,3]}))
  PG_DB.exec("UPDATE users SET preferences = $1 WHERE email = $2", before.to_json, email)
  body = %({"autoplay":false,"continue":true,"continue_autoplay":false,"video_loop":true,"listen":true,"local":true,"speed":1.5,"quality_dash":"720p",
    "dark_mode":"dark","ui_density":"compact","thin_mode":true,"default_home":"Trending",
    "feed_menu":["Trending","Popular","Subscriptions","Playlists"],"region":"ID",
    "captions":["Indonesian","English (auto-generated)",""],"comments":["youtube",""],
    "related_videos":false,"extend_desc":true,"show_member_videos":true,"max_results":60,"sort":"channel name",
    "latest_only":true,"unseen_only":true,"notifications_only":true,"default_playlist":null})
  patch = security_request("PATCH", path, bearer: token, body: body)
  check(patch.response.status_code == 200, "Native core preference patch failed")
  after = JSON.parse(Invidious::Database::Users.preference_json(email)).as_h
  JSON.parse(body).as_h.each { |key, value| check(after[key] == value, "Native preference #{key} was not saved") }
  before.each { |key, value| check(after[key] == value, "Native core settings overwrote #{key}") unless JSON.parse(body).as_h.has_key?(key) }
  read = security_request("GET", path, bearer: token)
  check(JSON.parse(read.get("test_result").as(String)).as_h["captions"] == after["captions"], "Shared caption priorities were not returned")
  other_accounts = PG_DB.query_all("SELECT email, preferences FROM users WHERE email <> $1", email, as: {String, String})
  {"auto", "av1", "h264"}.each do |codec|
    previous = JSON.parse(Invidious::Database::Users.preference_json(email)).as_h
    result = security_request("PATCH", path, bearer: token, body: {video_codec: codec}.to_json)
    check(result.response.status_code == 200, "Native codec patch failed")
    saved = JSON.parse(Invidious::Database::Users.preference_json(email)).as_h
    previous.each { |key, value| check(saved[key] == value, "Codec patch overwrote #{key}") unless key == "video_codec" }
    check(Invidious::Database::Users.select!(email: email).preferences.video_codec == codec, "Android codec was not visible to the web account")
    csrf = Invidious::Helpers::Tokens.generate_response(sid, {"POST:preferences"}, HMAC_KEY)
    result = security_request("POST", "/preferences", sid: sid,
      body: URI::Params.encode({"video_codec" => codec, "csrf_token" => csrf}), content_type: "application/x-www-form-urlencoded")
    check(result.response.status_code == 302, "Web codec form failed")
    read = security_request("GET", path, bearer: token)
    check(JSON.parse(read.get("test_result").as(String))["video_codec"].as_s == codec, "Web codec was not returned to Android")
    other_accounts.each { |owner, preferences| check(Invidious::Database::Users.preference_json(owner) == preferences, "Codec sync changed another account") }
  end
  {"original", "original_stable", "id", "pt-BR", "es-419", "zh-Hans"}.each do |preference|
    previous = JSON.parse(Invidious::Database::Users.preference_json(email)).as_h
    result = security_request("PATCH", path, bearer: token, body: {preferred_audio: preference}.to_json)
    check(result.response.status_code == 200, "Native preferred audio patch failed")
    saved = JSON.parse(Invidious::Database::Users.preference_json(email)).as_h
    previous.each { |key, value| check(saved[key] == value, "Audio patch overwrote #{key}") unless key == "preferred_audio" }
    check(Invidious::Database::Users.select!(email: email).preferences.preferred_audio == preference, "Android audio was not visible to the web account")
    csrf = Invidious::Helpers::Tokens.generate_response(sid, {"POST:preferences"}, HMAC_KEY)
    result = security_request("POST", "/preferences", sid: sid,
      body: URI::Params.encode({"preferred_audio" => preference, "csrf_token" => csrf}), content_type: "application/x-www-form-urlencoded")
    check(result.response.status_code == 302, "Web preferred audio form failed")
    read = security_request("GET", path, bearer: token)
    check(JSON.parse(read.get("test_result").as(String))["preferred_audio"].as_s == preference, "Web audio was not returned to Android")
    other_accounts.each { |owner, preferences| check(Invidious::Database::Users.preference_json(owner) == preferences, "Audio sync changed another account") }
  end
  after = JSON.parse(Invidious::Database::Users.preference_json(email)).as_h
  [%({"continue":"true"}), %({"continue_autoplay":null}), %({"video_loop":1}), %({"speed":0,"related_videos":true}), %({"region":"invalid"}), %({"captions":["<script>"]}),
   %({"max_results":1501}), %({"feed_menu":["unknown"]}), %({"comments":["other"]}), %({"video_codec":"vp9"}), %({"video_codec":null}),
   %({"video_codec":true}), %({"video_codec":123}), %({"video_codec":[]}), %({"video_codec":{}}), %({"video_codec":"AV1"}), %({"preferred_audio":"unknown","speed":1.25}), %({"preferred_audio":"PT_br"}),
   %({"preferred_audio":null}), %({"preferred_audio":true}), %({"preferred_audio":123}), %({"preferred_audio":[]}), %({"preferred_audio":{}})].each do |invalid|
    check(security_request("PATCH", path, bearer: token, body: invalid).response.status_code == 400, "Invalid native core preferences accepted")
    check(JSON.parse(Invidious::Database::Users.preference_json(email)).as_h == after, "Rejected native settings partially applied")
  end
  check(security_request("PATCH", path, sid: sid, body: %({"speed":1})).response.status_code == 403, "Native core settings bypassed browser CSRF")
  puts "Native core settings, shared reads, unknown preference preservation, atomic rejection and CSRF passed"
end

def check_mobile_seek_interval(token, email, sid)
  path = "/api/v1/auth/preferences"
  others = PG_DB.query_all("SELECT email, preferences FROM users WHERE email <> $1", email, as: {String, String})
  Invidious::Videos::SeekPreferences::CHOICES.each do |seconds|
    previous = JSON.parse(Invidious::Database::Users.preference_json(email)).as_h
    result = security_request("PATCH", path, bearer: token, body: {seek_seconds: seconds}.to_json)
    check(result.response.status_code == 200, "Native seek interval patch failed")
    saved = JSON.parse(Invidious::Database::Users.preference_json(email)).as_h
    previous.each { |key, value| check(saved[key] == value, "Seek interval patch overwrote #{key}") unless key == "seek_seconds" }
    check(Invidious::Database::Users.select!(email: email).preferences.seek_seconds == seconds, "Android seek interval missing from web account")
    result = security_request("PATCH", path, bearer: token, body: %({"speed":1.5}))
    check(result.response.status_code == 200, "Unrelated sparse seek save failed")
    check(JSON.parse(result.get("test_result").as(String))["seek_seconds"].as_i == seconds, "Sparse patch erased seek interval")
    csrf = Invidious::Helpers::Tokens.generate_response(sid, {"POST:preferences"}, HMAC_KEY)
    result = security_request("POST", "/preferences", sid: sid,
      body: URI::Params.encode({"csrf_token" => csrf}), content_type: "application/x-www-form-urlencoded")
    check(result.response.status_code == 302, "Older web form failed")
    read = security_request("GET", path, bearer: token)
    check(JSON.parse(read.get("test_result").as(String))["seek_seconds"].as_i == seconds, "Older web form erased seek interval")
    web_seconds = seconds == 5 ? 30 : 5
    csrf = Invidious::Helpers::Tokens.generate_response(sid, {"POST:preferences"}, HMAC_KEY)
    result = security_request("POST", "/preferences", sid: sid,
      body: URI::Params.encode({"seek_seconds" => web_seconds.to_s, "csrf_token" => csrf}), content_type: "application/x-www-form-urlencoded")
    check(result.response.status_code == 302, "Web seek interval form failed")
    read = security_request("GET", path, bearer: token)
    check(JSON.parse(read.get("test_result").as(String))["seek_seconds"].as_i == web_seconds, "Web seek interval missing from Android read")
    before_invalid = Invidious::Database::Users.preference_json(email)
    {"0", "15", "5.0", "5.5", "null", "true", %q("20"), "[]", "{}"}.each do |raw|
      invalid = security_request("PATCH", path, bearer: token, body: %({"speed":2,"seek_seconds":#{raw}}))
      check(invalid.response.status_code == 400, "Invalid seek interval accepted")
      check(Invidious::Database::Users.preference_json(email) == before_invalid, "Invalid interval partially applied")
    end
    others.each { |owner, preferences| check(Invidious::Database::Users.preference_json(owner) == preferences, "Seek interval changed another account") }
  end
  puts "Seek interval native/web account roundtrips, old forms, sparse saves, validation and isolation passed"
end

def check_mobile_sponsorblock(token, email, sid)
  path = "/api/v1/auth/preferences"
  id = "UC" + "a" * 22
  other = "UC" + "b" * 22
  stored = JSON.parse(Invidious::Database::Users.preference_json(email)).as_h
  stored["future_sponsorblock_test"] = JSON.parse(%({"keep":true}))
  stored["sponsorblock_channel_overrides"] = JSON.parse({id => {name: "Studio", enabled: false, modes: {intro: "manual"}}, other => {name: "Other", enabled: true, modes: {} of String => String}}.to_json)
  PG_DB.exec("UPDATE users SET preferences = $1 WHERE email = $2", stored.to_json, email)
  patch = {sponsorblock_enabled: true, sponsorblock_modes: {sponsor: "auto"}, sponsorblock_colors: {sponsor: "#123456"},
           sponsorblock_channel_overrides: {id => {enabled: nil, modes: {intro: "marker"}}}}.to_json
  result = security_request("PATCH", path, bearer: token, body: patch)
  check(result.response.status_code == 200, "SponsorBlock patch failed")
  raw = JSON.parse(Invidious::Database::Users.preference_json(email))
  prefs = Preferences.from_json(raw.to_json)
  check(prefs.sponsorblock_enabled && prefs.sponsorblock_modes["sponsor"] == "auto" && prefs.sponsorblock_colors["sponsor"] == "#123456", "Global SponsorBlock values differ")
  check(prefs.sponsorblock_channel_overrides[id].name == "Studio" && prefs.sponsorblock_channel_overrides[id].enabled.nil? && prefs.sponsorblock_channel_overrides[id].modes == {"intro" => "marker"}, "Channel replacement/inheritance failed")
  check(raw["future_sponsorblock_test"]["keep"].as_bool && raw["dearrow_enabled"] == stored["dearrow_enabled"] && raw["dark_mode"] == stored["dark_mode"], "SponsorBlock destroyed unrelated preferences")
  check(prefs.sponsorblock_channel_overrides.has_key?(other), "SponsorBlock lost other channels")
  before = raw.to_json
  { %({"sponsorblock_modes":{"intro":"wrong"}}), %({"sponsorblock_colors":{"intro":"red"}}), %({"sponsorblock_enabled":"true"}), %({"sponsorblock_channel_overrides":{"UCbad":null}}), "x" * 16_385 }.each do |invalid|
    check(security_request("PATCH", path, bearer: token, body: invalid).response.status_code == 400, "Invalid SponsorBlock update accepted")
    check(Invidious::Database::Users.preference_json(email) == before, "Rejected SponsorBlock patch changed settings")
  end
  check(security_request("PATCH", path, body: patch).response.status_code == 403, "Guest SponsorBlock account write accepted")
  check(security_request("PATCH", path, sid, body: patch).response.status_code == 403, "Cookie SponsorBlock write bypassed CSRF")
  # A pre-existing token with the original preference scopes remains sufficient.
  old_token = Invidious::Helpers::Tokens.generate_token(email, ["GET:preferences", "PATCH:preferences"], nil, HMAC_KEY, sid)
  check(security_request("PATCH", path, bearer: old_token, body: %({"sponsorblock_modes":{"intro":"auto"}})).response.status_code == 200, "SponsorBlock required new token permissions")
  csrf = JSON.parse(security_request("GET", "/api/v1/auth/csrf", sid).get("test_result").as(String))["csrfToken"].as_s
  check(security_request("PATCH", path, sid, body: %({"sponsorblock_colors":{"intro":"#abcdef"}}), csrf: csrf).response.status_code == 200, "Valid cookie SponsorBlock write failed")
  signals = Channel(Int32).new(2)
  spawn { signals.send(security_request("PATCH", path, bearer: token, body: %({"sponsorblock_modes":{"outro":"marker"}})).response.status_code) }
  spawn { signals.send(security_request("PATCH", path, bearer: token, body: %({"sponsorblock_colors":{"outro":"#654321"}})).response.status_code) }
  2.times { check(signals.receive == 200, "Concurrent SponsorBlock patch failed") }
  raw = JSON.parse(Invidious::Database::Users.preference_json(email))
  check(raw["sponsorblock_modes"]["outro"].as_s == "marker" && raw["sponsorblock_colors"]["outro"].as_s == "#654321", "Concurrent SponsorBlock delta lost")
  missing = "UC" + "c" * 22
  before = raw.to_json
  check(security_request("PATCH", path, bearer: token, body: {sponsorblock_enabled: false, sponsorblock_channel_overrides: {missing => {enabled: true}}}.to_json).response.status_code == 502, "Channel lookup failure not reported")
  check(Invidious::Database::Users.preference_json(email) == before, "Failed channel lookup partly applied")
  check(security_request("PATCH", path, bearer: token, body: {sponsorblock_channel_overrides: {id => nil}}.to_json).response.status_code == 200, "Channel reset failed")
  prefs = Preferences.from_json(Invidious::Database::Users.preference_json(email))
  check(!prefs.sponsorblock_channel_overrides.has_key?(id) && prefs.sponsorblock_channel_overrides.has_key?(other), "Channel reset changed other channels")
  read = security_request("GET", path, bearer: token)
  check(Preferences.from_json(read.get("test_result").as(String)).sponsorblock_modes == prefs.sponsorblock_modes, "Web/native SponsorBlock preferences differ")
  puts "Native SponsorBlock preferences, inheritance, isolation, scopes, CSRF and concurrent deltas passed"
end

def check_mobile_dearrow(token, email, sid)
  saved_key = CONFIG.dearrow_identity_key
  CONFIG.dearrow_identity_key = "ab" * 32
  path = "/api/v1/auth/dearrow/abcdefghijk"
  identity_path = "/api/v1/auth/dearrow/identity"
  before_writes = DEARROW_TEST_WRITES.size
  before_preferences = Invidious::Database::Users.preference_json(email)
  state = security_request("GET", identity_path, bearer: token)
  check(state.response.status_code == 200 && state.response.headers["Cache-Control"] == "private, no-store", "DeArrow status rejected or cached")
  check(JSON.parse(state.get("test_result").as(String)) == JSON.parse(%({"ready":true,"configured":false})), "Status created or disclosed an identity")
  check(security_request("POST", path, body: %({"action":"submit","title":"Draft","confirmed":true})).response.status_code == 403, "Anonymous contribution accepted")
  old_token = Invidious::Helpers::Tokens.generate_token(email, ["GET:preferences"], nil, HMAC_KEY, sid)
  check(security_request("GET", identity_path, bearer: old_token).response.status_code == 403, "Older token gained DeArrow access")
  check(security_request("PUT", identity_path, sid, body: %({"privateId":""})).response.status_code == 403, "Cookie identity write bypassed CSRF")
  {"{}", %({"privateId":"short"}), %({"privateId":false}), "x" * 16_385}.each do |body|
    check(security_request("PUT", identity_path, bearer: token, body: body).response.status_code == 400, "Malformed private identity accepted")
  end
  imported = "c" * 64
  check(security_request("PUT", identity_path, bearer: token, body: {privateId: imported}.to_json).response.status_code == 200, "Native identity import failed")
  check(security_request("PUT", identity_path, bearer: token, body: %({"privateId":""})).response.status_code == 200, "Blank identity import failed")
  check(Invidious::Database::DeArrowIdentities.identity(email, CONFIG.dearrow_identity_key) == imported, "Blank import replaced identity")
  check(!PG_DB.query_one("SELECT ciphertext FROM dearrow_identities WHERE email = $1", email, as: String).includes?(imported), "Native identity stored plaintext")
  result = security_request("GET", path + "/submissions", bearer: token)
  check(result.response.headers["Cache-Control"] == "private, no-store", "Native submissions may be cached")
  titles = JSON.parse(result.get("test_result").as(String))["titles"].as_a
  check(titles.map { |item| item["UUID"].as_s } == ["original", "proposal", "locked"], "Native title order changed")
  check(!result.get("test_result").as(String).includes?(imported), "Private identity appeared in titles")
  {% for body in ["{}", "{\"action\":\"submit\",\"title\":\"Draft\",\"confirmed\":\"true\"}", "{\"action\":\"submit\",\"title\":\"Draft\",\"confirmed\":false}", "{\"action\":\"upvote\",\"original\":\"true\"}"] %}
    check(security_request("POST", path, bearer: token, body: {{body}}).response.status_code == 400, "Malformed action accepted")
  {% end %}
  check(security_request("POST", path, bearer: token, body: {action: "submit", title: "a" * 111, confirmed: true}.to_json).response.status_code == 400, "Oversized title accepted")
  check(security_request("POST", path, bearer: token, body: {action: "submit", title: "two\nlines", confirmed: true}.to_json).response.status_code == 400, "Multiline title accepted")
  check(security_request("POST", path, bearer: token, body: %({"action":"downvote","uuid":"locked"})).response.status_code == 403, "Locked native vote accepted")
  check(security_request("POST", path, bearer: token, body: %({"action":"upvote","uuid":"gone"})).response.status_code == 409, "Stale native vote accepted")
  check(DEARROW_TEST_WRITES.size == before_writes, "Rejected request wrote upstream")
  check(security_request("POST", path, bearer: token, body: %({"action":"submit","title":"  A clear title  ","confirmed":true})).response.status_code == 200, "Native proposal failed")
  check(security_request("POST", path, bearer: token, body: %({"action":"downvote","uuid":"proposal"})).response.status_code == 200, "Native vote failed")
  check(security_request("POST", path, bearer: token, body: %({"action":"upvote","original":true})).response.status_code == 200, "Original vote failed")
  writes = DEARROW_TEST_WRITES.last(3).map { |body| JSON.parse(body) }
  check(writes.all? { |body| body["userID"].as_s == imported && !body["autoLock"].as_bool && !body["thumbnail"]? }, "Native and web identities/semantics differ")
  check(writes[0]["title"]["title"].as_s == "A clear title" && writes[1]["title"]["title"].as_s == "Exact >proposal" && writes[2]["title"]["original"].as_bool, "Native title resolution changed")
  state = security_request("GET", identity_path, bearer: token).get("test_result").as(String)
  check(!state.includes?(imported) && JSON.parse(state)["configured"].as_bool, "Private ID returned by status")
  check(Invidious::Database::Users.preference_json(email) == before_preferences, "Identity import changed preferences")
  patch = security_request("PATCH", "/api/v1/auth/preferences", bearer: token, body: %({"dearrow_enabled":true,"dearrow_show_original":false}))
  check(patch.response.status_code == 200, "DeArrow preference patch failed")
  prefs = JSON.parse(Invidious::Database::Users.preference_json(email))
  check(prefs["dearrow_enabled"].as_bool && !prefs["dearrow_show_original"].as_bool && prefs["dark_mode"].as_s == "dark" && prefs["save_player_pos"].as_bool, "DeArrow patch lost unrelated settings")
  CONFIG.dearrow_identity_key = ""
  check(security_request("POST", path, bearer: token, body: %({"action":"submit","title":"Draft","confirmed":true})).response.status_code == 503, "Unavailable storage accepted native write")
  check(!JSON.parse(security_request("GET", identity_path, bearer: token).get("test_result").as(String))["ready"].as_bool, "Missing key reported ready")
  CONFIG.dearrow_identity_key = saved_key
  puts "Native DeArrow authentication, shared identity, validation, voting and settings passed"
end

def check_mobile_blocking(token, email, sid)
  path = "/api/v1/auth/blocked_channels"
  first = "UC" + "a" * 22
  second = "UC" + "b" * 22
  before = Invidious::Database::Users.preference_json(email)
  reader = Invidious::Helpers::Tokens.generate_token(email, ["GET:preferences"], nil, HMAC_KEY, sid)
  check(security_request("GET", path, bearer: reader).response.status_code == 403, "Old scope gained blocking access")
  check(security_request("GET", path).response.status_code == 403, "Guest block list readable")
  check(security_request("POST", "#{path}/#{first}", bearer: reader, body: "{}").response.status_code == 403, "Old token can block channels")
  check(security_request("POST", "#{path}/#{first}", sid: sid, body: "{}").response.status_code == 403, "Block write bypassed browser CSRF")
  check(security_request("DELETE", "#{path}/#{first}", sid: sid).response.status_code == 403, "Unblock write bypassed browser CSRF")
  2.times do
    check(security_request("POST", "#{path}/#{first}", bearer: token, body: %({"name":" Zeta "})).response.status_code == 204, "Native block failed")
  end
  check(Database::BlockedChannels.list(email) == [{first, "Zeta"}], "Block was not idempotent or name was not trimmed")
  check(security_request("POST", "#{path}/#{second}", bearer: token, body: %({"name":"Alpha"})).response.status_code == 204, "Second native block failed")
  read = security_request("GET", path, bearer: token)
  check(read.response.headers["Cache-Control"] == "private, no-store", "Block list may be cached publicly")
  channels = JSON.parse(read.get("test_result").as(String)).as_a
  check(channels.map(&.["authorId"].as_s) == [second, first], "Native manager order differs from website")
  other_sid = Database::Accounts.register("BlockedOther", "a separate blocking password", Preferences.from_json("{}"))
  check(JSON.parse(security_request("GET", path, sid: other_sid).get("test_result").as(String)).as_a.empty?, "Block list leaked across accounts")
  csrf = JSON.parse(security_request("GET", "/api/v1/auth/csrf", sid).get("test_result").as(String))["csrfToken"].as_s
  check(security_request("DELETE", "#{path}/#{first}", sid: sid, csrf: csrf).response.status_code == 204, "Valid cookie unblock failed")
  # The website and native API share one table and ordinary website mutations.
  web = context("POST", "/blocked_channels?redirect=false", {"ucid" => first, "action" => "block", "name" => "Web channel", "csrf_token" => Invidious::Helpers::Tokens.generate_response(sid, {":blocked_channels"}, HMAC_KEY)}, "SID=#{sid}")
  web.set "user", Database::Users.select!(email: email)
  web.set "sid", sid
  Invidious::Routes::BlockedChannels.update(web)
  check(web.response.status_code == 200 && Database::BlockedChannels.ids(email).includes?(first), "Website did not share native block state")
  check(JSON.parse(security_request("GET", path, bearer: token).get("test_result").as(String)).as_a.size == 2, "Native API did not see web block")
  [%({"name":false}), %({"name":null}), %({"name":2}), %({"unexpected":true}), "x" * 16_385].each do |invalid|
    check(security_request("POST", "#{path}/#{first}", bearer: token, body: invalid).response.status_code == 400, "Invalid block payload accepted")
  end
  {"bad", "UCshort", first + "x"}.each do |invalid|
    check(security_request("POST", "#{path}/#{invalid}", bearer: token, body: "{}").response.status_code == 400, "Invalid channel ID accepted")
    check(security_request("DELETE", "#{path}/#{invalid}", bearer: token).response.status_code == 400, "Invalid unblock ID accepted")
  end
  {first, second}.each do |id|
    2.times { check(security_request("DELETE", "#{path}/#{id}", bearer: token).response.status_code == 204, "Unblock was not idempotent") }
  end
  check(Database::BlockedChannels.ids(email).empty?, "Unblock failed to update shared table")
  check(security_request("POST", "#{path}/#{first}", bearer: token, body: {name: "x" * 300}.to_json).response.status_code == 204, "Long name not bounded")
  check(Database::BlockedChannels.list(email).first[1].size == 200, "Block name exceeds website limit")
  check(security_request("DELETE", "#{path}/#{first}", bearer: token).response.status_code == 204, "Name test cleanup failed")
  check(Invidious::Database::Users.preference_json(email) == before, "Blocking modified unrelated preferences")
  raw = JSON.parse(File.read("mocks/video/regular_mrbeast.player.json")).as_h
  raw.merge!(JSON.parse(File.read("mocks/video/regular_mrbeast.next.json")).as_h)
  info = Invidious::Videos::Parser.parse_video_info("2isYuQZMbdU", raw)
  info["membersOnly"] = JSON::Any.new(true)
  info["storyboards"] = JSON.parse("{}")
  info["relatedVideos"].as_a.first.as_h["members_only"] = JSON::Any.new("true")
  video = Video.new({id: "2isYuQZMbdU", info: info, updated: Time.utc})
  serialized = JSON.parse(video.to_json("en-US", nil))
  check(serialized["isMember"].as_bool && serialized["recommendedVideos"].as_a.first["isMember"].as_bool, "Video/recommendation membership missing")
  channel_video = ChannelVideo.new({id: "2isYuQZMbdU", title: "Member", author: "Author", ucid: first, published: Time.utc, updated: Time.utc, members_only: true, length_seconds: 10, live_now: false, premiere_timestamp: nil, views: 0_i64})
  check(JSON.parse(channel_video.to_json("en-US"))["isMember"].as_bool, "Feed membership missing")
  search_video = SearchVideo.new({title: "Member", id: "2isYuQZMbdU", author: "Author", ucid: first, published: Time.utc, views: 0_i64, description_html: "", length_seconds: 10, premiere_timestamp: nil, author_verified: false, author_thumbnail: nil, badges: VideoBadges::MembersOnly})
  check(JSON.parse(search_video.to_json("en-US", nil))["isMember"].as_bool, "Search/channel membership missing")
  puts "Native blocking, shared web state, scopes, CSRF, isolation and membership serialization passed"
end

def check_mobile_original_titles(token, email, sid)
  path = "/api/v1/auth/preferences"
  {true, false}.each do |enabled|
    before = JSON.parse(Invidious::Database::Users.preference_json(email)).as_h
    others = PG_DB.query_all("SELECT email, preferences FROM users WHERE email <> $1", email, as: {String, String})
    patched = security_request("PATCH", path, bearer: token, body: {show_original_title: enabled}.to_json)
    check(patched.response.status_code == 200, "Original-title sparse patch failed")
    saved = JSON.parse(Invidious::Database::Users.preference_json(email)).as_h
    check(saved["show_original_title"] == enabled, "Original-title choice was not stored")
    before.each { |key, value| check(saved[key] == value, "Original-title patch overwrote #{key}") unless key == "show_original_title" }
    check(Invidious::Database::Users.select!(email: email).preferences.show_original_title == enabled, "Native original-title choice was not visible to web")
    {"null", "1", "\"false\""}.each do |invalid|
      rejected = security_request("PATCH", path, bearer: token, body: %({"speed":1.25,"show_original_title":#{invalid}}))
      check(rejected.response.status_code == 400, "Invalid original-title type accepted")
      check(JSON.parse(Invidious::Database::Users.preference_json(email)).as_h == saved, "Rejected original-title patch changed preferences")
    end
    page = security_request("GET", "/preferences", sid)
    csrf = page.get("csrf_token").as(String)
    fields = {"show_original_title_present" => "1", "csrf_token" => csrf}
    fields["show_original_title"] = "on" unless enabled
    posted = security_request("POST", "/preferences", sid, body: URI::Params.encode(fields), content_type: "application/x-www-form-urlencoded")
    check(posted.response.status_code == 302, "Web original-title save failed")
    read = security_request("GET", path, bearer: token)
    check(JSON.parse(read.get("test_result").as(String))["show_original_title"] == !enabled, "Web original-title choice was not visible to API")
    others.each { |owner, preferences| check(Invidious::Database::Users.preference_json(owner) == preferences, "Original-title change affected another account") }
  end
  puts "Original-title native/web account roundtrips, strict types, sparse preservation and isolation passed"
end
