// Package telegram accepts stories in private Telegram chats.
package telegram

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"time"

	"github.com/kapustaprusta/olyabob/backend/internal/story"
)

const apiBase = "https://api.telegram.org"

type client struct {
	token string
	http  *http.Client
}

type update struct {
	ID      int64 `json:"update_id"`
	Message *message
}

type message struct {
	Chat struct {
		ID   int64
		Type string
	}
	Text         string
	MediaGroupID string `json:"media_group_id"`
	Photo        []file
	Voice        *file
}

type file struct {
	ID                      string `json:"file_id"`
	Size                    int64  `json:"file_size"`
	Path                    string `json:"file_path"`
	Width, Height, Duration int
}

// Telegram puts the token in request URLs. Never propagate transport errors
// (which contain the full URL), response bodies or user messages to the log.
func (c client) call(ctx context.Context, method string, params, result any) error {
	body, err := json.Marshal(params)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, apiBase+"/bot"+c.token+"/"+method, bytes.NewReader(body))
	if err != nil {
		return errors.New("invalid Telegram API URL")
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.http.Do(req)
	if err != nil {
		return fmt.Errorf("%s request failed", method)
	}
	defer resp.Body.Close()
	reply := struct {
		OK     bool
		Result any
	}{Result: result}
	if resp.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(&reply) != nil || !reply.OK {
		return fmt.Errorf("%s failed (HTTP %d)", method, resp.StatusCode)
	}
	return nil
}

func (c client) send(ctx context.Context, chat int64, text string, buttons ...string) error {
	var rows [][]string
	if len(buttons) > 2 {
		rows = append(rows, buttons[:1])
		buttons = buttons[1:]
	}
	if len(buttons) > 0 {
		rows = append(rows, buttons)
	}
	return c.sendRows(ctx, chat, text, rows)
}

func (c client) sendRows(ctx context.Context, chat int64, text string, rows [][]string) error {
	// A review can include a full-length greeting plus all the other fields.
	runes := []rune(text)
	for len(runes) > 0 {
		n := min(4000, len(runes))
		markup := map[string]any{"remove_keyboard": true}
		if n == len(runes) && len(rows) > 0 {
			markup = map[string]any{"keyboard": rows, "resize_keyboard": true, "one_time_keyboard": true}
		}
		if err := c.call(ctx, "sendMessage", map[string]any{
			"chat_id": chat, "text": string(runes[:n]), "reply_markup": markup,
			"link_preview_options": map[string]bool{"is_disabled": true},
		}, nil); err != nil {
			return err
		}
		runes = runes[n:]
	}
	return nil
}

// Preview the original media by ID without downloading it.
func (c client) previewPhotos(ctx context.Context, chat int64, photos []string) error {
	if len(photos) == 1 {
		return c.call(ctx, "sendPhoto", map[string]any{"chat_id": chat, "photo": photos[0]}, nil)
	}
	media := make([]map[string]string, len(photos))
	for i, id := range photos {
		media[i] = map[string]string{"type": "photo", "media": id, "caption": fmt.Sprintf("Фото %d из %d", i+1, len(photos))}
	}
	return c.call(ctx, "sendMediaGroup", map[string]any{"chat_id": chat, "media": media}, nil)
}

func (c client) attachment(ctx context.Context, id string) story.Attachment {
	if id == "" {
		return nil
	}
	return func() (io.ReadCloser, error) {
		var f file
		if err := c.call(ctx, "getFile", map[string]string{"file_id": id}, &f); err != nil {
			return nil, err
		}
		if f.Size > story.MaxFileSize {
			return nil, story.ErrTooLarge
		}
		if !fs.ValidPath(f.Path) || f.Path == "." {
			return nil, errors.New("missing Telegram file path")
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, apiBase+"/file/bot"+c.token+"/"+f.Path, nil)
		if err != nil {
			return nil, errors.New("invalid Telegram file URL")
		}
		resp, err := c.http.Do(req)
		if err != nil {
			return nil, errors.New("Telegram download failed")
		}
		if resp.StatusCode != http.StatusOK {
			resp.Body.Close()
			return nil, fmt.Errorf("Telegram download failed (HTTP %d)", resp.StatusCode)
		}
		return resp.Body, nil
	}
}

func newClient(token string) client {
	return client{
		token: token,
		http: &http.Client{Timeout: 45 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		}},
	}
}
