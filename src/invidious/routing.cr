module Invidious::Routing
  extend self

  {% for http_method in {"get", "post", "delete", "options", "patch", "put"} %}

    macro {{ http_method.id }}(path, controller, method = :handle)
      unless Kemal::Utils.path_starts_with_slash?(\{{path}})
        raise Kemal::Exceptions::InvalidPathStartException.new({{ http_method }}, \{{path}})
      end

      Kemal::RouteHandler::INSTANCE.add_route({{ http_method.upcase }}, \{{path}}) do |env|
        \{{ controller }}.\{{ method.id }}(env)
      end
    end

  {% end %}

  def register_all
    # Bootstrap and administrator recovery also exist on API-only builds.
    get "/verify", Routes::Verification, :page
    get "/api/v1/verification", Routes::Verification, :status
    post "/api/v1/verification/complete", Routes::Verification, :complete
    get "/admin/bot-protection", Routes::Verification, :admin
    post "/admin/bot-protection", Routes::Verification, :admin
    get "/admin/settings", Routes::AdminSettings
    post "/admin/settings", Routes::AdminSettings
    {% if flag?(:api_only) %}
      get "/login", Routes::Login, :login_page
      post "/login", Routes::Login, :login
      post "/signout", Routes::Login, :signout
    {% end %}
    {% unless flag?(:api_only) %}
      get "/", Routes::Misc, :home
      get "/privacy", Routes::Misc, :privacy
      get "/licenses", Routes::Misc, :licenses
      get "/redirect", Routes::Misc, :cross_instance_redirect

      self.register_channel_routes
      self.register_watch_routes

      self.register_iv_playlist_routes
      self.register_yt_playlist_routes

      self.register_search_routes

      self.register_user_routes
      self.register_feed_routes

      # Support push notifications via PubSubHubbub
      get "/feed/webhook/:token", Routes::Feeds, :push_notifications_get
      post "/feed/webhook/:token", Routes::Feeds, :push_notifications_post

      if CONFIG.enable_user_notifications
        get "/modify_notifications", Routes::Notifications, :modify
      end
    {% end %}

    self.register_image_routes
    self.register_rss_routes
    self.register_api_v1_routes
    self.register_api_manifest_routes
    self.register_video_playback_routes
    self.register_proxy_routes
    self.register_companion_routes

    {% unless flag?(:api_only) %}
      # Bare channel handles with a tab, such as /linuxtechtips/streams.
      get "/:user/:tab", Routes::Channels, :potential_brand_redirect
    {% end %}
  end

  # -------------------
  #  Invidious routes
  # -------------------

  def register_user_routes
    # User login/out
    get "/signup", Routes::Login, :signup_page
    post "/signup", Routes::Login, :signup
    get "/create_clip", Routes::Clips, :new_page
    post "/create_clip", Routes::Clips, :create
    get "/delete_clip", Routes::Clips, :delete_page
    post "/delete_clip", Routes::Clips, :delete
    get "/account", Routes::Account, :get_account
    post "/account/username", Routes::Account, :post_username
    get "/login", Routes::Login, :login_page
    post "/login", Routes::Login, :login
    post "/signout", Routes::Login, :signout
    get "/tv", Routes::TvPairing, :show
    post "/tv", Routes::TvPairing, :submit

    get "/blocked_channels", Routes::BlockedChannels, :index
    post "/blocked_channels", Routes::BlockedChannels, :update
    post "/dearrow_submit", Routes::DeArrowContributions, :submit
    post "/dearrow_identity", Routes::DeArrowContributions, :identity
    get "/preferences/dearrow/identity", Routes::DeArrowContributions, :identity_page
    get "/video_actions", Routes::BlockedChannels, :video_actions

    get "/preferences/sponsorblock/channels", Routes::SponsorBlockPreferences, :show
    post "/preferences/sponsorblock/channels", Routes::SponsorBlockPreferences, :update
    get "/preferences/spoilers/channels", Routes::ChannelSpoilerPreferences, :show
    post "/preferences/spoilers/channels", Routes::ChannelSpoilerPreferences, :update

    # User preferences
    get "/preferences", Routes::PreferencesRoute, :show
    post "/preferences", Routes::PreferencesRoute, :update
    post "/preferences/timezone", Routes::PreferencesRoute, :detect_timezone
    post "/toggle_theme", Routes::PreferencesRoute, :toggle_theme
    get "/data_control", Routes::PreferencesRoute, :data_control
    post "/data_control", Routes::PreferencesRoute, :update_data_control

    # User account management
    get "/change_password", Routes::Account, :get_change_password
    post "/change_password", Routes::Account, :post_change_password
    get "/delete_account", Routes::Account, :get_delete
    post "/delete_account", Routes::Account, :post_delete
    get "/clear_watch_history", Routes::Account, :get_clear_history
    post "/clear_watch_history", Routes::Account, :post_clear_history
    get "/authorize_token", Routes::Account, :get_authorize_token
    post "/authorize_token", Routes::Account, :post_authorize_token
    get "/token_manager", Routes::Account, :token_manager
    post "/token_ajax", Routes::Account, :token_ajax
    post "/subscription_ajax", Routes::Subscriptions, :toggle_subscription
    get "/subscription_manager", Routes::Subscriptions, :subscription_manager
  end

  def register_iv_playlist_routes
    get "/create_playlist", Routes::Playlists, :new
    post "/create_playlist", Routes::Playlists, :create
    post "/subscribe_playlist", Routes::Playlists, :subscribe
    get "/delete_playlist", Routes::Playlists, :delete_page
    post "/delete_playlist", Routes::Playlists, :delete
    get "/edit_playlist", Routes::Playlists, :edit
    post "/edit_playlist", Routes::Playlists, :update
    get "/add_playlist_items", Routes::Playlists, :add_playlist_items_page
    post "/add_playlist_items", Routes::Playlists, :add_playlist_items_page
    post "/playlist_ajax", Routes::Playlists, :playlist_ajax
  end

  def register_feed_routes
    # Feeds
    get "/view_all_playlists", Routes::Feeds, :view_all_playlists_redirect
    get "/feed/playlists", Routes::Feeds, :playlists
    get "/feed/popular", Routes::Feeds, :popular
    get "/feed/trending", Routes::Feeds, :trending
    get "/feed/subscriptions", Routes::Feeds, :subscriptions
    get "/feed/history", Routes::Feeds, :history
    get "/feed/clips", Routes::Clips, :index
  end

  def register_rss_routes
    # RSS feeds are also available to native clients on API-only instances.
    get "/feed/channel/:ucid", Routes::Feeds, :rss_channel
    get "/feed/private", Routes::Feeds, :rss_private
    get "/feed/playlist/:plid", Routes::Feeds, :rss_playlist
    get "/feeds/videos.xml", Routes::Feeds, :rss_videos
  end

  # -------------------
  #  Youtube routes
  # -------------------

  def register_channel_routes
    get "/channel/:ucid", Routes::Channels, :home
    get "/channel/:ucid/home", Routes::Channels, :home
    get "/channel/:ucid/videos", Routes::Channels, :videos
    get "/channel/:ucid/search", Routes::Channels, :search
    post "/channel/:ucid/search", Routes::Channels, :search
    get "/channel/:ucid/shorts", Routes::Channels, :shorts
    get "/channel/:ucid/streams", Routes::Channels, :streams
    get "/channel/:ucid/podcasts", Routes::Channels, :podcasts
    get "/channel/:ucid/releases", Routes::Channels, :releases
    get "/channel/:ucid/courses", Routes::Channels, :courses
    get "/channel/:ucid/shows", Routes::Channels, :shows
    get "/channel/:ucid/playlists", Routes::Channels, :playlists
    get "/channel/:ucid/clips", Routes::Channels, :clips
    get "/channel/:ucid/community", Routes::Channels, :community
    get "/channel/:ucid/posts", Routes::Channels, :community
    get "/channel/:ucid/channels", Routes::Channels, :channels
    get "/channel/:ucid/about", Routes::Channels, :about

    get "/channel/:ucid/live", Routes::Channels, :live
    get "/user/:user/live", Routes::Channels, :live
    get "/c/:user/live", Routes::Channels, :live
    get "/post/:id", Routes::Channels, :post

    # Channel catch-all, to redirect future routes to the channel's home
    # NOTE: defined last in order to be processed after the other routes
    get "/channel/:ucid/*", Routes::Channels, :redirect_home

    # /c/LinusTechTips
    get "/c/:user", Routes::Channels, :brand_redirect
    get "/c/:user/:tab", Routes::Channels, :brand_redirect

    # /user/linustechtips (Not always the same as /c/)
    get "/user/:user", Routes::Channels, :brand_redirect
    get "/user/:user/:tab", Routes::Channels, :brand_redirect

    # /@LinusTechTips (Handle)
    get "/@:user", Routes::Channels, :brand_redirect
    get "/@:user/:tab", Routes::Channels, :brand_redirect

    # /attribution_link?a=anything&u=/channel/UCZYTClx2T1of7BRZ86-8fow
    get "/attribution_link", Routes::Channels, :brand_redirect
    get "/attribution_link/:tab", Routes::Channels, :brand_redirect

    # /profile?user=linustechtips
    get "/profile", Routes::Channels, :profile
    get "/profile/*", Routes::Channels, :profile
  end

  def register_watch_routes
    get "/watch", Routes::Watch, :handle
    post "/watch_ajax", Routes::Watch, :mark_watched
    get "/watch/:id", Routes::Watch, :redirect
    get "/live/:id", Routes::Watch, :redirect
    get "/shorts/:id", Routes::Watch, :redirect
    get "/clip/:clip", Routes::Watch, :clip
    get "/w/:id", Routes::Watch, :redirect
    get "/v/:id", Routes::Watch, :redirect
    get "/e/:id", Routes::Watch, :redirect

    post "/download", Routes::Watch, :download

    get "/embed/", Routes::Embed, :redirect
    get "/embed/:id", Routes::Embed, :show
  end

  def register_yt_playlist_routes
    get "/playlist", Routes::Playlists, :show
    get "/show/:id", Routes::Playlists, :show
    get "/mix", Routes::Playlists, :mix
    get "/watch_videos", Routes::Playlists, :watch_videos
  end

  def register_search_routes
    get "/opensearch.xml", Routes::Search, :opensearch
    get "/results", Routes::Search, :results
    get "/search", Routes::Search, :search
    post "/search", Routes::Search, :search
    get "/hashtag/:hashtag", Routes::Search, :hashtag
  end

  # -------------------
  #  Proxy routes
  # -------------------

  def register_api_manifest_routes
    get "/api/manifest/dash/id/:id", Routes::API::Manifest, :get_dash_video_id

    get "/api/manifest/dash/id/videoplayback", Routes::API::Manifest, :get_dash_video_playback
    get "/api/manifest/dash/id/videoplayback/*", Routes::API::Manifest, :get_dash_video_playback_greedy

    options "/api/manifest/dash/id/videoplayback", Routes::API::Manifest, :options_dash_video_playback
    options "/api/manifest/dash/id/videoplayback/*", Routes::API::Manifest, :options_dash_video_playback

    get "/api/manifest/hls_playlist/*", Routes::API::Manifest, :get_hls_playlist
    get "/api/manifest/hls_variant/*", Routes::API::Manifest, :get_hls_variant
  end

  def register_video_playback_routes
    get "/videoplayback", Routes::VideoPlayback, :get_video_playback
    get "/videoplayback/*", Routes::VideoPlayback, :get_video_playback_greedy

    options "/videoplayback", Routes::VideoPlayback, :options_video_playback
    options "/videoplayback/*", Routes::VideoPlayback, :options_video_playback

    get "/latest_version", Routes::VideoPlayback, :latest_version
  end

  def register_image_routes
    get "/ggpht/:id", Routes::Images, :ggpht
    get "/ggpht/ytc/:id", Routes::Images, :ggpht
    # Keep the fixed-host proxy available for legacy multi-part avatar paths.
    get "/ggpht/*", Routes::Images, :ggpht
    options "/sb/:authority/:id/:storyboard/:index", Routes::Images, :options_storyboard
    get "/sb/:authority/:id/:storyboard/:index", Routes::Images, :get_storyboard
    get "/s_p/:id/:name", Routes::Images, :s_p_image
    get "/yts/img/:name", Routes::Images, :yts_image
    get "/vi/:id/:name", Routes::Images, :thumbnails
    get "/pl_c/:id/:name", Routes::Images, :pl_c_image
    get "/tvfilm_banner/:id/:name", Routes::Images, :tvfilm_banner_image
  end

  def register_proxy_routes
    # SABR proxy routes
    get "/proxy", Routes::Proxy, :proxy
    get "/proxy/*", Routes::Proxy, :proxy
    post "/proxy", Routes::Proxy, :proxy
    post "/proxy/*", Routes::Proxy, :proxy
    options "/proxy", Routes::Proxy, :options
    options "/proxy/*", Routes::Proxy, :options
  end

  def register_companion_routes
    if CONFIG.invidious_companion.present?
      get "/companion/*", Routes::Companion, :get_companion
      post "/companion/*", Routes::Companion, :post_companion
      options "/companion/*", Routes::Companion, :options_companion
    end
  end

  # -------------------
  #  API routes
  # -------------------

  def register_tv_pairing_api_routes
    post "/api/v1/tv/pairing/start", Routes::API::V1::TvPairing, :start
    post "/api/v1/tv/pairing/token", Routes::API::V1::TvPairing, :token
  end

  def register_api_v1_routes
    self.register_tv_pairing_api_routes
    {% begin %}
      {{ namespace = Routes::API::V1 }}

      # Videos
      get "/api/v1/spoilers/publications", {{ namespace }}::ChannelSpoilers, :publications
      get "/api/v1/ai/status", {{ namespace }}::AiChannels, :status
      get "/api/v1/ai/channels", {{ namespace }}::AiChannels, :channels
      get "/api/v1/sponsorblock/:id", {{ namespace }}::SponsorBlock, :segments
      get "/api/v1/dearrow/:id", {{ namespace }}::DeArrow, :title
      get "/api/v1/dearrow/:id/submissions", {{ namespace }}::DeArrow, :submissions
      get "/api/v1/videos/:id/downloads", {{ namespace }}::Videos, :downloads
      get "/api/v1/videos/:id/download", {{ namespace }}::Videos, :download_file
      get "/api/v1/videos/:id", {{ namespace }}::Videos, :videos
      get "/api/v1/storyboards/:id", {{ namespace }}::Videos, :storyboards
      get "/api/v1/captions/:id", {{ namespace }}::Videos, :captions
      get "/api/v1/annotations/:id", {{ namespace }}::Videos, :annotations
      get "/api/v1/comments/:id", {{ namespace }}::Videos, :comments
      get "/api/v1/clips/:id", {{ namespace }}::Videos, :clips
      get "/api/v1/channels/:ucid/clips", {{ namespace }}::Clips, :channel
      get "/api/v1/transcripts/:id", {{ namespace }}::Videos, :transcripts
      get "/api/v1/live_chat/:id", {{ namespace }}::LiveChat, :replay

      # Feeds
      get "/api/v1/trending", {{ namespace }}::Feeds, :trending
      get "/api/v1/popular", {{ namespace }}::Feeds, :popular

      # Channels
      get "/api/v1/channels/:ucid", {{ namespace }}::Channels, :home
      get "/api/v1/channels/:ucid/latest", {{ namespace }}::Channels, :latest
      get "/api/v1/channels/:ucid/videos", {{ namespace }}::Channels, :videos
      get "/api/v1/channels/:ucid/shorts", {{ namespace }}::Channels, :shorts
      get "/api/v1/channels/:ucid/streams", {{ namespace }}::Channels, :streams
      get "/api/v1/channels/:ucid/podcasts", {{ namespace }}::Channels, :podcasts
      get "/api/v1/channels/:ucid/releases", {{ namespace }}::Channels, :releases
      get "/api/v1/channels/:ucid/courses", {{ namespace }}::Channels, :courses
      get "/api/v1/channels/:ucid/shows", {{ namespace }}::Channels, :shows
      get "/api/v1/channels/:ucid/playlists", {{ namespace }}::Channels, :playlists
      get "/api/v1/channels/:ucid/community", {{ namespace }}::Channels, :community
      get "/api/v1/channels/:ucid/posts", {{ namespace }}::Channels, :community
      get "/api/v1/channels/:ucid/channels", {{ namespace }}::Channels, :channels
      get "/api/v1/channels/:ucid/search", {{ namespace }}::Channels, :search

      # Posts
      get "/api/v1/post/:id", {{ namespace }}::Channels, :post
      get "/api/v1/post/:id/comments", {{ namespace }}::Channels, :post_comments

      # 301 redirects to new /api/v1/channels/community/:ucid and /:ucid/community
      get "/api/v1/channels/comments/:ucid", {{ namespace }}::Channels, :channel_comments_redirect
      get "/api/v1/channels/:ucid/comments", {{ namespace }}::Channels, :channel_comments_redirect

      # Search
      get "/api/v1/search", {{ namespace }}::Search, :search
      get "/api/v1/search/suggestions", {{ namespace }}::Search, :search_suggestions
      get "/api/v1/hashtag/:hashtag", {{ namespace }}::Search, :hashtag


      post "/api/v1/mobile/login", {{ namespace }}::Mobile, :login
      get "/api/v1/mobile/registration", {{ namespace }}::Mobile, :registration
      post "/api/v1/mobile/register", {{ namespace }}::Mobile, :register
      post "/api/v1/auth/account/username", {{ namespace }}::Account, :username
      post "/api/v1/auth/account/password", {{ namespace }}::Account, :password
      post "/api/v1/auth/account/delete", {{ namespace }}::Account, :delete
      get "/api/v1/auth/account/sessions", {{ namespace }}::Account, :sessions
      post "/api/v1/auth/account/sessions/revoke", {{ namespace }}::Account, :revoke
      post "/api/v1/auth/account/tokens", {{ namespace }}::Account, :token

      # Authenticated
      get "/api/v1/auth/blocked_channels", {{ namespace }}::BlockedChannels, :index
      post "/api/v1/auth/blocked_channels/:ucid", {{ namespace }}::BlockedChannels, :block
      delete "/api/v1/auth/blocked_channels/:ucid", {{ namespace }}::BlockedChannels, :unblock

      get "/api/v1/auth/dearrow/identity", {{ namespace }}::DeArrow, :identity
      put "/api/v1/auth/dearrow/identity", {{ namespace }}::DeArrow, :import_identity
      get "/api/v1/auth/dearrow/:id/submissions", {{ namespace }}::DeArrow, :submissions
      post "/api/v1/auth/dearrow/:id", {{ namespace }}::DeArrow, :submit

      get "/api/v1/auth/clips", {{ namespace }}::Clips, :index
      post "/api/v1/auth/clips", {{ namespace }}::Clips, :create
      delete "/api/v1/auth/clips/:id", {{ namespace }}::Clips, :delete
      get "/api/v1/auth/csrf", {{ namespace }}::Authenticated, :get_csrf
      get "/api/v1/auth/preferences", {{ namespace }}::Authenticated, :get_preferences
      post "/api/v1/auth/preferences", {{ namespace }}::Authenticated, :set_preferences
      patch "/api/v1/auth/preferences", {{ namespace }}::Authenticated, :patch_preferences
      patch "/api/v1/auth/chat_preferences", {{ namespace }}::Authenticated, :set_chat_preferences
      get "/api/v1/auth/chat_timing/:id", {{ namespace }}::Authenticated, :get_chat_timing
      put "/api/v1/auth/chat_timing/:id", {{ namespace }}::Authenticated, :set_chat_timing

      get "/api/v1/auth/export/invidious", {{ namespace }}::Authenticated, :export_invidious
      post "/api/v1/auth/import/invidious", {{ namespace }}::Authenticated, :import_invidious

      get "/api/v1/auth/history", {{ namespace }}::Authenticated, :get_history
      post "/api/v1/auth/history/:id", {{ namespace }}::Authenticated, :mark_watched
      delete "/api/v1/auth/history/:id", {{ namespace }}::Authenticated, :mark_unwatched
      delete "/api/v1/auth/history", {{ namespace }}::Authenticated, :clear_history

      get "/api/v1/auth/playback", {{ namespace }}::Authenticated, :get_playback_positions
      get "/api/v1/auth/playback/:id", {{ namespace }}::Authenticated, :get_playback_position
      put "/api/v1/auth/playback/:id", {{ namespace }}::Authenticated, :set_playback_position
      delete "/api/v1/auth/playback/:id", {{ namespace }}::Authenticated, :delete_playback_position
      delete "/api/v1/auth/playback", {{ namespace }}::Authenticated, :clear_playback_positions

      get "/api/v1/auth/feed/rss", {{ namespace }}::Authenticated, :rss_link
      get "/api/v1/auth/feed", {{ namespace }}::Authenticated, :feed

      get "/api/v1/auth/subscriptions", {{ namespace }}::Authenticated, :get_subscriptions
      get "/api/v1/auth/subscriptions/export", {{ namespace }}::Authenticated, :export_subscriptions
      get "/api/v1/auth/subscriptions/search", {{ namespace }}::Authenticated, :search_subscriptions
      post "/api/v1/auth/subscriptions/:ucid", {{ namespace }}::Authenticated, :subscribe_channel
      delete "/api/v1/auth/subscriptions/:ucid", {{ namespace }}::Authenticated, :unsubscribe_channel

      put "/api/v1/auth/saved_playlists/:id", {{ namespace }}::Authenticated, :save_external_playlist
      delete "/api/v1/auth/saved_playlists/:id", {{ namespace }}::Authenticated, :unsave_external_playlist
      get "/api/v1/auth/playlists/:plid/feed", {{ namespace }}::Authenticated, :playlist_feed
      get "/api/v1/auth/playlists", {{ namespace }}::Authenticated, :list_playlists
      post "/api/v1/auth/playlists", {{ namespace }}::Authenticated, :create_playlist
      patch "/api/v1/auth/playlists/:plid",{{ namespace }}:: Authenticated, :update_playlist_attribute
      delete "/api/v1/auth/playlists/:plid", {{ namespace }}::Authenticated, :delete_playlist
      post "/api/v1/auth/playlists/:plid/videos", {{ namespace }}::Authenticated, :insert_video_into_playlist
      delete "/api/v1/auth/playlists/:plid/videos/:index", {{ namespace }}::Authenticated, :delete_video_in_playlist

      get "/api/v1/auth/tokens", {{ namespace }}::Authenticated, :get_tokens
      post "/api/v1/auth/tokens/register", {{ namespace }}::Authenticated, :register_token
      post "/api/v1/auth/tokens/unregister", {{ namespace }}::Authenticated, :unregister_token

      if CONFIG.enable_user_notifications
        get "/api/v1/auth/notifications", {{ namespace }}::Authenticated, :notifications
        post "/api/v1/auth/notifications", {{ namespace }}::Authenticated, :notifications
      end

      # Misc
      get "/api/v1/stats", {{ namespace }}::Misc, :stats
      get "/api/v1/playlists/:plid", {{ namespace }}::Misc, :get_playlist
      get "/api/v1/auth/playlists/:plid", {{ namespace }}::Misc, :get_playlist
      get "/api/v1/mixes/:rdid", {{ namespace }}::Misc, :mixes
      get "/api/v1/resolveurl", {{ namespace }}::Misc, :resolve_url
    {% end %}
  end
end
