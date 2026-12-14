package api

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/gif"
	"image/jpeg"
	"image/png"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"testing"
	"time"

	"github.com/kapustaprusta/olyabob/backend/internal/testutil"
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
		{open, "GET", "/api/album/write/stories/id/photo-2", 404},
		{open, "GET", "/api/album/write/stories/id/photo?size=thumb", 404},
		{open, "GET", "/api/album/write/stories/id/photo-2?size=card", 404},
		{open, "GET", "/api/album/write/stories/id/photo-2?size=thumb", 404},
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

func storyID(i int) string {
	return fmt.Sprintf("fa4ccb4e-7ad3-4061-98ad-%012d", i)
}

func upload(t *testing.T, i int, fields map[string]string, photo, voice []byte, extraPhotos ...[]byte) *http.Request {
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
	attach := func(kind string, body []byte) {
		if body == nil {
			return
		}
		file, err := w.CreateFormFile(kind, "blob")
		require.NoError(t, err)
		_, err = file.Write(body)
		require.NoError(t, err)
	}
	attach("photo", photo)
	for _, extra := range extraPhotos {
		attach("photo", extra)
	}
	attach("voice", voice)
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
	svc, dir := testutil.Album(t)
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
		require.Equal(t, []map[string]string{c.Photo}, c.Photos)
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

func TestStoryPhotosPostgres(t *testing.T) {
	svc, dir := testutil.Album(t)
	h, err := New(svc, "write", "read")
	require.NoError(t, err)
	first := []byte("GIF89a first")
	second := []byte("GIF89a second")
	third := []byte("GIF89a third")
	post := func(extra ...[]byte) int {
		return call(h, upload(t, 1, nil, first, nil, extra...)).Code
	}
	require.Equal(t, 415, post(second, []byte("not an image")))
	require.Equal(t, 201, post(second, third))
	require.Equal(t, 200, post(second, third))
	require.Equal(t, 409, post(third, second))
	require.Equal(t, 409, post(second))
	dirs, err := os.ReadDir(dir)
	require.NoError(t, err)
	require.Len(t, dirs, 1)

	get := func(path string) *httptest.ResponseRecorder {
		return call(h, httptest.NewRequest("GET", path, nil))
	}
	const album = "/api/album/read/stories"
	var cards []card
	require.NoError(t, json.Unmarshal(get(album).Body.Bytes(), &cards))
	require.Len(t, cards, 1)
	c := cards[0]
	require.Zero(t, c.Palette)
	require.Len(t, c.Photos, 3)
	base := album + "/" + c.ID + "/"
	require.Equal(t, base+"photo", c.Photo["url"])
	require.Equal(t, c.Photo, c.Photos[0])
	for i, expected := range [][]byte{first, second, third} {
		slide := c.Photos[i]
		require.Equal(t, slide["url"]+"?size=thumb", slide["thumbnailUrl"])
		require.Equal(t, 404, get(slide["thumbnailUrl"]).Code)
		require.Equal(t, expected, get(slide["displayUrl"]).Body.Bytes())
		w := get(slide["url"])
		require.Equal(t, 200, w.Code)
		require.Equal(t, expected, w.Body.Bytes())
	}
	for _, kind := range []string{"photo-0", "photo-1", "photo-02", "photo-4", "photo-9999", "voice"} {
		require.Equal(t, 404, get(base+kind).Code)
	}
}

func TestAlbumPreviewsPostgres(t *testing.T) {
	svc, _ := testutil.Album(t)
	h, err := New(svc, "write", "read")
	require.NoError(t, err)
	get := func(path string) *httptest.ResponseRecorder {
		return call(h, httptest.NewRequest("GET", path, nil))
	}
	const album = "/api/album/read/stories"
	photo, err := os.ReadFile("../../../interactive-mockups/album/assets/cake.jpg")
	require.NoError(t, err)
	require.Equal(t, 201, call(h, upload(t, 1, nil, photo, nil)).Code)
	var cards []card
	require.NoError(t, json.Unmarshal(get(album).Body.Bytes(), &cards))
	require.Len(t, cards, 1)
	first := cards[0].Photo
	require.Equal(t, first["url"]+"?size=thumb", first["thumbnailUrl"])
	require.Equal(t, first["url"]+"?size=card", first["displayUrl"])
	require.Equal(t, 404, get(first["thumbnailUrl"]).Code)
	require.Equal(t, photo, get(first["displayUrl"]).Body.Bytes())

	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() {
		defer close(done)
		svc.RunPhotoPreviews(ctx)
	}()
	defer func() { cancel(); <-done }()
	check := func(path string, long int) {
		t.Helper()
		require.Eventually(t, func() bool {
			w := get(path)
			cfg, err := jpeg.DecodeConfig(bytes.NewReader(w.Body.Bytes()))
			return err == nil && w.Code == 200 && max(cfg.Width, cfg.Height) == long &&
				w.Body.Len() < len(photo) && w.Header().Get("Cache-Control") == "no-store"
		}, 5*time.Second, 25*time.Millisecond)
	}
	check(first["thumbnailUrl"], 480)
	check(first["displayUrl"], 1200)
	require.Equal(t, photo, get(first["url"]).Body.Bytes())
	require.Equal(t, photo, get(first["url"]+"?size=unknown").Body.Bytes())
	require.Equal(t, 404, get(first["url"]+".thumb.jpg").Code)

	broken := []byte("GIF89a original")
	require.Equal(t, 201, call(h, upload(t, 2, nil, broken, nil, photo, broken)).Code)
	check(album+"/"+storyID(2)+"/photo-2?size=thumb", 480)
	require.NoError(t, json.Unmarshal(get(album).Body.Bytes(), &cards))
	require.Len(t, cards, 2)
	second := cards[1].Photos[1]
	require.Equal(t, second["url"]+"?size=thumb", second["thumbnailUrl"])
	require.Equal(t, 404, get(cards[1].Photos[2]["thumbnailUrl"]).Code)
	check(second["displayUrl"], 1200)
	require.Equal(t, photo, get(second["url"]).Body.Bytes())
	require.Equal(t, 404, get(cards[1].Photo["thumbnailUrl"]).Code)
	require.Equal(t, broken, get(cards[1].Photo["displayUrl"]).Body.Bytes())

	// A new, full carousel gets a thumbnail for every slot without a restart.
	var transparent, frame bytes.Buffer
	img := image.NewNRGBA(image.Rect(0, 0, 48, 36))
	require.NoError(t, png.Encode(&transparent, img))
	require.NoError(t, gif.Encode(&frame, img, nil))
	webp, err := os.ReadFile("../../../frontend/album/collage/portrait.webp")
	require.NoError(t, err)
	files := [][]byte{photo, transparent.Bytes(), webp, frame.Bytes(), photo, webp, frame.Bytes(), transparent.Bytes(), webp, photo}
	require.Equal(t, 201, call(h, upload(t, 3, nil, files[0], nil, files[1:]...)).Code)
	check(album+"/"+storyID(3)+"/photo-10?size=thumb", 480)
	require.NoError(t, json.Unmarshal(get(album).Body.Bytes(), &cards))
	require.Len(t, cards, 3)
	require.Len(t, cards[2].Photos, len(files))
	for i, slide := range cards[2].Photos {
		require.Equal(t, slide["url"]+"?size=thumb", slide["thumbnailUrl"])
		w := get(slide["thumbnailUrl"])
		require.Equal(t, "image/jpeg", w.Header().Get("Content-Type"))
		cfg, err := jpeg.DecodeConfig(w.Body)
		require.NoError(t, err)
		require.LessOrEqual(t, max(cfg.Width, cfg.Height), 480)
		require.Equal(t, files[i], get(slide["url"]).Body.Bytes())
	}
}
