package story

import (
	"errors"
	"mime/multipart"
	"net/url"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/kapustaprusta/olyabob/backend/internal/db"
)

const MaxFileSize = 20 << 20
const paletteCount = 20

var (
	ErrInvalid        = errors.New("invalid story")
	ErrTooLarge       = errors.New("attachment too large")
	ErrUnsupported    = errors.New("unsupported attachment")
	ErrConflict       = errors.New("story ID already used")
	ErrPaletteChanged = errors.New("preview palette changed")
)

var limits = map[string]int{
	"id": 36, "palette": 2, "sender": 100, "recipient": 100, "title": 200, "message": 10000,
	"song_url": 2048, "song_title": 512, "song_artist": 512, "voice_duration_ms": 10,
}

type submission struct {
	db.CreateStoryParams
	preview *int
}

func parseForm(form *multipart.Form) (submission, error) {
	var p submission
	fields := make(map[string]string)
	for name, values := range form.Value {
		limit, ok := limits[name]
		if !ok || len(values) != 1 || !utf8.ValidString(values[0]) || strings.ContainsRune(values[0], 0) {
			return p, ErrInvalid
		}
		value := strings.TrimSpace(values[0])
		if name == "message" {
			// Browsers send textarea line breaks as CRLF in FormData.
			value = strings.ReplaceAll(value, "\r\n", "\n")
		}
		if utf8.RuneCountInString(value) > limit {
			return p, ErrInvalid
		}
		fields[name] = value
	}
	for name, files := range form.File {
		if (name != "photo" && name != "voice") || len(files) != 1 || files[0].Size == 0 {
			return p, ErrInvalid
		}
		if files[0].Size > MaxFileSize {
			return p, ErrTooLarge
		}
	}

	p.Sender, p.Recipient, p.Title, p.Message = fields["sender"], fields["recipient"], fields["title"], fields["message"]
	if p.ID.Scan(fields["id"]) != nil || p.ID.String() != strings.ToLower(fields["id"]) ||
		p.Sender == "" || p.Recipient == "" || p.Title == "" || p.Message == "" || len(form.File["photo"]) == 0 {
		return p, ErrInvalid
	}

	if str, ok := fields["palette"]; ok {
		palette, err := strconv.Atoi(str)
		if err != nil || palette < 0 || palette >= paletteCount {
			return p, ErrInvalid
		}
		p.preview = &palette
	}

	link := fields["song_url"]
	if link != "" {
		u, err := url.Parse(link)
		if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" || u.User != nil ||
			strings.IndexFunc(link, unicode.IsSpace) >= 0 {
			return p, ErrInvalid
		}
		p.SongUrl = pgtype.Text{String: link, Valid: true}
		p.SongTitle = pgtype.Text{String: fields["song_title"], Valid: fields["song_title"] != ""}
		p.SongArtist = pgtype.Text{String: fields["song_artist"], Valid: fields["song_artist"] != ""}
	} else if fields["song_title"] != "" || fields["song_artist"] != "" {
		return p, ErrInvalid
	}

	ms, durationSet := fields["voice_duration_ms"]
	if len(form.File["voice"]) != 0 {
		duration, err := strconv.ParseUint(ms, 10, 31)
		if err != nil || link != "" {
			return p, ErrInvalid
		}
		p.VoiceDurationMs = pgtype.Int4{Int32: int32(duration), Valid: true}
	} else if durationSet {
		return p, ErrInvalid
	}
	return p, nil
}
