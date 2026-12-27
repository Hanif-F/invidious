require "../../parsers_helper"

private record PlaybackParams, quality : String, raw : Bool

private struct PlaybackConfig
  def initialize(@disabled = [] of String)
  end

  def disabled?(option)
    @disabled.includes?(option)
  end
end

private def playback_video(type = "Livestream", streams = %({"adaptiveFormats":[{"itag":137}]}))
  info = JSON.parse(%({"videoType":"#{type}","streamingData":#{streams}})).as_h
  Video.new({id: "abcdefghijk", info: info, updated: Time.utc})
end

Spectator.describe "Watch and embed SABR fallback" do
  let(config) { PlaybackConfig.new }
  let(params) { PlaybackParams.new("dash", false) }

  it "selects SABR for live formats without HLS and hides the classic retry" do
    video = playback_video
    expect(video.no_backend_streams?).to be_false
    {"dash", "medium", "small"}.each do |quality|
      expect(video.needs_sabr_fallback?(PlaybackParams.new(quality, false), config)).to be_true
    end
    expect(video.dash_playable?(config)).to be_false
    expect(playback_video(streams: "{}").needs_sabr_fallback?(params, config)).to be_true
    expect(playback_video(streams: %({"hlsManifestUrl":""})).needs_sabr_fallback?(params, config)).to be_true
  end

  it "keeps classic HLS when available and respects SABR and raw requests" do
    video = playback_video(streams: %({"hlsManifestUrl":"https://manifest.googlevideo.com/live.m3u8"}))
    expect(video.needs_sabr_fallback?(params, config)).to be_false
    expect(video.dash_playable?(config)).to be_true
    expect(playback_video.needs_sabr_fallback?(PlaybackParams.new("sabr", false), config)).to be_false
    expect(playback_video.needs_sabr_fallback?(PlaybackParams.new("medium", true), config)).to be_false
  end

  it "respects instance restrictions and playback errors" do
    {"dash", "livestreams"}.each do |option|
      expect(playback_video.needs_sabr_fallback?(params, PlaybackConfig.new([option]))).to be_false
    end
    video = playback_video
    video.info["reason"] = JSON::Any.new("Unavailable")
    expect(video.needs_sabr_fallback?(params, config)).to be_false
  end

  it "preserves the existing non-live stream checks" do
    expect(playback_video("Scheduled").needs_sabr_fallback?(params, config)).to be_false
    expect(playback_video("Video").needs_sabr_fallback?(params, config)).to be_false
    expect(playback_video("Video", "{}").needs_sabr_fallback?(params, config)).to be_true
  end
end
