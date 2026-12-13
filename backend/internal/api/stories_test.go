package api

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/kapustaprusta/olyabob/backend/internal/story"
	"github.com/kapustaprusta/olyabob/backend/migrations"
	"github.com/stretchr/testify/require"
)

func TestAccess(t *testing.T) {
	_, err := New(nil, "add", "")
	require.Error(t, err)
	_, err = New(nil, "same", "same")
	require.Error(t, err)
	open, err := New(nil, "write", "read")
	require.NoError(t, err)
	closed, err := New(nil, "", "read")
	require.NoError(t, err)
	for _, tt := range []struct {
		handler      http.Handler
		method, path string
		want         int
	}{
		{open, "GET", "/api/add/write", 200},
		{open, "GET", "/api/add/read", 404},
		{open, "GET", "/api/add/read/preview", 404},
		{open, "GET", "/api/add/read/song", 404},
		{open, "POST", "/api/add/read/stories", 404},
		{open, "GET", "/api/album/read", 200},
		{open, "GET", "/api/album/write", 404},
		{open, "GET", "/api/album/write/stories", 404},
		{open, "GET", "/api/album/write/stories/id/photo", 404},
		{open, "GET", "/api/album/write/stories/id/voice", 404},
		{open, "HEAD", "/api/album/write/stories/id/voice", 404},
		{open, "GET", "/api/add/write/song?url=https://example.com/song", 404},
		{open, "POST", "/api/add/write/stories", 415},
		{closed, "GET", "/api/add/write", 410},
		{closed, "GET", "/api/add/write/preview", 410},
		{closed, "GET", "/api/add/write/song", 410},
		{closed, "POST", "/api/add/write/stories", 410},
	} {
		w := httptest.NewRecorder()
		tt.handler.ServeHTTP(w, httptest.NewRequest(tt.method, tt.path, nil))
		require.Equal(t, tt.want, w.Code, tt.path)
		require.Equal(t, "no-store", w.Header().Get("Cache-Control"))
	}
}

// Use a fresh schema so these opt-in tests never read or replace existing stories.
func testAlbum(t *testing.T) (*story.Service, string) {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set TEST_DATABASE_URL to run PostgreSQL integration tests")
	}
	cfg, err := pgxpool.ParseConfig(dsn)
	require.NoError(t, err)
	schema := "album_" + strings.ToLower(rand.Text())
	cfg.ConnConfig.RuntimeParams["search_path"] = schema
	pool, err := pgxpool.NewWithConfig(t.Context(), cfg)
	require.NoError(t, err)
	t.Cleanup(pool.Close)
	_, err = pool.Exec(t.Context(), "CREATE SCHEMA "+schema)
	require.NoError(t, err)
	t.Cleanup(func() {
		_, err := pool.Exec(context.Background(), "DROP SCHEMA "+schema+" CASCADE")
		require.NoError(t, err)
	})
	require.NoError(t, migrations.Up(t.Context(), pool))
	dir := t.TempDir()
	media, err := os.OpenRoot(dir)
	require.NoError(t, err)
	t.Cleanup(func() { media.Close() })
	return story.New(pool, media), dir
}

func storyID(i int) string {
	return fmt.Sprintf("fa4ccb4e-7ad3-4061-98ad-%012d", i)
}

func upload(t *testing.T, i int, fields map[string]string, photo, voice []byte) *http.Request {
	t.Helper()
	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	form := map[string]string{"id": storyID(i), "sender": " Лизы ", "recipient": "Ольчику", "title": "До первого автобуса", "message": "С днём рождения!"}
	for k, v := range fields {
		form[k] = v
	}
	for k, v := range form {
		require.NoError(t, w.WriteField(k, v))
	}
	for kind, body := range map[string][]byte{"photo": photo, "voice": voice} {
		if body == nil {
			continue
		}
		file, err := w.CreateFormFile(kind, "blob")
		require.NoError(t, err)
		_, err = file.Write(body)
		require.NoError(t, err)
	}
	require.NoError(t, w.Close())
	req := httptest.NewRequest("POST", "/api/add/write/stories", &buf)
	req.Header.Set("Content-Type", w.FormDataContentType())
	return req
}

func call(handler http.Handler, req *http.Request) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)
	return w
}

func TestAlbumPostgres(t *testing.T) {
	svc, dir := testAlbum(t)
	h, err := New(svc, "write", "read")
	require.NoError(t, err)
	photo, err := os.ReadFile("../../../interactive-mockups/friends-form/example-photo.jpg")
	require.NoError(t, err)
	voice, err := os.ReadFile("../../../interactive-mockups/friends-form/example-voice.m4a")
	require.NoError(t, err)
	get := func(path string) *httptest.ResponseRecorder {
		return call(h, httptest.NewRequest("GET", path, nil))
	}
	preview := func(expected int) {
		t.Helper()
		w := get("/api/add/write/preview")
		require.Equal(t, 200, w.Code)
		require.JSONEq(t, fmt.Sprintf(`{"palette":%d}`, expected), w.Body.String())
	}

	const album = "/api/album/read/stories"
	require.JSONEq(t, "[]", get(album).Body.String())
	preview(0)
	require.Equal(t, 415, call(h, upload(t, 1, nil, []byte("not an image"), nil)).Code)
	require.Equal(t, 400, call(h, upload(t, 1, nil, nil, nil)).Code)
	preview(0)

	// The same request may arrive concurrently, even with a fresh multipart boundary.
	results := make(chan *httptest.ResponseRecorder, 6)
	for range cap(results) {
		req := upload(t, 1, map[string]string{"palette": "0"}, photo, nil)
		go func() { results <- call(h, req) }()
	}
	var codes []int
	for range cap(results) {
		w := <-results
		codes = append(codes, w.Code)
		require.JSONEq(t, fmt.Sprintf(`{"id":%q,"palette":0}`, storyID(1)), w.Body.String())
	}
	require.ElementsMatch(t, []int{201, 200, 200, 200, 200, 200}, codes)
	preview(1)
	w := call(h, upload(t, 1, map[string]string{"palette": "1"}, photo, nil))
	require.Equal(t, 200, w.Code)
	require.JSONEq(t, fmt.Sprintf(`{"id":%q,"palette":0}`, storyID(1)), w.Body.String())
	require.Equal(t, 409, call(h, upload(t, 1, map[string]string{"message": "Новое"}, photo, nil)).Code)
	require.Equal(t, 409, call(h, upload(t, 1, nil, append(bytes.Clone(photo), 1), nil)).Code)
	w = call(h, upload(t, 2, map[string]string{"palette": "0"}, photo, nil))
	require.Equal(t, 409, w.Code)
	require.JSONEq(t, `{"error":"palette_changed","palette":1}`, w.Body.String())
	preview(1)

	w = call(h, upload(t, 2, map[string]string{"palette": "1", "voice_duration_ms": "5175"}, photo, voice))
	require.Equal(t, 201, w.Code)
	w = call(h, upload(t, 3, map[string]string{"song_url": "https://example.com/song", "song_title": "Alps", "song_artist": "Motorama"}, photo, nil))
	require.Equal(t, 201, w.Code)
	for i := 4; i <= 21; i++ {
		color := (i - 1) % 20
		preview(color)
		w = call(h, upload(t, i, map[string]string{"palette": strconv.Itoa(color)}, photo, nil))
		require.Equal(t, 201, w.Code)
		require.JSONEq(t, fmt.Sprintf(`{"id":%q,"palette":%d}`, storyID(i), color), w.Body.String())
	}
	preview(1)
	dirs, err := os.ReadDir(dir)
	require.NoError(t, err)
	require.Len(t, dirs, 21)

	// Closing submissions leaves the album and its byte-range audio available.
	h, err = New(svc, "", "read")
	require.NoError(t, err)
	w = get(album)
	var cards []card
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &cards))
	require.Len(t, cards, 21)
	for i, c := range cards {
		require.Equal(t, storyID(i+1), c.ID)
		require.Equal(t, i%20, c.Palette)
	}
	require.Equal(t, "Лизы", cards[0].Sender)
	require.Nil(t, cards[0].Audio)
	require.Equal(t, map[string]any{"kind": "voice", "duration": 5.175, "url": album + "/" + storyID(2) + "/voice"}, cards[1].Audio)
	require.Equal(t, map[string]any{"kind": "song", "url": "https://example.com/song", "title": "Alps", "artist": "Motorama"}, cards[2].Audio)
	w = get(cards[0].Photo["url"])
	require.Equal(t, 200, w.Code)
	require.Equal(t, "image/jpeg", w.Header().Get("Content-Type"))
	require.Equal(t, photo, w.Body.Bytes())
	require.Equal(t, 404, get(album+"/"+storyID(1)+"/voice").Code)
	req := httptest.NewRequest("GET", album+"/"+storyID(2)+"/voice", nil)
	req.Header.Set("Range", "bytes=0-1")
	w = call(h, req)
	require.Equal(t, 206, w.Code)
	require.Equal(t, "audio/mp4", w.Header().Get("Content-Type"))
	require.Equal(t, "no-store", w.Header().Get("Cache-Control"))
	require.Equal(t, voice[:2], w.Body.Bytes())
}
