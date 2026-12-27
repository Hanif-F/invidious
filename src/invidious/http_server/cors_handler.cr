# Handle preflight before either access policy. Never dispatch it to content routes.
class Invidious::HttpServer::CorsHandler < Kemal::Handler
  def call(env)
    if Invidious::HttpServer::RequestClassifier.cors_enabled?(env.request.path)
      env.response.headers["Access-Control-Allow-Origin"] = "*"
      env.response.headers["Access-Control-Expose-Headers"] = "X-Invidious-Login-Required, X-Invidious-Verification-Required"
      if env.request.method == "OPTIONS"
        env.response.headers["Access-Control-Allow-Methods"] = "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS"
        env.response.headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type, Range, X-CSRF-Token, X-Invidious-Verification"
        env.response.headers["Access-Control-Max-Age"] = "600"
        env.response.status_code = 204
        return
      end
    end
    call_next(env)
  end
end
