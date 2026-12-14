package api

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io/fs"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/kapustaprusta/olyabob/backend/internal/db"
	"github.com/kapustaprusta/olyabob/backend/internal/music"
	"github.com/kapustaprusta/olyabob/backend/internal/story"
)

type store interface {
	CheckStories(context.Context) error
	Preview(context.Context) (int, error)
	Submit(context.Context, story.Upload) (story.Receipt, bool, error)
	ListStories(context.Context) ([]db.ListStoriesRow, error)
	HasThumbnail(string) bool
	OpenMedia(context.Context, string, string, string) (*os.File, string, error)
}

type server struct{ store store }

func New(stories store, addKey, albumKey string) (http.Handler, error) {
	if albumKey == "" || albumKey == addKey {
		return nil, errors.New("ALBUM_KEY must be set and different from ADD_KEY")
	}
	for _, key := range []string{albumKey, addKey} {
		if key == "." || key == ".." || strings.TrimSpace(key) != key || strings.ContainsAny(key, "/\\") {
			return nil, errors.New("keys must be valid path segments")
		}
	}

	s := server{stories}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", s.health)
	checkLink := func(w http.ResponseWriter, _ *http.Request) {
		respond(w, http.StatusOK, map[string]string{"status": "ok"})
	}
	mux.HandleFunc("GET /api/add/{key}", access(addKey, checkLink))
	mux.HandleFunc("GET /api/add/{key}/preview", access(addKey, s.preview))
	mux.HandleFunc("GET /api/add/{key}/song", access(addKey, song))
	mux.HandleFunc("POST /api/add/{key}/stories", access(addKey, s.submit))
	mux.HandleFunc("GET /api/album/{key}", access(albumKey, checkLink))
	mux.HandleFunc("GET /api/album/{key}/stories", access(albumKey, s.list))
	mux.HandleFunc("GET /api/album/{key}/stories/{id}/{kind}", access(albumKey, s.media))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
		mux.ServeHTTP(w, r)
	}), nil
}

func access(key string, handler http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if key == "" {
			w.WriteHeader(http.StatusGone)
			return
		}
		if subtle.ConstantTimeCompare([]byte(key), []byte(r.PathValue("key"))) != 1 {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		handler(w, r)
	}
}

func respond(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(data)
}

func (s server) health(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	if err := s.store.CheckStories(ctx); err != nil {
		slog.WarnContext(ctx, "database check failed", "error", err)
		respond(w, http.StatusServiceUnavailable, map[string]string{"status": "unavailable"})
		return
	}
	respond(w, http.StatusOK, map[string]string{"status": "ok"})
}

func song(w http.ResponseWriter, r *http.Request) {
	track, err := music.Lookup(r.Context(), r.URL.Query().Get("url"))
	switch {
	case errors.Is(err, music.ErrNotFound):
		w.WriteHeader(http.StatusNotFound)
	case err != nil:
		w.WriteHeader(http.StatusBadGateway)
	default:
		respond(w, http.StatusOK, track)
	}
}

func (s server) preview(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	palette, err := s.store.Preview(ctx)
	if err != nil {
		slog.ErrorContext(ctx, "preview story", "error", err)
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	respond(w, http.StatusOK, map[string]int{"palette": palette})
}

func (s server) submit(w http.ResponseWriter, r *http.Request) {
	const maxBody = (story.MaxPhotos+1)*story.MaxFileSize + (1 << 20)
	r.Body = http.MaxBytesReader(w, r.Body, maxBody)
	reader, err := r.MultipartReader()
	if err != nil {
		w.WriteHeader(http.StatusUnsupportedMediaType)
		return
	}
	form, err := reader.ReadForm(1 << 20)
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) || errors.Is(err, multipart.ErrMessageTooLarge) {
			w.WriteHeader(http.StatusRequestEntityTooLarge)
		} else {
			w.WriteHeader(http.StatusBadRequest)
		}
		return
	}
	defer form.RemoveAll()
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	upload, err := story.FromForm(form)
	var receipt story.Receipt
	var created bool
	if err == nil {
		receipt, created, err = s.store.Submit(ctx, upload)
	}
	switch {
	case errors.Is(err, story.ErrInvalid):
		w.WriteHeader(http.StatusBadRequest)
	case errors.Is(err, story.ErrTooLarge):
		w.WriteHeader(http.StatusRequestEntityTooLarge)
	case errors.Is(err, story.ErrUnsupported):
		w.WriteHeader(http.StatusUnsupportedMediaType)
	case errors.Is(err, story.ErrPaletteChanged):
		respond(w, http.StatusConflict, map[string]any{"error": "palette_changed", "palette": receipt.Palette})
	case errors.Is(err, story.ErrConflict):
		w.WriteHeader(http.StatusConflict)
	case err != nil:
		slog.ErrorContext(ctx, "store story", "error", err)
		w.WriteHeader(http.StatusServiceUnavailable)
	default:
		status := http.StatusOK
		if created {
			status = http.StatusCreated
		}
		respond(w, status, receipt)
	}
}

type card struct {
	Palette   int                 `json:"palette"`
	ID        string              `json:"id"`
	Sender    string              `json:"sender"`
	Recipient string              `json:"recipient"`
	Title     string              `json:"title"`
	Message   string              `json:"message"`
	Photo     map[string]string   `json:"photo"`
	Photos    []map[string]string `json:"photos"`
	Audio     any                 `json:"audio"`
}

func (s server) list(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	rows, err := s.store.ListStories(ctx)
	if err != nil {
		slog.ErrorContext(ctx, "list stories", "error", err)
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	base := "/api/album/" + url.PathEscape(r.PathValue("key")) + "/stories/"
	cards := make([]card, 0, len(rows))
	for _, row := range rows {
		path := base + row.ID.String()
		c := card{
			ID: row.ID.String(), Palette: story.Palette(row.StoryNumber),
			Sender: row.Sender, Recipient: row.Recipient, Title: row.Title, Message: row.Message,
			Photos: make([]map[string]string, 1+len(row.ExtraPhotoPaths))}
		for i := range c.Photos {
			original := path + "/" + story.PhotoName(i)
			c.Photos[i] = map[string]string{"url": original, "displayUrl": original + "?size=card"}
			// Don't preload a large original in place of a missing slide thumbnail.
			if i == 0 || s.store.HasThumbnail(row.ExtraPhotoPaths[i-1]) {
				c.Photos[i]["thumbnailUrl"] = original + "?size=thumb"
			}
		}
		c.Photo = c.Photos[0]
		if row.SongUrl.Valid {
			c.Audio = map[string]string{"kind": "song", "url": row.SongUrl.String, "title": row.SongTitle.String, "artist": row.SongArtist.String}
		} else if row.VoiceDurationMs.Valid {
			c.Audio = map[string]any{"kind": "voice", "url": path + "/voice", "duration": float64(row.VoiceDurationMs.Int32) / 1000}
		}
		cards = append(cards, c)
	}
	respond(w, http.StatusOK, cards)
}

func (s server) media(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	file, mime, err := s.store.OpenMedia(ctx, r.PathValue("id"), r.PathValue("kind"), r.URL.Query().Get("size"))
	if errors.Is(err, fs.ErrNotExist) {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	if err != nil {
		slog.ErrorContext(ctx, "open story attachment", "error", err)
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	defer file.Close()
	w.Header().Set("Content-Security-Policy", "sandbox; default-src 'none'")
	w.Header().Set("Content-Type", mime)
	http.ServeContent(w, r, "", time.Time{}, file)
}
