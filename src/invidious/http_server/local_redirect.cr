module Invidious::HttpServer::LocalRedirect
  def self.safe_return(value : String?) : String
    return "/" unless value && value.bytesize <= 4096
    decoded = value
    3.times do
      return "/" unless decoded.starts_with?('/') && !decoded.starts_with?("//") &&
                        !decoded.includes?('\\') && !decoded.each_char.any? { |c| c.ord < 32 || c.ord == 127 }
      next_value = URI.decode(decoded)
      break if next_value == decoded
      decoded = next_value
    end
    uri = URI.parse(value)
    return "/" if uri.host || uri.scheme || uri.path == "/verify" || uri.path.starts_with?("/api/v1/verification")
    value
  rescue
    "/"
  end
end
