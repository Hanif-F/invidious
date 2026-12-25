require "../../parsers_helper"

Spectator.describe "Search age verification" do
  it "distinguishes an age prompt from ordinary empty results" do
    promo = {backgroundPromoRenderer: {title: {runs: [{text: "Confirm your age"}]}}}
    section = {itemSectionRenderer: {contents: [promo]}}
    results = {primaryContents: {sectionListRenderer: {contents: [section]}}}
    data = JSON.parse({twoColumnSearchResultsRenderer: results}.to_json).as_h
    expect { extract_items(data) }.to raise_error(SearchRequiresAgeVerification)

    empty = {primaryContents: {sectionListRenderer: {contents: [] of String}}}
    data = JSON.parse({twoColumnSearchResultsRenderer: empty}.to_json).as_h
    expect(extract_items(data).first).to be_empty
  end
end
