// Package music retrieves optional labels for track links. Only a provider's
// fixed API endpoint is contacted, never a user-supplied URL.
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
	ErrNotFound = errors.New("track not found")
	errUpstream = errors.New("music service unavailable")
	yandexPath  = regexp.MustCompile(`^/(?:album/[0-9]+/)?track/([0-9]{1,18})/?$`)
	applePath   = regexp.MustCompile(`^/([a-z]{2})/(song|album)/(?:[^/]+/)?([0-9]{1,18})/?$`)
	appleID     = regexp.MustCompile(`^[0-9]{1,18}$`)
	spotifyPath = regexp.MustCompile(`(?i)^/(?:intl-[a-z]{2}(?:-[a-z]{2})?/)?(?:embed/)?track/([a-z0-9]{22})/?$`)
	shortPath   = regexp.MustCompile(`^/[a-zA-Z0-9_-]+/?$`)
)

type Track struct {
	Title  string `json:"title"`
	Artist string `json:"artist"`
}

var client = &http.Client{
	Timeout:       4 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

func Lookup(ctx context.Context, link string) (Track, error) {
	u, err := url.Parse(link)
	if err != nil || u.User != nil || (u.Scheme != "https" && u.Scheme != "http") || utf8.RuneCountInString(link) > 2048 {
		return Track{}, ErrNotFound
	}
	var t Track
	switch strings.ToLower(u.Host) {
	case "music.yandex.ru":
		t, err = yandex(ctx, u)
	case "music.apple.com", "embed.music.apple.com":
		t, err = apple(ctx, u)
	case "open.spotify.com", "spotify.link":
		t, err = spotify(ctx, u)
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

func yandex(ctx context.Context, u *url.URL) (Track, error) {
	match := yandexPath.FindStringSubmatch(u.Path)
	if match == nil {
		return Track{}, ErrNotFound
	}
	id := strings.TrimLeft(match[1], "0")
	if id == "" {
		return Track{}, ErrNotFound
	}
	var data struct {
		ID             json.Number
		Title, Version string
		Artists        []struct{ Name string }
	}
	if err := fetch(ctx, "https://api.music.yandex.ru/tracks/v2/tracks/"+id, &data); err != nil {
		return Track{}, err
	}
	title, version := strings.TrimSpace(data.Title), strings.TrimSpace(data.Version)
	if data.ID.String() != id || title == "" {
		return Track{}, ErrNotFound
	}
	if version != "" && !strings.Contains(strings.ToLower(title), strings.ToLower(version)) {
		title += " (" + version + ")"
	}
	var artists []string
	for _, artist := range data.Artists {
		if name := strings.TrimSpace(artist.Name); name != "" {
			artists = append(artists, name)
		}
	}
	return Track{title, strings.Join(artists, ", ")}, nil
}

func apple(ctx context.Context, u *url.URL) (Track, error) {
	match := applePath.FindStringSubmatch(u.Path)
	if match == nil {
		return Track{}, ErrNotFound
	}
	country, id := match[1], match[3]
	if match[2] == "album" {
		id = u.Query().Get("i")
		if !appleID.MatchString(id) {
			return Track{}, ErrNotFound
		}
	}
	var data struct {
		Results []struct {
			Kind, TrackName, ArtistName string
			TrackID                     json.Number
		}
	}
	if err := fetch(ctx, "https://itunes.apple.com/lookup?country="+country+"&entity=song&id="+id, &data); err != nil {
		return Track{}, err
	}
	for _, entry := range data.Results {
		if entry.Kind == "song" && entry.TrackID.String() == id {
			return Track{entry.TrackName, entry.ArtistName}, nil
		}
	}
	return Track{}, ErrNotFound
}

func spotify(ctx context.Context, u *url.URL) (Track, error) {
	var canonical string
	if strings.EqualFold(u.Host, "spotify.link") {
		if !shortPath.MatchString(u.Path) {
			return Track{}, ErrNotFound
		}
		canonical = "https://spotify.link" + u.Path
	} else {
		match := spotifyPath.FindStringSubmatch(u.Path)
		if match == nil {
			return Track{}, ErrNotFound
		}
		canonical = "https://open.spotify.com/track/" + match[1]
	}
	var data struct {
		Title  string
		Artist string `json:"author_name"`
	}
	if err := fetch(ctx, "https://open.spotify.com/oembed?url="+url.QueryEscape(canonical), &data); err != nil {
		return Track{}, err
	}
	return Track{data.Title, data.Artist}, nil
}

func fetch(ctx context.Context, endpoint string, dest any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return errUpstream
	}
	req.Header.Set("Accept", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return errUpstream
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusBadRequest, http.StatusNotFound, http.StatusGone:
		return ErrNotFound
	case http.StatusOK:
	default:
		return errUpstream
	}
	const maxSize = 256 << 10
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxSize+1))
	if err != nil || len(body) > maxSize || json.Unmarshal(body, dest) != nil {
		return errUpstream
	}
	return nil
}
