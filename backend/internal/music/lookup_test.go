package music

import (
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

func TestLookup(t *testing.T) {
	t.Cleanup(func() { client.Transport = nil })
	for _, tt := range []struct {
		link, endpoint, body string
		want                 Track
		err                  error
	}{
		{"https://music.yandex.ru/album/2/track/042?from=link", "https://api.music.yandex.ru/tracks/v2/tracks/42",
			`{"id":"42","title":"Alps","version":"Live","artists":[{"name":"Motorama"},{"name":" Оля "}]}`, Track{Title: "Alps (Live)", Artist: "Motorama, Оля"}, nil},
		{"https://music.yandex.ru/album/042/?utm_source=share", "https://api.music.yandex.ru/albums/42",
			`{"result":{"id":42,"title":"Calendar","version":"Calendar","artists":[{"name":" Motorama "}]}}`, Track{Title: "Calendar", Artist: "Motorama"}, nil},
		{"https://music.yandex.ru/album/42", "https://api.music.yandex.ru/albums/42",
			`{"result":{"id":17,"title":"Other"}}`, Track{}, ErrNotFound},
		{"https://music.apple.com/us/album/track-title/2?i=42", "https://itunes.apple.com/lookup?country=us&entity=song&id=42",
			`{"results":[{"kind":"song","trackId":42,"trackName":"Alps","artistName":"Motorama"}]}`, Track{Title: "Alps", Artist: "Motorama"}, nil},
		{"https://music.apple.com/us/album/42", "https://itunes.apple.com/lookup?country=us&entity=album&id=42",
			`{"results":[{"wrapperType":"collection","collectionType":"Album","collectionId":42,"collectionName":"Alps","artistName":"Motorama"}]}`, Track{Title: "Alps", Artist: "Motorama"}, nil},
		{"https://embed.music.apple.com/ru/album/alps/42?l=ru", "https://itunes.apple.com/lookup?country=ru&entity=album&id=42",
			`{"results":[{"kind":"song","trackId":42,"trackName":"Other"},{"wrapperType":"collection","collectionType":"Album","collectionId":43,"collectionName":"Other"}]}`, Track{}, ErrNotFound},
		{"https://open.spotify.com/intl-ru/track/7gsOiVgS9JO6V2wU7KqY79?si=test",
			"https://open.spotify.com/oembed?url=https%3A%2F%2Fopen.spotify.com%2Ftrack%2F7gsOiVgS9JO6V2wU7KqY79",
			`{"title":"Alps","author_name":"Motorama"}`, Track{Title: "Alps", Artist: "Motorama"}, nil},
		{"https://spotify.link/short?si=share", "https://open.spotify.com/oembed?url=https%3A%2F%2Fspotify.link%2Fshort",
			`{"title":"DIVA","author_name":"CREAM SODA","iframe_url":"https://open.spotify.com/embed/album/6OyOqMxm2E9OTschfVmYaG?utm_source=oembed"}`,
			Track{Title: "DIVA", Artist: "CREAM SODA", ResolvedURL: "https://open.spotify.com/album/6OyOqMxm2E9OTschfVmYaG"}, nil},
		{"https://spotify.link/untrusted", "https://open.spotify.com/oembed?url=https%3A%2F%2Fspotify.link%2Funtrusted",
			`{"title":"DIVA","iframe_url":"https://example.com/embed/album/6OyOqMxm2E9OTschfVmYaG"}`, Track{Title: "DIVA"}, nil},
		{"https://music.yandex.ru/track/42", "https://api.music.yandex.ru/tracks/v2/tracks/42",
			`{"id":12,"title":"Other"}`, Track{}, ErrNotFound},
		{"https://music.yandex.ru/track/42", "https://api.music.yandex.ru/tracks/v2/tracks/42",
			"invalid", Track{}, errUpstream},
		{"https://example.com/song", "", "", Track{}, ErrNotFound},
		{"https://music.apple.com/us/album/42?i=oops", "", "", Track{}, ErrNotFound},
		{"https://music.apple.com/us/album/42?i=", "", "", Track{}, ErrNotFound},
		{"https://open.spotify.com/album/42", "", "", Track{}, ErrNotFound},
		{"https://open.spotify.com/intl-ru/embed/playlist/37i9dQZEVXbMDoHDwVN2tF/?si=test",
			"https://open.spotify.com/oembed?url=https%3A%2F%2Fopen.spotify.com%2Fplaylist%2F37i9dQZEVXbMDoHDwVN2tF",
			`{"title":"Top 50 - Global","author_name":"Spotify"}`, Track{Title: "Top 50 - Global"}, nil},
		{"https://spotify.link/list", "https://open.spotify.com/oembed?url=https%3A%2F%2Fspotify.link%2Flist",
			`{"title":"Top 50","iframe_url":"https://open.spotify.com/embed/playlist/37i9dQZEVXbMDoHDwVN2tF?utm_source=oembed"}`,
			Track{Title: "Top 50", ResolvedURL: "https://open.spotify.com/playlist/37i9dQZEVXbMDoHDwVN2tF"}, nil},
		{"https://music.yandex.ru/playlists/40ef289a-01b1-b139-af5a-f2ca1d22743a?utm_source=share",
			"https://api.music.yandex.ru/playlist/40ef289a-01b1-b139-af5a-f2ca1d22743a?richTracks=false",
			`{"result":{"playlistUuid":"40ef289a-01b1-b139-af5a-f2ca1d22743a","visibility":"public","title":" Громкие новинки: рок "}}`, Track{Title: "Громкие новинки: рок"}, nil},
		{"https://music.yandex.ru/users/music-blog/playlists/2465/",
			"https://api.music.yandex.ru/users/music-blog/playlists/2465?richTracks=false",
			`{"result":{"kind":2465,"owner":{"login":"music-blog"},"title":"Новинки","visibility":"public"}}`, Track{Title: "Новинки"}, nil},
		{"https://music.yandex.ru/users/42/playlists/1001",
			"https://api.music.yandex.ru/users/42/playlists/1001?richTracks=false",
			`{"result":{"kind":1001,"uid":42,"title":"Моё","visibility":"private"}}`, Track{}, ErrNotFound},
		{"https://music.yandex.ru/users/example/playlists/1001",
			"https://api.music.yandex.ru/users/example/playlists/1001?richTracks=false",
			`{"result":{"kind":1001,"owner":{"login":"another"},"title":"Другое","visibility":"public"}}`, Track{}, ErrNotFound},
		{"https://music.yandex.ru/playlists/lk.40ef289a-01b1-b139-af5a-f2ca1d22743a",
			"https://api.music.yandex.ru/playlist/lk.40ef289a-01b1-b139-af5a-f2ca1d22743a?richTracks=false",
			`{"result":{"playlistUuid":"other","visibility":"public","title":"Other"}}`, Track{}, ErrNotFound},
		{"https://embed.music.apple.com/us/playlist/morning/pl.u-a23b?l=en",
			"https://music.apple.com/us/playlist/pl.u-a23b",
			`<meta name="apple:title" content="Morning &amp; Evening">`, Track{Title: "Morning & Evening"}, nil},
		{"https://music.apple.com/us/playlist/pl.123", "https://music.apple.com/us/playlist/pl.123",
			`<title>Apple Music</title>`, Track{}, ErrNotFound},
		{"https://open.spotify.com/playlist/1234", "", "", Track{}, ErrNotFound},
		{"https://music.apple.com/us/playlist/foo/42", "", "", Track{}, ErrNotFound},
		{"https://music.yandex.ru/users/../playlists/123", "", "", Track{}, ErrNotFound},
		{"https://music.yandex.ru/playlists/123", "", "", Track{}, ErrNotFound},
		{"https://music.yandex.ru/album/0", "", "", Track{}, ErrNotFound},
		{"https://music.yandex.ru/track/no", "", "", Track{}, ErrNotFound},
	} {
		t.Run(tt.link, func(t *testing.T) {
			client.Transport = roundTrip(func(req *http.Request) (*http.Response, error) {
				require.Equal(t, tt.endpoint, req.URL.String())
				return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(tt.body))}, nil
			})
			track, err := Lookup(t.Context(), tt.link)
			require.ErrorIs(t, err, tt.err)
			require.Equal(t, tt.want, track)
		})
	}
}

func TestApplePlaylistRedirect(t *testing.T) {
	t.Cleanup(func() { client.Transport = nil })
	const link = "https://music.apple.com/us/playlist/pl.123"
	const canonical = "https://music.apple.com/us/playlist/hits/pl.123"
	for _, target := range []string{
		canonical,
		"https://example.com/us/playlist/hits/pl.123",
		"http://music.apple.com/us/playlist/hits/pl.123",
		"https://music.apple.com/us/playlist/hits/pl.456",
		"https://music.apple.com/us/album/42",
	} {
		t.Run(target, func(t *testing.T) {
			var calls []string
			client.Transport = roundTrip(func(req *http.Request) (*http.Response, error) {
				calls = append(calls, req.URL.String())
				if len(calls) == 1 {
					return &http.Response{StatusCode: 301, Header: http.Header{"Location": {target}}, Body: http.NoBody}, nil
				}
				return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`<meta name="apple:title" content="Hits">`))}, nil
			})
			got, err := Lookup(t.Context(), link)
			if target != canonical {
				require.Error(t, err)
				require.Equal(t, []string{link}, calls)
				return
			}
			require.NoError(t, err)
			require.Equal(t, []string{link, canonical}, calls)
			require.Equal(t, Track{Title: "Hits"}, got)
		})
	}
}

func TestSpotifyEmbedArtist(t *testing.T) {
	t.Cleanup(func() { client.Transport = nil })
	const album = "album/6OyOqMxm2E9OTschfVmYaG"
	const track = "track/7gsOiVgS9JO6V2wU7KqY79"
	for _, tt := range []struct {
		path, canonical, title, entity, artist string
	}{
		{album + "?si=share", album, "DIVA", `{"uri":"spotify:album:6OyOqMxm2E9OTschfVmYaG","subtitle":"CREAM SODA"}`, "CREAM SODA"},
		{track, track, "Heavy Wave", `{"uri":"spotify:track:7gsOiVgS9JO6V2wU7KqY79","artists":[{"name":"Motorama"},{"name":" Оля "}]}`, "Motorama, Оля"},
		{"intl-ru/embed/" + album + "/", album, "DIVA", `{"uri":"spotify:album:other","subtitle":"Other"}`, ""},
		{"embed/" + album, album, "DIVA", "invalid", ""},
	} {
		t.Run(tt.path, func(t *testing.T) {
			var calls []string
			client.Transport = roundTrip(func(req *http.Request) (*http.Response, error) {
				require.Equal(t, "open.spotify.com", req.URL.Host)
				calls = append(calls, req.URL.Path)
				var body string
				if req.URL.Path == "/oembed" {
					require.Equal(t, "https://open.spotify.com/"+tt.canonical, req.URL.Query().Get("url"))
					body = `{"title":"` + tt.title + `","iframe_url":"https://example.com/ignored"}`
				} else {
					body = `<script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"state":{"data":{"entity":` + tt.entity + `}}}}}</script>`
				}
				return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
			})
			got, err := Lookup(t.Context(), "https://open.spotify.com/"+tt.path)
			require.NoError(t, err)
			require.Equal(t, []string{"/oembed", "/embed/" + tt.canonical}, calls)
			require.Equal(t, Track{Title: tt.title, Artist: tt.artist}, got)
		})
	}
}
