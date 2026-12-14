package story

import (
	"bytes"
	"mime/multipart"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func validForm() *multipart.Form {
	return &multipart.Form{
		Value: map[string][]string{
			"id":     {"93054104-cf24-43b3-aa80-2ba165676b7d"},
			"sender": {"Лизы"}, "recipient": {"Оле"}, "title": {"Воспоминание"}, "message": {"С праздником!"},
		},
		File: map[string][]*multipart.FileHeader{"photo": {{Size: MaxFileSize}}},
	}
}

func parseForm(form *multipart.Form) (submission, error) {
	upload, err := FromForm(form)
	if err != nil {
		return submission{}, err
	}
	return upload.parse()
}

func TestParseForm(t *testing.T) {
	form := validForm()
	form.Value["sender"] = []string{strings.Repeat("Я", 100)}
	form.Value["message"] = []string{strings.Repeat("я\r\n", 4999) + "да"}
	draft, err := parseForm(form)
	require.NoError(t, err)
	require.Equal(t, strings.Repeat("я\n", 4999)+"да", draft.Message)
	require.Nil(t, draft.preview)
	require.False(t, draft.SongUrl.Valid)
	require.False(t, draft.VoiceDurationMs.Valid)

	for name, value := range map[string]string{
		"id":     "93054104-cf24/43b3-aa80-2ba165676b7d",
		"sender": strings.Repeat("Я", 101), "recipient": "   ", "title": "", "message": strings.Repeat("я", 10001),
		"song_url": "https://user@example.com/song", "song_title": "without URL", "voice_duration_ms": "1",
		"palette": "20", "other": "extra",
	} {
		f := validForm()
		f.Value[name] = []string{value}
		_, err := parseForm(f)
		require.ErrorIs(t, err, ErrInvalid, name)
	}
	f := validForm()
	f.Value["song_url"] = []string{"javascript:alert(1)"}
	_, err = parseForm(f)
	require.ErrorIs(t, err, ErrInvalid)
	f = validForm()
	f.File["voice"] = []*multipart.FileHeader{{Size: 20}}
	for _, ms := range []string{"-1", "1.2", "2147483648", ""} {
		f.Value["voice_duration_ms"] = []string{ms}
		_, err = parseForm(f)
		require.ErrorIs(t, err, ErrInvalid)
	}
	f.Value["voice_duration_ms"] = []string{"0"}
	_, err = parseForm(f)
	require.NoError(t, err)
	f.Value["song_url"] = []string{"https://example.com/song"}
	_, err = parseForm(f)
	require.ErrorIs(t, err, ErrInvalid)
	f = validForm()
	f.File["photo"][0].Size++
	_, err = parseForm(f)
	require.ErrorIs(t, err, ErrTooLarge)
}

func TestPhotoLimits(t *testing.T) {
	f := validForm()
	for len(f.File["photo"]) < MaxPhotos {
		f.File["photo"] = append(f.File["photo"], &multipart.FileHeader{Size: MaxFileSize})
	}
	f.File["voice"] = []*multipart.FileHeader{{Size: MaxFileSize}}
	f.Value["voice_duration_ms"] = []string{"2000"}
	_, err := parseForm(f)
	require.NoError(t, err)

	f.File["photo"] = append(f.File["photo"], &multipart.FileHeader{Size: 1})
	_, err = parseForm(f)
	require.ErrorIs(t, err, ErrInvalid)
	f.File["photo"] = f.File["photo"][:2]
	f.File["photo"][1].Size++
	_, err = parseForm(f)
	require.ErrorIs(t, err, ErrTooLarge)
	f.File["photo"][1].Size = 0
	_, err = parseForm(f)
	require.ErrorIs(t, err, ErrInvalid)
	f.File["photo"] = f.File["photo"][:1]
	f.File["voice"] = append(f.File["voice"], &multipart.FileHeader{Size: 1})
	_, err = parseForm(f)
	require.ErrorIs(t, err, ErrInvalid)
}

func TestMediaTypes(t *testing.T) {
	for _, tt := range []struct {
		data, mime string
		voice      bool
	}{
		{"\x89PNG\r\n\x1a\n", "image/png", false},
		{"GIF89a", "image/gif", false},
		{"RIFF\x00\x00\x00\x00WEBPVP8 ", "image/webp", false},
		{"\x1a\x45\xdf\xa3", "audio/webm", true},
		{"OggS\x00", "audio/ogg", true},
		{"\x00\x00\x00\x10ftypM4A \x00\x00\x00\x00", "audio/mp4", true},
	} {
		file := bytes.NewReader([]byte(tt.data))
		mime, err := mediaType(file, tt.voice)
		require.NoError(t, err)
		require.Equal(t, tt.mime, mime)
		_, err = mediaType(file, !tt.voice)
		require.ErrorIs(t, err, ErrUnsupported)
	}
}

func TestWebKitRecording(t *testing.T) {
	// First 40 bytes of a WebKit MediaRecorder audio/mp4 recording.
	const header = "\x00\x00\x00\x20ftypiso5\x00\x00\x00\x01isomiso5hlsfcmfc\x00\x00\x02\x6cmoov"
	mime, err := mediaType(strings.NewReader(header), true)
	require.NoError(t, err)
	require.Equal(t, "audio/mp4", mime)
	_, err = mediaType(strings.NewReader(header), false)
	require.ErrorIs(t, err, ErrUnsupported)

	for name, data := range map[string]string{
		"truncated ftyp":        header[:24],
		"truncated moov header": header[:39],
		"unrelated major brand": strings.Replace(header, "iso5", "avif", 1),
		"missing isom":          strings.Replace(header, "isom", "abcd", 1),
		"wrong next box":        strings.Replace(header, "moov", "free", 1),
	} {
		_, err := mediaType(strings.NewReader(data), true)
		require.ErrorIs(t, err, ErrUnsupported, name)
	}
}

func TestPalette(t *testing.T) {
	for i := range 41 {
		require.Equal(t, i%20, Palette(int64(i+1)))
	}
}
