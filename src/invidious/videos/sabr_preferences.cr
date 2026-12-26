module Invidious::Videos
  # Codec preferences supported by the SABR player (`quality_sabr`)
  SABR_CODECS = {"vp9", "av1", "h264"}

  # Video quality preferences of the SABR player (`quality_sabr_resolution`), like DASH's
  SABR_RESOLUTIONS = {"auto", "best", "4320p", "2160p", "1440p", "1080p", "720p", "480p", "360p", "240p", "144p", "worst"}
end
