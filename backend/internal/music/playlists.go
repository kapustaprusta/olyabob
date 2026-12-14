package music

import (
	"context"
	"encoding/json"
	"html"
	"io"
	"net/http"
	"regexp"
	"strings"
)

const yandexOwner = `[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,127}`

var (
	yandexPlaylistPath = regexp.MustCompile(`(?i)^/(?:users/` + yandexOwner + `/)?playlists/((?:(?:lk|pl|ch)\.)?[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})/?$`)
	yandexUserPlaylist = regexp.MustCompile(`^/users/(` + yandexOwner + `)/playlists/([0-9]{1,18})/?$`)
	applePlaylistPath  = regexp.MustCompile(`^/([a-z]{2})/playlist/(?:[^/]+/)?(pl\.[a-zA-Z0-9_-]{1,128})/?$`)
	appleTitle         = regexp.MustCompile(`<meta\s+name="apple:title"\s+content="([^"]+)"`)
)

func yandexPlaylist(ctx context.Context, r reference) (Track, error) {
	path := "/playlist/" + r.id
	if r.owner != "" {
		path = "/users/" + r.owner + "/playlists/" + r.id
	}
	body, err := openBody(ctx, client, "https://api.music.yandex.ru"+path+"?richTracks=false", "application/json")
	if err != nil {
		return Track{}, err
	}
	defer body.Close()
	var data struct {
		Result struct {
			Title, Visibility, PlaylistUUID string
			Kind, UID                       json.Number
			Owner                           struct{ Login string }
		}
	}
	// Even a summary can contain a long list of track IDs. Only keep the playlist fields.
	if json.NewDecoder(io.LimitReader(body, 2<<20)).Decode(&data) != nil {
		return Track{}, errUpstream
	}
	p := data.Result
	if p.Visibility != "public" {
		return Track{}, ErrNotFound
	}
	if r.owner == "" {
		if !strings.EqualFold(p.PlaylistUUID, r.id) {
			return Track{}, ErrNotFound
		}
	} else if p.Kind.String() != r.id || (p.UID.String() != r.owner && !strings.EqualFold(p.Owner.Login, r.owner)) {
		return Track{}, ErrNotFound
	}
	return Track{Title: p.Title}, nil
}

func applePlaylist(ctx context.Context, r reference) (Track, error) {
	// Apple's public page redirects the ID-only link to its localized slug.
	// Allow one redirect to the same playlist on the same origin.
	c := *client
	c.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		u := req.URL
		m := applePlaylistPath.FindStringSubmatch(u.Path)
		if len(via) != 1 || u.Scheme != "https" || u.Host != "music.apple.com" || u.User != nil ||
			m == nil || m[1] != r.country || m[2] != r.id {
			return http.ErrUseLastResponse
		}
		return nil
	}
	endpoint := "https://music.apple.com/" + r.country + "/playlist/" + r.id
	body, err := openBody(ctx, &c, endpoint, "text/html")
	if err != nil {
		return Track{}, err
	}
	defer body.Close()
	// The head contains the playlist title without localized service/curator suffixes.
	head, err := io.ReadAll(io.LimitReader(body, 64<<10))
	if err != nil {
		return Track{}, errUpstream
	}
	m := appleTitle.FindSubmatch(head)
	if m == nil {
		return Track{}, ErrNotFound
	}
	return Track{Title: html.UnescapeString(string(m[1]))}, nil
}
