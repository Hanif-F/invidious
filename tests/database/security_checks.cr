# Loaded by accounts.cr after migration, against its guarded disposable database.
# Exercise production authentication, before filters, and route implementations.
DEARROW_TEST_WRITES = [] of String
DEARROW_TEST_STATUS = [200]
DEARROW_TEST_CLIENT = Invidious::DeArrow::Contributions.new(->(method : String, _path : String, body : String?) {
  if method == "POST"
    DEARROW_TEST_WRITES << body.not_nil!
    HTTP::Client::Response.new(DEARROW_TEST_STATUS[0])
  else
    HTTP::Client::Response.new(200, body: {"abcdefghijk" => {titles: [
      {title: "Original title", original: true, votes: 1, locked: false, UUID: "original"},
      {title: "Exact >proposal", original: false, votes: -2, locked: false, UUID: "proposal"},
      {title: "Locked proposal", original: false, votes: 3, locked: true, UUID: "locked"},
    ]}}.to_json)
  end
})

class SecurityTestEndpoint
  include HTTP::Handler

  def call(context)
    env = context
    Invidious::Routes::BeforeAll.handle(env)
    result = case env.request.path
             when "/api/v1/comments/mergevideo1"
               env.params.url["id"] = "mergevideo1"
               Invidious::Routes::API::V1::Videos.comments(env)
             when "/api/v1/tv/pairing/start"
               Invidious::Routes::API::V1::TvPairing.start(env)
             when "/api/v1/tv/pairing/token"
               Invidious::Routes::API::V1::TvPairing.token(env)
             when "/account", "/change_password"
               env.request.method == "GET" ? Invidious::Routes::Account.get_account(env) : Invidious::Routes::Account.post_change_password(env)
             when "/account/username"
               Invidious::Routes::Account.post_username(env)
             when "/delete_account"
               env.request.method == "GET" ? Invidious::Routes::Account.get_delete(env) : Invidious::Routes::Account.post_delete(env)
             when "/authorize_token"
               env.request.method == "GET" ? Invidious::Routes::Account.get_authorize_token(env) : Invidious::Routes::Account.post_authorize_token(env)
             when "/token_manager"
               Invidious::Routes::Account.token_manager(env)
             when "/token_ajax"
               Invidious::Routes::Account.token_ajax(env)
             when "/api/v1/auth/tokens/register"
               Invidious::Routes::API::V1::Authenticated.register_token(env)
             when "/tv"
               if env.request.method == "POST"
                 Invidious::Routes::TvPairing.submit(env)
               else
                 Invidious::Routes::TvPairing.show(env)
               end
             when "/api/v1/ai/status"
               Invidious::Routes::API::V1::AiChannels.status(env)
             when "/api/v1/spoilers/publications"
               Invidious::Routes::API::V1::ChannelSpoilers.publications(env)
             when "/api/v1/ai/channels"
               Invidious::Routes::API::V1::AiChannels.channels(env)
             when "/api/v1/auth/playlists"
               Invidious::Routes::API::V1::Authenticated.list_playlists(env)
             when "/api/v1/auth/feed/rss"
               Invidious::Routes::API::V1::Authenticated.rss_link(env)
             when "/api/v1/auth/subscriptions/export"
               Invidious::Routes::API::V1::Authenticated.export_subscriptions(env)
             when "/api/v1/auth/subscriptions"
               Invidious::Routes::API::V1::Authenticated.get_subscriptions(env)
             when .starts_with?("/api/v1/auth/saved_playlists/")
               env.params.url["id"] = env.request.path.split('/').last
               if env.request.method == "PUT"
                 Invidious::Routes::API::V1::Authenticated.save_external_playlist(env)
               else
                 Invidious::Routes::API::V1::Authenticated.unsave_external_playlist(env)
               end
             when .starts_with?("/api/v1/auth/playlists/")
               env.params.url["plid"] = env.request.path.split('/')[5]
               if env.request.path.ends_with?("/feed")
                 Invidious::Routes::API::V1::Authenticated.playlist_feed(env)
               elsif env.request.method == "PATCH"
                 Invidious::Routes::API::V1::Authenticated.update_playlist_attribute(env)
               else
                 Invidious::Routes::API::V1::Misc.get_playlist(env)
               end
             when "/api/v1/auth/csrf"
               Invidious::Routes::API::V1::Authenticated.get_csrf(env)
             when "/api/v1/auth/tokens"
               Invidious::Routes::API::V1::Authenticated.get_tokens(env)
             when "/api/v1/auth/tokens/unregister"
               Invidious::Routes::API::V1::Authenticated.unregister_token(env)
             when .starts_with?("/api/v1/auth/chat_timing/")
               env.params.url["id"] = env.request.path.split('/').last
               env.request.method == "GET" ? Invidious::Routes::API::V1::Authenticated.get_chat_timing(env) : Invidious::Routes::API::V1::Authenticated.set_chat_timing(env)
             when "/api/v1/auth/chat_preferences"
               Invidious::Routes::API::V1::Authenticated.set_chat_preferences(env)
             when "/api/v1/auth/preferences"
               if env.request.method == "PATCH"
                 Invidious::Routes::API::V1::Authenticated.patch_preferences(env)
               elsif env.request.method == "POST"
                 Invidious::Routes::API::V1::Authenticated.set_preferences(env)
               else
                 Invidious::Routes::API::V1::Authenticated.get_preferences(env)
               end
             when "/api/v1/auth/import/invidious"
               Invidious::Routes::API::V1::Authenticated.import_invidious(env)
             when "/api/v1/mobile/registration"
               Invidious::Routes::API::V1::Mobile.registration(env)
             when "/api/v1/mobile/register"
               Invidious::Routes::API::V1::Mobile.register(env)
             when "/api/v1/auth/account/username"
               Invidious::Routes::API::V1::Account.username(env)
             when "/api/v1/auth/account/password"
               Invidious::Routes::API::V1::Account.password(env)
             when "/api/v1/auth/account/delete"
               Invidious::Routes::API::V1::Account.delete(env)
             when "/api/v1/auth/account/sessions"
               Invidious::Routes::API::V1::Account.sessions(env)
             when "/api/v1/auth/account/sessions/revoke"
               Invidious::Routes::API::V1::Account.revoke(env)
             when "/api/v1/auth/account/tokens"
               Invidious::Routes::API::V1::Account.token(env)
             when "/api/v1/mobile/login"
               Invidious::Routes::API::V1::Mobile.login(env)
             when "/api/v1/auth/dearrow/identity"
               if env.request.method == "PUT"
                 Invidious::Routes::API::V1::DeArrow.import_identity(env)
               else
                 Invidious::Routes::API::V1::DeArrow.identity(env)
               end
             when "/api/v1/dearrow/abcdefghijk/submissions"
               env.params.url["id"] = "abcdefghijk"
               Invidious::Routes::API::V1::DeArrow.submissions(env, DEARROW_TEST_CLIENT)
             when "/api/v1/auth/dearrow/abcdefghijk/submissions"
               env.params.url["id"] = "abcdefghijk"
               Invidious::Routes::API::V1::DeArrow.submissions(env, DEARROW_TEST_CLIENT)
             when "/api/v1/auth/dearrow/abcdefghijk"
               env.params.url["id"] = "abcdefghijk"
               Invidious::Routes::API::V1::DeArrow.submit(env, DEARROW_TEST_CLIENT)
             when "/api/v1/auth/history"
               Invidious::Routes::API::V1::Authenticated.get_history(env)
             when .starts_with?("/api/v1/auth/history/")
               env.params.url["id"] = env.request.path.split('/').last
               if env.request.method == "POST"
                 Invidious::Routes::API::V1::Authenticated.mark_watched(env)
               else
                 Invidious::Routes::API::V1::Authenticated.mark_unwatched(env)
               end
             when "/api/v1/auth/playback"
               Invidious::Routes::API::V1::Authenticated.get_playback_positions(env)
             when .starts_with?("/api/v1/auth/playback/")
               env.params.url["id"] = env.request.path.split('/').last
               if env.request.method == "PUT"
                 Invidious::Routes::API::V1::Authenticated.set_playback_position(env)
               else
                 Invidious::Routes::API::V1::Authenticated.get_playback_position(env)
               end
             when "/api/v1/auth/subscriptions/search"
               Invidious::Routes::API::V1::Authenticated.search_subscriptions(env)
             when "/api/v1/auth/blocked_channels"
               Invidious::Routes::API::V1::BlockedChannels.index(env)
             when .starts_with?("/api/v1/auth/blocked_channels/")
               env.params.url["ucid"] = env.request.path.split('/').last
               if env.request.method == "POST"
                 Invidious::Routes::API::V1::BlockedChannels.block(env)
               else
                 Invidious::Routes::API::V1::BlockedChannels.unblock(env)
               end
             when "/preferences/dearrow/identity"
               Invidious::Routes::DeArrowContributions.identity_page(env)
             when "/dearrow_identity"
               Invidious::Routes::DeArrowContributions.identity(env)
             when "/dearrow_submit"
               Invidious::Routes::DeArrowContributions.submit(env, DEARROW_TEST_CLIENT)
             when "/blocked_channels"
               env.request.method == "GET" ? Invidious::Routes::BlockedChannels.index(env) : Invidious::Routes::BlockedChannels.update(env)
             when "/admin/settings"
               Invidious::Routes::AdminSettings.handle(env)
             when "/toggle_theme"
               Invidious::Routes::PreferencesRoute.toggle_theme(env)
             when "/preferences/timezone"
               Invidious::Routes::PreferencesRoute.detect_timezone(env)
             when "/preferences"
               env.request.method == "GET" ? Invidious::Routes::PreferencesRoute.show(env) : Invidious::Routes::PreferencesRoute.update(env)
             when "/watch"
               Invidious::Routes::Watch.handle(env)
             when "/watch_ajax"
               Invidious::Routes::Watch.mark_watched(env)
             when "/preferences/sponsorblock/channels"
               env.request.method == "GET" ? Invidious::Routes::SponsorBlockPreferences.show(env) : Invidious::Routes::SponsorBlockPreferences.update(env)
             when "/preferences/spoilers/channels"
               env.request.method == "GET" ? Invidious::Routes::ChannelSpoilerPreferences.show(env) : Invidious::Routes::ChannelSpoilerPreferences.update(env)
             when "/data_control"
               env.request.method == "GET" ? Invidious::Routes::PreferencesRoute.data_control(env) : Invidious::Routes::PreferencesRoute.update_data_control(env)
             when "/create_playlist"
               env.request.method == "POST" ? Invidious::Routes::Playlists.create(env) : Invidious::Routes::Playlists.new(env)
             when "/edit_playlist"
               env.request.method == "POST" ? Invidious::Routes::Playlists.update(env) : Invidious::Routes::Playlists.edit(env)
             when "/delete_playlist"
               env.request.method == "POST" ? Invidious::Routes::Playlists.delete(env) : Invidious::Routes::Playlists.delete_page(env)
             when "/playlist"
               Invidious::Routes::Playlists.show(env)
             when "/feed/subscriptions"
               Invidious::Routes::Feeds.subscriptions(env)
             when "/clear_watch_history"
               env.request.method == "POST" ? Invidious::Routes::Account.post_clear_history(env) : Invidious::Routes::Account.get_clear_history(env)
             when "/subscribe_playlist"
               Invidious::Routes::Playlists.subscribe(env)
             when "/subscription_manager"
               Invidious::Routes::Subscriptions.subscription_manager(env)
             when "/subscription_ajax"
               Invidious::Routes::Subscriptions.toggle_subscription(env)
             when "/playlist_ajax"
               Invidious::Routes::Playlists.playlist_ajax(env)
             when "/embed/"
               Invidious::Routes::Embed.redirect(env)
             when "/embed/videoseries"
               env.params.url["id"] = "videoseries"
               Invidious::Routes::Embed.show(env)
             when .starts_with?("/embed/")
               env.params.url["id"] = env.request.path.split('/').last
               Invidious::Routes::Embed.show(env)
             when .starts_with?("/api/v1/playlists/")
               env.params.url["plid"] = env.request.path.split('/').last
               Invidious::Routes::API::V1::Misc.get_playlist(env)
             when "/feed/playlist/IVsecurity"
               env.params.url["plid"] = "IVsecurity"
               Invidious::Routes::Feeds.rss_playlist(env)
             when "/videoplayback"
               Invidious::Routes::VideoPlayback.get_video_playback(env)
             else
               ""
             end
    env.set "test_result", result.to_s
  end
end

def security_request(method, path, sid = nil, bearer = nil, body = "", content_type = "application/json", csrf = nil, cookies = nil)
  headers = HTTP::Headers{"Content-Type" => content_type}
  cookie_parts = [] of String
  cookie_parts << "SID=#{sid}" if sid
  cookie_parts << cookies if cookies
  headers["Cookie"] = cookie_parts.join("; ") unless cookie_parts.empty?
  headers["Authorization"] = "Bearer #{bearer}" if bearer
  headers["X-CSRF-Token"] = csrf if csrf
  env = HTTP::Server::Context.new(HTTP::Request.new(method, path, headers, body), HTTP::Server::Response.new(IO::Memory.new))
  handler = AuthHandler.new
  handler.next = SecurityTestEndpoint.new
  handler.call(env)
  env
end

def check_public_security
  {"/feed/private?token=secret", "/login?password=secret", "/authorize_token?callback_url=https%3A%2F%2Fexample.test%3Ftoken%3Dsecret", "/feed/webhook/secret"}.each do |resource|
    check(!Invidious::LogHandler.redacted_path(resource).includes?("secret"), "Credential appeared in request log")
  end
  Invidious::Routing.register_user_routes
  Invidious::Routing.register_iv_playlist_routes
  {"/toggle_theme", "/subscribe_playlist"}.each do |path|
    check(!Kemal::RouteHandler::INSTANCE.lookup_route("GET", path).found?, "Mutating GET remains registered: #{path}")
    check(Kemal::RouteHandler::INSTANCE.lookup_route("POST", path).found?, "Protected POST is missing: #{path}")
  end
  password = "an isolated security test password"
  store = Invidious::Database::Accounts
  alice_sid = store.register("SecurityAlice", password, Preferences.from_json(%({"save_player_pos":true,"dark_mode":"dark"})))
  bob_sid = store.register("SecurityBob", password, Preferences.from_json(%({"save_player_pos":true})))
  alice = Invidious::Database::Users.select!(email: Invidious::Database::SessionIDs.select_email(alice_sid).not_nil!)
  bob = Invidious::Database::Users.select!(email: Invidious::Database::SessionIDs.select_email(bob_sid).not_nil!)
  restricted = Invidious::Helpers::Tokens.generate_token(alice.email, ["GET:tokens", "POST:tokens/unregister"], nil, HMAC_KEY, alice_sid)
  api_id = JSON.parse(restricted)["session"].as_s
  bob_token = Invidious::Helpers::Tokens.generate_token(bob.email, [":*"], nil, HMAC_KEY, bob_sid)
  bob_api_id = JSON.parse(bob_token)["session"].as_s

  result = security_request("GET", "/api/v1/auth/tokens", bearer: restricted)
  check(result.response.status_code == 200, "Restricted token cannot list API tokens")
  sessions = JSON.parse(result.get("test_result").as(String)).as_a.map(&.["session"].as_s)
  check(sessions == [api_id], "API token listing exposed browser credentials or another user's tokens")
  check(result.response.headers["Cache-Control"] == "private, no-store", "Token response may be cached")
  denied = security_request("GET", "/api/v1/auth/preferences", bearer: restricted)
  check(denied.response.status_code == 403, "Restricted token gained preference access")
  check(denied.response.headers["Cache-Control"] == "private, no-store", "Auth errors may be cached")

  {bob_sid, bob_api_id}.each do |target|
    result = security_request("POST", "/api/v1/auth/tokens/unregister", bearer: restricted, body: {session: target}.to_json)
    check(result.response.status_code == 204, "Revocation must not disclose foreign session existence")
    check(Invidious::Database::SessionIDs.select_email(target) == bob.email, "Cross-account session was revoked")
  end
  sibling = JSON.parse(Invidious::Helpers::Tokens.generate_token(alice.email, ["GET:preferences"], nil, HMAC_KEY, alice_sid))["session"].as_s
  security_request("POST", "/api/v1/auth/tokens/unregister", bearer: restricted, body: {session: sibling}.to_json)
  check(Invidious::Database::SessionIDs.select_email(sibling).nil?, "Own sibling token cannot be revoked")

  reader = Invidious::Helpers::Tokens.generate_token(alice.email, ["GET:preferences"], nil, HMAC_KEY, alice_sid)
  mixed = security_request("GET", "/api/v1/auth/preferences", bob_sid, reader)
  check(JSON.parse(mixed.get("test_result").as(String))["dark_mode"].as_s == "dark", "Browser cookie replaced bearer identity")
  csrf_response = security_request("GET", "/api/v1/auth/csrf", alice_sid)
  csrf = JSON.parse(csrf_response.get("test_result").as(String))["csrfToken"].as_s
  before = Invidious::Database::Users.select!(email: alice.email).preferences.to_json
  {nil, "invalid", Invidious::Helpers::Tokens.generate_response(bob_sid, {"POST:*"}, HMAC_KEY), Invidious::Helpers::Tokens.generate_response(alice_sid, {"POST:*"}, HMAC_KEY, -1.hour), Invidious::Helpers::Tokens.generate_response(alice_sid, {"POST:tokens/unregister"}, HMAC_KEY)}.each do |invalid|
    result = security_request("POST", "/api/v1/auth/preferences", alice_sid, body: %({"dark_mode":"light"}), csrf: invalid)
    check(result.response.status_code == 403, "Invalid API CSRF accepted")
    check(Invidious::Database::Users.select!(email: alice.email).preferences.to_json == before, "Rejected API request mutated preferences")
  end
  result = security_request("POST", "/api/v1/auth/preferences", alice_sid, body: %({"dark_mode":"light","save_player_pos":true}), csrf: csrf)
  check(result.response.status_code == 204, "Valid API CSRF rejected")
  writer = Invidious::Helpers::Tokens.generate_token(alice.email, ["POST:preferences"], nil, HMAC_KEY, alice_sid)
  result = security_request("POST", "/api/v1/auth/preferences", bearer: writer, body: %({"dark_mode":"dark","save_player_pos":true}))
  check(result.response.status_code == 204, "Bearer-only API writes now require browser CSRF")
  check(Invidious::Database::Users.select!(email: bob.email).preferences.dark_mode == bob.preferences.dark_mode, "Preference write changed another account")
  check(security_request("POST", "/api/v1/auth/preferences", body: "{}").response.status_code == 403, "Anonymous API write accepted")

  {"/preferences", "/subscribe_playlist?list=IVsecurity"}.each do |path|
    result = security_request("POST", path, alice_sid, body: "dark_mode=light", content_type: "application/x-www-form-urlencoded")
    check(result.response.status_code == 403, "Unprotected form mutation: #{path}")
  end
  before = Invidious::Database::Users.select!(email: alice.email).preferences.to_json
  boundary = "security-test-boundary"
  import_data = %({"preferences":{"dark_mode":"light","save_player_pos":true}})
  file_part = "--#{boundary}\r\nContent-Disposition: form-data; name=\"import_invidious\"; filename=\"data.json\"\r\nContent-Type: application/json\r\n\r\n#{import_data}\r\n"
  token = Invidious::Helpers::Tokens.generate_response(alice_sid, {"POST:data_control"}, HMAC_KEY)
  token_part = "--#{boundary}\r\nContent-Disposition: form-data; name=\"csrf_token\"\r\n\r\n#{token}\r\n"
  {file_part, file_part + token_part, token_part.sub(token, "invalid") + file_part}.each do |parts|
    result = security_request("POST", "/data_control", alice_sid, body: parts + "--#{boundary}--\r\n", content_type: "multipart/form-data; boundary=#{boundary}")
    check(result.response.status_code == 403, "Import processed data before CSRF authorization")
    check(Invidious::Database::Users.select!(email: alice.email).preferences.to_json == before, "Rejected import mutated preferences")
  end
  result = security_request("POST", "/data_control", alice_sid, body: token_part + file_part + "--#{boundary}--\r\n", content_type: "multipart/form-data; boundary=#{boundary}")
  check(result.response.status_code == 302 && Invidious::Database::Users.select!(email: alice.email).preferences.dark_mode == "light", "Valid import did not work")
  token = Invidious::Helpers::Tokens.generate_response(alice_sid, {"POST:preferences"}, HMAC_KEY)
  result = security_request("POST", "/preferences", alice_sid, body: URI::Params.encode({"dark_mode" => "dark", "save_player_pos" => "on", "csrf_token" => token}), content_type: "application/x-www-form-urlencoded")
  check(result.response.status_code == 302, "Valid preferences form rejected")

  PG_DB.exec("INSERT INTO playlists VALUES ('Secret', 'IVsecurity', $1, '', 2, now(), now(), 'Private', ARRAY[1,2]::bigint[])", alice.email)
  {"abcdefghijk", "lmnopqrstuv"}.each_with_index do |id, index|
    PG_DB.exec("INSERT INTO playlist_videos (title, id, author, ucid, length_seconds, published, plid, index, live_now, members_only) VALUES ('Secret item', $1, 'Channel', 'UCtest', 60, now(), 'IVsecurity', $2, false, false)", id, index + 1)
  end
  {"/embed/", "/embed/videoseries"}.each do |path|
    {nil, bob_sid}.each do |visitor|
      2.times do |index|
        result = security_request("GET", "#{path}?list=IVsecurity&index=#{index}", visitor)
        check(result.response.status_code == 404 && !result.response.headers.has_key?("Location"), "Private playlist leaked through #{path}")
      end
    end
    opaque = "opaque+/= &=日本語"
    embed_query = URI::Params{"list" => "IVsecurity", "index" => "1", "speed" => "1.25", "opaque" => opaque}
    result = security_request("GET", "#{path}?#{embed_query}", alice_sid)
    check(result.response.status_code == 302, "Owner cannot embed own playlist")
    target = URI.parse(result.response.headers["Location"])
    query = URI::Params.parse(target.query.not_nil!)
    check(target.path == "/embed/lmnopqrstuv" && query["list"] == "IVsecurity" && query["index"] == "1", "Embed redirect corrupted its playlist cursor")
    check(query["speed"] == "1.25" && query["opaque"] == opaque && target.query.not_nil!.count('?') == 0, "Embed redirect duplicated or changed its compatible query")
  end
  {"/api/v1/playlists/IVsecurity", "/feed/playlist/IVsecurity"}.each do |path|
    {nil, bob_sid}.each do |visitor|
      check(security_request("GET", path, visitor).response.status_code == 404, "Private playlist readable by non-owner")
    end
    check(security_request("GET", path, alice_sid).response.headers["Cache-Control"] == "private, no-store", "Private playlist response may be cached")
  end
  {"Public", "Unlisted"}.each do |privacy|
    PG_DB.exec("UPDATE playlists SET privacy = $1::privacy WHERE id = 'IVsecurity'", privacy)
    check(security_request("GET", "/embed/videoseries?list=IVsecurity").response.status_code == 302, "Public/unlisted embeds broken")
  end
  thin_cookie = "PREFS=#{URI.encode_www_form({thin_mode: true}.to_json)}"
  native_html = security_request("GET", "/api/v1/playlists/IVsecurity?format=html", cookies: thin_cookie)
  native_data = JSON.parse(native_html.get("test_result").as(String))
  check(native_html.response.status_code == 200 && !native_data["playlistHtml"].as_s.includes?("<img"), "Legacy/native HTML lost thin rendering")
  check(native_data.as_h.keys.sort == %w(currentIndex index nextVideo playlistHtml), "Legacy HTML gained desktop-only wire fields")
  desktop_html = security_request("GET", "/api/v1/playlists/IVsecurity?format=html&ui=desktop", cookies: thin_cookie)
  desktop_data = JSON.parse(desktop_html.get("test_result").as(String))
  check(desktop_html.response.status_code == 200 && desktop_data["playlistHtml"].as_s.includes?("<img") && desktop_data["positions"].as_h.keys.sort == %w(1 2), "Desktop queue lost its full thumbnail/occurrence projection")
  browser_html = security_request("GET", "/playlist?list=IVsecurity", cookies: thin_cookie)
  browser_body = browser_html.get("test_result").as(String)
  card_images = XML.parse_html(browser_body).xpath_nodes("//*[@data-video-id]//img")
  check(browser_html.response.status_code == 200 && card_images.size == 2 && browser_body.includes?("data-overhaul"), "Browser playlist restored the retired thin presentation")
  check(!browser_body.includes?("/themes/diary/") && !browser_body.includes?("/css/pure-min.css"), "Browser playlist loaded the retired shell")
  {native_html, desktop_html, browser_html}.each do |response|
    check(response.get("preferences").as(Preferences).thin_mode, "Presentation rewrote the retained native preference")
  end
  PG_DB.exec("INSERT INTO playlists VALUES ('Bob', 'IVsecurityBob', $1, '', 0, now(), now(), 'Private', '{}')", bob.email)
  # A failure after playlist-video removal must roll back the entire deletion.
  PG_DB.exec("CREATE FUNCTION reject_security_delete() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RAISE EXCEPTION ''test rollback''; END'")
  PG_DB.exec("CREATE TRIGGER reject_security_delete BEFORE DELETE ON playlists FOR EACH ROW EXECUTE FUNCTION reject_security_delete()")
  must_fail("Deletion failure did not surface") { store.delete(alice.email, alice_sid, password) }
  check(Invidious::Database::SessionIDs.select_email(alice_sid) == alice.email, "Failed deletion revoked sessions")
  check(PG_DB.query_one("SELECT count(*) FROM playlist_videos WHERE plid = 'IVsecurity'", as: Int64) == 2, "Failed deletion lost playlist items")
  PG_DB.exec("DROP TRIGGER reject_security_delete ON playlists")
  PG_DB.exec("DROP FUNCTION reject_security_delete()")
  check(!store.delete(alice.email, alice_sid, "wrong"), "Bad password deleted account")
  check(store.delete(alice.email, alice_sid, password), "Account deletion failed")
  check(PG_DB.query_one("SELECT count(*) FROM playlists WHERE author = $1", alice.email, as: Int64) == 0, "Deleted user's playlists survived")
  check(PG_DB.query_one("SELECT count(*) FROM playlist_videos WHERE plid = 'IVsecurity'", as: Int64) == 0, "Deleted user's playlist items survived")
  check(PG_DB.query_one("SELECT count(*) FROM playlists WHERE author = $1", bob.email, as: Int64) == 1, "Deletion removed another user's playlist")
  check(Invidious::Database::SessionIDs.select_email(bob_sid) == bob.email, "Deletion removed another user's session")

  companions = CONFIG.invidious_companion
  begin
    CONFIG.invidious_companion = [] of Config::CompanionConfig
    check(security_request("GET", "/videoplayback?host=r1.googlevideo.com").response.status_code == 403, "Missing Companion did not reject native playback")
    # Exercise the host validation with a configured backend without reaching
    # either Companion or the network for any rejected destination.
    CONFIG.invidious_companion = [Config::CompanionConfig.from_yaml("private_url: http://127.0.0.1:1")]
    {"r1.googlevideo.com@127.0.0.1", "r1.googlevideo.com.attacker.invalid", "127.0.0.1/r1.googlevideo.com"}.each do |host|
      result = security_request("GET", "/videoplayback?host=#{URI.encode_www_form(host)}")
      check(result.response.status_code == 400, "Invalid media destination reached network path")
    end
  ensure
    CONFIG.invidious_companion = companions
  end
  check(security_request("GET", "/feed/private?token=secret").response.headers["Cache-Control"] == "private, no-store", "Private feed is cacheable")
  puts "Public security checks passed: ownership, embeds, API scopes, CSRF, deletion and cache headers"
end
