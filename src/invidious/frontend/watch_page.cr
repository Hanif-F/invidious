module Invidious::Frontend::WatchPage
  extend self

  # Display adapter for shared recommendation menus; metadata stays in the source hash.
  record Recommendation, id : String, author : String

  def publication_html(date : Time, locale : String?) : String
    locale ||= "en-US"
    calendar_date = date.to_s("%Y-%m-%d")
    label = date <= Time.utc ? I18n.translate(locale, "`x` ago", recode_date(date, locale)) : calendar_date
    %(<time datetime="#{calendar_date}" title="#{calendar_date}">#{HTML.escape(label)}</time>)
  end

  def prepare_queue_publications(env, videos : Array(JSON::Any))
    dates = env.get?("spoiler_dates").try(&.as(Hash(String, Time?))) || {} of String => Time?
    missing = videos.compact_map do |video|
      id = video["videoId"].as_s
      id unless dates.has_key?(id) || Invidious::Frontend::ChannelSpoilers.queue_date(video)
    end.uniq
    return if missing.empty?

    cached = Invidious::Database::Videos.select_spoiler_dates(missing)
    missing.each { |id| dates[id] = cached[id]? }
    env.set "spoiler_dates", dates
  end

  def playlist_cursor(env, plid : String?, id : String)
    query = env.params.query
    if plid && plid.starts_with?("IV")
      raw = query["occurrence"]?
      # Older owned-list links placed a large occurrence ID in `index`.
      if !raw && (legacy = query["index"]?) && legacy.matches?(/\A[0-9]{1,19}\z/) && legacy.to_i64? && !legacy.to_i?
        raw = legacy
      end
      if raw
        occurrence = raw.matches?(/\A[0-9]{1,19}\z/) ? raw.to_i64? : nil
        viewer = env.get?("user").try(&.as(User).email)
        offset = occurrence.try { |value| Database::Playlists.occurrence_offset(plid, value, id, viewer) }
        env.set "playlist_occurrence_missing", offset.nil?
        env.set "playlist_occurrence", occurrence.to_s if occurrence
        return offset || query["index"]?.try(&.to_i?).try { |value| Math.max(0, value) } || 0
      end
    end
    process_continuation(query, plid, id)
  end

  # A handy structure to pass many elements at
  # once to the download widget function
  struct VideoAssets
    getter full_videos : Array(Hash(String, JSON::Any))
    getter video_streams : Array(Hash(String, JSON::Any))
    getter audio_streams : Array(Hash(String, JSON::Any))
    getter captions : Array(Invidious::Videos::Captions::Metadata)

    def initialize(
      @full_videos,
      @video_streams,
      @audio_streams,
      @captions,
    )
    end
  end

  def download_widget(locale : String, video : Video, video_assets : VideoAssets, title : String? = nil) : String
    if CONFIG.disabled?("downloads")
      return "<p id=\"download\">#{I18n.translate(locale, "Download is disabled")}</p>"
    end

    if CONFIG.dmca_content.includes?(video.id)
      return "<p id=\"download\">#{I18n.translate(locale, "dmca_content")}</p>"
    end

    # Without Invidious companion a video has no stream to download, and may
    # have no captions either: don't show an empty list
    if video_assets.full_videos.empty? && video_assets.video_streams.empty? &&
       video_assets.audio_streams.empty? && video_assets.captions.empty?
      return ""
    end

    url = "/download"
    if (CONFIG.invidious_companion.present?)
      invidious_companion = CONFIG.invidious_companion.sample
      url = "#{invidious_companion.public_url}/download?check=#{invidious_companion_encrypt(video.id)}"
    end

    return String.build(4000) do |str|
      str << "<form"
      str << " class=\"stacked-form\""
      str << " action='" << HTML.escape(url) << "'"
      str << " method='post'"
      str << " rel='noopener noreferrer'"
      str << " target='_blank'>"
      str << '\n'

      # Hidden inputs for video id and title
      str << "<input type='hidden' name='id' value='" << video.id << "'/>\n"
      str << "<input type='hidden' name='title' value='" << HTML.escape(title || video.title) << "'/>\n"

      str << "\t<div class=\"field-row\">\n"

      str << "\t\t<label for='download_widget'>"
      str << I18n.translate(locale, "Download as: ")
      str << "</label>\n"

      str << "\t\t<select name='download_widget' id='download_widget'>\n"

      # Non-DASH videos (audio+video)

      video_assets.full_videos.each do |option|
        mimetype = option["mimeType"].as_s.split(";")[0]

        height = Invidious::Videos::Formats.itag_to_metadata?(option["itag"]).try &.["height"]?

        value = {"itag": option["itag"], "ext": mimetype.split("/")[1]}.to_json

        str << "\t\t\t<option value='" << value << "'>"
        str << (height || "~240") << "p - " << mimetype
        str << "</option>\n"
      end

      # DASH video streams

      video_assets.video_streams.each do |option|
        mimetype = option["mimeType"].as_s.split(";")[0]

        value = {"itag": option["itag"], "ext": mimetype.split("/")[1]}.to_json

        str << "\t\t\t<option value='" << value << "'>"
        str << option["qualityLabel"] << " - " << mimetype << " @ " << option["fps"] << "fps - video only"
        str << "</option>\n"
      end

      # DASH audio streams

      video_assets.audio_streams.each do |option|
        mimetype = option["mimeType"].as_s.split(";")[0]

        value = {"itag": option["itag"], "ext": mimetype.split("/")[1]}.to_json

        str << "\t\t\t<option value='" << value << "'>"
        str << mimetype << " @ " << (option["bitrate"]?.try &.as_i./ 1000) << "k - audio only"
        str << "</option>\n"
      end

      # Subtitles (a.k.a "closed captions")

      video_assets.captions.each do |caption|
        value = {"label": caption.name, "ext": "#{caption.language_code}.vtt"}.to_json

        str << "\t\t\t<option value='" << value << "'>"
        str << I18n.translate(locale, "download_subtitles", I18n.translate(locale, caption.name))
        str << "</option>\n"
      end

      # End of form

      str << "\t\t</select>\n"
      str << "\t</div>\n"

      str << "\t<button type=\"submit\" class=\"button button-primary\">\n"
      str << "\t\t<b>" << I18n.translate(locale, "Download") << "</b>\n"
      str << "\t</button>\n"

      str << "</form>\n"
    end
  end
end
