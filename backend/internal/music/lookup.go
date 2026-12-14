// Package music retrieves labels for tracks, albums and playlists from fixed provider
// endpoints. Never request the user-supplied URL directly.
package music

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

var (
	ErrNotFound = errors.New("music not found")
	errUpstream = errors.New("music service unavailable")
	yandexPath  = regexp.MustCompile(`^/(?:album/[0-9]+/)?track/([0-9]{1,18})/?$`)
	yandexAlbum = regexp.MustCompile(`^/album/([0-9]{1,18})/?$`)
	applePath   = regexp.MustCompile(`^/([a-z]{2})/(song|album)/(?:[^/]+/)?([0-9]{1,18})/?$`)
	appleID     = regexp.MustCompile(`^[0-9]{1,18}$`)
	spotifyPath = regexp.MustCompile(`(?i)^/(?:intl-[a-z]{2}(?:-[a-z]{2})?/)?(?:embed/)?(track|album|playlist)/([a-z0-9]{22})/?$`)
	shortPath   = regexp.MustCompile(`^/[a-zA-Z0-9_-]+/?$`)
)

type Track struct {
	Title       string `json:"title"`
	Artist      string `json:"artist"`
	ResolvedURL string `json:"resolvedUrl,omitempty"` // Only for short Spotify links.
}

var client = &http.Client{
	Timeout:       4 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

type reference struct {
	host, kind, id, country, owner string
}

// Parse only known paths, independently of whether metadata can be loaded.
func parse(link string) reference {
	u, err := url.Parse(link)
	if err != nil || u.User != nil || (u.Scheme != "https" && u.Scheme != "http") || utf8.RuneCountInString(link) > 2048 {
		return reference{}
	}
	r := reference{host: strings.ToLower(u.Host)}
	switch r.host {
	case "music.yandex.ru":
		if m := yandexPath.FindStringSubmatch(u.Path); m != nil {
			r.kind, r.id = "track", strings.TrimLeft(m[1], "0")
		} else if m := yandexAlbum.FindStringSubmatch(u.Path); m != nil {
			r.kind, r.id = "album", strings.TrimLeft(m[1], "0")
		} else if m := yandexPlaylistPath.FindStringSubmatch(u.Path); m != nil {
			r.kind, r.id = "playlist", strings.ToLower(m[1])
		} else if m := yandexUserPlaylist.FindStringSubmatch(u.Path); m != nil {
			r.kind, r.owner, r.id = "playlist", m[1], strings.TrimLeft(m[2], "0")
		}
	case "music.apple.com", "embed.music.apple.com":
		if m := applePlaylistPath.FindStringSubmatch(u.Path); m != nil {
			r.country, r.kind, r.id = m[1], "playlist", m[2]
		} else if m := applePath.FindStringSubmatch(u.Path); m != nil {
			r.country, r.kind, r.id = m[1], m[2], m[3]
			if query := u.Query(); r.kind == "album" && query.Has("i") {
				r.kind, r.id = "song", query.Get("i")
				if !appleID.MatchString(r.id) {
					return reference{}
				}
			}
		}
	case "open.spotify.com":
		if m := spotifyPath.FindStringSubmatch(u.Path); m != nil {
			r.kind, r.id = strings.ToLower(m[1]), m[2]
		}
	case "spotify.link":
		if shortPath.MatchString(u.Path) {
			r.id = u.Path
		}
	}
	if r.id == "" {
		return reference{}
	}
	return r
}

func Label(link string) string {
	switch parse(link).kind {
	case "album":
		return "Альбом"
	case "playlist":
		return "Плейлист"
	default:
		return "Песня"
	}
}

func Lookup(ctx context.Context, link string) (Track, error) {
	r := parse(link)
	var t Track
	var err error
	switch r.host {
	case "music.yandex.ru":
		if r.kind == "playlist" {
			t, err = yandexPlaylist(ctx, r)
		} else {
			t, err = yandex(ctx, r.id, r.kind == "album")
		}
	case "music.apple.com", "embed.music.apple.com":
		if r.kind == "playlist" {
			t, err = applePlaylist(ctx, r)
		} else {
			t, err = apple(ctx, r.country, r.kind, r.id)
		}
	case "open.spotify.com", "spotify.link":
		t, err = spotify(ctx, r)
	default:
		return Track{}, ErrNotFound
	}
	if err != nil {
		return Track{}, err
	}
	t.Title, t.Artist = strings.TrimSpace(t.Title), strings.TrimSpace(t.Artist)
	if t.Title == "" || utf8.RuneCountInString(t.Title) > 512 || utf8.RuneCountInString(t.Artist) > 512 || strings.ContainsRune(t.Title+t.Artist, 0) {
		return Track{}, ErrNotFound
	}
	return t, nil
}

type artist struct{ Name string }

func artistNames(artists []artist) string {
	var names []string
	for _, a := range artists {
		if name := strings.TrimSpace(a.Name); name != "" {
			names = append(names, name)
		}
	}
	return strings.Join(names, ", ")
}

func yandex(ctx context.Context, id string, album bool) (Track, error) {
	type item struct {
		ID             json.Number
		Title, Version string
		Artists        []artist
	}
	var data item
	if album {
		var response struct{ Result item }
		if err := fetch(ctx, "https://api.music.yandex.ru/albums/"+id, &response); err != nil {
			return Track{}, err
		}
		data = response.Result
	} else if err := fetch(ctx, "https://api.music.yandex.ru/tracks/v2/tracks/"+id, &data); err != nil {
		return Track{}, err
	}
	title, version := strings.TrimSpace(data.Title), strings.TrimSpace(data.Version)
	if data.ID.String() != id || title == "" {
		return Track{}, ErrNotFound
	}
	if version != "" && !strings.Contains(strings.ToLower(title), strings.ToLower(version)) {
		title += " (" + version + ")"
	}
	return Track{Title: title, Artist: artistNames(data.Artists)}, nil
}

func apple(ctx context.Context, country, entity, id string) (Track, error) {
	var data struct {
		Results []struct {
			Kind, TrackName, ArtistName                 string
			WrapperType, CollectionType, CollectionName string
			TrackID, CollectionID                       json.Number
		}
	}
	if err := fetch(ctx, "https://itunes.apple.com/lookup?country="+country+"&entity="+entity+"&id="+id, &data); err != nil {
		return Track{}, err
	}
	for _, entry := range data.Results {
		if entity == "album" && entry.WrapperType == "collection" && entry.CollectionType == "Album" && entry.CollectionID.String() == id {
			return Track{Title: entry.CollectionName, Artist: entry.ArtistName}, nil
		}
		if entity == "song" && entry.Kind == "song" && entry.TrackID.String() == id {
			return Track{Title: entry.TrackName, Artist: entry.ArtistName}, nil
		}
	}
	return Track{}, ErrNotFound
}

func spotify(ctx context.Context, r reference) (Track, error) {
	canonical := "https://open.spotify.com/" + r.kind + "/" + r.id
	if r.host == "spotify.link" {
		canonical = "https://spotify.link" + r.id
	}
	var data struct {
		Title  string
		Artist string `json:"author_name"`
		Iframe string `json:"iframe_url"`
	}
	ctx, cancel := context.WithTimeout(ctx, client.Timeout)
	defer cancel()
	if err := fetch(ctx, "https://open.spotify.com/oembed?url="+url.QueryEscape(canonical), &data); err != nil {
		return Track{}, err
	}
	t := Track{Title: data.Title, Artist: data.Artist}
	if r.host == "spotify.link" {
		// Preserve the type of the link when the story is reopened.
		// Rebuild the resolved URL from validated fields, never load the supplied iframe URL.
		r = parse(data.Iframe)
		if r.host != "open.spotify.com" {
			return t, nil
		}
		if r.kind == "album" || r.kind == "playlist" {
			t.ResolvedURL = "https://open.spotify.com/" + r.kind + "/" + r.id
		}
	}
	if r.kind == "playlist" {
		// A curator is not an artist. The UI displays the playlist label instead.
		t.Artist = ""
		return t, nil
	}
	if strings.TrimSpace(t.Artist) == "" && strings.TrimSpace(t.Title) != "" {
		t.Artist = spotifyArtist(ctx, r.kind, r.id)
	}
	return t, nil
}

// Spotify oEmbed usually omits author_name. The embed identifies album
// artists in subtitle and track artists in an array. Keep the oEmbed title
// if the widget is unavailable or its structure changes.
var spotifyState = regexp.MustCompile(`(?is)<script\b[^>]*\sid=["']__NEXT_DATA__["'][^>]*>(.*?)</script>`)

func spotifyArtist(ctx context.Context, kind, id string) string {
	body, err := fetchBody(ctx, "https://open.spotify.com/embed/"+kind+"/"+id, "text/html")
	if err != nil {
		return ""
	}
	var page struct {
		Props struct {
			PageProps struct {
				State struct {
					Data struct {
						Entity struct {
							URI, Subtitle string
							Artists       []artist
						}
					}
				}
			}
		}
	}
	match := spotifyState.FindSubmatch(body)
	if match == nil || json.Unmarshal(match[1], &page) != nil {
		return ""
	}
	entity := page.Props.PageProps.State.Data.Entity
	if entity.URI != "spotify:"+kind+":"+id {
		return ""
	}
	if kind == "album" {
		return entity.Subtitle
	}
	return artistNames(entity.Artists)
}

func fetch(ctx context.Context, endpoint string, dest any) error {
	body, err := fetchBody(ctx, endpoint, "application/json")
	if err != nil {
		return err
	}
	if json.Unmarshal(body, dest) != nil {
		return errUpstream
	}
	return nil
}

func openBody(ctx context.Context, c *http.Client, endpoint, accept string) (io.ReadCloser, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, errUpstream
	}
	req.Header.Set("Accept", accept)
	resp, err := c.Do(req)
	if err != nil {
		return nil, errUpstream
	}
	if resp.StatusCode == http.StatusOK {
		return resp.Body, nil
	}
	resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusBadRequest, http.StatusNotFound, http.StatusGone:
		return nil, ErrNotFound
	default:
		return nil, errUpstream
	}
}

func fetchBody(ctx context.Context, endpoint, accept string) ([]byte, error) {
	body, err := openBody(ctx, client, endpoint, accept)
	if err != nil {
		return nil, err
	}
	defer body.Close()
	const maxSize = 256 << 10
	data, err := io.ReadAll(io.LimitReader(body, maxSize+1))
	if err != nil || len(data) > maxSize {
		return nil, errUpstream
	}
	return data, nil
}
