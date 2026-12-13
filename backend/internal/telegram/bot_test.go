package telegram

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/kapustaprusta/olyabob/backend/internal/api"
	"github.com/kapustaprusta/olyabob/backend/internal/story"
	"github.com/kapustaprusta/olyabob/backend/internal/testutil"
	"github.com/stretchr/testify/require"
)

type stubAPI struct {
	t         *testing.T
	replies   []string
	photos    []string
	updates   []json.RawMessage
	offset    int64
	cancel    context.CancelFunc
	files     map[string]string
	downloads []string
}

func (s *stubAPI) RoundTrip(req *http.Request) (*http.Response, error) {
	t := s.t
	require.Equal(t, "api.telegram.org", req.URL.Host)
	var body string
	switch req.URL.Path {
	case "/bottest/getUpdates":
		var params struct{ Offset, Limit int64 }
		require.NoError(t, json.NewDecoder(req.Body).Decode(&params))
		require.EqualValues(t, 1, params.Limit)
		if len(s.updates) == 0 {
			s.offset = params.Offset
			s.cancel()
			return nil, context.Canceled
		}
		body, s.updates = `{"ok":true,"result":[`+string(s.updates[0])+`]}`, s.updates[1:]
	case "/bottest/sendPhoto":
		var msg struct{ Photo string }
		require.NoError(t, json.NewDecoder(req.Body).Decode(&msg))
		s.photos = append(s.photos, msg.Photo)
		body = `{"ok":true,"result":{}}`
	case "/bottest/sendMessage":
		var msg struct {
			Chat int64 `json:"chat_id"`
			Text string
		}
		require.NoError(t, json.NewDecoder(req.Body).Decode(&msg))
		require.Positive(t, msg.Chat)
		require.LessOrEqual(t, utf8.RuneCountInString(msg.Text), 4096)
		s.replies = append(s.replies, msg.Text)
		body = `{"ok":true,"result":{}}`
	case "/bottest/getFile":
		var f file
		require.NoError(t, json.NewDecoder(req.Body).Decode(&f))
		require.Contains(t, s.files, f.ID)
		body = `{"ok":true,"result":{"file_path":"media/` + f.ID + `"}}`
	default:
		id, found := strings.CutPrefix(req.URL.Path, "/file/bottest/media/")
		require.True(t, found, req.URL.Path)
		require.Contains(t, s.files, id)
		s.downloads = append(s.downloads, id)
		body = s.files[id]
	}
	return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
}

func testBot(t *testing.T, stories submitter) (*bot, *stubAPI) {
	service := &stubAPI{t: t}
	c := newClient("test")
	c.http.Transport = service
	return &bot{c, "write", stories, make(map[int64]*draft)}, service
}

func (b *bot) answer(t *testing.T, chat int64, msgs ...message) {
	t.Helper()
	for _, m := range msgs {
		m.Chat.ID, m.Chat.Type = chat, "private"
		require.NoError(t, b.handle(t.Context(), &m))
	}
}

func TestInvitationAndDrafts(t *testing.T) {
	b, tg := testBot(t, nil)
	b.answer(t, 1, message{Text: "/start"}, message{Text: "/start read"}, message{Text: "/send"})
	require.Empty(t, b.drafts)
	require.Equal(t, []string{invite, invite, invite}, tg.replies)

	b.answer(t, 1, message{Text: "/start write"}, message{Text: strings.Repeat("я", 101)}, message{Text: "/send"})
	require.Equal(t, sender, b.drafts[1].step)
	b.answer(t, 1, message{Text: "Лизы"})
	b.answer(t, 2, message{Text: "/start write"}, message{Text: "Коли"})
	require.Equal(t, "Лизы", b.drafts[1].fields.Get("sender"))
	require.NotEqual(t, b.drafts[1].fields.Get("id"), b.drafts[2].fields.Get("id"))
	b.answer(t, 2, message{Text: "/cancel"}, message{Text: "/send"})
	require.NotContains(t, b.drafts, int64(2))
	require.Contains(t, b.drafts, int64(1))
	b.addKey = ""
	b.answer(t, 3, message{Text: "/start write"})
	require.NotContains(t, b.drafts, int64(3))
	require.Contains(t, tg.replies[len(tg.replies)-1], "закрыт")
}

type recorder struct {
	uploads []story.Upload
	err     error
}

func (s *recorder) Submit(_ context.Context, upload story.Upload) (story.Receipt, bool, error) {
	s.uploads = append(s.uploads, upload)
	return story.Receipt{}, s.err == nil, s.err
}

func TestReviewAndRetry(t *testing.T) {
	store := &recorder{err: errors.New("temporary error")}
	b, tg := testBot(t, store)
	b.answer(t, 11, message{Text: "/start write"}, message{Text: "Лизы"}, message{Text: "Оле"}, message{Text: "Лето"},
		message{Photo: []file{{ID: "big", Size: story.MaxFileSize + 1}}}, message{Text: "/skip"})
	d := b.drafts[11]
	require.Equal(t, photo, d.step)
	b.answer(t, 11, message{Photo: []file{{ID: "image"}}}, message{Text: "не ссылка"}, message{Voice: &file{ID: "v", Size: story.MaxFileSize + 1}})
	require.Equal(t, audio, d.step)
	b.answer(t, 11, message{Voice: &file{ID: "v", Duration: 3}}, message{Text: "/back"}, message{Text: "https://example.com/song"})
	require.Empty(t, d.voice)
	require.False(t, d.fields.Has("voice_duration_ms"))
	require.Equal(t, "https://example.com/song", d.fields.Get("song_url"))
	b.answer(t, 11, message{Text: backButton}, message{Text: skipButton}, message{Text: previewButton})
	require.Equal(t, greeting, d.step)
	require.False(t, d.fields.Has("song_url"))
	b.answer(t, 11, message{Text: "Первый вариант"}, message{Text: previewButton}, message{Text: backButton}, message{Text: rewriteButton})
	require.Empty(t, d.fields.Get("message"))
	part := strings.Repeat("я", 4000)
	b.answer(t, 11, message{Text: part}, message{Text: part}, message{Text: part}, message{Text: previewButton})
	require.Equal(t, part+"\n\n"+part, d.fields.Get("message"))
	require.Equal(t, review, d.step)
	require.Contains(t, strings.Join(tg.replies, ""), d.fields.Get("message"))
	require.Empty(t, store.uploads)
	require.Empty(t, tg.downloads)
	require.Equal(t, []string{"image", "image"}, tg.photos)

	b.answer(t, 11, message{Text: sendButton})
	require.Same(t, d, b.drafts[11])
	require.Len(t, store.uploads, 1)
	id := store.uploads[0].Fields.Get("id")
	require.NotEmpty(t, id)
	store.err = nil
	b.answer(t, 11, message{Text: sendButton}, message{Text: sendButton})
	require.Len(t, store.uploads, 2)
	require.Equal(t, id, store.uploads[1].Fields.Get("id"))
	require.Nil(t, store.uploads[1].Voice)
	require.Empty(t, b.drafts)
}

func TestPollToAlbumPostgres(t *testing.T) {
	stories, _ := testutil.Album(t)
	b, tg := testBot(t, stories)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	tg.cancel = cancel
	b.drafts[9] = &draft{updated: time.Now().Add(-25 * time.Hour)}
	jpeg, err := os.ReadFile("../../../interactive-mockups/friends-form/example-photo.jpg")
	require.NoError(t, err)
	tg.files = map[string]string{"full": string(jpeg), "voice": "OggS\x00audio"}
	require.NoError(t, json.Unmarshal([]byte(`[
		{"update_id":100,"message":{"chat":{"type":"group","id":-5},"text":"/start write"}},
		{"update_id":101,"message":{"chat":{"type":"private","id":8},"text":"/start write"}},
		{"update_id":102,"message":{"chat":{"type":"private","id":8},"text":"Лизы"}},
		{"update_id":102,"message":{"chat":{"type":"private","id":8},"text":"Повтор"}},
		{"update_id":103,"message":{"chat":{"type":"private","id":8},"text":"Оле"}},
		{"update_id":104,"message":{"chat":{"type":"private","id":8},"text":"Лето"}},
		{"update_id":105,"message":{"chat":{"type":"private","id":8},"photo":[{"file_id":"full","width":800,"height":600},{"file_id":"thumb","width":10,"height":8}]}},
		{"update_id":106,"message":{"chat":{"type":"private","id":8},"voice":{"file_id":"voice","duration":5}}},
		{"update_id":107,"message":{"chat":{"type":"private","id":8},"text":"С днём рождения!"}},
		{"update_id":108,"message":{"chat":{"type":"private","id":8},"text":"Предпросмотр"}},
		{"update_id":109,"message":{"chat":{"type":"private","id":8},"text":"Добавить в альбом"}},
		{"update_id":110,"message":{"chat":{"type":"private","id":8},"text":"/send"}}
	]`), &tg.updates))
	b.poll(ctx)
	require.EqualValues(t, 111, tg.offset)
	require.Empty(t, b.drafts)
	require.Equal(t, []string{"full"}, tg.photos)
	require.Equal(t, []string{"full", "voice"}, tg.downloads)
	require.Contains(t, tg.replies, "Спасибо! Твоя история в альбоме Оли.")

	h, err := api.New(stories, "write", "read")
	require.NoError(t, err)
	get := func(path string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
		require.Equal(t, http.StatusOK, w.Code)
		return w
	}
	var cards []struct {
		Sender, Recipient, Title, Message string
		Photo                             struct{ URL string }
		Audio                             struct {
			Kind, URL string
			Duration  float64
		}
	}
	require.NoError(t, json.Unmarshal(get("/api/album/read/stories").Body.Bytes(), &cards))
	require.Len(t, cards, 1)
	c := cards[0]
	require.Equal(t, "Лизы", c.Sender)
	require.Equal(t, "Оле", c.Recipient)
	require.Equal(t, "Лето", c.Title)
	require.Equal(t, "С днём рождения!", c.Message)
	require.Equal(t, jpeg, get(c.Photo.URL).Body.Bytes())
	require.Equal(t, "voice", c.Audio.Kind)
	require.Equal(t, 5.0, c.Audio.Duration)
	voice := get(c.Audio.URL)
	require.Equal(t, "audio/ogg", voice.Header().Get("Content-Type"))
	require.Equal(t, tg.files["voice"], voice.Body.String())
}
