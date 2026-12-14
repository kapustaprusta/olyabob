package story

import (
	"errors"
	"io"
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
const MaxPhotos = 10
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

var fileLimits = map[string]int{"photo": MaxPhotos, "voice": 1}

type submission struct {
	db.CreateStoryParams
	preview *int
}

// An Attachment opens a fresh stream on each submission, including retries.
type Attachment func() (io.ReadCloser, error)

type Upload struct {
	Fields url.Values
	Photos []Attachment
	Voice  Attachment
}

func FromForm(form *multipart.Form) (Upload, error) {
	upload := Upload{Fields: form.Value}
	for name, files := range form.File {
		if len(files) == 0 || len(files) > fileLimits[name] {
			return Upload{}, ErrInvalid
		}
		for _, file := range files {
			if file.Size == 0 {
				return Upload{}, ErrInvalid
			}
			if file.Size > MaxFileSize {
				return Upload{}, ErrTooLarge
			}
			open := func() (io.ReadCloser, error) { return file.Open() }
			if name == "photo" {
				upload.Photos = append(upload.Photos, open)
			} else {
				upload.Voice = open
			}
		}
	}
	return upload, nil
}

// ValidField also lets interactive clients check each answer before moving on.
func ValidField(name, value string) bool {
	limit, ok := limits[name]
	if !ok || !utf8.ValidString(value) || strings.ContainsRune(value, 0) || utf8.RuneCountInString(value) > limit {
		return false
	}
	if name == "song_url" && value != "" {
		u, err := url.Parse(value)
		return err == nil && (u.Scheme == "https" || u.Scheme == "http") && u.Hostname() != "" &&
			u.User == nil && strings.IndexFunc(value, unicode.IsSpace) < 0
	}
	return true
}

func (upload Upload) parse() (submission, error) {
	var p submission
	fields := make(map[string]string)
	for name, values := range upload.Fields {
		if len(values) != 1 {
			return p, ErrInvalid
		}
		value := strings.TrimSpace(values[0])
		if name == "message" {
			// Browsers send textarea line breaks as CRLF in FormData.
			value = strings.ReplaceAll(value, "\r\n", "\n")
		}
		if !ValidField(name, value) {
			return p, ErrInvalid
		}
		fields[name] = value
	}

	p.Sender, p.Recipient, p.Title, p.Message = fields["sender"], fields["recipient"], fields["title"], fields["message"]
	if p.ID.Scan(fields["id"]) != nil || p.ID.String() != strings.ToLower(fields["id"]) ||
		p.Sender == "" || p.Recipient == "" || p.Title == "" || p.Message == "" {
		return p, ErrInvalid
	}
	if len(upload.Photos) == 0 || len(upload.Photos) > MaxPhotos {
		return p, ErrInvalid
	}
	for _, open := range upload.Photos {
		if open == nil {
			return p, ErrInvalid
		}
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
		p.SongUrl = pgtype.Text{String: link, Valid: true}
		p.SongTitle = pgtype.Text{String: fields["song_title"], Valid: fields["song_title"] != ""}
		p.SongArtist = pgtype.Text{String: fields["song_artist"], Valid: fields["song_artist"] != ""}
	} else if fields["song_title"] != "" || fields["song_artist"] != "" {
		return p, ErrInvalid
	}

	ms, durationSet := fields["voice_duration_ms"]
	if upload.Voice != nil {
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
