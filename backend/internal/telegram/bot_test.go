package telegram

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strconv"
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
	keyboard  [][]string
	photos    []string
	captions  []string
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
	case "/bottest/sendMediaGroup":
		var msg struct {
			Chat  int64 `json:"chat_id"`
			Media []struct{ Type, Media, Caption string }
		}
		require.NoError(t, json.NewDecoder(req.Body).Decode(&msg))
		require.Positive(t, msg.Chat)
		require.GreaterOrEqual(t, len(msg.Media), 2)
		require.LessOrEqual(t, len(msg.Media), story.MaxPhotos)
		for _, item := range msg.Media {
			require.Equal(t, "photo", item.Type)
			s.photos = append(s.photos, item.Media)
			s.captions = append(s.captions, item.Caption)
		}
		body = `{"ok":true,"result":[]}`
	case "/bottest/sendMessage":
		var msg struct {
			Chat   int64 `json:"chat_id"`
			Text   string
			Markup struct{ Keyboard [][]string } `json:"reply_markup"`
		}
		require.NoError(t, json.NewDecoder(req.Body).Decode(&msg))
		require.Positive(t, msg.Chat)
		require.LessOrEqual(t, utf8.RuneCountInString(msg.Text), 4096)
		s.replies = append(s.replies, msg.Text)
		s.keyboard = msg.Markup.Keyboard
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
	b := newBot("test", "write", stories)
	b.http.Transport = service
	return b, service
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

func TestAnotherStory(t *testing.T) {
	store := &recorder{}
	b, tg := testBot(t, store)
	b.answer(t, 11, message{Text: "/start write"}, message{Text: "Лизы"}, message{Text: "Оле"}, message{Text: "Лето"},
		message{Photo: []file{{ID: "image"}}}, message{Voice: &file{ID: "v", Duration: 3}},
		message{Text: "Ура!"}, message{Text: previewButton}, message{Text: sendButton})
	require.Len(t, store.uploads, 1)
	require.Empty(t, b.drafts)
	require.Equal(t, [][]string{{"Добавить новую историю"}}, tg.keyboard)

	b.answer(t, 12, message{Text: anotherButton})
	require.Equal(t, invite, tg.replies[len(tg.replies)-1])
	require.Empty(t, b.drafts)
	b.addKey = ""
	b.answer(t, 11, message{Text: anotherButton})
	require.Contains(t, tg.replies[len(tg.replies)-1], "закрыт")
	require.Empty(t, b.drafts)
	b.addKey = "write"
	b.answer(t, 11, message{Text: sendButton})
	require.Equal(t, [][]string{{anotherButton}}, tg.keyboard)
	require.Len(t, store.uploads, 1)

	b.answer(t, 11, message{Text: anotherButton}, message{Text: anotherButton})
	d := b.drafts[11]
	require.NotNil(t, d)
	require.Equal(t, tg.replies[0], tg.replies[len(tg.replies)-1])
	require.Equal(t, sender, d.step)
	require.Len(t, d.fields, 1)
	require.NotEmpty(t, d.fields.Get("id"))
	require.NotEqual(t, store.uploads[0].Fields.Get("id"), d.fields.Get("id"))
	require.Empty(t, d.photos)
	require.Empty(t, d.voice)
	b.answer(t, 11, message{Text: "Коли"}, message{Text: anotherButton})
	require.Same(t, d, b.drafts[11])
	require.Equal(t, recipient, d.step)
	require.Equal(t, "Коли", d.fields.Get("sender"))
	b.answer(t, 11, message{Text: "/cancel"}, message{Text: anotherButton})
	require.Empty(t, b.drafts)
	require.Equal(t, invite, tg.replies[len(tg.replies)-1])
}

func TestMusicReviewLabel(t *testing.T) {
	b, tg := testBot(t, nil)
	d := &draft{step: review, fields: url.Values{}}
	for link, label := range map[string]string{
		"https://open.spotify.com/album/6OyOqMxm2E9OTschfVmYaG?si=test":          "Альбом",
		"https://open.spotify.com/track/7gsOiVgS9JO6V2wU7KqY79":                  "Песня",
		"https://music.apple.com/us/album/alps/42":                               "Альбом",
		"https://music.apple.com/us/album/alps/42?i=1":                           "Песня",
		"https://music.yandex.ru/album/42":                                       "Альбом",
		"https://music.yandex.ru/album/42/track/1":                               "Песня",
		"https://open.spotify.com/playlist/37i9dQZEVXbMDoHDwVN2tF":               "Плейлист",
		"https://music.apple.com/us/playlist/hits/pl.u-abc":                      "Плейлист",
		"https://music.yandex.ru/playlists/40ef289a-01b1-b139-af5a-f2ca1d22743a": "Плейлист",
		"https://music.yandex.ru/users/music-blog/playlists/2465":                "Плейлист",
	} {
		d.fields.Set("song_url", link)
		require.NoError(t, b.prompt(t.Context(), 11, d))
		require.Contains(t, tg.replies[len(tg.replies)-1], label+" · "+link)
	}
	const link = "https://open.spotify.com/playlist/37i9dQZEVXbMDoHDwVN2tF"
	d.fields.Set("song_url", link)
	d.fields.Set("song_title", "Top 50")
	d.fields.Set("song_artist", "Curator")
	require.NoError(t, b.prompt(t.Context(), 11, d))
	reply := tg.replies[len(tg.replies)-1]
	require.Contains(t, reply, "Плейлист · Top 50\n"+link)
	require.NotContains(t, reply, "Curator")
}

func TestReviewAndRetry(t *testing.T) {
	store := &recorder{err: errors.New("temporary error")}
	b, tg := testBot(t, store)
	b.answer(t, 11, message{Text: "/start write"}, message{Text: "Лизы"}, message{Text: "Оле"}, message{Text: "Лето"},
		message{Photo: []file{{ID: "big", Size: story.MaxFileSize + 1}}}, message{Text: "/skip"})
	d := b.drafts[11]
	require.Equal(t, photo, d.step)
	const services = "Spotify, Apple Music и Яндекс Музыка"
	b.answer(t, 11, message{Photo: []file{{ID: "image"}}})
	audioPrompt := tg.replies[len(tg.replies)-1]
	require.Contains(t, audioPrompt, services)
	b.answer(t, 11, message{Text: "не ссылка"})
	require.Contains(t, tg.replies[len(tg.replies)-1], services)
	b.answer(t, 11, message{Voice: &file{ID: "v", Size: story.MaxFileSize + 1}})
	require.Equal(t, audio, d.step)
	b.answer(t, 11, message{Voice: &file{ID: "v", Duration: 3}}, message{Text: "/back"})
	require.Equal(t, audioPrompt, tg.replies[len(tg.replies)-1])
	b.answer(t, 11, message{Text: "https://example.com/song"})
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
	require.Equal(t, [][]string{{sendButton}, {backButton, cancelButton}}, tg.keyboard)
	b.answer(t, 11, message{Text: coverButton})
	require.Equal(t, review, d.step)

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

func TestChooseCover(t *testing.T) {
	store := &recorder{err: errors.New("temporary error")}
	b, tg := testBot(t, store)
	b.answer(t, 11, message{Text: "/start write"}, message{Text: "Лизы"}, message{Text: "Оле"}, message{Text: "Лето"},
		message{MediaGroupID: "g", Photo: []file{{ID: "a"}}}, message{MediaGroupID: "g", Photo: []file{{ID: "b"}}},
		message{Photo: []file{{ID: "c"}}}, message{Text: skipButton}, message{Text: "Ура!"}, message{Text: previewButton})
	d := b.drafts[11]
	require.Equal(t, []string{"a", "b", "c"}, tg.photos)
	require.Equal(t, []string{"Фото 1 из 3", "Фото 2 из 3", "Фото 3 из 3"}, tg.captions)
	require.Contains(t, tg.keyboard, []string{coverButton})

	b.answer(t, 11, message{Text: coverButton}, message{Text: "0"}, message{Text: "4"}, message{Text: "нет"}, message{Text: "/send"})
	require.Equal(t, cover, d.step)
	require.Equal(t, [][]string{{"1", "2", "3"}, {backButton}}, tg.keyboard)
	require.Empty(t, store.uploads)
	b.answer(t, 11, message{Text: backButton})
	require.Equal(t, review, d.step)
	require.Equal(t, []string{"a", "b", "c"}, d.photos)

	b.answer(t, 11, message{Text: coverButton}, message{Text: "3"})
	require.Equal(t, review, d.step)
	require.Equal(t, []string{"c", "a", "b"}, tg.photos[3:])
	b.answer(t, 11, message{Text: coverButton}, message{Text: "2"})
	require.Equal(t, []string{"a", "c", "b"}, tg.photos[6:])
	require.Empty(t, tg.downloads)
	b.answer(t, 11, message{Text: sendButton})
	require.Equal(t, []string{"a", "c", "b"}, b.drafts[11].photos)
	require.Contains(t, tg.keyboard, []string{coverButton})
	store.err = nil
	b.answer(t, 11, message{Text: sendButton})
	require.Len(t, store.uploads, 2)
	require.Empty(t, b.drafts)
}

func TestPhotoGroupLimitAndReplacement(t *testing.T) {
	b, tg := testBot(t, nil)
	b.answer(t, 11, message{Text: "/start write"}, message{Text: "Лизы"}, message{Text: "Оле"}, message{Text: "Лето"})
	group := func(id string, count int) {
		t.Helper()
		for i := range count {
			b.answer(t, 11, message{MediaGroupID: id, Photo: []file{{ID: id + strconv.Itoa(i)}}})
		}
	}
	tg.replies = nil
	group("full", story.MaxPhotos)
	require.Len(t, tg.replies, 1)
	require.NotContains(t, tg.replies[0], "прислать ещё")
	group("extra", story.MaxPhotos)
	require.Len(t, tg.replies, 2)
	require.Contains(t, tg.replies[1], "только первые 10")
	require.Len(t, b.drafts[11].photos, 10)
	require.Equal(t, "full9", b.drafts[11].photos[9])

	b.answer(t, 11, message{Text: backButton}, message{Photo: []file{{ID: "replacement"}}})
	tg.replies = nil
	group("next", story.MaxPhotos)
	require.Len(t, tg.replies, 2) // One audio prompt and one warning for the discarded tail.
	require.Contains(t, tg.replies[1], "только первые 10")
	b.answer(t, 11, message{Text: skipButton}, message{Text: "Ура!"}, message{Text: previewButton})
	require.Len(t, tg.photos, 10)
	require.Equal(t, "replacement", tg.photos[0])
	require.Equal(t, "next8", tg.photos[9])
	require.Empty(t, tg.downloads)
	b.answer(t, 11, message{Text: coverButton})
	require.Equal(t, [][]string{{"1", "2", "3", "4", "5"}, {"6", "7", "8", "9", "10"}, {backButton}}, tg.keyboard)
	b.answer(t, 11, message{Text: "10"})
	require.Equal(t, "next8", tg.photos[10])
	require.Equal(t, tg.photos[:9], tg.photos[11:])
}

func TestPollToAlbumPostgres(t *testing.T) {
	stories, _ := testutil.Album(t)
	b, tg := testBot(t, stories)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	tg.cancel = cancel
	b.drafts[9] = &draft{updated: time.Now().Add(-25 * time.Hour)}
	b.sent[10] = time.Now().Add(-25 * time.Hour)
	jpeg, err := os.ReadFile("../../../interactive-mockups/friends-form/example-photo.jpg")
	require.NoError(t, err)
	tg.files = map[string]string{"full": string(jpeg), "a": "GIF89a image a", "b": "GIF89a image b", "voice": "OggS\x00audio"}
	require.NoError(t, json.Unmarshal([]byte(`[
		{"update_id":100,"message":{"chat":{"type":"group","id":-5},"text":"/start write"}},
		{"update_id":101,"message":{"chat":{"type":"private","id":8},"text":"/start write"}},
		{"update_id":102,"message":{"chat":{"type":"private","id":8},"text":"Лизы"}},
		{"update_id":102,"message":{"chat":{"type":"private","id":8},"text":"Повтор"}},
		{"update_id":103,"message":{"chat":{"type":"private","id":8},"text":"Оле"}},
		{"update_id":104,"message":{"chat":{"type":"private","id":8},"text":"Лето"}},
		{"update_id":105,"message":{"chat":{"type":"private","id":8},"photo":[{"file_id":"full","width":800,"height":600},{"file_id":"thumb","width":10,"height":8}]}},
		{"update_id":106,"message":{"chat":{"type":"private","id":8},"media_group_id":"g","photo":[{"file_id":"a"}]}},
		{"update_id":107,"message":{"chat":{"type":"private","id":8},"media_group_id":"g","photo":[{"file_id":"b"}]}},
		{"update_id":108,"message":{"chat":{"type":"private","id":8},"voice":{"file_id":"voice","duration":5}}},
		{"update_id":109,"message":{"chat":{"type":"private","id":8},"text":"С днём рождения!"}},
		{"update_id":110,"message":{"chat":{"type":"private","id":8},"text":"Предпросмотр"}},
		{"update_id":111,"message":{"chat":{"type":"private","id":8},"text":"Выбрать обложку"}},
		{"update_id":112,"message":{"chat":{"type":"private","id":8},"text":"3"}},
		{"update_id":113,"message":{"chat":{"type":"private","id":8},"text":"Добавить в альбом"}},
		{"update_id":114,"message":{"chat":{"type":"private","id":8},"text":"/send"}},
		{"update_id":115,"message":{"chat":{"type":"private","id":8},"text":"Добавить новую историю"}},
		{"update_id":116,"message":{"chat":{"type":"private","id":8},"text":"Лизы"}},
		{"update_id":117,"message":{"chat":{"type":"private","id":8},"text":"Ольчику"}},
		{"update_id":118,"message":{"chat":{"type":"private","id":8},"text":"Зима"}},
		{"update_id":119,"message":{"chat":{"type":"private","id":8},"photo":[{"file_id":"a"}]}},
		{"update_id":120,"message":{"chat":{"type":"private","id":8},"text":"Без аудио"}},
		{"update_id":121,"message":{"chat":{"type":"private","id":8},"text":"Обнимаю!"}},
		{"update_id":122,"message":{"chat":{"type":"private","id":8},"text":"Предпросмотр"}},
		{"update_id":123,"message":{"chat":{"type":"private","id":8},"text":"Добавить в альбом"}}
	]`), &tg.updates))
	b.poll(ctx)
	require.EqualValues(t, 124, tg.offset)
	require.Empty(t, b.drafts)
	require.NotContains(t, b.sent, int64(10))
	require.Equal(t, [][]string{{anotherButton}}, tg.keyboard)
	require.Equal(t, []string{"full", "a", "b", "b", "full", "a", "a"}, tg.photos)
	require.Equal(t, []string{"b", "full", "a", "voice", "a"}, tg.downloads)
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
		ID, Sender, Recipient, Title, Message string
		Photo                                 struct{ URL string }
		Photos                                []struct{ URL string }
		Audio                                 *struct {
			Kind, URL string
			Duration  float64
		}
	}
	require.NoError(t, json.Unmarshal(get("/api/album/read/stories").Body.Bytes(), &cards))
	require.Len(t, cards, 2)
	c := cards[0]
	require.Equal(t, "Лизы", c.Sender)
	require.Equal(t, "Оле", c.Recipient)
	require.Equal(t, "Лето", c.Title)
	require.Equal(t, "С днём рождения!", c.Message)
	require.Equal(t, tg.files["b"], get(c.Photo.URL).Body.String())
	require.Len(t, c.Photos, 3)
	require.Equal(t, c.Photo, c.Photos[0])
	require.Equal(t, jpeg, get(c.Photos[1].URL).Body.Bytes())
	require.Equal(t, tg.files["a"], get(c.Photos[2].URL).Body.String())
	require.NotNil(t, c.Audio)
	require.Equal(t, "voice", c.Audio.Kind)
	require.Equal(t, 5.0, c.Audio.Duration)
	voice := get(c.Audio.URL)
	require.Equal(t, "audio/ogg", voice.Header().Get("Content-Type"))
	require.Equal(t, tg.files["voice"], voice.Body.String())

	second := cards[1]
	require.NotEqual(t, c.ID, second.ID)
	require.Equal(t, "Лизы", second.Sender)
	require.Equal(t, "Ольчику", second.Recipient)
	require.Equal(t, "Зима", second.Title)
	require.Equal(t, "Обнимаю!", second.Message)
	require.Len(t, second.Photos, 1)
	require.Equal(t, tg.files["a"], get(second.Photo.URL).Body.String())
	require.Nil(t, second.Audio)
}
