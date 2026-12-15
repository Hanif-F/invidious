require "../frontend/watched_indicator"
require "../frontend/watch_page"
require "../frontend/ai_thumbnail"
require "../helpers/channel_avatars"
require "../videos/view_counts"

struct PlaylistVideo
  include DB::Serializable

  property title : String
  property id : String
  property author : String
  property ucid : String
  @[DB::Field(ignore: true)]
  property author_thumbnail : String? = nil
  property length_seconds : Int32
  property published : Time
  # Remote playlist responses may omit publication metadata; keep DB rows unchanged.
  @[DB::Field(ignore: true)]
  property published_known : Bool = true
  property plid : String
  property index : Int64
  property live_now : Bool
  property members_only : Bool = false
  @[DB::Field(ignore: true)]
  property views : Int64? = nil
  @[DB::Field(ignore: true)]
  property view_count_precision : String? = nil
  @[DB::Field(ignore: true)]
  property view_count_type : String? = nil

  def to_xml(xml : XML::Builder)
    xml.element("entry") do
      xml.element("id") { xml.text "yt:video:#{self.id}" }
      xml.element("yt:videoId") { xml.text self.id }
      xml.element("yt:channelId") { xml.text self.ucid }
      xml.element("title") { xml.text self.title }
      xml.element("link", rel: "alternate", href: "#{HOST_URL}/watch?v=#{self.id}")

      xml.element("author") do
        xml.element("name") { xml.text self.author }
        xml.element("uri") { xml.text "#{HOST_URL}/channel/#{self.ucid}" }
      end

      xml.element("content", type: "xhtml") do
        xml.element("div", xmlns: "http://www.w3.org/1999/xhtml") do
          xml.element("a", href: "#{HOST_URL}/watch?v=#{self.id}") do
            xml.element("img", src: "#{HOST_URL}/vi/#{self.id}/mqdefault.jpg")
          end
        end
      end

      xml.element("published") { xml.text self.published.to_s("%Y-%m-%dT%H:%M:%S%:z") }
      xml.element("updated") { xml.text self.published.to_rfc3339 }

      xml.element("media:group") do
        xml.element("media:title") { xml.text self.title }
        xml.element("media:thumbnail", url: "#{HOST_URL}/vi/#{self.id}/mqdefault.jpg",
          width: "320", height: "180")
      end
    end
  end

  def to_xml(_xml : Nil = nil)
    XML.build { |xml| to_xml(xml) }
  end

  def to_json(locale : String?, json : JSON::Builder)
    to_json(json, locale: locale)
  end

  def to_json(json : JSON::Builder, index : Int32? = nil, *, locale : String? = nil, include_publication = false)
    json.object do
      json.field "type", "video"

      json.field "title", self.title
      json.field "videoId", self.id

      json.field "author", self.author
      json.field "authorId", self.ucid
      json.field "authorUrl", "/channel/#{self.ucid}"

      if url = Invidious::ChannelAvatars.proxy_url(self.author_thumbnail)
        json.field "authorThumbnails", [{url: url, width: 88, height: 88}]
      end

      json.field "videoThumbnails" do
        Invidious::JSONify::APIv1.thumbnails(json, self.id)
      end

      if index
        json.field "index", index
        json.field "indexId", self.index.to_u64.to_s(16).upcase
      else
        json.field "index", self.index
      end

      json.field "lengthSeconds", self.length_seconds
      json.field "liveNow", self.live_now
      json.field "isMember", self.members_only
      if include_publication && self.published_known && (date = Invidious::ChannelSpoilers.publication(self.published))
        json.field "published", date.to_unix
      end
      Invidious::Videos::ViewCounts.from_item(self).try &.to_json_fields(json, locale)
    end
  end

  def to_json(_json : Nil, index : Int32? = nil)
    JSON.build { |json| to_json(json, index: index) }
  end
end

struct Playlist
  include DB::Serializable

  property title : String
  property id : String
  property author : String
  property author_thumbnail : String
  property ucid : String
  property description : String
  property description_html : String
  property video_count : Int32
  property views : Int64
  property updated : Time
  property thumbnail : String?
  property subtitle : String?

  def to_json(offset, json : JSON::Builder, video_id : String? = nil, include_publication = false)
    json.object do
      json.field "type", "playlist"
      json.field "title", self.title
      json.field "playlistId", self.id
      json.field "playlistThumbnail", self.thumbnail

      json.field "author", self.author
      json.field "authorId", self.ucid
      if !self.ucid.empty?
        json.field "authorUrl", "/channel/#{self.ucid}"
      else
        json.field "authorUrl", ""
      end
      json.field "subtitle", self.subtitle

      json.field "authorThumbnails" do
        json.array do
          qualities = {32, 48, 76, 100, 176, 512}

          qualities.each do |quality|
            json.object do
              json.field "url", self.author_thumbnail.not_nil!.gsub(/=\d+/, "=s#{quality}")
              json.field "width", quality
              json.field "height", quality
            end
          end
        end
      end

      json.field "description", self.description
      json.field "descriptionHtml", self.description_html
      json.field "videoCount", self.video_count

      json.field "viewCount", self.views
      json.field "updated", self.updated.to_unix
      json.field "isListed", self.privacy.public?

      json.field "videos" do
        json.array do
          videos = Invidious::Playlists::Playlists.get_playlist_videos(self, offset: offset, video_id: video_id)
          videos.each do |video|
            video.to_json(json, include_publication: include_publication)
          end
        end
      end
    end
  end

  def to_json(offset, _json : Nil = nil, video_id : String? = nil, *, include_publication = false)
    JSON.build do |json|
      to_json(offset, json, video_id, include_publication)
    end
  end

  def privacy
    PlaylistPrivacy::Public
  end
end

enum PlaylistPrivacy
  Public   = 0
  Unlisted = 1
  Private  = 2
end

struct InvidiousPlaylist
  include DB::Serializable

  property title : String
  property id : String
  property author : String
  property description : String = ""
  property video_count : Int32
  property created : Time
  property updated : Time

  @[DB::Field(converter: InvidiousPlaylist::PlaylistPrivacyConverter)]
  property privacy : PlaylistPrivacy = PlaylistPrivacy::Private
  property index : Array(Int64)

  @[DB::Field(ignore: true)]
  property thumbnail_id : String?

  module PlaylistPrivacyConverter
    def self.from_rs(rs)
      return PlaylistPrivacy.parse(String.new(rs.read(Slice(UInt8))))
    end
  end

  def display_author : String
    Invidious::Database::Users.display_name(author)
  end

  def to_json(offset, json : JSON::Builder, video_id : String? = nil, include_publication = false)
    json.object do
      json.field "type", "invidiousPlaylist"
      json.field "title", self.title
      json.field "playlistId", self.id

      json.field "author", display_author
      json.field "authorId", self.ucid
      json.field "authorUrl", nil
      json.field "authorThumbnails", [] of String

      json.field "description", ::Invidious::Helpers.html_to_content(self.description_html)
      json.field "descriptionHtml", self.description_html
      json.field "videoCount", self.video_count

      json.field "viewCount", self.views
      json.field "updated", self.updated.to_unix
      json.field "isListed", self.privacy.public?

      json.field "videos" do
        json.array do
          if (!offset || offset == 0) && !video_id.nil?
            index = Invidious::Database::PlaylistVideos.select_index(self.id, video_id)
            offset = self.index.index(index) || 0
          end

          videos = Invidious::Playlists::Playlists.get_playlist_videos(self, offset: offset, video_id: video_id)
          videos.each_with_index do |video, idx|
            video.to_json(json, offset + idx, include_publication: include_publication)
          end
        end
      end
    end
  end

  def to_json(offset, _json : Nil = nil, video_id : String? = nil, *, include_publication = false)
    JSON.build do |json|
      to_json(offset, json, video_id, include_publication)
    end
  end

  def thumbnail
    # TODO: Get playlist thumbnail from playlist data rather than first video
    @thumbnail_id ||= Invidious::Database::PlaylistVideos.select_one_id(self.id, self.index) || "-----------"
    "/vi/#{@thumbnail_id}/mqdefault.jpg"
  end

  def author_thumbnail
    nil
  end

  def ucid
    nil
  end

  def views
    0_i64
  end

  def description_html
    HTML.escape(self.description)
  end
end

module Invidious::Playlists::Playlists
  extend self

  def create_playlist(title, privacy, user)
    plid = "IVPL#{Random::Secure.urlsafe_base64(24)[0, 31]}"

    playlist = InvidiousPlaylist.new({
      title:       title.byte_slice(0, 150).scrub(""),
      id:          plid,
      author:      user.email,
      description: "", # Max 5000 characters
      video_count: 0,
      created:     Time.utc,
      updated:     Time.utc,
      privacy:     privacy,
      index:       [] of Int64,
    })

    Invidious::Database::Playlists.insert_owned(playlist)

    return playlist
  end

  def subscribe_playlist(user, playlist)
    if playlist.privacy.private? && playlist.author != user.email
      raise NotFoundException.new("Playlist does not exist.")
    end
    Invidious::Database::SavedPlaylists.save(user.email, Invidious::NativePlaylists.metadata(playlist, user.email))
  end

  def produce_playlist_continuation(id, index)
    if id.starts_with? "UC"
      id = "UU" + id.lchop("UC")
    end
    plid = "VL" + id

    # Emulate a "request counter" increment, to make perfectly valid
    # ctokens, even if at the time of writing, it's ignored by youtube.
    request_count = (index / 100).to_i64 || 1_i64

    data = {"1:varint" => index.to_i64}
      .try { |i| Protodec::Any.cast_json(i) }
      .try { |i| Protodec::Any.from_json(i) }
      .try { |i| Base64.urlsafe_encode(i, padding: false) }

    object = {
      "80226972:embedded" => {
        "2:string" => plid,
        "3:base64" => {
          "1:varint"     => request_count,
          "15:string"    => "PT:#{data}",
          "104:embedded" => {"1:0:varint" => 0_i64},
        },
        "35:string" => id,
      },
    }

    continuation = object.try { |i| Protodec::Any.cast_json(i) }
      .try { |i| Protodec::Any.from_json(i) }
      .try { |i| Base64.urlsafe_encode(i) }
      .try { |i| URI.encode_www_form(i) }

    return continuation
  end

  def get_playlist(plid : String)
    if plid.starts_with? "IV"
      if playlist = Invidious::Database::Playlists.select(id: plid)
        return playlist
      else
        raise NotFoundException.new("Playlist does not exist.")
      end
    else
      return Invidious::Playlists::Playlists.fetch_playlist(plid)
    end
  end

  def fetch_playlist(plid : String)
    if plid.starts_with? "UC"
      plid = "UU#{plid.lchop("UC")}"
    end

    initial_data = YoutubeAPI.browse("VL" + plid, params: "")

    playlist_sidebar_renderer = initial_data.dig?("sidebar", "playlistSidebarRenderer", "items")
    raise InfoException.new("Could not extract playlistSidebarRenderer.") if !playlist_sidebar_renderer

    playlist_info = playlist_sidebar_renderer.dig?(0, "playlistSidebarPrimaryInfoRenderer")
    raise InfoException.new("Could not extract playlist info") if !playlist_info

    title = playlist_info.dig?("title", "runs", 0, "text").try &.as_s || ""

    desc_item = playlist_info["description"]?

    description_txt = desc_item.try &.["runs"]?.try &.as_a
      .map(&.["text"].as_s).join("") || desc_item.try &.["simpleText"]?.try &.as_s || ""

    description_html = desc_item.try &.["runs"]?.try &.as_a
      .try { |run| content_to_comment_html(run).try &.to_s } || "<p></p>"

    thumbnail = playlist_info.dig?(
      "thumbnailRenderer", "playlistVideoThumbnailRenderer",
      "thumbnail", "thumbnails", 0, "url"
    ).try &.as_s || playlist_info.dig?(
      "thumbnailRenderer", "playlistCustomThumbnailRenderer",
      "thumbnail", "thumbnails", 0, "url"
    ).try &.as_s

    views = 0_i64
    updated = Time.utc
    video_count = 0

    subtitle = extract_text(initial_data.dig?("header", "playlistHeaderRenderer", "subtitle"))

    playlist_info["stats"]?.try &.as_a.each do |stat|
      text = stat["runs"]?.try &.as_a.map(&.["text"].as_s).join("") || stat["simpleText"]?.try &.as_s
      next if !text

      if text.includes? "video"
        video_count = text.gsub(/\D/, "").to_i? || 0
      elsif text.includes? "episode"
        video_count = text.gsub(/\D/, "").to_i? || 0
      elsif text.includes? "view"
        views = text.gsub(/\D/, "").to_i64? || 0_i64
      elsif !text.includes? "Pay to watch"
        updated = decode_date(text.lchop("Last updated on ").lchop("Updated "))
      end
    end

    if playlist_sidebar_renderer.size < 2
      author = ""
      author_thumbnail = ""
      ucid = ""
    else
      author_info = playlist_sidebar_renderer[1].dig?(
        "playlistSidebarSecondaryInfoRenderer", "videoOwner", "videoOwnerRenderer"
      )

      raise InfoException.new("Could not extract author info") if !author_info

      author = author_info.dig?("title", "runs", 0, "text").try &.as_s || ""
      author_thumbnail = author_info.dig?("thumbnail", "thumbnails", 0, "url").try &.as_s || ""
      ucid = author_info.dig?("title", "runs", 0, "navigationEndpoint", "browseEndpoint", "browseId").try &.as_s || ""
    end

    return Playlist.new({
      title:            title,
      id:               plid,
      author:           author,
      author_thumbnail: author_thumbnail,
      ucid:             ucid,
      description:      description_txt,
      description_html: description_html,
      video_count:      video_count,
      views:            views,
      updated:          updated,
      thumbnail:        thumbnail,
      subtitle:         subtitle,
    })
  end

  def get_playlist_videos(playlist : InvidiousPlaylist | Playlist, offset : Int32, video_id = nil)
    # Show empty playlist if requested page is out of range
    # (e.g, when a new playlist has been created, offset will be negative)
    if offset >= playlist.video_count || offset < 0
      return [] of PlaylistVideo
    end

    if playlist.is_a? InvidiousPlaylist
      Invidious::Database::PlaylistVideos.select(playlist.id, playlist.index, offset, limit: 100)
    else
      if video_id
        initial_data = YoutubeAPI.next({
          "videoId"    => video_id,
          "playlistId" => playlist.id,
        })
        offset = initial_data.dig?("contents", "twoColumnWatchNextResults", "playlist", "playlist", "currentIndex").try &.as_i || offset
      end

      videos = [] of PlaylistVideo | ProblematicTimelineItem

      until videos.size >= 200 || videos.size == playlist.video_count || offset >= playlist.video_count
        # 100 videos per request
        ctoken = Invidious::Playlists::Playlists.produce_playlist_continuation(playlist.id, offset)
        initial_data = YoutubeAPI.browse(ctoken)
        videos += Invidious::Playlists::Playlists.extract_playlist_videos(playlist.id, initial_data)

        offset += 100
      end

      return videos
    end
  end

  # Only date-shaped, non-link metadata is eligible. View counts and channel names
  # must not be interpreted as years by decode_date's permissive year parser.
  def playlist_publication_date(metadata_rows : Array(JSON::Any)?) : Time?
    metadata_rows.try &.each do |row|
      row["metadataParts"]?.try(&.as_a?).try &.each do |part|
        next if part["icon"]? || part.dig?("text", "commandRuns")
        text = part.dig?("text", "content").try(&.as_s?).try &.strip
        next unless text
        next unless text.matches?(/\A(?:(?:Streamed|Premiered) )?(?:\d+\s*(?:seconds?|minutes?|hours?|days?|weeks?|months?|years?|s|mi?n|h|d|w|mo|y) ago|today|yesterday|[A-Z][a-z]{2} \d{1,2}, \d{4}|\d{4})\z/)
        begin
          return decode_date(text.sub(/\A(?:Streamed|Premiered) /, ""))
        rescue
          # Optional metadata must never discard the playlist video.
        end
      end
    end
    nil
  end

  # TODO (2026-06-24): Migrate this function to use parsers instead, as it uses,
  # the same LockupViewModel used in Channel videos and Youtube playlists that
  # appears on searches (Invidious /search endpoint).
  # Related to https://github.com/iv-org/invidious/pull/5736
  def extract_playlist_videos(playlist_id : String, initial_data : Hash(String, JSON::Any))
    videos = [] of PlaylistVideo | ProblematicTimelineItem

    if initial_data["contents"]?
      tabs = initial_data["contents"]["twoColumnBrowseResultsRenderer"]["tabs"]
      tabs_renderer = tabs.as_a.select(&.["tabRenderer"]["selected"]?.try &.as_bool)[0]["tabRenderer"]

      # Watch out the two versions, with and without "s"
      if tabs_renderer["contents"]? || tabs_renderer["content"]?
        # Initial playlist data
        tabs_contents = tabs_renderer.["contents"]? || tabs_renderer.["content"]

        list_renderer = tabs_contents.["sectionListRenderer"]["contents"][0]
        contents = list_renderer.["itemSectionRenderer"]["contents"].as_a
      else
        # Continuation data
        contents = initial_data["onResponseReceivedActions"][0]?
          .try &.["appendContinuationItemsAction"]["continuationItems"].as_a
      end
    else
      contents = initial_data.dig?("onResponseReceivedActions", 0, "appendContinuationItemsAction", "continuationItems").try &.as_a
      contents ||= initial_data["response"]?.try &.["continuationContents"]["playlistVideoListContinuation"]["contents"].as_a
    end

    contents = contents.try &.flat_map do |item|
      item.dig?("playlistVideoListRenderer", "contents").try(&.as_a?) || [item]
    end
    contents.try &.each do |item|
      if i = item["lockupViewModel"]?
        thumbnail_view_model = i.dig?(
          "contentImage", "thumbnailViewModel"
        )

        watch_endpoint = i.dig?("rendererContext", "commandContext", "onTap", "innertubeCommand", "watchEndpoint")
        video_id = watch_endpoint.try &.["videoId"]?.try &.as_s
        plid = watch_endpoint.try &.["playlistId"]?.try &.as_s || playlist_id
        index = watch_endpoint.try &.["index"]?.try &.as_i64

        metadata = i["metadata"]?
        lockup_metadata_view_model = metadata.try &.dig?("lockupMetadataViewModel")
        title = lockup_metadata_view_model.try &.dig?("title", "content").try &.as_s
        lockup_metadata = lockup_metadata_view_model.try &.dig?("metadata")
        metadata_rows = lockup_metadata.try &.dig?("contentMetadataViewModel", "metadataRows").try &.as_a

        # Find the metadataParts with commandRuns inside, which contains author
        # information.
        metadata_parts = metadata_rows.try &.find do |row|
          parts = row["metadataParts"]?.try &.as_a
          parts && parts.any? { |item2| item2.dig?("text", "commandRuns").try &.as_a }
        end.try &.["metadataParts"].as_a

        if author_info = metadata_parts.try &.find(&.dig?("text", "commandRuns"))
             .try &.["text"]
          author = author_info["content"].as_s
          ucid = author_info.dig?("commandRuns", 0, "onTap", "innertubeCommand", "browseEndpoint", "browseId")
            .try &.as_s
        end

        length = Invidious::Videos::Membership.thumbnail_duration(thumbnail_view_model)
        length_seconds = decode_length_seconds(length) if length

        live = false

        if !length_seconds
          live = true
          length_seconds = 0
        end

        published = Invidious::Playlists::Playlists.playlist_publication_date(metadata_rows)
        video = PlaylistVideo.new({
          title:          title || "",
          id:             video_id || "",
          author:         author || "",
          ucid:           ucid || "",
          length_seconds: length_seconds,
          published:      published || Time.utc,
          plid:           plid,
          live_now:       live,
          members_only:   Invidious::Videos::Membership.detected?(i),
          index:          index || -1_i64,
        })
        video.published_known = !published.nil?
        if count = Invidious::Videos::ViewCounts.from_renderer(i)
          video.views = count.value
          video.view_count_precision = count.precision
          video.view_count_type = count.kind
        end
        video.author_thumbnail = Invidious::ChannelAvatars.lockup_thumbnail(lockup_metadata_view_model, video.ucid)
        videos << video
      elsif i = item["playlistVideoRenderer"]?
        endpoint = i.dig?("navigationEndpoint", "watchEndpoint")
        byline = (i["shortBylineText"]? || i["longBylineText"]?).try(&.dig?("runs", 0))
        length = extract_text(i["lengthText"]?)
        video = PlaylistVideo.new({
          title:          extract_text(i["title"]?) || "",
          id:             i["videoId"]?.try(&.as_s?) || "",
          author:         byline.try(&.["text"]?).try(&.as_s?) || "",
          ucid:           byline.try(&.dig?("navigationEndpoint", "browseEndpoint", "browseId")).try(&.as_s?) || "",
          length_seconds: length ? decode_length_seconds(length) : 0,
          published:      Time.unix(0),
          plid:           endpoint.try(&.["playlistId"]?).try(&.as_s?) || playlist_id,
          index:          endpoint.try(&.["index"]?).try(&.as_i64?) || extract_text(i["index"]?).try(&.to_i64?).try(&.-(1)) || -1_i64,
          live_now:       false,
          members_only:   Invidious::Videos::Membership.detected?(i),
        })
        video.published_known = false
        if count = Invidious::Videos::ViewCounts.from_renderer(i)
          video.views = count.value
          video.view_count_precision = count.precision
          video.view_count_type = count.kind
        end
        videos << video
      end
    rescue ex
      videos << ProblematicTimelineItem.new(parse_exception: ex)
    end

    return videos
  end

  def template_playlist(playlist, listen, thin_mode = false, editable = false, watched = [] of String, *, ai_thumbnails = {} of String => String, locale : String? = nil, spoiler_env = nil)
    Invidious::Playlists::Playlists.template_queue(playlist, listen, false, thin_mode, editable, watched, ai_thumbnails: ai_thumbnails, locale: locale, spoiler_env: spoiler_env)
  end

  # The DOM carries occurrence indices; video IDs alone are not unique in playlists.
  def template_queue(playlist, listen, mix = false, thin_mode = false, editable = false, watched = [] of String, *, ai_thumbnails = {} of String => String, locale : String? = nil, spoiler_env = nil)
    videos = playlist["videos"].as_a
    desktop = !spoiler_env || Invidious::Frontend::Desktop.browser_html?(spoiler_env)
    cached_dates = {} of String => Time?
    if spoiler_env
      Invidious::Frontend::ChannelSpoilers.prepare_queue(spoiler_env, videos)
      cached_dates = spoiler_env.get?("spoiler_dates").try(&.as(Hash(String, Time?))) || cached_dates if desktop
      avatar_ids = videos.compact_map { |entry| entry["authorId"]?.try(&.as_s?) }
      Invidious::Frontend::ChannelAvatars.prepare_ids(spoiler_env, avatar_ids)
    end
    plid = playlist[mix ? "mixId" : "playlistId"].as_s
    String.build do |html|
      html << %(<div class="queue-metadata" hidden data-title="#{HTML.escape(playlist["title"].as_s)}")
      if count = playlist["videoCount"]?
        html << %( data-count="#{count.as_i}")
      end
      html << "></div><ol>"
      videos.each do |video|
        id = video["videoId"].as_s
        index = video["index"].as_i64
        title = HTML.escape(video["title"].as_s)
        author = HTML.escape(video["author"].as_s)
        url = "/watch?v=#{URI.encode_www_form(id)}&list=#{URI.encode_www_form(plid)}"
        url += "&index=#{index}" unless mix
        url += "&listen=1" if listen
        html << %(<li class="queue-row media-item#{" watch-video-row" if desktop}" data-dearrow-row data-video-id="#{HTML.escape(id)}" data-index="#{index}" data-unavailable="#{author.empty?}")
        html << %( data-channel-id="#{HTML.escape(video["authorId"]?.try(&.as_s?) || "")}") if spoiler_env && desktop
        if !mix && (index_id = video["indexId"]?.try &.as_s?)
          occurrence = index_id.to_u64(16).to_s
          html << %( data-occurrence="#{occurrence}")
          html << %( data-remove-index="#{occurrence}") if editable
        end
        html << ">"
        html << %(<a href="#{HTML.escape(url)}"><span class="queue-number">#{index >= 0 ? (index + 1).to_s : ""}</span>)
        html << %(<span class="queue-thumbnail#{" thumbnail video-thumbnail watch-video-thumbnail" if desktop}">)
        image = if ai_kind = ai_thumbnails[video["authorId"]?.try(&.as_s?) || ""]?
                  Invidious::Frontend::AiThumbnail.render(ai_kind, locale, compact: true)
                elsif thin_mode
                  %(<span class="thumbnail-placeholder video-placeholder"></span>)
                else
                  dimensions = desktop ? %(width="320" height="180") : %(width="88" height="50")
                  %(<img loading="lazy" #{dimensions} src="/vi/#{URI.encode_www_form(id)}/mqdefault.jpg" alt="">)
                end
        channel = video["authorId"]?.try(&.as_s?) || ""
        date = Invidious::Frontend::ChannelSpoilers.queue_date(video)
        html << (spoiler_env ? Invidious::Frontend::ChannelSpoilers.thumbnail(spoiler_env, id, channel, date, image) : image)
        length = video["lengthSeconds"].as_i
        html << Invidious::Frontend::WatchedIndicator.render(id, length, watched.includes?(id))
        html << %(<span class="duration">#{recode_length_seconds(length)}</span>) if desktop && length > 0
        html << "</span>"
        title_html = spoiler_env ? Invidious::Frontend::ChannelSpoilers.title(spoiler_env, id, channel, video["title"].as_s, date) : %(<span data-dearrow-id="#{HTML.escape(id)}" title="#{title}">#{title}</span>)
        count = Invidious::Videos::ViewCounts.from_api(video.as_h)
        unless desktop
          html << %(<span><span class="queue-title" dir="auto">#{title_html}</span><span class="queue-meta" dir="auto">)
          html << Invidious::Frontend::ChannelAvatars.render(spoiler_env, channel, 20, video["author"].as_s) if spoiler_env && !channel.empty?
          html << author
          html << " · #{recode_length_seconds(length)}" if length > 0
          html << " · #{HTML.escape(count.text(locale))}" if count
          html << "</span></span></a></li>"
          next
        end
        html << %(<span class="watch-video-details"><span class="queue-title watch-video-title" dir="auto">#{title_html}</span>)
        unless author.empty?
          html << %(<span class="watch-video-channel">)
          html << Invidious::Frontend::ChannelAvatars.render(spoiler_env, channel, 24, video["author"].as_s) if spoiler_env && !channel.empty?
          html << %(<span dir="auto">#{author}</span></span>)
        end
        date ||= cached_dates[id]?
        if count || date
          html << %(<span class="queue-meta watch-video-meta">)
          html << %(<span>#{HTML.escape(count.text(locale))}</span>) if count
          html << Invidious::Frontend::WatchPage.publication_html(date, locale) if date
          html << "</span>"
        end
        html << "</span></a></li>"
      end
      html << "</ol>"
    end
  end
end
