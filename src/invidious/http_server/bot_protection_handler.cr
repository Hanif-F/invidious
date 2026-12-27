# Default-deny coverage: newly added dynamic routes are protected automatically.
class Invidious::HttpServer::BotProtectionHandler < Kemal::Handler
  alias Protection = Invidious::BotProtection

  def self.exempt?(request : HTTP::Request) : Bool
    path = request.path
    method = request.method
    if {"GET", "HEAD"}.includes?(method)
      return true if {"/verify", "/api/v1/verification", "/privacy", "/licenses", "/api/v1/stats",
                      "/login", "/signup", "/api/v1/mobile/registration", "/admin/bot-protection", "/admin/settings"}.includes?(path)
      return true if Invidious::HttpServer::RequestClassifier.local_asset?(request)
    elsif method == "POST"
      return true if {"/api/v1/verification/complete", "/login", "/signup", "/signout",
                      "/api/v1/mobile/login", "/api/v1/mobile/register", "/admin/bot-protection", "/admin/settings"}.includes?(path)
    end
    # These handlers independently authenticate their subscription signatures.
    {"GET", "POST"}.includes?(method) && path.starts_with?("/feed/webhook/")
  end

  def call(env)
    Protection.strip_credentials(env)
    return call_next(env) if self.class.exempt?(env.request)
    policy = begin
      Protection.settings
    rescue
      # A settings-store failure must never silently disable protection.
      Invidious::Authentication.no_store(env)
      env.response.status_code = 503
      env.response.content_type = "application/json"
      env.response.print({error: "verification_unavailable", message: "Verification is temporarily unavailable. Please retry."}.to_json)
      return
    end
    return call_next(env) unless policy.enabled
    env.response.verification_protected = true
    Invidious::Authentication.no_store(env)
    env.response.headers.add("Vary", "Cookie, X-Invidious-Verification")
    result = Protection.validate(Protection.credential(env), policy)
    if result.is_a?(Int64)
      env.set "verification_expiry", result.to_s
      return call_next(env)
    end
    env.response.headers["X-Invidious-Verification-Required"] = result
    destination = Protection.safe_return(env.request.resource)
    challenge = Protection.challenge_url(destination)
    if env.request.method == "GET" && (env.request.path.starts_with?("/embed/") || env.request.headers["Sec-Fetch-Dest"]? == "iframe")
      env.response.status_code = 403
      env.response.content_type = "text/html; charset=utf-8"
      env.response.headers["Content-Security-Policy"] = "default-src 'none'; style-src 'self'; frame-ancestors *"
      env.response.headers["Referrer-Policy"] = "no-referrer"
      env.response.print Invidious::Frontend::Standalone.notice(env, 403, "Verification required", "Verification is required to play this video.", challenge, "Open this instance to verify and watch", new_window: true)
    elsif browser_navigation?(env)
      env.redirect(challenge, 303)
    else
      env.response.status_code = 403
      env.response.content_type = "application/json"
      env.response.print({error: result, verification: Protection.discovery(policy, nil), challengeUrl: challenge}.to_json)
    end
  end

  private def browser_navigation?(env) : Bool
    return false unless env.request.method == "GET" && !Invidious::HttpServer::RequestClassifier.media_or_api?(env.request.path)
    env.request.headers["Sec-Fetch-Mode"]? == "navigate" ||
      (!env.request.headers.has_key?("Sec-Fetch-Mode") && !!env.request.headers["Accept"]?.try(&.includes?("text/html")))
  end
end
