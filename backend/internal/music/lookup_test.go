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
			`{"id":"42","title":"Alps","version":"Live","artists":[{"name":"Motorama"},{"name":" Оля "}]}`, Track{"Alps (Live)", "Motorama, Оля"}, nil},
		{"https://music.apple.com/us/album/track-title/2?i=42", "https://itunes.apple.com/lookup?country=us&entity=song&id=42",
			`{"results":[{"kind":"song","trackId":42,"trackName":"Alps","artistName":"Motorama"}]}`, Track{"Alps", "Motorama"}, nil},
		{"https://open.spotify.com/intl-ru/track/7gsOiVgS9JO6V2wU7KqY79?si=test",
			"https://open.spotify.com/oembed?url=https%3A%2F%2Fopen.spotify.com%2Ftrack%2F7gsOiVgS9JO6V2wU7KqY79",
			`{"title":"Alps","author_name":"Motorama"}`, Track{"Alps", "Motorama"}, nil},
		{"https://music.yandex.ru/track/42", "https://api.music.yandex.ru/tracks/v2/tracks/42",
			`{"id":12,"title":"Other"}`, Track{}, ErrNotFound},
		{"https://music.yandex.ru/track/42", "https://api.music.yandex.ru/tracks/v2/tracks/42",
			"invalid", Track{}, errUpstream},
		{"https://example.com/song", "", "", Track{}, ErrNotFound},
		{"https://music.apple.com/us/album/42", "", "", Track{}, ErrNotFound},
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
