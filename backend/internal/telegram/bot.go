package telegram

import (
	"context"
	"crypto/subtle"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"math"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/kapustaprusta/olyabob/backend/internal/music"
	"github.com/kapustaprusta/olyabob/backend/internal/story"
)

type submitter interface {
	Submit(context.Context, story.Upload) (story.Receipt, bool, error)
}

type bot struct {
	client
	addKey  string
	stories submitter
	drafts  map[int64]*draft
	sent    map[int64]time.Time
}

type draft struct {
	updated       time.Time
	step          int
	fields        url.Values
	photos        []string
	photoGroup    string
	overflowGroup string
	voice         string
}

const (
	sender = iota
	recipient
	title
	photo
	audio
	greeting
	review
	cover
)

const (
	skipButton    = "Без аудио"
	previewButton = "Предпросмотр"
	coverButton   = "Выбрать обложку"
	rewriteButton = "Переписать текст"
	sendButton    = "Добавить в альбом"
	anotherButton = "Добавить новую историю"
	backButton    = "Назад"
	cancelButton  = "Отменить"
	invite        = "Чтобы добавить историю, открой ссылку-приглашение в этот чат и нажми «Старт»."
	songHint      = "Поддерживаются Spotify, Apple Music и Яндекс Музыка."
)

func newBot(token, addKey string, stories submitter) *bot {
	return &bot{
		client: newClient(token), addKey: addKey, stories: stories,
		drafts: make(map[int64]*draft), sent: make(map[int64]time.Time),
	}
}

func Run(ctx context.Context, token, addKey string, stories submitter) {
	newBot(token, addKey, stories).poll(ctx)
}

func (b *bot) poll(ctx context.Context) {
	var offset int64
	for ctx.Err() == nil {
		var updates []update
		// Acknowledge one step before receiving the next. On restart a whole
		// completed conversation cannot be replayed as a new draft.
		err := b.call(ctx, "getUpdates", map[string]any{
			"offset": offset, "timeout": 30, "limit": 1, "allowed_updates": []string{"message"},
		}, &updates)
		cutoff := time.Now().Add(-24 * time.Hour)
		maps.DeleteFunc(b.drafts, func(_ int64, d *draft) bool { return d.updated.Before(cutoff) })
		maps.DeleteFunc(b.sent, func(_ int64, sent time.Time) bool { return sent.Before(cutoff) })
		if err != nil {
			if ctx.Err() == nil {
				slog.WarnContext(ctx, "Telegram polling failed", "error", err)
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(5 * time.Second):
				continue
			}
		}
		for _, u := range updates {
			if ctx.Err() != nil {
				return
			}
			if u.ID < offset {
				continue
			}
			if m := u.Message; m != nil && m.Chat.Type == "private" {
				if err := b.handle(ctx, m); err != nil && ctx.Err() == nil {
					slog.WarnContext(ctx, "Telegram reply failed", "error", err)
				}
			}
			offset = u.ID + 1
		}
	}
}

func (b *bot) handle(ctx context.Context, m *message) error {
	chat := m.Chat.ID
	text := strings.TrimSpace(m.Text)
	if b.addKey == "" {
		return b.send(ctx, chat, "Приём историй закрыт.")
	}
	d := b.drafts[chat]
	if key, ok := strings.CutPrefix(text, "/start "); ok {
		if subtle.ConstantTimeCompare([]byte(key), []byte(b.addKey)) != 1 {
			return b.send(ctx, chat, invite)
		}
		text = "/start"
	} else if d == nil {
		// Reply keyboard buttons arrive as plain text, so check the chat first.
		if _, ok := b.sent[chat]; !ok || text == "/cancel" || text == cancelButton {
			delete(b.sent, chat)
			return b.send(ctx, chat, invite)
		}
		if text != anotherButton {
			return b.send(ctx, chat, "Твоя история уже в альбоме Оли.", anotherButton)
		}
	}
	if d == nil {
		delete(b.sent, chat)
		d = &draft{fields: url.Values{"id": {uuid.NewString()}}}
		b.drafts[chat] = d
	}
	d.updated = time.Now()
	switch text {
	case "/start", "/help", anotherButton:
		return b.prompt(ctx, chat, d)
	case "/cancel", cancelButton:
		delete(b.drafts, chat)
		return b.send(ctx, chat, "Черновик удалён. Начать заново можно по ссылке-приглашению.")
	case "/back", backButton:
		if d.step > sender {
			d.step--
		}
		return b.prompt(ctx, chat, d)
	case "/send", sendButton:
		if d.step == review {
			return b.submit(ctx, chat, d)
		}
		return b.prompt(ctx, chat, d)
	case "/skip", skipButton:
		if d.step != audio {
			return b.prompt(ctx, chat, d)
		}
		text = ""
	case rewriteButton:
		if d.step == greeting {
			d.fields.Del("message")
		}
		return b.prompt(ctx, chat, d)
	case previewButton, "/preview":
		if d.step == greeting && d.fields.Get("message") != "" {
			return b.preview(ctx, chat, d)
		}
		return b.prompt(ctx, chat, d)
	default:
		if strings.HasPrefix(text, "/") || (text == "" && len(m.Photo) == 0 && m.Voice == nil) {
			return b.prompt(ctx, chat, d)
		}
	}

	if d.step == photo || (d.step == audio && len(m.Photo) > 0) {
		return b.addPhoto(ctx, m, d)
	}
	switch d.step {
	case sender, recipient, title:
		name := [...]string{"sender", "recipient", "title"}[d.step]
		if text == "" || !story.ValidField(name, text) {
			return b.prompt(ctx, chat, d)
		}
		d.fields.Set(name, text)
	case audio:
		if !story.ValidField("song_url", text) {
			return b.send(ctx, chat, "Пришли полную ссылку на песню, альбом или плейлист с https:// или запиши голосовое сообщение.\n\n"+songHint, skipButton, backButton)
		}
		if v := m.Voice; v != nil && (v.Size > story.MaxFileSize || v.ID == "" || v.Duration < 0 || v.Duration > math.MaxInt32/1000) {
			return b.send(ctx, chat, "Пришли голосовое до 20 МБ или пропусти этот шаг.", skipButton)
		}
		d.setAudio(ctx, text, m.Voice)
	case greeting:
		if text == "" {
			return b.prompt(ctx, chat, d)
		}
		if previous := d.fields.Get("message"); previous != "" {
			text = previous + "\n\n" + text
		}
		if !story.ValidField("message", text) {
			return b.send(ctx, chat, "Этот фрагмент не поместился. Сократи его, чтобы всё поздравление уложилось в 10 000 символов.", previewButton, rewriteButton, backButton)
		}
		d.fields.Set("message", text)
		return b.prompt(ctx, chat, d)
	case review:
		if text == coverButton && len(d.photos) > 1 {
			d.step = cover
		}
		return b.prompt(ctx, chat, d)
	case cover:
		n, err := strconv.Atoi(text)
		if err != nil || n < 1 || n > len(d.photos) {
			return b.prompt(ctx, chat, d)
		}
		// The first photo is the cover in both the preview and the saved story.
		selected := d.photos[n-1]
		copy(d.photos[1:n], d.photos[:n-1])
		d.photos[0] = selected
		return b.preview(ctx, chat, d)
	}
	d.step++
	return b.prompt(ctx, chat, d)
}

func (b *bot) addPhoto(ctx context.Context, m *message, d *draft) error {
	var best file
	for _, f := range m.Photo {
		if best.ID == "" || f.Width*f.Height > best.Width*best.Height {
			best = f
		}
	}
	if best.ID == "" {
		return b.prompt(ctx, m.Chat.ID, d)
	}
	if best.Size > story.MaxFileSize {
		return b.send(ctx, m.Chat.ID, "Пришли фотографию до 20 МБ.")
	}
	if d.step == photo {
		d.photos = nil
		d.photoGroup = ""
		d.overflowGroup = ""
		d.step = audio
	}
	if len(d.photos) == story.MaxPhotos {
		if m.MediaGroupID != "" && d.overflowGroup == m.MediaGroupID {
			return nil
		}
		d.overflowGroup = m.MediaGroupID
		return b.send(ctx, m.Chat.ID, "В черновик попали только первые 10 фото. Выбери аудио или нажми «Назад», чтобы заменить фотографии.", skipButton, backButton)
	}
	d.photos = append(d.photos, best.ID)
	// Each item of a Telegram album arrives as a separate update. Prompt just
	// once per group and keep accepting photos until the user chooses audio.
	if m.MediaGroupID != "" && d.photoGroup == m.MediaGroupID {
		return nil
	}
	d.photoGroup = m.MediaGroupID
	return b.prompt(ctx, m.Chat.ID, d)
}

func (d *draft) setAudio(ctx context.Context, link string, voice *file) {
	d.voice = ""
	for _, field := range []string{"voice_duration_ms", "song_url", "song_title", "song_artist"} {
		d.fields.Del(field)
	}
	if voice != nil {
		d.voice = voice.ID
		d.fields.Set("voice_duration_ms", strconv.Itoa(voice.Duration*1000))
	} else if link != "" {
		// Keep the same metadata (and submission signature) on every retry.
		track, _ := music.Lookup(ctx, link)
		if track.ResolvedURL != "" {
			link = track.ResolvedURL
		}
		d.fields.Set("song_url", link)
		d.fields.Set("song_title", track.Title)
		d.fields.Set("song_artist", track.Artist)
	}
}

func (b *bot) preview(ctx context.Context, chat int64, d *draft) error {
	if err := b.previewPhotos(ctx, chat, d.photos); err != nil {
		slog.WarnContext(ctx, "Telegram photo preview failed", "error", err)
	}
	d.step = review
	return b.prompt(ctx, chat, d)
}

func (d *draft) reviewButtons() [][]string {
	rows := [][]string{{sendButton}}
	if len(d.photos) > 1 {
		rows = append(rows, []string{coverButton})
	}
	return append(rows, []string{backButton, cancelButton})
}

func (b *bot) prompt(ctx context.Context, chat int64, d *draft) error {
	switch d.step {
	case sender:
		return b.send(ctx, chat, "Привет! Давай добавим твою историю в альбом Оли.\n\nОт кого она? Например, «Лизы». До 100 символов.\n\n/back — на шаг назад\n/cancel — удалить черновик")
	case recipient:
		return b.send(ctx, chat, "Кому адресована история? Например, «Ольчику». До 100 символов.")
	case title:
		return b.send(ctx, chat, "Как назовём историю? Например, «До первого автобуса». До 200 символов.")
	case photo:
		return b.send(ctx, chat, "Пришли от 1 до 10 фотографий для истории по одной или альбомом. Выбери в Telegram отправку как фото.")
	case audio:
		return b.send(ctx, chat, "В истории может быть до 10 фото. Чтобы заменить их, нажми «Назад».\n\nКогда все фото отправлены, пришли ссылку на песню, альбом или плейлист, запиши голосовое сообщение или выбери «Без аудио».\n\n"+songHint, skipButton, backButton)
	case greeting:
		if d.fields.Get("message") == "" {
			return b.send(ctx, chat, "Напиши поздравление для Оли. Можно в нескольких сообщениях, всего до 10 000 символов.")
		}
		return b.send(ctx, chat, "Текст в черновике. Пришли продолжение или посмотри, что получилось.", previewButton, rewriteButton, backButton)
	case cover:
		numbers := make([]string, len(d.photos))
		for i := range numbers {
			numbers[i] = strconv.Itoa(i + 1)
		}
		rows := slices.Collect(slices.Chunk(numbers, 5))
		text := fmt.Sprintf("Какое фото поставить на обложку? Выбери номер из последнего предпросмотра, от 1 до %d.", len(d.photos))
		return b.sendRows(ctx, chat, text, append(rows, []string{backButton}))
	default:
		sound := "Без аудио"
		if d.voice != "" {
			sound = "Голосовое сообщение"
		} else if link := d.fields.Get("song_url"); link != "" {
			label := music.Label(link)
			sound = label + " · " + link
			if title := d.fields.Get("song_title"); label == "Плейлист" && title != "" {
				sound = label + " · " + title + "\n" + link
			}
		}
		text := fmt.Sprintf("От кого — %s\nКому — %s\n\n%s\n\n%s\n\nФото — %d · %s\n\n",
			d.fields.Get("sender"), d.fields.Get("recipient"), d.fields.Get("title"), d.fields.Get("message"), len(d.photos), sound)
		if len(d.photos) > 1 {
			text += "Первое фото — обложка истории.\n\n"
		}
		return b.sendRows(ctx, chat, text+"Добавить историю в альбом Оли?", d.reviewButtons())
	}
}

func (b *bot) submit(ctx context.Context, chat int64, d *draft) error {
	saveCtx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	upload := story.Upload{Fields: d.fields, Voice: b.attachment(saveCtx, d.voice)}
	for _, id := range d.photos {
		upload.Photos = append(upload.Photos, b.attachment(saveCtx, id))
	}
	_, _, err := b.stories.Submit(saveCtx, upload)
	switch {
	case err == nil:
		delete(b.drafts, chat)
		b.sent[chat] = time.Now()
		return b.send(ctx, chat, "Спасибо! Твоя история в альбоме Оли.", anotherButton)
	case errors.Is(err, story.ErrTooLarge), errors.Is(err, story.ErrUnsupported):
		d.step = photo
		return b.send(ctx, chat, "Не получилось добавить вложение. Пришли фото заново, затем выбери аудио. Каждый файл — до 20 МБ.")
	case errors.Is(err, story.ErrConflict):
		delete(b.drafts, chat)
		return b.send(ctx, chat, "Предыдущая версия этой истории уже в альбоме.")
	default:
		if ctx.Err() == nil {
			slog.WarnContext(ctx, "Telegram story submission failed", "error", err)
		}
		return b.sendRows(ctx, chat, "Не удалось подтвердить отправку. Черновик сохранён, попробуй ещё раз.", d.reviewButtons())
	}
}
