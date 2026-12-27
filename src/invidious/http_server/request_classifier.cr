module Invidious::HttpServer::RequestClassifier
  # Check actual local files, not extensions: /vi/id/a.jpg still contacts YouTube.
  def self.local_asset?(request : HTTP::Request) : Bool
    return false unless {"GET", "HEAD"}.includes?(request.method)
    decoded = URI.decode(request.path)
    return false unless decoded.starts_with?('/') && !decoded.starts_with?("//") && !decoded.includes?('\\') &&
                        !decoded.each_char.any? { |c| c.ord < 32 || c.ord == 127 } && !decoded.split('/').includes?("..")
    File.file?(File.join("assets", decoded.lchop('/')))
  end

  def self.cors_enabled?(path : String) : Bool
    path.starts_with?("/api/") || {"/videoplayback", "/latest_version", "/download", "/companion",
                                   "/vi/", "/sb/", "/s_p/", "/ggpht/", "/yts/", "/pl_c/", "/tvfilm_banner/"}.any? { |prefix| path.starts_with?(prefix) }
  end

  # SABR uses media authentication and JSON errors but stays same-origin.
  def self.media_or_api?(path : String) : Bool
    cors_enabled?(path) || path == "/proxy" || path.starts_with?("/proxy/")
  end
end
