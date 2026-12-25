module Invidious::Search
  class Query
    enum Type
      # Types related to YouTube
      Regular # Youtube search page
      Channel # Youtube channel search box

      # Types specific to Invidious
      Subscriptions # Search user subscriptions
      Playlist      # "Add playlist item" search
    end

    getter type : Type = Type::Regular

    @raw_query : String
    @query : String = ""

    property filters : Filters = Filters.new
    property include_blocked : Bool = false
    property show_member_videos : Bool? = nil
    @include_blocked_explicit : Bool = false
    property page : Int32
    property region : String?
    property channel : String = ""

    getter? requires_age_verification : Bool = false

    # Flag that indicates if the smart search features have been disabled.
    @inhibit_ssf : Bool = false

    # Return true if @raw_query is either `nil` or empty
    private def empty_raw_query?
      return @raw_query.empty?
    end

    # Same as `empty_raw_query?`, but named for external use
    def empty?
      return self.empty_raw_query?
    end

    # Getter for the query string.
    # It is named `text` to reduce confusion (`search_query.text` makes more
    # sense than `search_query.query`)
    def text
      return @query
    end

    # The literal-search escape is part of the input, including on Apply and
    # continuation requests. Dropping it would turn a literal URL into navigation.
    def input : String
      @inhibit_ssf ? "\\#{@query}" : @query
    end

    # Initialize a new search query.
    # Parameters are used to get the query string, the page number
    # and the search filters (if any). Type tells this function
    # where it is being called from (See `Type` above).
    def initialize(
      params : HTTP::Params,
      @type : Type = Type::Regular,
      @region : String? = nil,
    )
      # Get the raw search query string (common to all search types). In
      # Regular search mode, also look for the `search_query` URL parameter
      _raw_query = params["q"]?
      _raw_query ||= params["search_query"]? if @type.regular?
      _raw_query ||= ""

      # Remove surrounding whitespaces. Mostly useful for copy/pasted URLs.
      @raw_query = _raw_query.strip

      # Check for smart features (ex: URL search) inhibitor (backslash).
      # If inhibitor is present, remove it.
      if @raw_query.starts_with?('\\')
        @inhibit_ssf = true
        @raw_query = @raw_query[1..]
      end

      # Get the page number (also common to all search types)
      @type = Type::Subscriptions if @type.regular? && params["subscriptions"]? == "true"
      @page = Math.max(1, params["page"]?.try(&.to_i?) || 1)
      @include_blocked = params["include_blocked"]? == "1"
      @include_blocked_explicit = {"0", "1"}.includes?(params["include_blocked"]?)
      @show_member_videos = case params["show_member_videos"]?
                            when "1" then true
                            when "0" then false
                            else          nil
                            end

      # Stop here if raw query is empty
      # NOTE: maybe raise in the future?
      return if self.empty_raw_query?

      # Specific handling
      case @type
      when .channel?
        # In "channel search" mode, filters are ignored, but we still parse
        # the query prevent transmission of legacy filters to youtube.
        #
        _, _, @query, _ = Filters.from_legacy_filters(@raw_query)
        #
      when .playlist?
        # The item-search form uses explicit filters, with legacy input retained.
        if params["sp"]?
          @filters = Filters.from_yt_params(params)
          @query = @raw_query
        else
          @filters = Filters.from_iv_params(params)
          if @filters.default? && !@inhibit_ssf && @raw_query.index(/\w:\w/)
            @filters, _, @query, _ = Filters.from_legacy_filters(@raw_query)
          else
            @query = @raw_query
          end
        end
        @filters.type = Filters::Type::Video
        #
      when .subscriptions?, .regular?
        if params["sp"]?
          # Parse the `sp` URL parameter (youtube compatibility)
          @filters = Filters.from_yt_params(params)
          @query = @raw_query || ""
        else
          # Parse invidious URL parameters (sort, date, etc...)
          @filters = Filters.from_iv_params(params)
          @channel = params["channel"]? || ""

          if @filters.default? && !@inhibit_ssf && @raw_query.index(/\w:\w/)
            # Parse legacy filters from query
            @filters, @channel, @query, subs = Filters.from_legacy_filters(@raw_query)
          else
            @query = @raw_query || ""
          end

          if @type.subscriptions?
            @channel = ""
          elsif !@channel.empty?
            # Switch to channel search mode (filters will be ignored)
            @type = Type::Channel
          elsif subs
            # Switch to subscriptions search mode
            @type = Type::Subscriptions
          end
        end
      end
    end

    # Run the search query using the corresponding search processor.
    # Returns either the results or an empty array of `SearchItem`.
    def process(user : Invidious::User? = nil) : Array(SearchItem) | Array(ChannelVideo)
      items = [] of SearchItem

      # Don't bother going further if search query is empty
      return items if self.empty_raw_query?

      case @type
      when .regular?, .playlist?
        begin
          items = Processors.regular(self)
        rescue SearchRequiresAgeVerification
          @requires_age_verification = true
        end
        #
      when .channel?
        items = Processors.channel(self)
        #
      when .subscriptions?
        if user
          items = Processors.subscriptions(self, user.as(Invidious::User))
        end
      end

      return items
    end

    # Return the HTTP::Params corresponding to this Query (invidious format)
    def to_http_params : HTTP::Params
      params = @filters.to_iv_params

      params["include_blocked"] = @include_blocked ? "1" : "0" if @include_blocked_explicit || @include_blocked
      params["show_member_videos"] = @show_member_videos ? "1" : "0" unless @show_member_videos.nil?
      params["q"] = self.input
      params["subscriptions"] = "true" if @type.subscriptions?
      params["channel"] = @channel if !@channel.empty?
      params["region"] = @region.not_nil! unless @region.nil?

      return params
    end

    # Checks if the query is a standalone URL
    def url? : Bool
      # If the smart features have been inhibited, don't go further.
      return false if @inhibit_ssf

      # Only supported in regular search mode
      return false if !@type.regular?

      # If filters are present, that's a regular search
      return false if !@filters.default?

      # Simple heuristics: domain name
      return @raw_query.starts_with?(
        /(https?:\/\/)?(www\.)?(m\.)?youtu(\.be|be\.com)\//
      )
    end
  end
end
